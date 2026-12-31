import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { OwnerActivityDiff } from "@vaultwire/protocol";
import { OWNER_ACTIVITY_LIMITS } from "@vaultwire/protocol";
import type { Vault } from "@worker/infrastructure/durable-object/vault";
import { publishRenameAt } from "@worker/infrastructure/sqlite/history";
import {
	OWNER_ACTIVITY_SCAN_ROWS,
	SqliteOwnerActivity,
} from "@worker/infrastructure/sqlite/owner-activity";
import { vaultSchema } from "@worker/infrastructure/sqlite/schema-model";
import {
	publishTextAt,
	publishTombstoneAt,
} from "@worker/infrastructure/sqlite/text-publication";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it } from "vitest";

/** Synthetic owner subject that each test sets as the configured owner. */
const OWNER = "synthetic-owner";
/** Fixed Unix-millisecond time of the seeded rows. */
const AT = 1_700_000_000_000;
/** Largest note text of a detail, in UTF-8 bytes. */
const TEXT_LIMIT = OWNER_ACTIVITY_LIMITS.textBytes;

/** One seeded revision row. An absent `content` stores no inline text. */
type RevisionSeed = {
	path: string;
	rev: number;
	content?: string;
	kind?: "text" | "blob";
	deleted?: boolean;
	hash?: string;
};

/** One seeded feed row. The hash default matches the default of {@link insertRevision}. */
type ChangeSeed = {
	op?: "put" | "delete" | "rename";
	path: string;
	rev: number;
	hash?: string;
	fromPath?: string;
	fromRev?: number;
	origin?: string;
	at?: number;
};

/** Synthetic content hash of one path revision. */
function hashOf(path: string, rev: number): string {
	return `hash-${path}-${rev}`;
}

/** Insert one revision row. The size is the UTF-8 byte count of the content. */
function insertRevision(storage: DurableObjectStorage, seed: RevisionSeed) {
	const kind = seed.kind ?? "text";
	const hash = seed.deleted ? "" : (seed.hash ?? hashOf(seed.path, seed.rev));
	storage.sql.exec(
		"INSERT INTO revisions (path, rev, hash, size, kind, content, blob_hash, deleted, origin, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'client-a', ?)",
		seed.path,
		seed.rev,
		hash,
		new TextEncoder().encode(seed.content ?? "").byteLength,
		kind,
		seed.content ?? null,
		kind === "blob" && !seed.deleted ? hash : null,
		seed.deleted ? 1 : 0,
		AT,
	);
}

/** Insert one feed row and return its sequence. */
function insertChange(storage: DurableObjectStorage, seed: ChangeSeed): number {
	const op = seed.op ?? "put";
	return storage.sql
		.exec<{ seq: number }>(
			"INSERT INTO changes (op, path, rev, hash, from_path, from_rev, origin, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq",
			op,
			seed.path,
			seed.rev,
			op === "delete" ? "" : (seed.hash ?? hashOf(seed.path, seed.rev)),
			seed.fromPath ?? null,
			seed.fromRev ?? null,
			seed.origin ?? "client-a",
			seed.at ?? AT,
		)
		.one().seq;
}

/** Insert one registered client. `kind` is `null` for an unknown kind. */
function insertClient(
	storage: DurableObjectStorage,
	id: string,
	name: string,
	kind: string | null,
) {
	storage.sql.exec(
		"INSERT INTO client_generations (client_id, owner_subject, generation, name, created_at, last_seen_at, kind) VALUES (?, ?, 0, ?, ?, NULL, ?)",
		id,
		OWNER,
		name,
		AT,
		kind,
	);
}

/** Insert `paths` as first revisions with one feed row each, in order. Returns the sequences. */
function seedPuts(
	storage: DurableObjectStorage,
	paths: readonly string[],
	origin = "client-a",
): number[] {
	return paths.map((path) => {
		insertRevision(storage, { path, rev: 1, content: `text of ${path}\n` });
		return insertChange(storage, { path, rev: 1, origin });
	});
}

/** Run `body` in a new Vault whose configured owner is {@link OWNER}. */
async function withVault<T>(
	body: (vault: Vault, storage: DurableObjectStorage) => T | Promise<T>,
): Promise<T> {
	const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
	return await runInDurableObject(stub, async (instance, state) => {
		Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
		return await body(instance, state.storage);
	});
}

/** Read one page as the owner. Fails when the Vault refuses the owner. */
async function page(vault: Vault, request: Record<string, unknown>) {
	const result = await vault.readOwnerActivity(OWNER, request);
	if (result === null) throw new Error("expected an activity page");
	return result;
}

/** Paths of one page, in the returned order. */
async function pagePaths(vault: Vault, request: Record<string, unknown>) {
	return (await page(vault, request)).entries.map((entry) => entry.path);
}

/** Read the diff state of the change at `seq` as the owner. */
async function diffAt(vault: Vault, seq: number): Promise<OwnerActivityDiff> {
	const result = await vault.readOwnerActivityDetail(OWNER, { seq });
	if (result === null) throw new Error("expected an activity detail");
	return result.diff;
}

/** Each row of each ordinary table, as one comparable JSON text. */
function dumpTables(storage: DurableObjectStorage): string {
	const names = storage.sql
		.exec<{ name: string }>(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
		)
		.toArray()
		.map((row) => row.name);
	return JSON.stringify(
		names.map((name) => [
			name,
			storage.sql.exec(`SELECT * FROM "${name}"`).toArray(),
		]),
	);
}

