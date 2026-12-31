import { strictBase64DecodedLength } from "@protocol/codecs/base64";
import { classifyFilePath } from "@protocol/codecs/files";
import { formatObsidianUri } from "@protocol/codecs/path";
import { AppendHeadingTextSchema } from "@protocol/schemas/append";
import { BaseValidationResultSchema } from "@protocol/schemas/bases";
import { MAX_BLOB_BYTES } from "@protocol/schemas/blobs";
import { FullTextContentSchema } from "@protocol/schemas/content";
import {
	EditChangesSchema,
	MAX_NOTE_REPLACEMENTS,
	NoteReplacementSchema,
	TaskBlockIdSchema,
	TaskDateSchema,
	TaskTextSchema,
} from "@protocol/schemas/edits";
import { EpochSchema, ETagSchema } from "@protocol/schemas/etag";
import { FileHttpFailureSchema } from "@protocol/schemas/files";
import {
	FolderGuideSchema,
	GuideTokenSchema,
	GuideTokensInputSchema,
} from "@protocol/schemas/guides";
import { IdempotencyKeySchema } from "@protocol/schemas/idempotency";
import { PathSchema } from "@protocol/schemas/path";
import { HistoryPageEntrySchema } from "@protocol/schemas/reads";
import {
	MAX_SEARCH_PREFIXES,
	SearchLimitSchema,
	SearchPrefixSchema,
	SearchQueryListSchema,
	SearchQuerySchema,
	SearchScopeSchema,
	VaultSearchHitSchema,
} from "@protocol/schemas/search";
import {
	TransferDownloadUrlSchema,
	TransferUploadUrlSchema,
} from "@protocol/schemas/transfers";
import * as z from "zod";

/** Require a canonical path whose final component is a native Base file. */
const McpBasePathSchema = PathSchema.refine(
	(path) => classifyFilePath(path) === "base",
	{ message: "Path must end with .base" },
);

/** Keep authored or validated Base input within its UTF-8 parser budget. */
const McpBaseContentSchema = z
	.string()
	.refine((content) => new TextEncoder().encode(content).byteLength <= 65_536, {
		message: "Base content exceeds 65536 UTF-8 bytes",
	});

/** Strict Base-only listing request with the same bounded prefix semantics as note listing. */
export const McpListBasesInputSchema = z
	.object({
		prefix: z.string().max(1024).optional(),
		include_large: z.boolean().optional(),
	})
	.strict();

/** Strict Base-only read with revision pinning and bounded UTF-16 fragments. */
export const McpReadBaseInputSchema = z
	.object({
		path: McpBasePathSchema,
		etag: ETagSchema.optional(),
		offset: z.number().int().nonnegative().max(1_000_000).optional(),
		length: z.number().int().positive().max(1_000_000).optional(),
	})
	.strict();

/** Create-only Base write request bound to an explicit current epoch. */
export const McpCreateBaseInputSchema = z
	.object({
		path: McpBasePathSchema,
		content: McpBaseContentSchema,
		epoch: EpochSchema,
		idempotency_key: IdempotencyKeySchema.optional(),
		guide_tokens: GuideTokensInputSchema.optional(),
	})
	.strict();

/** Exact-revision Base replacement request. */
export const McpUpdateBaseInputSchema = z
	.object({
		path: McpBasePathSchema,
		content: McpBaseContentSchema,
		etag: ETagSchema,
		idempotency_key: IdempotencyKeySchema.optional(),
		guide_tokens: GuideTokensInputSchema.optional(),
	})
	.strict();

/** Exact-revision Base tombstone request. */
export const McpDeleteBaseInputSchema = z
	.object({
		path: McpBasePathSchema,
		etag: ETagSchema,
		guide_tokens: GuideTokensInputSchema.optional(),
	})
	.strict();

/** Structural validation request with no storage or persistence effects. */
export const McpValidateBaseInputSchema = z
	.object({ content: McpBaseContentSchema })
	.strict();

/** Most wildcard tokens that one list glob may hold. A run of `*` counts once, each `?` counts once. */
export const MAX_GLOB_WILDCARDS = 16;

/**
 * Full-path glob for `list_notes`, at most 256 UTF-16 units and 16 wildcard tokens.
 * `*` matches inside one path segment, `**` (or a longer run of `*`) crosses segments, `?` matches
 * one character except `/`, and every other character is literal and case-sensitive.
 */
export const McpListGlobSchema = z
	.string()
	.min(1)
	.max(256)
	.refine(
		(glob) => (glob.match(/\*+|\?/g)?.length ?? 0) <= MAX_GLOB_WILDCARDS,
		{ message: `glob has more than ${MAX_GLOB_WILDCARDS} wildcards` },
	);

/**
 * Validate note-list filters and the optional HTTPS bridge URL switch.
 *
 * The MCP application includes eligible URLs when this field is absent or true.
 * False omits the URL field. `prefix` and `glob` combine with AND.
 */
export const McpListNotesInputSchema = z
	.object({
		prefix: z.string().max(1024).optional(),
		glob: McpListGlobSchema.optional(),
		include_large: z.boolean().optional(),
		include_url: z.boolean().optional(),
	})
	.strict();

