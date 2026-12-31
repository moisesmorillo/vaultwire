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

/** One seeded export row. `hour` gives its identity time and its start order. */
type ExportSeed = {
	hour: number;
	status: "complete" | "failed" | "queued";
	size?: number;
	/** Start time in milliseconds. Without it, each hour has its own start time. */
	startedAt?: number;
};

/** Identity time of the export of one hour of a synthetic day. */
function createdAt(hour: number): string {
	return `2026-11-07T${String(hour).padStart(2, "0")}:00:00.000Z`;
}

/** Insert one terminal or active export row without its source rows. */
function insertExport(storage: DurableObjectStorage, seed: ExportSeed): void {
	storage.sql.exec(
		`INSERT INTO packed_exports (id, epoch, created_at, head_seq, status, object_key, started_at,
			finished_at, size, upload_id, zip_state, manifest_size, completed_parts, error)
		VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, NULL, '', 0, '[]', ?)`,
		`export-${seed.hour}`,
		EPOCH,
		createdAt(seed.hour),
		seed.status,
		`backups/${EPOCH}/${createdAt(seed.hour)}.zip`,
		seed.startedAt ?? 1_000 + seed.hour,
		seed.status === "queued" ? null : 2_000 + seed.hour,
		seed.status === "complete" ? (seed.size ?? 10) : null,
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
	it("gives the completed exports of one page newest first, with the totals of each completed export", async () => {
		await withVault(async (store, storage) => {
			for (const seed of [
				{ hour: 1, status: "complete", size: 100 },
				{ hour: 2, status: "failed" },
				{ hour: 3, status: "complete", size: 20 },
				{ hour: 4, status: "complete", size: 3 },
				{ hour: 5, status: "queued" },
			] as const)
				insertExport(storage, seed);
			const first = await store.listResultPage({ offset: 0, limit: 2 });
			expect(first.completed.map((item) => item.created_at)).toEqual([
				createdAt(4),
				createdAt(3),
			]);
			expect(first.completed[0]).toEqual({
				epoch: EPOCH,
				created_at: createdAt(4),
				status: "complete",
				size: 3,
				failure: null,
			});
			expect(first.failed).toEqual([
				{
					epoch: EPOCH,
					created_at: createdAt(2),
					status: "failed",
					size: null,
					failure: { kind: "export_limit_exceeded" },
				},
			]);
			expect(first).toMatchObject({
				count: 3,
				bytes: 123,
				latest_created_at: createdAt(4),
			});
			const second = await store.listResultPage({ offset: 2, limit: 2 });
			expect(second.completed.map((item) => item.created_at)).toEqual([
				createdAt(1),
			]);
			// The totals and the failed exports do not depend on the page.
			expect(second).toMatchObject({
				count: 3,
				bytes: 123,
				latest_created_at: createdAt(4),
			});
			expect(second.failed).toEqual(first.failed);
			expect(
				(await store.listResultPage({ offset: 3, limit: 2 })).completed,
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
			const first = await store.listResultPage({ offset: 0, limit: 2 });
			const second = await store.listResultPage({ offset: 2, limit: 2 });
			// The id is the second key, so each export is on one page only.
			expect(first.completed.map((item) => item.created_at)).toEqual([
				createdAt(4),
				createdAt(3),
			]);
			expect(second.completed.map((item) => item.created_at)).toEqual([
				createdAt(2),
				createdAt(1),
			]);
			expect(first.latest_created_at).toBe(createdAt(4));
			expect(first.failed.map((item) => item.created_at)).toEqual([
				createdAt(6),
				createdAt(5),
			]);
		});
	});

	it("gives an empty page and zero totals when no export is complete", async () => {
		await withVault(async (store, storage) => {
			insertExport(storage, { hour: 1, status: "queued" });
			expect(await store.listResultPage({ offset: 0, limit: 50 })).toEqual({
				completed: [],
				failed: [],
				count: 0,
				bytes: 0,
				latest_created_at: null,
			});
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
