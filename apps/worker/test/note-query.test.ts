import {
	NOTE_QUERY_LIMITS,
	type NoteQueryRequest,
	NoteQueryRequestSchema,
} from "@vaultwire/protocol";
import {
	compareQueryPositions,
	decodeQueryCursor,
	encodeQueryCursor,
	matchesPredicate,
	type QueryScanRow,
	queryFingerprint,
	readFrontmatter,
	runNoteQuery,
	sortKeyOf,
} from "@worker/application/note-query";
import { describe, expect, it } from "vitest";

/** Synthetic epoch of every fixture row. */
const epoch = "e".repeat(32);

/** Read the properties of a complete note, or fail the test with the returned state. */
function propertiesOf(content: string) {
	const read = readFrontmatter(content, true);
	if (read.kind !== "properties") throw new Error(JSON.stringify(read));
	return read.properties;
}

/** Build one scan row from complete note text. */
function row(
	path: string,
	content: string,
	extra: Partial<QueryScanRow> = {},
): QueryScanRow {
	return {
		path,
		rev: 1,
		size: new TextEncoder().encode(content).byteLength,
		updated_at: 1_000,
		kind: "text",
		head: content.startsWith("---") ? content : null,
		complete: true,
		...extra,
	};
}

/** Run one query over fixed rows with optional limits and cursor. */
async function query(
	rows: QueryScanRow[],
	input: Partial<NoteQueryRequest>,
	options: {
		cursor?: string;
		headSeq?: number;
		scanBytes?: number;
		readWindow?: (path: string) => { head: string; complete: boolean };
	} = {},
) {
	const request = NoteQueryRequestSchema.parse({
		...input,
		...(options.cursor === undefined ? {} : { cursor: options.cursor }),
	});
	const fingerprint = await queryFingerprint(request);
	const cursor =
		options.cursor === undefined
			? undefined
			: decodeQueryCursor(options.cursor);
	return runNoteQuery(
		{
			request,
			epoch,
			headSeq: options.headSeq ?? 1,
			fingerprint,
			...(cursor === undefined ? {} : { cursor }),
		},
		{
			rows,
			readWindow:
				options.readWindow ??
				(() => {
					throw new Error("unexpected window read");
				}),
		},
		{ scanBytes: options.scanBytes ?? NOTE_QUERY_LIMITS.scanBytes },
	);
}

