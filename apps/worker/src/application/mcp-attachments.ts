import type {
	AdmissionCompletion,
	AuthorizationContext,
	McpListAttachmentsInput,
	McpListAttachmentsResult,
	McpReadAttachmentInput,
	McpReadAttachmentResult,
	McpReadAttachmentUrlResult,
} from "@vaultwire/protocol";
import {
	classifyFilePath,
	EMPTY_PAYLOAD_HASH,
	encodeBase64,
	MAX_MCP_ATTACHMENT_BYTES,
} from "@vaultwire/protocol";
import {
	type AttachmentTransferGateway,
	issueAttachmentDownloadUrl,
} from "@worker/application/attachment-transfers";
import type { BlobContentStore } from "@worker/application/blobs";
import {
	listMcpManifestEntries,
	type McpNotesGateway,
	type McpReadOutcome,
	noteBridgeUrl,
	ownedMcpReadOutcome,
} from "@worker/application/mcp-notes";
import { compilePathGlob } from "@worker/application/path-glob";
import type { TextVaultGateway } from "@worker/application/text-files";
import { unexpectedFailure } from "@worker/application/vault-overload";

/** Fallback media type for an extension outside `ATTACHMENT_CONTENT_TYPES`. */
const DEFAULT_ATTACHMENT_CONTENT_TYPE = "application/octet-stream";

/**
 * Closed map from a lowercase final extension to the media type that MCP results report.
 * The type is a hint for clients. Storage keeps raw bytes and never records a media type.
 */
const ATTACHMENT_CONTENT_TYPES: ReadonlyMap<string, string> = new Map([
	["pdf", "application/pdf"],
	["png", "image/png"],
	["jpg", "image/jpeg"],
	["jpeg", "image/jpeg"],
	["gif", "image/gif"],
	["webp", "image/webp"],
	["svg", "image/svg+xml"],
	["heic", "image/heic"],
	["mp3", "audio/mpeg"],
	["m4a", "audio/mp4"],
	["wav", "audio/wav"],
	["ogg", "audio/ogg"],
	["mp4", "video/mp4"],
	["mov", "video/quicktime"],
	["webm", "video/webm"],
	["zip", "application/zip"],
	["txt", "text/plain"],
	["json", "application/json"],
	["csv", "text/csv"],
]);

/**
 * Media types that MCP clients can show as an `image` content item.
 * SVG and HEIC stay out, because many clients do not render them.
 */
const MCP_IMAGE_CONTENT_TYPES: ReadonlySet<string> = new Set([
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
]);

/**
 * Return the media type for an attachment path from its final extension, ASCII case-insensitive.
 * An unknown extension, or a name without an extension, returns `application/octet-stream`.
 */
export function attachmentContentType(path: string): string {
	const name = path.slice(path.lastIndexOf("/") + 1);
	const dot = name.lastIndexOf(".");
	if (dot <= 0) return DEFAULT_ATTACHMENT_CONTENT_TYPE;
	return (
		ATTACHMENT_CONTENT_TYPES.get(name.slice(dot + 1).toLowerCase()) ??
		DEFAULT_ATTACHMENT_CONTENT_TYPE
	);
}

/** Return true when MCP clients can show the media type as an `image` content item. */
export function isMcpImageContentType(contentType: string): boolean {
	return MCP_IMAGE_CONTENT_TYPES.has(contentType);
}

/**
 * List live attachments within the shared MCP list budget.
 * An attachment is a path that is not Markdown, Canvas, or Base, so it always uses blob storage.
 * The list skips tombstones. `prefix` and `glob` combine with AND, as in `list_notes`. Rows
 * have the bridge URL unless `include_url` is false.
 */
export async function listMcpAttachments(
	gateway: McpNotesGateway,
	identity: AuthorizationContext,
	input: McpListAttachmentsInput,
	signal?: AbortSignal,
	publicWorkerOrigin?: string,
): Promise<McpReadOutcome<Pick<McpListAttachmentsResult, "entries">>> {
	const matcher =
		input.glob === undefined ? undefined : compilePathGlob(input.glob);
	const includeUrl = input.include_url !== false;
	return listMcpManifestEntries(
		gateway,
		identity,
		signal,
		(row) =>
			!row.deleted &&
			classifyFilePath(row.path) === "other" &&
			(input.prefix === undefined || row.path.startsWith(input.prefix)) &&
			(matcher === undefined || matcher.matches(row.path)),
		(row): McpListAttachmentsResult["entries"][number] => ({
			path: row.path,
			size: row.size,
			content_type: attachmentContentType(row.path),
			etag: row.etag,
			...noteBridgeUrl(row.path, publicWorkerOrigin, includeUrl),
		}),
	);
}

/**
 * Read exactly `size` immutable bytes from blob storage into one buffer of that size.
 * Throws when storage yields more or fewer bytes, so a result never holds a partial or
 * oversize file. Cancellation cancels the storage stream and joins that cancellation.
 */
