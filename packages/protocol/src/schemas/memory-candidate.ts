/**
 * Candidate schema version 1 of the local staging-only tool `memory_propose` (agent-memory
 * spec, "Candidate channel and schema"). The model supplies these fields only. The adapter
 * adds the session, epoch, operation key, observed ETag and evidence attestation, and derives
 * `intent` and `prior` from `replaces`. The server never receives this object as it is.
 * @packageDocumentation
 */
import { MemoryIdSchema } from "@protocol/schemas/memory";
import * as z from "zod";

/** Version of the candidate schema in this file. */
export const MEMORY_CANDIDATE_SCHEMA_VERSION = 1;

/** Most UTF-8 bytes of `condition` and `learning` together. */
export const MEMORY_CANDIDATE_TEXT_MAX_BYTES = 1024;

/** Most UTF-8 bytes of the serialized `evidence` array. */
export const MEMORY_CANDIDATE_EVIDENCE_MAX_BYTES = 1024;

/** Most UTF-8 bytes of one evidence `command` or `observation`. */
export const MEMORY_EVIDENCE_FIELD_MAX_BYTES = 256;

/** Most UTF-8 bytes of `source`. */
export const MEMORY_CANDIDATE_SOURCE_MAX_BYTES = 128;

/** Most UTF-8 bytes of the whole serialized candidate, the note and import item limit. */
export const MEMORY_CANDIDATE_MAX_BYTES = 4096;

/** Most evidence items of one candidate. */
export const MEMORY_CANDIDATE_EVIDENCE_MAX_ITEMS = 3;

/** Most recalled IDs of one candidate: one automatic and two deliberate recalls of three. */
export const MEMORY_CANDIDATE_RECALLED_MAX = 9;

/** UTF-8 byte length, the unit of every candidate limit. */
function utf8Bytes(value: string): number {
	return new TextEncoder().encode(value).byteLength;
}

/**
 * Whether `value` is clean candidate text: NFC, LF as the only line end, and no other C0,
 * DEL, C1, line or paragraph separator, bidirectional control or mark, or invisible format
 * character (zero width space, word joiner, byte order mark, soft hyphen, Mongolian vowel
 * separator). A separator acts as a hidden line end. A bidirectional or invisible character
 * can hide or reorder text for a reviewer, or split a word that a check looks for.
 */
function isCleanText(value: string): boolean {
	if (value.normalize("NFC") !== value) return false;
	return ![...value].some((character) => {
		const code = character.codePointAt(0) ?? 0;
		return (
			(code < 0x20 && code !== 0x0a) ||
			(code >= 0x7f && code <= 0x9f) ||
			code === 0x00ad ||
			code === 0x061c ||
			code === 0x180e ||
			code === 0x200b ||
			code === 0x2060 ||
			code === 0xfeff ||
			code === 0x200e ||
			code === 0x200f ||
			code === 0x2028 ||
			code === 0x2029 ||
			(code >= 0x202a && code <= 0x202e) ||
			(code >= 0x2066 && code <= 0x2069)
		);
	});
}

/** Non-empty clean text of at most `maxBytes` UTF-8 bytes. */
function cleanText(maxBytes: number) {
	return z
		.string()
		.min(1)
		.refine(isCleanText, "Text must be NFC with LF line ends only.")
		.refine((value) => utf8Bytes(value) <= maxBytes, "Text is too long.");
}

/**
 * A repository-relative path with a line, and an optional column: `README.md:12:3`. The path
 * part needs a `.` or a `/`, so a URL scheme with a number, such as `mailto:1234`, never counts
 * as a path.
 */
const PATH_WITH_LINE = /^([^:]*[./][^:]*):\d{1,9}(?::\d{1,9})?$/;

/**
 * Whether `value` is a safe repository-relative path: no leading `/`, `~` or `:`, no
 * backslash, no drive letter and no `..` segment.
 */
function isRelativePath(value: string): boolean {
	if (value === "" || /^[/~:]/.test(value)) return false;
	if (value.includes("\\") || /^[A-Za-z]:/.test(value)) return false;
	return value.split("/").every((segment) => segment !== "..");
}

/**
 * Whether `value` is an acceptable `source`: a repository-relative path with an optional
 * `:line` or `:line:column`, a commit SHA, an issue or pull request reference, or an
 * `https://` URL without user information or query. Refuses an absolute path, a drive letter, a
 * backslash, a leading `~` and a `..` segment.
 */
function isSafeSource(value: string): boolean {
	const located = PATH_WITH_LINE.exec(value);
	if (located) {
		const path = located[1] ?? "";
		return isRelativePath(path);
	}
	if (
		/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value) &&
		!/^[A-Za-z]:[\\/]/.test(value)
	) {
		let url: URL;
		try {
			url = new URL(value);
		} catch {
			return false;
		}
		return (
			value.startsWith("https://") &&
			url.protocol === "https:" &&
			url.username === "" &&
			url.password === "" &&
			!value.includes("?")
		);
	}
	return isRelativePath(value);
}

/** Test evidence: a command that the adapter must have observed with the same outcome. */
export const MemoryTestEvidenceSchema = z
	.object({
		type: z.literal("test"),
		command: cleanText(MEMORY_EVIDENCE_FIELD_MAX_BYTES),
		outcome: z.enum(["pass", "fail"]),
		observation: cleanText(MEMORY_EVIDENCE_FIELD_MAX_BYTES),
	})
	.strict();

/** Commit evidence: a full lowercase SHA-1 or SHA-256 that the bound repository must hold. */
export const MemoryCommitEvidenceSchema = z
	.object({
		type: z.literal("commit"),
		sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
		observation: cleanText(MEMORY_EVIDENCE_FIELD_MAX_BYTES),
	})
	.strict();

