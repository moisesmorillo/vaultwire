import {
	bodyReadWindow,
	FRONTMATTER_PREFIX_UNITS,
	findMarkdownSection,
	frontmatterBodyOffset,
} from "@worker/application/markdown-sections";
import { describe, expect, it } from "vitest";

/** Synthetic note with nested, repeated, and fenced headings. */
const NOTE = [
	"# Plan",
	"intro",
	"## Today",
	"- [ ] a",
	"### Detail",
	"detail text",
	"## Later",
	"- [ ] b",
	"```",
	"## Today",
	"```",
	"",
].join("\n");

describe("findMarkdownSection", () => {
	it("returns the section with subheadings up to the next same-level heading", () => {
		const result = findMarkdownSection(NOTE, "Today", true);
		expect(result).toEqual({
			ok: true,
			heading: "Today",
			offset: NOTE.indexOf("## Today"),
			length: NOTE.indexOf("## Later") - NOTE.indexOf("## Today"),
		});
	});

	it("stops at the next heading of any level without subheadings", () => {
		const result = findMarkdownSection(NOTE, "## Today", false);
		expect(result).toMatchObject({
			ok: true,
			offset: NOTE.indexOf("## Today"),
			length: NOTE.indexOf("### Detail") - NOTE.indexOf("## Today"),
		});
	});

	it("runs the last section to the end of the note and ignores fenced headings", () => {
		const result = findMarkdownSection(NOTE, "Later", true);
		expect(result).toMatchObject({
			ok: true,
			offset: NOTE.indexOf("## Later"),
			length: NOTE.length - NOTE.indexOf("## Later"),
		});
	});

	it("reports absent and repeated headings", () => {
		expect(findMarkdownSection(NOTE, "Missing", true)).toEqual({
			ok: false,
			failure: { kind: "heading_not_found" },
		});
		expect(findMarkdownSection("## A\nx\n## A\ny\n", "A", true)).toEqual({
			ok: false,
			failure: { kind: "heading_not_unique", match_count: 2 },
		});
	});

	it("counts offsets in UTF-16 code units with non-BMP text", () => {
		const content = "# 🙂 Emoji 🙂\n𝒳 text\n## Next 🙂\nend";
		const result = findMarkdownSection(content, "Next 🙂", true);
		expect(result).toEqual({
			ok: true,
			heading: "Next 🙂",
			offset: content.indexOf("## Next"),
			length: content.length - content.indexOf("## Next"),
		});
		if (!result.ok) throw new Error("expected section");
		expect(content.slice(result.offset, result.offset + result.length)).toBe(
			"## Next 🙂\nend",
		);
	});

	it("starts the outline after YAML frontmatter", () => {
		const note = "---\n# Tasks\nnote: |\n  ```\n---\n# Tasks\n- [ ] ship it\n";
		const body = note.lastIndexOf("# Tasks");
		expect(findMarkdownSection(note, "Tasks", true)).toEqual({
			ok: true,
			heading: "Tasks",
			offset: body,
			length: note.length - body,
		});
		expect(
			findMarkdownSection("---\n# Only\n---\ntext\n", "Only", true),
		).toEqual({ ok: false, failure: { kind: "heading_not_found" } });
	});
});

/** Prefix plus lookahead that a caller passes to the boundary function. */
const WINDOW = FRONTMATTER_PREFIX_UNITS + 2;

/**
 * Call the boundary function as a reader does: with at most the first 65,538 units and
 * `complete` true only when the note ends inside them.
 */
function boundaryOf(note: string): number | null {
	return frontmatterBodyOffset(note.slice(0, WINDOW), note.length <= WINDOW);
}

/**
 * Build a long note whose closing `---` line terminator starts at UTF-16 unit `terminator`.
 * One filler property line pads the frontmatter, and a body longer than the window follows.
 */
function closingAt(terminator: number, ending = "\n"): string {
	const filler = `a: ${"x".repeat(terminator - 11)}`;
	const note = `---\n${filler}\n---${ending}`;
	expect(note.indexOf(`---${ending}`, 4) + 3).toBe(terminator);
	return `${note}${"body\n".repeat(20_000)}`;
}

