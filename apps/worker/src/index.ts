import type { AuthorizationContext } from "@vaultwire/protocol";
import { AuthorizationContextSchema } from "@vaultwire/protocol";
import type { AttachmentTransferGateway } from "@worker/application/attachment-transfers";
import {
	type ClientRegistryGateway,
	cleanupRevokedGrants,
} from "@worker/application/clients";
import type { HistoryVaultGateway } from "@worker/application/history";
import type { MeasurementGateway } from "@worker/application/measurements";
import type { MemoryVaultGateway } from "@worker/application/memory";
import type {
	MemoryClientRevocation,
	MemoryOwnerGateway,
} from "@worker/application/memory-owner";
import type { NoteQueryVaultGateway } from "@worker/application/note-query";
import type { ReadVaultGateway } from "@worker/application/reads";
import type { SearchVaultGateway } from "@worker/application/search";
import type { TextVaultGateway } from "@worker/application/text-files";
import type { Env } from "@worker/env";
import {
	createAuthorizeHandler,
	createOAuthWorker,
	createProviderGrantCleanup,
	isMemoryEnabled,
	readVerifiedAuthorization,
	readVerifiedMemoryAuthorization,
	readVerifiedOwnerAuthorization,
} from "@worker/infrastructure/auth/oauth";
import { R2BlobStore } from "@worker/infrastructure/r2/blobs";
import { createTransferHandler } from "@worker/transport/attachment-transfers";
import { brandAsset } from "@worker/transport/brand-assets";
import { createConsoleMemoryWorker } from "@worker/transport/console-memory";
import { homePage } from "@worker/transport/home-page";
import { createMemoryWorker } from "@worker/transport/memory";
import { openPage } from "@worker/transport/open-page";
import {
	createOwnerHandler,
	OWNER_CLEANUP_EXTERNAL_CALL_LIMIT,
	type OwnerBlobGcResolver,
	type OwnerExportResolver,
	type OwnerMemoryResolver,
} from "@worker/transport/owner";
import { createWorker } from "@worker/transport/worker";

/** Read the provider-validated client, grant, and token scopes for each REST request. */
async function resolveIdentity(
	request: Request,
): Promise<AuthorizationContext | null> {
	const identity = readVerifiedAuthorization(request);
	return identity ? AuthorizationContextSchema.parse(identity) : null;
}

/** Return the stable namespace key or fail before any Durable Object lookup. */
function configuredVaultObjectName(env: Env): string {
	const name = env.VAULT_OBJECT_NAME;
	if (!name) throw new Error("Vault object name is not configured");
	return name;
}

/** Select the configured stable Vault object after identity validation. */
function resolveVault(
	env: Env,
	_request: Request,
): TextVaultGateway &
	HistoryVaultGateway &
	ReadVaultGateway &
	SearchVaultGateway &
	NoteQueryVaultGateway &
	AttachmentTransferGateway {
	const stub = env.VAULTS.get(
		env.VAULTS.idFromName(configuredVaultObjectName(env)),
	);
	return {
		getCurrentEpoch: async (...args: Parameters<typeof stub.getCurrentEpoch>) =>
			await stub.getCurrentEpoch(...args),
		beginMutation: async (...args: Parameters<typeof stub.beginMutation>) =>
			await stub.beginMutation(...args),
		authorize: async (...args: Parameters<typeof stub.authorize>) =>
			await stub.authorize(...args),
		commitText: async (...args: Parameters<typeof stub.commitText>) =>
			await stub.commitText(...args),
		authorizeBlob: async (...args: Parameters<typeof stub.authorizeBlob>) =>
			await stub.authorizeBlob(...args),
		commitBlob: async (...args: Parameters<typeof stub.commitBlob>) =>
			await stub.commitBlob(...args),
		readBlobMetadata: async (
			...args: Parameters<typeof stub.readBlobMetadata>
		) => await stub.readBlobMetadata(...args),
		finishAdmission: async (...args: Parameters<typeof stub.finishAdmission>) =>
			await stub.finishAdmission(...args),
		readText: async (...args: Parameters<typeof stub.readText>) =>
			await stub.readText(...args),
		beginRenameSource: async (
			...args: Parameters<typeof stub.beginRenameSource>
		) => await stub.beginRenameSource(...args),
		authorizeRenameSource: async (
			...args: Parameters<typeof stub.authorizeRenameSource>
		) => await stub.authorizeRenameSource(...args),
		commitFileCommand: async (
			...args: Parameters<typeof stub.commitFileCommand>
		) => await stub.commitFileCommand(...args),
		readHistory: async (...args: Parameters<typeof stub.readHistory>) =>
			await stub.readHistory(...args),
		readVault: async (...args: Parameters<typeof stub.readVault>) =>
			await stub.readVault(...args),
		readHistoryUpper: async (
			...args: Parameters<typeof stub.readHistoryUpper>
		) => await stub.readHistoryUpper(...args),
		readBatch: async (...args: Parameters<typeof stub.readBatch>) =>
			await stub.readBatch(...args),
		search: async (...args: Parameters<typeof stub.search>) =>
			await stub.search(...args),
		queryNotes: async (...args: Parameters<typeof stub.queryNotes>) =>
			await stub.queryNotes(...args),
		issueTransferGrant: async (
			...args: Parameters<typeof stub.issueTransferGrant>
		) => await stub.issueTransferGrant(...args),
		findTransferGrant: async (
			...args: Parameters<typeof stub.findTransferGrant>
		) => await stub.findTransferGrant(...args),
		markTransferGrantUsed: async (
			...args: Parameters<typeof stub.markTransferGrantUsed>
		) => await stub.markTransferGrantUsed(...args),
	};
}

