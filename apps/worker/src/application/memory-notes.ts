/**
 * Markdown format, path layout, fingerprint and vector identity of memory notes (agent-memory
 * spec, "Markdown and the derived registry"). Pure functions: no storage, no platform API.
 * @packageDocumentation
 */
import {
	MEMORY_SNIPPET_MAX_BYTES,
	MemoryIdSchema,
	MemoryProjectIdSchema,
} from "@vaultwire/protocol";
import { parseFrontmatterBlock } from "@worker/application/note-query";
import { sha256Sync } from "@worker/application/sha256";

/** Memory layout prefix. Enrollment controls access to project folders. */
export const MEMORY_ROOT = "Agents/Memory/";

/** Former pilot files remain ordinary vault files outside the memory projection. */
export const MEMORY_RETIRED_PILOT_ROOT = "Agents/Memory/_pilot/";

/** Most UTF-8 bytes of one serialized memory note. The projection never parses a larger file. */
export const MEMORY_NOTE_MAX_BYTES = 4096;

/** Most UTF-8 bytes of condition plus learning, the recall payload of one note. */
export const MEMORY_PAYLOAD_MAX_BYTES = MEMORY_SNIPPET_MAX_BYTES;

/** Scope name of general memory. A project scope is its 32-hex project ID. */
export const MEMORY_GENERAL_SCOPE = "general";

/** The note kinds of schema version 1. */
export const MEMORY_KINDS = [
	"decision",
	"convention",
	"incident",
	"procedure",
] as const;

/** One note kind of schema version 1. */
export type MemoryKind = (typeof MEMORY_KINDS)[number];

/** The `status` values that a note can carry. Only `current` can be a recall head. */
const MEMORY_STATUSES = ["current", "superseded", "retired"] as const;

/** The `status` value of a note. The ledger, not this value, decides the authority state. */
export type MemoryNoteStatus = (typeof MEMORY_STATUSES)[number];

/** Most UTF-8 bytes of the `source` reference. */
const MEMORY_SOURCE_MAX_BYTES = 256;

/**
 * One parsed memory note. `scope` is the project ID or `general`. `created` and `updated` are
 * ISO 8601 UTC timestamps. `condition`, `learning` and `evidence` are the trimmed section texts.
 */
export type MemoryNote = Readonly<{
	memoryId: string;
	scope: string;
	kind: MemoryKind;
	status: MemoryNoteStatus;
	created: string;
	updated: string;
	source: string;
	supersedes: string | null;
	condition: string;
	learning: string;
	evidence: string;
}>;

/**
 * Why a text is not a valid memory note.
 * - `oversized`: the text has more than 4,096 bytes.
 * - `line_endings`: the text has a CR.
 * - `frontmatter`: the text has no strict YAML block.
 * - `fields`: a key is missing, unknown or invalid.
 * - `body`: the three sections are not present in order.
 * - `payload_too_large`: condition plus learning have more than 1,024 bytes.
 */
export type MemoryNoteInvalidReason =
	| "oversized"
	| "line_endings"
	| "frontmatter"
	| "fields"
	| "body"
	| "payload_too_large";

/** Total parse result: a note or a typed reason. */
export type MemoryNoteParse =
	| { ok: true; note: MemoryNote }
	| { ok: false; reason: MemoryNoteInvalidReason };

/** Serialization result: the note text, or the reason that its own parse would fail. */
export type MemoryNoteSerialization =
	| { ok: true; text: string }
	| { ok: false; reason: MemoryNoteInvalidReason };

/** Frontmatter keys of schema version 1. Any other key makes the note invalid. */
const NOTE_KEYS = new Set([
	"schema_version",
	"memory_id",
	"project_id",
	"scope",
	"kind",
	"status",
	"created",
	"updated",
	"source",
	"supersedes",
]);

/** Section headings of the body, in their required order. */
const SECTIONS = ["## Condition", "## Learning", "## Evidence"] as const;

/** ISO 8601 UTC timestamp with optional milliseconds. */
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

/** Canonical lowercase UUIDv7 file name of a head location. */
const HEAD_FILE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.md$/;