/** A storage view that keeps each SQL cursor, to add the rows that a read examined. */
function countingStorage(storage: DurableObjectStorage) {
	const cursors: { rowsRead: number; rowsWritten: number }[] = [];
	const counted = {
		sql: {
			exec: (query: string, ...bindings: unknown[]) => {
				const cursor = storage.sql.exec(query, ...bindings);
				cursors.push(cursor);
				return cursor;
			},
		},
	} as unknown as DurableObjectStorage;
	return {
		storage: counted,
		/** Rows read and written by the cursors so far. Then forget them. */
		take() {
			const read = cursors.reduce((sum, cursor) => sum + cursor.rowsRead, 0);
			const written = cursors.reduce(
				(sum, cursor) => sum + cursor.rowsWritten,
				0,
			);
			cursors.length = 0;
			return { read, written };
		},
	};
}

describe("owner activity page", () => {
	it("returns the changes newest first with the facts of each revision", async () => {
		await withVault(async (vault, storage) => {
			insertClient(storage, "client-a", "Synthetic device", "device");
			insertRevision(storage, { path: "a.md", rev: 1, content: "one\n" });
			const first = insertChange(storage, { path: "a.md", rev: 1, at: AT });
			insertRevision(storage, { path: "img.png", rev: 1, kind: "blob" });
			const second = insertChange(storage, {
				path: "img.png",
				rev: 1,
				at: AT + 1,
			});
			insertRevision(storage, { path: "b.md", rev: 3, content: "é\n" });
			const third = insertChange(storage, {
				op: "rename",
				path: "b.md",
				rev: 3,
				fromPath: "a.md",
				fromRev: 2,
				at: AT + 2,
			});
			const fourth = insertChange(storage, {
				op: "delete",
				path: "gone.md",
				rev: 2,
				at: AT + 3,
			});
			const client = {
				id: "client-a",
				name: "Synthetic device",
				kind: "device",
			};
			expect(await page(vault, { limit: 50 })).toEqual({
				entries: [
					{
						seq: fourth,
						at: AT + 3,
						op: "delete",
						path: "gone.md",
						from_path: null,
						rev: 2,
						size: null,
						kind: null,
						origin: "client",
						client,
					},
					{
						seq: third,
						at: AT + 2,
						op: "rename",
						path: "b.md",
						from_path: "a.md",
						rev: 3,
						size: 3,
						kind: "text",
						origin: "client",
						client,
					},
					{
						seq: second,
						at: AT + 1,
						op: "put",
						path: "img.png",
						from_path: null,
						rev: 1,
						size: 0,
						kind: "blob",
						origin: "client",
						client,
					},
					{
						seq: first,
						at: AT,
						op: "put",
						path: "a.md",
						from_path: null,
						rev: 1,
						size: 4,
						kind: "text",
						origin: "client",
						client,
					},
				],
				next_before: null,
				next_after: null,
				floor_reached: false,
			});
		});
	});

	it("pages to older changes with an exclusive cursor and ends without a cursor", async () => {
		await withVault(async (vault, storage) => {
			const seqs = seedPuts(storage, ["1.md", "2.md", "3.md", "4.md", "5.md"]);
			const newest = await page(vault, { limit: 2 });
			expect(newest.entries.map((entry) => entry.seq)).toEqual([
				seqs[4],
				seqs[3],
			]);
			expect(newest.next_before).toBe(seqs[3]);
			const middle = await page(vault, {
				limit: 2,
				before: newest.next_before,
			});
			expect(middle.entries.map((entry) => entry.seq)).toEqual([
				seqs[2],
				seqs[1],
			]);
			expect(middle.next_before).toBe(seqs[1]);
			const last = await page(vault, { limit: 2, before: middle.next_before });
			expect(last.entries.map((entry) => entry.seq)).toEqual([seqs[0]]);
			expect(last).toMatchObject({ next_before: null, floor_reached: false });
			// A page that ends exactly at the oldest change has no cursor.
			expect(await page(vault, { limit: 5 })).toMatchObject({
				next_before: null,
			});
			// A cursor above the head starts at the head.
			expect(
				(await page(vault, { limit: 1, before: 9_000_000 })).entries[0]?.seq,
			).toBe(seqs[4]);
			// A cursor at the oldest change gives an empty last page.
			expect(await page(vault, { limit: 2, before: seqs[0] })).toEqual({
				entries: [],
				next_before: null,
				// A cursor at the first sequence has no positive cursor of the newer page.
				next_after: seqs[0] === 1 ? null : (seqs[0] ?? 0) - 1,
				floor_reached: false,
			});
		});
	});

	it("pages back to newer changes with an exclusive cursor, and gives no cursor at the head", async () => {
		await withVault(async (vault, storage) => {
			const seqs = seedPuts(storage, ["1.md", "2.md", "3.md", "4.md", "5.md"]);
			const newest = await page(vault, { limit: 2 });
			// The newest page has no newer page.
			expect(newest.next_after).toBeNull();
			const middle = await page(vault, {
				limit: 2,
				before: newest.next_before,
			});
			expect(middle.entries.map((entry) => entry.seq)).toEqual([
				seqs[2],
				seqs[1],
			]);
			// The cursor of the newer page is the newest change of this page.
			expect(middle.next_after).toBe(seqs[2]);
			const back = await page(vault, { limit: 2, after: middle.next_after });
			expect(back.entries.map((entry) => entry.seq)).toEqual([
				seqs[4],
				seqs[3],
			]);
			expect(back).toMatchObject({
				next_after: null,
				next_before: seqs[3],
				floor_reached: false,
			});
			// The page above a cursor holds the oldest changes above it, newest first.
			const above = await page(vault, { limit: 2, after: seqs[0] });
			expect(above.entries.map((entry) => entry.seq)).toEqual([
				seqs[2],
				seqs[1],
			]);
			expect(above).toMatchObject({
				next_after: seqs[2],
				next_before: seqs[1],
			});
			// A cursor at the head gives an empty page with the way back to older changes.
			expect(await page(vault, { limit: 2, after: seqs[4] })).toEqual({
				entries: [],
				next_before: (seqs[4] ?? 0) + 1,
				next_after: null,
				floor_reached: false,
			});
			// A page that starts at the oldest change has no older page.
			const oldest = await page(vault, { limit: 2, before: seqs[1] });
			expect(oldest).toMatchObject({ next_before: null, next_after: seqs[0] });
		});
	});

	it("gives an empty page with a safe way back for a cursor above the head, up to the largest sequence", async () => {
		await withVault(async (vault, storage) => {
			const seqs = [1, 2, 3].map((rev) =>
				insertChange(storage, { path: "a.md", rev }),
			);
			for (const after of [(seqs[2] ?? 0) + 5, Number.MAX_SAFE_INTEGER])
				expect(await page(vault, { limit: 2, after }), String(after)).toEqual({
					entries: [],
					next_before: (seqs[2] ?? 0) + 1,
					next_after: null,
					floor_reached: false,
				});
		});
	});

	it("applies the filters in the newer direction, and keeps the way to newer changes after a short range", async () => {
		await withVault(async (vault, storage) => {
			const mine = seedPuts(storage, ["a/1.md", "a/2.md"], "client-a");
			seedPuts(storage, ["b/1.md"], "client-b");
			const late = seedPuts(storage, ["a/3.md"], "client-a");
			const newer = await page(vault, {
				limit: 1,
				after: mine[0],
				client: "client-a",
			});
			expect(newer.entries.map((entry) => entry.seq)).toEqual([mine[1]]);
			expect(newer.next_after).toBe(mine[1]);
			const last = await page(vault, {
				limit: 1,
				after: newer.next_after,
				client: "client-a",
			});
			expect(last.entries.map((entry) => entry.seq)).toEqual([late[0]]);
			expect(last.next_after).toBeNull();
		});
	});

	it("marks the retention floor only on the page that ends the feed", async () => {
		await withVault(async (vault, storage) => {
			expect(await page(vault, { limit: 5 })).toEqual({
				entries: [],
				next_before: null,
				next_after: null,
				floor_reached: false,
			});
			seedPuts(storage, ["1.md", "2.md", "3.md"]);
			storage.sql.exec(
				"UPDATE meta SET value = '7' WHERE key = 'retention_pruned_feed_seq'",
			);
			const first = await page(vault, { limit: 2 });
			expect(first.floor_reached).toBe(false);
			const last = await page(vault, { limit: 2, before: first.next_before });
			expect(last).toMatchObject({ next_before: null, floor_reached: true });
			expect(last.entries).toHaveLength(1);
		});
	});

	it("accepts a limit from 1 through 100 and refuses the others", async () => {
		await withVault(async (vault, storage) => {
			seedPuts(
				storage,
				Array.from({ length: 110 }, (_, index) => `bulk/${index}.md`),
			);
			expect((await page(vault, { limit: 1 })).entries).toHaveLength(1);
			const full = await page(vault, { limit: 100 });
			expect(full.entries).toHaveLength(100);
			expect(full.next_before).toBe(full.entries.at(-1)?.seq);
			for (const bad of [
				{ limit: 0 },
				{ limit: 101 },
				{ limit: 2.5 },
				{},
				{ limit: 5, before: 0 },
				{ limit: 5, after: 0 },
				{ limit: 5, before: 9, after: 3 },
				{ limit: 5, unknown: true },
				null,
			])
				await expect(vault.readOwnerActivity(OWNER, bad)).rejects.toThrow();
		});
	});

	it("selects the changes of one exact client", async () => {
		await withVault(async (vault, storage) => {
			seedPuts(storage, ["a1.md", "a2.md"], "client-a");
			seedPuts(storage, ["b1.md"], "client-b");
			seedPuts(storage, ["ab.md"], "client-ab");
			expect(await pagePaths(vault, { limit: 50, client: "client-a" })).toEqual(
				["a2.md", "a1.md"],
			);
			expect(await pagePaths(vault, { limit: 50, client: "client-b" })).toEqual(
				["b1.md"],
			);
			expect(await pagePaths(vault, { limit: 50, client: "client" })).toEqual(
				[],
			);
			expect(await pagePaths(vault, { limit: 50, client: "CLIENT-A" })).toEqual(
				[],
			);
			expect(await pagePaths(vault, { limit: 50, client: "client-%" })).toEqual(
				[],
			);
		});
	});

	it("selects one folder and its subfolders, and no folder with the same start", async () => {
		await withVault(async (vault, storage) => {
			seedPuts(storage, [
				"Folder/a.md",
				"Folder/sub/b.md",
				"Folder2/c.md",
				"Other/Folder/d.md",
				"Folder.md",
			]);
			const expected = ["Folder/sub/b.md", "Folder/a.md"];
			for (const path_prefix of ["Folder", "Folder/", "Folder//"])
				expect(await pagePaths(vault, { limit: 50, path_prefix })).toEqual(
					expected,
				);
			expect(
				await pagePaths(vault, { limit: 50, path_prefix: "Folder/sub" }),
			).toEqual(["Folder/sub/b.md"]);
			expect(
				await pagePaths(vault, { limit: 50, path_prefix: "Absent" }),
			).toEqual([]);
			// A prefix of only slashes is the vault root.
			expect(
				await pagePaths(vault, { limit: 50, path_prefix: "/" }),
			).toHaveLength(5);
		});
	});

	it("selects the paths that contain the query, and applies the filters together", async () => {
		await withVault(async (vault, storage) => {
			seedPuts(storage, ["Folder/plan.md", "Other/plan.md"], "client-a");
			seedPuts(storage, ["Folder/planner.md", "Folder/list.md"], "client-b");
			expect(await pagePaths(vault, { limit: 50, query: "plan" })).toEqual([
				"Folder/planner.md",
				"Other/plan.md",
				"Folder/plan.md",
			]);
			// The match ignores the case of ASCII letters.
			expect(await pagePaths(vault, { limit: 50, query: "PLAN." })).toEqual([
				"Other/plan.md",
				"Folder/plan.md",
			]);
			expect(
				await pagePaths(vault, {
					limit: 50,
					query: "plan",
					path_prefix: "Folder",
				}),
			).toEqual(["Folder/planner.md", "Folder/plan.md"]);
			expect(
				await pagePaths(vault, {
					limit: 50,
					query: "plan",
					path_prefix: "Folder",
					client: "client-b",
				}),
			).toEqual(["Folder/planner.md"]);
			// The cursor and the filters apply together.
			const first = await page(vault, { limit: 1, query: "plan" });
			expect(
				await pagePaths(vault, {
					limit: 1,
					query: "plan",
					before: first.next_before,
				}),
			).toEqual(["Other/plan.md"]);
		});
	});

	it("matches the wildcard characters of a filter as plain text", async () => {
		await withVault(async (vault, storage) => {
			seedPuts(storage, [
				"100%/a.md",
				"100x/a.md",
				"a_b/c.md",
				"axb/c.md",
				"back\\slash/e.md",
				"backxslash/e.md",
			]);
			expect(await pagePaths(vault, { limit: 50, query: "%" })).toEqual([
				"100%/a.md",
			]);
			expect(await pagePaths(vault, { limit: 50, query: "_" })).toEqual([
				"a_b/c.md",
			]);
			expect(await pagePaths(vault, { limit: 50, query: "\\" })).toEqual([
				"back\\slash/e.md",
			]);
			expect(await pagePaths(vault, { limit: 50, query: "a%c" })).toEqual([]);
			expect(
				await pagePaths(vault, { limit: 50, path_prefix: "100%" }),
			).toEqual(["100%/a.md"]);
			expect(await pagePaths(vault, { limit: 50, path_prefix: "a_b" })).toEqual(
				["a_b/c.md"],
			);
			expect(
				await pagePaths(vault, { limit: 50, path_prefix: "back\\slash" }),
			).toEqual(["back\\slash/e.md"]);
			expect(await pagePaths(vault, { limit: 50, path_prefix: "%" })).toEqual(
				[],
			);
		});
	});

	it("ignores the case of ASCII letters in the folder and in the query, and of no other letter", async () => {
		await withVault(async (vault, storage) => {
			seedPuts(storage, [
				"Folder/Plan.md",
				"folder/b.md",
				"FOLDER/sub/c.md",
				"A\u00f1o/D\u00eda.md",
			]);
			expect(
				await pagePaths(vault, { limit: 50, path_prefix: "fOLDER" }),
			).toEqual(["FOLDER/sub/c.md", "folder/b.md", "Folder/Plan.md"]);
			expect(await pagePaths(vault, { limit: 50, query: "pLAN" })).toEqual([
				"Folder/Plan.md",
			]);
			// The fold covers the letters A to Z only, so the result does not depend on a locale.
			expect(await pagePaths(vault, { limit: 50, query: "d\u00edA" })).toEqual([
				"A\u00f1o/D\u00eda.md",
			]);
			expect(await pagePaths(vault, { limit: 50, query: "D\u00cdA" })).toEqual(
				[],
			);
			expect(
				await pagePaths(vault, { limit: 50, path_prefix: "a\u00f1O" }),
			).toEqual(["A\u00f1o/D\u00eda.md"]);
			expect(
				await pagePaths(vault, { limit: 50, path_prefix: "A\u00d1O" }),
			).toEqual([]);
			// A filter in a decomposed form finds the composed path that the vault stores.
			expect(await pagePaths(vault, { limit: 50, query: "Di\u0301a" })).toEqual(
				["A\u00f1o/D\u00eda.md"],
			);
			expect(
				await pagePaths(vault, { limit: 50, path_prefix: "An\u0303o" }),
			).toEqual(["A\u00f1o/D\u00eda.md"]);
		});
	});

	it("accepts each filter up to the length limit, with any count of wildcard characters", async () => {
		await withVault(async (vault, storage) => {
			const folder49 = "f".repeat(49);
			const folder59 = `Carpeta de s\u00edntesis ${"\u00f1".repeat(19)}`;
			const marks = "_".repeat(25);
			const percents = "%".repeat(30);
			const longest = `${"p".repeat(509)}.md`;
			expect(new TextEncoder().encode(folder59).byteLength).toBe(59);
			seedPuts(storage, [
				`${folder49}/a.md`,
				`${folder59}/b.md`,
				`${marks}/c.md`,
				`${percents}/d.md`,
				longest,
				"plain/e.md",
			]);
			for (const [filter, path] of [
				[folder49, `${folder49}/a.md`],
				[folder59, `${folder59}/b.md`],
				[marks, `${marks}/c.md`],
				[percents, `${percents}/d.md`],
			] as const) {
				expect(
					await pagePaths(vault, { limit: 50, path_prefix: filter }),
					filter,
				).toEqual([path]);
				expect(await pagePaths(vault, { limit: 50, query: filter })).toEqual([
					path,
				]);
			}
			// The longest filter is the longest path. A longer folder can hold no note.
			expect(longest).toHaveLength(OWNER_ACTIVITY_LIMITS.filterChars);
			expect(await pagePaths(vault, { limit: 50, query: longest })).toEqual([
				longest,
			]);
			expect(
				await pagePaths(vault, { limit: 50, path_prefix: longest }),
			).toEqual([]);
			expect(
				await pagePaths(vault, {
					limit: 50,
					query: "\u00f1".repeat(OWNER_ACTIVITY_LIMITS.filterChars),
				}),
			).toEqual([]);
		});
	});

	it("refuses a NUL character in a filter", async () => {
		await withVault(async (vault, storage) => {
			seedPuts(storage, ["Folder/foo.md", "Other/bar.md"]);
			for (const filter of [
				{ query: "\u0000foo" },
				{ query: "foo\u0000" },
				{ path_prefix: "\u0000" },
				{ path_prefix: "Folder\u0000x" },
			])
				await expect(
					vault.readOwnerActivity(OWNER, { limit: 50, ...filter }),
				).rejects.toThrow();
		});
	});

	it("finds a renamed note by its earlier folder and by its earlier name", async () => {
		await withVault(async (vault, storage) => {
			seedPuts(storage, ["Old/First.md", "Other/z.md"]);
			insertRevision(storage, {
				path: "New/second.md",
				rev: 1,
				content: "x\n",
			});
			insertChange(storage, {
				op: "rename",
				path: "New/second.md",
				rev: 1,
				fromPath: "Old/First.md",
				fromRev: 1,
			});
			const both = ["New/second.md", "Old/First.md"];
			expect(await pagePaths(vault, { limit: 50, path_prefix: "old" })).toEqual(
				both,
			);
			expect(await pagePaths(vault, { limit: 50, query: "first" })).toEqual(
				both,
			);
			expect(await pagePaths(vault, { limit: 50, path_prefix: "New" })).toEqual(
				["New/second.md"],
			);
			expect(await pagePaths(vault, { limit: 50, query: "second" })).toEqual([
				"New/second.md",
			]);
			// The two filters apply together, each on the earlier or on the new path.
			expect(
				await pagePaths(vault, {
					limit: 50,
					path_prefix: "Old",
					query: "second",
				}),
			).toEqual(["New/second.md"]);
			expect(
				await pagePaths(vault, { limit: 50, path_prefix: "Old/First.md" }),
			).toEqual([]);
		});
	});

	it("names the client, falls back to its ID, and marks the owner console", async () => {
		await withVault(async (vault, storage) => {
			insertClient(storage, "client-named", "Synthetic agent", "agent");
			insertClient(storage, "client-blank", "   ", null);
			seedPuts(storage, ["named.md"], "client-named");
			seedPuts(storage, ["blank.md"], "client-blank");
			seedPuts(storage, ["removed.md"], "client-removed");
			seedPuts(storage, ["owner.md"], "owner-console");
			const entries = (await page(vault, { limit: 50 })).entries;
			expect(
				entries.map(({ path, origin, client }) => ({ path, origin, client })),
			).toEqual([
				{ path: "owner.md", origin: "owner_console", client: null },
				{
					path: "removed.md",
					origin: "client",
					client: { id: "client-removed", name: "client-removed", kind: null },
				},
				{
					path: "blank.md",
					origin: "client",
					client: { id: "client-blank", name: "client-blank", kind: null },
				},
				{
					path: "named.md",
					origin: "client",
					client: {
						id: "client-named",
						name: "Synthetic agent",
						kind: "agent",
					},
				},
			]);
			expect(
				await pagePaths(vault, { limit: 50, client: "owner-console" }),
			).toEqual(["owner.md"]);
			expect(
				await pagePaths(vault, { limit: 50, client: "client-removed" }),
			).toEqual(["removed.md"]);
		});
	});
});