/** Read the provider-validated memory context, which carries memory scopes only. */
async function resolveMemoryIdentity(request: Request) {
	return readVerifiedMemoryAuthorization(request);
}

/** Select only the memory operations of the configured Vault object. */
function resolveMemory(env: Env, _request: Request): MemoryVaultGateway {
	const stub = env.VAULTS.get(
		env.VAULTS.idFromName(configuredVaultObjectName(env)),
	);
	return {
		memoryHandshake: async (...args) => await stub.memoryHandshake(...args),
		memoryGrantRevoked: async (context) =>
			await stub.memoryGrantRevoked(context),
		memoryCaptureEnabled: async (context) =>
			await stub.memoryCaptureEnabled(context),
		memoryCapture: async (context, request) =>
			await stub.memoryCapture(context, request),
	};
}

/**
 * Select the owner memory operations of the configured Vault for the owner console. `null`
 * when the deployment disables memory.
 */
function resolveOwnerMemory(
	env: Env,
	_request: Request,
): MemoryOwnerGateway | null {
	if (!isMemoryEnabled(env)) return null;
	const stub = env.VAULTS.get(
		env.VAULTS.idFromName(configuredVaultObjectName(env)),
	);
	return {
		readMemoryOwnerState: async (ownerSubject) =>
			await stub.readMemoryOwnerState(ownerSubject),
		readMemoryOwnerIssues: async (ownerSubject) =>
			await stub.readMemoryOwnerIssues(ownerSubject),
		applyMemoryOwnerAction: async (ownerSubject, action) =>
			await stub.applyMemoryOwnerAction(ownerSubject, action),
	};
}

/**
 * Run the provider cleanup of one client that the owner console revoked in the Vault, with the
 * bounded call budget of the owner clients page less the one Vault call already spent. Without
 * an owner subject or the OAuth KV binding it does nothing: the grants keep `cleanup_pending`,
 * and the owner clients page can finish the cleanup.
 */
async function cleanupOwnerConsoleRevocation(
	env: Env,
	request: Request,
	revocation: MemoryClientRevocation,
): Promise<void> {
	const owner = env.OWNER_SUBJECT;
	if (!owner || !env.OAUTH_KV) return;
	await cleanupRevokedGrants(
		resolveClientRegistry(env, request),
		createProviderGrantCleanup(env),
		owner,
		revocation.clientId,
		revocation.grants,
		{ remainingCalls: OWNER_CLEANUP_EXTERNAL_CALL_LIMIT - 1 },
	);
}