/** UTF-8 byte length of a string. */
function utf8Length(value: string): number {
	return new TextEncoder().encode(value).byteLength;
}

/** Whether a value is a timestamp that matches {@link ISO_UTC} and names a real instant. */
function isIsoTimestamp(value: unknown): value is string {
	return (
		typeof value === "string" &&
		ISO_UTC.test(value) &&
		!Number.isNaN(Date.parse(value))
	);
}

/** Whether a value is a one-line `source` reference of 1 to 256 bytes without control characters. */
function isSource(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length > 0 &&
		utf8Length(value) <= MEMORY_SOURCE_MAX_BYTES &&
		// biome-ignore lint/suspicious/noControlCharactersInRegex: the check rejects control characters.
		!/[\u0000-\u001f\u007f]/.test(value)
	);
}

/** Read the typed frontmatter fields from one parsed property map, or `null` when one is invalid. */
function readFields(
	properties: ReadonlyMap<string, unknown>,
): Omit<MemoryNote, "condition" | "learning" | "evidence"> | null {
	for (const key of properties.keys()) if (!NOTE_KEYS.has(key)) return null;
	const memoryId = properties.get("memory_id");
	const projectId = properties.get("project_id");
	const scopeName = properties.get("scope");
	const kind = properties.get("kind");
	const status = properties.get("status");
	const created = properties.get("created");
	const updated = properties.get("updated");
	const source = properties.get("source");
	const supersedes = properties.get("supersedes");
	if (properties.get("schema_version") !== 1) return null;
	if (!MemoryIdSchema.safeParse(memoryId).success) return null;
	let scope: string;
	if (projectId !== undefined && scopeName === undefined) {
		if (!MemoryProjectIdSchema.safeParse(projectId).success) return null;
		scope = projectId as string;
	} else if (projectId === undefined && scopeName === MEMORY_GENERAL_SCOPE) {
		scope = MEMORY_GENERAL_SCOPE;
	} else return null;
	if (!MEMORY_KINDS.some((value) => value === kind)) return null;
	if (!MEMORY_STATUSES.some((value) => value === status)) return null;
	if (!isIsoTimestamp(created) || !isIsoTimestamp(updated)) return null;
	if (!isSource(source)) return null;
	if (
		supersedes !== undefined &&
		(!MemoryIdSchema.safeParse(supersedes).success || supersedes === memoryId)
	)
		return null;
	return {
		memoryId: memoryId as string,
		scope,
		kind: kind as MemoryKind,
		status: status as MemoryNoteStatus,
		created,
		updated,
		source,
		supersedes: (supersedes as string | undefined) ?? null,
	};
}

/**
 * Split the body lines after the frontmatter into the three section texts, or return `null`.
 * Only blank lines can come before `## Condition`. A first- or second-level heading other than
 * the three section headings makes the body ambiguous, so it is invalid. The function trims each text.
 * An empty text is invalid.
 */