/**
 * Validate one path, an optional revision-pinned UTF-16 fragment, and URL policy.
 *
 * The MCP application includes the bridge URL unless callers set the switch false.
 * `exclude_frontmatter` true returns only body text of the full-note `offset`/`length` window.
 */
export const McpReadNoteInputSchema = z
	.object({
		path: PathSchema,
		etag: ETagSchema.optional(),
		offset: z.number().int().nonnegative().max(1_000_000).optional(),
		length: z.number().int().positive().max(1_000_000).optional(),
		include_url: z.boolean().optional(),
		exclude_frontmatter: z.boolean().optional(),
	})
	.strict();

/**
 * Validate literal search bounds, the optional filters, and the HTTPS bridge URL switch.
 *
 * The MCP application includes eligible URLs when this field is absent or true.
 * `query` is one string or a list of 1 to 5; a list matches any of them.
 * `prefix` is one path prefix or a list of 1 to 16. Without any filter the result is unchanged.
 */
export const McpSearchNotesInputSchema = z
	.object({
		query: z.union([SearchQuerySchema, SearchQueryListSchema]),
		limit: SearchLimitSchema.optional(),
		include_url: z.boolean().optional(),
		prefix: z
			.union([
				SearchPrefixSchema,
				z.array(SearchPrefixSchema).min(1).max(MAX_SEARCH_PREFIXES),
			])
			.optional(),
		whole_word: z.boolean().optional(),
		scope: SearchScopeSchema.optional(),
		include_heading: z.boolean().optional(),
	})
	.strict();

/** Validate a history request for one canonical vault path. */
export const McpGetHistoryInputSchema = z.object({ path: PathSchema }).strict();

/** Strict create-only MCP note request with an explicit vault generation. */
export const McpCreateNoteInputSchema = z
	.object({
		path: PathSchema,
		content: FullTextContentSchema,
		epoch: EpochSchema,
		idempotency_key: IdempotencyKeySchema.optional(),
		guide_tokens: GuideTokensInputSchema.optional(),
	})
	.strict();

/** Exact-revision replacement request. */
export const McpUpdateNoteInputSchema = z
	.object({
		path: PathSchema,
		content: FullTextContentSchema,
		etag: ETagSchema,
		idempotency_key: IdempotencyKeySchema.optional(),
		guide_tokens: GuideTokensInputSchema.optional(),
	})
	.strict();

/** Append request bound to the caller's explicit epoch and required receipt key. */
export const McpAppendToNoteInputSchema = z
	.object({
		path: PathSchema,
		text: FullTextContentSchema,
		epoch: EpochSchema,
		idempotency_key: IdempotencyKeySchema,
		guide_tokens: GuideTokensInputSchema.optional(),
	})
	.strict();

/** Exact-revision delete request. */
export const McpDeleteNoteInputSchema = z
	.object({
		path: PathSchema,
		etag: ETagSchema,
		guide_tokens: GuideTokensInputSchema.optional(),
	})
	.strict();

/**
 * Server-computed exact replacement at the observed ETag with a required retry key.
 * Use exactly one form: `old_string` with `new_string` (and optional `replace_all`), or `edits`,
 * an ordered list of 1 to 50 replacements applied all-or-nothing.
 */
export const McpReplaceInNoteInputSchema = z
	.object({
		path: PathSchema,
		etag: ETagSchema,
		old_string: FullTextContentSchema.optional(),
		new_string: FullTextContentSchema.optional(),
		replace_all: z.boolean().optional(),
		edits: z
			.array(NoteReplacementSchema)
			.min(1)
			.max(MAX_NOTE_REPLACEMENTS)
			.optional(),
		idempotency_key: IdempotencyKeySchema,
		guide_tokens: GuideTokensInputSchema.optional(),
	})
	.strict()
	.superRefine((input, ctx) => {
		const single =
			input.old_string !== undefined ||
			input.new_string !== undefined ||
			input.replace_all !== undefined;
		if (single === (input.edits !== undefined)) {
			ctx.addIssue({
				code: "custom",
				message: "use either old_string and new_string or edits",
			});
			return;
		}
		if (!single) return;
		const item = NoteReplacementSchema.safeParse({
			old_string: input.old_string,
			new_string: input.new_string,
			replace_all: input.replace_all,
		});
		if (!item.success)
			for (const issue of item.error.issues)
				ctx.addIssue({
					code: "custom",
					message: issue.message,
					path: issue.path,
				});
	});

/**
 * Toggle one task list item at the observed ETag with a required retry key.
 * Use exactly one selector: `task` (exact description text) or `block_id` (without `^`).
 * `date` is the done date for `done: true`. Without it the server uses the UTC date.
 */
export const McpSetTaskInputSchema = z
	.object({
		path: PathSchema,
		etag: ETagSchema,
		task: TaskTextSchema.optional(),
		block_id: TaskBlockIdSchema.optional(),
		done: z.boolean(),
		date: TaskDateSchema.optional(),
		idempotency_key: IdempotencyKeySchema,
		guide_tokens: GuideTokensInputSchema.optional(),
	})
	.strict()
	.superRefine((input, ctx) => {
		if ((input.task === undefined) === (input.block_id === undefined))
			ctx.addIssue({
				code: "custom",
				message: "use exactly one of task or block_id",
			});
	});