describe("frontmatter extraction", () => {
	it("reads the leading block with the frontmatterLineCount rule", () => {
		expect(readFrontmatter(null, true)).toEqual({
			kind: "properties",
			properties: new Map(),
		});
		expect(propertiesOf("# Title\nstatus: open\n").size).toBe(0);
		expect([...propertiesOf("---\nstatus: open\n---\nbody").entries()]).toEqual(
			[["status", "open"]],
		);
		expect([...propertiesOf("---\r\na: 1\r\n...\r\nbody").entries()]).toEqual([
			["a", 1],
		]);
		expect([...propertiesOf("---  \na: 1\n---   \n").entries()]).toEqual([
			["a", 1],
		]);
		expect(propertiesOf("---\n---\nbody").size).toBe(0);
		expect(propertiesOf("---\n# only a comment\n---\n").size).toBe(0);
		// An unclosed block is not frontmatter.
		expect(propertiesOf("---\na: 1\nno close").size).toBe(0);
	});

	it("asks for a longer window only when the head ends inside the block", () => {
		expect(readFrontmatter("---\na: 1\n----", false)).toEqual({
			kind: "incomplete",
		});
		expect(readFrontmatter("---\na: 1\n---", false)).toEqual({
			kind: "incomplete",
		});
		expect(readFrontmatter("---\na: 1\n---\n", false).kind).toBe("properties");
		expect(readFrontmatter("--", false)).toEqual({ kind: "incomplete" });
		const window = `---\n${"a: 1\n".repeat(20_000)}`.slice(
			0,
			NOTE_QUERY_LIMITS.frontmatterWindow,
		);
		// The caller decides the size error, because only SQLite counts window characters.
		expect(readFrontmatter(window, false)).toEqual({ kind: "incomplete" });
	});

	it("bounds the block size before parsing", () => {
		/** Build one fixed-width YAML line, so the block grows by a known length. */
		const key = (index: number) => `k${String(index).padStart(5, "0")}: x\n`;
		let block = "";
		for (let index = 0; block.length <= NOTE_QUERY_LIMITS.frontmatterBytes; )
			block += key(index++);
		expect(readFrontmatter(`---\n${block}---\n`, true)).toEqual({
			kind: "error",
			code: "frontmatter_too_large",
		});
		const fits = block.slice(0, block.lastIndexOf("\n", 60_000) + 1);
		expect(readFrontmatter(`---\n${fits}---\n`, true).kind).toBe("properties");
	});

	it("rejects invalid, non-mapping, aliased, tagged, and duplicate frontmatter", () => {
		const cases: [string, string][] = [
			["---\na: [1, 2\n---\n", "frontmatter_invalid"],
			["---\na: 1\na: 2\n---\n", "frontmatter_invalid"],
			["---\na: &x 1\nb: *x\n---\n", "frontmatter_invalid"],
			["---\na: !custom 1\n---\n", "frontmatter_invalid"],
			["---\na: !!binary aGVsbG8=\n---\n", "frontmatter_invalid"],
			["---\n? [a, b]\n: 1\n---\n", "frontmatter_invalid"],
			["---\n1: a\n'1': b\n---\n", "frontmatter_invalid"],
			["---\n- a\n- b\n---\n", "frontmatter_not_mapping"],
			["---\njust text\n---\n", "frontmatter_not_mapping"],
		];
		for (const [content, code] of cases)
			expect(readFrontmatter(content, true), content).toEqual({
				kind: "error",
				code,
			});
	});

	it("keeps YAML core types and never changes object prototypes", () => {
		const properties = propertiesOf(
			[
				"---",
				"str: '1'",
				"num: 1",
				"float: 2.5",
				"yes: true",
				"no: false",
				"nothing:",
				"tilde: ~",
				"date: 2026-01-05",
				"tags: [a, 1]",
				"nested: {inner: {deep: x}, constructor: c, __proto__: {polluted: true}}",
				"__proto__: {polluted: true}",
				"constructor: {prototype: {polluted: true}}",
				"7: seven",
				"inf: .inf",
				"---",
			].join("\n"),
		);
		expect(properties.get("str")).toBe("1");
		expect(properties.get("num")).toBe(1);
		expect(properties.get("float")).toBe(2.5);
		expect(properties.get("yes")).toBe(true);
		expect(properties.get("no")).toBe(false);
		expect(properties.has("nothing")).toBe(true);
		expect(properties.get("nothing")).toBeNull();
		expect(properties.get("tilde")).toBeNull();
		expect(properties.get("date")).toBe("2026-01-05");
		expect(properties.get("tags")).toEqual(["a", 1]);
		expect(properties.get("7")).toBe("seven");
		expect(properties.get("inf")).toBe("Infinity");
		expect(properties.has("__proto__")).toBe(false);
		const nested = properties.get("nested") as Record<string, unknown>;
		expect(Object.getPrototypeOf(nested)).toBeNull();
		expect(Object.keys(nested)).toEqual(["inner", "constructor"]);
		expect(nested.constructor).toBe("c");
		const constructorValue = properties.get("constructor") as Record<
			string,
			unknown
		>;
		expect(Object.getPrototypeOf(constructorValue)).toBeNull();
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
		expect(Object.prototype).not.toHaveProperty("polluted");
	});
});

