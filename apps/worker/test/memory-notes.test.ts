import {
	classifyMemoryPath,
	isUnderMemoryRoot,
	MEMORY_ROOT,
	type MemoryNote,
	memoryFingerprint,
	memoryVectorId,
	parseMemoryNote,
	serializeMemoryNote,
} from "@worker/application/memory-notes";
import { sha256Sync } from "@worker/application/sha256";
import { describe, expect, it } from "vitest";

/** A valid UUIDv7 memory ID. */
const MEMORY_ID = "0193b8a2-7c4e-7d10-8f00-0123456789ab";
/** A second valid UUIDv7 memory ID. */
const OTHER_ID = "0193b8a2-7c4e-7d10-8f00-0123456789ac";
/** A 32-hex project ID made only of digits, which YAML would read as a number unquoted. */
const DIGIT_PROJECT = "12345678901234567890123456789012";

/** A valid project note. */
const NOTE: MemoryNote = {
	memoryId: MEMORY_ID,
	scope: DIGIT_PROJECT,
	kind: "convention",
	status: "current",
	created: "2026-12-13T10:00:00.000Z",
	updated: "2026-12-13T10:00:00.000Z",
	source: "session 42",
	supersedes: null,
	condition: "When the worker test suite runs",
	learning: "Use the local Workers runtime, never the personal vault.",
	evidence: "Observed in the test run of 2026-12-13.",
};

/** Serialize a note and fail the test when the serializer refuses it. */
function text(note: MemoryNote = NOTE): string {
	const result = serializeMemoryNote(note);
	if (!result.ok) throw new Error(`serialize refused: ${result.reason}`);
	return result.text;
}

describe("memory note format", () => {
	it("round-trips a project note and a general note", () => {
		expect(parseMemoryNote(text())).toEqual({ ok: true, note: NOTE });
		const general = {
			...NOTE,
			scope: "general",
			supersedes: OTHER_ID,
			kind: "incident" as const,
		};
		expect(parseMemoryNote(text(general))).toEqual({
			ok: true,
			note: general,
		});
	});

	it("writes the documented layout with LF line endings", () => {
		const serialized = text();
		expect(serialized).not.toContain("\r");
		expect(serialized.startsWith("---\nschema_version: 1\n")).toBe(true);
		expect(serialized).toContain(`project_id: "${DIGIT_PROJECT}"`);
		expect(serialized).toContain(
			"\n## Condition\n\nWhen the worker test suite runs\n\n## Learning\n\n",
		);
		expect(text({ ...NOTE, scope: "general" })).toContain("\nscope: general\n");
	});

	it("refuses CR line endings, oversized notes and oversized payloads", () => {
		expect(parseMemoryNote(text().replaceAll("\n", "\r\n"))).toEqual({
			ok: false,
			reason: "line_endings",
		});
		expect(parseMemoryNote(`${text()}${"x".repeat(4_096)}`)).toEqual({
			ok: false,
			reason: "oversized",
		});
		expect(
			serializeMemoryNote({ ...NOTE, evidence: "e".repeat(4_096) }),
		).toEqual({ ok: false, reason: "oversized" });
		const payload = {
			...NOTE,
			condition: "c".repeat(600),
			learning: "l".repeat(425),
		};
		expect(serializeMemoryNote(payload)).toEqual({
			ok: false,
			reason: "payload_too_large",
		});
		expect(
			serializeMemoryNote({ ...payload, learning: "l".repeat(424) }).ok,
		).toBe(true);
	});

	it("refuses unknown keys, nested values and missing or wrong fields", () => {
		const base = text();
		const cases = [
			base.replace("source: ", "extra: 1\nsource: "),
			base.replace("source: session 42", "source: [a, b]"),
			base.replace("schema_version: 1", "schema_version: 2"),
			base.replace(`memory_id: ${MEMORY_ID}`, "memory_id: not-a-uuid"),
			base.replace("kind: convention", "kind: rumor"),
			base.replace("status: current", "status: draft"),
			base.replace("created: 2026-12-13T10:00:00.000Z", "created: yesterday"),
			base.replace(
				`project_id: "${DIGIT_PROJECT}"`,
				"scope: general\nproject_id: x",
			),
			base.replace(
				`project_id: "${DIGIT_PROJECT}"`,
				`project_id: ${DIGIT_PROJECT}`,
			),
			base.replace(`project_id: "${DIGIT_PROJECT}"`, "scope: other"),
			base.replace("source: session 42\n", ""),
			base.replace("source: ", "source: a\nsource: "),
			base.replace("source: ", `supersedes: ${MEMORY_ID}\nsource: `),
		];
		for (const [index, candidate] of cases.entries())
			expect(parseMemoryNote(candidate), `case ${index}`).toMatchObject({
				ok: false,
			});
	});

	it("refuses to serialize a note that supersedes itself", () => {
		expect(serializeMemoryNote({ ...NOTE, supersedes: MEMORY_ID })).toEqual({
			ok: false,
			reason: "fields",
		});
	});

	it("refuses a body without the three sections in order", () => {
		const base = text();
		const cases = [
			base.replace("## Learning", "## Lesson"),
			base.replace(
				"## Evidence\n\nObserved in the test run of 2026-12-13.\n",
				"",
			),
			base.replace("When the worker test suite runs", ""),
			base.replace("## Condition\n", "Preamble\n\n## Condition\n"),
			base.replace("## Evidence", "## Extra\n\nx\n\n## Evidence"),
			base.replace("---\nschema_version", "schema_version"),
			base.replace("\n---\n\n## Condition", "\n\n## Condition"),
		];
		for (const [index, candidate] of cases.entries())
			expect(parseMemoryNote(candidate), `case ${index}`).toMatchObject({
				ok: false,
			});
	});

	it("never throws on hostile input", () => {
		const hostile = [
			"",
			"---",
			"---\n---\n",
			"---\n: :\n---\n",
			"---\n&a [*a]\n---\n",
			"---\n__proto__: 1\n---\n",
			"\u0000￿",
		];
		for (const candidate of hostile)
			expect(parseMemoryNote(candidate).ok).toBe(false);
	});
});

