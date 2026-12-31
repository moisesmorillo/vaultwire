import { env, runInDurableObject } from "cloudflare:test";
import type { BlobContentStore } from "@worker/application/blobs";
import type { Vault } from "@worker/infrastructure/durable-object/vault";
import { SqlitePackedExportStore } from "@worker/infrastructure/sqlite/packed-exports";
import { describe, expect, it } from "vitest";

/** Synthetic owner subject that each test sets as the configured owner. */
const OWNER = "synthetic-owner";

/** Synthetic vault epoch of each seeded export. */
const EPOCH = "e".repeat(32);

/** A blob reader that fails, because a list reads no source. */
const NO_BLOBS = {} as unknown as BlobContentStore;

/** Time of each list read: after each seeded finish time and inside the retention window. */
const NOW = 10_000;

/** Fifteen days in milliseconds, the bucket rule that removes an archive. */
const RETENTION_MS = 15 * 24 * 60 * 60 * 1000;

/** One seeded export row. `hour` gives its identity time and its start order. */
type ExportSeed = {
	hour: number;
	status: "complete" | "failed" | "queued" | "uploading";
	size?: number;
	/** Start time in milliseconds. Without it, each hour has its own start time. */
	startedAt?: number;
	/** Finish time in milliseconds. Without it, a terminal row ends one second after its start. */
	finishedAt?: number;
	/** Stored ZIP cursor. Without it, the row has none. */
	zipState?: string;
};

/** Identity time of the export of one hour of a synthetic day. */
function createdAt(hour: number): string {
	return `2026-11-07T${String(hour).padStart(2, "0")}:00:00.000Z`;
}

/** Default start time of the export of one hour. */
function startOf(hour: number): number {
	return 1_000 + hour;
}

/** UTC text of a time in milliseconds. */
function iso(time: number): string {
	return new Date(time).toISOString();
}

/** A stored ZIP cursor that wrote the manifest and `files` files, then `offset` bytes of the next. */
function cursorAfter(
	files: number,
	offset: number,
	phase: "local" | "data" | "descriptor" = "data",
): string {
	return JSON.stringify({
		phase,
		memberIndex: files + 1,
		memberOffset: offset,
		memberCrc: 0,
		memberStart: 0,
		archiveOffset: 0,
		centralOffset: 0,
		centralIndex: 0,
		directory: Array.from({ length: files + 1 }, () => ({ crc: 0, offset: 0 })),
		pendingRecord: [],
		pendingOffset: 0,
	});
}

/** Insert one terminal or active export row without its source rows. */
function insertExport(storage: DurableObjectStorage, seed: ExportSeed): void {
	const active = seed.status === "queued" || seed.status === "uploading";
	const startedAt = seed.startedAt ?? startOf(seed.hour);
	storage.sql.exec(
		`INSERT INTO packed_exports (id, epoch, created_at, head_seq, status, object_key, started_at,
			finished_at, size, upload_id, zip_state, manifest_size, completed_parts, error)
		VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, NULL, ?, 0, '[]', ?)`,
		`export-${seed.hour}`,
		EPOCH,
		createdAt(seed.hour),
		seed.status,
		`backups/${EPOCH}/${createdAt(seed.hour)}.zip`,
		startedAt,
		active ? null : (seed.finishedAt ?? startedAt + 1_000),
		seed.status === "complete" ? (seed.size ?? 10) : null,
		seed.zipState ?? "",
		seed.status === "failed" ? "export_limit_exceeded" : null,
	);
}

/** Run `body` in a new Vault whose configured owner is {@link OWNER}. */
async function withVault<T>(
	body: (
		store: SqlitePackedExportStore,
		storage: DurableObjectStorage,
		vault: Vault,
	) => Promise<T>,
): Promise<T> {
	const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
	return await runInDurableObject(stub, async (instance, state) => {
		Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
		return await body(
			new SqlitePackedExportStore(state.storage, NO_BLOBS),
			state.storage,
			instance,
		);
	});
}

