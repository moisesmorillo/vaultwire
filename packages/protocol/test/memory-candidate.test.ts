import { MemoryCandidateSchema } from "@protocol/schemas/memory-candidate";
import { describe, expect, it } from "vitest";

/** First recalled memory ID of the fixtures, a canonical UUIDv7. */
const RECALLED = "0193b2c4-1a2b-7abc-8def-0123456789ab";
/** Second recalled memory ID of the fixtures. */
const OTHER = "0193b2c4-1a2b-7abc-8def-0123456789ac";

/** Valid candidate with one test evidence item. Each test changes one field. */
function candidate(): Record<string, unknown> {
	return {
		schema_version: 1,
		kind: "convention",
		condition: "When a protocol shape changes",
		learning: "Define it once in packages/protocol with Zod.",
		evidence: [
			{
				type: "test",
				command: "bun run check",
				outcome: "pass",
				observation: "The check passed after the change.",
			},
		],
		source: "packages/protocol/src/schemas/memory.ts",
		recalled_ids: [],
	};
}

/** Parse one candidate and return whether the schema accepts it. */
function accepts(value: unknown): boolean {
	return MemoryCandidateSchema.safeParse(value).success;
}

describe("MemoryCandidateSchema", () => {
	it("accepts the three evidence types and an optional replacement", () => {
		expect(accepts(candidate())).toBe(true);
		expect(
			accepts({
				...candidate(),
				evidence: [
					{ type: "commit", sha: "a".repeat(40), observation: "Seen." },
					{ type: "commit", sha: "b".repeat(64), observation: "Seen." },
					{ type: "user_statement", observation: "The owner said so." },
				],
				recalled_ids: [RECALLED, OTHER],
				replaces: RECALLED,
			}),
		).toBe(true);
	});

	it.each([
		["an unknown field", { extra: 1 }],
		["another schema version", { schema_version: 2 }],
		["an unknown kind", { kind: "preference" }],
		["an empty condition", { condition: "" }],
		["an empty learning", { learning: "" }],
		["a CR line end", { learning: "One\r\nTwo" }],
		["a tab", { learning: "One\tTwo" }],
		["a C1 control", { learning: "One\u0085Two" }],
		["a bidi override", { condition: "When \u202eit applies" }],
		["a line separator", { learning: "One\u2028Two" }],
		["a paragraph separator", { learning: "One\u2029Two" }],
		["a left-to-right mark", { learning: "One\u200eTwo" }],
		["a right-to-left mark", { learning: "One\u200fTwo" }],
		["an Arabic letter mark", { learning: "One\u061cTwo" }],
		["a zero width space", { learning: "One\u200bTwo" }],
		["a byte order mark", { learning: "One\ufeffTwo" }],
		["a word joiner", { learning: "One\u2060Two" }],
		["a soft hyphen", { learning: "One\u00adTwo" }],
		["a Mongolian vowel separator", { learning: "One\u180eTwo" }],
		["text that is not NFC", { learning: "Cafe\u0301 rule" }],
		["no evidence", { evidence: [] }],
		["a replacement outside the recalled IDs", { replaces: RECALLED }],
		["duplicate recalled IDs", { recalled_ids: [RECALLED, RECALLED] }],
		["a recalled ID that is not a UUIDv7", { recalled_ids: ["abc"] }],
	])("rejects %s", (_name, patch) => {
		expect(accepts({ ...candidate(), ...patch })).toBe(false);
	});

	it("rejects a condition and learning pair over 1,024 bytes and does not cut it", () => {
		expect(
			accepts({ ...candidate(), condition: "c", learning: "é".repeat(511) }),
		).toBe(true);
		expect(
			accepts({ ...candidate(), condition: "cc", learning: "é".repeat(512) }),
		).toBe(false);
	});

	it("rejects more than three evidence items", () => {
		const item = { type: "user_statement", observation: "Said." };
		expect(
			accepts({ ...candidate(), evidence: [item, item, item, item] }),
		).toBe(false);
	});

	it("rejects evidence items over their limits", () => {
		const test = {
			type: "test",
			command: "x".repeat(257),
			outcome: "pass",
			observation: "o",
		};
		expect(accepts({ ...candidate(), evidence: [test] })).toBe(false);
		expect(
			accepts({
				...candidate(),
				evidence: [{ type: "user_statement", observation: "o".repeat(257) }],
			}),
		).toBe(false);
		expect(
			accepts({
				...candidate(),
				evidence: [
					{ type: "test", command: "c", outcome: "ok", observation: "o" },
				],
			}),
		).toBe(false);
		expect(
			accepts({
				...candidate(),
				evidence: [{ type: "commit", sha: "A".repeat(40), observation: "o" }],
			}),
		).toBe(false);
		expect(
			accepts({
				...candidate(),
				evidence: [{ type: "commit", sha: "a".repeat(41), observation: "o" }],
			}),
		).toBe(false);
	});

	it("rejects evidence over 1,024 serialized bytes together", () => {
		/** Test evidence whose command and observation each hold `n` ASCII bytes. */
		const item = (n: number) => ({
			type: "test",
			command: "c".repeat(n),
			outcome: "pass",
			observation: "o".repeat(n),
		});
		expect(
			accepts({ ...candidate(), evidence: [item(130), item(130), item(130)] }),
		).toBe(true);
		expect(
			accepts({ ...candidate(), evidence: [item(200), item(200), item(200)] }),
		).toBe(false);
	});

	it.each([
		["docs/spec.md"],
		["a".repeat(40)],
		["#123"],
		["moisesmorillo/vaultwire#242"],
		["https://github.com/example/repo/pull/12"],
		["README.md:12"],
		["apps/worker/src/index.ts:120:7"],
	])("accepts the source %s", (source) => {
		expect(accepts({ ...candidate(), source })).toBe(true);
	});

	it.each([
		["an absolute path", "/etc/hosts"],
		["a Windows absolute path", "C:\\work\\file.ts"],
		["a backslash path", "src\\file.ts"],
		["a home path", "~/notes.md"],
		["a parent segment", "docs/../secret.md"],
		["a URL with credentials", "https://user:pw@github.com/o/r"],
		["a URL with a user name", "https://user@github.com/o/r"],
		["a URL with a query", "https://github.com/o/r/pull/1?tab=files"],
		["a URL that is not HTTPS", "file:///etc/hosts"],
		["an HTTP URL with a port", "http://example.com:80"],
		["an absolute path with a line", "/etc/hosts:12"],
		["a parent path with a line", "../secret.md:3"],
		["a line without a path", ":12"],
		["a javascript scheme with a number", "javascript:12"],
		["a mailto scheme with a number", "mailto:1234"],
		["a data scheme with a number", "data:1"],
		["an HTTPS scheme with a port only", "https:443"],
		["an empty source", ""],
		["a source over 128 bytes", "a".repeat(129)],
	])("rejects %s as source", (_name, source) => {
		expect(accepts({ ...candidate(), source })).toBe(false);
	});

	it("rejects more than nine recalled IDs", () => {
		const ids = Array.from(
			{ length: 10 },
			(_, index) =>
				`0193b2c4-1a2b-7abc-8def-0123456789${index.toString(16).padStart(2, "0")}`,
		);
		expect(accepts({ ...candidate(), recalled_ids: ids })).toBe(false);
		expect(accepts({ ...candidate(), recalled_ids: ids.slice(0, 9) })).toBe(
			true,
		);
	});

	it("keeps the largest candidate that the field limits allow within 4 KiB", () => {
		const ids = Array.from(
			{ length: 9 },
			(_, index) =>
				`0193b2c4-1a2b-7abc-8def-0123456789${index.toString(16).padStart(2, "0")}`,
		);
		const item = { type: "user_statement", observation: '"'.repeat(140) };
		const largest = {
			...candidate(),
			kind: "procedure",
			condition: '"'.repeat(512),
			learning: '"'.repeat(512),
			evidence: [item, item, item],
			recalled_ids: ids,
			replaces: ids[0],
			source: '"'.repeat(128),
		};
		expect(accepts(largest)).toBe(true);
		expect(
			new TextEncoder().encode(JSON.stringify(largest)).byteLength,
		).toBeLessThanOrEqual(4096);
	});
});