/**
 * Read one Markdown heading section of the current note revision.
 * The heading rule is the `append_under_heading` rule. `include_subheadings` defaults to true.
 */
export const McpReadSectionInputSchema = z
	.object({
		path: PathSchema,
		heading: AppendHeadingTextSchema,
		include_subheadings: z.boolean().optional(),
		include_url: z.boolean().optional(),
	})
	.strict();

/** Restore request with both selected source and exact current revision ETags. */
export const McpRestoreNoteInputSchema = z
	.object({
		path: PathSchema,
		source_etag: ETagSchema,
		current_etag: ETagSchema,
		as_conflict_copy: z.boolean().optional(),
		guide_tokens: GuideTokensInputSchema.optional(),
	})
	.strict();

/** Largest decoded attachment that one MCP upload or read carries, in bytes. */
export const MAX_MCP_ATTACHMENT_BYTES = 1_000_000;

/** Longest base64 text that can decode to `MAX_MCP_ATTACHMENT_BYTES`, in characters. */
const MAX_MCP_ATTACHMENT_BASE64_LENGTH =
	4 * Math.ceil(MAX_MCP_ATTACHMENT_BYTES / 3);

/**
 * Require a canonical path that is not a Markdown, Canvas, or Base file.
 * Only these "other" paths use blob storage at every size (spec section 5.4).
 */
export const McpAttachmentPathSchema = PathSchema.refine(
	(path) => classifyFilePath(path) === "other",
	{ message: "Path must not end with .md, .canvas, or .base" },
);

/**
 * Strict standard base64 text of at most `MAX_MCP_ATTACHMENT_BYTES` decoded bytes.
 * `.max` publishes the encoded length bound as `maxLength` in the tool JSON schema. The
 * refinement repeats that bound first, so oversize text never reaches the strictness check.
 * A size failure carries `params.failure: "blob_too_large"`, which the Worker maps to the public
 * `blob_too_large` code. Text that is not strict base64 is an ordinary invalid request.
 */
export const McpAttachmentBase64Schema = z
	.string()
	.max(MAX_MCP_ATTACHMENT_BASE64_LENGTH)
	.superRefine((value, ctx) => {
		if (value.length > MAX_MCP_ATTACHMENT_BASE64_LENGTH) {
			ctx.addIssue({
				code: "custom",
				message: "attachment is larger than the size limit",
				params: { failure: "blob_too_large" },
			});
			return;
		}
		const size = strictBase64DecodedLength(value);
		if (size === undefined) {
			ctx.addIssue({ code: "custom", message: "text is not strict base64" });
			return;
		}
		if (size > MAX_MCP_ATTACHMENT_BYTES)
			ctx.addIssue({
				code: "custom",
				message: "attachment is larger than the size limit",
				params: { failure: "blob_too_large" },
			});
	});

/** Lowercase hexadecimal SHA-256 digest of attachment bytes. */
const McpAttachmentDigestSchema = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * List live attachments (paths that are not Markdown, Canvas, or Base).
 * `prefix` and `glob` have the `list_notes` meaning and combine with AND. The MCP application
 * includes eligible URLs when `include_url` is absent or true.
 */
export const McpListAttachmentsInputSchema = z
	.object({
		prefix: z.string().max(1024).optional(),
		glob: McpListGlobSchema.optional(),
		include_url: z.boolean().optional(),
	})
	.strict();

/**
 * Create-only attachment upload at an absent path in the supplied vault epoch.
 * An optional `sha256` must equal the digest of the decoded bytes.
 */
export const McpUploadAttachmentInputSchema = z
	.object({
		path: McpAttachmentPathSchema,
		epoch: EpochSchema,
		content_base64: McpAttachmentBase64Schema,
		sha256: McpAttachmentDigestSchema.optional(),
		idempotency_key: IdempotencyKeySchema.optional(),
		guide_tokens: GuideTokensInputSchema.optional(),
	})
	.strict();

/**
 * Read one current attachment. A supplied `etag` must equal the current ETag.
 * The MCP application includes the bridge URL unless `include_url` is false.
 * `mode` is `inline` when absent: the bytes come as base64. `url` returns a one-use download
 * URL instead, for any size up to the blob limit.
 */
export const McpReadAttachmentInputSchema = z
	.object({
		path: McpAttachmentPathSchema,
		etag: ETagSchema.optional(),
		include_url: z.boolean().optional(),
		mode: z.enum(["inline", "url"]).optional(),
	})
	.strict();

/**
 * Declared byte count of one upload: a positive integer of at most `MAX_BLOB_BYTES`.
 * `.max` publishes the bound as `maximum` in the tool JSON schema. A value above the bound also
 * carries `params.failure: "blob_too_large"`, which the Worker maps to the public code.
 */
const McpTransferSizeSchema = z
	.number()
	.int()
	.positive()
	.safe()
	.max(MAX_BLOB_BYTES)
	.superRefine((size, ctx) => {
		if (size > MAX_BLOB_BYTES)
			ctx.addIssue({
				code: "custom",
				message: "attachment is larger than the size limit",
				params: { failure: "blob_too_large" },
			});
	});

