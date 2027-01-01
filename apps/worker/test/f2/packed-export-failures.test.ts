import { env, runInDurableObject } from "cloudflare:test";
import type { BlobContentStore } from "@worker/application/blobs";
import {
	EXPORT_COMPACT_BATCH,
	EXPORT_FAILED_PRUNE_BATCH,
	EXPORT_INTERVAL_MS,
	EXPORT_STALE_MARGIN_MS,
	EXPORT_STALLED_MS,
	exportAttention,
	type PackedArchiveStore,
	PackedExportService,
	PackedExportStorageFailure,
} from "@worker/application/export";
import { EXPORT_ARCHIVE_RETENTION_MS } from "@worker/application/export-retention";
import { SqlitePackedExportStore } from "@worker/infrastructure/sqlite/packed-exports";
import { describe, expect, it, vi } from "vitest";

/** A blob reader that fails, because these tests read no blob. */
const NO_BLOBS = {} as unknown as BlobContentStore;

/** Identity time of the export that each test starts. */
const CREATED_AT = "2026-11-07T03:00:00.000Z";

/** Identity time of a later export. */
const LATER_AT = "2026-11-07T09:00:00.000Z";

/** Start time of the export that each test starts, in milliseconds. */
const NOW = 50 * 24 * 60 * 60 * 1000;

/** One stored export row, as the assertions read it. */
type StoredExport = {
	created_at: string;
	status: string;
	started_at: number;
	finished_at: number | null;
	size: number | null;
	error: string | null;
};

/** An archive store with faults that a test sets. */
type TestArchive = PackedArchiveStore & {
	/** Multipart ids that the service aborted. */
	aborted: string[];
	/** Count of `head` calls. */
	heads: number;
	/** The object in the bucket, or `null` when no upload completed. */
	object: { key: string; size: number } | null;
	/** What `complete` does. `lost` commits the object and then loses the reply. */
	completion: "ok" | "lost" | "unavailable";
	/** When true, `head` fails as the bucket does when it is not available. */
	headUnavailable: boolean;
	/** Byte count of the parts that the bucket accepted. */
	uploaded: number;
	/** When set, `complete` waits for this promise before it commits. */
	hold: Promise<void> | null;
};

/** An archive store that accepts each call, records the aborted uploads and commits one object. */
function recordingArchive(): TestArchive {
	const archive: TestArchive = {
		aborted: [],
		heads: 0,
		object: null,
		completion: "ok",
		headUnavailable: false,
		uploaded: 0,
		hold: null,
		create: async () => "upload-new",
		putPart: async (_key, _upload, partNumber, bytes) => {
			archive.uploaded += bytes.byteLength;
			return { partNumber, etag: `part-${partNumber}` };
		},
		complete: async (key) => {
			if (archive.hold) await archive.hold;
			if (archive.completion === "unavailable")
				throw new PackedExportStorageFailure();
			archive.object = { key, size: archive.uploaded };
			if (archive.completion === "lost") throw new PackedExportStorageFailure();
			return archive.uploaded;
		},
		head: async () => {
			archive.heads += 1;
			if (archive.headUnavailable) throw new PackedExportStorageFailure();
			return archive.object;
		},
		abort: async (_key, uploadId) => {
			archive.aborted.push(uploadId);
		},
		get: async () => null,
	};
	return archive;
}

/** Run `body` with a service on the real SQLite store of a new Vault. */
async function withService<T>(
	body: (
		service: PackedExportService,
		storage: DurableObjectStorage,
		archive: TestArchive,
		store: SqlitePackedExportStore,
	) => Promise<T>,
): Promise<T> {
	const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
	return await runInDurableObject(stub, async (_instance, state) => {
		const archive = recordingArchive();
		const store = new SqlitePackedExportStore(state.storage, NO_BLOBS);
		return await body(
			new PackedExportService(store, archive),
			state.storage,
			archive,
			store,
		);
	});
}

/** Read each stored export row, oldest start first. */
function storedExports(storage: DurableObjectStorage): StoredExport[] {
	return storage.sql
		.exec<StoredExport>(
			"SELECT created_at, status, started_at, finished_at, size, error FROM packed_exports ORDER BY started_at, id",
		)
		.toArray();
}

/** Count the source rows that an export owns: files, pins and chunks. */
function sourceRows(storage: DurableObjectStorage): number {
	return ["packed_export_files", "export_pins", "packed_export_chunks"].reduce(
		(total, table) =>
			total +
			Number(
				storage.sql.exec(`SELECT COUNT(*) AS rows FROM ${table}`).one().rows,
			),
		0,
	);
}

