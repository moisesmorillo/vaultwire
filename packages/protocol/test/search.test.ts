import {
	encodeFileFailure,
	FileFailureSchema,
	MAX_SEARCH_QUERIES,
	McpSearchNotesInputSchema,
	McpSearchNotesResultSchema,
	SearchHitSchema,
	SearchRequestSchema,
	SearchResponseSchema,
	SearchResultSchema,
	searchQueryFailure,
	VaultSearchRequestSchema,
	VaultSearchResponseSchema,
	VaultSearchResultSchema,
} from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";

describe("search protocol", () => {
	it("validates query code points and preserves literal input", () => {
		const astral = "😀";
		expect(searchQueryFailure(`${astral}a`)).toBe("query_too_short");
		expect(searchQueryFailure(`${astral}ab`)).toBeUndefined();
		expect(searchQueryFailure(`${astral}${"a".repeat(199)}`)).toBeUndefined();
		expect(searchQueryFailure(`${astral}${"a".repeat(200)}`)).toBe(
			"query_too_long",
		);
		expect(SearchRequestSchema.safeParse({ query: "ab" }).success).toBe(false);
		expect(SearchRequestSchema.parse({ query: `${astral}ab` }).query).toBe(
			`${astral}ab`,
		);
		const query = `  AND " OR cafe\u0301  `;
		expect(SearchRequestSchema.parse({ query }).query).toBe(query);
		expect(
			SearchRequestSchema.safeParse({ query: "a".repeat(200) }).success,
		).toBe(true);
		expect(
			SearchRequestSchema.safeParse({ query: `${astral}${"a".repeat(200)}` })
				.success,
		).toBe(false);
	});

	it("defaults and bounds the result limit", () => {
		expect(SearchRequestSchema.parse({ query: "abc" }).limit).toBe(20);
		for (const limit of [1, 20, 50]) {
			expect(SearchRequestSchema.parse({ query: "abc", limit }).limit).toBe(
				limit,
			);
		}
		for (const limit of [0, 51, 1.5]) {
			expect(
				SearchRequestSchema.safeParse({ query: "abc", limit }).success,
			).toBe(false);
		}
	});

	it("encodes safe query-length failures as HTTP 400", () => {
		for (const [kind, message] of [
			["query_too_short", "The search query is too short."],
			["query_too_long", "The search query is too long."],
		] as const) {
			expect(FileFailureSchema.safeParse({ kind }).success).toBe(true);
			expect(encodeFileFailure({ kind })).toMatchObject({
				status: 400,
				body: { message },
			});
		}
	});

	it("requires epoch-bound result etags and finite scores", () => {
		const epoch = `a${"0".repeat(31)}`;
		const result = {
			epoch,
			results: [
				{
					path: "Notes/test.md",
					etag: `"${epoch}.1"`,
					snippet: "matched text",
					score: -0.1,
				},
			],
			indexed_files: 1,
			unindexed_large_files: 0,
		};
		expect(SearchResultSchema.safeParse(result).success).toBe(true);
		expect(
			SearchResultSchema.safeParse({
				...result,
				results: [
					{ ...result.results[0], etag: `"${`b${"0".repeat(31)}`}.1"` },
				],
			}).success,
		).toBe(false);
		expect(
			SearchResultSchema.safeParse({ ...result, extra: true }).success,
		).toBe(false);
		expect(
			SearchResultSchema.safeParse({
				...result,
				results: [{ ...result.results[0], score: Number.NaN }],
			}).success,
		).toBe(false);
		expect(
			SearchResponseSchema.safeParse({
				ok: false,
				failure: { kind: "query_too_short" },
				extra: true,
			}).success,
		).toBe(false);
	});

	it("accepts a list of 1 to 5 queries only on the Durable Object and MCP schemas", () => {
		const list = ["invoice", "factura", "rechnung", "fattura", "facture"];
		expect(MAX_SEARCH_QUERIES).toBe(5);
		expect(VaultSearchRequestSchema.parse({ query: list }).query).toEqual(list);
		expect(VaultSearchRequestSchema.parse({ query: "abc" }).query).toBe("abc");
		for (const query of [
			[],
			[...list, "sixth"],
			["abc", "ab"],
			["a".repeat(201)],
		])
			expect(VaultSearchRequestSchema.safeParse({ query }).success).toBe(false);
		expect(McpSearchNotesInputSchema.parse({ query: list }).query).toEqual(
			list,
		);
		expect(
			McpSearchNotesInputSchema.safeParse({ query: [...list, "sixth"] })
				.success,
		).toBe(false);
		expect(
			McpSearchNotesInputSchema.safeParse({ query: ["abc", "ab"] }).success,
		).toBe(false);
	});

	it("keeps the /v1 request and result schemas scalar and without matched_query", () => {
		expect(SearchRequestSchema.safeParse({ query: ["abc"] }).success).toBe(
			false,
		);
		expect(
			SearchRequestSchema.safeParse({ query: ["abc", "def"] }).success,
		).toBe(false);
		const epoch = `a${"0".repeat(31)}`;
		const hit = {
			path: "Notes/test.md",
			etag: `"${epoch}.1"`,
			snippet: "matched text",
			score: -0.1,
			matched_query: "abc",
		};
		expect(SearchHitSchema.safeParse(hit).success).toBe(false);
		const result = {
			epoch,
			results: [hit],
			indexed_files: 1,
			unindexed_large_files: 0,
		};
		expect(SearchResultSchema.safeParse(result).success).toBe(false);
		expect(
			SearchResponseSchema.safeParse({ ok: true, body: result }).success,
		).toBe(false);
		expect(VaultSearchResultSchema.parse(result)).toEqual(result);
		expect(
			VaultSearchResultSchema.parse({
				...result,
				results: [{ ...hit, matched_query: null }],
			}).results[0]?.matched_query,
		).toBeNull();
		expect(
			VaultSearchResultSchema.safeParse({
				...result,
				results: [{ ...hit, etag: `"b${"0".repeat(31)}.1"` }],
			}).success,
		).toBe(false);
		expect(
			VaultSearchResponseSchema.safeParse({ ok: true, body: result }).success,
		).toBe(true);
		expect(
			McpSearchNotesResultSchema.safeParse({
				...result,
				results: [hit],
			}).success,
		).toBe(true);
	});
});
