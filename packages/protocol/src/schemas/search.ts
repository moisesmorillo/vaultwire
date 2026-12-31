import { EpochSchema, ETagSchema } from "@protocol/schemas/etag";
import { FileFailureSchema } from "@protocol/schemas/files";
import { PathSchema } from "@protocol/schemas/path";
import * as z from "zod";

/** Search failures assigned by the canonical Unicode query bounds. */
export const SearchQueryFailureSchema = z.enum([
	"query_too_short",
	"query_too_long",
]);

/** Query text that passes the canonical 3–200 Unicode code-point bounds. */
export const SearchQuerySchema = z.string().superRefine((query, ctx) => {
	const length = Array.from(query).length;
	if (length < 3) {
		ctx.addIssue({ code: "custom", message: "query_too_short" });
	} else if (length > 200) {
		ctx.addIssue({ code: "custom", message: "query_too_long" });
	}
});

/** Result limit with the canonical 1–50 range and default value. */
export const SearchLimitSchema = z.number().int().min(1).max(50).default(20);

/** Return the canonical public failure for an out-of-range query, if any. */
export function searchQueryFailure(query: string) {
	const parsed = SearchQuerySchema.safeParse(query);
	if (parsed.success) return undefined;
	const failure = SearchQueryFailureSchema.safeParse(
		parsed.error.issues[0]?.message,
	);
	return failure.success ? failure.data : undefined;
}

/** Most query strings that one Durable Object or MCP search accepts in a query list. */
export const MAX_SEARCH_QUERIES = 5;

/**
 * List of 1 to 5 literal queries, each with the 3–200 code-point bounds. A note matches when it
 * matches any of them. Only the Durable Object RPC and MCP accept a list; `/v1/search` does not.
 */
export const SearchQueryListSchema = z
	.array(SearchQuerySchema)
	.min(1)
	.max(MAX_SEARCH_QUERIES);

/** One literal path prefix for a filtered search. It is compared with exact code units. */
export const SearchPrefixSchema = z.string().min(1).max(1024);

/** Most path prefixes that one filtered search accepts. A note matches when any prefix matches. */
export const MAX_SEARCH_PREFIXES = 16;

/**
 * Part of a Markdown note that a filtered search confirms a match in.
 * `frontmatter` is the leading YAML block between `---` lines. `body` is the rest. `all` is both.
 */
export const SearchScopeSchema = z.enum(["all", "body", "frontmatter"]);

/**
 * Request for literal Markdown search with the canonical query and limit rules.
 * The optional filters are Durable Object request members only. When none of them asks for
 * filtering (`prefix` absent, `whole_word` not true, `scope` absent or `all`, `include_heading`
 * not true), the search runs the unfiltered query and returns the unfiltered result shape.
 */
export const SearchRequestSchema = z
	.object({
		query: SearchQuerySchema,
		limit: SearchLimitSchema,
		prefix: z
			.array(SearchPrefixSchema)
			.min(1)
			.max(MAX_SEARCH_PREFIXES)
			.optional(),
		whole_word: z.boolean().optional(),
		scope: SearchScopeSchema.optional(),
		include_heading: z.boolean().optional(),
	})
	.strict();

/**
 * One ranked result with an ETag from the response epoch.
 * `heading` appears only when a filtered search asks for it: the nearest preceding ATX heading
 * text of the first qualifying match, or null when no heading precedes it.
 */
export const SearchHitSchema = z
	.object({
		path: PathSchema,
		etag: ETagSchema,
		snippet: z.string(),
		score: z.number().finite(),
		heading: z.string().nullable().optional(),
	})
	.strict();

/**
 * Report each hit whose ETag belongs to another epoch than the result, or whose snippet holds
 * more than 1,024 code points. Both search result schemas share this check.
 */
function checkSearchHits(
	result: Readonly<{
		epoch: string;
		results: readonly Readonly<{ etag: string; snippet: string }>[];
	}>,
	ctx: z.RefinementCtx,
): void {
	for (const hit of result.results) {
		if (!hit.etag.startsWith(`"${result.epoch}.`)) {
			ctx.addIssue({
				code: "custom",
				message: "result ETag epoch does not match response",
			});
		}
		if (Array.from(hit.snippet).length > 1024) {
			ctx.addIssue({
				code: "custom",
				message: "snippet exceeds code-point limit",
			});
		}
	}
}

/**
 * Successful public response with consistent indexed-file coverage.
 * `scan_limited` appears only in a filtered search. True means the confirmation scan stopped at
 * its candidate or byte budget, so more matching notes can exist.
 */
export const SearchResultSchema = z
	.object({
		epoch: EpochSchema,
		results: z.array(SearchHitSchema).max(50),
		indexed_files: z.number().int().nonnegative(),
		unindexed_large_files: z.number().int().nonnegative(),
		scan_limited: z.boolean().optional(),
	})
	.strict()
	.superRefine(checkSearchHits);

/** Search RPC response with a canonical policy failure or complete result. */
export const SearchResponseSchema = z.discriminatedUnion("ok", [
	z.object({ ok: z.literal(true), body: SearchResultSchema }).strict(),
	z.object({ ok: z.literal(false), failure: FileFailureSchema }).strict(),
]);

/**
 * Durable Object and MCP search request: the `/v1` request whose `query` is one string or a
 * list of 1 to 5 strings. The schema keeps duplicates. The Durable Object counts an exact duplicate once, in first-seen order.
 * A list alone is not a filter, so it keeps the unfiltered query when no filter is set.
 */
export const VaultSearchRequestSchema = SearchRequestSchema.extend({
	query: z.union([SearchQuerySchema, SearchQueryListSchema]),
}).strict();

/**
 * Durable Object and MCP search hit. `matched_query` appears only when the request `query` is a
 * list: the first term in input order that the literal confirmation found in the note, or null
 * when no term was confirmed (an unfiltered search, or a filtered hit that the fold could not
 * place).
 */
export const VaultSearchHitSchema = SearchHitSchema.extend({
	matched_query: z.string().nullable().optional(),
}).strict();

/**
 * Durable Object and MCP search result. It is the `/v1` result with `VaultSearchHitSchema` hits
 * and the same epoch and snippet checks.
 */
export const VaultSearchResultSchema = z
	.object({
		epoch: EpochSchema,
		results: z.array(VaultSearchHitSchema).max(50),
		indexed_files: z.number().int().nonnegative(),
		unindexed_large_files: z.number().int().nonnegative(),
		scan_limited: z.boolean().optional(),
	})
	.strict()
	.superRefine(checkSearchHits);

/** Durable Object search RPC response with a canonical policy failure or a complete result. */
export const VaultSearchResponseSchema = z.discriminatedUnion("ok", [
	z.object({ ok: z.literal(true), body: VaultSearchResultSchema }).strict(),
	z.object({ ok: z.literal(false), failure: FileFailureSchema }).strict(),
]);
