import { env, runInDurableObject } from "cloudflare:test";
import type { BlobContentStore } from "@worker/application/blobs";
import {
	exportAttention,
	type PackedArchiveStore,
	PackedExportService,
} from "@worker/application/export";
import {
	packedExportCaptureBytes,
	SqlitePackedExportStore,
} from "@worker/infrastructure/sqlite/packed-exports";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import { describe, expect, it } from "vitest";

/** Identity time of each export of these tests. */
const CREATED_AT = "2026-01-01T00:00:00.000Z";
/** Identity time of a second export in one vault. */
const LATER_AT = "2026-01-01T01:00:00.000Z";
/** Count of live text files without a revision in each seeded vault. */
const PRUNED_FILES = 24;
/** UTF-8 bytes of each seeded text. */
const TEXT_BYTES = 60_000;

/** A blob reader that fails the test when a capture reads a blob. */
function noBlobReads(): BlobContentStore {
	return {
		/** Report no blob. */
		async head() {
			return undefined;
		},
		/** Fail: a capture writes no blob. */
		async putVerified() {
			throw new Error("Unexpected blob write");
		},
		/** Fail: a capture reads no blob bytes. */
		async read() {
			throw new Error("Unexpected blob read");
		},
	};
}

/**
 * Make a vault in the state that retention leaves: live text files without their revision. A
 * capture must copy each of these texts into the database.
 */
function seedPrunedTexts(storage: DurableObjectStorage): void {
	initializeVaultStorage(
		storage,
		() => "e".repeat(32),
		() => 1,
	);
	for (let index = 0; index < PRUNED_FILES; index += 1) {
		const path = `notes/pruned-${String(index).padStart(2, "0")}.md`;
		storage.sql.exec(
			"INSERT INTO files (path, path_key, rev, seq, hash, size, kind, content, blob_hash, renamed_to, deleted, updated_at, origin) VALUES (?, ?, 1, ?, ?, ?, 'text', ?, NULL, NULL, 0, 1, 'test')",
			path,
			path,
			index + 1,
			"a".repeat(64),
			TEXT_BYTES,
			String(index % 10).repeat(TEXT_BYTES),
		);
	}
	storage.sql.exec(
		"UPDATE meta SET value = ? WHERE key IN ('live_file_count', 'head_seq')",
		String(PRUNED_FILES),
	);
}

/**
 * Add one live blob file of 2 GB to a seeded vault. A blob row holds no bytes in the database:
 * its size alone passes the archive limit.
 */
function seedOversizedBlob(storage: DurableObjectStorage): void {
	storage.sql.exec(
		"INSERT INTO files (path, path_key, rev, seq, hash, size, kind, content, blob_hash, renamed_to, deleted, updated_at, origin) VALUES ('big.bin', 'big.bin', 1, 99, ?, 2000000000, 'blob', NULL, ?, NULL, 0, 1, 'test')",
		"b".repeat(64),
		"b".repeat(64),
	);
	storage.sql.exec(
		"UPDATE meta SET value = ? WHERE key = 'live_file_count'",
		String(PRUNED_FILES + 1),
	);
}

/** Count the rows of each export table. A refused capture stores its failed row only. */
function exportRows(storage: DurableObjectStorage): Record<string, number> {
	return Object.fromEntries(
		[
			"packed_exports",
			"packed_export_files",
			"packed_export_chunks",
			"export_pins",
		].map((table) => [
			table,
			storage.sql
				.exec<{ count: number }>(`SELECT count(*) AS count FROM ${table}`)
				.one().count,
		]),
	);
}

/** Run one test in a new initialized vault. */
async function withVault(
	run: (storage: DurableObjectStorage) => Promise<void>,
): Promise<void> {
	await runInDurableObject(
		env.VAULTS.get(env.VAULTS.newUniqueId()),
		async (_instance, state) => {
			await run(state.storage);
		},
	);
}

/**
 * Capture the seeded vault once in its own Durable Object and give the bound of that capture.
 * The bound depends only on the files and the manifest size. Each seeded vault has the same
 * files, and each epoch has the same length, so each manifest has the same size.
 */
async function captureBound(): Promise<number> {
	let bound = 0;
	await withVault(async (storage) => {
		seedPrunedTexts(storage);
		const captured = await new SqlitePackedExportStore(
			storage,
			noBlobReads(),
		).capture(CREATED_AT, 2);
		bound = packedExportCaptureBytes(captured.files, captured.manifestSize);
	});
	return bound;
}

