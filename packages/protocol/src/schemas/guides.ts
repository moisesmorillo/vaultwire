import { ETagSchema } from "@protocol/schemas/etag";
import { PathSchema } from "@protocol/schemas/path";
import { z } from "zod";

/**
 * Fixed folder-guide bounds. `maxChain` is the number of guides that one chain reports.
 * `maxGuideBytes` is the largest usable guide, in UTF-8 bytes of `files.size`. `maxTokenLength`
 * is the longest guide token in characters. That token has a 538-byte payload and a 32-byte MAC,
 * in unpadded base64url after the `gt1.` prefix.
 */
export const FOLDER_GUIDE_LIMITS = Object.freeze({
	maxChain: 8,
	maxGuideBytes: 65_536,
	maxTokenLength: 766,
} as const);

/**
 * Why a guide in a chain is not usable. `too_large`: the guide has more than `maxGuideBytes`
 * UTF-8 bytes. `blob`: the Vault stores the guide as a blob, not inline. `chain_too_long`: the
 * chain has more than `maxChain` guides, and the path is the first guide that does not fit.
 */
export const FolderGuideProblemReasonSchema = z.enum([
	"too_large",
	"blob",
	"chain_too_long",
]);

/** One unusable guide path and its reason. It never holds content, an ETag, or a token. */
export const FolderGuideProblemSchema = z
	.object({ path: PathSchema, reason: FolderGuideProblemReasonSchema })
	.strict();

/**
 * Folder guides that apply to the path of an MCP read. `chain` holds the live guide paths from
 * the vault root down to the folder of the path, nearest the root first, at most `maxChain`.
 * `problems` lists the unusable guides in chain order and, last, at most one `chain_too_long`
 * entry. A read result carries this object only when `chain` or `problems` is not empty.
 */
export const FolderGuideSchema = z
	.object({
		chain: z.array(PathSchema).max(FOLDER_GUIDE_LIMITS.maxChain),
		problems: z
			.array(FolderGuideProblemSchema)
			.max(FOLDER_GUIDE_LIMITS.maxChain + 1)
			.optional(),
	})
	.strict();

/**
 * Server-issued proof that one MCP grant received the full text of one guide revision:
 * `gt1.<payload>.<mac>`, both parts unpadded base64url. The worker decodes and verifies it. This
 * schema checks only its outer shape.
 */
export const GuideTokenSchema = z
	.string()
	.max(FOLDER_GUIDE_LIMITS.maxTokenLength)
	.regex(/^gt1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);

/**
 * Guide options of one MCP content read RPC. `token` asks for a guide token. The Vault signs one
 * only when the read is a full, unconditional or matching-ETag read of a usable guide. `etag` is
 * the ETag that the MCP caller supplied, so a stale-ETag read gets no token. The REST route never
 * sends these options, and the Vault ignores them for it.
 */
export const GuideReadOptionsSchema = z
	.object({ token: z.boolean(), etag: ETagSchema.optional() })
	.strict();