describe("memory fingerprint and vector ID", () => {
	it("hashes length-prefixed NFC UTF-8 fields", () => {
		const encoder = new TextEncoder();
		const fields = [DIGIT_PROJECT, "convention", "Cond", "Learn"];
		const parts = fields.flatMap((field) => {
			const bytes = encoder.encode(field);
			const length = new Uint8Array(4);
			new DataView(length.buffer).setUint32(0, bytes.byteLength);
			return [...length, ...bytes];
		});
		const expected = Array.from(sha256Sync(new Uint8Array(parts)), (byte) =>
			byte.toString(16).padStart(2, "0"),
		).join("");
		expect(
			memoryFingerprint(DIGIT_PROJECT, "convention", "Cond", "Learn"),
		).toBe(expected);
		expect(memoryFingerprint("general", "decision", "Café", "x")).toBe(
			memoryFingerprint("general", "decision", "Café", "x"),
		);
		expect(memoryFingerprint("general", "decision", "ab", "c")).not.toBe(
			memoryFingerprint("general", "decision", "a", "bc"),
		);
	});

	it("derives a 43-byte base64url vector ID from length-prefixed identity fields", () => {
		const input = {
			environment: "https://service.test",
			scope: "general",
			memoryId: MEMORY_ID,
			epoch: "0123456789abcdef0123456789abcdef",
			rev: 3,
			modelGeneration: 1,
		};
		const id = memoryVectorId(input);
		expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
		const encoder = new TextEncoder();
		const parts = [
			input.environment,
			input.scope,
			input.memoryId,
			input.epoch,
			"3",
			"1",
		].flatMap((field) => {
			const bytes = encoder.encode(field);
			const length = new Uint8Array(4);
			new DataView(length.buffer).setUint32(0, bytes.byteLength);
			return [...length, ...bytes];
		});
		const expected = btoa(
			String.fromCharCode(...sha256Sync(new Uint8Array(parts))),
		)
			.replaceAll("+", "-")
			.replaceAll("/", "_")
			.replace(/=+$/, "");
		expect(id).toBe(expected);
		expect(
			memoryVectorId({ ...input, environment: "a|b", scope: "c" }),
		).not.toBe(memoryVectorId({ ...input, environment: "a", scope: "b|c" }));
		for (const change of [
			{ environment: "https://other.test" },
			{ scope: DIGIT_PROJECT },
			{ memoryId: OTHER_ID },
			{ epoch: "fedcba9876543210fedcba9876543210" },
			{ rev: 4 },
			{ modelGeneration: 2 },
		])
			expect(memoryVectorId({ ...input, ...change })).not.toBe(id);
	});
});