describe("owner activity detail", () => {
	it("returns the entry with the diff, and nothing for an absent sequence", async () => {
		await withVault(async (vault, storage) => {
			const [seq] = seedPuts(storage, ["a.md"], "owner-console");
			if (seq === undefined) throw new Error("expected a seeded change");
			expect(await vault.readOwnerActivityDetail(OWNER, { seq })).toEqual({
				entry: {
					seq,
					at: AT,
					op: "put",
					path: "a.md",
					from_path: null,
					rev: 1,
					size: 13,
					kind: "text",
					origin: "owner_console",
					client: null,
				},
				diff: { state: "created", after: "text of a.md\n" },
			});
			expect(
				await vault.readOwnerActivityDetail(OWNER, { seq: seq + 1 }),
			).toBeNull();
			for (const bad of [{}, { seq: 0 }, { seq: "1" }, { seq, path: "a.md" }])
				await expect(
					vault.readOwnerActivityDetail(OWNER, bad),
				).rejects.toThrow();
		});
	});

	it("gives both texts of a write over a live text", async () => {
		await withVault(async (vault, storage) => {
			insertRevision(storage, { path: "a.md", rev: 1, content: "old\n" });
			insertRevision(storage, { path: "a.md", rev: 2, content: "new\n" });
			const seq = insertChange(storage, { path: "a.md", rev: 2 });
			expect(await diffAt(vault, seq)).toEqual({
				state: "text",
				before: "old\n",
				after: "new\n",
			});
		});
	});

	it("gives only the new text of a first write and of a write over a tombstone", async () => {
		await withVault(async (vault, storage) => {
			insertRevision(storage, { path: "a.md", rev: 1, content: "" });
			const first = insertChange(storage, { path: "a.md", rev: 1 });
			expect(await diffAt(vault, first)).toEqual({
				state: "created",
				after: "",
			});
			insertRevision(storage, { path: "a.md", rev: 2, deleted: true });
			insertRevision(storage, { path: "a.md", rev: 3, content: "again\n" });
			const again = insertChange(storage, { path: "a.md", rev: 3 });
			expect(await diffAt(vault, again)).toEqual({
				state: "created",
				after: "again\n",
			});
		});
	});

	it("gives only the old text of a delete", async () => {
		await withVault(async (vault, storage) => {
			insertRevision(storage, { path: "a.md", rev: 1, content: "old\n" });
			insertRevision(storage, { path: "a.md", rev: 2, deleted: true });
			const seq = insertChange(storage, { op: "delete", path: "a.md", rev: 2 });
			expect(await diffAt(vault, seq)).toEqual({
				state: "deleted",
				before: "old\n",
			});
		});
	});

	it("says that a delete of an absent or deleted path removed no text", async () => {
		await withVault(async (vault, storage) => {
			insertRevision(storage, { path: "a.md", rev: 1, deleted: true });
			const absent = insertChange(storage, {
				op: "delete",
				path: "a.md",
				rev: 1,
			});
			expect(await diffAt(vault, absent)).toEqual({ state: "already_absent" });
			insertRevision(storage, { path: "a.md", rev: 2, deleted: true });
			const twice = insertChange(storage, {
				op: "delete",
				path: "a.md",
				rev: 2,
			});
			expect(await diffAt(vault, twice)).toEqual({ state: "already_absent" });
		});
	});

	it("says that a rename with the same hash changed no text, also for a blob", async () => {
		await withVault(async (vault, storage) => {
			insertRevision(storage, {
				path: "old.md",
				rev: 1,
				content: "same\n",
				hash: "hash-same",
			});
			insertRevision(storage, { path: "old.md", rev: 2, deleted: true });
			insertRevision(storage, {
				path: "new.md",
				rev: 1,
				content: "same\n",
				hash: "hash-same",
			});
			const text = insertChange(storage, {
				op: "rename",
				path: "new.md",
				rev: 1,
				hash: "hash-same",
				fromPath: "old.md",
				fromRev: 2,
			});
			expect(await diffAt(vault, text)).toEqual({ state: "renamed_only" });
			for (const path of ["old.png", "new.png"])
				insertRevision(storage, {
					path,
					rev: 1,
					kind: "blob",
					hash: "hash-blob",
				});
			insertRevision(storage, { path: "old.png", rev: 2, deleted: true });
			const blob = insertChange(storage, {
				op: "rename",
				path: "new.png",
				rev: 1,
				hash: "hash-blob",
				fromPath: "old.png",
				fromRev: 2,
			});
			expect(await diffAt(vault, blob)).toEqual({ state: "renamed_only" });
		});
	});

	it("gives both texts of a rename with another hash, from the source path", async () => {
		await withVault(async (vault, storage) => {
			insertRevision(storage, { path: "old.md", rev: 4, content: "source\n" });
			insertRevision(storage, { path: "old.md", rev: 5, deleted: true });
			// The destination had an older text that is not the predecessor of the rename.
			insertRevision(storage, { path: "new.md", rev: 1, content: "stale\n" });
			insertRevision(storage, { path: "new.md", rev: 2, deleted: true });
			insertRevision(storage, { path: "new.md", rev: 3, content: "moved\n" });
			const seq = insertChange(storage, {
				op: "rename",
				path: "new.md",
				rev: 3,
				fromPath: "old.md",
				fromRev: 5,
			});
			expect(await diffAt(vault, seq)).toEqual({
				state: "text",
				before: "source\n",
				after: "moved\n",
			});
		});
	});

	it("says binary when a revision of the change is a blob", async () => {
		await withVault(async (vault, storage) => {
			insertRevision(storage, { path: "a.png", rev: 1, kind: "blob" });
			const created = insertChange(storage, { path: "a.png", rev: 1 });
			insertRevision(storage, { path: "a.png", rev: 2, kind: "blob" });
			const replaced = insertChange(storage, { path: "a.png", rev: 2 });
			insertRevision(storage, {
				path: "a.png",
				rev: 3,
				kind: "blob",
				deleted: true,
			});
			const deleted = insertChange(storage, {
				op: "delete",
				path: "a.png",
				rev: 3,
			});
			insertRevision(storage, { path: "a.png", rev: 4, content: "text\n" });
			insertRevision(storage, { path: "a.png", rev: 5, kind: "blob" });
			const overText = insertChange(storage, { path: "a.png", rev: 5 });
			insertRevision(storage, { path: "a.png", rev: 6, content: "text\n" });
			const overBlob = insertChange(storage, { path: "a.png", rev: 6 });
			for (const seq of [created, replaced, deleted, overText, overBlob])
				expect(await diffAt(vault, seq)).toEqual({ state: "binary" });
		});
	});

	it("says too large for a text above the limit on each side, by UTF-8 bytes", async () => {
		await withVault(async (vault, storage) => {
			const atLimit = "a".repeat(TEXT_LIMIT);
			const above = "a".repeat(TEXT_LIMIT + 1);
			// 131,073 characters of two bytes each: below the limit in characters, above it in bytes.
			const aboveInBytes = "é".repeat(TEXT_LIMIT / 2 + 1);
			insertRevision(storage, { path: "a.md", rev: 1, content: atLimit });
			const whole = insertChange(storage, { path: "a.md", rev: 1 });
			expect(await diffAt(vault, whole)).toEqual({
				state: "created",
				after: atLimit,
			});
			insertRevision(storage, { path: "a.md", rev: 2, content: above });
			const afterLarge = insertChange(storage, { path: "a.md", rev: 2 });
			insertRevision(storage, { path: "a.md", rev: 3, content: "small\n" });
			const beforeLarge = insertChange(storage, { path: "a.md", rev: 3 });
			insertRevision(storage, { path: "b.md", rev: 1, content: aboveInBytes });
			const bytesLarge = insertChange(storage, { path: "b.md", rev: 1 });
			insertRevision(storage, { path: "b.md", rev: 2, deleted: true });
			const deletedLarge = insertChange(storage, {
				op: "delete",
				path: "b.md",
				rev: 2,
			});
			insertRevision(storage, { path: "c.md", rev: 1, content: above });
			insertRevision(storage, { path: "c.md", rev: 2, deleted: true });
			insertRevision(storage, { path: "d.md", rev: 1, content: "small\n" });
			const renamedLarge = insertChange(storage, {
				op: "rename",
				path: "d.md",
				rev: 1,
				fromPath: "c.md",
				fromRev: 2,
			});
			for (const seq of [
				afterLarge,
				beforeLarge,
				bytesLarge,
				deletedLarge,
				renamedLarge,
			])
				expect(await diffAt(vault, seq)).toEqual({ state: "too_large" });
		});
	});

	it("says that retention removed the predecessor", async () => {
		await withVault(async (vault, storage) => {
			insertRevision(storage, { path: "a.md", rev: 2, content: "new\n" });
			const put = insertChange(storage, { path: "a.md", rev: 2 });
			insertRevision(storage, { path: "b.md", rev: 2, deleted: true });
			const deleted = insertChange(storage, {
				op: "delete",
				path: "b.md",
				rev: 2,
			});
			insertRevision(storage, { path: "new.md", rev: 1, content: "moved\n" });
			const renamed = insertChange(storage, {
				op: "rename",
				path: "new.md",
				rev: 1,
				fromPath: "old.md",
				fromRev: 2,
			});
			// A live text row without inline text is not a readable predecessor.
			insertRevision(storage, { path: "c.md", rev: 1 });
			insertRevision(storage, { path: "c.md", rev: 2, content: "new\n" });
			const emptied = insertChange(storage, { path: "c.md", rev: 2 });
			for (const seq of [put, deleted, renamed, emptied])
				expect(await diffAt(vault, seq)).toEqual({
					state: "predecessor_pruned",
				});
		});
	});

	it("says that retention removed the revision of the change", async () => {
		await withVault(async (vault, storage) => {
			insertRevision(storage, { path: "a.md", rev: 1, content: "old\n" });
			const put = insertChange(storage, { path: "a.md", rev: 2 });
			const deleted = insertChange(storage, {
				op: "delete",
				path: "a.md",
				rev: 3,
			});
			insertRevision(storage, { path: "old.md", rev: 1, content: "old\n" });
			const renamed = insertChange(storage, {
				op: "rename",
				path: "new.md",
				rev: 1,
				fromPath: "old.md",
				fromRev: 2,
			});
			// A live text row without inline text has no readable revision.
			insertRevision(storage, { path: "c.md", rev: 1 });
			const emptied = insertChange(storage, { path: "c.md", rev: 1 });
			for (const seq of [put, deleted, renamed, emptied]) {
				const detail = await vault.readOwnerActivityDetail(OWNER, { seq });
				expect(detail?.diff).toEqual({ state: "revision_pruned" });
			}
			expect(
				(await vault.readOwnerActivityDetail(OWNER, { seq: put }))?.entry,
			).toMatchObject({ size: null, kind: null });
		});
	});

	it("reads the rows that the real publications write", async () => {
		await withVault(async (vault, storage) => {
			const db = drizzle(storage, { schema: vaultSchema });
			const context = { client_id: "client-a" };
			insertClient(storage, "client-a", "Synthetic device", "device");
			const seqs = db.transaction((tx) => [
				publishTextAt(tx, context, "draft.md", "one\n", "hash-1", 4, AT).body
					.seq,
				publishTextAt(tx, context, "draft.md", "two\n", "hash-2", 4, AT + 1)
					.body.seq,
				publishRenameAt(tx, context, "draft.md", "final.md", AT + 2).body.seq,
				publishTextAt(tx, context, "final.md", "three\n", "hash-3", 6, AT + 3)
					.body.seq,
				publishTombstoneAt(
					tx,
					{ client_id: "owner-console" },
					"final.md",
					AT + 4,
				).body.seq,
			]);
			const [created, changed, renamed, afterRename, deleted] = seqs;
			if (
				created === undefined ||
				changed === undefined ||
				renamed === undefined ||
				afterRename === undefined ||
				deleted === undefined
			)
				throw new Error("expected five publications");
			expect(await diffAt(vault, created)).toEqual({
				state: "created",
				after: "one\n",
			});
			expect(await diffAt(vault, changed)).toEqual({
				state: "text",
				before: "one\n",
				after: "two\n",
			});
			expect(await diffAt(vault, renamed)).toEqual({ state: "renamed_only" });
			expect(await diffAt(vault, afterRename)).toEqual({
				state: "text",
				before: "two\n",
				after: "three\n",
			});
			expect(await diffAt(vault, deleted)).toEqual({
				state: "deleted",
				before: "three\n",
			});
			const entries = (await page(vault, { limit: 50 })).entries;
			expect(
				entries.map(({ op, path, from_path, rev, size, origin }) => ({
					op,
					path,
					from_path,
					rev,
					size,
					origin,
				})),
			).toEqual([
				{
					op: "delete",
					path: "final.md",
					from_path: null,
					rev: 3,
					size: 0,
					origin: "owner_console",
				},
				{
					op: "put",
					path: "final.md",
					from_path: null,
					rev: 2,
					size: 6,
					origin: "client",
				},
				{
					op: "rename",
					path: "final.md",
					from_path: "draft.md",
					rev: 1,
					size: 4,
					origin: "client",
				},
				{
					op: "put",
					path: "draft.md",
					from_path: null,
					rev: 2,
					size: 4,
					origin: "client",
				},
				{
					op: "put",
					path: "draft.md",
					from_path: null,
					rev: 1,
					size: 4,
					origin: "client",
				},
			]);
		});
	});
});