/**
 * Ask for one signed upload URL. The grant is create-only at `path` in `epoch` and binds the
 * declared `sha256` digest and `size` in bytes. `guide_tokens` prove the folder guides of `path`;
 * the grant keeps that proof, and the upload publishes only while the guides are unchanged.
 */
export const McpBeginAttachmentUploadInputSchema = z
	.object({
		path: McpAttachmentPathSchema,
		epoch: EpochSchema,
		sha256: McpAttachmentDigestSchema,
		size: McpTransferSizeSchema,
		guide_tokens: GuideTokensInputSchema.optional(),
	})
	.strict();

/** JSON Schema projection of the canonical attachment listing request. */
export const McpListAttachmentsToolSchema = z.toJSONSchema(
	McpListAttachmentsInputSchema,
);
/** JSON Schema projection of the canonical create-only attachment upload request. */
export const McpUploadAttachmentToolSchema = z.toJSONSchema(
	McpUploadAttachmentInputSchema,
);
/** JSON Schema projection of the canonical attachment read request. */
export const McpReadAttachmentToolSchema = z.toJSONSchema(
	McpReadAttachmentInputSchema,
);
/** JSON Schema projection of the canonical upload URL request. */
export const McpBeginAttachmentUploadToolSchema = z.toJSONSchema(
	McpBeginAttachmentUploadInputSchema,
);

/** JSON Schema keywords whose value is one subschema. */
const SUBSCHEMA_KEYWORDS = [
	"items",
	"additionalProperties",
	"not",
	"if",
	"then",
	"else",
	"contains",
	"propertyNames",
	"unevaluatedItems",
	"unevaluatedProperties",
] as const;
/** JSON Schema keywords whose value is a list of subschemas. */
const SUBSCHEMA_LIST_KEYWORDS = [
	"prefixItems",
	"anyOf",
	"oneOf",
	"allOf",
] as const;
/** JSON Schema keywords whose value maps names to subschemas. Map keys are names, not keywords. */
const SUBSCHEMA_MAP_KEYWORDS = [
	"properties",
	"patternProperties",
	"$defs",
	"definitions",
	"dependentSchemas",
] as const;

/**
 * Remove `additionalProperties: false` from one JSON Schema node and from every subschema below
 * it, in place. The walk follows only schema positions, so a property named like a keyword
 * stays a name. A schema-valued `additionalProperties` stays and is walked. Boolean and
 * non-object values are left as they are.
 */
function openObjectNodes(node: unknown): void {
	if (typeof node !== "object" || node === null || Array.isArray(node)) return;
	const schema = node as Record<string, unknown>;
	if (schema.additionalProperties === false) delete schema.additionalProperties;
	for (const keyword of SUBSCHEMA_KEYWORDS) openObjectNodes(schema[keyword]);
	for (const keyword of SUBSCHEMA_LIST_KEYWORDS) {
		const list = schema[keyword];
		if (Array.isArray(list)) for (const child of list) openObjectNodes(child);
	}
	for (const keyword of SUBSCHEMA_MAP_KEYWORDS) {
		const map = schema[keyword];
		if (typeof map === "object" && map !== null && !Array.isArray(map))
			for (const child of Object.values(map)) openObjectNodes(child);
	}
}

/**
 * Project a strict Zod result schema to the open JSON Schema that MCP `tools/list` publishes as
 * an output schema.
 *
 * Compatibility rule: output fields are additive. Clients cache the tool list, so a client can
 * check a new result against an older published schema. So the projection removes
 * `additionalProperties: false` from every object node: the top level, nested objects, array
 * items, union branches, and `$defs`. It walks the finished `z.toJSONSchema` document, not the
 * zod `override` hook, because zod does not run `override` on a schema that is the parent of a
 * described or identified copy. A schema-valued `additionalProperties` (a `z.record` value
 * schema) stays. The Zod schema itself stays strict and is the canonical contract. Tests parse
 * real results against it. Input schemas never use this projection and stay strict.
 *
 * The walk assumes the default JSON Schema 2020-12 target of `z.toJSONSchema` and knows only its
 * subschema keywords. A published output schema must not use `oneOf`: once its branches are
 * open, one value can match more than one branch, and `oneOf` then rejects it. Unions use
 * `anyOf`, and a protocol test checks that no published output schema contains `oneOf`.
 *
 * @param schema - The strict canonical result schema.
 * @returns A new JSON Schema document. The Zod schema does not change.
 */
export function toAdditiveOutputJsonSchema(schema: z.ZodType) {
	const projected = z.toJSONSchema(schema);
	openObjectNodes(projected);
	return projected;
}

/** One bounded epoch-bearing mutation receipt. */
export const McpMutationOutputSchema = z
	.object({
		epoch: EpochSchema,
		etag: ETagSchema,
	})
	.strict();

/**
 * Open (additive) JSON Schema projection of the epoch-bearing mutation receipt, published as the
 * MCP output schema. It allows unknown fields at every object level (see
 * `toAdditiveOutputJsonSchema`).
 */
export const McpMutationOutputToolSchema = toAdditiveOutputJsonSchema(
	McpMutationOutputSchema,
);

