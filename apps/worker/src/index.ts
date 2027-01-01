import type { AdmissionRoute, AuthorizationContext } from "@vaultwire/protocol";
import { AuthorizationContextSchema } from "@vaultwire/protocol";
import {
	type ClientRegistryGateway,
	cleanupRevokedGrants,
} from "@worker/application/clients";
import { isExportSlot } from "@worker/application/export";
import type { MeasurementGateway } from "@worker/application/measurements";
import type { MemoryVaultGateway } from "@worker/application/memory";
import type {
	MemoryClientRevocation,
	MemoryOwnerGateway,
} from "@worker/application/memory-owner";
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
import {
	bindVaultRoute,
	type VaultGateway,
} from "@worker/infrastructure/durable-object/vault-gateway";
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
	type OwnerActivityResolver,
	type OwnerBlobGcResolver,
	type OwnerExportResolver,
} from "@worker/transport/owner";
import type { OwnerApiMemoryResolver } from "@worker/transport/owner-api-memory";
import type { OwnerPreferencesResolver } from "@worker/transport/owner-api-preferences";
import { withMessagePage } from "@worker/transport/pages/message";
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

/**
 * Select the configured stable Vault object after identity validation, with the authenticated
 * Worker route bound into its admission and content-read calls.
 */
function resolveVault(
	env: Env,
	_request: Request,
	route: AdmissionRoute,
): VaultGateway {
	return bindVaultRoute(
		env.VAULTS.get(env.VAULTS.idFromName(configuredVaultObjectName(env))),
		route,
	);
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
		memoryImportCount: async (context) => await stub.memoryImportCount(context),
		memoryImportStage: async (context, request) =>
			await stub.memoryImportStage(context, request),
		memoryCapture: async (context, request) =>
			await stub.memoryCapture(context, request),
		memoryRecall: async (context, request) =>
			await stub.memoryRecall(context, request),
		memoryRecallForMcp: async (context, query) =>
			await stub.memoryRecallForMcp(context, query),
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
 * Run the provider cleanup of one client that an owner memory action revoked in the Vault, with
 * the bounded call budget of the owner clients page less the `spentCalls` of this request. Without
 * an owner subject or the OAuth KV binding it does nothing: the grants keep `cleanup_pending`,
 * and the owner clients page can finish the cleanup.
 */
async function cleanupOwnerRevocation(
	env: Env,
	request: Request,
	revocation: MemoryClientRevocation,
	spentCalls: number,
): Promise<void> {
	const owner = env.OWNER_SUBJECT;
	if (!owner || !env.OAUTH_KV) return;
	await cleanupRevokedGrants(
		resolveClientRegistry(env, request),
		createProviderGrantCleanup(env),
		owner,
		revocation.clientId,
		revocation.grants,
		{ remainingCalls: OWNER_CLEANUP_EXTERNAL_CALL_LIMIT - spentCalls },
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
		readClientGeneration: async (...args) =>
			await stub.readClientGeneration(...args),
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
		listPage: async (...args) => await stub.listPackedExportPage(...args),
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
		accept: async (...args) => await stub.acceptBlobGcDatabase(...args),
		confirmReport: async (...args) => await stub.confirmBlobGcReport(...args),
		facts: async (...args) => await stub.readStorageFacts(...args),
	};
}

/**
 * Expose only the owner reads of the vault changes of the configured canonical Vault object. The
 * Vault checks the subject again. The results hold note paths and note text.
 */
function resolveActivity(
	env: Env,
	_request: Request,
): ReturnType<OwnerActivityResolver> {
	const stub = env.VAULTS.get(
		env.VAULTS.idFromName(configuredVaultObjectName(env)),
	);
	return {
		readPage: async (ownerSubject, request) =>
			await stub.readOwnerActivity(ownerSubject, request),
		readDetail: async (ownerSubject, request) =>
			await stub.readOwnerActivityDetail(ownerSubject, request),
	};
}

/**
 * Expose only the owner preference operations of the configured canonical Vault object. The
 * Vault checks the subject again before each read and each change.
 */
function resolvePreferences(
	env: Env,
	_request: Request,
): ReturnType<OwnerPreferencesResolver> {
	const stub = env.VAULTS.get(
		env.VAULTS.idFromName(configuredVaultObjectName(env)),
	);
	return {
		read: async (ownerSubject) =>
			await stub.readOwnerPreferences({ owner_subject: ownerSubject }),
		write: async (ownerSubject, change) =>
			await stub.writeOwnerPreferences({
				owner_subject: ownerSubject,
				...change,
			}),
	};
}

/** Select the owner memory operations of the configured Vault, or `null` when memory is off. */
function resolveMemoryOwner(
	env: Env,
	request: Request,
): ReturnType<OwnerApiMemoryResolver> {
	const gateway = resolveOwnerMemory(env, request);
	if (!gateway) return null;
	const stub = env.VAULTS.get(
		env.VAULTS.idFromName(configuredVaultObjectName(env)),
	);
	return {
		...gateway,
		readMemoryAdminView: async (ownerSubject) =>
			await stub.readMemoryAdminView(ownerSubject),
		ownerMemoryImport: async (owner, input, publish) =>
			await stub.ownerMemoryImport(owner, input, publish),
		readMemoryRecords: async (ownerSubject, scope) =>
			await stub.readMemoryRecords(ownerSubject, scope),
		deleteMemoryRecords: async (ownerSubject, request) =>
			await stub.deleteMemoryRecords(ownerSubject, request),
		// The form already spent two calls: the CSRF value and the Vault action.
		cleanupRevokedGrants: (revocation) =>
			cleanupOwnerRevocation(env, request, revocation, 2),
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
				readMeasurementHistory: async (ownerSubject, range) =>
					await stub.readMeasurementHistory({
						owner_subject: ownerSubject,
						...range,
					}),
			};
		},
		resolveExports,
		resolveBlobGc,
		resolveMemoryOwner,
		resolveActivity,
		resolvePreferences,
	);
	return {
		/** Route owner pages to verified Access handlers and all other local auth paths to consent. */
		fetch(request, env, context) {
			const { pathname } = new URL(request.url);
			const handler =
				pathname === "/owner" || pathname.startsWith("/owner/")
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

/**
 * Return a configuration error of the entry. A browser navigation gets the styled message
 * page with the same status and message. Each other client gets `response` as it is. The
 * `/owner/*` paths keep the plain response: the owner console has its own error states.
 */
function entryError(request: Request, response: Response): Promise<Response> {
	return new URL(request.url).pathname.startsWith("/owner/")
		? Promise.resolve(response)
		: withMessagePage(request, response);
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
			const page = openPage(request);
			if (page) return Promise.resolve(page);
			// Unsupported methods continue through the configured Worker routing.
		}
		if (!env)
			return Promise.resolve(new Response("Not found", { status: 404 }));
		if (!env.VAULT_OBJECT_NAME)
			return entryError(
				request,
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
				cleanupRevokedGrants: (env, request, revocation) =>
					cleanupOwnerRevocation(env, request, revocation, 1),
			}),
			createTransferHandler(
				// The capability routes are Worker HTTP routes under `/v1`, not `/mcp`.
				(bindings, request) => resolveVault(bindings, request, "rest"),
				(bindings) => new R2BlobStore(bindings.R2_BUCKET),
			),
		);
		return provider
			? provider.fetch(request, env, executionContext)
			: entryError(
					request,
					new Response("OAuth is not configured", {
						status: 503,
						headers: { "cache-control": "no-store" },
					}),
				);
	},
	/**
	 * Start one timestamp-keyed export only for the canonical service origin, and only when the
	 * scheduled time of the event is a slot of the export schedule (each third UTC hour). The
	 * handler starts nothing else. It logs a skipped start and a start that failed. The Vault
	 * keeps the failed start as a row of the export list.
	 */
	async scheduled(controller: ScheduledController, env: Env): Promise<void> {
		if (
			!env.VAULT_OBJECT_NAME ||
			!canonicalServiceHost(env.SERVICE_ORIGIN) ||
			!Number.isSafeInteger(controller.scheduledTime) ||
			!isExportSlot(controller.scheduledTime)
		)
			return;
		const createdAt = new Date(controller.scheduledTime).toISOString();
		const stub = env.VAULTS.get(env.VAULTS.idFromName(env.VAULT_OBJECT_NAME));
		let result: Awaited<ReturnType<typeof stub.startScheduledPackedExport>>;
		try {
			result = await stub.startScheduledPackedExport(createdAt);
		} catch (error) {
			// The start throws when it could store no failed row. The line has a fixed reason and no
			// text of the fault. The handler throws again, so the invocation counts as an error in
			// the platform metrics.
			console.warn(
				JSON.stringify({
					event: "scheduled_export_failed",
					reason: "export_start_threw",
					created_at: createdAt,
				}),
			);
			throw error;
		}
		if (!result)
			console.info(
				JSON.stringify({
					event: "scheduled_export_skipped",
					reason: "export_already_running",
					created_at: createdAt,
				}),
			);
		else if (result.status === "failed")
			console.warn(
				JSON.stringify({
					event: "scheduled_export_failed",
					reason: result.failure?.kind ?? "unknown",
					created_at: createdAt,
				}),
			);
	},
};

export { Vault } from "@worker/infrastructure/durable-object/vault";
export default worker;
