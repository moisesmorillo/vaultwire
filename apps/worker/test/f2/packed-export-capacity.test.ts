import { env, runInDurableObject } from "cloudflare:test";
import type { BlobContentStore } from "@worker/application/blobs";
import {
	PackedExportDatabaseSpaceFailure,
	PackedExportLimitFailure,
} from "@worker/application/export";
import {
	packedExportCaptureBytes,
	SqlitePackedExportStore,
} from "@worker/infrastructure/sqlite/packed-exports";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import { describe, expect, it } from "vitest";

/** Identity time of each export of these tests. */
const CREATED_AT = "2026-01-01T00:00:00.000Z";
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
	const noteHead = () => 1;
	initializeVaultStorage(storage, () => "e".repeat(32), noteHead);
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

/** Count the rows of each export table. A refused capture must leave each count at zero. */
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
 * The bound depends only on the files and the manifest size, and each seeded vault has the same.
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

	it("refuses a capture that passes the budget, before any copy, and keeps the database as it was", async () => {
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

			await expect(tight.capture(CREATED_AT, 3)).rejects.toBeInstanceOf(
				PackedExportDatabaseSpaceFailure,
			);

			expect(queries.filter((query) => /^insert/i.test(query))).toEqual([]);
			expect(exportRows(storage)).toEqual({
				packed_exports: 0,
				packed_export_files: 0,
				packed_export_chunks: 0,
				export_pins: 0,
			});
			expect(storage.sql.databaseSize).toBe(before);

			// One more byte of budget is enough: the comparison refuses only above the budget.
			const exact = new SqlitePackedExportStore(
				storage,
				noBlobReads(),
				undefined,
				{ captureDatabaseBudgetBytes: before + bound },
			);
			await expect(exact.capture(CREATED_AT, 4)).resolves.toMatchObject({
				status: "queued",
			});
			expect(storage.sql.databaseSize).toBeLessThanOrEqual(before + bound);
		});
	});

	it("refuses before any copy a capture whose live content cannot fit the 2 GB archive", async () => {
		await withVault(async (storage) => {
			seedPrunedTexts(storage);
			// A blob row holds no bytes in the database. Its size alone passes the archive limit.
			storage.sql.exec(
				"INSERT INTO files (path, path_key, rev, seq, hash, size, kind, content, blob_hash, renamed_to, deleted, updated_at, origin) VALUES ('big.bin', 'big.bin', 1, 99, ?, 2000000000, 'blob', NULL, ?, NULL, 0, 1, 'test')",
				"b".repeat(64),
				"b".repeat(64),
			);
			storage.sql.exec(
				"UPDATE meta SET value = ? WHERE key = 'live_file_count'",
				String(PRUNED_FILES + 1),
			);
			const before = storage.sql.databaseSize;
			const queries: string[] = [];
			const store = new SqlitePackedExportStore(storage, noBlobReads(), {
				logQuery: (query) => {
					queries.push(query);
				},
			});

			await expect(store.capture(CREATED_AT, 2)).rejects.toBeInstanceOf(
				PackedExportLimitFailure,
			);

			expect(queries.filter((query) => /^insert/i.test(query))).toEqual([]);
			expect(exportRows(storage)).toEqual({
				packed_exports: 0,
				packed_export_files: 0,
				packed_export_chunks: 0,
				export_pins: 0,
			});
			expect(storage.sql.databaseSize).toBe(before);
		});
	});
});