describe("owner activity authority and effects", () => {
	it("answers only the configured owner", async () => {
		await withVault(async (vault, storage) => {
			const [seq] = seedPuts(storage, ["a.md"]);
			for (const subject of ["other-owner", "", `${OWNER} `]) {
				expect(await vault.readOwnerActivity(subject, { limit: 5 })).toBeNull();
				expect(
					await vault.readOwnerActivityDetail(subject, { seq }),
				).toBeNull();
				// Another caller learns nothing from an invalid request.
				expect(await vault.readOwnerActivity(subject, { limit: 0 })).toBeNull();
				expect(await vault.readOwnerActivityDetail(subject, {})).toBeNull();
			}
			Reflect.set(vault, "env", { ...env, OWNER_SUBJECT: undefined });
			for (const subject of [OWNER, "", "undefined"]) {
				expect(await vault.readOwnerActivity(subject, { limit: 5 })).toBeNull();
				expect(
					await vault.readOwnerActivityDetail(subject, { seq }),
				).toBeNull();
			}
		});
	});

	it("changes no row and writes nothing", async () => {
		await withVault(async (vault, storage) => {
			insertClient(storage, "client-a", "Synthetic device", "device");
			insertRevision(storage, { path: "a.md", rev: 1, content: "old\n" });
			insertRevision(storage, { path: "a.md", rev: 2, content: "new\n" });
			const seq = insertChange(storage, { path: "a.md", rev: 2 });
			seedPuts(storage, ["Folder/b.md", "c.md"]);
			const before = dumpTables(storage);
			const size = storage.sql.databaseSize;
			await page(vault, { limit: 1 });
			await page(vault, {
				limit: 50,
				before: seq + 2,
				client: "client-a",
				path_prefix: "Folder",
				query: "b",
			});
			await diffAt(vault, seq);
			await vault.readOwnerActivityDetail(OWNER, { seq: 9_999 });
			expect(dumpTables(storage)).toBe(before);
			expect(storage.sql.databaseSize).toBe(size);

			const counted = countingStorage(storage);
			const store = new SqliteOwnerActivity(counted.storage);
			store.page({ limit: 50, query: "b" });
			const change = store.change(seq);
			store.revision("a.md", 2, TEXT_LIMIT);
			expect(change?.path).toBe("a.md");
			expect(counted.take().written).toBe(0);
		});
	});
});

