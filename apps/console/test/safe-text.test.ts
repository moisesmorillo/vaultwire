import { safePath, visibleControls } from "@console/safe-text";
import { describe, expect, it } from "vitest";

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

	it("removes each character that does not show or that changes the direction, and marks the path", () => {
		// A right-to-left override makes `gpj.exe` read as `exe.jpg`.
		expect(safePath("Photos/\u202Egpj.exe")).toEqual({
			text: "Photos/gpj.exe",
			hidden: true,
		});
		for (const hidden of [
			"\u200B",
			"\u200D",
			"\u200E",
			"\u200F",
			"\u2066",
			"\u2069",
			"\uFEFF",
			"\u00AD",
			"\u0000",
			"\u001B",
			"\u0085",
			"\n",
			"\t",
			"\u2028",
			"\u2029",
			"\uE000",
			"\uFFFF",
			"\uD800",
			"\u{E0041}",
		])
			expect(safePath(`Notes/a${hidden}b.md`), JSON.stringify(hidden)).toEqual({
				text: "Notes/ab.md",
				hidden: true,
			});
	});

	it("gives two paths that differ only by a hidden character the same text and one mark", () => {
		const plain = safePath("Notes/plan.md");
		const spoof = safePath("Notes/pl\u200Ban.md");
		expect(spoof.text).toBe(plain.text);
		expect([plain.hidden, spoof.hidden]).toEqual([false, true]);
	});

	it("gives an empty text for a path of hidden characters only", () => {
		expect(safePath("\u200B\u200B")).toEqual({ text: "", hidden: true });
	});
});

describe("note line that the owner reads", () => {
	it("shows each control and direction character as its code", () => {
		expect(visibleControls("a\u202Eb\u2066c\rd\u0000e\u200Ff")).toBe(
			"a⟨U+202E⟩b⟨U+2066⟩c⟨U+000D⟩d⟨U+0000⟩e⟨U+200F⟩f",
		);
	});

	it("keeps a tab, an emoji with a joiner and letters of other scripts", () => {
		for (const text of ["\tindent", "👩‍👩‍👧 family", "שלום", "naïve — text"])
			expect(visibleControls(text)).toBe(text);
	});
});