describe("frontmatterBodyOffset", () => {
	it("returns 0 for a note without an opening line", () => {
		expect(boundaryOf("# Title\n---\nbody\n")).toBe(0);
		expect(boundaryOf("")).toBe(0);
		expect(boundaryOf(`${"x".repeat(100_000)}\n---\n`)).toBe(0);
	});

	it("returns the body start after a closing line inside the prefix", () => {
		const note = "---\ntitle: a\n---\n# Body\n";
		expect(boundaryOf(note)).toBe(note.indexOf("# Body"));
		expect(boundaryOf(`${note}${"z".repeat(100_000)}`)).toBe(
			note.indexOf("# Body"),
		);
	});

	it("accepts the ... closing line, CRLF, lone CR, and trailing spaces", () => {
		expect(boundaryOf("---\na: 1\n...\nbody")).toBe(13);
		expect(boundaryOf("---  \r\na: 1\r\n---\t\r\nbody")).toBe(19);
		expect(boundaryOf("---\ra: 1\r---\rbody")).toBe(13);
	});

	it("returns 0 when a short note ends without a closing line", () => {
		expect(boundaryOf("---\na: 1\nbody\n")).toBe(0);
		expect(boundaryOf(`---\n${"a".repeat(FRONTMATTER_PREFIX_UNITS - 4)}`)).toBe(
			0,
		);
	});

	it("returns null when the note continues past the prefix without a closing line", () => {
		expect(boundaryOf(`---\n${"a: 1\n".repeat(20_000)}---\nbody`)).toBeNull();
		expect(
			boundaryOf(`---\n${"a".repeat(FRONTMATTER_PREFIX_UNITS - 3)}`),
		).toBeNull();
	});

	it("counts a closing line only when its terminator starts before unit 65,536", () => {
		expect(boundaryOf(closingAt(65_535))).toBe(65_536);
		expect(boundaryOf(closingAt(65_536))).toBeNull();
		expect(boundaryOf(closingAt(65_537))).toBeNull();
	});

	it("completes a CRLF whose CR is unit 65,535 with the lookahead", () => {
		expect(boundaryOf(closingAt(65_535, "\r\n"))).toBe(65_537);
		expect(boundaryOf(closingAt(65_535, "\r"))).toBe(65_536);
	});

	it("uses the full-note rule for a note of exactly 65,536 units", () => {
		const head = "---\n";
		const tail = "\n---";
		const note = `${head}a: ${"x".repeat(FRONTMATTER_PREFIX_UNITS - head.length - tail.length - 3)}${tail}`;
		expect(note).toHaveLength(FRONTMATTER_PREFIX_UNITS);
		expect(boundaryOf(note)).toBe(FRONTMATTER_PREFIX_UNITS);
	});

	it("ignores a surrogate pair cut at the window edge", () => {
		const frontmatter = "---\nemoji: 💖\n---\n";
		const pad = "a".repeat(WINDOW - frontmatter.length - 1);
		const note = `${frontmatter}${pad}💖tail`;
		expect(note.charCodeAt(WINDOW - 1)).toBe(0xd83d);
		expect(boundaryOf(note)).toBe(frontmatter.length);
		const open = `---\n${"b".repeat(WINDOW - 5)}💖---\nbody`;
		expect(boundaryOf(open)).toBeNull();
	});
});

describe("bodyReadWindow", () => {
	it("starts at the body and reports only cut body text as truncated", () => {
		expect(bodyReadWindow(100, 20, 0, undefined)).toEqual({
			start: 20,
			end: 100,
			truncated: false,
		});
		expect(bodyReadWindow(100, 20, 10, 30)).toEqual({
			start: 20,
			end: 40,
			truncated: true,
		});
		expect(bodyReadWindow(100, 20, 30, undefined)).toEqual({
			start: 30,
			end: 100,
			truncated: true,
		});
	});

	it("returns an empty window inside the frontmatter or past the note end", () => {
		expect(bodyReadWindow(100, 20, 0, 10)).toEqual({
			start: 20,
			end: 20,
			truncated: true,
		});
		expect(bodyReadWindow(100, 20, 150, 10)).toEqual({
			start: 100,
			end: 100,
			truncated: true,
		});
		expect(bodyReadWindow(20, 20, 0, 5)).toEqual({
			start: 20,
			end: 20,
			truncated: false,
		});
	});
});
