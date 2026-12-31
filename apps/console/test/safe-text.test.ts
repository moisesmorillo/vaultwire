import { safePath, visibleControls } from "@console/safe-text";
import { describe, expect, it } from "vitest";

/** Each character that does not show in a path, with the code that the owner reads for it. */
const HIDDEN: readonly (readonly [character: string, code: string])[] = [
	["\u200B", "⟨U+200B⟩"],
	["\u200C", "⟨U+200C⟩"],
	["\u200D", "⟨U+200D⟩"],
	["\u200E", "⟨U+200E⟩"],
	["\u200F", "⟨U+200F⟩"],
	["\u202A", "⟨U+202A⟩"],
	["\u202E", "⟨U+202E⟩"],
	["\u2066", "⟨U+2066⟩"],
	["\u2069", "⟨U+2069⟩"],
	["\u061C", "⟨U+061C⟩"],
	["\u2060", "⟨U+2060⟩"],
	["\uFEFF", "⟨U+FEFF⟩"],
	["\u00AD", "⟨U+00AD⟩"],
	// Default-ignorable characters that are not format characters.
	["\u034F", "⟨U+034F⟩"],
	["\uFE0F", "⟨U+FE0F⟩"],
	["\uFE00", "⟨U+FE00⟩"],
	["\u{E0100}", "⟨U+E0100⟩"],
	["\u180B", "⟨U+180B⟩"],
	["\u115F", "⟨U+115F⟩"],
	["\u1160", "⟨U+1160⟩"],
	["\u3164", "⟨U+3164⟩"],
	["\uFFA0", "⟨U+FFA0⟩"],
	["\u17B4", "⟨U+17B4⟩"],
	// Tag characters.
	["\u{E0041}", "⟨U+E0041⟩"],
	["\u{E007F}", "⟨U+E007F⟩"],
	// Controls, separators, private use, unassigned and a lone surrogate.
	["\u0000", "⟨U+0000⟩"],
	["\u001B", "⟨U+001B⟩"],
	["\u0085", "⟨U+0085⟩"],
	["\n", "⟨U+000A⟩"],
	["\t", "⟨U+0009⟩"],
	["\u2028", "⟨U+2028⟩"],
	["\u2029", "⟨U+2029⟩"],
	["\uE000", "⟨U+E000⟩"],
	["\uFFFF", "⟨U+FFFF⟩"],
	["\uD800", "⟨U+D800⟩"],
	// A blank that is not the plain space.
	["\u2800", "⟨U+2800⟩"],
	["\u00A0", "⟨U+00A0⟩"],
	["\u2003", "⟨U+2003⟩"],
	["\u202F", "⟨U+202F⟩"],
	["\u3000", "⟨U+3000⟩"],
];

describe("path that the owner reads", () => {
	it("keeps a plain path, also with letters of other scripts and an emoji", () => {
		for (const path of [
			"Projects/plan.md",
			"Notas/años y más.md",
			"日本語/メモ.md",
			"מסמכים/תכנית.md",
			"Trips/🏔 summit.md",
		])
			expect(safePath(path)).toEqual({ text: path, hidden: false });
	});

	it("shows each character that does not show or that changes the direction as its own code, and marks the path", () => {
		// A right-to-left override makes `gpj.exe` read as `exe.jpg`.
		expect(safePath("Photos/\u202Egpj.exe")).toEqual({
			text: "Photos/⟨U+202E⟩gpj.exe",
			hidden: true,
		});
		for (const [character, code] of HIDDEN)
			expect(safePath(`Notes/a${character}b.md`), code).toEqual({
				text: `Notes/a${code}b.md`,
				hidden: true,
			});
	});

	it("gives a different text for each two paths that differ by a hidden character", () => {
		const paths = [
			"Notes/ab.md",
			...HIDDEN.map(([character]) => `Notes/a${character}b.md`),
			"Notes/a\u200B\u200Bb.md",
			"Notes/ab\u200B.md",
			// A path that holds the text of a code is not the path with the character.
			"Notes/a⟨U+200B⟩b.md",
		];
		const texts = paths.map((path) => safePath(path).text);
		expect(new Set(texts).size).toBe(paths.length);
		expect(safePath("Notes/a⟨U+200B⟩b.md")).toEqual({
			text: "Notes/a⟨U+27E8⟩U+200B⟩b.md",
			hidden: false,
		});
	});

	it("shows a plain space as a code where a page does not show it: beside another space, and at the start or the end of a part", () => {
		expect(safePath("Projects/my plan.md")).toEqual({
			text: "Projects/my plan.md",
			hidden: false,
		});
		expect(safePath("Projects/my  plan.md")).toEqual({
			text: "Projects/my⟨U+0020⟩⟨U+0020⟩plan.md",
			hidden: true,
		});
		expect(safePath("Projects/plan.md ").text).toBe("Projects/plan.md⟨U+0020⟩");
		expect(safePath(" Projects/plan.md").text).toBe("⟨U+0020⟩Projects/plan.md");
		// The check runs on each part between two slashes.
		expect(safePath("Projects /plan.md").text).toBe("Projects⟨U+0020⟩/plan.md");
		expect(safePath("Projects/ plan.md").text).toBe("Projects/⟨U+0020⟩plan.md");
		expect(safePath("a/ /b").text).toBe("a/⟨U+0020⟩/b");
		expect(safePath("a   b").text).toBe("a⟨U+0020⟩⟨U+0020⟩⟨U+0020⟩b");
	});

	it("never gives the same shown text for two different paths that differ by plain spaces", () => {
		const paths = [
			"Projects/my plan.md",
			"Projects/my  plan.md",
			"Projects/my   plan.md",
			"Projects/plan.md",
			"Projects/plan.md ",
			"Projects/plan.md  ",
			" Projects/plan.md",
			"Projects /plan.md",
			"Projects/ plan.md",
			"Projects/my\u00A0plan.md",
			"Projects/my \u00A0plan.md",
			// A path that holds the text of the space code is not the path with the space.
			"Projects/my⟨U+0020⟩ plan.md",
		];
		/** The text as a page shows it: runs of spaces are one space, and the ends have none. */
		const shown = (path: string) =>
			safePath(path).text.replace(/ +/g, " ").trim();
		expect(new Set(paths.map(shown)).size).toBe(paths.length);
		/** The shown text of a path whose parts each have their own run, as a path with a right-to-left letter has. */
		const parts = (path: string) =>
			path
				.split("/")
				.map((part) => safePath(part).text.replace(/ +/g, " ").trim())
				.join("/");
		expect(new Set(paths.map(parts)).size).toBe(paths.length);
		for (const path of paths) expect(parts(path)).toBe(shown(path));
	});

	it("shows the joiner and the selector of an emoji in a path, because a path is an identity", () => {
		expect(safePath("👩\u200D👧.md").text).toBe("👩⟨U+200D⟩👧.md");
		expect(safePath("❤\uFE0F.md").text).toBe("❤⟨U+FE0F⟩.md");
	});

	it("gives only codes for a path of hidden characters only", () => {
		expect(safePath("\u200B\u200B")).toEqual({
			text: "⟨U+200B⟩⟨U+200B⟩",
			hidden: true,
		});
	});
});