async function readExactBlobBytes(
	store: BlobContentStore,
	hash: string,
	size: number,
	signal?: AbortSignal,
): Promise<Uint8Array> {
	const reader = (await store.read(hash, size)).getReader();
	const bytes = new Uint8Array(size);
	let offset = 0;
	let cancellation: Promise<void> | undefined;
	/** Retain the first native cancellation promise until blob cleanup settles. */
	const abortRead = () => {
		cancellation ??= reader.cancel(signal?.reason);
		void cancellation.catch(() => undefined);
	};
	if (signal?.aborted) abortRead();
	else signal?.addEventListener("abort", abortRead, { once: true });
	try {
		for (;;) {
			if (signal?.aborted)
				throw new DOMException("Request aborted", "AbortError");
			const item = await reader.read();
			if (signal?.aborted)
				throw new DOMException("Request aborted", "AbortError");
			if (item.done) break;
			if (offset + item.value.byteLength > size)
				throw new Error("Blob storage returned more bytes than its size");
			bytes.set(item.value, offset);
			offset += item.value.byteLength;
		}
		if (offset !== size)
			throw new Error("Blob storage returned fewer bytes than its size");
		return bytes;
	} finally {
		signal?.removeEventListener("abort", abortRead);
		abortRead();
		await cancellation?.catch(() => undefined);
		reader.releaseLock();
	}
}

/** One `read_attachment` value without its epoch: inline bytes, or a download URL in `url` mode. */
export type McpReadAttachmentValue =
	| Omit<McpReadAttachmentResult, "epoch">
	| Omit<McpReadAttachmentUrlResult, "epoch">;

/**
 * Read one current attachment under one durable read admission.
 * A missing path or a tombstone returns `not_found`. A supplied `etag` that is not current
 * returns `precondition_failed` with the current `etag`, `hash`, and `deleted`.
 * In `inline` mode (the default), a stored size above `MAX_MCP_ATTACHMENT_BYTES` returns
 * `result_too_large`. The size check uses metadata, before any storage read. The read buffers at
 * most the stored size. In `url` mode, the read stores a one-use download grant bound to the
 * observed ETag and returns its URL and expiry, without a storage read. Read ownership transfers
 * with the outcome, like `read_note`.
 */
export async function readMcpAttachment(
	gateway: Pick<
		TextVaultGateway,
		"authorize" | "readBlobMetadata" | "finishAdmission"
	> &
		Pick<AttachmentTransferGateway, "issueTransferGrant">,
	identity: AuthorizationContext,
	input: McpReadAttachmentInput,
	store: BlobContentStore,
	signal?: AbortSignal,
	publicWorkerOrigin?: string,
): Promise<McpReadOutcome<McpReadAttachmentValue>> {
	const begun = await gateway.authorize(identity, {
		op: "read",
		paths: [input.path],
		precondition: { kind: "none" },
		payload_hash: EMPTY_PAYLOAD_HASH,
		size: 0,
	});
	if (!begun.ok) return { ok: false, failure: begun.failure };
	let completion: AdmissionCompletion = "settled";
	let outcome: McpReadOutcome<McpReadAttachmentValue>;
	try {
		outcome = await (async () => {
			if (signal?.aborted)
				return { ok: false, failure: { kind: "invalid_request" } };
			completion = "uncertain";
			const blob = await gateway.readBlobMetadata(
				identity,
				{ path: input.path },
				begun.ticket.id,
			);
			completion = "settled";
			if (signal?.aborted)
				throw new DOMException("Request aborted", "AbortError");
			if (!blob.ok) return { ok: false, failure: blob.failure };
			const metadata = blob.body;
			if (input.etag !== undefined && input.etag !== metadata.etag)
				return {
					ok: false,
					failure: {
						kind: "precondition_failed",
						etag: metadata.etag,
						hash: metadata.hash,
						deleted: metadata.deleted,
					},
				};
			if (metadata.deleted)
				return { ok: false, failure: { kind: "not_found" } };
			const bridge = noteBridgeUrl(
				input.path,
				publicWorkerOrigin,
				input.include_url !== false,
			);
			if (input.mode === "url") {
				// The grant call does not use the read ticket, so the completion stays settled.
				const issued = await issueAttachmentDownloadUrl(
					gateway,
					identity,
					{
						path: input.path,
						etag: metadata.etag,
						hash: metadata.hash,
						size: metadata.size,
					},
					publicWorkerOrigin,
				);
				if (!issued.ok) return { ok: false, failure: issued.failure };
				return {
					ok: true,
					epoch: metadata.etag.slice(1, 33),
					value: {
						path: input.path,
						etag: metadata.etag,
						size: metadata.size,
						content_type: attachmentContentType(input.path),
						download_url: issued.download_url,
						expires_at: issued.expires_at,
						...bridge,
					},
				};
			}
			if (metadata.size > MAX_MCP_ATTACHMENT_BYTES)
				return { ok: false, failure: { kind: "result_too_large" } };
			const bytes = await readExactBlobBytes(
				store,
				metadata.hash,
				metadata.size,
				signal,
			);
			return {
				ok: true,
				epoch: metadata.etag.slice(1, 33),
				value: {
					path: input.path,
					etag: metadata.etag,
					size: metadata.size,
					content_type: attachmentContentType(input.path),
					content_base64: encodeBase64(bytes),
					...bridge,
				},
			};
		})();
	} catch (error) {
		outcome = {
			ok: false,
			failure: signal?.aborted
				? { kind: "invalid_request" }
				: unexpectedFailure(error),
		};
	}
	return ownedMcpReadOutcome(outcome, completion, (effectiveCompletion) =>
		gateway.finishAdmission(identity, begun.ticket.id, effectiveCompletion),
	);
}
