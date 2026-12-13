import {
	McpQueryNotesInputSchema,
	McpQueryNotesResultSchema,
	McpReadNotesInputSchema,
	McpReadNotesResultSchema,
	NOTE_QUERY_LIMITS,
	NoteQueryCursorSchema,
	NoteQueryRequestSchema,
	NoteQueryResponseSchema,
	ReadNotesBatchCodeSchema,
} from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";

/** Synthetic epoch shared by the result fixtures. */
const epoch = "a".repeat(32);

describe("note query protocol", () => {
	it("applies defaults and accepts every predicate form", () => {
		expect(NoteQueryRequestSchema.parse({})).toEqual({
			where: [],
			properties: [],
			sort: [],
			limit: 20,
		});
		const parsed = NoteQueryRequestSchema.parse({
			prefix: "Projects/",
			glob: "Projects/**/*.md",
			where: [
				{ property: "status", op: "eq", value: "open" },
				{ property: "processed", op: "ne", value: true },
				{ property: "priority", op: "in", value: [1, "high", null, false] },
				{ property: "due", op: "exists", value: true },
				{ property: "due", op: "gte", value: "2026-01-01" },
				{ field: "size", op: "lt", value: 4096 },
				{ field: "path", op: "eq", value: "Projects/a.md" },
				{ property: "archived", op: "eq", value: null },
			],
			properties: ["status", "due"],
			sort: [{ property: "due" }, { field: "updated_at", direction: "desc" }],
			limit: 100,
		});
		expect(parsed.sort[0]).toEqual({ property: "due", direction: "asc" });
		expect(McpQueryNotesInputSchema.parse({ include_url: false })).toEqual({
			where: [],
			properties: [],
			sort: [],
			limit: 20,
			include_url: false,
		});
	});

	it("rejects malformed predicates and every out-of-bound member", () => {
		const invalid: unknown[] = [
			{ limit: 0 },
			{ limit: 101 },
			{ where: [{ op: "eq", value: 1 }] },
			{ where: [{ property: "a", field: "size", op: "eq", value: 1 }] },
			{ where: [{ property: "a", op: "like", value: "x" }] },
			{ where: [{ property: "a", op: "eq" }] },
			{ where: [{ property: "a", op: "eq", value: [1] }] },
			{ where: [{ property: "a", op: "eq", value: { b: 1 } }] },
			{ where: [{ property: "a", op: "eq", value: Number.NaN }] },
			{ where: [{ property: "a", op: "in", value: [] }] },
			{ where: [{ property: "a", op: "in", value: 1 }] },
			{ where: [{ property: "a", op: "exists" }] },
			{ where: [{ property: "a", op: "exists", value: "yes" }] },
			{ where: [{ property: "a", op: "gt", value: true }] },
			{ where: [{ property: "a", op: "lte", value: null }] },
			{ where: [{ field: "title", op: "eq", value: "x" }] },
			{ where: [{ property: "", op: "eq", value: "x" }] },
			{
				where: [
					{
						property: "a",
						op: "in",
						value: Array.from({ length: 33 }, (_, index) => index),
					},
				],
			},
			{
				where: Array.from({ length: 17 }, () => ({
					property: "a",
					op: "exists",
					value: true,
				})),
			},
			{ properties: Array.from({ length: 33 }, (_, index) => `p${index}`) },
			{
				sort: Array.from({ length: 4 }, () => ({ property: "a" })),
			},
			{ sort: [{ property: "a", direction: "up" }] },
			{ cursor: "" },
			{ cursor: "x".repeat(NOTE_QUERY_LIMITS.cursorCharacters + 1) },
			{ unknown: true },
		];
		for (const input of invalid)
			expect(
				NoteQueryRequestSchema.safeParse(input).success,
				JSON.stringify(input).slice(0, 120),
			).toBe(false);
		expect(
			NoteQueryRequestSchema.safeParse({
				where: Array.from({ length: 16 }, () => ({
					property: "a",
					op: "exists",
					value: false,
				})),
				properties: Array.from({ length: 32 }, (_, index) => `p${index}`),
				sort: Array.from({ length: 3 }, () => ({ field: "path" })),
			}).success,
		).toBe(true);
	});

	it("validates the cursor payload and the query result shape", () => {
		const cursor = {
			v: 1,
			epoch,
			fingerprint: "b".repeat(64),
			head_seq: 7,
			after: {
				keys: [
					[0, 3],
					[5, null],
				],
				path: "Projects/a.md",
			},
		};
		expect(NoteQueryCursorSchema.parse(cursor)).toEqual(cursor);
		expect(NoteQueryCursorSchema.safeParse({ ...cursor, v: 2 }).success).toBe(
			false,
		);
		const body = {
			epoch,
			rows: [
				{
					path: "Projects/a.md",
					etag: `"${epoch}.1"`,
					size: 10,
					updated_at: 1,
					properties: { status: "open", tags: ["a"], nested: { b: 1 } },
				},
			],
			next_cursor: "abc",
			coverage: {
				scanned: 3,
				parsed: 2,
				matched: 1,
				large_skipped: 0,
				errors: 1,
				scan_limited: false,
			},
			errors: [
				{
					path: "Projects/b.md",
					etag: `"${epoch}.2"`,
					code: "frontmatter_invalid",
				},
			],
			changed: false,
		};
		expect(NoteQueryResponseSchema.parse({ ok: true, body }).ok).toBe(true);
		expect(
			NoteQueryResponseSchema.safeParse({
				ok: true,
				body: {
					...body,
					rows: [{ ...body.rows[0], etag: `"${"c".repeat(32)}.1"` }],
				},
			}).success,
		).toBe(false);
		const { scan_limited: _limited, ...withoutFlag } = body.coverage;
		expect(
			NoteQueryResponseSchema.safeParse({
				ok: true,
				body: { ...body, coverage: withoutFlag },
			}).success,
		).toBe(false);
		expect(
			McpQueryNotesResultSchema.safeParse({
				...body,
				rows: [
					{
						...body.rows[0],
						url: "https://service.test/open#file=Projects%2Fa.md",
					},
				],
			}).success,
		).toBe(true);
	});
});

