import { EpochSchema, ETagSchema } from "@protocol/schemas/etag";
import { FileFailureSchema } from "@protocol/schemas/files";
import { FolderGuideSchema, GuideTokenSchema } from "@protocol/schemas/guides";
import {
	McpNoteBridgeUrlSchema,
	toAdditiveOutputJsonSchema,
} from "@protocol/schemas/mcp";
import { PathSchema } from "@protocol/schemas/path";
import * as z from "zod";

/**
 * Fixed bounds of `query_notes` and `read_notes` (spec §8 "Structured queries").
 * Byte limits count UTF-8 bytes. `cursorCharacters` and `sortStringUnits` count UTF-16 code units.
 */
export const NOTE_QUERY_LIMITS = {
	/** Rows per page when the request omits `limit`. */
	defaultLimit: 20,
	/** Most rows per page. */
	maxLimit: 100,
	/** Most `where` predicates, combined with AND. */
	predicates: 16,
	/** Most values of one `in` predicate. */
	inValues: 32,
	/** Most projected top-level property names. */
	properties: 32,
	/** Most sort keys before the path tie-breaker. */
	sortKeys: 3,
	/** Longest property name or string comparison value, in UTF-16 code units. */
	nameCharacters: 256,
	/** Longest string comparison value, in UTF-16 code units. */
	valueCharacters: 1024,
	/** Most serialized row bytes of one page, counted without the `url` member. */
	pageBytes: 262_144,
	/** Largest frontmatter block that the parser accepts, in UTF-8 bytes. */
	frontmatterBytes: 65_536,
	/** Most frontmatter characters that one row read can return (block plus both markers). */
	frontmatterWindow: 65_540,
	/** Most frontmatter bytes that one query scan reads before it stops with `scan_limited`. */
	scanBytes: 8_000_000,
	/** Most error entries listed in one result. `coverage.errors` keeps the full count. */
	errors: 20,
	/** Longest accepted cursor string. */
	cursorCharacters: 32_768,
	/** UTF-16 code units of a string sort value that take part in the sort order. */
	sortStringUnits: 1024,
	/** Most items of one `read_notes` call. */
	batchItems: 25,
	/**
	 * Most concurrent reads of one `read_notes` call. It is also the window: a read starts only
	 * inside the first four distinct items that are not yet accounted.
	 */
	batchConcurrency: 4,
	/**
	 * Most serialized UTF-8 bytes of all `read_notes` item results (`JSON.stringify` of each item,
	 * escapes included). An MCP envelope reserves `4,000,000 + 8 × B + 128 × min(B, 65,536)` bytes
	 * and that reservation includes nested read data. A small request has a small `B`, so the
	 * result must fit in the fixed 4,000,000 bytes. 3,500,000 item bytes leave 500,000 bytes for the
	 * result and JSON-RPC wrappers (about 1 KB) and the small failure items.
	 */
	batchResultBytes: 3_500_000,
} as const;

/** One JSON scalar comparison value: a bounded string, a finite number, a boolean, or null. */
export const QueryScalarSchema = z.union([
	z.string().max(NOTE_QUERY_LIMITS.valueCharacters),
	z.number().finite(),
	z.boolean(),
	z.null(),
]);

/** Top-level frontmatter property name, compared exactly with the YAML key. */
export const QueryPropertyNameSchema = z
	.string()
	.min(1)
	.max(NOTE_QUERY_LIMITS.nameCharacters);

/** Row metadata that a predicate or sort key can use instead of a property. */
export const QueryFieldSchema = z.enum(["path", "size", "updated_at"]);

/** Predicate operators. `exists` takes a boolean and `in` takes a list of scalars. */
export const QueryOperatorSchema = z.enum([
	"eq",
	"ne",
	"in",
	"exists",
	"gt",
	"gte",
	"lt",
	"lte",
]);

/**
 * One predicate on a frontmatter property or a row field. Use exactly one of `property` and
 * `field`. `eq` and `ne` take a scalar. `in` takes 1 to 32 scalars. `exists` takes a boolean.
 * The ordering operators take a string or a number.
 */
export const QueryPredicateSchema = z
	.object({
		property: QueryPropertyNameSchema.optional(),
		field: QueryFieldSchema.optional(),
		op: QueryOperatorSchema,
		value: z
			.union([
				QueryScalarSchema,
				z.array(QueryScalarSchema).min(1).max(NOTE_QUERY_LIMITS.inValues),
			])
			.optional(),
	})
	.strict()
	.superRefine((predicate, ctx) => {
		if ((predicate.property === undefined) === (predicate.field === undefined))
			ctx.addIssue({
				code: "custom",
				message: "use exactly one of property or field",
			});
		const { op, value } = predicate;
		const valid =
			op === "in"
				? Array.isArray(value)
				: op === "exists"
					? typeof value === "boolean"
					: op === "eq" || op === "ne"
						? value !== undefined && !Array.isArray(value)
						: typeof value === "string" || typeof value === "number";
		if (!valid)
			ctx.addIssue({
				code: "custom",
				message: `value does not fit operator ${op}`,
			});
	});

