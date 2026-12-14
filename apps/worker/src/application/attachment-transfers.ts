import type {
	AuthorizationContext,
	FileFailure,
	McpBeginAttachmentUploadInput,
	McpBeginAttachmentUploadResult,
	TextMutationResult,
	TransferGrant,
	TransferGrantIssueRequest,
	TransferGrantIssueResult,
	TransferGrantKind,
	TransferGrantLookupResult,
} from "@vaultwire/protocol";
import { TextMutationDescriptorSchema } from "@vaultwire/protocol";
import {
	type BlobPutGateway,
	type BlobStore,
	executeBlobPut,
} from "@worker/application/blobs";
import type { TextVaultGateway } from "@worker/application/text-files";
import { unexpectedFailure } from "@worker/application/vault-overload";

/** Lifetime of one transfer grant from issue, in milliseconds: 10 minutes. */
export const TRANSFER_GRANT_LIFETIME_MS = 600_000;

/** Most open, unexpired grants that one client can hold at once, across both kinds. */
export const MAX_OPEN_TRANSFER_GRANTS = 16;

/** Random bytes in one capability token. Unpadded base64url gives 43 characters. */
const TRANSFER_TOKEN_BYTES = 32;

/**
 * Vault authority for signed transfer grants. Each call checks the stored grant again, so a
 * capability URL never outlives the grant that issued it.
 */
export interface AttachmentTransferGateway {
	/**
	 * Store one grant under `request.token_hash` for the issuing `context`. An upload checks the
	 * create-only precondition, scope, revocation, and epoch. On the MCP route with folder guides
	 * on, it also runs the write gate with `guideTokens` and stores the proven chain records. A
	 * download checks that `etag` is still current. Both prune expired rows and refuse a client
	 * above `MAX_OPEN_TRANSFER_GRANTS` with `admission_limited`.
	 */
	issueTransferGrant(
		context: AuthorizationContext,
		request: TransferGrantIssueRequest,
		guideTokens?: readonly string[],
	): Promise<TransferGrantIssueResult>;
	/**
	 * Find a live grant of `kind` by token hash. Unknown, expired, other-kind, and used download
	 * grants all return `not_found`. A revoked issuing grant returns `revoked`, and a context
	 * without the route scope returns `forbidden_scope`. No row changes.
	 */
	findTransferGrant(
		tokenHash: string,
		kind: TransferGrantKind,
	): Promise<TransferGrantLookupResult>;
	/**
	 * Mark one unexpired grant used. A download moves from `open` to `used` once, so only one
	 * caller gets `true`. An upload records the receipt `etag` and returns `true` again for the
	 * same ETag, so a replay stays idempotent.
	 */
	markTransferGrantUsed(
		tokenHash: string,
		kind: TransferGrantKind,
		etag?: string,
	): Promise<boolean>;
}

/** Encode bytes as unpadded base64url text. */
function base64Url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
}

/**
 * Return the stored key of a capability token: the lowercase hexadecimal SHA-256 digest of its
 * ASCII text. The token itself is never stored or logged.
 */
export async function transferTokenHash(token: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(token),
	);
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

/** Draw one new capability token from `crypto.getRandomValues` and compute its stored hash. */
export async function newTransferToken(): Promise<{
	token: string;
	tokenHash: string;
}> {
	const token = base64Url(
		crypto.getRandomValues(new Uint8Array(TRANSFER_TOKEN_BYTES)),
	);
	return { token, tokenHash: await transferTokenHash(token) };
}

/**
 * Build the capability URL `<origin>/v1/<route>/<token>`. Returns `undefined` when the configured
 * origin is missing or is not a bare HTTPS origin, so a URL never takes its host from a request.
 */
export function transferUrl(
	origin: string | undefined,
	route: "uploads" | "downloads",
	token: string,
): string | undefined {
	if (!origin) return undefined;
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
			return undefined;
	} catch {
		return undefined;
	}
	return `${origin}/v1/${route}/${token}`;
}

/**
 * Idempotency key of the one upload that a grant allows. The receipt store keys it by client, so a
 * retry of a committed upload replays the stored receipt. Only a holder of the token can derive the
 * hash, so another request cannot claim the key first.
 */
export function uploadGrantIdempotencyKey(tokenHash: string): string {
	return `upload-grant:${tokenHash}`;
}

/** Result of `begin_attachment_upload` before MCP encoding. A failure carries the current epoch when known. */
export type BeginAttachmentUploadOutcome =
	| { ok: true; value: McpBeginAttachmentUploadResult }
	| {
			ok: false;
			failure: FileFailure | { kind: "internal_error" };
			epoch?: string;
	  };

/**
 * Issue one signed create-only upload URL. The order is: scope `vault:write`, the current epoch
 * against `input.epoch`, a configured public origin (else `not_implemented`), then the durable
 * grant with the folder-guide write gate of `input.guide_tokens`, the create-only path check, and
 * the per-client cap. Only the token hash reaches storage. The gate and the final create-only
 * check run again at the `PUT`.
 */