/**
 * Cost note. Measured on 100,000 feed rows with workerd SQLite, in rows read as Durable Objects
 * count them: 53 rows for a page of 50 without a filter, at the head and at a deep cursor, 20,004
 * rows for a page whose filter matches nothing in its range, and 3 rows for one detail. The
 * revision and client joins add at most two rows for each returned entry.
 *
 * The feed has one index, its `seq` primary key, and the read uses no other. Each page reads one
 * `seq` range of at most {@link OWNER_ACTIVITY_SCAN_ROWS} rows, newest first. A page without a
 * filter stops at the limit. A page with a filter that matches nothing reads the whole range and
 * returns a cursor. Thus the cost of one request does not grow with the feed.
 */
describe("owner activity read cost", () => {
	it("bounds the rows of one page on a feed of 100,000 changes", async () => {
		await withVault(async (vault, storage) => {
			const total = 100_000;
			storage.sql.exec(
				`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${total})
				INSERT INTO changes (op, path, rev, hash, origin, at)
				SELECT 'put', 'bulk/' || i || '.md', 1, 'hash', 'client-a', ${AT} + i FROM n`,
			);
			storage.sql.exec(
				"UPDATE changes SET path = 'rare/target.md', origin = 'client-rare' WHERE seq = 5",
			);
			const counted = countingStorage(storage);
			const store = new SqliteOwnerActivity(counted.storage);

			// Newest page without a filter: the limit ends the read.
			const newest = store.page({ limit: 50 });
			expect(newest.rows).toHaveLength(50);
			expect(newest.rows[0]?.seq).toBe(total);
			expect(newest.nextBefore).toBe(total - 49);
			expect(counted.take().read).toBeLessThanOrEqual(200);

			// A deep page without a filter costs the same as the newest page.
			expect(store.page({ limit: 50, before: 40_000 }).rows[0]?.seq).toBe(
				39_999,
			);
			expect(counted.take().read).toBeLessThanOrEqual(200);

			// A filter that matches nothing in the range reads the range and no more.
			for (const filter of [
				{ query: "target" },
				{ client: "client-rare" },
				{ path_prefix: "rare" },
				// A long filter that almost matches each path costs the same count of rows.
				{ query: `${"bulk/".repeat(100)}x` },
				{ path_prefix: "b".repeat(OWNER_ACTIVITY_LIMITS.filterChars) },
			]) {
				const miss = store.page({ limit: 50, ...filter });
				expect(miss.rows).toEqual([]);
				expect(miss.nextBefore).toBe(total + 1 - OWNER_ACTIVITY_SCAN_ROWS);
				expect(counted.take().read).toBeLessThanOrEqual(
					OWNER_ACTIVITY_SCAN_ROWS + 10,
				);
			}

			// The cursor of each empty page leads to the match in the oldest range.
			let before: number | undefined;
			let requests = 0;
			const found: string[] = [];
			for (;;) {
				const result = await page(vault, {
					limit: 50,
					query: "target",
					...(before === undefined ? {} : { before }),
				});
				requests += 1;
				found.push(...result.entries.map((entry) => entry.path));
				if (result.next_before === null) break;
				before = result.next_before;
			}
			expect(found).toEqual(["rare/target.md"]);
			expect(requests).toBe(total / OWNER_ACTIVITY_SCAN_ROWS);

			// One detail reads a constant count of rows.
			insertRevision(storage, { path: "bulk/7.md", rev: 1, content: "x\n" });
			counted.take();
			store.change(7);
			store.revision("bulk/7.md", 1, TEXT_LIMIT);
			expect(counted.take().read).toBeLessThanOrEqual(10);
		});
	});
});