/** Insert an active export row that no step can load: its manifest has no chunk. */
function insertBrokenActive(
	storage: DurableObjectStorage,
	startedAt: number,
	uploadId: string | null,
): void {
	storage.sql.exec(
		`INSERT INTO packed_exports (id, epoch, created_at, head_seq, status, object_key, started_at,
			finished_at, size, upload_id, zip_state, manifest_size, completed_parts, error)
		VALUES ('broken', ?, ?, 0, 'uploading', 'backups/broken.zip', ?, NULL, NULL, ?, '', 5, '[]', NULL)`,
		"b".repeat(32),
		"2026-11-06T03:00:00.000Z",
		startedAt,
		uploadId,
	);
	storage.sql.exec(
		"INSERT INTO export_pins (export_id, path, rev) VALUES ('broken', 'notes/a.md', 1)",
	);
}

describe("packed export failure record", () => {
	it("keeps a failed row with the time and a fixed reason when the capture transaction rolls back", async () => {
		await withService(async (service, storage) => {
			// The row of the export is in the transaction before this insert fails.
			storage.sql.exec(
				"CREATE TRIGGER forced_capture_failure BEFORE INSERT ON packed_export_chunks BEGIN SELECT RAISE(ABORT, 'forced failure at notes/secret.md'); END",
			);
			const result = await service.start(CREATED_AT, NOW);
			expect(result).toMatchObject({
				created_at: CREATED_AT,
				status: "failed",
				size: null,
				failure: { kind: "export_capture_failed" },
			});
			expect(storedExports(storage)).toEqual([
				{
					created_at: CREATED_AT,
					status: "failed",
					started_at: NOW,
					finished_at: NOW,
					size: null,
					// The reason is one fixed code. It holds no text of the fault.
					error: "export_capture_failed",
				},
			]);
			expect(sourceRows(storage)).toBe(0);
			expect(await service.hasPending()).toBe(false);
			// A scheduled start records its failure in the same way.
			const scheduled = await service.start(LATER_AT, NOW + 1, true);
			expect(scheduled).toMatchObject({
				status: "failed",
				failure: { kind: "export_capture_failed" },
			});
			// The same identity gives the stored failure again and adds no row.
			expect(await service.start(CREATED_AT, NOW + 2)).toMatchObject({
				status: "failed",
				failure: { kind: "export_capture_failed" },
			});
			expect(storedExports(storage)).toHaveLength(2);
			// A failed record does not block the next export.
			storage.sql.exec("DROP TRIGGER forced_capture_failure");
			expect(
				await service.start("2026-11-07T10:00:00.000Z", NOW + 3),
			).toMatchObject({ status: "queued" });
		});
	});

	it("records a typed capture failure with its own reason", async () => {
		await withService(async (service, storage) => {
			// The live file counter differs from the file rows, so the capture refuses the cut.
			storage.sql.exec(
				"UPDATE meta SET value = '3' WHERE key = 'live_file_count'",
			);
			expect(await service.start(CREATED_AT, NOW)).toMatchObject({
				status: "failed",
				failure: { kind: "export_source_unavailable" },
			});
			expect(storedExports(storage)).toMatchObject([
				{ status: "failed", error: "export_source_unavailable" },
			]);
		});
	});
});