export async function beginMcpAttachmentUpload(
	gateway: Pick<TextVaultGateway, "getCurrentEpoch"> &
		Pick<AttachmentTransferGateway, "issueTransferGrant">,
	identity: AuthorizationContext,
	input: McpBeginAttachmentUploadInput,
	publicWorkerOrigin: string | undefined,
): Promise<BeginAttachmentUploadOutcome> {
	if (!identity.scopes.includes("vault:write"))
		return { ok: false, failure: { kind: "forbidden_scope" } };
	const current = await gateway.getCurrentEpoch(identity, "put");
	if (!current.ok) return { ok: false, failure: current.failure };
	const epoch = current.current_epoch;
	if (epoch !== input.epoch)
		return {
			ok: false,
			failure: { kind: "epoch_mismatch", current_epoch: epoch },
			epoch,
		};
	const { token, tokenHash } = await newTransferToken();
	const uploadUrl = transferUrl(publicWorkerOrigin, "uploads", token);
	if (uploadUrl === undefined)
		return { ok: false, failure: { kind: "not_implemented" }, epoch };
	let issued: TransferGrantIssueResult;
	try {
		issued = await gateway.issueTransferGrant(
			identity,
			{
				kind: "upload",
				token_hash: tokenHash,
				path: input.path,
				epoch: input.epoch,
				hash: input.sha256,
				size: input.size,
			},
			input.guide_tokens,
		);
	} catch (error) {
		return { ok: false, failure: unexpectedFailure(error), epoch };
	}
	if (!issued.ok) {
		const refreshed = await gateway.getCurrentEpoch(identity, "put");
		return {
			ok: false,
			failure: issued.failure,
			...(refreshed.ok ? { epoch: refreshed.current_epoch } : {}),
		};
	}
	return {
		ok: true,
		value: {
			epoch,
			upload_url: uploadUrl,
			method: "PUT",
			headers: {
				"X-Content-SHA256": input.sha256,
				"X-Content-Size": String(input.size),
			},
			expires_at: issued.expires_at,
		},
	};
}

/** Observed current blob that one download grant binds. */
export interface DownloadGrantTarget {
	/** Canonical attachment path. */
	path: string;
	/** Exact current ETag that the read observed. */
	etag: string;
	/** SHA-256 digest of the stored bytes. */
	hash: string;
	/** Stored byte count. */
	size: number;
}

/**
 * Issue one signed one-use download URL for an observed current blob. Returns `not_implemented`
 * without a configured public origin and the grant refusal otherwise.
 */
export async function issueAttachmentDownloadUrl(
	gateway: Pick<AttachmentTransferGateway, "issueTransferGrant">,
	identity: AuthorizationContext,
	target: DownloadGrantTarget,
	publicWorkerOrigin: string | undefined,
): Promise<
	| { ok: true; download_url: string; expires_at: number }
	| { ok: false; failure: FileFailure }
> {
	const { token, tokenHash } = await newTransferToken();
	const downloadUrl = transferUrl(publicWorkerOrigin, "downloads", token);
	if (downloadUrl === undefined)
		return { ok: false, failure: { kind: "not_implemented" } };
	const issued = await gateway.issueTransferGrant(identity, {
		kind: "download",
		token_hash: tokenHash,
		path: target.path,
		etag: target.etag,
		hash: target.hash,
		size: target.size,
	});
	if (!issued.ok) return { ok: false, failure: issued.failure };
	return { ok: true, download_url: downloadUrl, expires_at: issued.expires_at };
}

/**
 * Run the one upload that an upload grant allows, as the issuing client. The bytes take the REST
 * blob path (`executeBlobPut`) with the grant declaration, the create-only precondition, the grant
 * epoch, and the grant idempotency key. So a retry after a commit replays the stored receipt and
 * reads no body. A failure before the commit, such as `blob_integrity_mismatch`, leaves the grant
 * open until it expires. A create-only conflict at commit returns `path_occupied`, as in MCP.
 * The blob authorization and the commit carry `tokenHash`, so the Vault gates both on the
 * folder-guide records that the grant stored at issue. A guide refusal also leaves the grant open
 * until it expires; a new `begin_attachment_upload` with fresh tokens gets a new grant. The grant
 * is marked used only after a successful commit. That mark is best effort: a lost mark
 * leaves the replay path intact.
 */
export async function executeGrantedUpload(
	gateway: BlobPutGateway &
		Pick<AttachmentTransferGateway, "markTransferGrantUsed">,
	store: BlobStore,
	tokenHash: string,
	grant: TransferGrant,
	body: ReadableStream<Uint8Array>,
	signal: AbortSignal,
	responseProduction?: Promise<void>,
): Promise<TextMutationResult> {
	const descriptor = TextMutationDescriptorSchema.parse({
		op: "put",
		paths: [grant.path],
		precondition: { kind: "absent" },
		epoch: grant.epoch,
	});
	const granted: BlobPutGateway = {
		beginMutation: (...args) => gateway.beginMutation(...args),
		finishAdmission: (...args) => gateway.finishAdmission(...args),
		/** Authorize the bytes under the guide records of this grant. */
		authorizeBlob: (context, intent, admissionId, key) =>
			gateway.authorizeBlob(
				context,
				intent,
				admissionId,
				key,
				undefined,
				tokenHash,
			),
		/** Publish the bytes under the guide records of this grant. */
		commitBlob: (context, intent, ticketId, key) =>
			gateway.commitBlob(context, intent, ticketId, key, undefined, tokenHash),
	};
	const result = await executeBlobPut(
		granted,
		store,
		grant.context,
		descriptor,
		uploadGrantIdempotencyKey(tokenHash),
		{ payload_hash: grant.hash, size: grant.size },
		body,
		signal,
		responseProduction,
	);
	if (!result.ok)
		return result.failure.kind === "precondition_failed"
			? { ok: false, failure: { kind: "path_occupied" } }
			: result;
	try {
		await gateway.markTransferGrantUsed(
			tokenHash,
			"upload",
			result.response.body.etag,
		);
	} catch {
		// The receipt is durable. A retry replays it, so a lost mark changes no outcome.
	}
	return result;
}