/**
 * Receipt of `append_under_heading`, `replace_in_note`, and `set_task`. A new commit adds the
 * bounded `changes` evidence; a replay of an earlier commit adds `replayed: true` and no `changes`.
 */
export const McpPartialEditOutputSchema = McpMutationOutputSchema.extend({
	replayed: z.literal(true).optional(),
	changes: EditChangesSchema.optional(),
})
	.strict()
	.superRefine((output, ctx) => {
		if (output.replayed === true && output.changes !== undefined)
			ctx.addIssue({
				code: "custom",
				message: "a replayed receipt has no changes",
			});
	});

/**
 * Open (additive) JSON Schema projection of the partial-edit receipt with its optional change
 * evidence, published as the MCP output schema. It allows unknown fields at every object level
 * (see `toAdditiveOutputJsonSchema`).
 */
export const McpPartialEditOutputToolSchema = toAdditiveOutputJsonSchema(
	McpPartialEditOutputSchema,
);

/** JSON Schema projection of the canonical Base listing request. */
export const McpListBasesToolSchema = z.toJSONSchema(McpListBasesInputSchema);
/** JSON Schema projection of the canonical revision-pinned Base read request. */
export const McpReadBaseToolSchema = z.toJSONSchema(McpReadBaseInputSchema);
/** JSON Schema projection of the canonical create-only Base request. */
export const McpCreateBaseToolSchema = z.toJSONSchema(McpCreateBaseInputSchema);
/** JSON Schema projection of the canonical exact-update Base request. */
export const McpUpdateBaseToolSchema = z.toJSONSchema(McpUpdateBaseInputSchema);
/** JSON Schema projection of the canonical exact-delete Base request. */
export const McpDeleteBaseToolSchema = z.toJSONSchema(McpDeleteBaseInputSchema);
/** JSON Schema projection of the canonical structural validation request. */
export const McpValidateBaseToolSchema = z.toJSONSchema(
	McpValidateBaseInputSchema,
);

/** JSON Schema form consumed by the MCP SDK without duplicating input policy. */
/** JSON Schema projection of the canonical create request. */
export const McpCreateNoteToolSchema = z.toJSONSchema(McpCreateNoteInputSchema);
/** JSON Schema projection of the canonical exact-update request. */
export const McpUpdateNoteToolSchema = z.toJSONSchema(McpUpdateNoteInputSchema);
/** JSON Schema projection of the canonical idempotent append request. */
export const McpAppendToNoteToolSchema = z.toJSONSchema(
	McpAppendToNoteInputSchema,
);
/** JSON Schema projection of the server-computed replacement request. */
export const McpReplaceInNoteToolSchema = z.toJSONSchema(
	McpReplaceInNoteInputSchema,
);
/** JSON Schema projection of the server-computed task toggle request. */
export const McpSetTaskToolSchema = z.toJSONSchema(McpSetTaskInputSchema);
/** JSON Schema projection of the canonical exact-delete request. */
export const McpDeleteNoteToolSchema = z.toJSONSchema(McpDeleteNoteInputSchema);
/** JSON Schema projection of the canonical exact-revision restore request. */
export const McpRestoreNoteToolSchema = z.toJSONSchema(
	McpRestoreNoteInputSchema,
);

/** JSON Schema form consumed by the MCP SDK without duplicating input policy. */
export const McpListNotesToolSchema = z.toJSONSchema(McpListNotesInputSchema);
/** JSON Schema form consumed by the MCP SDK without duplicating input policy. */
export const McpReadNoteToolSchema = z.toJSONSchema(McpReadNoteInputSchema);
/** JSON Schema form consumed by the MCP SDK without duplicating input policy. */
export const McpSearchNotesToolSchema = z.toJSONSchema(
	McpSearchNotesInputSchema,
);
/** JSON Schema form consumed by the MCP SDK without duplicating input policy. */
export const McpReadSectionToolSchema = z.toJSONSchema(
	McpReadSectionInputSchema,
);
/** JSON Schema form consumed by the MCP SDK without duplicating input policy. */
export const McpGetHistoryToolSchema = z.toJSONSchema(McpGetHistoryInputSchema);

/** Strict canonical machine-readable input for list_bases. */
export type McpListBasesInput = z.infer<typeof McpListBasesInputSchema>;
/** Strict canonical machine-readable input for read_base. */
export type McpReadBaseInput = z.infer<typeof McpReadBaseInputSchema>;
/** Strict canonical machine-readable input for create_base. */
export type McpCreateBaseInput = z.infer<typeof McpCreateBaseInputSchema>;
/** Strict canonical machine-readable input for update_base. */
export type McpUpdateBaseInput = z.infer<typeof McpUpdateBaseInputSchema>;
/** Strict canonical machine-readable input for delete_base. */
export type McpDeleteBaseInput = z.infer<typeof McpDeleteBaseInputSchema>;
/** Strict canonical machine-readable input for validate_base. */
export type McpValidateBaseInput = z.infer<typeof McpValidateBaseInputSchema>;
/** Epoch-bearing structural result that omits parsed Base data. */
export type McpValidateBaseResult = z.infer<typeof McpValidateBaseResultSchema>;