describe("packed export list page", () => {
	it("gives the runs of one page in each state, newest first, with the totals of each completed export", async () => {
		await withVault(async (store, storage) => {
			for (const seed of [
				{ hour: 1, status: "complete", size: 100 },
				{ hour: 2, status: "failed" },
				{ hour: 3, status: "complete", size: 20 },
				{ hour: 4, status: "complete", size: 3 },
				{ hour: 5, status: "queued" },
			] as const)
				insertExport(storage, seed);
			const first = await store.listResultPage({ offset: 0, limit: 2 }, NOW);
			expect(first.runs).toEqual([
				{
					epoch: EPOCH,
					created_at: createdAt(5),
					state: "in_progress",
					started_at: iso(startOf(5)),
					finished_at: null,
					size: null,
					files: 0,
					progress: {
						files_done: 0,
						files_total: 0,
						bytes_done: 0,
						bytes_total: 0,
					},
					failure: null,
				},
				{
					epoch: EPOCH,
					created_at: createdAt(4),
					state: "complete",
					started_at: iso(startOf(4)),
					finished_at: iso(startOf(4) + 1_000),
					size: 3,
					files: null,
					progress: null,
					failure: null,
				},
			]);
			// A failed run is in the runs only: the page has no list of each failed export.
			expect(first).not.toHaveProperty("failed");
			expect(first).toMatchObject({
				total: 5,
				count: 3,
				bytes: 123,
				retained_count: 3,
				retained_bytes: 123,
				latest_created_at: createdAt(4),
				oldest_started_at: iso(startOf(1)),
			});
			const second = await store.listResultPage({ offset: 2, limit: 2 }, NOW);
			expect(
				second.runs.map((run) => [run.created_at, run.state, run.failure]),
			).toEqual([
				[createdAt(3), "complete", null],
				[createdAt(2), "failed", { kind: "export_limit_exceeded" }],
			]);
			// The totals do not depend on the page.
			expect(second).toMatchObject({
				total: 5,
				count: 3,
				bytes: 123,
				latest_created_at: createdAt(4),
			});
			expect(
				(await store.listResultPage({ offset: 5, limit: 2 }, NOW)).runs,
			).toEqual([]);
		});
	});

	it("keeps one order for exports with one start time, across a page edge and for the newest one", async () => {
		await withVault(async (store, storage) => {
			for (const hour of [1, 2, 3, 4])
				insertExport(storage, {
					hour,
					status: "complete",
					startedAt: 5_000,
				});
			insertExport(storage, { hour: 5, status: "failed", startedAt: 5_000 });
			insertExport(storage, { hour: 6, status: "failed", startedAt: 5_000 });
			const pages = [];
			for (const offset of [0, 2, 4])
				pages.push(await store.listResultPage({ offset, limit: 2 }, NOW));
			// The id is the second key, so each export is on one page only.
			expect(
				pages.map((page) => page.runs.map((run) => run.created_at)),
			).toEqual([
				[createdAt(6), createdAt(5)],
				[createdAt(4), createdAt(3)],
				[createdAt(2), createdAt(1)],
			]);
			expect(pages[0]?.latest_created_at).toBe(createdAt(4));
			// The newest export that ended is the last run, and it failed.
			expect(pages[0]?.last_terminal).toMatchObject({
				created_at: createdAt(6),
				status: "failed",
			});
			expect(pages[0]?.last_terminal_ended_at).toBe(iso(6_000));
		});
	});

	it("gives an empty page and zero totals when no export exists", async () => {
		await withVault(async (store) => {
			expect(await store.listResultPage({ offset: 0, limit: 50 }, NOW)).toEqual(
				{
					runs: [],
					total: 0,
					count: 0,
					bytes: 0,
					retained_count: 0,
					retained_bytes: 0,
					latest_created_at: null,
					last_terminal: null,
					last_terminal_ended_at: null,
					oldest_started_at: null,
					vault_created_at: expect.stringMatching(/^\d{4}-.*Z$/),
					failed_attempt_at: null,
				},
			);
		});
	});

	it("marks a copy that the bucket rule removed, and counts only the copies that remain", async () => {
		await withVault(async (store, storage) => {
			const now = 100 * RETENTION_MS;
			insertExport(storage, {
				hour: 1,
				status: "complete",
				size: 100,
				startedAt: now - RETENTION_MS - 2_000,
				finishedAt: now - RETENTION_MS,
			});
			insertExport(storage, {
				hour: 2,
				status: "complete",
				size: 20,
				startedAt: now - RETENTION_MS - 1_000,
				finishedAt: now - RETENTION_MS + 1,
			});
			insertExport(storage, {
				hour: 3,
				status: "failed",
				startedAt: now - 2 * RETENTION_MS,
			});
			const page = await store.listResultPage({ offset: 0, limit: 50 }, now);
			expect(page.runs.map((run) => [run.created_at, run.state])).toEqual([
				[createdAt(2), "complete"],
				[createdAt(1), "removed"],
				[createdAt(3), "failed"],
			]);
			// The row of a removed copy stays, with its size.
			expect(page.runs[1]).toMatchObject({ size: 100 });
			expect(page).toMatchObject({
				total: 3,
				count: 2,
				bytes: 120,
				retained_count: 1,
				retained_bytes: 20,
			});
			expect(
				storage.sql.exec("SELECT COUNT(*) AS rows FROM packed_exports").one(),
			).toEqual({ rows: 3 });
		});
	});

	it("gives the progress of a run from its stored cursor and the file count of a complete one", async () => {
		await withVault(async (store, storage) => {
			insertExport(storage, {
				hour: 1,
				status: "complete",
				size: 900,
				zipState: cursorAfter(4, 0),
			});
			insertExport(storage, {
				hour: 2,
				status: "uploading",
				zipState: cursorAfter(2, 5),
			});
			for (const [ordinal, size] of [10, 20, 30, 40].entries())
				storage.sql.exec(
					`INSERT INTO packed_export_files (export_id, ordinal, path, rev, hash, size, source_type)
					VALUES ('export-2', ?, ?, 1, ?, ?, 'revision_text')`,
					ordinal,
					`notes/${ordinal}.md`,
					"a".repeat(64),
					size,
				);
			const page = await store.listResultPage({ offset: 0, limit: 50 }, NOW);
			expect(page.runs[0]).toMatchObject({
				state: "in_progress",
				files: 4,
				progress: {
					files_done: 2,
					files_total: 4,
					bytes_done: 35,
					bytes_total: 100,
				},
			});
			// A finished row with a whole cursor is a row of an older release. The list does not
			// parse that cursor, so the row has no file count until the service replaces the cursor.
			expect(page.runs[1]).toMatchObject({
				state: "complete",
				files: null,
				progress: null,
			});
			storage.sql.exec(
				`UPDATE packed_exports SET zip_state = '{"files":4}' WHERE id = 'export-1'`,
			);
			expect(
				(await store.listResultPage({ offset: 0, limit: 50 }, NOW)).runs[1],
			).toMatchObject({ state: "complete", files: 4 });
			// A run that still works is not the last run that ended.
			expect(page.last_terminal).toMatchObject({ created_at: createdAt(1) });
			// The completion counts the files of the run before it releases them, and keeps the count.
			expect(await store.complete("export-2", cursorAfter(2, 5), 500)).toBe(
				true,
			);
			expect(
				(await store.listResultPage({ offset: 0, limit: 50 }, NOW)).runs[0],
			).toMatchObject({ state: "complete", files: 4, progress: null });
			expect(
				storage.sql
					.exec(
						"SELECT zip_state, completed_parts FROM packed_exports WHERE id = 'export-2'",
					)
					.one(),
			).toEqual({ zip_state: '{"files":4}', completed_parts: "[]" });
		});
	});

	it("ignores the offset of a cursor between two files, so the progress never goes backward", async () => {
		await withVault(async (store, storage) => {
			insertExport(storage, { hour: 2, status: "uploading" });
			for (const [ordinal, size] of [10, 20, 30, 40].entries())
				storage.sql.exec(
					`INSERT INTO packed_export_files (export_id, ordinal, path, rev, hash, size, source_type)
					VALUES ('export-2', ?, ?, 1, ?, ?, 'revision_text')`,
					ordinal,
					`notes/${ordinal}.md`,
					"a".repeat(64),
					size,
				);
			/** Bytes done that the list gives for one stored cursor. */
			const doneAt = async (zipState: string) => {
				storage.sql.exec(
					"UPDATE packed_exports SET zip_state = ? WHERE id = 'export-2'",
					zipState,
				);
				const page = await store.listResultPage({ offset: 0, limit: 50 }, NOW);
				return page.runs[0]?.progress?.bytes_done;
			};
			// The order of the cursors is the order in which one export writes them.
			const steps = [
				// The data of file 1 (20 bytes) is complete, and its descriptor is next.
				await doneAt(cursorAfter(1, 20, "descriptor")),
				// A split descriptor: the cursor points at file 2 and keeps the offset of file 1.
				await doneAt(cursorAfter(2, 20, "local")),
				// The header of file 2 is out and no byte of it is read.
				await doneAt(cursorAfter(2, 0, "data")),
				await doneAt(cursorAfter(2, 7, "data")),
			];
			expect(steps).toEqual([30, 30, 30, 37]);
			// An offset above the size of the file never gives more than the total.
			expect(await doneAt(cursorAfter(3, 4_000_000, "data"))).toBe(100);
		});
	});

	it("gives the creation time of the Vault and the signal of a start that left no run", async () => {
		await withVault(async (store, storage) => {
			storage.sql.exec(
				"UPDATE meta SET value = '86400000' WHERE key = 'created_at'",
			);
			await store.noteFailedAttempt(90_000_000);
			expect(
				await store.listResultPage({ offset: 0, limit: 50 }, NOW),
			).toMatchObject({
				vault_created_at: iso(86_400_000),
				failed_attempt_at: iso(90_000_000),
			});
			// A stored value that is not a time gives no time, and the list still answers.
			storage.sql.exec(
				"UPDATE meta SET value = 'x' WHERE key IN ('created_at', 'export_attempt_failed_at')",
			);
			expect(
				await store.listResultPage({ offset: 0, limit: 50 }, NOW),
			).toMatchObject({ vault_created_at: null, failed_attempt_at: null });
		});
	});

	it("answers only the configured owner, and refuses a request outside the bounds", async () => {
		await withVault(async (_store, storage, vault) => {
			insertExport(storage, { hour: 1, status: "complete", size: 7 });
			expect(
				await vault.listPackedExportPage("another-subject", {
					offset: 0,
					limit: 50,
				}),
			).toBeNull();
			expect(
				await vault.listPackedExportPage(OWNER, { offset: 0, limit: 50 }),
			).toMatchObject({ count: 1, bytes: 7 });
			for (const bad of [
				{ offset: 0, limit: 0 },
				{ offset: 0, limit: 101 },
				{ offset: -1, limit: 50 },
				{ limit: 50 },
			])
				await expect(vault.listPackedExportPage(OWNER, bad)).rejects.toThrow();
		});
	});

	it("keeps the list without pages as it was", async () => {
		await withVault(async (store, storage) => {
			insertExport(storage, { hour: 1, status: "complete", size: 7 });
			insertExport(storage, { hour: 2, status: "failed" });
			expect((await store.listResults()).map((item) => item.status)).toEqual([
				"failed",
				"complete",
			]);
		});
	});
});