describe("memory path classification", () => {
	it.each([
		["repos/h/o/r", { kind: "project", displayPath: "h/o/r", head: true }],
		["general", { kind: "general", head: true }],
		["_pilot/repos/h/o/r", { kind: "outside" }],
	] as const)("classifies permanent root folder %s", (folder, expected) => {
		expect(
			classifyMemoryPath(`Agents/Memory/${folder}/${MEMORY_ID}.md`),
		).toEqual(expected);
	});
	it("checks the exact memory prefix except the retired pilot", () => {
		expect(MEMORY_ROOT).toBe("Agents/Memory/");
		expect(isUnderMemoryRoot("Agents/Memory/_pilot/general/x.md")).toBe(false);
		expect(isUnderMemoryRoot("Agents/Memory/_pilot0/general/x.md")).toBe(true);
		expect(isUnderMemoryRoot("Agents/Memory/general/x.md")).toBe(true);
		expect(isUnderMemoryRoot("agents/memory/general/x.md")).toBe(false);
		expect(isUnderMemoryRoot("notes/a.md")).toBe(false);
	});

	it("maps head, archive, conflict, quarantine and other locations", () => {
		const root = MEMORY_ROOT;
		expect(classifyMemoryPath("notes/a.md")).toEqual({ kind: "outside" });
		expect(classifyMemoryPath(`${root}general/${MEMORY_ID}.md`)).toEqual({
			kind: "general",
			head: true,
		});
		expect(classifyMemoryPath(`${root}general/readme.md`)).toEqual({
			kind: "general",
			head: false,
		});
		expect(classifyMemoryPath(`${root}general/sub/${MEMORY_ID}.md`)).toEqual({
			kind: "general",
			head: false,
		});
		expect(
			classifyMemoryPath(`${root}repos/github.com/org/repo/${MEMORY_ID}.md`),
		).toEqual({
			kind: "project",
			displayPath: "github.com/org/repo",
			head: true,
		});
		const suffixed = `github.com/org/repo-${DIGIT_PROJECT}`;
		expect(
			classifyMemoryPath(`${root}repos/${suffixed}/${MEMORY_ID}.md`),
		).toEqual({ kind: "project", displayPath: suffixed, head: true });
		for (const folder of ["archive", "conflicts"])
			expect(
				classifyMemoryPath(
					`${root}repos/github.com/org/repo/${folder}/${MEMORY_ID}.md`,
				),
			).toEqual({
				kind: "project",
				displayPath: "github.com/org/repo",
				head: false,
			});
		expect(classifyMemoryPath(`${root}quarantine/${MEMORY_ID}.md`)).toEqual({
			kind: "quarantine",
		});
		expect(
			classifyMemoryPath(`${root}repos/github.com/org/${MEMORY_ID}.md`),
		).toEqual({ kind: "other" });
		expect(classifyMemoryPath(`${root}${MEMORY_ID}.md`)).toEqual({
			kind: "other",
		});
		expect(
			classifyMemoryPath(`${root}repos/github.com/org/repo/${MEMORY_ID}.txt`),
		).toEqual({
			kind: "project",
			displayPath: "github.com/org/repo",
			head: false,
		});
	});
});