/** Strict canonical machine-readable input for create_note. */
export type McpCreateNoteInput = z.infer<typeof McpCreateNoteInputSchema>;
/** Strict canonical machine-readable input for update_note. */
export type McpUpdateNoteInput = z.infer<typeof McpUpdateNoteInputSchema>;
/** Strict canonical machine-readable input for append_to_note. */
export type McpAppendToNoteInput = z.infer<typeof McpAppendToNoteInputSchema>;
/** Strict canonical machine-readable input for delete_note. */
export type McpDeleteNoteInput = z.infer<typeof McpDeleteNoteInputSchema>;
/** Strict canonical machine-readable input for restore_note. */
export type McpRestoreNoteInput = z.infer<typeof McpRestoreNoteInputSchema>;
/** Epoch-bearing mutation receipt returned without duplicate note content. */
export type McpMutationOutput = z.infer<typeof McpMutationOutputSchema>;
/** Partial-edit receipt with its optional replay flag and change evidence. */
export type McpPartialEditOutput = z.infer<typeof McpPartialEditOutputSchema>;

/**
 * Validate the public HTTPS bridge URL shape used by MCP note results.
 *
 * The producer supplies the trusted origin. This schema validates HTTPS, `/open`,
 * and one canonically encoded, bridge-eligible `file` fragment.
 */
export const McpNoteBridgeUrlSchema = z
	.string()
	.url()
	.refine((value) => {
		try {
			const url = new URL(value);
			if (
				url.protocol !== "https:" ||
				url.pathname !== "/open" ||
				url.search ||
				url.username ||
				url.password
			)
				return false;
			const fragment = url.hash.slice(1);
			if (!fragment.startsWith("file=") || fragment.includes("&")) return false;
			const path = decodeURIComponent(fragment.slice("file=".length));
			const canonicalPath = PathSchema.parse(path);
			return (
				canonicalPath === path &&
				formatObsidianUri(canonicalPath) !== undefined &&
				fragment === `file=${encodeURIComponent(canonicalPath)}`
			);
		} catch {
			return false;
		}
	});

/** Optional bridge URL for an eligible path under a trusted Worker origin. */
const OptionalMcpNoteBridgeUrlSchema = McpNoteBridgeUrlSchema.optional();

/**
 * MCP note-list result with canonical paths, current ETags, and optional HTTPS links.
 *
 * A URL is optional when no trusted Worker origin exists or a path is ambiguous.
 */
export const McpListNotesResultSchema = z
	.object({
		epoch: EpochSchema,
		entries: z
			.array(
				z
					.object({
						path: PathSchema,
						etag: ETagSchema,
						size: z.number().int().nonnegative().safe(),
						updated_at: z.number().int().safe(),
						large: z.boolean(),
						url: OptionalMcpNoteBridgeUrlSchema,
					})
					.strict(),
			)
			.max(256),
	})
	.strict();

/**
 * MCP note-read result without a second text copy of note content.
 *
 * The optional URL identifies the path, not the ETag or selected revision.
 * `body_offset` is present only for an `exclude_frontmatter` read with content: the UTF-16 body
 * start in the full note. The ETag stays the full-note ETag.
 * `guide` lists the folder guides of the path. `guide_token` proves a full read of a usable guide.
 */
export const McpReadNoteResultSchema = z
	.object({
		epoch: EpochSchema,
		path: PathSchema,
		etag: ETagSchema,
		content: z.string().optional(),
		truncated: z.boolean(),
		url: OptionalMcpNoteBridgeUrlSchema,
		body_offset: z.number().int().nonnegative().safe().optional(),
		guide: FolderGuideSchema.optional(),
		guide_token: GuideTokenSchema.optional(),
	})
	.strict();

/**
 * MCP heading-section result from one note revision.
 * `content` starts at the heading line. `range` is in UTF-16 code units, the unit of `read_note`
 * `offset` and `length`, so a `read_note` with that range at the same ETag returns the same text.
 * `guide` as in `read_note`. A section read never carries a guide token.
 */
export const McpReadSectionResultSchema = z
	.object({
		epoch: EpochSchema,
		path: PathSchema,
		etag: ETagSchema,
		heading: z.string(),
		content: z.string(),
		range: z
			.object({
				offset: z.number().int().nonnegative().safe(),
				length: z.number().int().nonnegative().safe(),
			})
			.strict(),
		url: OptionalMcpNoteBridgeUrlSchema,
		guide: FolderGuideSchema.optional(),
	})
	.strict()
	.superRefine((result, ctx) => {
		if (result.range.length !== result.content.length)
			ctx.addIssue({
				code: "custom",
				message: "section range length must match its content",
			});
	});

/**
 * MCP search result with bounded hits, coverage counts, and optional HTTPS links.
 *
 * Each URL identifies the path, not the hit's ETag or revision. `scan_limited` appears only for
 * a filtered search. `matched_query` appears only for a query list.
 */