/** One sort key on a property or a field. `direction` defaults to `asc`. */
export const QuerySortKeySchema = z
	.object({
		property: QueryPropertyNameSchema.optional(),
		field: QueryFieldSchema.optional(),
		direction: z.enum(["asc", "desc"]).default("asc"),
	})
	.strict()
	.superRefine((key, ctx) => {
		if ((key.property === undefined) === (key.field === undefined))
			ctx.addIssue({
				code: "custom",
				message: "use exactly one of property or field",
			});
	});

/** Opaque page cursor string returned by a previous page of the same query. */
export const QueryCursorTextSchema = z
	.string()
	.min(1)
	.max(NOTE_QUERY_LIMITS.cursorCharacters);

/** Selection members shared by the Durable Object request and the MCP tool input. */
const noteQueryShape = {
	prefix: z.string().max(1024).optional(),
	glob: z
		.string()
		.min(1)
		.max(256)
		.refine((glob) => (glob.match(/\*+|\?/g)?.length ?? 0) <= 16, {
			message: "glob has more than 16 wildcards",
		})
		.optional(),
	where: z
		.array(QueryPredicateSchema)
		.max(NOTE_QUERY_LIMITS.predicates)
		.default([]),
	properties: z
		.array(QueryPropertyNameSchema)
		.max(NOTE_QUERY_LIMITS.properties)
		.default([]),
	sort: z.array(QuerySortKeySchema).max(NOTE_QUERY_LIMITS.sortKeys).default([]),
	limit: z
		.number()
		.int()
		.min(1)
		.max(NOTE_QUERY_LIMITS.maxLimit)
		.default(NOTE_QUERY_LIMITS.defaultLimit),
	cursor: QueryCursorTextSchema.optional(),
};

/**
 * Durable Object request of one structured query page. `prefix` and `glob` keep the `list_notes`
 * meaning and combine with AND. Defaults: no predicates, no projection, no sort, 20 rows.
 */
export const NoteQueryRequestSchema = z.object(noteQueryShape).strict();

/** MCP `query_notes` input: the Durable Object request plus the bridge URL switch. */
export const McpQueryNotesInputSchema = z
	.object({ ...noteQueryShape, include_url: z.boolean().optional() })
	.strict();

/**
 * One sort key of a cursor position: `[rank, value]`. Ranks are 0 number, 1 string, 2 boolean,
 * 3 null, 4 list or map, and 5 absent. Ranks 3 to 5 carry null. A string value holds at most the
 * compared prefix.
 */
export const QueryCursorKeySchema = z.tuple([
	z.number().int().min(0).max(5),
	z.union([
		z.number().finite(),
		z.string().max(NOTE_QUERY_LIMITS.sortStringUnits),
		z.boolean(),
		z.null(),
	]),
]);

/**
 * Decoded cursor payload. `fingerprint` is the SHA-256 hex of the canonical query without
 * `cursor`, `limit`, and `include_url`. `head_seq` is the feed head of the first page, so later
 * pages can report `changed`. `after` is the sort position of the last returned row.
 */
export const NoteQueryCursorSchema = z
	.object({
		v: z.literal(1),
		epoch: EpochSchema,
		fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
		head_seq: z.number().int().nonnegative().safe(),
		after: z
			.object({
				keys: z.array(QueryCursorKeySchema).max(NOTE_QUERY_LIMITS.sortKeys),
				path: z.string().min(1).max(1024),
			})
			.strict(),
	})
	.strict();

/** Deepest nesting that a projected JSON value can have. The frontmatter converter has the same bound. */
const JSON_VALUE_DEPTH = 64;

/**
 * True when `value` is a JSON value: null, a string, a boolean, a finite number, an array, or an
 * object whose prototype is `Object.prototype` or null. It reads only own enumerable string keys,
 * so a key named `constructor`, `prototype`, or `__proto__` is ordinary data. Zod `z.json()` and
 * `z.record()` read `value.constructor` and reject such keys, so they cannot check frontmatter.
 */