/** Select bounded service measurement RPCs for the configured Vault object. */
function resolveMeasurements(
	env: Env,
	_request: Request,
): Pick<MeasurementGateway, "recordRequest" | "recordFeedPreparation"> {
	const stub = env.VAULTS.get(
		env.VAULTS.idFromName(configuredVaultObjectName(env)),
	);
	return {
		recordRequest: async (...args) =>
			await stub.recordMeasurementRequest(...args),
		recordFeedPreparation: async (...args) =>
			await stub.recordFeedPreparation(...args),
	};
}

/** Expose only owner registry capabilities for the configured canonical Vault object. */
function resolveClientRegistry(
	env: Env,
	_request: Request,
): ClientRegistryGateway {
	const stub = env.VAULTS.get(
		env.VAULTS.idFromName(configuredVaultObjectName(env)),
	);
	return {
		beginClientConsent: async (...args) =>
			await stub.beginClientConsent(...args),
		registerClientGrant: async (...args) =>
			await stub.registerClientGrant(...args),
		removeClient: async (...args) => await stub.removeClient(...args),
		sweepStaleClients: async (...args) => await stub.sweepStaleClients(...args),
		listClients: async (...args) => await stub.listClients(...args),
		listClientGrants: async (...args) => await stub.listClientGrants(...args),
		renameClient: async (...args) => await stub.renameClient(...args),
		revokeClient: async (...args) => {
			const result = await stub.revokeClient(...args);
			return result
				? {
						generation: result.generation,
						cleanup_pending: result.cleanupPending,
						grants: result.grants,
					}
				: null;
		},
		markGrantCleanupComplete: async (...args) =>
			await stub.markGrantCleanupComplete(...args),
		storeOwnerCsrf: async (...args) => await stub.storeOwnerCsrf(...args),
		consumeOwnerCsrf: async (...args) => await stub.consumeOwnerCsrf(...args),
	};
}

/** Expose only owner snapshot operations for the configured canonical Vault object. */
function resolveExports(
	env: Env,
	_request: Request,
): ReturnType<OwnerExportResolver> {
	const stub = env.VAULTS.get(
		env.VAULTS.idFromName(configuredVaultObjectName(env)),
	);
	return {
		start: async (...args) => await stub.startPackedExport(...args),
		list: async (...args) => await stub.listPackedExports(...args),
		download: async (...args) => await stub.getPackedExportDownload(...args),
	};
}

/** Return the host only for the exact canonical HTTPS service origin. */
function canonicalServiceHost(origin: string | undefined): string | null {
	if (!origin) return null;
	try {
		const parsed = new URL(origin);
		if (
			parsed.protocol !== "https:" ||
			parsed.origin !== origin ||
			parsed.username ||
			parsed.password ||
			parsed.search ||
			parsed.hash
		)
			return null;
		return parsed.host;
	} catch {
		return null;
	}
}

/** Expose only owner-authenticated bounded garbage-collection operations. */
function resolveBlobGc(
	env: Env,
	_request: Request,
): ReturnType<OwnerBlobGcResolver> {
	const stub = env.VAULTS.get(
		env.VAULTS.idFromName(configuredVaultObjectName(env)),
	);
	return {
		preview: async (...args) => await stub.previewBlobGc(...args),
		status: async (...args) => await stub.readBlobGcStatus(...args),
		collect: async (...args) => await stub.collectBlobGcBatch(...args),
	};
}

/** Select the owner memory operations of the configured Vault, or `null` when memory is off. */
function resolveMemoryOwner(
	env: Env,
	_request: Request,
): ReturnType<OwnerMemoryResolver> {
	if (!isMemoryEnabled(env)) return null;
	const stub = env.VAULTS.get(
		env.VAULTS.idFromName(configuredVaultObjectName(env)),
	);
	return {
		readMemoryOverview: async (ownerSubject) =>
			await stub.readMemoryOverview(ownerSubject),
		withdrawMemoryAlias: async (ownerSubject, remoteKey) =>
			await stub.withdrawMemoryAlias(ownerSubject, remoteKey),
		setMemoryProjectState: async (ownerSubject, projectId, state) =>
			await stub.setMemoryProjectState(ownerSubject, projectId, state),
		deleteMemoryProject: async (ownerSubject, projectId) =>
			await stub.deleteMemoryProject(ownerSubject, projectId),
	};
}

