import {
	confirmSearchMatch,
	confirmSearchMatches,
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

	it("folds case and diacritics for a found match", () => {
		const found = confirmSearchMatch("Un CAFÉ noir", "cafe", options);
		expect(found.status).toBe("match");
		expect(found.status === "match" && found.snippet).toContain("CAFÉ");
		expect(
			confirmSearchMatch("un cafe\u0301 noir", "CAFÉ", options).status,
		).toBe("match");
	});

	it.each([
		["ΛΟΓΟΣ", "λογος"],
		["λογος", "λογοσ"],
		["µm", "μm"],
		["ſun", "sun"],
		["ẛun", "sun"],
		["ϐaa", "βaa"],
		["ϵaa", "εaa"],
		["ϑaa", "θaa"],
		["ϰaa", "κaa"],
		["ϖaa", "πaa"],
		["ϱaa", "ρaa"],
		["ϕaa", "φaa"],
		["a\u0345aa", "aιaa"],
		["\u1fbeaa", "ιaa"],
		["ЁЛКА", "ёлка"],
		["Straße", "straße"],
	])("folds %s like the index for query %s", (content, query) => {
		expect(confirmSearchMatch(content, query, options).status).toBe("match");
	});

	it("keeps an undecidable candidate when the fold finds no occurrence", () => {
		expect(confirmSearchMatch("nothing here", "cafe", options)).toEqual({
			status: "undecided",
		});
		expect(
			confirmSearchMatch("nothing here", "cafe", {
				wholeWord: true,
				scope: "body",
				includeHeading: true,
			}),
		).toEqual({ status: "undecided" });
	});

	it("rejects a match inside a longer word or identifier when whole_word is set", () => {
		const uuid = "id: 9f1c1036-2b7e-4a4d-8103-aa55e0c3b710";
		expect(
			confirmSearchMatch(uuid, "103", { ...options, wholeWord: true }),
		).toEqual({ status: "rejected" });
		expect(confirmSearchMatch(uuid, "103", options).status).toBe("match");
		const word = confirmSearchMatch(`${uuid}\nIssue 103 is open.`, "103", {
			...options,
			wholeWord: true,
		});
		expect(word.status === "match" && word.snippet).toContain(
			"Issue 103 is open.",
		);
		expect(
			confirmSearchMatch("x_103", "103", { ...options, wholeWord: true }),
		).toEqual({ status: "rejected" });
		expect(
			confirmSearchMatch("ЁЛКА103", "ёлка", { ...options, wholeWord: true }),
		).toEqual({ status: "rejected" });
	});

	it("confirms only the requested part of the note", () => {
		const note = "---\nref: 103\n---\n# Body\nNo match here.\n";
		expect(
			confirmSearchMatch(note, "103", { ...options, scope: "body" }),
		).toEqual({ status: "rejected" });
		expect(
			confirmSearchMatch(note, "103", { ...options, scope: "frontmatter" })
				.status,
		).toBe("match");
		const body = "---\nref: none\n---\n# Body\nref 103\n";
		expect(
			confirmSearchMatch(body, "103", { ...options, scope: "frontmatter" }),
		).toEqual({ status: "rejected" });
		expect(
			confirmSearchMatch(body, "103", { ...options, scope: "body" }).status,
		).toBe("match");
	});

	it("keeps a body-scope snippet out of the frontmatter", () => {
		const note =
			"---\nid: 9f1c1036-2b7e-4a4d-8103-aa55e0c3b710\n---\nIssue 103 is open.\n";
		const found = confirmSearchMatch(note, "103", {
			...options,
			wholeWord: true,
			scope: "body",
		});
		expect(found).toEqual({
			status: "match",
			snippet: "…Issue 103 is open.\n",
		});
	});

	it("keeps a frontmatter-scope snippet out of the body", () => {
		const note = "---\nticket: 103\n---\nBody text 103 here.\n";
		const found = confirmSearchMatch(note, "103", {
			...options,
			scope: "frontmatter",
		});
		expect(found).toEqual({
			status: "match",
			snippet: "---\nticket: 103\n---\n…",
		});
	});

	it.each([
		["body", "Issue 103 here\n", "Issue 103 here\n"],
		["body", "---\r\nt: x\r\n---\r\nbody 103\r\n", "…body 103\r\n"],
		[
			"frontmatter",
			"---\r\nt: 103\r\n---\r\nbody\r\n",
			"---\r\nt: 103\r\n---\r\n…",
		],
		["frontmatter", "---\nt: 103\n...\nbody\n", "---\nt: 103\n...\n…"],
		["frontmatter", "---\nt: 103\n---", "---\nt: 103\n---"],
	] as const)(
		"bounds a %s snippet at the scope edge of %j",
		(scope, note, snippet) => {
			expect(confirmSearchMatch(note, "103", { ...options, scope })).toEqual({
				status: "match",
				snippet,
			});
		},
	);

	it("keeps the whole-note snippet for scope all", () => {
		const note = "---\nticket: 103\n---\nBody text here.\n";
		const found = confirmSearchMatch(note, "103", options);
		expect(found).toEqual({ status: "match", snippet: note });
	});

	it("reports the nearest preceding body heading when asked", () => {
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
		expect(
			confirmSearchMatch("---\n# owner comment\n---\nbody 103\n", "103", {
				...options,
				includeHeading: true,
			}),
		).toMatchObject({ heading: null });
	});

	it("bounds the snippet to 1,024 code points around the first qualifying match", () => {
		const note = `${"🙂".repeat(5_000)} needle ${"𝒳".repeat(5_000)}`;
		const found = confirmSearchMatch(note, "needle", options);
		const snippet = found.status === "match" ? found.snippet : "";
		expect(snippet).toContain("needle");
		expect(Array.from(snippet).length).toBeLessThanOrEqual(1_024);
		expect(snippet.startsWith("…")).toBe(true);
		expect(snippet.endsWith("…")).toBe(true);
		expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(snippet)).toBe(false);
	});

	it("maps offsets back to the source after non-ASCII folding", () => {
		const found = confirmSearchMatch("Ⅰ ﬁ café ΛΟΓΟΣ 103 end", "103", {
			...options,
			wholeWord: true,
		});
		expect(found.status === "match" && found.snippet).toBe(
			"Ⅰ ﬁ café ΛΟΓΟΣ 103 end",
		);
	});
});

describe("confirmSearchMatches", () => {
	const options = {
		wholeWord: true,
		scope: "body" as const,
		includeHeading: true,
	};

	it("returns one outcome per query in input order, equal to the one-query check", () => {
		const note =
			"---\nticket: 103\n---\n# Board\nid x103y and the ёлка tree\n## Open\nab\ufffecd 103 café\n";
		const queries = ["103", "елка", "ab\ufffdcd", "x103", "CAFE", "zzz"];
		const outcomes = confirmSearchMatches(note, queries, options);
		expect(outcomes).toEqual(
			queries.map((query) => confirmSearchMatch(note, query, options)),
		);
		expect(outcomes.map((outcome) => outcome.status)).toEqual([
			"match",
			"match",
			"undecided",
			"rejected",
			"match",
			"undecided",
		]);
		expect(outcomes[0]).toMatchObject({ heading: "Open" });
	});

	it("returns no outcome for no queries", () => {
		expect(confirmSearchMatches("body 103", [], options)).toEqual([]);
	});
});
