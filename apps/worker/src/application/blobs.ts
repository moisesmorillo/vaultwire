import type {
	AuthorizationContext,
	BlobAuthorizationResult,
	BlobDeclaration,
	BlobMetadata,
	ByteRangeSelection,
	FileFailure,
	FolderGuide,
	GuideReadOptions,
	IdempotencyKey,
	TextMutationDescriptor,
	TextMutationIntent,
	TextMutationResult,
	TextReadRequest,
} from "@vaultwire/protocol";
import { classifyFilePath } from "@vaultwire/protocol";
import {
	type AdmissionByteReservation,
	LOCAL_ADMISSION_RETRY_SECONDS,
	REST_BODY_BYTE_ALLOWANCE,
} from "@worker/application/admission-budget";
import { tryAcquireBodySlot } from "@worker/application/body-budget";
import { FileOperationDenied } from "@worker/application/files";
import type { TextVaultGateway } from "@worker/application/text-files";
import { knownFailureCompletion } from "@worker/application/vault-overload";

/** Storage-independent proof that immutable bytes match their content address. */
export interface BlobEvidence {
	/** SHA-256 digest proven by the storage adapter. */
	hash: string;
	/** Exact immutable byte count. */
	size: number;
}

/** Capabilities for immutable blob publication and verified metadata lookup. */
export interface BlobStore {
	/** Return evidence only when storage exposes a canonical SHA-256 checksum. */
	head(hash: string): Promise<BlobEvidence | undefined>;
	/** Persist request bytes only after body and stored-object verification. */
	putVerified(
		declaration: BlobDeclaration,
		body: ReadableStream<Uint8Array>,
		signal: AbortSignal,
	): Promise<BlobEvidence>;
}

/**
 * Result of an authorized current or retained blob metadata lookup. `guide` appears only on an
 * MCP-route read with the folder-guide feature on and a non-empty chain. A blob read never
 * carries a guide token.
 */
export type BlobMetadataReadResult =
	| { ok: true; body: BlobMetadata; guide?: FolderGuide }
	| { ok: false; failure: FileFailure };

/** Authority gateway for atomically publishing verified blob references. */
export interface BlobVaultGateway {
	/**
	 * Check current policy and ticket state before using external stored bytes. `guideTokens` are
	 * the MCP `guide_tokens` of the call. Only an MCP gateway forwards them. `uploadGrant` is the
	 * token hash of the signed upload grant whose `PUT` this is. Only a REST gateway forwards it,
	 * and the Vault then gates the publication on the records that the grant stored at issue.
	 */
	commitBlob(
		context: AuthorizationContext,
		intent: TextMutationIntent,
		ticketId: string,
		key?: IdempotencyKey,
		guideTokens?: readonly string[],
		uploadGrant?: string,
	): Promise<TextMutationResult>;
	/**
	 * Bind the full intent and replay a matching receipt under current policy before storage.
	 * Then the write gate runs, so a refusal stores no bytes. `guideTokens` and `uploadGrant` have
	 * the same meaning and route rules as in {@link BlobVaultGateway.commitBlob}.
	 */
	authorizeBlob(
		context: AuthorizationContext,
		intent: TextMutationIntent,
		admissionId: string,
		key?: IdempotencyKey,
		guideTokens?: readonly string[],
		uploadGrant?: string,
	): Promise<BlobAuthorizationResult>;
	/**
	 * Select immutable blob metadata under the active response ticket and current read policy.
	 * `guide` comes only from MCP reads. It asks for the guide chain of the path.
	 */
	readBlobMetadata(
		context: AuthorizationContext,
		request: TextReadRequest,
		admissionId: string,
		guide?: GuideReadOptions,
	): Promise<BlobMetadataReadResult>;
}

/** Immutable content access without platform SDK response types. */
export interface BlobContentStore extends BlobStore {
	/** Stream verified immutable bytes, or report missing storage. */
	read(
		hash: string,
		size: number,
		range?: ByteRangeSelection,
	): Promise<ReadableStream<Uint8Array>>;
}

/** Authority calls needed for one declared upload and its receipt lifetime. */
export type BlobPutGateway = Pick<
	TextVaultGateway,
	"beginMutation" | "authorizeBlob" | "commitBlob" | "finishAdmission"
>;

/**
 * Authorize declared bytes before storage and retain capacity until all started operation work settles.
 * Optional response production also holds capacity after operation cleanup.
 * An optional inherited reservation (the MCP request envelope) covers the body bytes, so the
 * body slot charges no second byte allowance. Without it the slot reserves the REST allowance.
 */
export async function executeBlobPut(
	gateway: BlobPutGateway,
	store: BlobStore,
	context: AuthorizationContext,
	descriptor: TextMutationDescriptor,
	key: IdempotencyKey | undefined,
	declaration: BlobDeclaration,
	body: ReadableStream<Uint8Array>,
	signal: AbortSignal,
	responseProduction?: Promise<void>,
	byteReservation?: AdmissionByteReservation,
): Promise<TextMutationResult> {
	const release = tryAcquireBodySlot(
		responseProduction,
		REST_BODY_BYTE_ALLOWANCE,
		byteReservation,
	);
	if (!release)
		return {
			ok: false,
			failure: {
				kind: "admission_limited",
				retry_after_seconds: LOCAL_ADMISSION_RETRY_SECONDS,
			},
		};
	try {
		const reservation = await gateway.beginMutation(context, descriptor, key);
		if (!reservation.ok) return reservation;
		const intent: TextMutationIntent = { ...descriptor, ...declaration };
		let completion: "settled" | "uncertain" = "uncertain";
		try {
			const authorization = await gateway.authorizeBlob(
				context,
				intent,
				reservation.lease.admission_id,
				key,
			);
			if (!authorization.ok) {
				completion = "settled";
				return { ok: false, failure: authorization.failure };
			}
			if ("response" in authorization) {
				completion = "settled";
				return authorization;
			}
			if (signal.aborted) {
				completion = "settled";
				return { ok: false, failure: { kind: "invalid_request" } };
			}
			await store.putVerified(declaration, body, signal);
			if (signal.aborted) {
				// Verified storage is known. No publication call starts after cancellation.
				completion = "settled";
				return { ok: false, failure: { kind: "invalid_request" } };
			}
			const result = await gateway.commitBlob(
				context,
				intent,
				authorization.ticket.id,
				key,
			);
			completion = "settled";
			return result;
		} catch (error) {
			if (error instanceof FileOperationDenied) {
				// Storage failures can follow a successful immutable write with a lost result.
				// An overload refusal can follow a delivered call, so it stays uncertain too.
				if (error.failure.kind !== "blob_storage_unavailable")
					completion = knownFailureCompletion(error);
				return { ok: false, failure: error.failure };
			}
			throw error;
		} finally {
			try {
				await gateway.finishAdmission(
					context,
					reservation.lease.admission_id,
					completion,
				);
			} catch {
				/* Preserve the known result and the original deadline on uncertain cleanup. */
			}
		}
	} finally {
		release();
	}
}

/** Declared size selects blob storage for large text, while other extensions always use blobs. */
export function usesBlobStorage(
	path: string,
	declaration: BlobDeclaration | undefined,
): boolean {
	return (
		classifyFilePath(path) === "other" || (declaration?.size ?? 0) > 1_000_000
	);
}