/** User statement evidence: the adapter ties it to the current user turn. */
export const MemoryUserStatementEvidenceSchema = z
	.object({
		type: z.literal("user_statement"),
		observation: cleanText(MEMORY_EVIDENCE_FIELD_MAX_BYTES),
	})
	.strict();

/** One evidence item. The model proposes it. Only the adapter can attest it. */
export const MemoryEvidenceSchema = z.discriminatedUnion("type", [
	MemoryTestEvidenceSchema,
	MemoryCommitEvidenceSchema,
	MemoryUserStatementEvidenceSchema,
]);

/**
 * Field schemas of candidate schema version 1, without `recalled_ids` and `replaces`. The
 * staging candidate and the capture wire candidate share them, so each limit has one definition.
 */
export const MemoryCandidateFields = {
	schema_version: z.literal(MEMORY_CANDIDATE_SCHEMA_VERSION),
	kind: z.enum(["decision", "convention", "incident", "procedure"]),
	condition: cleanText(MEMORY_CANDIDATE_TEXT_MAX_BYTES),
	learning: cleanText(MEMORY_CANDIDATE_TEXT_MAX_BYTES),
	evidence: z
		.array(MemoryEvidenceSchema)
		.min(1)
		.max(MEMORY_CANDIDATE_EVIDENCE_MAX_ITEMS)
		.refine(
			(evidence) =>
				utf8Bytes(JSON.stringify(evidence)) <=
				MEMORY_CANDIDATE_EVIDENCE_MAX_BYTES,
			"Evidence is too long.",
		),
	source: cleanText(MEMORY_CANDIDATE_SOURCE_MAX_BYTES).refine(
		isSafeSource,
		"Source must be a repository-relative path, a commit or a reference.",
	),
};

/**
 * Whether `condition` and `learning` together hold at most 1,024 UTF-8 bytes. The schema
 * rejects an oversized pair and never cuts it.
 */
export function fitsMemoryCandidateText(candidate: {
	condition: string;
	learning: string;
}): boolean {
	return (
		utf8Bytes(candidate.condition) + utf8Bytes(candidate.learning) <=
		MEMORY_CANDIDATE_TEXT_MAX_BYTES
	);
}

/** Whether the serialized candidate holds at most 4 KiB UTF-8, the note limit. */
export function fitsMemoryCandidateSize(candidate: unknown): boolean {
	return utf8Bytes(JSON.stringify(candidate)) <= MEMORY_CANDIDATE_MAX_BYTES;
}

/**
 * Candidate schema version 1, a strict object, so an unknown field fails.
 *
 * Limits:
 * - `condition` plus `learning`: at most 1,024 UTF-8 bytes. The schema rejects and never cuts.
 * - `evidence`: 1 to 3 items, at most 1,024 serialized bytes together.
 * - `source`: at most 128 bytes. `recalled_ids`: at most 9 unique IDs.
 * - `replaces`: one of `recalled_ids`.
 * - The whole serialized candidate: at most 4 KiB. The field limits keep every valid
 *   candidate under it, so this limit is a backstop.
 *
 * Secret and credential shapes are a separate check, `findMemoryTextHazard`. The adapter and
 * the server both run it.
 */
export const MemoryCandidateSchema = z
	.object({
		...MemoryCandidateFields,
		recalled_ids: z
			.array(MemoryIdSchema)
			.max(MEMORY_CANDIDATE_RECALLED_MAX)
			.refine((ids) => new Set(ids).size === ids.length, "Duplicate IDs."),
		replaces: MemoryIdSchema.optional(),
	})
	.strict()
	.refine(fitsMemoryCandidateText, {
		message: "Condition and learning are too long.",
		path: ["learning"],
	})
	.refine(
		(candidate) =>
			candidate.replaces === undefined ||
			candidate.recalled_ids.includes(candidate.replaces),
		{ message: "Replaces must be a recalled ID.", path: ["replaces"] },
	)
	.refine(fitsMemoryCandidateSize, "Candidate is too long.");

/**
 * Arguments of the model-facing `memory_propose` tool: the candidate fields that only the model
 * can know, with a short help text. The adapter adds `schema_version` and `recalled_ids`, and
 * then checks the complete {@link MemoryCandidateSchema}. So this schema is for tool listings
 * only, and it changes no wire shape. One flat evidence object keeps the listing small. Only the
 * complete schema checks which fields each evidence type needs.
 */
export const MemoryProposeToolInputSchema = z
	.object({
		kind: MemoryCandidateFields.kind,
		condition: z
			.string()
			.describe(
				"When a later task needs this. Name the error, path or identifier.",
			),
		learning: z
			.string()
			.describe(
				"What that task must do, and why. At most 1,000 bytes with condition.",
			),
		evidence: z
			.array(
				z
					.object({
						type: z.enum(["user_statement", "test", "commit"]),
						observation: z
							.string()
							.describe(
								"The rule that the user stated, or what you saw. Not a request for work.",
							),
						command: z
							.string()
							.optional()
							.describe(
								"For test: the exact command that ran in this session. It starts with a test runner (bun test, npm test, pytest, go test, cargo test) and runs alone, with no ;, ||, & or redirection. Only pipe: set -o pipefail && <runner> | tail, tee or cat.",
							),
						outcome: z.enum(["pass", "fail"]).optional().describe("For test."),
						sha: z
							.string()
							.optional()
							.describe("For commit: full SHA in this repository."),
					})
					.strict(),
			)
			.min(1)
			.max(MEMORY_CANDIDATE_EVIDENCE_MAX_ITEMS),
		source: z
			.string()
			.describe("Repository-relative path, full commit SHA or https URL."),
		replaces: z
			.string()
			.optional()
			.describe("ID of the recalled memory that this one corrects."),
	})
	.strict();
