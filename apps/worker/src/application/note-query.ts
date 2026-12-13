import type {
	AdmissionResult,
	AuthorizationContext,
	NoteQueryCursor,
	NoteQueryRequest,
	NoteQueryResponse,
	NoteQueryResult,
	QueryCursorKey,
	QueryErrorCode,
	QueryPredicate,
	QueryScalar,
	QuerySortKey,
} from "@vaultwire/protocol";
import {
	EMPTY_PAYLOAD_HASH,
	formatETag,
	NOTE_QUERY_LIMITS,
	NoteQueryCursorSchema,
	NoteQueryRequestSchema,
} from "@vaultwire/protocol";
import { AdmissionDenied } from "@worker/application/admission";
import { FileOperationDenied } from "@worker/application/files";
import {
	frontmatterLineCount,
	splitMarkdownLines,
} from "@worker/application/markdown-sections";
import { compilePathGlob } from "@worker/application/path-glob";
import { assertReadDemand, ReadAborted } from "@worker/application/read-demand";
import type { ReadOutcome, ReadVaultGateway } from "@worker/application/reads";
import { createReadSession } from "@worker/application/reads";
import { knownFailureCompletion } from "@worker/application/vault-overload";
import { isMap, isScalar, isSeq, parseDocument } from "yaml";

/**
 * One JSON value converted from frontmatter YAML. During the scan, nested maps are null-prototype
 * objects and `__proto__` keys are dropped, so a YAML key never sets a prototype. A projected
 * value leaves the scan as plain objects built from own data properties (see `plainValue`).
 */
export type FrontmatterValue =
	| string
	| number
	| boolean
	| null
	| FrontmatterValue[]
	| { [key: string]: FrontmatterValue };

/** Top-level frontmatter properties by exact key. A `Map` keeps every key an ordinary entry. */
export type NoteProperties = ReadonlyMap<string, FrontmatterValue>;

/**
 * Frontmatter state of one note head.
 * `properties` holds the parsed top-level map (empty without frontmatter). `error` holds a
 * content-free code. `incomplete` means the head ended inside an open block, so the caller must
 * read a longer window before it can decide.
 */
export type FrontmatterRead =
	| { kind: "properties"; properties: NoteProperties }
	| { kind: "error"; code: QueryErrorCode }
	| { kind: "incomplete" };

/** Deepest YAML nesting that the conversion accepts. A deeper value is `frontmatter_invalid`. */
const MAX_FRONTMATTER_DEPTH = 64;

/** Raised inside the conversion for any value outside the accepted JSON data model. */
class FrontmatterRejected extends Error {}

/**
 * UTF-8 bytes of `JSON.stringify(text)`, quotes included, counted without building the string.
 * `"` and `\\` and the short control escapes take 2 bytes. Other control characters and lone
 * surrogates take a 6-byte `\\uXXXX` escape. A surrogate pair takes 4 bytes.
 */
export function jsonStringBytes(text: string): number {
	let bytes = 2;
	for (let index = 0; index < text.length; index += 1) {
		const code = text.charCodeAt(index);
		if (code === 0x22 || code === 0x5c) bytes += 2;
		else if (code < 0x20)
			bytes +=
				code === 0x08 ||
				code === 0x09 ||
				code === 0x0a ||
				code === 0x0c ||
				code === 0x0d
					? 2
					: 6;
		else if (code < 0x80) bytes += 1;
		else if (code < 0x800) bytes += 2;
		else if (code >= 0xd800 && code <= 0xdbff) {
			const following = text.charCodeAt(index + 1);
			if (following >= 0xdc00 && following <= 0xdfff) {
				bytes += 4;
				index += 1;
			} else bytes += 6;
		} else if (code >= 0xdc00 && code <= 0xdfff) bytes += 6;
		else bytes += 3;
	}
	return bytes;
}

/** Count UTF-8 bytes of a JavaScript string without allocating an encoded copy. */
export function utf8Length(text: string): number {
	let bytes = 0;
	for (let index = 0; index < text.length; index += 1) {
		const code = text.charCodeAt(index);
		if (code <= 0x7f) bytes += 1;
		else if (code <= 0x7ff) bytes += 2;
		else if (code >= 0xd800 && code <= 0xdbff) {
			const next = text.charCodeAt(index + 1);
			if (next >= 0xdc00 && next <= 0xdfff) {
				bytes += 4;
				index += 1;
			} else bytes += 3;
		} else bytes += 3;
	}
	return bytes;
}

