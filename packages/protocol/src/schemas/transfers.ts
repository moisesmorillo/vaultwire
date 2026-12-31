import { AuthorizationContextSchema } from "@protocol/schemas/admission";
import { MAX_BLOB_BYTES } from "@protocol/schemas/blobs";
import { EpochSchema, ETagSchema } from "@protocol/schemas/etag";
import { FileFailureSchema } from "@protocol/schemas/files";
import { PathSchema } from "@protocol/schemas/path";
import * as z from "zod";

/**
 * One signed capability token: 32 random bytes as unpadded base64url, so exactly 43 characters.
 * The token is the only credential of a transfer URL. The Worker never stores or logs it.
 */
export const TransferTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** Lowercase hexadecimal SHA-256 digest of the token's ASCII text: the stored grant key. */
export const TransferTokenHashSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** Direction of one transfer grant: `upload` for `PUT /v1/uploads`, `download` for `GET /v1/downloads`. */
export const TransferGrantKindSchema = z.enum(["upload", "download"]);

/** Lowercase hexadecimal SHA-256 digest of the transferred bytes. */
const TransferDigestSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** Byte count of one transfer, at most the blob limit. */
const TransferSizeSchema = z
	.number()
	.int()
	.nonnegative()
	.safe()
	.max(MAX_BLOB_BYTES);

/**
 * Internal Worker-to-Vault request that stores one grant under the token hash.
 * An upload grant binds the create-only path, the epoch, and the declared bytes. A download grant
 * binds the exact current ETag and the stored bytes that the read observed.
 */
export const TransferGrantIssueRequestSchema = z.discriminatedUnion("kind", [
	z
		.object({
			kind: z.literal("upload"),
			token_hash: TransferTokenHashSchema,
			path: PathSchema,
			epoch: EpochSchema,
			hash: TransferDigestSchema,
			size: TransferSizeSchema.positive(),
		})
		.strict(),
	z
		.object({
			kind: z.literal("download"),
			token_hash: TransferTokenHashSchema,
			path: PathSchema,
			etag: ETagSchema,
			hash: TransferDigestSchema,
			size: TransferSizeSchema,
		})
		.strict(),
]);

/** Issue result: the grant expiry in Unix milliseconds, or a canonical refusal. */
export const TransferGrantIssueResultSchema = z.discriminatedUnion("ok", [
	z
		.object({ ok: z.literal(true), expires_at: z.number().int().safe() })
		.strict(),
	z.object({ ok: z.literal(false), failure: FileFailureSchema }).strict(),
]);

/**
 * One stored grant as the capability routes see it. `context` is the issuing client, grant, and
 * scopes, which every later authority call uses again. `etag` is the bound ETag of a download
 * grant, the stored receipt ETag of a completed upload, and `null` for an open upload.
 */
export const TransferGrantSchema = z
	.object({
		kind: TransferGrantKindSchema,
		context: AuthorizationContextSchema,
		path: PathSchema,
		epoch: EpochSchema,
		hash: TransferDigestSchema,
		size: TransferSizeSchema,
		etag: ETagSchema.nullable(),
	})
	.strict();

/** Lookup result: the live grant, or a canonical refusal (`not_found`, `revoked`, `forbidden_scope`). */
export const TransferGrantLookupResultSchema = z.discriminatedUnion("ok", [
	z.object({ ok: z.literal(true), grant: TransferGrantSchema }).strict(),
	z.object({ ok: z.literal(false), failure: FileFailureSchema }).strict(),
]);

/**
 * Build the URL schema of one capability route: an HTTPS origin, no query, fragment, or user
 * information, and the exact path `/v1/<route>/<token>`.
 */
function transferUrlSchema(route: "uploads" | "downloads") {
	return z
		.string()
		.url()
		.refine((value) => {
			try {
				const url = new URL(value);
				const prefix = `/v1/${route}/`;
				return (
					url.protocol === "https:" &&
					!url.search &&
					!url.hash &&
					!url.username &&
					!url.password &&
					url.pathname.startsWith(prefix) &&
					TransferTokenSchema.safeParse(url.pathname.slice(prefix.length))
						.success
				);
			} catch {
				return false;
			}
		});
}

/** One-use upload URL that `begin_attachment_upload` returns. */
export const TransferUploadUrlSchema = transferUrlSchema("uploads");

/** One-use download URL that `read_attachment` returns in `url` mode. */
export const TransferDownloadUrlSchema = transferUrlSchema("downloads");
