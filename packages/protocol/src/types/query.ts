import type {
	McpQueryNotesInputSchema,
	McpQueryNotesResultSchema,
	McpReadNotesInputSchema,
	McpReadNotesItemResultSchema,
	McpReadNotesResultSchema,
	NoteQueryCursorSchema,
	NoteQueryRequestSchema,
	NoteQueryResponseSchema,
	NoteQueryResultSchema,
	QueryCursorKeySchema,
	QueryErrorCodeSchema,
	QueryPredicateSchema,
	QueryScalarSchema,
	QuerySortKeySchema,
} from "@protocol/schemas/query";
import type { z } from "zod";

/** Validated structured query page request with defaults applied. */
export type NoteQueryRequest = z.output<typeof NoteQueryRequestSchema>;
/** One validated predicate on a property or a field. */
export type QueryPredicate = z.output<typeof QueryPredicateSchema>;
/** One validated sort key with its direction. */
export type QuerySortKey = z.output<typeof QuerySortKeySchema>;
/** One JSON scalar comparison value. */
export type QueryScalar = z.output<typeof QueryScalarSchema>;
/** One `[rank, value]` sort position member of a cursor. */
export type QueryCursorKey = z.output<typeof QueryCursorKeySchema>;
/** Decoded cursor payload. */
export type NoteQueryCursor = z.output<typeof NoteQueryCursorSchema>;
/** Content-free code of a note frontmatter error. */
export type QueryErrorCode = z.output<typeof QueryErrorCodeSchema>;
/** One structured query page from the Durable Object. */
export type NoteQueryResult = z.output<typeof NoteQueryResultSchema>;
/** Durable Object query success or canonical policy failure. */
export type NoteQueryResponse = z.output<typeof NoteQueryResponseSchema>;
/** Validated MCP `query_notes` input. */
export type McpQueryNotesInput = z.output<typeof McpQueryNotesInputSchema>;
/** MCP `query_notes` result with optional bridge URLs. */
export type McpQueryNotesResult = z.output<typeof McpQueryNotesResultSchema>;
/** Validated MCP `read_notes` input. */
export type McpReadNotesInput = z.output<typeof McpReadNotesInputSchema>;
/** One MCP `read_notes` item result. */
export type McpReadNotesItemResult = z.output<
	typeof McpReadNotesItemResultSchema
>;
/** MCP `read_notes` result in input order. */
export type McpReadNotesResult = z.output<typeof McpReadNotesResultSchema>;