export const McpSearchNotesResultSchema = z
	.object({
		epoch: EpochSchema,
		results: z
			.array(
				VaultSearchHitSchema.extend({
					url: OptionalMcpNoteBridgeUrlSchema,
				}).strict(),
			)
			.max(50),
		indexed_files: z.number().int().nonnegative().safe(),
		unindexed_large_files: z.number().int().nonnegative().safe(),
		scan_limited: z.boolean().optional(),
	})
	.strict();

/** Structured bounded history result with its authoritative epoch. */
export const McpHistoryResultSchema = z
	.object({
		epoch: EpochSchema,
		entries: z.array(HistoryPageEntrySchema).max(256),
	})
	.strict();

/** Epoch-bearing structural validation result without parsed Base content. */
export const McpValidateBaseResultSchema = BaseValidationResultSchema.extend({
	epoch: EpochSchema,
}).strict();

/** Canonical Base result metadata, bounded to one MCP list response. */
export const McpListBasesResultSchema = z
	.object({
		epoch: EpochSchema,
		entries: z
			.array(
				z
					.object({
						path: PathSchema,
						etag: ETagSchema,
						size: z.number().int().nonnegative().safe(),
						updated_at: z.number().int().safe(),
						large: z.boolean(),
					})
					.strict(),
			)
			.max(256),
	})
	.strict();

/** Base read result keeps its revision-pinned raw-text response contract. `guide` as in `read_note`. */
export const McpReadBaseResultSchema = z
	.object({
		epoch: EpochSchema,
		path: PathSchema,
		etag: ETagSchema,
		content: z.string().optional(),
		truncated: z.boolean(),
		guide: FolderGuideSchema.optional(),
	})
	.strict();

/**
 * Open (additive) JSON Schema projection of the bounded Base list output, published as the MCP
 * output schema. It allows unknown fields at every object level (see
 * `toAdditiveOutputJsonSchema`).
 */
export const McpListBasesOutputSchema = toAdditiveOutputJsonSchema(
	McpListBasesResultSchema,
);
/**
 * Open (additive) JSON Schema projection of the Base read output, published as the MCP output
 * schema. It allows unknown fields at every object level (see `toAdditiveOutputJsonSchema`).
 */
export const McpReadBaseOutputSchema = toAdditiveOutputJsonSchema(
	McpReadBaseResultSchema,
);
/**
 * Open (additive) JSON Schema projection of the structural validation output, published as the
 * MCP output schema. It allows unknown fields at every object level (see
 * `toAdditiveOutputJsonSchema`).
 */
export const McpValidateBaseOutputSchema = toAdditiveOutputJsonSchema(
	McpValidateBaseResultSchema,
);

/**
 * Open (additive) JSON Schema projection of the bounded list result, published as the MCP output
 * schema. It allows unknown fields at every object level (see `toAdditiveOutputJsonSchema`).
 */
export const McpListNotesOutputSchema = toAdditiveOutputJsonSchema(
	McpListNotesResultSchema,
);
/**
 * Open (additive) JSON Schema projection of the heading-section result, published as the MCP
 * output schema. It allows unknown fields at every object level (see
 * `toAdditiveOutputJsonSchema`).
 */
export const McpReadSectionOutputSchema = toAdditiveOutputJsonSchema(
	McpReadSectionResultSchema,
);
/**
 * Open (additive) JSON Schema projection of the bounded note result, published as the MCP output
 * schema. It allows unknown fields at every object level (see `toAdditiveOutputJsonSchema`).
 */
export const McpReadNoteOutputSchema = toAdditiveOutputJsonSchema(
	McpReadNoteResultSchema,
);
/**
 * Open (additive) JSON Schema projection of the bounded search result, published as the MCP
 * output schema. It allows unknown fields at every object level (see
 * `toAdditiveOutputJsonSchema`).
 */
export const McpSearchNotesOutputSchema = toAdditiveOutputJsonSchema(
	McpSearchNotesResultSchema,
);
/**
 * Open (additive) JSON Schema projection of the bounded history result, published as the MCP
 * output schema. It allows unknown fields at every object level (see
 * `toAdditiveOutputJsonSchema`).
 */
export const McpHistoryOutputSchema = toAdditiveOutputJsonSchema(
	McpHistoryResultSchema,
);

/** MCP tool error envelope with a canonical failure kind and current epoch. */
export const McpToolErrorSchema = z
	.object({
		epoch: EpochSchema,
		code: z.string().min(1).max(64),
		message: z.string().min(1).max(512),
		etag: ETagSchema.optional(),
		hash: FileHttpFailureSchema.shape.body.shape.hash,
		deleted: z.boolean().optional(),
		content: FullTextContentSchema.optional(),
		existing_path: PathSchema.optional(),
		renamed_to: PathSchema.optional(),
		current_epoch: EpochSchema.optional(),
		new_vault_id: FileHttpFailureSchema.shape.body.shape.new_vault_id,
		edit_index: FileHttpFailureSchema.shape.body.shape.edit_index,
		match_count: FileHttpFailureSchema.shape.body.shape.match_count,
		missing: FileHttpFailureSchema.shape.body.shape.missing,
		path: FileHttpFailureSchema.shape.body.shape.path,
		reason: FileHttpFailureSchema.shape.body.shape.reason,
	})
	.strict();

/** Media type that the Worker derives from the attachment file extension. */
const McpAttachmentContentTypeSchema = z.string().min(1).max(255);