describe("predicate type rules", () => {
	/** Build a row view with fixed metadata and the properties of complete note text. */
	const view = (content: string) => ({
		path: "Notes/a.md",
		size: 120,
		updated_at: 5,
		properties: propertiesOf(content),
	});
	const note = view(
		"---\nflag: false\nempty:\nnum: 1\nstr: '1'\ntags: [x, 2]\ndue: 2026-03-01\nmap: {a: 1}\n---\n",
	);
	/** Evaluate one property predicate on the fixed note. */
	const match = (property: string, op: string, value?: unknown) =>
		matchesPredicate(note, {
			property,
			op: op as never,
			...(value === undefined ? {} : { value: value as never }),
		});

	it("keeps absent, null, and false apart", () => {
		expect(match("empty", "exists", true)).toBe(true);
		expect(match("missing", "exists", true)).toBe(false);
		expect(match("missing", "exists", false)).toBe(true);
		expect(match("empty", "eq", null)).toBe(true);
		expect(match("flag", "eq", null)).toBe(false);
		expect(match("missing", "eq", null)).toBe(false);
		expect(match("flag", "eq", false)).toBe(true);
		expect(match("empty", "eq", false)).toBe(false);
		expect(match("missing", "eq", false)).toBe(false);
	});

	it("compares type and value, and matches list elements", () => {
		expect(match("num", "eq", 1)).toBe(true);
		expect(match("num", "eq", "1")).toBe(false);
		expect(match("str", "eq", "1")).toBe(true);
		expect(match("str", "eq", 1)).toBe(false);
		expect(match("tags", "eq", "x")).toBe(true);
		expect(match("tags", "eq", 2)).toBe(true);
		expect(match("tags", "eq", "2")).toBe(false);
		expect(match("tags", "in", ["y", 2])).toBe(true);
		expect(match("num", "in", ["1", true])).toBe(false);
		expect(match("map", "eq", 1)).toBe(false);
	});

	it("makes ne the negation of eq, also for absent properties", () => {
		expect(match("missing", "ne", true)).toBe(true);
		expect(match("flag", "ne", true)).toBe(true);
		expect(match("flag", "ne", false)).toBe(false);
		expect(match("tags", "ne", "x")).toBe(false);
		expect(match("num", "ne", "1")).toBe(true);
	});

	it("orders only values of the same scalar type", () => {
		expect(match("num", "gt", 0)).toBe(true);
		expect(match("num", "gte", 1)).toBe(true);
		expect(match("num", "lt", 1)).toBe(false);
		expect(match("num", "lt", "2")).toBe(false);
		expect(match("str", "lt", "2")).toBe(true);
		expect(match("due", "gte", "2026-02-28")).toBe(true);
		expect(match("due", "lt", "2026-02-28")).toBe(false);
		expect(match("tags", "gt", "a")).toBe(false);
		expect(match("map", "gt", "a")).toBe(false);
		expect(match("missing", "lt", 10)).toBe(false);
		expect(match("flag", "lt", 10)).toBe(false);
	});

	it("tests fields as always present typed metadata", () => {
		expect(
			matchesPredicate(note, { field: "size", op: "lt", value: 121 }),
		).toBe(true);
		expect(
			matchesPredicate(note, { field: "path", op: "eq", value: "Notes/a.md" }),
		).toBe(true);
		expect(
			matchesPredicate(note, { field: "size", op: "eq", value: "120" }),
		).toBe(false);
		expect(
			matchesPredicate(note, {
				field: "updated_at",
				op: "exists",
				value: true,
			}),
		).toBe(true);
	});
});

describe("sort order", () => {
	it("ranks numbers, strings, booleans, null, collections, then absent", () => {
		const keys = [
			{ present: false } as const,
			{ present: true, value: [1] },
			{ present: true, value: null },
			{ present: true, value: true },
			{ present: true, value: false },
			{ present: true, value: "b" },
			{ present: true, value: "a" },
			{ present: true, value: 10 },
			{ present: true, value: 2 },
		].map((entry, index) => ({
			path: `n${index}.md`,
			keys: [sortKeyOf(entry)],
		}));
		/** Return the fixture paths in sort order for one direction. */
		const order = (direction: "asc" | "desc") =>
			[...keys]
				.sort((left, right) => compareQueryPositions(left, right, [direction]))
				.map((entry) => entry.path);
		expect(order("asc")).toEqual([
			"n8.md",
			"n7.md",
			"n6.md",
			"n5.md",
			"n4.md",
			"n3.md",
			"n2.md",
			"n1.md",
			"n0.md",
		]);
		expect(order("desc")).toEqual([
			"n1.md",
			"n2.md",
			"n3.md",
			"n4.md",
			"n5.md",
			"n6.md",
			"n7.md",
			"n8.md",
			"n0.md",
		]);
	});

	it("breaks ties by path and compares a bounded string prefix", () => {
		const long = "x".repeat(NOTE_QUERY_LIMITS.sortStringUnits);
		const left = {
			path: "b.md",
			keys: [sortKeyOf({ present: true, value: `${long}a` })],
		};
		const right = {
			path: "a.md",
			keys: [sortKeyOf({ present: true, value: `${long}b` })],
		};
		expect(left.keys[0]?.[1]).toBe(long);
		expect(compareQueryPositions(left, right, ["asc"])).toBeGreaterThan(0);
		expect(compareQueryPositions(left, right, ["desc"])).toBeGreaterThan(0);
	});
});

