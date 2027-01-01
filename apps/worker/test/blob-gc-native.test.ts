import { BlobGcService } from "@worker/application/blob-gc";
import {
	BLOB_GC_MAX_COUNT,
	BLOB_GC_NIGHT_CAP,
	BLOB_GC_RETRY_LIMIT,
	BLOB_GC_UNKNOWN_WAIT_MS,
	SqliteBlobGcStore,
} from "@worker/infrastructure/sqlite/blob-gc";
import { sha256Hex } from "@worker/infrastructure/sqlite/change-identity";
import { SqliteRetentionStore } from "@worker/infrastructure/sqlite/retention";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import { dropAdmissionRoute } from "@worker/test-fixtures/admission";
import {
	memoryGuardStore,
	seedCurrentFiles,
	storedGuard,
} from "@worker/test-fixtures/blob-gc";
import { dropTablesAfterSchema10 } from "@worker/test-fixtures/memory-schema";
import { withTextStore } from "@worker/test-fixtures/text-files";
import { describe, expect, it, vi } from "vitest";

/** The guard members of a fake bucket that holds no guard yet. */
function noGuard() {
	return memoryGuardStore();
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
			expect(await night(gc, 5_000, 9_000)).toBe(false);
			expect(await gc.status()).toMatchObject({ phase: "idle" });
			expect((await gc.cleanup(true)).automatic).toEqual({
				enabled: true,
				confirmed: true,
				next_at: 9_000,
			});
			// Before the planned time nothing starts and the plan stays.
			expect(await night(gc, 8_999, 20_000)).toBe(false);
			expect((await gc.cleanup(true)).automatic.next_at).toBe(9_000);
		});
	});

	it("starts the automatic cleanup at its planned time, and not over an active run", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 0);
			await night(gc, 0, 9_000);
			expect(await night(gc, 9_000, 20_000)).toBe(true);
			expect(await gc.status()).toMatchObject({ phase: "marking" });
			expect((await gc.cleanup(true)).automatic.next_at).toBe(20_000);
			const run = (await gc.runState()).runId;
			// The next planned time comes while the run is active: no second run starts.
			expect(await night(gc, 20_000, 30_000)).toBe(false);
			expect((await gc.runState()).runId).toBe(run);
			expect((await gc.cleanup(true)).automatic.next_at).toBe(30_000);
		});
	});

	it("removes the plan while the automatic cleanup is off, and reports none", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 0);
			await night(gc, 0, 9_000);
			expect((await gc.cleanup(false)).automatic).toEqual({
				enabled: false,
				confirmed: true,
				next_at: null,
			});
			await gc.stopAutomatic();
			// After the switch comes on again, the first call only plans.
			expect(await night(gc, 50_000, 60_000)).toBe(false);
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
			await night(gc, 0, 1_500);
			// The first automatic run only reports.
			expect(await night(gc, 2_000, 9_000)).toBe(true);
			await gc.markAndAdvance(
				(await gc.runState()).runId ?? "",
				null,
				[],
				null,
			);
			expect(await gc.status()).toMatchObject({ phase: "idle" });
			expect((await gc.cleanup(true)).last).toEqual(last);
			expect(await night(gc, 9_000, 19_000)).toBe(true);
			await freeAll(gc, []);
			expect(await gc.status()).toMatchObject({ phase: "idle" });
			expect((await gc.cleanup(true)).last).toEqual(last);

			// An automatic run that removed a file, and an empty run of the owner, are recorded.
			now = 3_000;
			expect(await night(gc, 19_000, 29_000)).toBe(true);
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
			expect(await night(gc, Number.MAX_SAFE_INTEGER, 5)).toBe(false);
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
	/**
	 * Call the automatic start as the Vault does in a night, with the stored report as the one
	 * that the owner confirmed. So the first run reports, and a later run can delete.
	 */
	async function night(
		gc: SqliteBlobGcStore,
		now: number,
		nextAt: number,
	): Promise<boolean> {
		return gc.startAutomatic(now, nextAt, gc.reportKey());
	}

	/** Make `count` candidates with different hashes and a size of 2 bytes each. */
	function candidatesOf(count: number): { hash: string; size: number }[] {
		return Array.from({ length: count }, (_, index) => ({
			hash: index.toString(16).padStart(64, "a"),
			size: 2,
		}));
	}

	it("keeps no hold in the database, which a restore would move back", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			let now = 1_000;
			const gc = new SqliteBlobGcStore(storage, () => now);
			const stalled = { hash: "b".repeat(64), size: 4 };
			const other = { hash: "c".repeat(64), size: 4 };
			await markAll(gc, [stalled, other]);
			const first = crypto.randomUUID();
			await gc.claimDeleteBatch(first);
			await gc.recordFailure(first);
			await gc.claimDeleteBatch(crypto.randomUUID());
			gc.markInterruptedDeleteUnknown();
			now += BLOB_GC_UNKNOWN_WAIT_MS;
			expect(await gc.releaseUnknownClaim(now)).toBe(true);
			// The bucket guard owns the holds. The database has no hold row and gives no count.
			expect(
				storage.sql
					.exec("SELECT key FROM meta WHERE key LIKE 'blob_gc_held%'")
					.toArray(),
			).toEqual([]);
			expect(await gc.cleanup(false)).toMatchObject({
				held: [],
				held_count: null,
			});
		});
	});

	it("gives the identity of a change row, which differs for another change at the same sequence", async () => {
		await withTextStore(async ({ storage }) => {
			const gc = new SqliteBlobGcStore(storage);
			/** Put one change row at sequence `seq` and make it the head. */
			const change = (seq: number, path: string) => {
				storage.sql.exec("DELETE FROM changes WHERE seq = ?", seq);
				storage.sql.exec(
					"INSERT INTO changes(seq,op,path,rev,hash,origin,at) VALUES (?, 'put', ?, 1, 'h', 'fixture', 5)",
					seq,
					path,
				);
				storage.sql.exec(
					"UPDATE meta SET value = ? WHERE key = 'head_seq'",
					String(seq),
				);
			};
			expect(await gc.changeIdentity(3)).toBeNull();
			change(3, "a.md");
			const first = await gc.changeIdentity(3);
			expect(first).toMatch(/^[0-9a-f]{64}$/);
			// The identity holds no text of the row.
			expect(first).not.toContain("a.md");
			expect(await gc.position()).toMatchObject({ headSeq: 3, headId: first });
			expect(await gc.changeIdentity(3)).toBe(first);
			change(3, "b.md");
			expect(await gc.changeIdentity(3)).not.toBe(first);
			// A row that left without retention gives no identity.
			storage.sql.exec("DELETE FROM changes WHERE seq = 3");
			expect(await gc.position()).toMatchObject({ headSeq: 3, headId: null });
		});
	});

	it("keeps the identity of the last change row that retention removed, so a quiet vault passes the guard after 30 days", async () => {
		await withTextStore(async ({ storage }) => {
			const gc = new SqliteBlobGcStore(storage);
			/** Milliseconds in 31 days. */
			const LATER = 31 * 86_400_000;
			for (const seq of [4, 5])
				storage.sql.exec(
					"INSERT INTO changes(seq,op,path,rev,hash,origin,at) VALUES (?, 'put', ?, 1, 'h', 'fixture', 5)",
					seq,
					`note-${seq}.md`,
				);
			storage.sql.exec("UPDATE meta SET value = '5' WHERE key = 'head_seq'");
			// The fixture rows need room in the history counters that retention reduces.
			storage.sql.exec(
				"UPDATE meta SET value = '100000' WHERE key IN ('history_changes_bytes', 'history_pressure_bytes')",
			);
			const before = await gc.position();
			const earlier = await gc.changeIdentity(4);
			expect(before.headId).toMatch(/^[0-9a-f]{64}$/);
			const guard = memoryGuardStore();
			const bucket = {
				...guard,
				list: async () => ({ objects: [], cursor: null }),
				delete: async () => undefined,
			};
			const service = new BlobGcService(gc, bucket, () => LATER);
			await service.observeDatabase();
			expect(storedGuard(guard)).toMatchObject({
				headSeq: 5,
				headId: before.headId,
			});

			// Retention removes both rows. The database keeps the identity of the last one only.
			new SqliteRetentionStore(storage).runBatch(LATER);
			expect(
				storage.sql.exec("SELECT seq FROM changes WHERE seq <= 5").toArray(),
			).toEqual([]);
			expect(await gc.position()).toEqual(before);
			expect(await gc.changeIdentity(4)).toBeNull();
			// The database keeps the digest only: no path of the removed row stays in it.
			const kept = storage.sql
				.exec<{ value: string }>(
					"SELECT value FROM meta WHERE key = 'blob_gc_pruned_change_v1'",
				)
				.one().value;
			expect(kept).toBe(JSON.stringify([5, before.headId]));
			expect(kept).not.toContain("note-");
			// The identity is the SHA-256 digest of the row text.
			const digest = await crypto.subtle.digest(
				"SHA-256",
				new TextEncoder().encode(
					JSON.stringify([
						5,
						"put",
						"note-5.md",
						1,
						"h",
						null,
						null,
						"fixture",
						5,
					]),
				),
			);
			expect(before.headId).toBe(
				Array.from(new Uint8Array(digest), (byte) =>
					byte.toString(16).padStart(2, "0"),
				).join(""),
			);
			expect(earlier).not.toBe(before.headId);

			// The vault changes again. The guard compares with the kept identity and follows.
			storage.sql.exec(
				"INSERT INTO changes(seq,op,path,rev,hash,origin,at) VALUES (6, 'put', 'new.md', 1, 'h', 'fixture', ?)",
				LATER,
			);
			storage.sql.exec("UPDATE meta SET value = '6' WHERE key = 'head_seq'");
			const again = new BlobGcService(gc, bucket, () => LATER);
			await again.observeDatabase();
			expect(storedGuard(guard)).toMatchObject({
				headSeq: 6,
				latchedAt: null,
			});
		});
	});

	it("ends each run, also one of the owner, when the caller stops all cleanup", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 0);
			const candidate = { hash: "c".repeat(64), size: 4 };
			await markAll(gc, [candidate]);
			const before = generation(storage);
			await gc.stopAutomatic(true);
			expect(await gc.status()).toMatchObject({
				phase: "idle",
				marked_count: 0,
			});
			expect(generation(storage)).not.toBe(before);
			// An open delete claim stays, with its marks.
			await markAll(gc, [candidate]);
			await gc.claimDeleteBatch(crypto.randomUUID());
			await gc.stopAutomatic(true);
			expect(await gc.status()).toMatchObject({
				phase: "deleting",
				delete_state: "active",
				marked_count: 1,
			});
		});
	});

	it("shares one delete budget among the automatic runs of one UTC day", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 100);
			/** Milliseconds in one UTC day. */
			const DAY = 86_400_000;
			// 23:00 UTC of day 10: the run of this night selects its 200 files.
			let now = 10 * DAY + 23 * 3_600_000;
			const gc = new SqliteBlobGcStore(storage, () => now);
			const candidates = candidatesOf(BLOB_GC_NIGHT_CAP + 100);
			/** Delete each batch that the budget of the day gives, and give the freed count. */
			const drain = async () => {
				let freed = 0;
				for (;;) {
					const owner = crypto.randomUUID();
					const batch = await gc.claimDeleteBatch(owner);
					if (batch === null) return freed;
					if (batch.length === 0) {
						await gc.finish(owner);
						return freed;
					}
					await gc.clear(batch, owner);
					freed += batch.length;
				}
			};
			const late = await startDeletingNight(gc, candidates, 10_000);
			await gc.markAndAdvance(late, null, candidates, null, 10_000);
			expect((await gc.status()).marked_count).toBe(BLOB_GC_NIGHT_CAP);
			// A restart delays the removal to the next UTC day, before that night's run.
			now = 11 * DAY + 3_600_000;
			expect(await drain()).toBe(BLOB_GC_NIGHT_CAP);
			expect(await gc.status()).toMatchObject({ phase: "idle" });
			// The run of the night of day 11 has no budget left: it removes nothing more.
			now = 11 * DAY + 3 * 3_600_000;
			expect(await night(gc, now, now + DAY)).toBe(true);
			const second = (await gc.runState()).runId ?? "";
			await gc.markAndAdvance(second, null, candidates, null, 10_000);
			expect((await gc.status()).marked_count).toBe(0);
			expect(await drain()).toBe(0);
			expect(await gc.status()).toMatchObject({ phase: "idle" });
			// The next UTC day has a new budget.
			now = 12 * DAY + 3 * 3_600_000;
			expect(await night(gc, now, now + DAY)).toBe(true);
			const third = (await gc.runState()).runId ?? "";
			await gc.markAndAdvance(third, null, candidates, null, 10_000);
			expect(await drain()).toBe(BLOB_GC_NIGHT_CAP);
		});
	});

	it("ends an automatic run that reaches the budget of the day before its delete, and does not limit a run of the owner", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 100);
			/** Milliseconds in one UTC day. */
			const DAY = 86_400_000;
			let now = 20 * DAY + 23 * 3_600_000;
			const gc = new SqliteBlobGcStore(storage, () => now);
			const candidates = candidatesOf(BLOB_GC_NIGHT_CAP + 20);
			const run = await startDeletingNight(gc, candidates, 10_000);
			await gc.markAndAdvance(run, null, candidates, null, 10_000);
			// 150 files go on day 20. The other 50 marks wait until day 21.
			let freed = 0;
			let batchSize = 0;
			while (freed < 150) {
				const owner = crypto.randomUUID();
				const batch = (await gc.claimDeleteBatch(owner)) ?? [];
				batchSize = Math.max(batchSize, batch.length);
				const part = batch.slice(0, 150 - freed);
				await gc.clear(part, owner);
				freed += part.length;
			}
			now = 21 * DAY + 60_000;
			const owner = crypto.randomUUID();
			expect((await gc.claimDeleteBatch(owner))?.length).toBe(50);
			// Day 21 already removed 170 by another run of the service: only 30 more may go.
			storage.sql.exec(
				"UPDATE meta SET value = json_set(value, '$.day', 21, '$.day_deleted', 170) WHERE key = 'blob_gc_control_v1'",
			);
			await gc.recordFailure(owner);
			const next = crypto.randomUUID();
			const limited = (await gc.claimDeleteBatch(next)) ?? [];
			expect(limited.length).toBe(30);
			await gc.clear(limited, next);
			// The budget is used: the run ends with its marks removed and no more delete.
			expect(await gc.claimDeleteBatch(crypto.randomUUID())).toBeNull();
			expect(await gc.status()).toMatchObject({
				phase: "idle",
				marked_count: 0,
			});
			// A run of the owner with confirmed numbers does not use this budget.
			await gc.start({
				count: candidates.length,
				bytes: 2 * candidates.length,
			});
			const manual = (await gc.runState()).runId ?? "";
			await gc.markAndAdvance(manual, null, candidates, null, 10_000);
			expect((await gc.status()).marked_count).toBeGreaterThan(
				BLOB_GC_NIGHT_CAP,
			);
			expect((await gc.claimDeleteBatch(crypto.randomUUID()))?.length).toBe(
				batchSize,
			);
		});
	});

	it("ends an automatic run at the next step when the switch goes off, and keeps a run of the owner", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 0);
			const candidate = { hash: "c".repeat(64), size: 4 };
			// The first automatic run only reports, so the second one is a run that deletes.
			await night(gc, 0, 10);
			expect(await night(gc, 10, 20)).toBe(true);
			await gc.markAndAdvance(
				(await gc.runState()).runId ?? "",
				null,
				[],
				null,
			);
			expect(await night(gc, 20, 30)).toBe(true);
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
			await night(gc, 0, 10);
			await night(gc, 10, 20);
			await gc.markAndAdvance(
				(await gc.runState()).runId ?? "",
				null,
				[],
				null,
			);
			await night(gc, 20, 30);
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
			await night(gc, 0, 10);
			expect((await gc.cleanup(true)).report).toBeNull();
			expect(await night(gc, 10, 20)).toBe(true);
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
			expect(await night(gc, 20, 30)).toBe(true);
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
			await night(gc, 40, 50);
			expect(await night(gc, 50, 60)).toBe(true);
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

	/**
	 * Bring the automatic cleanup past its report run, then start the run that deletes. The
	 * report run selects `reported` among `listed` files, and {@link night} confirms that report.
	 */
	async function startDeletingNight(
		gc: SqliteBlobGcStore,
		reported: { hash: string; size: number }[] = [],
		listed = reported.length,
	): Promise<string> {
		await night(gc, 0, 10);
		await night(gc, 10, 20);
		await gc.markAndAdvance(
			(await gc.runState()).runId ?? "",
			null,
			reported,
			null,
			listed,
		);
		expect(await night(gc, 20, 30)).toBe(true);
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
			expect(await night(gc, 30, 40)).toBe(true);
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
			const candidates = candidatesOf(BLOB_GC_NIGHT_CAP + 30);
			const run = await startDeletingNight(gc, candidates, 2_000);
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

	it("ends a run without a removal when the guard refuses the database, and keeps an open delete claim", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 5_000);
			await markAll(gc, [{ hash: "e".repeat(64), size: 4 }]);
			await gc.refuseRestored();
			expect(await gc.status()).toMatchObject({
				phase: "idle",
				marked_count: 0,
			});
			// The refusal lives in the bucket, where a restore cannot remove it.
			expect((await gc.cleanup(false)).refusal).toBeNull();
			await markAll(gc, [{ hash: "f".repeat(64), size: 4 }]);
			await gc.claimDeleteBatch(crypto.randomUUID());
			await gc.refuseRestored();
			expect(await gc.status()).toMatchObject({
				phase: "deleting",
				delete_state: "active",
				marked_count: 1,
			});
		});
	});

	it("reports the two settings of the automatic cleanup, and no plan without both", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 0);
			await night(gc, 0, 9_000);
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

	it("only reports in each automatic run until the owner confirmed the stored report", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			let now = 7_000;
			const gc = new SqliteBlobGcStore(storage, () => now);
			const candidates = candidatesOf(3);
			/** Run one whole automatic run over the candidates, with `confirmed` from the owner. */
			const run = async (
				at: number,
				confirmed: { at: number; count: number; bytes: number } | null,
			) => {
				expect(
					await gc.startAutomatic(
						at,
						at + 10,
						confirmed && {
							...confirmed,
							activation: gc.reportKey()?.activation,
						},
					),
				).toBe(true);
				await gc.markAndAdvance(
					(await gc.runState()).runId ?? "",
					null,
					candidates,
					null,
					50,
				);
				return gc.status();
			};
			await gc.startAutomatic(0, 10, null);
			expect(await run(10, null)).toMatchObject({ phase: "idle" });
			const first = (await gc.cleanup(true)).report;
			expect(first).toEqual({ at: 7_000, count: 3, bytes: 6, listed: 50 });
			// No confirmation: the next night reports again and removes nothing.
			now = 8_000;
			expect(await run(20, null)).toMatchObject({
				phase: "idle",
				marked_count: 0,
			});
			const second = (await gc.cleanup(true)).report;
			expect(second).toMatchObject({ at: 8_000, count: 3 });
			// A confirmation of an earlier report, or of other totals, is no confirmation.
			for (const stale of [
				first,
				second && { ...second, count: 4 },
				second && { ...second, bytes: 7 },
			]) {
				now += 1_000;
				expect(await run(now, stale)).toMatchObject({ phase: "idle" });
			}
			// The confirmation of the stored report lets the run remove.
			const stored = (await gc.cleanup(true)).report;
			expect(await run(20_000, stored)).toMatchObject({
				phase: "deleting",
				marked_count: 3,
			});
			// The run did not replace the report.
			expect((await gc.cleanup(true)).report).toEqual(stored);
		});
	});

	it("only reports again when a night selects more than the confirmed report and its margin", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 100);
			let now = 1_000;
			const gc = new SqliteBlobGcStore(storage, () => now);
			/** Run one whole automatic run that selects `count` of 10,000 listed files. */
			const run = async (at: number, count: number) => {
				expect(await night(gc, at, at + 10)).toBe(true);
				await gc.markAndAdvance(
					(await gc.runState()).runId ?? "",
					null,
					candidatesOf(count),
					null,
					10_000,
				);
				return gc.status();
			};
			await night(gc, 0, 10);
			await run(10, 300);
			const report = (await gc.cleanup(true)).report;
			expect(report).toMatchObject({ count: 300 });
			// 10 percent more is the margin of this report: 330 files pass.
			now = 2_000;
			expect(await run(20, 330)).toMatchObject({ phase: "deleting" });
			await gc.stopAutomatic();
			await night(gc, 30, 40);
			await run(40, 300);
			// 331 files do not pass: the run removes nothing and stores a new report.
			now = 3_000;
			expect(await run(50, 331)).toMatchObject({
				phase: "idle",
				marked_count: 0,
			});
			expect((await gc.cleanup(true)).report).toEqual({
				at: 3_000,
				count: 331,
				bytes: 662,
				listed: 10_000,
			});
			expect(marks(storage)).toEqual([]);
		});
	});

	it.each([0, 1])("refuses a report with %i current files", async (files) => {
		await withTextStore(async ({ storage }) => {
			if (files) seedCurrentFiles(storage, files);
			const gc = new SqliteBlobGcStore(storage, () => 1_000);
			await night(gc, 0, 10);
			await night(gc, 10, 20);
			await gc.markAndAdvance(
				(await gc.runState()).runId ?? "",
				null,
				candidatesOf(26),
				null,
				100,
			);
			expect(await gc.cleanup(true)).toMatchObject({
				report_state: "refused",
				refusal: { kind: files ? "too_many" : "few_files" },
			});
		});
	});

	it("gives a small report a ceiling of 50 files", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 100);
			const gc = new SqliteBlobGcStore(storage, () => 1_000);
			/** Run one whole automatic run that selects `count` of 10,000 listed files. */
			const run = async (at: number, count: number) => {
				await night(gc, at, at + 10);
				await gc.markAndAdvance(
					(await gc.runState()).runId ?? "",
					null,
					candidatesOf(count),
					null,
					10_000,
				);
				return gc.status();
			};
			await night(gc, 0, 10);
			await run(10, 2);
			expect(await run(20, 27)).toMatchObject({ phase: "deleting" });
			await gc.stopAutomatic();
			await night(gc, 30, 40);
			await run(40, 2);
			expect(await run(50, 50)).toMatchObject({ phase: "deleting" });
			await gc.stopAutomatic();
			await night(gc, 60, 70);
			await run(70, 2);
			expect(await run(80, 51)).toMatchObject({ phase: "idle" });
		});
	});

	it("ends an automatic run before its next delete when the confirmation of its report is gone", async () => {
		await withTextStore(async ({ storage }) => {
			seedCurrentFiles(storage, 1);
			const gc = new SqliteBlobGcStore(storage, () => 1_000);
			await night(gc, 0, 10);
			await night(gc, 10, 20);
			// A report run needs no confirmation.
			expect(await gc.reportGate(null)).toBe(true);
			await gc.markAndAdvance(
				(await gc.runState()).runId ?? "",
				null,
				candidatesOf(2),
				null,
				50,
			);
			const report = gc.reportKey();
			await night(gc, 20, 30);
			await gc.markAndAdvance(
				(await gc.runState()).runId ?? "",
				null,
				candidatesOf(2),
				null,
				50,
			);
			expect(await gc.status()).toMatchObject({ phase: "deleting" });
			expect(await gc.reportGate(report)).toBe(true);
			expect(await gc.status()).toMatchObject({ phase: "deleting" });
			const before = generation(storage);
			expect(await gc.reportGate(null)).toBe(false);
			expect(await gc.status()).toMatchObject({
				phase: "idle",
				marked_count: 0,
			});
			expect(Number(generation(storage))).toBe(Number(before) + 1);
			// A run of the owner needs no report.
			await gc.start();
			expect(await gc.reportGate(null)).toBe(true);
		});
	});
});

describe("synchronous SHA-256 of the change identity", () => {
	it.each([0, 1, 55, 56, 63, 64, 65, 119, 120, 1_000])(
		"equals the digest of the platform for a text of %i characters",
		async (length) => {
			const text = "añ€".repeat(length).slice(0, length);
			const digest = await crypto.subtle.digest(
				"SHA-256",
				new TextEncoder().encode(text),
			);
			expect(sha256Hex(text)).toBe(
				Array.from(new Uint8Array(digest), (byte) =>
					byte.toString(16).padStart(2, "0"),
				).join(""),
			);
		},
	);
});