function readSections(
	lines: readonly string[],
): [condition: string, learning: string, evidence: string] | null {
	const texts: string[][] = [];
	for (const line of lines) {
		const heading = SECTIONS.indexOf(line as (typeof SECTIONS)[number]);
		if (heading >= 0) {
			if (heading !== texts.length) return null;
			texts.push([]);
			continue;
		}
		if (/^#{1,2}(\s|$)/.test(line)) return null;
		const current = texts.at(-1);
		if (current) current.push(line);
		else if (line.trim() !== "") return null;
	}
	if (texts.length !== SECTIONS.length) return null;
	const [condition, learning, evidence] = texts.map((section) =>
		section.join("\n").trim(),
	);
	if (!condition || !learning || !evidence) return null;
	return [condition, learning, evidence];
}

/**
 * Parse one memory note. The function is total: it never throws and returns a typed reason for
 * every invalid input. It checks the byte length before it parses anything. The frontmatter is a
 * flat map of scalar values with exactly the schema-version-1 keys. The strict YAML 1.2
 * core-schema parser of structured queries reads it (no aliases, no tags, no duplicate keys).
 */
export function parseMemoryNote(text: string): MemoryNoteParse {
	try {
		if (utf8Length(text) > MEMORY_NOTE_MAX_BYTES)
			return { ok: false, reason: "oversized" };
		if (text.includes("\r")) return { ok: false, reason: "line_endings" };
		const lines = text.split("\n");
		if (lines[0] !== "---") return { ok: false, reason: "frontmatter" };
		const close = lines.indexOf("---", 1);
		if (close < 0) return { ok: false, reason: "frontmatter" };
		const block = `${lines.slice(1, close).join("\n")}\n`;
		const read = parseFrontmatterBlock(block);
		if (read.kind !== "properties") return { ok: false, reason: "frontmatter" };
		const fields = readFields(read.properties);
		if (!fields) return { ok: false, reason: "fields" };
		const sections = readSections(lines.slice(close + 1));
		if (!sections) return { ok: false, reason: "body" };
		const [condition, learning, evidence] = sections;
		if (utf8Length(condition) + utf8Length(learning) > MEMORY_PAYLOAD_MAX_BYTES)
			return { ok: false, reason: "payload_too_large" };
		return { ok: true, note: { ...fields, condition, learning, evidence } };
	} catch {
		return { ok: false, reason: "frontmatter" };
	}
}

/**
 * Write one scalar as YAML. Use the plain form when the strict parser reads it back as the
 * same string. Otherwise use a JSON (double-quoted YAML) string. So a digit-only project ID stays
 * a string.
 */
function yamlString(value: string): string {
	if (/^[A-Za-z0-9][A-Za-z0-9 ._:+/-]*$/.test(value) && !value.endsWith(" ")) {
		const read = parseFrontmatterBlock(`v: ${value}\n`);
		if (read.kind === "properties" && read.properties.get("v") === value)
			return value;
	}
	return JSON.stringify(value);
}

/**
 * Serialize one note in the canonical LF layout: frontmatter, then the condition, learning and
 * evidence sections. The function parses the result again. A note that its own parse refuses
 * or changes (for example untrimmed section text) returns a typed reason instead.
 */
export function serializeMemoryNote(note: MemoryNote): MemoryNoteSerialization {
	const scopeLine =
		note.scope === MEMORY_GENERAL_SCOPE
			? `scope: ${MEMORY_GENERAL_SCOPE}`
			: `project_id: ${yamlString(note.scope)}`;
	const header = [
		"---",
		"schema_version: 1",
		`memory_id: ${yamlString(note.memoryId)}`,
		scopeLine,
		`kind: ${yamlString(note.kind)}`,
		`status: ${yamlString(note.status)}`,
		`created: ${yamlString(note.created)}`,
		`updated: ${yamlString(note.updated)}`,
		`source: ${yamlString(note.source)}`,
		...(note.supersedes === null
			? []
			: [`supersedes: ${yamlString(note.supersedes)}`]),
		"---",
	];
	const text = `${header.join("\n")}\n\n${SECTIONS[0]}\n\n${note.condition}\n\n${SECTIONS[1]}\n\n${note.learning}\n\n${SECTIONS[2]}\n\n${note.evidence}\n`;
	const parsed = parseMemoryNote(text);
	if (!parsed.ok) return parsed;
	const same = (Object.keys(note) as (keyof MemoryNote)[]).every(
		(key) => parsed.note[key] === note[key],
	);
	return same ? { ok: true, text } : { ok: false, reason: "body" };
}

/** Lowercase hex of bytes. */
function hex(bytes: Uint8Array): string {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
		"",
	);
}

/**
 * Concatenate the UTF-8 bytes of each field after its 4-byte big-endian byte length. The length
 * prefixes keep `("ab", "c")` and `("a", "bc")` apart, also when a field holds a separator.
 */
function lengthPrefixed(fields: readonly string[]): Uint8Array {
	const encoder = new TextEncoder();
	const encoded = fields.map((field) => encoder.encode(field));
	const total = encoded.reduce((sum, field) => sum + 4 + field.byteLength, 0);
	const bytes = new Uint8Array(total);
	const view = new DataView(bytes.buffer);
	let offset = 0;
	for (const field of encoded) {
		view.setUint32(offset, field.byteLength);
		bytes.set(field, offset + 4);
		offset += 4 + field.byteLength;
	}
	return bytes;
}