describe("database room of a packed export capture", () => {
	it("calculates before the copy an upper bound of the bytes that the capture adds", async () => {
		await withVault(async (storage) => {
			seedPrunedTexts(storage);
			const before = storage.sql.databaseSize;
			const store = new SqlitePackedExportStore(storage, noBlobReads());

			const captured = await store.capture(CREATED_AT, 2);

			const growth = storage.sql.databaseSize - before;
			const copied = PRUNED_FILES * TEXT_BYTES;
			// The capture copied each pruned text, so the database grew by at least their bytes.
			expect(growth).toBeGreaterThanOrEqual(copied);
			const bound = packedExportCaptureBytes(
				captured.files,
				captured.manifestSize,
			);
			expect(bound).toBeGreaterThanOrEqual(growth);
			// The bound is not so high that it refuses a capture with ample room: the copied
			// bytes, a fixed allowance, and a small part for each file.
			expect(bound).toBeLessThanOrEqual(copied * 1.1 + 40_000_000);
		});
	});

	it("refuses a capture that passes the budget before any copy and stores only its failed row", async () => {
		const bound = await captureBound();
		await withVault(async (storage) => {
			seedPrunedTexts(storage);
			const before = storage.sql.databaseSize;
			const queries: string[] = [];
			const tight = new SqlitePackedExportStore(
				storage,
				noBlobReads(),
				{
					logQuery: (query) => {
						queries.push(query);
					},
				},
				{ captureDatabaseBudgetBytes: before + bound - 1 },
			);

			const refused = await tight.capture(CREATED_AT, 3);

			expect(refused).toMatchObject({
				status: "failed",
				failure: { kind: "export_no_database_space" },
				files: [],
			});
			expect(queries.filter((query) => /^insert/i.test(query))).toEqual([
				expect.stringMatching(/^insert into "packed_exports"/),
			]);
			expect(exportRows(storage)).toEqual({
				packed_exports: 1,
				packed_export_files: 0,
				packed_export_chunks: 0,
				export_pins: 0,
			});
			expect(
				storage.sql
					.exec(
						"SELECT status, error, started_at, finished_at FROM packed_exports",
					)
					.toArray(),
			).toEqual([
				{
					status: "failed",
					error: "export_no_database_space",
					started_at: 3,
					finished_at: 3,
				},
			]);
			// The failed row is one small row: no copied text.
			expect(storage.sql.databaseSize - before).toBeLessThanOrEqual(8192);
			// The same identity gives the stored failure again and writes nothing.
			queries.length = 0;
			expect(await tight.capture(CREATED_AT, 4)).toMatchObject({
				status: "failed",
				failure: { kind: "export_no_database_space" },
			});
			expect(queries.filter((query) => /^insert/i.test(query))).toEqual([]);

			// A budget of exactly the size plus the bound is enough: only a larger sum refuses.
			const room = storage.sql.databaseSize;
			const exactStore = new SqlitePackedExportStore(
				storage,
				noBlobReads(),
				undefined,
				{ captureDatabaseBudgetBytes: room + bound },
			);
			await expect(exactStore.capture(LATER_AT, 5)).resolves.toMatchObject({
				status: "queued",
			});
			expect(storage.sql.databaseSize).toBeLessThanOrEqual(room + bound);
		});
	});

	it("gives the refusal as the failed state of the start and lists it for the owner", async () => {
		await withVault(async (storage) => {
			seedPrunedTexts(storage);
			const store = new SqlitePackedExportStore(
				storage,
				noBlobReads(),
				undefined,
				{ captureDatabaseBudgetBytes: storage.sql.databaseSize },
			);
			// A refused start reaches no archive storage, so the service gets none.
			const service = new PackedExportService(
				store,
				{} as unknown as PackedArchiveStore,
			);
			const failed = {
				epoch: storage.sql
					.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'epoch'")
					.one().value,
				created_at: CREATED_AT,
				status: "failed",
				size: null,
				failure: { kind: "export_no_database_space" },
			};

			// The scheduled start, which skips a busy vault, and the owner start give the same state.
			expect(await service.start(CREATED_AT, 2, true)).toEqual(failed);
			expect(await service.start(CREATED_AT, 3)).toEqual(failed);
			expect(await service.hasPending()).toBe(false);
			expect(await store.listResults()).toEqual([failed]);
		});
	});

	it.each([
		["export_no_database_space", false],
		["export_limit_exceeded", true],
	] as const)(
		"raises the attention of the owner list with %s after a refused capture",
		async (kind, oversized) => {
			await withVault(async (storage) => {
				seedPrunedTexts(storage);
				if (oversized) seedOversizedBlob(storage);
				const store = new SqlitePackedExportStore(
					storage,
					noBlobReads(),
					undefined,
					// The oversized vault has ample database room: only the archive limit refuses it.
					oversized
						? undefined
						: { captureDatabaseBudgetBytes: storage.sql.databaseSize },
				);
				const service = new PackedExportService(
					store,
					{} as unknown as PackedArchiveStore,
				);
				const now = Date.parse(CREATED_AT);

				expect(await service.start(CREATED_AT, now, true)).toMatchObject({
					status: "failed",
					failure: { kind },
				});

				const page = await service.listPage({ offset: 0, limit: 50 }, now + 1);
				expect(exportAttention(page, now + 1).last_failed).toEqual({
					created_at: CREATED_AT,
					failed_at: CREATED_AT,
					kind,
				});
				// Nothing stays pinned or copied, so retention and the next run are free.
				expect(exportRows(storage)).toEqual({
					packed_exports: 1,
					packed_export_files: 0,
					packed_export_chunks: 0,
					export_pins: 0,
				});
			});
		},
	);

	it("refuses before any copy a capture whose live content cannot fit the 2 GB archive and stores its failed row", async () => {
		await withVault(async (storage) => {
			seedPrunedTexts(storage);
			seedOversizedBlob(storage);
			const before = storage.sql.databaseSize;
			const queries: string[] = [];
			const store = new SqlitePackedExportStore(storage, noBlobReads(), {
				logQuery: (query) => {
					queries.push(query);
				},
			});

			expect(await store.capture(CREATED_AT, 2)).toMatchObject({
				status: "failed",
				failure: { kind: "export_limit_exceeded" },
				files: [],
			});

			expect(queries.filter((query) => /^insert/i.test(query))).toEqual([
				expect.stringMatching(/^insert into "packed_exports"/),
			]);
			expect(exportRows(storage)).toEqual({
				packed_exports: 1,
				packed_export_files: 0,
				packed_export_chunks: 0,
				export_pins: 0,
			});
			expect(storage.sql.databaseSize - before).toBeLessThanOrEqual(8192);
		});
	});
});