describe("note line that the owner reads", () => {
	it("shows each control and direction character as its code", () => {
		expect(visibleControls("a\u202Eb\u2066c\rd\u0000e\u200Ff")).toBe(
			"a⟨U+202E⟩b⟨U+2066⟩c⟨U+000D⟩d⟨U+0000⟩e⟨U+200F⟩f",
		);
	});

	it("shows text that does not show: tag characters, zero-width characters and fillers", () => {
		// Tag characters can hold an instruction that no person sees.
		const tags = Array.from("do it", (letter) =>
			String.fromCodePoint(0xe0000 + (letter.codePointAt(0) ?? 0)),
		).join("");
		expect(visibleControls(`Keep.${tags}`)).toBe(
			"Keep.⟨U+E0064⟩⟨U+E006F⟩⟨U+E0020⟩⟨U+E0069⟩⟨U+E0074⟩",
		);
		expect(visibleControls("Keep.\u200B")).toBe("Keep.⟨U+200B⟩");
		expect(visibleControls("a\u200Cb\u2060c\uFEFFd\u00ADe\u034Ff")).toBe(
			"a⟨U+200C⟩b⟨U+2060⟩c⟨U+FEFF⟩d⟨U+00AD⟩e⟨U+034F⟩f",
		);
		expect(visibleControls("a\u3164b\u115Fc\u{E0100}d\u2028e\uD800f")).toBe(
			"a⟨U+3164⟩b⟨U+115F⟩c⟨U+E0100⟩d⟨U+2028⟩e⟨U+D800⟩f",
		);
		// A flag emoji does not make the tag characters after it a part of an emoji.
		expect(visibleControls("\u{1F3F4}\u{E0067}\u{E007F}")).toBe(
			"\u{1F3F4}⟨U+E0067⟩⟨U+E007F⟩",
		);
	});

	it("keeps the joiner and the selector inside an emoji sequence, and shows them in other places", () => {
		for (const emoji of [
			"👩‍👩‍👧 family",
			"❤\uFE0F",
			"👍🏽",
			"🏳\uFE0F\u200D🌈",
			"👩🏽\u200D💻",
			"1\uFE0F\u20E3",
		])
			expect(visibleControls(emoji), emoji).toBe(emoji);
		expect(visibleControls("a\u200Db")).toBe("a⟨U+200D⟩b");
		expect(visibleControls("a\uFE0F")).toBe("a⟨U+FE0F⟩");
		expect(visibleControls("1\uFE0F")).toBe("1⟨U+FE0F⟩");
		expect(visibleControls("👩\u200Da")).toBe("👩⟨U+200D⟩a");
		expect(visibleControls("👩\u200D\u200D👧")).toBe("👩⟨U+200D⟩⟨U+200D⟩👧");
		expect(visibleControls("❤\uFE0F\uFE0F")).toBe("❤\uFE0F⟨U+FE0F⟩");
	});

	it("keeps a tab, a plain space of another kind and letters of other scripts", () => {
		for (const text of ["\tindent", "שלום", "naïve — text", "20\u00A0km"])
			expect(visibleControls(text)).toBe(text);
	});
});