/**
 * Turn one YAML mapping key into a property name. Scalar keys become their string form. The
 * function refuses a collection key, because Obsidian properties have text names.
 */
function propertyName(key: unknown): string {
	if (key === null) return "null";
	if (
		typeof key === "string" ||
		typeof key === "number" ||
		typeof key === "boolean"
	)
		return String(key);
	throw new FrontmatterRejected("collection key");
}

/**
 * Convert one value of `Document.toJS({mapAsMap: true})` into the JSON data model.
 * Nested maps become null-prototype objects. The conversion drops a key named `__proto__` at
 * every level. Non-finite numbers become their string form. Two keys with the same string form
 * make the block invalid.
 */
function convertValue(value: unknown, depth: number): FrontmatterValue {
	if (depth > MAX_FRONTMATTER_DEPTH) throw new FrontmatterRejected("depth");
	if (value === null || typeof value === "string" || typeof value === "boolean")
		return value;
	if (typeof value === "number")
		return Number.isFinite(value) ? value : String(value);
	if (Array.isArray(value))
		return value.map((item) => convertValue(item, depth + 1));
	if (value instanceof Map) {
		const object: { [key: string]: FrontmatterValue } = Object.create(null);
		const seen = new Set<string>();
		for (const [key, item] of value) {
			const name = propertyName(key);
			if (seen.has(name)) throw new FrontmatterRejected("duplicate key");
			seen.add(name);
			if (name === "__proto__") continue;
			object[name] = convertValue(item, depth + 1);
		}
		return object;
	}
	throw new FrontmatterRejected("unsupported value");
}

/**
 * Parse one bounded frontmatter block with the YAML 1.2 core schema.
 * The parser takes no custom tags, refuses every alias, and refuses duplicate keys. Any parser
 * error or warning (such as an unresolved tag) makes the block `frontmatter_invalid`. An empty
 * block has no properties. A scalar or sequence document is `frontmatter_not_mapping`.
 */
export function parseFrontmatterBlock(block: string): FrontmatterRead {
	if (utf8Length(block) > NOTE_QUERY_LIMITS.frontmatterBytes)
		return { kind: "error", code: "frontmatter_too_large" };
	try {
		const document = parseDocument(block, {
			version: "1.2",
			schema: "core",
			customTags: [],
			merge: false,
			uniqueKeys: true,
			strict: true,
			prettyErrors: false,
			keepSourceTokens: false,
		});
		if (document.errors.length > 0 || document.warnings.length > 0)
			return { kind: "error", code: "frontmatter_invalid" };
		const contents = document.contents;
		if (contents === null) return { kind: "properties", properties: new Map() };
		if (isScalar(contents) && contents.value === null)
			return { kind: "properties", properties: new Map() };
		if (!isMap(contents)) {
			return isSeq(contents) || isScalar(contents)
				? { kind: "error", code: "frontmatter_not_mapping" }
				: { kind: "error", code: "frontmatter_invalid" };
		}
		const data: unknown = document.toJS({ mapAsMap: true, maxAliasCount: 0 });
		if (!(data instanceof Map))
			return { kind: "error", code: "frontmatter_not_mapping" };
		const properties = new Map<string, FrontmatterValue>();
		const seen = new Set<string>();
		for (const [key, value] of data) {
			const name = propertyName(key);
			if (seen.has(name)) throw new FrontmatterRejected("duplicate key");
			seen.add(name);
			if (name !== "__proto__") properties.set(name, convertValue(value, 1));
		}
		return { kind: "properties", properties };
	} catch {
		return { kind: "error", code: "frontmatter_invalid" };
	}
}

/**
 * Read the leading frontmatter of a note head with the `frontmatterLineCount` rule.
 *
 * `head` is a prefix of the note text, or null when the note does not start with `---`.
 * `complete` is true when `head` is the whole note. In a partial head, the last line without a
 * terminator can be cut, so it does not count. A block that does not close in a partial head is
 * `incomplete`. The caller then reads the 65,540-character window, and a window that is still
 * incomplete is `frontmatter_too_large`. Only SQLite counts characters, so this function never
 * compares a JavaScript length with the window. A block that never closes in a complete note is
 * not frontmatter.
 */