/** Route Access-protected owner pages and provider consent through one default handler. */
function createLocalAuthHandler(): ExportedHandler<Env> {
	const consent = createAuthorizeHandler();
	const owner = createOwnerHandler(
		resolveClientRegistry,
		(env, _request) => {
			const stub = env.VAULTS.get(
				env.VAULTS.idFromName(configuredVaultObjectName(env)),
			);
			return {
				readMeasurements: async (ownerSubject) =>
					await stub.readMeasurements({ owner_subject: ownerSubject }),
			};
		},
		resolveExports,
		resolveBlobGc,
		resolveMemoryOwner,
	);
	return {
		/** Route owner pages to verified Access handlers and all other local auth paths to consent. */
		fetch(request, env, context) {
			const handler = new URL(request.url).pathname.startsWith("/owner/")
				? owner
				: consent;
			if (!handler.fetch)
				return Promise.resolve(
					new Response("Handler unavailable", { status: 500 }),
				);
			return handler.fetch(request, env, context);
		},
	};
}

/** Dispatch REST only through the OAuth provider's validated resource-server handler. */
const worker = {
	/** Route OAuth and REST requests without deriving the service origin from Host. */
	fetch(
		request: Request,
		env?: Env,
		context?: ExecutionContext,
	): Promise<Response> {
		if (
			env?.SERVICE_ORIGIN &&
			new URL(request.url).origin !== env.SERVICE_ORIGIN
		) {
			return Promise.resolve(new Response("Not found", { status: 404 }));
		}
		const url = new URL(request.url);
		const asset = brandAsset(request.method, url.pathname);
		if (asset) return Promise.resolve(asset);
		const home = homePage(request.method, url.pathname, {
			title: env?.MCP_SERVER_TITLE,
			description: env?.MCP_SERVER_DESCRIPTION,
		});
		if (home) return Promise.resolve(home);
		if (url.pathname === "/open") {
			const page = openPage(request.method);
			if (page) return Promise.resolve(page);
			// Unsupported methods continue through the configured Worker routing.
		}
		if (!env)
			return Promise.resolve(new Response("Not found", { status: 404 }));
		if (!env.VAULT_OBJECT_NAME)
			return Promise.resolve(
				new Response("Vault object name is not configured", {
					status: 503,
					headers: { "cache-control": "no-store" },
				}),
			);
		const executionContext =
			context ??
			({
				waitUntil: (_promise: Promise<unknown>) => undefined,
				passThroughOnException: () => undefined,
			} as ExecutionContext);
		const api = createWorker(
			resolveIdentity,
			resolveVault,
			(bindings) => new R2BlobStore(bindings.R2_BUCKET),
			resolveMeasurements,
		);
		const provider = createOAuthWorker(
			env,
			api,
			createLocalAuthHandler(),
			createMemoryWorker(resolveMemoryIdentity, resolveMemory),
			createConsoleMemoryWorker({
				resolveIdentity: readVerifiedOwnerAuthorization,
				resolveOwnerMemory,
				cleanupRevokedGrants: cleanupOwnerConsoleRevocation,
			}),
			createTransferHandler(
				resolveVault,
				(bindings) => new R2BlobStore(bindings.R2_BUCKET),
			),
		);
		return provider
			? provider.fetch(request, env, executionContext)
			: Promise.resolve(
					new Response("OAuth is not configured", {
						status: 503,
						headers: { "cache-control": "no-store" },
					}),
				);
	},
	/** Start one timestamp-keyed export only for the canonical service origin. */
	async scheduled(controller: ScheduledController, env: Env): Promise<void> {
		if (
			!env.VAULT_OBJECT_NAME ||
			!canonicalServiceHost(env.SERVICE_ORIGIN) ||
			!Number.isSafeInteger(controller.scheduledTime)
		)
			return;
		const createdAt = new Date(controller.scheduledTime).toISOString();
		const stub = env.VAULTS.get(env.VAULTS.idFromName(env.VAULT_OBJECT_NAME));
		const result = await stub.startScheduledPackedExport(createdAt);
		if (!result)
			console.info(
				JSON.stringify({
					event: "scheduled_export_skipped",
					reason: "export_already_running",
					created_at: createdAt,
				}),
			);
	},
};

export { Vault } from "@worker/infrastructure/durable-object/vault";
export default worker;