function isJsonValue(value: unknown, depth: number): boolean {
	if (depth > JSON_VALUE_DEPTH) return false;
	if (value === null) return true;
	switch (typeof value) {
		case "string":
		case "boolean":
			return true;
		case "number":
			return Number.isFinite(value);
		case "object":
			return Array.isArray(value)
				? value.every((item) => isJsonValue(item, depth + 1))
				: isJsonRecord(value, depth);
		default:
			return false;
	}
}

/** True when `value` is a plain or null-prototype object whose own values are JSON values. */
function isJsonRecord(value: unknown, depth: number): boolean {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return false;
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== null && prototype !== Object.prototype) return false;
	const record = value as Record<string, unknown>;
	return Object.keys(record).every((key) =>
		isJsonValue(record[key], depth + 1),
	);
}

/**
 * One JSON value of a projected frontmatter property, with any key names. The check does not use
 * the Zod object test, which rejects an own `constructor` key. JSON Schema shows it as any value.
 * The declared output type is `unknown`, so Durable Object RPC types stay shallow.
 */
export const QueryPropertyValueSchema: z.ZodType<unknown> = z
	.unknown()
	.refine((value) => isJsonValue(value, 0), "expected a JSON value");

/**
 * Projected properties of one row: a map from property name to JSON value, with any key names.
 * JSON Schema shows it as an object with any members.
 */
export const QueryPropertiesSchema = z
	.unknown()
	.refine((value) => isJsonRecord(value, 0), "expected a JSON object")
	.meta({ type: "object", additionalProperties: {} }) as unknown as z.ZodType<
	Record<string, unknown>
>;

/** Content-free error codes of a note whose frontmatter cannot take part in a query. */
export const QueryErrorCodeSchema = z.enum([
	"frontmatter_invalid",
	"frontmatter_too_large",
	"frontmatter_not_mapping",
]);

/** One listed note error: the note never matches while its frontmatter has this error. */
export const QueryErrorEntrySchema = z
	.object({ path: PathSchema, etag: ETagSchema, code: QueryErrorCodeSchema })
	.strict();

/**
 * Scan coverage of one query page. `scanned` counts Markdown text notes inside `prefix` and
 * `glob`. `parsed` counts scanned notes without a frontmatter error; a note without frontmatter
 * counts. `matched` counts notes that pass every predicate, on all pages. `large_skipped` counts
 * Markdown blob notes inside the scope, which have no inline text.
 *
 * `errors` counts every frontmatter error. `scan_limited` is true when the scan stopped at its
 * byte budget, so more notes can match.
 */
export const QueryCoverageSchema = z
	.object({
		scanned: z.number().int().nonnegative().safe(),
		parsed: z.number().int().nonnegative().safe(),
		matched: z.number().int().nonnegative().safe(),
		large_skipped: z.number().int().nonnegative().safe(),
		errors: z.number().int().nonnegative().safe(),
		scan_limited: z.boolean(),
	})
	.strict();

/** One selected note: metadata and, when asked, the projected top-level properties. */
export const NoteQueryRowSchema = z
	.object({
		path: PathSchema,
		etag: ETagSchema,
		size: z.number().int().nonnegative().safe(),
		updated_at: z.number().int().safe(),
		properties: QueryPropertiesSchema.optional(),
	})
	.strict();

/** Body shape shared by the Durable Object result and the MCP result. */
const noteQueryResultShape = {
	epoch: EpochSchema,
	next_cursor: QueryCursorTextSchema.optional(),
	coverage: QueryCoverageSchema,
	errors: z.array(QueryErrorEntrySchema).max(NOTE_QUERY_LIMITS.errors),
	changed: z.boolean(),
};

/** Require every row and error ETag to carry the result epoch. */
function checkResultEpoch(
	result: {
		epoch: string;
		rows: readonly { etag: string }[];
		errors: readonly { etag: string }[];
	},
	ctx: z.RefinementCtx,
) {
	for (const item of [...result.rows, ...result.errors])
		if (!item.etag.startsWith(`"${result.epoch}.`))
			ctx.addIssue({
				code: "custom",
				message: "result ETag epoch does not match response",
			});
}

/** One structured query page from the Durable Object, without bridge URLs. */
export const NoteQueryResultSchema = z
	.object({
		...noteQueryResultShape,
		rows: z.array(NoteQueryRowSchema).max(NOTE_QUERY_LIMITS.maxLimit),
	})
	.strict()
	.superRefine(checkResultEpoch);

/** Durable Object query response with a canonical policy failure or one page. */
export const NoteQueryResponseSchema = z.discriminatedUnion("ok", [
	z.object({ ok: z.literal(true), body: NoteQueryResultSchema }).strict(),
	z.object({ ok: z.literal(false), failure: FileFailureSchema }).strict(),
]);