/** Byte size of one current attachment. Listed files can exceed the read limit. */
const McpAttachmentSizeSchema = z.number().int().nonnegative().safe();

/**
 * Attachment listing result with current ETags, derived media types, and optional HTTPS links.
 * The list has the same 256-row and 65,536-byte budget as `list_notes`.
 */
export const McpListAttachmentsResultSchema = z
	.object({
		epoch: EpochSchema,
		entries: z
			.array(
				z
					.object({
						path: PathSchema,
						size: McpAttachmentSizeSchema,
						content_type: McpAttachmentContentTypeSchema,
						etag: ETagSchema,
						url: McpNoteBridgeUrlSchema.optional(),
					})
					.strict(),
			)
			.max(256),
	})
	.strict();

/** Upload receipt: the `create_note` receipt plus the stored byte size and SHA-256 digest. */
export const McpUploadAttachmentResultSchema = z
	.object({
		epoch: EpochSchema,
		etag: ETagSchema,
		size: McpAttachmentSizeSchema.max(MAX_MCP_ATTACHMENT_BYTES),
		hash: McpAttachmentDigestSchema,
	})
	.strict();

/** One whole current attachment as base64, with its revision and derived media type. */
export const McpReadAttachmentResultSchema = z
	.object({
		epoch: EpochSchema,
		path: PathSchema,
		etag: ETagSchema,
		size: McpAttachmentSizeSchema.max(MAX_MCP_ATTACHMENT_BYTES),
		content_type: McpAttachmentContentTypeSchema,
		content_base64: z.string(),
		url: McpNoteBridgeUrlSchema.optional(),
	})
	.strict();

/**
 * One attachment read by URL: the metadata of the inline result and a one-use `download_url`
 * instead of bytes. `expires_at` is the URL expiry in Unix milliseconds.
 */
export const McpReadAttachmentUrlResultSchema = z
	.object({
		epoch: EpochSchema,
		path: PathSchema,
		etag: ETagSchema,
		size: McpAttachmentSizeSchema.max(MAX_BLOB_BYTES),
		content_type: McpAttachmentContentTypeSchema,
		download_url: TransferDownloadUrlSchema,
		expires_at: z.number().int().positive().safe(),
		url: McpNoteBridgeUrlSchema.optional(),
	})
	.strict();

/**
 * Projection of both read results for the tool output schema. MCP requires an object schema,
 * so the two variants share one object with optional members. The Worker returns exactly one
 * variant: `McpReadAttachmentResultSchema` or `McpReadAttachmentUrlResultSchema`.
 */
const McpReadAttachmentAnyResultSchema = z
	.object({
		epoch: EpochSchema,
		path: PathSchema,
		etag: ETagSchema,
		size: McpAttachmentSizeSchema.max(MAX_BLOB_BYTES),
		content_type: McpAttachmentContentTypeSchema,
		content_base64: z.string().optional(),
		download_url: TransferDownloadUrlSchema.optional(),
		expires_at: z.number().int().positive().safe().optional(),
		url: McpNoteBridgeUrlSchema.optional(),
	})
	.strict();

/**
 * Signed upload grant: send the bytes once with `method` to `upload_url` and the `headers`,
 * before `expires_at` in Unix milliseconds. The headers repeat the declared digest and size.
 */
export const McpBeginAttachmentUploadResultSchema = z
	.object({
		epoch: EpochSchema,
		upload_url: TransferUploadUrlSchema,
		method: z.literal("PUT"),
		headers: z
			.object({
				"X-Content-SHA256": McpAttachmentDigestSchema,
				"X-Content-Size": z.string().regex(/^[1-9][0-9]*$/),
			})
			.strict(),
		expires_at: z.number().int().positive().safe(),
	})
	.strict();

/**
 * Open (additive) JSON Schema projection of the signed upload grant, published as the MCP output
 * schema. It allows unknown fields at every object level (see `toAdditiveOutputJsonSchema`).
 */
export const McpBeginAttachmentUploadOutputSchema = toAdditiveOutputJsonSchema(
	McpBeginAttachmentUploadResultSchema,
);

/**
 * Open (additive) JSON Schema projection of the bounded attachment list result, published as the
 * MCP output schema. It allows unknown fields at every object level (see
 * `toAdditiveOutputJsonSchema`).
 */
export const McpListAttachmentsOutputSchema = toAdditiveOutputJsonSchema(
	McpListAttachmentsResultSchema,
);
/**
 * Open (additive) JSON Schema projection of the attachment upload receipt, published as the MCP
 * output schema. It allows unknown fields at every object level (see
 * `toAdditiveOutputJsonSchema`).
 */
export const McpUploadAttachmentOutputSchema = toAdditiveOutputJsonSchema(
	McpUploadAttachmentResultSchema,
);
/**
 * Open (additive) JSON Schema projection of the whole-attachment read result in either mode,
 * published as the MCP output schema. It allows unknown fields at every object level (see
 * `toAdditiveOutputJsonSchema`).
 */
export const McpReadAttachmentOutputSchema = toAdditiveOutputJsonSchema(
	McpReadAttachmentAnyResultSchema,
);