describe("cursor and fingerprint", () => {
	it("round-trips a cursor and rejects tampered text", () => {
		const cursor = {
			v: 1 as const,
			epoch,
			fingerprint: "f".repeat(64),
			head_seq: 3,
			after: { keys: [[1, "a"] as [number, string]], path: "Notes/ü.md" },
		};
		const text = encodeQueryCursor(cursor);
		expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
		expect(decodeQueryCursor(text)).toEqual(cursor);
		expect(decodeQueryCursor(`${text}!`)).toBeUndefined();
		expect(decodeQueryCursor("e30")).toBeUndefined();
	});

	it("binds the query without cursor and limit", async () => {
		const base = NoteQueryRequestSchema.parse({
			prefix: "A/",
			where: [{ property: "s", op: "eq", value: "x" }],
		});
		const same = NoteQueryRequestSchema.parse({
			where: [{ value: "x", op: "eq", property: "s" }],
			prefix: "A/",
			limit: 5,
			cursor: "abc",
		});
		const other = NoteQueryRequestSchema.parse({
			prefix: "A/",
			where: [{ property: "s", op: "eq", value: "y" }],
		});
		expect(await queryFingerprint(base)).toMatch(/^[0-9a-f]{64}$/);
		expect(await queryFingerprint(same)).toBe(await queryFingerprint(base));
		expect(await queryFingerprint(other)).not.toBe(
			await queryFingerprint(base),
		);
	});
});

