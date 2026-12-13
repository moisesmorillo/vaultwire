import { findMarkdownSection } from "@worker/application/markdown-sections";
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