export function readFrontmatter(
	head: string | null,
	complete: boolean,
): FrontmatterRead {
	if (head === null) return { kind: "properties", properties: new Map() };
	if (!complete && head.length < 3) return { kind: "incomplete" };
	if (!head.startsWith("---"))
		return { kind: "properties", properties: new Map() };
	const lines = splitMarkdownLines(head);
	if (!complete && lines.at(-1)?.ending === "") lines.pop();
	const first = lines[0];
	if (first === undefined) return { kind: "incomplete" };
	if (first.text.trimEnd() !== "---")
		return { kind: "properties", properties: new Map() };
	const count = frontmatterLineCount(lines);
	if (count === 0)
		return complete
			? { kind: "properties", properties: new Map() }
			: { kind: "incomplete" };
	const blockStart = lines[1]?.start ?? head.length;
	const blockEnd = lines[count - 1]?.start ?? head.length;
	return parseFrontmatterBlock(head.slice(blockStart, blockEnd));
}

/** Metadata and properties of one scanned note that predicates and sort keys read. */
export type QueryRowView = Readonly<{
	/** Canonical note path. */
	path: string;
	/** Stored UTF-8 size in bytes. */
	size: number;
	/** Last update time in Unix milliseconds. */
	updated_at: number;
	/** Parsed top-level frontmatter properties. */
	properties: NoteProperties;
}>;

/** Value of one predicate or sort target: absent, or a present JSON value. */
type TargetValue =
	| { present: false }
	| { present: true; value: FrontmatterValue | number | string };

/** Read the value that one predicate or sort key names. Fields are always present. */
function targetValue(
	row: QueryRowView,
	target: Pick<QueryPredicate, "property" | "field">,
): TargetValue {
	if (target.field !== undefined)
		return { present: true, value: row[target.field] };
	const name = target.property ?? "";
	return row.properties.has(name)
		? { present: true, value: row.properties.get(name) ?? null }
		: { present: false };
}

/** Compare a stored scalar with a requested scalar by type and value. */
function scalarEquals(stored: unknown, requested: QueryScalar): boolean {
	return (
		stored === requested ||
		(typeof stored === "number" &&
			typeof requested === "number" &&
			Number.isNaN(stored) &&
			Number.isNaN(requested))
	);
}

/** Apply `eq`: a scalar of the same type and value, or a list that holds such an element. */
function valueEquals(stored: unknown, requested: QueryScalar): boolean {
	if (Array.isArray(stored))
		return stored.some((item) => scalarEquals(item, requested));
	return scalarEquals(stored, requested);
}

/** Order two scalars of the same type: numbers numerically, strings by UTF-16 code units. */
function orderedCompare(
	stored: unknown,
	requested: string | number,
): number | undefined {
	if (typeof stored !== typeof requested) return undefined;
	if (typeof stored === "number" && typeof requested === "number")
		return stored - requested;
	if (typeof stored === "string" && typeof requested === "string")
		return stored < requested ? -1 : stored > requested ? 1 : 0;
	return undefined;
}

/**
 * Evaluate one predicate with the typed rules of spec §8 "Structured queries".
 * Absent, null, and false differ. `ne` is the negation of `eq`, so it matches an absent property.
 * Ordering operators match only a present value of the requested scalar type.
 */
export function matchesPredicate(
	row: QueryRowView,
	predicate: QueryPredicate,
): boolean {
	const target = targetValue(row, predicate);
	const { op, value } = predicate;
	if (op === "exists") return target.present === value;
	if (op === "ne")
		return !(
			target.present &&
			!Array.isArray(value) &&
			value !== undefined &&
			valueEquals(target.value, value)
		);
	if (!target.present) return false;
	if (op === "eq")
		return (
			value !== undefined &&
			!Array.isArray(value) &&
			valueEquals(target.value, value)
		);
	if (op === "in")
		return (
			Array.isArray(value) &&
			value.some((item) => valueEquals(target.value, item))
		);
	if (typeof value !== "string" && typeof value !== "number") return false;
	const order = orderedCompare(target.value, value);
	if (order === undefined) return false;
	switch (op) {
		case "gt":
			return order > 0;
		case "gte":
			return order >= 0;
		case "lt":
			return order < 0;
		case "lte":
			return order <= 0;
	}
}

/**
 * Build the cursor-safe sort key of one value. Ranks: 0 number, 1 string, 2 boolean, 3 null,
 * 4 list or map, 5 absent. A string keeps only its first 1,024 UTF-16 code units, so longer
 * strings with the same prefix tie and the path decides.
 */