describe("batch read protocol", () => {
	it("accepts projected values whose keys name constructor or prototype", () => {
		const properties = JSON.parse(
			'{"constructor":"x","prototype":{"constructor":{"prototype":1}},"nested":{"constructor":[1,{"prototype":null}]}}',
		);
		const body = {
			epoch,
			rows: [
				{
					path: "Projects/a.md",
					etag: `"${epoch}.1"`,
					size: 10,
					updated_at: 1,
					properties,
				},
			],
			coverage: {
				scanned: 1,
				parsed: 1,
				matched: 1,
				large_skipped: 0,
				errors: 0,
				scan_limited: false,
			},
			errors: [],
			changed: false,
		};
		const parsed = NoteQueryResponseSchema.parse({ ok: true, body });
		if (!parsed.ok) throw new Error("expected a page");
		expect(parsed.body.rows[0]?.properties).toEqual(properties);
		const nullPrototype = Object.assign(Object.create(null), properties);
		expect(
			McpQueryNotesResultSchema.safeParse({
				...body,
				rows: [{ ...body.rows[0], properties: nullPrototype }],
			}).success,
		).toBe(true);
		for (const invalid of [
			{ constructor: Number.NaN },
			{ constructor: { prototype: () => 1 } },
			{ nested: new Date(0) },
			["not", "a", "map"],
		])
			expect(
				NoteQueryResponseSchema.safeParse({
					ok: true,
					body: { ...body, rows: [{ ...body.rows[0], properties: invalid }] },
				}).success,
			).toBe(false);
	});

	it("names the batch codes that read_notes adds to the read_note codes", () => {
		expect(ReadNotesBatchCodeSchema.options).toEqual([
			"batch_budget_exceeded",
			"batch_stopped",
		]);
	});

	it("bounds items and keeps each item a read_note selection", () => {
		expect(
			McpReadNotesInputSchema.parse({
				items: [{ path: "a.md" }, { path: "a.md", offset: 2, length: 3 }],
			}).items,
		).toHaveLength(2);
		for (const input of [
			{ items: [] },
			{
				items: Array.from({ length: NOTE_QUERY_LIMITS.batchItems + 1 }, () => ({
					path: "a.md",
				})),
			},
			{ items: [{ path: "a.md", include_url: true }] },
			{ items: [{ path: "/a.md" }] },
			{ items: [{ path: "a.md", length: 0 }] },
		])
			expect(McpReadNotesInputSchema.safeParse(input).success).toBe(false);
	});

	it("accepts success, failure, and duplicate items", () => {
		const parsed = McpReadNotesResultSchema.parse({
			epoch,
			items: [
				{
					index: 0,
					path: "a.md",
					ok: true,
					etag: `"${epoch}.1"`,
					content: "x",
					truncated: false,
				},
				{ index: 1, path: "a.md", duplicate_of: 0 },
				{ index: 2, path: "b.md", ok: false, code: "not_found" },
				{ index: 3, path: "c.md", ok: false, code: "batch_budget_exceeded" },
			],
		});
		expect(parsed.items).toHaveLength(4);
		expect(
			McpReadNotesResultSchema.safeParse({
				epoch,
				items: [{ index: 0, path: "a.md", duplicate_of: 0 }],
			}).success,
		).toBe(false);
	});
});