/** MCP `query_notes` result: the page with an optional bridge URL per row. */
export const McpQueryNotesResultSchema = z
	.object({
		...noteQueryResultShape,
		rows: z
			.array(
				NoteQueryRowSchema.extend({
					url: McpNoteBridgeUrlSchema.optional(),
				}).strict(),
			)
			.max(NOTE_QUERY_LIMITS.maxLimit),
	})
	.strict()
	.superRefine(checkResultEpoch);

/** One `read_notes` item: the `read_note` selection without the per-item URL switch. */
export const McpReadNotesItemSchema = z
	.object({
		path: PathSchema,
		etag: ETagSchema.optional(),
		offset: z.number().int().nonnegative().max(1_000_000).optional(),
		length: z.number().int().positive().max(1_000_000).optional(),
		exclude_frontmatter: z.boolean().optional(),
	})
	.strict();

/** MCP `read_notes` input: 1 to 25 items and the bridge URL switch for all of them. */
export const McpReadNotesInputSchema = z
	.object({
		items: z
			.array(McpReadNotesItemSchema)
			.min(1)
			.max(NOTE_QUERY_LIMITS.batchItems),
		include_url: z.boolean().optional(),
	})
	.strict();

/** Position of an item in the request list. */
const BatchIndexSchema = z
	.number()
	.int()
	.nonnegative()
	.max(NOTE_QUERY_LIMITS.batchItems - 1);

/**
 * Item codes that only `read_notes` returns, besides the `read_note` failure codes.
 * `batch_budget_exceeded`: the item would pass the serialized result budget (`batchResultBytes`). `batch_stopped`: the
 * batch stopped before the item started, after an uncertain read, an overload, or
 * `admission_limited`.
 */
export const ReadNotesBatchCodeSchema = z.enum([
	"batch_budget_exceeded",
	"batch_stopped",
]);

/**
 * One `read_notes` item result. A success has the `read_note` members. A failure has the canonical
 * code and, when known, the current ETag. A duplicate names the earlier item with the same result.
 */
export const McpReadNotesItemResultSchema = z.union([
	z
		.object({
			index: BatchIndexSchema,
			path: PathSchema,
			ok: z.literal(true),
			etag: ETagSchema,
			content: z.string().optional(),
			truncated: z.boolean(),
			url: McpNoteBridgeUrlSchema.optional(),
			body_offset: z.number().int().nonnegative().safe().optional(),
			guide: FolderGuideSchema.optional(),
			guide_token: GuideTokenSchema.optional(),
		})
		.strict(),
	z
		.object({
			index: BatchIndexSchema,
			path: PathSchema,
			ok: z.literal(false),
			code: z.string().min(1).max(64),
			etag: ETagSchema.optional(),
		})
		.strict(),
	z
		.object({
			index: BatchIndexSchema,
			path: PathSchema,
			duplicate_of: BatchIndexSchema,
		})
		.strict(),
]);

/** MCP `read_notes` result in input order. A duplicate always names an earlier item. */
export const McpReadNotesResultSchema = z
	.object({
		epoch: EpochSchema,
		items: z
			.array(McpReadNotesItemResultSchema)
			.max(NOTE_QUERY_LIMITS.batchItems),
	})
	.strict()
	.superRefine((result, ctx) => {
		for (const [position, item] of result.items.entries()) {
			if (item.index !== position)
				ctx.addIssue({
					code: "custom",
					message: "items must keep input order",
				});
			if ("duplicate_of" in item && item.duplicate_of >= item.index)
				ctx.addIssue({
					code: "custom",
					message: "a duplicate must name an earlier item",
				});
		}
	});

/** JSON Schema projection of the canonical `query_notes` input. */
export const McpQueryNotesToolSchema = z.toJSONSchema(
	McpQueryNotesInputSchema,
	{
		io: "input",
	},
);
/**
 * Open (additive) JSON Schema projection of the `query_notes` result, published as the MCP
 * output schema. It allows unknown fields at every object level (see
 * `toAdditiveOutputJsonSchema`).
 */
export const McpQueryNotesOutputSchema = toAdditiveOutputJsonSchema(
	McpQueryNotesResultSchema,
);
/** JSON Schema projection of the canonical `read_notes` input. */
export const McpReadNotesToolSchema = z.toJSONSchema(McpReadNotesInputSchema);
/**
 * Open (additive) JSON Schema projection of the `read_notes` result, published as the MCP output
 * schema. It allows unknown fields at every object level (see `toAdditiveOutputJsonSchema`).
 */
export const McpReadNotesOutputSchema = toAdditiveOutputJsonSchema(
	McpReadNotesResultSchema,
);
