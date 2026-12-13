import type {
	SearchHitSchema,
	SearchRequestSchema,
	SearchResponseSchema,
	SearchResultSchema,
	VaultSearchHitSchema,
	VaultSearchRequestSchema,
	VaultSearchResponseSchema,
	VaultSearchResultSchema,
} from "@protocol/schemas/search";
import type { z } from "zod";

/** Validated literal search query and bounded result count. */
export type SearchRequest = z.infer<typeof SearchRequestSchema>;
/** Ranked result with epoch-bound identity and a bounded plain-text snippet. */
export type SearchHit = z.infer<typeof SearchHitSchema>;
/** Successful search body and index coverage. */
export type SearchResult = z.infer<typeof SearchResultSchema>;
/** Native search success or canonical policy failure. */
export type SearchResponse = z.infer<typeof SearchResponseSchema>;
/** Durable Object and MCP search request whose query is one string or a list of 1 to 5. */
export type VaultSearchRequest = z.infer<typeof VaultSearchRequestSchema>;
/** Durable Object and MCP hit, with `matched_query` only for a query list. */
export type VaultSearchHit = z.infer<typeof VaultSearchHitSchema>;
/** Durable Object and MCP search body and index coverage. */
export type VaultSearchResult = z.infer<typeof VaultSearchResultSchema>;
/** Durable Object search RPC success or canonical policy failure. */
export type VaultSearchResponse = z.infer<typeof VaultSearchResponseSchema>;