describe("packed export failure record with a broken Vault", () => {
	it("keeps a failed row when the counter that stopped the capture is invalid", async () => {
		await withService(async (service, storage) => {
			// The capture reads this counter and stops. The failure record must not read it.
			storage.sql.exec("UPDATE meta SET value = 'x' WHERE key = 'head_seq'");
			expect(await service.start(CREATED_AT, NOW, true)).toMatchObject({
				created_at: CREATED_AT,
				status: "failed",
				failure: { kind: "export_capture_failed" },
			});
			expect(storedExports(storage)).toEqual([
				{
					created_at: CREATED_AT,
					status: "failed",
					started_at: NOW,
					finished_at: NOW,
					size: null,
					error: "export_capture_failed",
				},
			]);
		});
	});

	it("leaves a durable signal and a fixed log line when the failed row cannot be stored", async () => {
		await withService(async (service, storage, _archive, store) => {
			storage.sql.exec("UPDATE meta SET value = 'x' WHERE key = 'head_seq'");
			storage.sql.exec(
				"CREATE TRIGGER no_failed_row BEFORE INSERT ON packed_exports WHEN NEW.status = 'failed' BEGIN SELECT RAISE(ABORT, 'forced failure at notes/secret.md'); END",
			);
			const errors = vi.spyOn(console, "error").mockImplementation(() => {});
			try {
				await expect(service.start(CREATED_AT, NOW, true)).rejects.toThrow(
					"Packed export failure was not recorded",
				);
				expect(errors.mock.calls.map(([line]) => JSON.parse(line))).toEqual([
					{
						event_name: "packed_export_failure_record_failed",
						created_at: CREATED_AT,
						failure_kind: "export_capture_failed",
						signal_stored: true,
					},
				]);
			} finally {
				errors.mockRestore();
			}
			expect(storedExports(storage)).toEqual([]);
			// The signal needs no export row. The list reads it, and the owner sees a failure.
			const page = await service.listPage({ offset: 0, limit: 50 }, NOW + 1);
			expect(page.failed_attempt_at).toBe(new Date(NOW).toISOString());
			expect(exportAttention(page, NOW + 1).last_failed).toEqual({
				created_at: new Date(NOW).toISOString(),
				failed_at: new Date(NOW).toISOString(),
				kind: "unknown",
			});
			// A later run that ends is newer than the signal, so the signal is quiet again.
			storage.sql.exec("DROP TRIGGER no_failed_row");
			storage.sql.exec("UPDATE meta SET value = '0' WHERE key = 'head_seq'");
			await service.start(LATER_AT, NOW + 10);
			while (await service.runBatch(NOW + 20));
			expect(storedExports(storage)).toMatchObject([{ status: "complete" }]);
			const later = await store.listResultPage({ offset: 0, limit: 50 }, NOW);
			expect(exportAttention(later, NOW + 30).last_failed).toBeNull();
		});
	});

	it("says that a Vault without a backup is stale when the first slot after its creation passed with its margin", async () => {
		await withService(async (service, storage) => {
			// NOW is the start of a UTC day, so it is the start of a slot.
			expect(NOW % EXPORT_INTERVAL_MS).toBe(0);
			storage.sql.exec(
				"UPDATE meta SET value = ? WHERE key = 'created_at'",
				String(NOW),
			);
			// The next slot is 3 hours later, and its margin is one hour.
			const end = NOW + EXPORT_INTERVAL_MS + EXPORT_STALE_MARGIN_MS;
			const young = await service.listPage({ offset: 0, limit: 50 }, end);
			expect(exportAttention(young, end).stale).toBe(false);
			const old = await service.listPage({ offset: 0, limit: 50 }, end + 1);
			expect(old.total).toBe(0);
			expect(exportAttention(old, end + 1).stale).toBe(true);
		});
	});
});

describe("packed export stored cursor", () => {
	/** Read the cursor and the part list of each stored row, oldest start first. */
	const cursors = (storage: DurableObjectStorage) =>
		storage.sql
			.exec<{ status: string; zip_state: string; completed_parts: string }>(
				"SELECT status, zip_state, completed_parts FROM packed_exports ORDER BY started_at, id",
			)
			.toArray();

	it("keeps only the file count of a complete run, and nothing of a failed run", async () => {
		await withService(async (service, storage, archive, store) => {
			await service.start(CREATED_AT, NOW);
			while (await service.runBatch(NOW + 1_000));
			// The download and each later start read the row and its size, not the cursor.
			expect(cursors(storage)).toEqual([
				{ status: "complete", zip_state: '{"files":0}', completed_parts: "[]" },
			]);
			expect(
				(await store.listResultPage({ offset: 0, limit: 50 }, NOW + 1_500))
					.runs[0],
			).toMatchObject({ state: "complete", files: 0 });
			expect(await service.start(CREATED_AT, NOW + 2_000)).toMatchObject({
				status: "complete",
			});
			// A run that fails after a checkpoint keeps no cursor.
			await service.start(LATER_AT, NOW + 3_000);
			expect(await service.runBatch(NOW + 4_000)).toBe(true);
			archive.completion = "unavailable";
			expect(await service.runBatch(NOW + 4_000 + EXPORT_STALLED_MS + 1)).toBe(
				false,
			);
			expect(cursors(storage)[1]).toEqual({
				status: "failed",
				zip_state: "",
				completed_parts: "[]",
			});
		});
	});

	it("replaces the cursor of older finished rows in bounded steps", async () => {
		await withService(async (service, storage) => {
			const cursor = JSON.stringify({
				phase: "done",
				memberIndex: 4,
				memberOffset: 0,
				directory: [0, 1, 2, 3].map((offset) => ({ crc: 0, offset })),
			});
			for (let index = 0; index < EXPORT_COMPACT_BATCH + 5; index += 1)
				storage.sql.exec(
					`INSERT INTO packed_exports (id, epoch, created_at, head_seq, status, object_key, started_at,
						finished_at, size, upload_id, zip_state, manifest_size, completed_parts, error)
					VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, NULL, ?, 0, '[{"partNumber":1,"etag":"a"}]', ?)`,
					`old-${index}`,
					"b".repeat(32),
					new Date(NOW - index * 1_000).toISOString(),
					index === 0 ? "failed" : "complete",
					`backups/old-${index}.zip`,
					NOW - index * 1_000,
					NOW - index * 1_000,
					index === 0 ? null : 9,
					cursor,
					index === 0 ? "export_limit_exceeded" : null,
				);
			/** Count the rows that still hold a whole cursor. */
			const whole = () =>
				cursors(storage).filter((row) => row.zip_state === cursor).length;
			await service.runBatch(NOW);
			expect(whole()).toBe(5);
			await service.runBatch(NOW);
			expect(whole()).toBe(0);
			const states = new Set(
				cursors(storage).map(
					(row) => `${row.status} ${row.zip_state} ${row.completed_parts}`,
				),
			);
			// A complete row keeps its file count: three files and the manifest were in the cursor.
			expect([...states].sort()).toEqual([
				'complete {"files":3} []',
				"failed  []",
			]);
			// A step that changed less than its limit found each old row. The store records that,
			// and a later step reads one metadata value and does not scan the rows again.
			expect(
				storage.sql
					.exec("SELECT value FROM meta WHERE key = 'export_cursors_compact'")
					.toArray(),
			).toEqual([{ value: "1" }]);
			storage.sql.exec(
				"UPDATE packed_exports SET zip_state = ? WHERE id = 'old-1'",
				cursor,
			);
			await service.runBatch(NOW);
			expect(whole()).toBe(1);
		});
	});
});

