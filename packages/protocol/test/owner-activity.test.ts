import {
	OWNER_ACTIVITY_DEFAULT_PAGE,
	OWNER_ACTIVITY_LIMITS,
	OWNER_CONSOLE_CLIENT_ID,
	OwnerActivityDetailRequestSchema,
	OwnerActivityDetailSchema,
	OwnerActivityDiffSchema,
	OwnerActivityEntrySchema,
	OwnerActivityPageRequestSchema,
	OwnerActivityPageSchema,
	OwnerActivityQuerySchema,
} from "@protocol/schemas/owner-activity";
import { describe, expect, it } from "vitest";

/** Synthetic feed entry of one text write by a named client. */
const ENTRY = {
	seq: 7,
	at: 1_700_000_000_000,
	op: "put",
	path: "Synthetic/note.md",
	from_path: null,
	rev: 2,
	size: 12,
	kind: "text",
	origin: "client",
	client: { id: "client-a", name: "Synthetic device", kind: "device" },
} as const;

describe("owner activity contracts", () => {
	it("fixes the page, filter and text limits", () => {
		expect(OWNER_ACTIVITY_LIMITS).toEqual({
			pageEntries: 100,
			filterChars: 512,
			textBytes: 262_144,
		});
	});

	it("accepts a page request with a limit from 1 through 100", () => {
		for (const limit of [1, 50, 100])
			expect(OwnerActivityPageRequestSchema.parse({ limit })).toEqual({
				limit,
			});
		for (const limit of [0, 101, 1.5, -1, "5", undefined])
			expect(OwnerActivityPageRequestSchema.safeParse({ limit }).success).toBe(
				false,
			);
	});

	it("accepts the cursor and each optional filter, and no other field", () => {
		const request = {
			before: 100,
			limit: 20,
			client: "client-a",
			path_prefix: "Synthetic/folder",
			query: "note",
		};
		expect(OwnerActivityPageRequestSchema.parse(request)).toEqual(request);
		for (const bad of [
			{ limit: 5, before: 0 },
			{ limit: 5, before: 1.5 },
			{ limit: 5, client: "" },
			{ limit: 5, path_prefix: "" },
			{ limit: 5, query: "" },
			{ limit: 5, query: "q".repeat(513) },
			{ limit: 5, path_prefix: "p".repeat(513) },
			{ limit: 5, after: 0 },
			{ limit: 5, after: 1.5 },
			{ limit: 5, newer: 3 },
		])
			expect(OwnerActivityPageRequestSchema.safeParse(bad).success).toBe(false);
	});

	it("accepts a cursor of the newer direction, and never both directions", () => {
		const request = { after: 100, limit: 50, query: "note" };
		expect(OwnerActivityPageRequestSchema.parse(request)).toEqual(request);
		expect(
			OwnerActivityPageRequestSchema.safeParse({
				limit: 5,
				before: 9,
				after: 3,
			}).success,
		).toBe(false);
		expect(OwnerActivityQuerySchema.parse({ after: "120" })).toEqual({
			after: 120,
			limit: 25,
		});
		for (const bad of [
			{ after: "0" },
			{ after: "12a" },
			{ after: "3", before: "9" },
		])
			expect(OwnerActivityQuerySchema.safeParse(bad).success).toBe(false);
	});

	it("refuses a NUL character in a filter and gives each filter in the composed form", () => {
		for (const filter of [
			{ query: "\u0000foo" },
			{ query: "foo\u0000bar" },
			{ path_prefix: "\u0000" },
			{ path_prefix: "Folder\u0000" },
		])
			expect(
				OwnerActivityPageRequestSchema.safeParse({ limit: 1, ...filter })
					.success,
				JSON.stringify(filter),
			).toBe(false);
		expect(
			OwnerActivityQuerySchema.safeParse({ query: "\u0000foo" }).success,
		).toBe(false);
		// The vault stores each path in the composed form, so the filter has the same form.
		expect(
			OwnerActivityPageRequestSchema.parse({
				limit: 1,
				query: "Di\u0301a",
				path_prefix: "An\u0303o",
			}),
		).toEqual({ limit: 1, query: "D\u00eda", path_prefix: "A\u00f1o" });
	});

	it("reads a page request from the query of the browser route", () => {
		expect(OWNER_ACTIVITY_DEFAULT_PAGE).toBe(25);
		expect(OWNER_CONSOLE_CLIENT_ID).toBe("owner-console");
		expect(OwnerActivityQuerySchema.parse({})).toEqual({ limit: 25 });
		expect(
			OwnerActivityQuerySchema.parse({
				before: "120",
				limit: "5",
				client: "client-a",
				path_prefix: "Synthetic/folder",
				query: "note",
			}),
		).toEqual({
			before: 120,
			limit: 5,
			client: "client-a",
			path_prefix: "Synthetic/folder",
			query: "note",
		});
		for (const bad of [
			{ limit: "0" },
			{ limit: "101" },
			{ limit: "5.0" },
			{ limit: "05" },
			{ limit: "" },
			{ limit: " 5" },
			{ limit: "1e1" },
			{ before: "0" },
			{ before: "-1" },
			{ before: "9007199254740993" },
			{ before: "12a" },
			{ client: "" },
			{ query: "" },
			{ path_prefix: "p".repeat(513) },
			{ cursor: "v1:0" },
			{ limit: 5 },
		])
			expect(OwnerActivityQuerySchema.safeParse(bad).success).toBe(false);
	});

	it("accepts an entry of a client, of a removed client and of the owner console", () => {
		expect(OwnerActivityEntrySchema.parse(ENTRY)).toEqual(ENTRY);
		const removed = {
			...ENTRY,
			client: { id: "client-gone", name: "client-gone", kind: null },
		};
		expect(OwnerActivityEntrySchema.parse(removed)).toEqual(removed);
		const owner = { ...ENTRY, origin: "owner_console", client: null };
		expect(OwnerActivityEntrySchema.parse(owner)).toEqual(owner);
		const pruned = { ...ENTRY, size: null, kind: null };
		expect(OwnerActivityEntrySchema.parse(pruned)).toEqual(pruned);
		const rename = { ...ENTRY, op: "rename", from_path: "Synthetic/old.md" };
		expect(OwnerActivityEntrySchema.parse(rename)).toEqual(rename);
	});

	it("refuses an entry whose origin marker, revision facts or fields disagree", () => {
		for (const bad of [
			{ ...ENTRY, client: null },
			{ ...ENTRY, origin: "owner_console" },
			{ ...ENTRY, size: null },
			{ ...ENTRY, kind: null },
			{ ...ENTRY, op: "append" },
			{ ...ENTRY, seq: 0 },
			{ ...ENTRY, rev: 0 },
			{ ...ENTRY, path: "" },
			{ ...ENTRY, client: { ...ENTRY.client, name: "" } },
			{ ...ENTRY, client: { ...ENTRY.client, kind: "robot" } },
			{ ...ENTRY, hash: "a".repeat(64) },
		])
			expect(OwnerActivityEntrySchema.safeParse(bad).success).toBe(false);
	});

	it("accepts a page with a cursor, and a last page with or without the retention floor", () => {
		const middle = { entries: [ENTRY], next_before: 7, floor_reached: false };
		expect(OwnerActivityPageSchema.parse(middle)).toEqual(middle);
		const empty = { entries: [], next_before: 4, floor_reached: false };
		expect(OwnerActivityPageSchema.parse(empty)).toEqual(empty);
		for (const floor_reached of [true, false]) {
			const last = { entries: [ENTRY], next_before: null, floor_reached };
			expect(OwnerActivityPageSchema.parse(last)).toEqual(last);
		}
	});

	it("accepts the cursor of the newer page, which is absent in an answer of an earlier server", () => {
		for (const next_after of [7, null]) {
			const page = {
				entries: [ENTRY],
				next_before: null,
				next_after,
				floor_reached: false,
			};
			expect(OwnerActivityPageSchema.parse(page)).toEqual(page);
		}
		expect(
			OwnerActivityPageSchema.safeParse({
				entries: [],
				next_before: null,
				next_after: 0,
				floor_reached: false,
			}).success,
		).toBe(false);
	});

	it("refuses a page with a floor and a cursor, with too many entries or with a wrong order", () => {
		expect(
			OwnerActivityPageSchema.safeParse({
				entries: [],
				next_before: 4,
				floor_reached: true,
			}).success,
		).toBe(false);
		expect(
			OwnerActivityPageSchema.safeParse({
				entries: Array.from({ length: 101 }, (_, index) => ({
					...ENTRY,
					seq: 200 - index,
				})),
				next_before: null,
				floor_reached: false,
			}).success,
		).toBe(false);
		expect(
			OwnerActivityPageSchema.safeParse({
				entries: [ENTRY, { ...ENTRY, seq: 8 }],
				next_before: null,
				floor_reached: false,
			}).success,
		).toBe(false);
	});

	it("accepts a detail request with one sequence only", () => {
		expect(OwnerActivityDetailRequestSchema.parse({ seq: 7 })).toEqual({
			seq: 7,
		});
		for (const bad of [{}, { seq: 0 }, { seq: "7" }, { seq: 7, path: "x" }])
			expect(OwnerActivityDetailRequestSchema.safeParse(bad).success).toBe(
				false,
			);
	});

	it("has a closed set of diff states, each with only its own texts", () => {
		expect(
			OwnerActivityDiffSchema.options.map((option) => option.shape.state.value),
		).toEqual([
			"text",
			"created",
			"deleted",
			"renamed_only",
			"binary",
			"too_large",
			"predecessor_pruned",
			"revision_pruned",
			"already_absent",
		]);
		for (const diff of [
			{ state: "text", before: "old\n", after: "new\n" },
			{ state: "text", before: "", after: "" },
			{ state: "created", after: "new\n" },
			{ state: "deleted", before: "old\n" },
			{ state: "renamed_only" },
			{ state: "binary" },
			{ state: "too_large" },
			{ state: "predecessor_pruned" },
			{ state: "revision_pruned" },
			{ state: "already_absent" },
		])
			expect(OwnerActivityDiffSchema.parse(diff)).toEqual(diff);
		for (const bad of [
			{ state: "text", after: "new" },
			{ state: "text", before: "old" },
			{ state: "created", before: "old", after: "new" },
			{ state: "created" },
			{ state: "deleted", after: "new" },
			{ state: "renamed_only", after: "new" },
			{ state: "binary", before: "old" },
			{ state: "too_large", after: "new" },
			{ state: "predecessor_pruned", after: "new" },
			{ state: "revision_pruned", before: "old" },
			{ state: "truncated", after: "new" },
		])
			expect(OwnerActivityDiffSchema.safeParse(bad).success).toBe(false);
	});

	it("refuses a text above the byte limit, counted in UTF-8 bytes", () => {
		const limit = OWNER_ACTIVITY_LIMITS.textBytes;
		expect(
			OwnerActivityDiffSchema.safeParse({
				state: "created",
				after: "a".repeat(limit),
			}).success,
		).toBe(true);
		for (const diff of [
			{ state: "created", after: "a".repeat(limit + 1) },
			{ state: "created", after: "é".repeat(limit / 2 + 1) },
			{ state: "deleted", before: "a".repeat(limit + 1) },
			{ state: "text", before: "a".repeat(limit + 1), after: "" },
			{ state: "text", before: "", after: "a".repeat(limit + 1) },
		])
			expect(OwnerActivityDiffSchema.safeParse(diff).success).toBe(false);
	});

	it("joins the entry and its diff in the detail", () => {
		const detail = { entry: ENTRY, diff: { state: "created", after: "new\n" } };
		expect(OwnerActivityDetailSchema.parse(detail)).toEqual(detail);
		expect(
			OwnerActivityDetailSchema.safeParse({ ...detail, extra: 1 }).success,
		).toBe(false);
	});
});