export function sortKeyOf(target: TargetValue): QueryCursorKey {
	if (!target.present) return [5, null];
	const value = target.value;
	if (typeof value === "number") return [0, value];
	if (typeof value === "string")
		return [1, value.slice(0, NOTE_QUERY_LIMITS.sortStringUnits)];
	if (typeof value === "boolean") return [2, value];
	if (value === null) return [3, null];
	return [4, null];
}

/** One sortable position: the sort keys of a row and its path. */
export type QueryPosition = Readonly<{
	/** Sort keys in request order. */
	keys: readonly QueryCursorKey[];
	/** Canonical path, the final ascending tie-breaker. */
	path: string;
}>;

/** Compare two sort key values of the same rank. */
function compareKeyValues(left: QueryCursorKey, right: QueryCursorKey): number {
	const [, a] = left;
	const [, b] = right;
	if (typeof a === "number" && typeof b === "number") return a - b;
	if (typeof a === "string" && typeof b === "string")
		return a < b ? -1 : a > b ? 1 : 0;
	if (typeof a === "boolean" && typeof b === "boolean")
		return Number(a) - Number(b);
	return 0;
}

/**
 * Order two positions by each key, then by ascending path in UTF-16 code units.
 * `desc` reverses a key's present values, but an absent value stays last in both directions.
 */
export function compareQueryPositions(
	left: QueryPosition,
	right: QueryPosition,
	directions: readonly QuerySortKey["direction"][],
): number {
	for (const [index, direction] of directions.entries()) {
		const a = left.keys[index] ?? [5, null];
		const b = right.keys[index] ?? [5, null];
		const absentA = a[0] === 5;
		const absentB = b[0] === 5;
		if (absentA || absentB) {
			if (absentA !== absentB) return absentA ? 1 : -1;
			continue;
		}
		const order = a[0] !== b[0] ? a[0] - b[0] : compareKeyValues(a, b);
		if (order !== 0) return direction === "desc" ? -order : order;
	}
	return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
}

/** Encode bytes as unpadded base64url. */
function base64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary)
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
}

/** Encode a cursor payload as base64url JSON. The text is opaque to clients but not signed. */
export function encodeQueryCursor(cursor: NoteQueryCursor): string {
	return base64Url(new TextEncoder().encode(JSON.stringify(cursor)));
}

/** Decode and validate cursor text. Return undefined for any malformed or unknown payload. */
export function decodeQueryCursor(text: string): NoteQueryCursor | undefined {
	if (!/^[A-Za-z0-9_-]+$/.test(text)) return undefined;
	try {
		const binary = atob(
			text.replaceAll("-", "+").replaceAll("_", "/") +
				"=".repeat((4 - (text.length % 4)) % 4),
		);
		const bytes = Uint8Array.from(binary, (character) =>
			character.charCodeAt(0),
		);
		const parsed = NoteQueryCursorSchema.safeParse(
			JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
		);
		return parsed.success ? parsed.data : undefined;
	} catch {
		return undefined;
	}
}