describe("packed export failed rows", () => {
	it("deletes failed rows older than the archive rule in bounded batches and keeps each other row", async () => {
		await withService(async (service, storage) => {
			const old = NOW - EXPORT_ARCHIVE_RETENTION_MS;
			/** Insert one terminal row that ended at `finishedAt`. */
			const insert = (id: string, status: string, finishedAt: number) =>
				storage.sql.exec(
					`INSERT INTO packed_exports (id, epoch, created_at, head_seq, status, object_key, started_at,
						finished_at, size, upload_id, zip_state, manifest_size, completed_parts, error)
					VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, NULL, '', 0, '[]', ?)`,
					id,
					"b".repeat(32),
					new Date(finishedAt).toISOString(),
					status,
					`backups/${id}.zip`,
					finishedAt,
					finishedAt,
					status === "complete" ? 9 : null,
					status === "failed" ? "export_stalled" : null,
				);
			for (let index = 0; index < EXPORT_FAILED_PRUNE_BATCH + 5; index += 1)
				insert(`old-failed-${index}`, "failed", old - 1_000 - index);
			insert("old-complete", "complete", old - 500);
			insert("recent-failed", "failed", old + 1);
			/** Count the stored rows with one status. */
			const count = (status: string) =>
				Number(
					storage.sql
						.exec(
							"SELECT COUNT(*) AS rows FROM packed_exports WHERE status = ?",
							status,
						)
						.one().rows,
				);
			// One run deletes one batch at most, oldest first.
			await service.runBatch(NOW);
			expect(count("failed")).toBe(6);
			await service.runBatch(NOW);
			expect(count("failed")).toBe(1);
			// A complete row stays for the history, also after its archive is gone.
			expect(count("complete")).toBe(1);
			expect(
				storage.sql
					.exec("SELECT id FROM packed_exports WHERE status = 'failed'")
					.one().id,
			).toBe("recent-failed");
		});
	});
});

