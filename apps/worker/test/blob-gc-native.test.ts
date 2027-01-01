import { BlobGcService } from "@worker/application/blob-gc";
import {
	BLOB_GC_MAX_COUNT,
	BLOB_GC_NIGHT_CAP,
	BLOB_GC_RETRY_LIMIT,
	BLOB_GC_UNKNOWN_WAIT_MS,
	SqliteBlobGcStore,
} from "@worker/infrastructure/sqlite/blob-gc";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import { dropAdmissionRoute } from "@worker/test-fixtures/admission";
import { seedCurrentFiles } from "@worker/test-fixtures/blob-gc";
import { dropTablesAfterSchema10 } from "@worker/test-fixtures/memory-schema";
import { withTextStore } from "@worker/test-fixtures/text-files";
import { describe, expect, it, vi } from "vitest";

/** The rollback guard members of a fake bucket that holds no guard. */
function noGuard() {
	return { readGuard: async () => null, writeGuard: async () => undefined };
}

describe("native blob-GC authority", () => {
	it("upgrades an exact schema-8 store without changing its epoch", async () => {
		await withTextStore(async ({ storage }) => {
			const epoch = storage.sql
				.exec("SELECT value FROM meta WHERE key='epoch'")
				.toArray()[0]?.value;
			dropAdmissionRoute(storage);
			dropTablesAfterSchema10(storage);
			storage.sql.exec("DROP TABLE blob_gc");
			storage.sql.exec("DELETE FROM meta WHERE key LIKE 'blob_gc_%'");
			storage.sql.exec("ALTER TABLE client_generations DROP COLUMN kind");
			storage.sql.exec("UPDATE meta SET value='8' WHERE key='schema_version'");

			initializeVaultStorage(
				storage,
				() => {
					throw new Error("schema upgrade must preserve the epoch");
				},
				() => {
					throw new Error("schema upgrade must preserve creation time");
				},
			);

			expect(
				storage.sql
					.exec("SELECT value FROM meta WHERE key='schema_version'")
					.toArray(),
			).toEqual([{ value: "24" }]);
			expect(
				storage.sql.exec("SELECT value FROM meta WHERE key='epoch'").toArray(),
			).toEqual([{ value: epoch }]);
			expect(
				storage.sql
					.exec("SELECT name FROM sqlite_master WHERE name='blob_gc'")
					.toArray(),
			).toEqual([{ name: "blob_gc" }]);
		});
	});
	it("rejects delayed inventory after another caller completes the run", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const repository = new SqliteBlobGcStore(storage);
			const candidate = { hash: "f".repeat(64), size: 23 };
			await repository.start();
			/** Release the delayed page after another caller completes its run. */
			let resolveDelayedPage: (page: {
				objects: (typeof candidate & { uploadedAt: number })[];
				cursor: string | null;
			}) => void = () => undefined;
			const delayedPage = new Promise<{
				objects: (typeof candidate & { uploadedAt: number })[];
				cursor: string | null;
			}>((resolve) => {
				resolveDelayedPage = resolve;
			});
			const delayedStore = {
				list: vi.fn(async () => delayedPage),
				delete: vi.fn(async () => undefined),
				...noGuard(),
			};
			const delayedRun = new BlobGcService(
				repository,
				delayedStore,
			).collectBatch();
			try {
				await vi.waitFor(() =>
					expect(delayedStore.list).toHaveBeenCalledOnce(),
				);
				const fastStore = {
					list: vi.fn(async () => ({
						objects: [{ ...candidate, uploadedAt: 0 }],
						cursor: null,
					})),
					delete: vi.fn(async () => undefined),
					...noGuard(),
					...noGuard(),
				};
				const fastService = new BlobGcService(repository, fastStore);
				await fastService.collectBatch();
				await fastService.collectBatch();
				await fastService.collectBatch();
				expect(await repository.status()).toMatchObject({
					phase: "idle",
					marked_count: 0,
				});

				resolveDelayedPage({
					objects: [{ ...candidate, uploadedAt: 0 }],
					cursor: null,
				});
				await delayedRun;
				expect(await repository.status()).toMatchObject({
					phase: "idle",
					marked_count: 0,
				});
			} finally {
				resolveDelayedPage({
					objects: [{ ...candidate, uploadedAt: 0 }],
					cursor: null,
				});
				await Promise.allSettled([delayedRun]);
			}
		});
	});

	it("rejects old inventory when a newer run reuses the initial cursor", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const repository = new SqliteBlobGcStore(storage);
			const candidate = { hash: "e".repeat(64), size: 29 };
			await repository.start();
			/** Release the old page after the newer run starts at the same cursor. */
			let resolveDelayedPage: (page: {
				objects: (typeof candidate & { uploadedAt: number })[];
				cursor: string | null;
			}) => void = () => undefined;
			const delayedPage = new Promise<{
				objects: (typeof candidate & { uploadedAt: number })[];
				cursor: string | null;
			}>((resolve) => {
				resolveDelayedPage = resolve;
			});
			const delayedStore = {
				list: vi.fn(async () => delayedPage),
				delete: vi.fn(async () => undefined),
				...noGuard(),
			};
			const delayedRun = new BlobGcService(
				repository,
				delayedStore,
			).collectBatch();
			try {
				await vi.waitFor(() =>
					expect(delayedStore.list).toHaveBeenCalledOnce(),
				);
				const fastStore = {
					list: vi.fn(async () => ({
						objects: [{ ...candidate, uploadedAt: 0 }],
						cursor: null,
					})),
					delete: vi.fn(async () => undefined),
					...noGuard(),
					...noGuard(),
				};
				const fastService = new BlobGcService(repository, fastStore);
				await fastService.collectBatch();
				await fastService.collectBatch();
				await fastService.collectBatch();
				await repository.start();
				expect(await repository.runState()).toMatchObject({
					phase: "marking",
					cursor: null,
				});

				resolveDelayedPage({
					objects: [{ ...candidate, uploadedAt: 0 }],
					cursor: null,
				});
				await delayedRun;
				expect(await repository.runState()).toMatchObject({
					phase: "marking",
					cursor: null,
				});
				expect(await repository.status()).toMatchObject({ marked_count: 0 });
			} finally {
				resolveDelayedPage({
					objects: [{ ...candidate, uploadedAt: 0 }],
					cursor: null,
				});
				await Promise.allSettled([delayedRun]);
			}
		});
	});

	it("protects retained revision references and marks only true orphans", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage);
			const retained = "a".repeat(64);
			const orphan = "b".repeat(64);
			storage.sql.exec(
				"INSERT INTO revisions(path,rev,hash,size,kind,blob_hash,deleted,origin,at) VALUES ('old.pdf',1,?,7,'blob',?,0,'fixture',1)",
				retained,
				retained,
			);

			expect(
				await gc.preview([
					{ hash: retained, size: 7 },
					{ hash: orphan, size: 11 },
				]),
			).toEqual({ count: 1, bytes: 11 });
			await gc.start();
			const state = await gc.runState();
			if (state.runId === null)
				throw new Error("GC start did not assign a run identity");
			await gc.recordInventoryFailure(state.runId, state.cursor);
			expect(await gc.status()).toMatchObject({
				failure: "blob_gc_unavailable",
			});
			await gc.markAndAdvance(
				state.runId,
				state.cursor,
				[
					{ hash: retained, size: 7 },
					{ hash: orphan, size: 11 },
				],
				null,
			);
			expect(await gc.status()).toMatchObject({ failure: null });

			expect(
				storage.sql.exec("SELECT hash, size FROM blob_gc").toArray(),
			).toEqual([{ hash: orphan, size: 11 }]);
		});
	});

	it("bounds duplicate revision and export reachability results to candidate hashes", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const hashes = ["1".repeat(64), "2".repeat(64)];
			storage.sql.exec(
				"INSERT INTO packed_exports(id,epoch,created_at,head_seq,status,object_key,started_at,zip_state,manifest_size,completed_parts) VALUES ('export-many','0123456789abcdef0123456789abcdef','2026-01-01T00:00:00.000Z',1,'uploading','backups/many.zip',1,'{}',0,'[]')",
			);
			for (let index = 0; index < 160; index += 1) {
				const hash = hashes[index % hashes.length];
				storage.sql.exec(
					"INSERT INTO revisions(path,rev,hash,size,kind,blob_hash,deleted,origin,at) VALUES (?,1,?,7,'blob',?,0,'fixture',1)",
					`retained-${index}.pdf`,
					hash,
					hash,
				);
				storage.sql.exec(
					"INSERT INTO packed_export_files(export_id,ordinal,path,rev,hash,size,source_type) VALUES ('export-many',?,?,1,?,7,'snapshot_blob')",
					index,
					`export-${index}.pdf`,
					hash,
				);
			}
			expect(
				storage.sql.exec("SELECT count(*) AS count FROM revisions").toArray(),
			).toEqual([{ count: 160 }]);
			expect(
				storage.sql
					.exec("SELECT count(*) AS count FROM packed_export_files")
					.toArray(),
			).toEqual([{ count: 160 }]);
			const bindingCounts: number[] = [];
			const revisionResultSizes: number[] = [];
			const exportResultSizes: number[] = [];
			const originalExec = storage.sql.exec.bind(storage.sql);
			vi.spyOn(storage.sql, "exec").mockImplementation((query, ...bindings) => {
				bindingCounts.push(bindings.length);
				const cursor = originalExec(query, ...bindings);
				const originalRaw = cursor.raw.bind(cursor);
				vi.spyOn(cursor, "raw").mockImplementation(() => {
					const rawResult = originalRaw();
					const rawCursor = rawResult as IterableIterator<unknown> & {
						/** Return raw rows so the test can measure result cardinality. */
						toArray(): unknown[];
					};
					const originalToArray = rawCursor.toArray.bind(rawCursor);
					vi.spyOn(rawCursor, "toArray").mockImplementation(() => {
						const rows = originalToArray();
						if (query.includes("revisions"))
							revisionResultSizes.push(rows.length);
						if (query.includes("packed_export_files"))
							exportResultSizes.push(rows.length);
						return rows;
					});
					return rawResult;
				});
				return cursor;
			});
			const gc = new SqliteBlobGcStore(storage);
			const candidates = hashes.map((hash) => ({ hash, size: 7 }));

			expect(await gc.preview(candidates)).toEqual({ count: 0, bytes: 0 });
			expect(revisionResultSizes).toEqual([candidates.length]);
			expect(exportResultSizes).toEqual([candidates.length]);
			expect(
				Math.max(...revisionResultSizes, ...exportResultSizes),
			).toBeLessThanOrEqual(candidates.length);
			expect(Math.max(...bindingCounts)).toBeLessThanOrEqual(100);
		});
	});

	it("keeps preview and mark reference queries within the 100-binding limit", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const bindingCounts: number[] = [];
			const originalExec = storage.sql.exec.bind(storage.sql);
			vi.spyOn(storage.sql, "exec").mockImplementation((query, ...bindings) => {
				bindingCounts.push(bindings.length);
				return originalExec(query, ...bindings);
			});
			const gc = new SqliteBlobGcStore(storage);
			const candidates = Array.from({ length: 100 }, (_, index) => ({
				hash: index.toString(16).padStart(64, "0"),
				size: index,
			}));

			expect(await gc.preview(candidates)).toEqual({
				count: 100,
				bytes: 4_950,
			});
			expect(bindingCounts.length).toBeGreaterThan(0);
			expect(Math.max(...bindingCounts)).toBeLessThanOrEqual(100);
			bindingCounts.length = 0;
			// The selection is each listed file, so the run needs the exact numbers of the owner.
			await gc.start({ count: 100, bytes: 4_950 });
			const state = await gc.runState();
			if (state.runId === null)
				throw new Error("GC start did not assign a run identity");

			expect(
				await gc.markAndAdvance(state.runId, state.cursor, candidates, null),
			).toBe(true);
			expect(bindingCounts.length).toBeGreaterThan(0);
			expect(Math.max(...bindingCounts)).toBeLessThanOrEqual(100);
			expect(
				storage.sql.exec("SELECT count(*) AS count FROM blob_gc").toArray(),
			).toEqual([{ count: 100 }]);
		});
	});

	it("keeps delete ownership durable until settlement and permits a settled retry", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const owner = "11111111-1111-4111-8111-111111111111";
			const retryOwner = "22222222-2222-4222-8222-222222222222";
			const candidate = { hash: "c".repeat(64), size: 19 };
			const gc = new SqliteBlobGcStore(storage);
			await gc.start();
			const runState = await gc.runState();
			if (runState.runId === null)
				throw new Error("GC start did not assign a run identity");
			expect(
				await gc.markAndAdvance(
					runState.runId,
					runState.cursor,
					[candidate],
					null,
				),
			).toBe(true);

			expect(await gc.claimDeleteBatch(owner)).toEqual([candidate]);
			const restarted = new SqliteBlobGcStore(storage);
			restarted.markInterruptedDeleteUnknown();
			expect(await restarted.claimDeleteBatch(retryOwner)).toBeNull();
			expect(await restarted.status()).toMatchObject({
				phase: "deleting",
				delete_state: "unknown",
				marked_count: 1,
			});

			await restarted.recordFailure(owner);
			expect(await restarted.status()).toMatchObject({
				delete_state: "idle",
				failure: "blob_gc_unavailable",
				marked_count: 1,
			});
			expect(await restarted.claimDeleteBatch(retryOwner)).toEqual([candidate]);
			await restarted.clear([candidate], retryOwner);
			expect(await restarted.status()).toMatchObject({
				delete_state: "idle",
				failure: null,
				marked_count: 0,
			});
			expect(await restarted.claimDeleteBatch(owner)).toEqual([]);
			await restarted.finish(owner);
			expect(await restarted.status()).toMatchObject({
				phase: "idle",
				delete_state: "idle",
				marked_count: 0,
			});
			expect(await restarted.runState()).toMatchObject({
				runId: null,
				phase: "idle",
			});
		});
	});

	it("protects active packed-export blob sources that are absent from blob_refs", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage);
			const source = "c".repeat(64);
			storage.sql.exec(
				"INSERT INTO packed_exports(id,epoch,created_at,head_seq,status,object_key,started_at,zip_state,manifest_size,completed_parts) VALUES ('export-1','0123456789abcdef0123456789abcdef','2026-01-01T00:00:00.000Z',1,'uploading','backups/test.zip',1,'{}',0,'[]')",
			);
			storage.sql.exec(
				"INSERT INTO packed_export_files(export_id,ordinal,path,rev,hash,size,source_type) VALUES ('export-1',0,'file.pdf',1,?,19,'snapshot_blob')",
				source,
			);

			expect(await gc.preview([{ hash: source, size: 19 }])).toEqual({
				count: 0,
				bytes: 0,
			});
		});
	});

	it("changes the publication generation when marks are added and cleared", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage);
			const candidate = { hash: "d".repeat(64), size: 23 };

			expect(
				storage.sql
					.exec("SELECT value FROM meta WHERE key='blob_gc_generation'")
					.toArray(),
			).toEqual([{ value: "0" }]);
			await gc.start();
			const run = await gc.runState();
			if (run.runId === null)
				throw new Error("GC start did not assign a run identity");
			expect(
				await gc.markAndAdvance(
					run.runId,
					run.cursor,
					[candidate],
					"next-page",
				),
			).toBe(true);
			expect(
				await gc.markAndAdvance(run.runId, "next-page", [candidate], null),
			).toBe(true);
			expect(
				storage.sql.exec("SELECT hash, size FROM blob_gc").toArray(),
			).toEqual([candidate]);
			expect(
				storage.sql
					.exec("SELECT value FROM meta WHERE key='blob_gc_generation'")
					.toArray(),
			).toEqual([{ value: "1" }]);
			const owner = "33333333-3333-4333-8333-333333333333";
			expect(await gc.claimDeleteBatch(owner)).toEqual([candidate]);
			await gc.clear([candidate], owner);
			expect(
				storage.sql
					.exec("SELECT value FROM meta WHERE key='blob_gc_generation'")
					.toArray(),
			).toEqual([{ value: "2" }]);
		});
	});

	it("records no cleanup fact before a cleanup, and writes no row for a read", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage);
			expect(await gc.cleanup(false)).toMatchObject({ run: null, last: null });
			expect(
				storage.sql
					.exec("SELECT key FROM meta WHERE key='blob_gc_cleanup_v1'")
					.toArray(),
			).toEqual([]);
		});
	});

	it("counts the files that a run removed and keeps the totals of the last cleanup", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			let now = 1_000;
			const gc = new SqliteBlobGcStore(storage, () => now);
			const first = { hash: "1".repeat(64), size: 30 };
			const second = { hash: "2".repeat(64), size: 12 };
			await gc.start();
			expect((await gc.cleanup(false)).run).toEqual({
				freed_count: 0,
				freed_bytes: 0,
			});
			const run = await gc.runState();
			if (run.runId === null)
				throw new Error("GC start did not assign a run identity");
			await gc.markAndAdvance(run.runId, run.cursor, [first, second], null);
			const owner = "44444444-4444-4444-8444-444444444444";
			await gc.claimDeleteBatch(owner);
			await gc.clear([first], owner);
			expect((await gc.cleanup(false)).run).toEqual({
				freed_count: 1,
				freed_bytes: 30,
			});
			expect(await gc.status()).toMatchObject({ marked_count: 1 });
			await gc.claimDeleteBatch(owner);
			// A second clear of the first file counts nothing: its mark is gone.
			await gc.clear([first, second], owner);
			await gc.claimDeleteBatch(owner);
			now = 9_000;
			await gc.finish(owner);
			expect(await gc.cleanup(false)).toMatchObject({
				run: null,
				last: {
					finished_at: 9_000,
					freed_count: 2,
					freed_bytes: 42,
				},
			});
		});
	});

	it("does not count a failed removal as freed", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 5);
			const candidate = { hash: "3".repeat(64), size: 8 };
			await gc.start();
			const run = await gc.runState();
			if (run.runId === null)
				throw new Error("GC start did not assign a run identity");
			await gc.markAndAdvance(run.runId, run.cursor, [candidate], null);
			const owner = "44444444-4444-4444-8444-444444444444";
			await gc.claimDeleteBatch(owner);
			await gc.recordFailure(owner);
			expect((await gc.cleanup(false)).run).toEqual({
				freed_count: 0,
				freed_bytes: 0,
			});
		});
	});

	it("reads undecodable cleanup facts as absent", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			storage.sql.exec(
				"INSERT INTO meta(key,value) VALUES ('blob_gc_cleanup_v1','{\"last\":{\"finished_at\":1}')",
			);
			const gc = new SqliteBlobGcStore(storage, () => 0);
			expect(await gc.cleanup(false)).toMatchObject({ run: null, last: null });
			expect(await gc.status()).toMatchObject({ phase: "idle" });
		});
	});

	/** Mark `candidates` in an active run and remove them, through the last step of the run. */
	async function freeAll(
		gc: SqliteBlobGcStore,
		candidates: readonly { hash: string; size: number }[],
	): Promise<void> {
		const run = await gc.runState();
		expect(
			await gc.markAndAdvance(run.runId ?? "", null, candidates, null),
		).toBe(true);
		if (candidates.length > 0) {
			const owner = crypto.randomUUID();
			await gc.claimDeleteBatch(owner);
			await gc.clear(candidates, owner);
		}
		const last = crypto.randomUUID();
		expect(await gc.claimDeleteBatch(last)).toEqual([]);
		await gc.finish(last);
	}

	it("plans the first automatic cleanup and starts nothing when no time is stored", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 0);
			expect(await gc.startAutomatic(5_000, 9_000)).toBe(false);
			expect(await gc.status()).toMatchObject({ phase: "idle" });
			expect((await gc.cleanup(true)).automatic).toEqual({
				enabled: true,
				confirmed: true,
				next_at: 9_000,
			});
			// Before the planned time nothing starts and the plan stays.
			expect(await gc.startAutomatic(8_999, 20_000)).toBe(false);
			expect((await gc.cleanup(true)).automatic.next_at).toBe(9_000);
		});
	});

	it("starts the automatic cleanup at its planned time, and not over an active run", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 0);
			await gc.startAutomatic(0, 9_000);
			expect(await gc.startAutomatic(9_000, 20_000)).toBe(true);
			expect(await gc.status()).toMatchObject({ phase: "marking" });
			expect((await gc.cleanup(true)).automatic.next_at).toBe(20_000);
			const run = (await gc.runState()).runId;
			// The next planned time comes while the run is active: no second run starts.
			expect(await gc.startAutomatic(20_000, 30_000)).toBe(false);
			expect((await gc.runState()).runId).toBe(run);
			expect((await gc.cleanup(true)).automatic.next_at).toBe(30_000);
		});
	});

	it("removes the plan while the automatic cleanup is off, and reports none", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 0);
			await gc.startAutomatic(0, 9_000);
			expect((await gc.cleanup(false)).automatic).toEqual({
				enabled: false,
				confirmed: true,
				next_at: null,
			});
			await gc.stopAutomatic();
			// After the switch comes on again, the first call only plans.
			expect(await gc.startAutomatic(50_000, 60_000)).toBe(false);
			expect(await gc.status()).toMatchObject({ phase: "idle" });
		});
	});

	it("keeps the last cleanup when an automatic run removed nothing", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			let now = 1_000;
			const gc = new SqliteBlobGcStore(storage, () => now);
			await gc.start();
			await freeAll(gc, [{ hash: "4".repeat(64), size: 30 }]);
			const last = { finished_at: 1_000, freed_count: 1, freed_bytes: 30 };
			expect((await gc.cleanup(true)).last).toEqual(last);

			now = 2_000;
			await gc.startAutomatic(0, 1_500);
			// The first automatic run only reports.
			expect(await gc.startAutomatic(2_000, 9_000)).toBe(true);
			await gc.markAndAdvance(
				(await gc.runState()).runId ?? "",
				null,
				[],
				null,
			);
			expect(await gc.status()).toMatchObject({ phase: "idle" });
			expect((await gc.cleanup(true)).last).toEqual(last);
			expect(await gc.startAutomatic(9_000, 19_000)).toBe(true);
			await freeAll(gc, []);
			expect(await gc.status()).toMatchObject({ phase: "idle" });
			expect((await gc.cleanup(true)).last).toEqual(last);

			// An automatic run that removed a file, and an empty run of the owner, are recorded.
			now = 3_000;
			expect(await gc.startAutomatic(19_000, 29_000)).toBe(true);
			await freeAll(gc, [{ hash: "5".repeat(64), size: 7 }]);
			expect((await gc.cleanup(true)).last).toEqual({
				finished_at: 3_000,
				freed_count: 1,
				freed_bytes: 7,
			});
			now = 4_000;
			await gc.start();
			await freeAll(gc, []);
			expect((await gc.cleanup(true)).last).toEqual({
				finished_at: 4_000,
				freed_count: 0,
				freed_bytes: 0,
			});
		});
	});

	it("waits longer after each failed step and stops its tries at the limit", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			let now = 0;
			const gc = new SqliteBlobGcStore(storage, () => now);
			expect(await gc.retry()).toBeNull();
			await gc.start();
			const run = (await gc.runState()).runId ?? "";
			const waits: (number | null)[] = [];
			for (let failure = 1; failure <= BLOB_GC_RETRY_LIMIT; failure += 1) {
				await gc.recordInventoryFailure(run, null);
				const retry = await gc.retry();
				expect(retry?.failures).toBe(failure);
				waits.push(retry?.next_at ?? null);
			}
			const minute = 60_000;
			expect(waits).toEqual([
				minute,
				2 * minute,
				4 * minute,
				8 * minute,
				16 * minute,
				32 * minute,
				60 * minute,
				null,
			]);
			expect((await gc.cleanup(false)).retry).toEqual({
				failures: BLOB_GC_RETRY_LIMIT,
				next_at: null,
			});
			// A step that succeeds ends the count.
			now = 5;
			expect(await gc.markAndAdvance(run, null, [], null)).toBe(true);
			expect(await gc.retry()).toBeNull();
			// A failed delete step counts too.
			await gc.recordFailure();
			expect(await gc.retry()).toEqual({ failures: 1, next_at: 5 + minute });
		});
	});

	it("ends a run by itself when a restart finds a delete claim and no mark", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 7_000);
			await gc.start();
			const run = (await gc.runState()).runId ?? "";
			await gc.markAndAdvance(run, null, [], null);
			// The claim was taken with no mark, so no delete request went to the bucket.
			expect(await gc.claimDeleteBatch(crypto.randomUUID())).toEqual([]);
			new SqliteBlobGcStore(
				storage,
				() => 7_000,
			).markInterruptedDeleteUnknown();
			expect(await gc.status()).toMatchObject({
				phase: "idle",
				delete_state: "idle",
			});
			expect(await gc.cleanup(false)).toMatchObject({
				run: null,
				stopped: null,
				last: { finished_at: 7_000, freed_count: 0, freed_bytes: 0 },
			});
		});
	});

	it("keeps an unknown delete with marks until the owner continues after the wait", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			let now = 10_000;
			const gc = new SqliteBlobGcStore(storage, () => now);
			const candidate = { hash: "6".repeat(64), size: 9 };
			await gc.start();
			const run = (await gc.runState()).runId ?? "";
			await gc.markAndAdvance(run, null, [candidate], null);
			expect(await gc.claimDeleteBatch(crypto.randomUUID())).toEqual([
				candidate,
			]);
			gc.markInterruptedDeleteUnknown();
			expect(await gc.status()).toMatchObject({
				phase: "deleting",
				delete_state: "unknown",
				marked_count: 1,
			});
			const continueAt = 10_000 + BLOB_GC_UNKNOWN_WAIT_MS;
			expect((await gc.cleanup(false)).stopped).toEqual({
				continue_at: continueAt,
			});
			// A later restart keeps the first time.
			now = 20_000;
			gc.markInterruptedDeleteUnknown();
			expect((await gc.cleanup(false)).stopped).toEqual({
				continue_at: continueAt,
			});
			// Before the wait, nothing releases the claim.
			now = continueAt - 1;
			expect(await gc.releaseUnknownClaim(now)).toBe(false);
			expect(await gc.claimDeleteBatch(crypto.randomUUID())).toBeNull();
			// After the wait, the request of the owner releases it. The mark stays for the delete.
			now = continueAt;
			expect(await gc.releaseUnknownClaim(now)).toBe(true);
			expect(await gc.status()).toMatchObject({
				phase: "deleting",
				delete_state: "idle",
				marked_count: 1,
			});
			expect((await gc.cleanup(false)).stopped).toBeNull();
			const owner = crypto.randomUUID();
			expect(await gc.claimDeleteBatch(owner)).toEqual([candidate]);
			// An open delete that is not unknown is never released.
			expect(
				await gc.releaseUnknownClaim(now + 10 * BLOB_GC_UNKNOWN_WAIT_MS),
			).toBe(false);
		});
	});

	it("releases no claim when the control row does not decode", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 0);
			const candidate = { hash: "7".repeat(64), size: 9 };
			await gc.start();
			const run = (await gc.runState()).runId ?? "";
			await gc.markAndAdvance(run, null, [candidate], null);
			await gc.claimDeleteBatch(crypto.randomUUID());
			gc.markInterruptedDeleteUnknown();
			storage.sql.exec(
				"UPDATE meta SET value = '{\"next_at\":1' WHERE key = 'blob_gc_control_v1'",
			);
			expect(await gc.releaseUnknownClaim(Number.MAX_SAFE_INTEGER)).toBe(false);
			expect((await gc.cleanup(true)).stopped).toEqual({ continue_at: null });
			expect(await gc.startAutomatic(Number.MAX_SAFE_INTEGER, 5)).toBe(false);
		});
	});

	it("shows no run while the phase is idle, also when a stored run remains", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			storage.sql.exec(
				"INSERT INTO meta(key,value) VALUES ('blob_gc_cleanup_v1',?)",
				JSON.stringify({
					run: { freed_count: 3, freed_bytes: 9 },
					last: null,
				}),
			);
			expect(
				(await new SqliteBlobGcStore(storage).cleanup(false)).run,
			).toBeNull();
		});
	});
	/**
	 * Mark `candidates` in a new run and bring the run to the delete phase. Each candidate has no
	 * reference when the run marks it.
	 */
	async function markAll(
		gc: SqliteBlobGcStore,
		candidates: readonly { hash: string; size: number }[],
	): Promise<void> {
		// The exact numbers of the selection, as the owner confirms them on the screen.
		await gc.start({
			count: candidates.length,
			bytes: candidates.reduce((sum, { size }) => sum + size, 0),
		});
		const run = (await gc.runState()).runId ?? "";
		expect(await gc.markAndAdvance(run, null, candidates, null)).toBe(true);
	}

	/** Read the marked hashes in their order. */
	function marks(storage: DurableObjectStorage): unknown[] {
		return storage.sql
			.exec("SELECT hash FROM blob_gc ORDER BY hash")
			.toArray()
			.map(({ hash }) => hash);
	}

	/** Read the publication generation. */
	function generation(storage: DurableObjectStorage): unknown {
		return storage.sql
			.exec("SELECT value FROM meta WHERE key='blob_gc_generation'")
			.toArray()[0]?.value;
	}

	it("checks each mark again at delete time and removes no object that a file, a kept version or a backup in progress uses", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage);
			const live = { hash: "1".repeat(64), size: 3 };
			const version = { hash: "2".repeat(64), size: 5 };
			const exported = { hash: "3".repeat(64), size: 7 };
			const unused = { hash: "4".repeat(64), size: 11 };
			await markAll(gc, [live, version, exported, unused]);
			expect(generation(storage)).toBe("1");
			// A reference comes after the mark, on a path that the publication fence does not see:
			// a database of another time, or a change that is not a publication.
			storage.sql.exec(
				"INSERT INTO files(path,path_key,rev,seq,hash,size,kind,content,blob_hash,deleted,updated_at,origin) VALUES ('a.pdf','a.pdf',1,1,?,3,'blob',NULL,?,0,1,'fixture')",
				live.hash,
				live.hash,
			);
			storage.sql.exec(
				"INSERT INTO revisions(path,rev,hash,size,kind,blob_hash,deleted,origin,at) VALUES ('old.pdf',1,?,5,'blob',?,0,'fixture',1)",
				version.hash,
				version.hash,
			);
			storage.sql.exec(
				"INSERT INTO packed_exports(id,epoch,created_at,head_seq,status,object_key,started_at,zip_state,manifest_size,completed_parts) VALUES ('export-1','0123456789abcdef0123456789abcdef','2026-01-01T00:00:00.000Z',1,'queued','backups/test.zip',1,'{}',0,'[]')",
			);
			storage.sql.exec(
				"INSERT INTO packed_export_files(export_id,ordinal,path,rev,hash,size,source_type) VALUES ('export-1',0,'file.pdf',1,?,7,'revision_blob')",
				exported.hash,
			);

			const owner = crypto.randomUUID();
			// Only the object without a reference goes to the bucket delete.
			expect(await gc.claimDeleteBatch(owner)).toEqual([unused]);
			// The marks of the used objects left in the transaction of the claim.
			expect(marks(storage)).toEqual([unused.hash]);
			expect(generation(storage)).toBe("2");
			await gc.clear([unused], owner);
			expect((await gc.cleanup(false)).run).toEqual({
				freed_count: 1,
				freed_bytes: 11,
			});
		});
	});

	it("takes no delete claim for a batch in which each marked object is in use, and continues with the next marks", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage);
			// More marks than one batch: the first batch of 96 is in use, the rest is not.
			const candidates = Array.from({ length: 98 }, (_, index) => ({
				hash: index.toString(16).padStart(64, "0"),
				size: 1,
			}));
			await markAll(gc, candidates);
			for (const { hash } of candidates.slice(0, 96))
				storage.sql.exec(
					"INSERT INTO revisions(path,rev,hash,size,kind,blob_hash,deleted,origin,at) VALUES (?,1,?,1,'blob',?,0,'fixture',1)",
					`${hash}.pdf`,
					hash,
					hash,
				);

			// No object of this batch can go: no claim, no delete request, and the run goes on.
			expect(await gc.claimDeleteBatch(crypto.randomUUID())).toBeNull();
			expect(await gc.status()).toMatchObject({
				phase: "deleting",
				delete_state: "idle",
				marked_count: 2,
				failure: null,
			});
			expect(await gc.claimDeleteBatch(crypto.randomUUID())).toEqual(
				candidates.slice(96),
			);
		});
	});

	it("ends the run without a delete request when each mark of the last batch is in use", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 9_000);
			const used = { hash: "5".repeat(64), size: 13 };
			await markAll(gc, [used]);
			storage.sql.exec(
				"INSERT INTO revisions(path,rev,hash,size,kind,blob_hash,deleted,origin,at) VALUES ('old.pdf',1,?,13,'blob',?,0,'fixture',1)",
				used.hash,
				used.hash,
			);
			const owner = crypto.randomUUID();
			// No mark stays, so the claim is the one of an empty batch and the run can finish.
			expect(await gc.claimDeleteBatch(owner)).toEqual([]);
			await gc.finish(owner);
			expect(await gc.cleanup(false)).toMatchObject({
				run: null,
				last: { finished_at: 9_000, freed_count: 0, freed_bytes: 0 },
			});
		});
	});

	it("checks the use of an object by its content and not by its path: memory root, service folder and a deleted file", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage);
			const memory = { hash: "6".repeat(64), size: 3 };
			const service = { hash: "7".repeat(64), size: 5 };
			const deleted = { hash: "8".repeat(64), size: 7 };
			let seq = 0;
			for (const [path, { hash, size }, gone] of [
				["Agents/Memory/general/figure.png", memory, 0],
				[".obsidian/plugins/vaultwire/data.bin", service, 0],
				["gone.pdf", deleted, 1],
			] as const) {
				seq += 1;
				storage.sql.exec(
					"INSERT INTO files(path,path_key,rev,seq,hash,size,kind,content,blob_hash,deleted,updated_at,origin) VALUES (?,?,1,?,?,?,'blob',NULL,?,?,1,'fixture')",
					path,
					path.toLowerCase(),
					seq,
					hash,
					size,
					hash,
					gone,
				);
			}
			// Only the object of the deleted file with no kept version is free.
			expect(await gc.preview([memory, service, deleted])).toEqual({
				count: 1,
				bytes: 7,
			});
			await markAll(gc, [memory, service, deleted]);
			expect(marks(storage)).toEqual([deleted.hash]);
		});
	});
	/** Make `count` candidates with different hashes and a size of 2 bytes each. */
	function candidatesOf(count: number): { hash: string; size: number }[] {
		return Array.from({ length: count }, (_, index) => ({
			hash: index.toString(16).padStart(64, "a"),
			size: 2,
		}));
	}

	/** Read the contents that the service never accepts again. */
	function held(storage: DurableObjectStorage): unknown[] {
		return storage.sql
			.exec(
				"SELECT key FROM meta WHERE key >= 'blob_gc_held:' AND key < 'blob_gc_held;' ORDER BY key",
			)
			.toArray()
			.map(({ key }) => String(key).slice("blob_gc_held:".length));
	}

	it("holds the content of a rejected delete for all time, also after a retry removed it", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage);
			const late = { hash: "9".repeat(64), size: 4 };
			const clean = { hash: "a".repeat(64), size: 6 };
			await markAll(gc, [late, clean]);
			const first = crypto.randomUUID();
			expect(await gc.claimDeleteBatch(first)).toEqual([late, clean]);
			// The bucket rejected the request for `late`. Its result is not known.
			await gc.recordFailure(first, [late]);
			expect(held(storage)).toEqual([late.hash]);
			expect((await gc.cleanup(false)).held_count).toBe(1);
			// The retry removes both, and the hold of `late` stays.
			const second = crypto.randomUUID();
			expect(await gc.claimDeleteBatch(second)).toEqual([late, clean]);
			await gc.clear([late, clean], second);
			expect(marks(storage)).toEqual([]);
			expect(held(storage)).toEqual([late.hash]);
		});
	});

	it("holds each marked content when a restart finds an open delete claim, and keeps the hold after the owner continues", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			let now = 1_000;
			const gc = new SqliteBlobGcStore(storage, () => now);
			const stalled = { hash: "b".repeat(64), size: 4 };
			await markAll(gc, [stalled]);
			await gc.claimDeleteBatch(crypto.randomUUID());
			gc.markInterruptedDeleteUnknown();
			expect(held(storage)).toEqual([stalled.hash]);
			now += BLOB_GC_UNKNOWN_WAIT_MS;
			expect(await gc.releaseUnknownClaim(now)).toBe(true);
			const retry = crypto.randomUUID();
			expect(await gc.claimDeleteBatch(retry)).toEqual([stalled]);
			await gc.clear([stalled], retry);
			const last = crypto.randomUUID();
			expect(await gc.claimDeleteBatch(last)).toEqual([]);
			await gc.finish(last);
			expect(await gc.status()).toMatchObject({ phase: "idle" });
			// The run ended, and a late first request can still arrive: the hold stays.
			expect(held(storage)).toEqual([stalled.hash]);
			expect((await gc.cleanup(false)).held_count).toBe(1);
		});
	});

	it("ends an automatic run at the next step when the switch goes off, and keeps a run of the owner", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 0);
			const candidate = { hash: "c".repeat(64), size: 4 };
			// The first automatic run only reports, so the second one is a run that deletes.
			await gc.startAutomatic(0, 10);
			expect(await gc.startAutomatic(10, 20)).toBe(true);
			await gc.markAndAdvance(
				(await gc.runState()).runId ?? "",
				null,
				[],
				null,
			);
			expect(await gc.startAutomatic(20, 30)).toBe(true);
			const run = (await gc.runState()).runId ?? "";
			await gc.markAndAdvance(run, null, [candidate], null);
			expect(await gc.status()).toMatchObject({
				phase: "deleting",
				marked_count: 1,
			});
			const before = generation(storage);
			await gc.stopAutomatic();
			expect(await gc.status()).toMatchObject({
				phase: "idle",
				marked_count: 0,
				delete_state: "idle",
			});
			expect(generation(storage)).not.toBe(before);
			expect((await gc.cleanup(false)).automatic.next_at).toBeNull();

			// A run that the owner started does not depend on the switch.
			await markAll(gc, [candidate]);
			await gc.stopAutomatic();
			expect(await gc.status()).toMatchObject({
				phase: "deleting",
				marked_count: 1,
			});
		});
	});

	it("keeps an open delete claim when the switch goes off", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 0);
			await gc.startAutomatic(0, 10);
			await gc.startAutomatic(10, 20);
			await gc.markAndAdvance(
				(await gc.runState()).runId ?? "",
				null,
				[],
				null,
			);
			await gc.startAutomatic(20, 30);
			const candidate = { hash: "d".repeat(64), size: 4 };
			await gc.markAndAdvance(
				(await gc.runState()).runId ?? "",
				null,
				[candidate],
				null,
			);
			await gc.claimDeleteBatch(crypto.randomUUID());
			await gc.stopAutomatic();
			// The delete request is open: the mark and the claim stay until it settles.
			expect(await gc.status()).toMatchObject({
				phase: "deleting",
				delete_state: "active",
				marked_count: 1,
			});
		});
	});

	it("only reports in the first automatic run after the switch came on, and removes nothing", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 7_000);
			const candidates = candidatesOf(3);
			await gc.startAutomatic(0, 10);
			expect((await gc.cleanup(true)).report).toBeNull();
			expect(await gc.startAutomatic(10, 20)).toBe(true);
			const run = (await gc.runState()).runId ?? "";
			const before = generation(storage);
			await gc.markAndAdvance(run, null, candidates.slice(0, 2), "next", 40);
			// A report run writes no mark, so it refuses no upload.
			expect(marks(storage)).toEqual([]);
			await gc.markAndAdvance(run, "next", candidates.slice(2), null, 10);
			expect(await gc.status()).toMatchObject({
				phase: "idle",
				marked_count: 0,
			});
			expect(generation(storage)).toBe(before);
			expect((await gc.cleanup(true)).report).toEqual({
				at: 7_000,
				count: 3,
				bytes: 6,
				listed: 50,
			});
			// The next night removes.
			expect(await gc.startAutomatic(20, 30)).toBe(true);
			await gc.markAndAdvance(
				(await gc.runState()).runId ?? "",
				null,
				candidates,
				null,
				50,
			);
			expect(await gc.status()).toMatchObject({
				phase: "deleting",
				marked_count: 3,
			});
			// After the switch was off, the first run reports again.
			await gc.stopAutomatic();
			expect((await gc.cleanup(true)).report).toBeNull();
			await gc.startAutomatic(40, 50);
			expect(await gc.startAutomatic(50, 60)).toBe(true);
			await gc.markAndAdvance(
				(await gc.runState()).runId ?? "",
				null,
				candidates,
				null,
				50,
			);
			expect(await gc.status()).toMatchObject({ phase: "idle" });
		});
	});

	/** Bring the automatic cleanup past its report run, then start the run that deletes. */
	async function startDeletingNight(gc: SqliteBlobGcStore): Promise<string> {
		await gc.startAutomatic(0, 10);
		await gc.startAutomatic(10, 20);
		await gc.markAndAdvance((await gc.runState()).runId ?? "", null, [], null);
		expect(await gc.startAutomatic(20, 30)).toBe(true);
		return (await gc.runState()).runId ?? "";
	}

	it("refuses an automatic run that selects more than a fifth of the listed files or more than the count limit", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 10);
			const gc = new SqliteBlobGcStore(storage, () => 5_000);
			// 26 of 100 listed files: more than 25 and more than 20 percent.
			let run = await startDeletingNight(gc);
			await gc.markAndAdvance(run, null, candidatesOf(26), null, 100);
			expect(await gc.status()).toMatchObject({
				phase: "idle",
				marked_count: 0,
			});
			expect((await gc.cleanup(true)).refusal).toEqual({
				kind: "too_many",
				at: 5_000,
				count: 26,
				listed: 100,
			});
			// 25 of 100 is at the floor, and 20 of 100 is at the fraction: both run.
			expect(await gc.startAutomatic(30, 40)).toBe(true);
			run = (await gc.runState()).runId ?? "";
			await gc.markAndAdvance(run, null, candidatesOf(25), null, 100);
			expect(await gc.status()).toMatchObject({
				phase: "deleting",
				marked_count: 25,
			});
			// A new run removes the record of the earlier refusal.
			expect((await gc.cleanup(true)).refusal).toBeNull();
		});
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 100);
			const gc = new SqliteBlobGcStore(storage, () => 5_000);
			const run = await startDeletingNight(gc);
			// Below 20 percent and above the count limit.
			await gc.markAndAdvance(
				run,
				null,
				candidatesOf(BLOB_GC_MAX_COUNT + 1),
				null,
				10_000,
			);
			expect((await gc.cleanup(true)).refusal).toMatchObject({
				kind: "too_many",
				count: BLOB_GC_MAX_COUNT + 1,
			});
			expect(marks(storage)).toEqual([]);
		});
	});

	it("removes at most the night limit in one automatic run", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 100);
			const gc = new SqliteBlobGcStore(storage, () => 5_000);
			const run = await startDeletingNight(gc);
			const candidates = candidatesOf(BLOB_GC_NIGHT_CAP + 30);
			await gc.markAndAdvance(run, null, candidates.slice(0, 150), "p2", 2_000);
			await gc.markAndAdvance(run, "p2", candidates.slice(150), null, 2_000);
			expect(await gc.status()).toMatchObject({
				phase: "deleting",
				marked_count: BLOB_GC_NIGHT_CAP,
			});
		});
	});

	it("lets the owner remove more than the limit only with the exact numbers of the selection", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 10);
			const gc = new SqliteBlobGcStore(storage, () => 5_000);
			const candidates = candidatesOf(40);
			/** Start a run of the owner with `confirm` and select the 40 files of 100. */
			const run = async (confirm?: { count: number; bytes: number }) => {
				await gc.start(confirm);
				await gc.markAndAdvance(
					(await gc.runState()).runId ?? "",
					null,
					candidates,
					null,
					100,
				);
				return gc.status();
			};
			// Without numbers, and with numbers of another selection, the run ends.
			for (const confirm of [
				undefined,
				{ count: 39, bytes: 80 },
				{ count: 40, bytes: 81 },
			]) {
				expect(await run(confirm)).toMatchObject({
					phase: "idle",
					marked_count: 0,
				});
				expect((await gc.cleanup(false)).refusal).toMatchObject({
					kind: "too_many",
					count: 40,
					listed: 100,
				});
				// A refused run is not a cleanup.
				expect((await gc.cleanup(false)).last).toBeNull();
			}
			expect(await run({ count: 40, bytes: 80 })).toMatchObject({
				phase: "deleting",
				marked_count: 40,
			});
			expect((await gc.cleanup(false)).refusal).toBeNull();
		});
	});

	it("refuses each run when the vault has no file, or almost none, and the storage has files", async () => {
		await withTextStore(async ({ storage }) => {
			const gc = new SqliteBlobGcStore(storage, () => 5_000);
			const candidates = candidatesOf(3);
			// No current file and 3 listed: also the exact numbers of the owner do not help.
			await gc.start({ count: 3, bytes: 6 });
			await gc.markAndAdvance(
				(await gc.runState()).runId ?? "",
				null,
				candidates,
				null,
			);
			expect(await gc.status()).toMatchObject({
				phase: "idle",
				marked_count: 0,
			});
			expect((await gc.cleanup(false)).refusal).toEqual({
				kind: "few_files",
				at: 5_000,
				count: 3,
				listed: 3,
			});
			// 2 current files and 201 listed: fewer than 1 file for each 100.
			seedCurrentFiles(storage, 2);
			await gc.start();
			await gc.markAndAdvance(
				(await gc.runState()).runId ?? "",
				null,
				candidates,
				null,
				201,
			);
			expect((await gc.cleanup(false)).refusal).toMatchObject({
				kind: "few_files",
				listed: 201,
			});
			// 2 current files and 200 listed run.
			await gc.start();
			await gc.markAndAdvance(
				(await gc.runState()).runId ?? "",
				null,
				candidates,
				null,
				200,
			);
			expect(await gc.status()).toMatchObject({
				phase: "deleting",
				marked_count: 3,
			});
		});
	});

	it("ends a run and refuses the next ones while the database is older than the one of an earlier cleanup", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 5_000);
			const position = await gc.position();
			expect(position).toEqual({
				epoch: storage.sql
					.exec("SELECT value FROM meta WHERE key='epoch'")
					.toArray()[0]?.value,
				headSeq: Number(
					storage.sql
						.exec("SELECT value FROM meta WHERE key='head_seq'")
						.toArray()[0]?.value,
				),
			});
			await markAll(gc, [{ hash: "e".repeat(64), size: 4 }]);
			await gc.refuseRestored();
			expect(await gc.status()).toMatchObject({
				phase: "idle",
				marked_count: 0,
			});
			expect((await gc.cleanup(false)).refusal).toMatchObject({
				kind: "database_restored",
				at: 5_000,
			});
			// A start does not remove this refusal. Only the owner does.
			await gc.start();
			expect((await gc.cleanup(false)).refusal?.kind).toBe("database_restored");
			await gc.acceptDatabase();
			expect((await gc.cleanup(false)).refusal).toBeNull();
		});
	});

	it("keeps an open delete claim and its marks when it refuses a restored database", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 5_000);
			await markAll(gc, [{ hash: "f".repeat(64), size: 4 }]);
			await gc.claimDeleteBatch(crypto.randomUUID());
			await gc.refuseRestored();
			expect(await gc.status()).toMatchObject({
				phase: "deleting",
				delete_state: "active",
				marked_count: 1,
			});
			expect((await gc.cleanup(false)).refusal?.kind).toBe("database_restored");
		});
	});

	it("reports the two settings of the automatic cleanup, and no plan without both", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 0);
			await gc.startAutomatic(0, 9_000);
			expect((await gc.cleanup(true, false)).automatic).toEqual({
				enabled: true,
				confirmed: false,
				next_at: null,
			});
			expect((await gc.cleanup(true, true)).automatic).toEqual({
				enabled: true,
				confirmed: true,
				next_at: 9_000,
			});
		});
	});
});
