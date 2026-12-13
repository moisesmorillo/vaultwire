import {
	confirmSearchMatch,
	isFilteredSearch,
} from "@worker/application/search-filters";
import { describe, expect, it } from "vitest";

describe("isFilteredSearch", () => {
	it("treats absent and default-valued options as the unfiltered search", () => {
		expect(isFilteredSearch({ query: "abc", limit: 20 })).toBe(false);
		expect(
			isFilteredSearch({
				query: "abc",
				limit: 20,
				whole_word: false,
				scope: "all",
				include_heading: false,
			}),
		).toBe(false);
		expect(isFilteredSearch({ query: "abc", limit: 20, prefix: ["A/"] })).toBe(
			true,
		);
		expect(isFilteredSearch({ query: "abc", limit: 20, scope: "body" })).toBe(
			true,
		);
		expect(
			isFilteredSearch({ query: "abc", limit: 20, include_heading: true }),
		).toBe(true);
	});
});

describe("confirmSearchMatch", () => {
	const options = {
		wholeWord: false,
		scope: "all" as const,
		includeHeading: false,
	};

	it("folds case and diacritics like the trigram index", () => {
		expect(
			confirmSearchMatch("Un CAFÉ noir", "cafe", options)?.snippet,
		).toContain("CAFÉ");
		expect(confirmSearchMatch("nothing here", "cafe", options)).toBeUndefined();
	});

	it("rejects a match inside a longer word or identifier when whole_word is set", () => {
		const uuid = "id: 9f1c1036-2b7e-4a4d-8103-aa55e0c3b710";
		expect(
			confirmSearchMatch(uuid, "103", { ...options, wholeWord: true }),
		).toBeUndefined();
		expect(confirmSearchMatch(uuid, "103", options)).toBeDefined();
		expect(
			confirmSearchMatch(`${uuid}\nIssue 103 is open.`, "103", {
				...options,
				wholeWord: true,
			})?.snippet,
		).toContain("Issue 103 is open.");
		expect(
			confirmSearchMatch("x_103", "103", { ...options, wholeWord: true }),
		).toBeUndefined();
	});

	it("confirms only the requested part of the note", () => {
		const note = "---\nref: 103\n---\n# Body\nNo match here.\n";
		expect(
			confirmSearchMatch(note, "103", { ...options, scope: "body" }),
		).toBeUndefined();
		expect(
			confirmSearchMatch(note, "103", { ...options, scope: "frontmatter" }),
		).toBeDefined();
		const body = "---\nref: none\n---\n# Body\nref 103\n";
		expect(
			confirmSearchMatch(body, "103", { ...options, scope: "frontmatter" }),
		).toBeUndefined();
		expect(
			confirmSearchMatch(body, "103", { ...options, scope: "body" }),
		).toBeDefined();
	});

	it("reports the nearest preceding heading when asked", () => {
		const note = "intro 103\n# One\n## Two\ntext 777\n";
		expect(
			confirmSearchMatch(note, "777", { ...options, includeHeading: true }),
		).toMatchObject({ heading: "Two" });
		expect(
			confirmSearchMatch(note, "103", { ...options, includeHeading: true }),
		).toMatchObject({ heading: null });
		expect(confirmSearchMatch(note, "777", options)).not.toHaveProperty(
			"heading",
		);
	});

	it("bounds the snippet to 1,024 code points around the first qualifying match", () => {
		const note = `${"🙂".repeat(5_000)} needle ${"𝒳".repeat(5_000)}`;
		const snippet = confirmSearchMatch(note, "needle", options)?.snippet ?? "";
		expect(snippet).toContain("needle");
		expect(Array.from(snippet).length).toBeLessThanOrEqual(1_024);
		expect(snippet.startsWith("…")).toBe(true);
		expect(snippet.endsWith("…")).toBe(true);
		expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(snippet)).toBe(false);
	});
});