/** Serialize JSON with object keys in code-unit order, so equal queries hash equally. */
function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value !== null && typeof value === "object")
		return `{${Object.keys(value)
			.sort()
			.filter((key) => (value as Record<string, unknown>)[key] !== undefined)
			.map(
				(key) =>
					`${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
			)
			.join(",")}}`;
	return JSON.stringify(value);
}

/**
 * Return the SHA-256 hex fingerprint of the canonical query without `cursor` and `limit`.
 * A cursor carries it, so the Durable Object can refuse a cursor from another query.
 */
export async function queryFingerprint(
	request: NoteQueryRequest,
): Promise<string> {
	const { cursor: _cursor, limit: _limit, ...selection } = request;
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(canonicalJson(selection)),
	);
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

/**
 * One live Markdown row of the scan. `head` is a prefix of the note text that holds its
 * frontmatter block, or null when the text does not start with `---` or the row is a blob.
 * `complete` is true when `head` is the whole text.
 */
export type QueryScanRow = Readonly<{
	/** Canonical note path. */
	path: string;
	/** Current revision for the ETag. */
	rev: number;
	/** Stored UTF-8 size in bytes. */
	size: number;
	/** Last update time in Unix milliseconds. */
	updated_at: number;
	/** Storage kind. Blob rows have no inline text and never match. */
	kind: "text" | "blob";
	/** Frontmatter head text, or null. */
	head: string | null;
	/** True when `head` is the whole note text. */
	complete: boolean;
}>;

/** Row source of one scan, in ascending path order, with the longer-window read. */
export interface QueryScanSource {
	/** Live Markdown rows inside `prefix`, in ascending path order. */
	readonly rows: Iterable<QueryScanRow>;
	/** Read the first 65,540 characters of one note whose head ended inside an open block. */
	readWindow(path: string): { head: string; complete: boolean };
}

/** Scan budgets of one query. Production uses `NOTE_QUERY_LIMITS.scanBytes`. */
export type QueryScanLimits = Readonly<{
	/** Most frontmatter UTF-8 bytes read before the scan stops with `scan_limited`. */
	scanBytes: number;
}>;

/** Validated query context that the Durable Object checked against the current vault. */
export type QueryRunInput = Readonly<{
	/** Validated request with defaults. */
	request: NoteQueryRequest;
	/** Current vault epoch for ETags and new cursors. */
	epoch: string;
	/** Current feed head sequence. */
	headSeq: number;
	/** Fingerprint of `request`, written into the next cursor. */
	fingerprint: string;
	/** Decoded cursor whose epoch and fingerprint the caller already checked. */
	cursor?: NoteQueryCursor;
}>;

/** One matched note kept for sorting and paging. */
type MatchedRow = QueryPosition & {
	/** Row output without the ETag epoch. */
	readonly row: {
		path: string;
		etag: string;
		size: number;
		updated_at: number;
		properties?: Record<string, FrontmatterValue>;
	};
};

/**
 * Run one structured query page over the scan source, synchronously.
 *
 * The scan reads frontmatter heads in path order and counts their UTF-8 bytes against the scan
 * budget. It stops before the row that would pass the budget and then sets `scan_limited`. Rows
 * with a frontmatter error never match. The function sorts the matched rows after the cursor. The
 * page ends at `limit` rows or at 262,144 serialized row bytes. It always holds one row when any
 * remains.
 */
export function runNoteQuery(
	input: QueryRunInput,
	source: QueryScanSource,
	limits: QueryScanLimits,
): NoteQueryResult {
	const { request, epoch } = input;
	const matcher =
		request.glob === undefined ? undefined : compilePathGlob(request.glob);
	const directions = request.sort.map((key) => key.direction);
	const coverage = {
		scanned: 0,
		parsed: 0,
		matched: 0,
		large_skipped: 0,
		errors: 0,
		scan_limited: false,
	};
	const errors: NoteQueryResult["errors"] = [];
	const matched: MatchedRow[] = [];
	let scannedBytes = 0;
	for (const scanned of source.rows) {
		if (
			request.prefix !== undefined &&
			!scanned.path.startsWith(request.prefix)
		)
			continue;
		if (matcher !== undefined && !matcher.matches(scanned.path)) continue;
		if (scanned.kind === "blob") {
			coverage.large_skipped += 1;
			continue;
		}
		let head = scanned.head;
		let complete = scanned.complete;
		let read = readFrontmatter(head, complete);
		let rowBytes = head === null ? 0 : utf8Length(head);
		if (read.kind === "incomplete") {
			({ head, complete } = source.readWindow(scanned.path));
			// The scan read both the head and the window, so both count.
			rowBytes += utf8Length(head);
			read = readFrontmatter(head, complete);
			if (read.kind === "incomplete")
				read = { kind: "error", code: "frontmatter_too_large" };
		}
		if (scannedBytes + rowBytes > limits.scanBytes) {
			coverage.scan_limited = true;
			break;
		}
		scannedBytes += rowBytes;
		coverage.scanned += 1;
		const etag = formatETag(epoch, scanned.rev);
		if (read.kind === "error") {
			coverage.errors += 1;
			if (errors.length < NOTE_QUERY_LIMITS.errors)
				errors.push({ path: scanned.path, etag, code: read.code });
			continue;
		}
		if (read.kind !== "properties") continue;
		coverage.parsed += 1;
		const view: QueryRowView = {
			path: scanned.path,
			size: scanned.size,
			updated_at: scanned.updated_at,
			properties: read.properties,
		};
		if (!request.where.every((predicate) => matchesPredicate(view, predicate)))
			continue;
		coverage.matched += 1;
		const position: QueryPosition = {
			path: scanned.path,
			keys: request.sort.map((key) => sortKeyOf(targetValue(view, key))),
		};
		if (
			input.cursor !== undefined &&
			compareQueryPositions(position, input.cursor.after, directions) <= 0
		)
			continue;
		matched.push({
			...position,
			row: {
				path: scanned.path,
				etag,
				size: scanned.size,
				updated_at: scanned.updated_at,
				...(request.properties.length === 0
					? {}
					: { properties: project(read.properties, request.properties) }),
			},
		});
	}
	matched.sort((left, right) => compareQueryPositions(left, right, directions));
	const rows: MatchedRow["row"][] = [];
	let pageBytes = 0;
	let last: MatchedRow | undefined;
	for (const entry of matched) {
		if (rows.length >= request.limit) break;
		const bytes = utf8Length(JSON.stringify(entry.row)) + 1;
		if (rows.length > 0 && pageBytes + bytes > NOTE_QUERY_LIMITS.pageBytes)
			break;
		pageBytes += bytes;
		rows.push(entry.row);
		last = entry;
	}
	const more = rows.length < matched.length;
	return {
		epoch,
		rows,
		...(more && last !== undefined
			? {
					next_cursor: encodeQueryCursor({
						v: 1,
						epoch,
						fingerprint: input.fingerprint,
						head_seq: input.cursor?.head_seq ?? input.headSeq,
						after: { keys: [...last.keys], path: last.path },
					}),
				}
			: {}),
		coverage,
		errors,
		changed:
			input.cursor !== undefined && input.cursor.head_seq !== input.headSeq,
	};
}

/**
 * Copy one converted value into plain arrays and plain objects. `Object.fromEntries` defines own
 * data properties, so a key such as `constructor` or `prototype` stays data and never calls a
 * setter. Durable Object RPC cannot clone null-prototype objects, so the response needs plain ones.
 */
function plainValue(value: FrontmatterValue): FrontmatterValue {
	if (Array.isArray(value)) return value.map(plainValue);
	if (typeof value !== "object" || value === null) return value;
	return Object.fromEntries(
		Object.keys(value).map((key) => [key, plainValue(value[key] ?? null)]),
	);
}

/** Copy the requested present properties into a plain object in request order. */
function project(
	properties: NoteProperties,
	names: readonly string[],
): Record<string, FrontmatterValue> {
	return Object.fromEntries(
		names.flatMap((name) =>
			properties.has(name)
				? [[name, plainValue(properties.get(name) ?? null)]]
				: [],
		),
	);
}

/** Native query operation that extends the shared read authority. */
export interface NoteQueryVaultGateway
	extends Pick<ReadVaultGateway, "authorize" | "finishAdmission"> {
	/** Run one structured query page under the active body-free read ticket. */
	queryNotes(
		context: AuthorizationContext,
		request: NoteQueryRequest,
		admissionId: string,
	): Promise<NoteQueryResponse>;
}

/**
 * Authorize one body-free read ticket, run the query page in one Durable Object call, and return
 * response ownership. The ticket binds no path, like search. A known Durable Object failure keeps
 * its settlement for the response owner.
 */
export async function readNoteQuery(
	gateway: NoteQueryVaultGateway,
	context: AuthorizationContext,
	request: NoteQueryRequest,
	signal?: AbortSignal,
): Promise<ReadOutcome<NoteQueryResult>> {
	const parsed = NoteQueryRequestSchema.parse(request);
	assertReadDemand(signal);
	let authorized: AdmissionResult;
	try {
		authorized = await gateway.authorize(context, {
			op: "read",
			paths: [],
			precondition: { kind: "none" },
			payload_hash: EMPTY_PAYLOAD_HASH,
			size: 0,
		});
	} catch (error) {
		if (error instanceof AdmissionDenied)
			return { ok: false, failure: error.failure };
		throw error;
	}
	if (!authorized.ok) return authorized;
	const ticketId = authorized.ticket.id;
	try {
		assertReadDemand(signal);
		const response = await gateway.queryNotes(context, parsed, ticketId);
		if (!response.ok)
			return {
				ok: false,
				failure: response.failure,
				settle: async () =>
					gateway.finishAdmission(context, ticketId, "settled"),
			};
		assertReadDemand(signal);
		return createReadSession(gateway, context, ticketId, response.body);
	} catch (error) {
		if (
			error instanceof ReadAborted ||
			error instanceof AdmissionDenied ||
			error instanceof FileOperationDenied
		)
			return {
				ok: false,
				failure:
					error instanceof ReadAborted
						? { kind: "invalid_request" }
						: error.failure,
				settle: async () =>
					gateway.finishAdmission(
						context,
						ticketId,
						knownFailureCompletion(error),
					),
			};
		throw error;
	}
}