describe("query scan", () => {
	/** Ten notes with typed status, priority, and a few frontmatter faults. */
	const rows = [
		...Array.from({ length: 10 }, (_, index) =>
			row(
				`Notes/n${index}.md`,
				`---\nstatus: ${index % 2 ? "open" : "done"}\npriority: ${index}\n---\nbody ${index}`,
			),
		),
		row("Notes/bad.md", "---\na: [\n---\n"),
		row("Notes/list.md", "---\n- a\n---\n"),
		row("Notes/plain.md", "no frontmatter"),
		row("Notes/large.md", "", { kind: "blob", head: null, size: 2_000_000 }),
	];

	it("filters, projects, sorts, pages, and reports coverage", async () => {
		const first = await query(rows, {
			where: [{ property: "status", op: "eq", value: "open" }],
			properties: ["priority", "missing"],
			sort: [{ property: "priority", direction: "desc" }],
			limit: 2,
		});
		expect(first.rows.map((entry) => entry.path)).toEqual([
			"Notes/n9.md",
			"Notes/n7.md",
		]);
		expect(first.rows[0]).toEqual({
			path: "Notes/n9.md",
			etag: `"${epoch}.1"`,
			size: rows[9]?.size,
			updated_at: 1_000,
			properties: { priority: 9 },
		});
		expect(first.coverage).toEqual({
			scanned: 13,
			parsed: 11,
			matched: 5,
			large_skipped: 1,
			errors: 2,
			scan_limited: false,
		});
		expect(first.errors).toEqual([
			{
				path: "Notes/bad.md",
				etag: `"${epoch}.1"`,
				code: "frontmatter_invalid",
			},
			{
				path: "Notes/list.md",
				etag: `"${epoch}.1"`,
				code: "frontmatter_not_mapping",
			},
		]);
		expect(first.changed).toBe(false);
		const pages = [first.rows.map((entry) => entry.path)];
		let cursor = first.next_cursor;
		while (cursor !== undefined) {
			const page = await query(
				rows,
				{
					where: [{ property: "status", op: "eq", value: "open" }],
					properties: ["priority", "missing"],
					sort: [{ property: "priority", direction: "desc" }],
					limit: 2,
				},
				{ cursor, headSeq: 2 },
			);
			expect(page.changed).toBe(true);
			pages.push(page.rows.map((entry) => entry.path));
			cursor = page.next_cursor;
		}
		expect(pages).toEqual([
			["Notes/n9.md", "Notes/n7.md"],
			["Notes/n5.md", "Notes/n3.md"],
			["Notes/n1.md"],
		]);
	});

	it("omits properties without projection and honours glob and ne", async () => {
		const result = await query(rows, {
			glob: "Notes/n?.md",
			where: [{ property: "status", op: "ne", value: "done" }],
		});
		expect(result.rows).toHaveLength(5);
		expect(result.rows[0]).not.toHaveProperty("properties");
		expect(result.coverage.scanned).toBe(10);
		const absent = await query(rows, {
			where: [{ property: "status", op: "ne", value: "done" }],
		});
		expect(absent.rows.map((entry) => entry.path)).toContain("Notes/plain.md");
		expect(absent.rows.map((entry) => entry.path)).not.toContain(
			"Notes/bad.md",
		);
	});

	it("lists at most 20 errors and keeps the full count", async () => {
		const broken = Array.from({ length: 25 }, (_, index) =>
			row(`Broken/${String(index).padStart(2, "0")}.md`, "---\na: [\n---\n"),
		);
		const result = await query(broken, {});
		expect(result.errors).toHaveLength(NOTE_QUERY_LIMITS.errors);
		expect(result.coverage.errors).toBe(25);
		expect(result.rows).toEqual([]);
	});

	it("stops at the scan byte budget and always reports scan_limited", async () => {
		const result = await query(rows, {}, { scanBytes: 120 });
		expect(result.coverage.scan_limited).toBe(true);
		expect(result.coverage.scanned).toBeLessThan(10);
		expect((await query(rows, {})).coverage.scan_limited).toBe(false);
	});

	it("reads a longer window only for a head that ends inside the block", async () => {
		const reads: string[] = [];
		const truncated = row("Notes/long.md", "---\nstatus: open\n---", {
			complete: false,
		});
		const result = await query(
			[truncated, row("Notes/short.md", "---\nstatus: open\n---\n")],
			{ where: [{ property: "status", op: "eq", value: "open" }] },
			{
				readWindow: (path) => {
					reads.push(path);
					return {
						head: "---\nstatus: open\n----x: 1\n---\nbody",
						complete: true,
					};
				},
			},
		);
		expect(reads).toEqual(["Notes/long.md"]);
		expect(result.rows.map((entry) => entry.path)).toEqual([
			"Notes/long.md",
			"Notes/short.md",
		]);
	});

	it("reads the window for an astral head and reports a block that still does not close", async () => {
		// 66,000 UTF-16 units but fewer than 65,540 characters: the head is not a full window.
		const astral = `---\n${"\u{1F600}".repeat(33_000)}\n---x`;
		const reads: string[] = [];
		const result = await query(
			[
				row("A/astral.md", astral, { complete: false }),
				row("A/huge.md", "---\na: 1\n", { complete: false }),
			],
			{},
			{
				readWindow: (path) => {
					reads.push(path);
					return path === "A/astral.md"
						? { head: `${astral}\nbody`, complete: true }
						: { head: `---\n${"a: 1\n".repeat(20)}`, complete: false };
				},
			},
		);
		expect(reads).toEqual(["A/astral.md", "A/huge.md"]);
		expect(result.rows.map((entry) => entry.path)).toEqual(["A/astral.md"]);
		expect(result.errors.map((entry) => [entry.path, entry.code])).toEqual([
			["A/huge.md", "frontmatter_too_large"],
		]);
	});

	it("counts both the head and the longer window against the scan budget", async () => {
		const head = "---\na: 1\n---";
		const window = "---\na: 1\n----x: 1\n---\nbody";
		const rows = [row("W/a.md", head, { complete: false })];
		const options = {
			readWindow: () => ({ head: window, complete: true }),
		};
		const exact = head.length + window.length;
		expect(
			(await query(rows, {}, { ...options, scanBytes: exact })).coverage,
		).toMatchObject({ scanned: 1, scan_limited: false });
		expect(
			(await query(rows, {}, { ...options, scanBytes: exact - 1 })).coverage,
		).toMatchObject({ scanned: 0, scan_limited: true });
	});

	it("ends a page at the serialized byte budget but always returns one row", async () => {
		const wide = Array.from({ length: 6 }, (_, index) =>
			row(`Wide/${index}.md`, `---\nv: ${"y".repeat(60_000)}\n---\n`),
		);
		const result = await query(wide, { properties: ["v"], limit: 6 });
		expect(result.rows).toHaveLength(4);
		expect(result.next_cursor).toBeDefined();
	});
});