/**
 * Scope-bound exact-duplicate fingerprint. It is the lowercase hex SHA-256 of four
 * length-prefixed fields: scope, kind, condition and learning, each in NFC.
 */
export function memoryFingerprint(
	scope: string,
	kind: string,
	condition: string,
	learning: string,
): string {
	return hex(
		sha256Sync(
			lengthPrefixed(
				[scope, kind, condition, learning].map((field) =>
					field.normalize("NFC"),
				),
			),
		),
	);
}

/** Identity fields of one external vector. `rev` is the note file revision. */
export type MemoryVectorIdentity = Readonly<{
	environment: string;
	scope: string;
	memoryId: string;
	epoch: string;
	rev: number;
	modelGeneration: number;
}>;

/**
 * Immutable external vector ID: unpadded base64url of SHA-256 over six length-prefixed fields.
 * The fields are environment, scope, memory ID, epoch, revision and model generation. The ID is
 * always 43 bytes, inside the 64-byte Vectorize ID limit. A new revision, epoch or model
 * generation gives a new ID.
 */
export function memoryVectorId(identity: MemoryVectorIdentity): string {
	const digest = sha256Sync(
		lengthPrefixed([
			identity.environment,
			identity.scope,
			identity.memoryId,
			identity.epoch,
			String(identity.rev),
			String(identity.modelGeneration),
		]),
	);
	return btoa(String.fromCharCode(...digest))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}

/**
 * Whether a vault path is under the memory root but outside the retired pilot. A plain, case-sensitive string check, so
 * the projection can skip every ordinary write before it runs any query.
 */
export function isUnderMemoryRoot(path: string): boolean {
	return (
		path.startsWith(MEMORY_ROOT) && !path.startsWith(MEMORY_RETIRED_PILOT_ROOT)
	);
}

/**
 * Location of a path in the memory layout. `outside`: not under the root. `quarantine`: ignored
 * entirely. `general` and `project`: inside a scope folder. `head` is true only for
 * `<memory_id>.md` directly in that folder (not in `archive/`, `conflicts/` or another
 * subfolder). `displayPath` is the three-segment project folder `<host>/<org>/<repo>`. The
 * project ID comes from a later `memory_projects` lookup. `other`: under the root but in no area.
 */
export type MemoryPathLocation =
	| { kind: "outside" }
	| { kind: "quarantine" }
	| { kind: "other" }
	| { kind: "general"; head: boolean }
	| { kind: "project"; displayPath: string; head: boolean };

/** Classify one vault path in the memory layout. Pure: it reads no storage. */
export function classifyMemoryPath(path: string): MemoryPathLocation {
	if (!isUnderMemoryRoot(path)) return { kind: "outside" };
	const segments = path.slice(MEMORY_ROOT.length).split("/");
	const [area, ...rest] = segments;
	if (area === "quarantine" && rest.length > 0) return { kind: "quarantine" };
	if (area === "general" && rest.length > 0)
		return {
			kind: "general",
			head: rest.length === 1 && HEAD_FILE.test(rest[0] ?? ""),
		};
	if (area === "repos" && rest.length >= 4) {
		const inside = rest.slice(3);
		return {
			kind: "project",
			displayPath: rest.slice(0, 3).join("/"),
			head: inside.length === 1 && HEAD_FILE.test(inside[0] ?? ""),
		};
	}
	return { kind: "other" };
}

/**
 * Compare two strings in UTF-8 byte order, the order of SQLite `BINARY` text comparison. UTF-8
 * byte order equals Unicode code point order, which differs from the UTF-16 order of `<` when a
 * character is above U+FFFF.
 */
export function compareUtf8(left: string, right: string): number {
	const a = Array.from(left, (character) => character.codePointAt(0) ?? 0);
	const b = Array.from(right, (character) => character.codePointAt(0) ?? 0);
	for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
		const difference = (a[index] ?? 0) - (b[index] ?? 0);
		if (difference !== 0) return difference;
	}
	return a.length - b.length;
}