describe("packed export stalled run", () => {
	it("leaves an active run alone while it is younger than the bound", async () => {
		await withService(async (service, storage) => {
			insertBrokenActive(storage, NOW - EXPORT_STALLED_MS, null);
			await expect(service.runBatch(NOW)).rejects.toThrow();
			expect(storedExports(storage)).toMatchObject([{ status: "uploading" }]);
			expect(await service.start(LATER_AT, NOW, true)).toBeNull();
		});
	});

	it("marks an active run older than the bound as failed, frees its sources and continues", async () => {
		await withService(async (service, storage, archive) => {
			insertBrokenActive(storage, NOW - EXPORT_STALLED_MS - 1, "upload-old");
			expect(await service.runBatch(NOW)).toBe(false);
			expect(storedExports(storage)).toEqual([
				{
					created_at: "2026-11-06T03:00:00.000Z",
					status: "failed",
					started_at: NOW - EXPORT_STALLED_MS - 1,
					finished_at: NOW,
					size: null,
					error: "export_stalled",
				},
			]);
			expect(sourceRows(storage)).toBe(0);
			expect(archive.aborted).toEqual(["upload-old"]);
			expect(await service.start(LATER_AT, NOW, true)).toMatchObject({
				status: "queued",
			});
		});
	});

	it("recovers a stalled run when a scheduled start finds it", async () => {
		await withService(async (service, storage) => {
			insertBrokenActive(storage, NOW - EXPORT_STALLED_MS - 1, null);
			expect(await service.start(LATER_AT, NOW, true)).toMatchObject({
				created_at: LATER_AT,
				status: "queued",
			});
			expect(storedExports(storage).map((row) => row.status)).toEqual([
				"failed",
				"queued",
			]);
		});
	});

	it("completes a run whose bucket reply was lost before it decides that the run is stalled", async () => {
		await withService(async (service, storage, archive) => {
			await service.start(CREATED_AT, NOW);
			archive.completion = "lost";
			let time = NOW;
			// The bucket commits the object, and the service gets no reply.
			while (archive.object === null) {
				time += 1_000;
				expect(await service.runBatch(time)).toBe(true);
			}
			expect(storedExports(storage)).toMatchObject([{ status: "uploading" }]);
			// The next step comes after the stall bound. The archive is valid and must stay reachable.
			expect(await service.runBatch(time + EXPORT_STALLED_MS + 1)).toBe(false);
			expect(storedExports(storage)).toMatchObject([
				{ status: "complete", size: archive.object.size, error: null },
			]);
			expect(archive.aborted).toEqual([]);
		});
	});

	it("waits for a finalize in flight before a start decides that the run is stalled", async () => {
		await withService(async (service, storage, archive) => {
			await service.start(CREATED_AT, NOW);
			expect(await service.runBatch(NOW + 1_000)).toBe(true);
			/** Let the held completion of the upload go on. */
			let release: () => void = () => {};
			archive.hold = new Promise<void>((resolve) => {
				release = resolve;
			});
			// The step waits in the completion of the upload. The bucket did not commit yet.
			const step = service.runBatch(NOW + 2_000);
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(archive.object).toBeNull();
			// A start arrives after the stall bound, while that step is in flight.
			const late = NOW + 1_000 + EXPORT_STALLED_MS + 1;
			const started = service.start(LATER_AT, late, true);
			await new Promise((resolve) => setTimeout(resolve, 20));
			release();
			expect(await step).toBe(false);
			// The first run is complete, so the start does not end it and starts the next run.
			expect(await started).toMatchObject({
				created_at: LATER_AT,
				status: "queued",
			});
			expect(
				storedExports(storage).map((row) => [row.status, row.error]),
			).toEqual([
				["complete", null],
				["queued", null],
			]);
			expect(archive.aborted).toEqual([]);
		});
	});

	it("leaves a run with a complete cursor alone while the bucket cannot answer", async () => {
		await withService(async (service, storage, archive) => {
			await service.start(CREATED_AT, NOW);
			archive.completion = "lost";
			let time = NOW;
			while (archive.object === null) {
				time += 1_000;
				await service.runBatch(time);
			}
			archive.headUnavailable = true;
			expect(await service.runBatch(time + EXPORT_STALLED_MS + 1)).toBe(true);
			expect(storedExports(storage)).toMatchObject([{ status: "uploading" }]);
			expect(archive.aborted).toEqual([]);
		});
	});

	it("keeps a slow run that still advances, and ends a run at finalize after the bound without progress", async () => {
		await withService(async (service, storage, archive) => {
			await service.start(CREATED_AT, NOW);
			archive.completion = "unavailable";
			// The run is older than the bound at its first step, and this step advances it.
			const first = NOW + EXPORT_STALLED_MS - 1;
			expect(await service.runBatch(first)).toBe(true);
			// Each later step fails at the completion of the upload, so the cursor stays.
			expect(await service.runBatch(NOW + EXPORT_STALLED_MS + 10)).toBe(true);
			expect(await service.runBatch(first + EXPORT_STALLED_MS)).toBe(true);
			expect(storedExports(storage)).toMatchObject([{ status: "uploading" }]);
			// No progress for more than the bound: the run stalled at finalize.
			const late = first + EXPORT_STALLED_MS + 1;
			expect(await service.runBatch(late)).toBe(false);
			expect(storedExports(storage)).toMatchObject([
				{ status: "failed", finished_at: late, error: "export_stalled" },
			]);
			expect(archive.aborted).toEqual(["upload-new"]);
			expect(sourceRows(storage)).toBe(0);
		});
	});
});
