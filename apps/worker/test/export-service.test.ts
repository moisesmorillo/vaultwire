import type {
	PackedArchiveStore,
	PackedExportPart,
	PackedExportRepository,
	PackedExportWork,
} from "@worker/application/export";
import {
	EXPORT_INTERVAL_MS,
	EXPORT_STALE_MARGIN_MS,
	EXPORT_STALLED_MS,
	exportAttention,
	isExportSlot,
	nextExportSlot,
	PackedExportLimitFailure,
	PackedExportService,
	PackedExportStorageFailure,
	PackedExportUnrecordedFailure,
} from "@worker/application/export";
import { createZip32Cursor } from "@worker/application/export-zip";
import { describe, expect, it, vi } from "vitest";

const epoch = "a".repeat(32);
const createdAt = "2026-11-07T03:00:00.000Z";
const payload = new Uint8Array(5 * 1024 * 1024 + 7).fill(9);

/** Build a durable repository double that preserves checkpoint compare-and-set behavior. */
class ExportRepositoryFake implements PackedExportRepository {
	work: PackedExportWork;
	manifestBytes: Uint8Array;
	readBytes = 0;
	readCalls = 0;
	checkpointMiss = false;
	/** Reason of each capture failure that the service recorded. */
	captureFailures: string[] = [];
	/** Fault that the next capture throws. `null` when the capture works. */
	captureFault: Error | null = null;
	/** Fault that the failure record throws. `null` when the record works. */
	recordFault: Error | null = null;
	/** When true, the failure record stores no row and gives `null`. */
	recordsNothing = false;
	/** Fault that the failed-attempt signal throws. `null` when the signal works. */
	signalFault: Error | null = null;
	/** Time of each start that left the failed-attempt signal. */
	failedAttempts: number[] = [];

	/** Seed one queued export with a stable manifest and immutable payload. */
	constructor() {
		const files = [
			{
				ordinal: 0,
				path: "notes/a.md",
				rev: 3,
				hash: "b".repeat(64),
				size: payload.byteLength,
				sourceType: "revision_blob" as const,
			},
		];
		const file = files[0];
		if (!file) throw new Error("Export fixture lacks its file row");
		const manifest = JSON.stringify({
			epoch,
			head_seq: 9,
			created_at: createdAt,
			files: [
				{ path: file.path, rev: file.rev, hash: file.hash, size: file.size },
			],
		});
		this.manifestBytes = new TextEncoder().encode(manifest);
		this.work = {
			id: "export-id",
			epoch,
			created_at: createdAt,
			status: "queued",
			size: null,
			failure: null,
			objectKey: `backups/${epoch}/${createdAt}.zip`,
			startedAt: 1,
			uploadId: null,
			manifestSize: this.manifestBytes.byteLength,
			files,
			zipState: "",
			pendingPart: new Uint8Array(),
			completedParts: [],
		};
	}

	/** Return the same timestamp-keyed snapshot to model start idempotency. */
	async capture(): Promise<PackedExportWork> {
		if (this.captureFault) throw this.captureFault;
		return this.work;
	}
	/** Refuse a second active export during a scheduled start. */
	async captureWhenIdle(): Promise<PackedExportWork | null> {
		const active =
			this.work.status === "queued" || this.work.status === "uploading";
		return active ? null : this.work;
	}
	/** Return work only while its durable state remains active. */
	async nextActive(): Promise<PackedExportWork | null> {
		return this.work.status === "complete" || this.work.status === "failed"
			? null
			: this.work;
	}
	/** Check active state without loading source payload bytes. */
	async hasActive(): Promise<boolean> {
		return this.work.status === "queued" || this.work.status === "uploading";
	}
	/** Return one exact bounded manifest slice from the seeded JSON member. */
	async readManifestRange(
		_id: string,
		offset: number,
		length: number,
	): Promise<Uint8Array> {
		return this.manifestBytes.slice(offset, offset + length);
	}
	/** Return one exact bounded range from the captured test revision. */
	async readSourceRange(
		_id: string,
		ordinal: number,
		offset: number,
		length: number,
	): Promise<Uint8Array> {
		expect(ordinal).toBe(0);
		this.readCalls += 1;
		const bytes = payload.slice(offset, offset + length);
		this.readBytes += bytes.byteLength;
		return bytes;
	}
	/** Save progress only when the cursor still matches the caller's observation. */
	async checkpoint(
		_id: string,
		observed: string,
		checkpoint: {
			zipState: string;
			pendingPart: Uint8Array;
			completedParts: readonly PackedExportPart[];
		},
	): Promise<boolean> {
		if (this.checkpointMiss || this.work.zipState !== observed) return false;
		this.work = { ...this.work, status: "uploading", ...checkpoint };
		return true;
	}
	/** Attach one multipart id before the writer stores progress. */
	async attachUpload(
		_id: string,
		_observedZipState: string,
		uploadId: string,
	): Promise<boolean> {
		if (this.work.uploadId) return false;
		this.work = { ...this.work, uploadId };
		return true;
	}
	/** Mark the snapshot complete with the exact test archive size. */
	async complete(
		_id: string,
		_observed: string,
		size: number,
	): Promise<boolean> {
		this.work = { ...this.work, status: "complete", size };
		return true;
	}
	/** Keep failure terminal and remove this row from active alarm work. */
	async fail(
		_id: string,
		_observedZipState: string,
		failure: PackedExportWork["failure"],
	): Promise<void> {
		this.work = { ...this.work, status: "failed", size: null, failure };
	}
	/** Return only the completed row used by owner listing tests. */
	async listResults() {
		return [this.work];
	}
	/** Return the one row as a page, with its totals when it is complete. */
	async listResultPage() {
		const done = this.work.status === "complete" && this.work.size !== null;
		const result = {
			epoch: this.work.epoch,
			created_at: this.work.created_at,
			status: this.work.status,
			size: this.work.size,
			failure: this.work.failure,
		};
		return {
			runs: [],
			total: 1,
			count: done ? 1 : 0,
			bytes: done ? (this.work.size ?? 0) : 0,
			retained_count: done ? 1 : 0,
			retained_bytes: done ? (this.work.size ?? 0) : 0,
			latest_created_at: done ? this.work.created_at : null,
			last_terminal: this.work.status === "failed" ? result : null,
			last_terminal_ended_at: null,
			oldest_started_at: null,
			vault_created_at: null,
			failed_attempt_at: null,
		};
	}
	/** Keep the failure of a capture as the terminal state of the one row. */
	async recordCaptureFailure(
		createdAt: string,
		_now: number,
		failure: NonNullable<PackedExportWork["failure"]>,
	) {
		this.captureFailures.push(failure.kind);
		if (this.recordFault) throw this.recordFault;
		if (this.recordsNothing) return null;
		return {
			epoch: this.work.epoch,
			created_at: createdAt,
			status: "failed" as const,
			size: null,
			failure,
		};
	}
	/** Keep the time of a start that left no row, or fail when the test sets a fault. */
	async noteFailedAttempt(now: number) {
		if (this.signalFault) throw this.signalFault;
		this.failedAttempts.push(now);
	}
	/** Report no stalled run, because the one row of this double never stalls. */
	async listStalled() {
		return [];
	}
	/** Report no stalled run, because the one row of this double never stalls. */
	async failStalled() {
		return [];
	}
	/** Delete nothing, because this double holds one row. */
	async pruneFailed() {
		return 0;
	}
	/** Change nothing, because this double keeps its cursor for the assertions. */
	async compactFinished() {
		return 0;
	}
	/** Return the exact key and size only after completion. */
	async getCompletedArchive(
		_id: string,
	): Promise<{ key: string; size: number } | null> {
		return this.work.status === "complete" && this.work.size !== null
			? { key: this.work.objectKey, size: this.work.size }
			: null;
	}
}

/** Record multipart part sizes and receipts without buffering a whole test archive. */
class ArchiveStoreFake implements PackedArchiveStore {
	readonly partSizes: number[] = [];
	readonly partAttempts: Array<{ number: number; bytes: Uint8Array }> = [];
	private readonly sizes = new Map<string, number>();
	private readonly completedObjects = new Map<string, number>();
	private completedSize = 0;
	completeCalls = 0;
	headCalls = 0;
	failCreate = false;

	/** Configure test failures at the create, part, and completion boundaries. */
	constructor(
		private readonly loseFirstCompletionReply = false,
		private failNextPart = true,
	) {}
	/** Start one deterministic upload or fail with the sanitized storage error. */
	async create(): Promise<string> {
		if (this.failCreate) throw new PackedExportStorageFailure();
		return "upload-id";
	}
	/** Record every attempt and fail once to prove same-part retry behavior. */
	async putPart(
		_key: string,
		_uploadId: string,
		partNumber: number,
		bytes: Uint8Array,
	): Promise<PackedExportPart> {
		this.partAttempts.push({ number: partNumber, bytes: bytes.slice() });
		if (this.failNextPart) {
			this.failNextPart = false;
			throw new PackedExportStorageFailure();
		}
		const etag = `part-${partNumber}`;
		this.partSizes.push(bytes.byteLength);
		this.sizes.set(etag, bytes.byteLength);
		return { partNumber, etag };
	}
	/** Sum accepted part bytes as the completed fake R2 object size. */
	async complete(
		key: string,
		_uploadId: string,
		parts: readonly PackedExportPart[],
	): Promise<number> {
		this.completeCalls += 1;
		this.completedSize = parts.reduce(
			(total, part) => total + (this.sizes.get(part.etag) ?? 0),
			0,
		);
		this.completedObjects.set(key, this.completedSize);
		if (this.loseFirstCompletionReply && this.completeCalls === 1)
			throw new PackedExportStorageFailure();
		return this.completedSize;
	}
	/** Return exact completed-object evidence to exercise lost-response recovery. */
	async head(key: string): Promise<{ key: string; size: number } | null> {
		this.headCalls += 1;
		const size = this.completedObjects.get(key);
		return size === undefined ? null : { key, size };
	}
	/** Accept abort requests because this fixture stores no native uploads. */
	async abort(): Promise<void> {}
	/** Return a test stream whose bytes match the completed object size. */
	async get(): Promise<{ body: ReadableStream<Uint8Array>; size: number }> {
		const bytes = new Uint8Array(this.completedSize);
		return {
			body: new ReadableStream({
				/** Emit the bounded fake object as one test-only stream chunk. */
				start(controller) {
					controller.enqueue(bytes);
					controller.close();
				},
			}),
			size: bytes.byteLength,
		};
	}
}

describe("resumable packed export service", () => {
	it("returns a typed failure before output when exact archive size exceeds the limit", async () => {
		const repository = new ExportRepositoryFake();
		const oversizedSize = 2_000_000_001;
		const original = repository.work.files[0];
		if (!original) throw new Error("Export fixture lacks its file row");
		repository.work = {
			...repository.work,
			files: [{ ...original, size: oversizedSize }],
		};
		const result = await new PackedExportService(
			repository,
			new ArchiveStoreFake(),
		).start(createdAt, 2);
		expect(result.status).toBe("failed");
		expect(result.failure).toEqual({ kind: "export_limit_exceeded" });
		expect(repository.work.failure).toEqual({
			kind: "export_limit_exceeded",
		});
	});

	it("keeps one invocation within source budgets and completes fixed-size multipart ZIP output", async () => {
		const repository = new ExportRepositoryFake();
		const archive = new ArchiveStoreFake();
		const service = new PackedExportService(repository, archive);
		expect((await service.start(createdAt, 2)).status).toBe("queued");
		let batches = 0;
		let priorBytes = 0;
		let priorReads = 0;
		while (true) {
			const more = await new PackedExportService(
				repository,
				archive,
			).runBatch();
			batches += 1;
			expect(repository.readBytes - priorBytes).toBeLessThanOrEqual(
				1 * 1024 * 1024,
			);
			expect(repository.readCalls - priorReads).toBeLessThanOrEqual(16);
			priorBytes = repository.readBytes;
			priorReads = repository.readCalls;
			if (!more) break;
			if (batches > 32)
				throw new Error("Export did not finish in bounded batches");
		}
		expect(repository.work.failure).toBeNull();
		expect(repository.work.status).toBe("complete");
		expect(archive.partAttempts[0]?.number).toBe(1);
		expect(archive.partAttempts[1]?.number).toBe(1);
		expect(archive.partAttempts[1]?.bytes).toEqual(
			archive.partAttempts[0]?.bytes,
		);
		expect(archive.partSizes[0]).toBe(5 * 1024 * 1024);
		expect(archive.partSizes.at(-1)).toBeGreaterThan(0);
		expect(archive.partSizes.at(-1)).toBeLessThanOrEqual(5 * 1024 * 1024);
		const download = await service.getDownload("export-id");
		expect(download?.size).toBe(repository.work.size);
		const reader = download?.body.getReader();
		if (!reader) throw new Error("Completed export has no download stream");
		const chunk = await reader.read();
		expect(chunk.value?.byteLength).toBe(download?.size);
		expect((await reader.read()).done).toBe(true);
		reader.releaseLock();
	}, 60_000);

	it("logs a safe retry event when archive creation fails and keeps the export pending", async () => {
		const repository = new ExportRepositoryFake();
		repository.work = {
			...repository.work,
			objectKey: "backups/secret-object-key",
		};
		const archive = new ArchiveStoreFake();
		archive.failCreate = true;
		const service = new PackedExportService(repository, archive);
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			await service.start(createdAt, 2);
			const originalCursor = repository.work.zipState;

			const more = await service.runBatch();

			expect(more).toBe(true);
			expect(repository.work.status).toBe("queued");
			expect(repository.work.failure).toBeNull();
			expect(repository.work.zipState).toBe(originalCursor);
			expect(warn).toHaveBeenCalledTimes(1);
			const event = JSON.parse(String(warn.mock.calls[0]?.[0]));
			expect(event).toEqual({
				event_name: "packed_export_storage_retry",
				export_id: "export-id",
				step_kind: "create",
				error_name: "PackedExportStorageFailure",
				error_message: "Packed archive storage is temporarily unavailable",
			});
			const serializedEvent = String(warn.mock.calls[0]?.[0]);
			expect(serializedEvent).not.toContain("secret-object-key");
			expect(serializedEvent).not.toContain("upload-id");
			expect(serializedEvent).not.toContain("bytes");
		} finally {
			warn.mockRestore();
		}
	});

	it("logs a safe checkpoint CAS miss when an advanced cursor loses its race", async () => {
		const repository = new ExportRepositoryFake();
		repository.work = {
			...repository.work,
			objectKey: "backups/secret-object-key",
		};
		repository.checkpointMiss = true;
		const service = new PackedExportService(repository, new ArchiveStoreFake());
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			await service.start(createdAt, 2);
			const originalCursor = repository.work.zipState;

			const more = await service.runBatch();

			expect(more).toBe(true);
			expect(repository.work.status).toBe("queued");
			expect(repository.work.failure).toBeNull();
			expect(repository.work.zipState).toBe(originalCursor);
			expect(warn).toHaveBeenCalledTimes(1);
			const event = JSON.parse(String(warn.mock.calls[0]?.[0]));
			expect(event).toEqual({
				event_name: "packed_export_checkpoint_cas_miss",
				export_id: "export-id",
				step_kind: "checkpoint_step",
				error_name: "CheckpointCasMiss",
				error_message: "Packed export checkpoint compare-and-set did not save",
			});
			const serializedEvent = String(warn.mock.calls[0]?.[0]);
			expect(serializedEvent).not.toContain("secret-object-key");
			expect(serializedEvent).not.toContain("upload-id");
			expect(serializedEvent).not.toContain("bytes");
		} finally {
			warn.mockRestore();
		}
	});

	it("logs a safe checkpoint CAS miss for the final multipart remainder", async () => {
		const repository = new ExportRepositoryFake();
		const archive = new ArchiveStoreFake(false, false);
		const service = new PackedExportService(repository, archive);
		const cursor = createZip32Cursor([
			{ name: "files/notes/a.md", size: payload.byteLength },
		]);
		cursor.phase = "done";
		cursor.archiveOffset = 123;
		repository.work = {
			...repository.work,
			status: "uploading",
			objectKey: "backups/secret-object-key",
			uploadId: "secret-upload-id",
			zipState: JSON.stringify(cursor),
			pendingPart: new TextEncoder().encode("secret-payload-bytes"),
		};
		repository.checkpointMiss = true;
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const originalCursor = repository.work.zipState;

			const more = await service.runBatch();

			expect(more).toBe(true);
			expect(repository.work.status).toBe("uploading");
			expect(repository.work.failure).toBeNull();
			expect(repository.work.zipState).toBe(originalCursor);
			expect(repository.work.pendingPart).toEqual(
				new TextEncoder().encode("secret-payload-bytes"),
			);
			expect(warn).toHaveBeenCalledTimes(1);
			const event = JSON.parse(String(warn.mock.calls[0]?.[0]));
			expect(event).toEqual({
				event_name: "packed_export_checkpoint_cas_miss",
				export_id: "export-id",
				step_kind: "checkpoint_final_remainder",
				error_name: "CheckpointCasMiss",
				error_message: "Packed export checkpoint compare-and-set did not save",
			});
			const serializedEvent = String(warn.mock.calls[0]?.[0]);
			expect(serializedEvent).not.toContain("secret-object-key");
			expect(serializedEvent).not.toContain("secret-upload-id");
			expect(serializedEvent).not.toContain("secret-payload-bytes");
			expect(serializedEvent).not.toContain("bytes");
		} finally {
			warn.mockRestore();
		}
	});

	it("recovers an R2 completion after the first completion reply is lost", async () => {
		const repository = new ExportRepositoryFake();
		const archive = new ArchiveStoreFake(true);
		const service = new PackedExportService(repository, archive);
		expect((await service.start(createdAt, 2)).status).toBe("queued");
		let more = true;
		let batches = 0;
		while (more) {
			more = await service.runBatch();
			batches += 1;
			if (batches > 32)
				throw new Error("Lost-completion recovery did not finish");
		}
		expect(repository.work.status).toBe("complete");
		expect(repository.work.size).toBeGreaterThan(5 * 1024 * 1024);
		expect(archive.completeCalls).toBe(1);
		expect(archive.headCalls).toBe(2);
	});
});

describe("packed export capture failure", () => {
	it.each([
		[new PackedExportLimitFailure(), "export_limit_exceeded"],
		[new Error("disk fault at notes/secret.md"), "export_capture_failed"],
	])("records the fixed reason of a failed capture", async (fault, kind) => {
		const repository = new ExportRepositoryFake();
		repository.captureFault = fault;
		const service = new PackedExportService(repository, new ArchiveStoreFake());
		expect(await service.start(createdAt, 5)).toEqual({
			epoch,
			created_at: createdAt,
			status: "failed",
			size: null,
			failure: { kind },
		});
		expect(repository.captureFailures).toEqual([kind]);
	});
});

describe("packed export failure that leaves no row", () => {
	it.each([
		["the store throws", true],
		["the store stores nothing", false],
	])(
		"writes the signal and one fixed log line when %s",
		async (_name, throws) => {
			const repository = new ExportRepositoryFake();
			repository.captureFault = new Error("disk fault at notes/secret.md");
			if (throws)
				repository.recordFault = new Error("fault at notes/secret.md");
			else repository.recordsNothing = true;
			const service = new PackedExportService(
				repository,
				new ArchiveStoreFake(),
			);
			const error = vi.spyOn(console, "error").mockImplementation(() => {});
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			try {
				await expect(service.start(createdAt, 5)).rejects.toThrow(
					PackedExportUnrecordedFailure,
				);
				expect(repository.failedAttempts).toEqual([5]);
				expect(error.mock.calls).toEqual([
					[
						JSON.stringify({
							event_name: "packed_export_failure_record_failed",
							created_at: createdAt,
							failure_kind: "export_capture_failed",
							signal_stored: true,
						}),
					],
				]);
				// No log line holds the text of a fault.
				expect(
					JSON.stringify([error.mock.calls, warn.mock.calls]),
				).not.toContain("secret");
			} finally {
				error.mockRestore();
				warn.mockRestore();
			}
		},
	);

	it("says in the log line that the signal is not stored when that write also fails", async () => {
		const repository = new ExportRepositoryFake();
		repository.captureFault = new Error("fault");
		repository.recordFault = new Error("fault");
		repository.signalFault = new Error("fault");
		const service = new PackedExportService(repository, new ArchiveStoreFake());
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			await expect(service.start(createdAt, 5)).rejects.toThrow(
				PackedExportUnrecordedFailure,
			);
			expect(JSON.parse(String(error.mock.calls[0]?.[0]))).toMatchObject({
				event_name: "packed_export_failure_record_failed",
				signal_stored: false,
			});
		} finally {
			error.mockRestore();
			warn.mockRestore();
		}
	});
});

describe("packed export attention", () => {
	const now = Date.parse("2026-12-30T12:20:00.000Z");
	/** A list page with no run, as the base of each case. */
	const empty = {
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
		vault_created_at: null,
		failed_attempt_at: null,
	};
	/** UTC text of the instant `age` milliseconds before now. */
	const ago = (age: number) => new Date(now - age).toISOString();
	/** UTC text of the instant `hours` hours before now. */
	const before = (hours: number) => ago(hours * 3_600_000);
	/** Say if the page `page` is stale at the UTC time `time`. */
	const staleAt = (
		page: Partial<
			Record<
				"latest_created_at" | "vault_created_at" | "oldest_started_at",
				string
			>
		>,
		time: string,
	) => exportAttention({ ...empty, ...page }, Date.parse(time)).stale;

	it("has a schedule interval of 3 hours and a margin of one hour", () => {
		expect(EXPORT_INTERVAL_MS).toBe(3 * 3_600_000);
		expect(EXPORT_STALE_MARGIN_MS).toBe(3_600_000);
	});

	it("names a start that left no run when it is newer than each run that ended", () => {
		const attempt = before(1);
		expect(
			exportAttention({ ...empty, failed_attempt_at: attempt }, now)
				.last_failed,
		).toEqual({ created_at: attempt, failed_at: attempt, kind: "unknown" });
		expect(
			exportAttention(
				{
					...empty,
					failed_attempt_at: attempt,
					last_terminal_ended_at: ago(1),
				},
				now,
			).last_failed,
		).toBeNull();
	});

	it("is quiet for a vault without a run", () => {
		expect(exportAttention(empty, now)).toEqual({
			stale: false,
			stale_after_hours: 4,
			last_failed: null,
		});
	});

	it("says that a Vault without a backup is stale when the first slot after its creation passed with its margin", () => {
		const page = { vault_created_at: "2026-11-07T00:00:00.000Z" };
		expect(staleAt(page, "2026-11-07T04:00:00.000Z")).toBe(false);
		expect(staleAt(page, "2026-11-07T04:00:00.001Z")).toBe(true);
	});

	it("says that no copy is complete when the slot after the oldest run passed with its margin", () => {
		const page = { oldest_started_at: "2026-11-07T00:00:00.000Z" };
		expect(staleAt(page, "2026-11-07T04:00:00.000Z")).toBe(false);
		expect(staleAt(page, "2026-11-07T04:00:00.001Z")).toBe(true);
	});

	it("raises no attention in the hours between two slots, and raises it when a slot passed with its margin", () => {
		const page = { latest_created_at: "2026-11-07T00:00:00.000Z" };
		expect(staleAt(page, "2026-11-07T01:00:00.000Z")).toBe(false);
		expect(staleAt(page, "2026-11-07T02:00:00.000Z")).toBe(false);
		expect(staleAt(page, "2026-11-07T03:00:00.000Z")).toBe(false);
		// The slot of 03:00 gave no complete backup. Its margin ends at 04:00.
		expect(staleAt(page, "2026-11-07T04:00:00.000Z")).toBe(false);
		expect(staleAt(page, "2026-11-07T04:00:00.001Z")).toBe(true);
		expect(staleAt(page, "2026-11-07T05:59:59.999Z")).toBe(true);
		// The backup of 06:00 is complete: the attention ends.
		expect(
			staleAt(
				{ latest_created_at: "2026-11-07T06:00:00.000Z" },
				"2026-11-07T06:05:00.000Z",
			),
		).toBe(false);
	});

	it("raises no attention while the backup of the next slot runs, after an owner backup made a slot skip", () => {
		// The owner backup started at 02:11 and ended at 03:01, so the slot of 03:00 skipped.
		const page = { latest_created_at: "2026-11-07T02:11:00.000Z" };
		expect(staleAt(page, "2026-11-07T04:00:00.001Z")).toBe(false);
		expect(staleAt(page, "2026-11-07T06:00:00.000Z")).toBe(false);
		// 4 hours after 02:11. The backup of 06:00 runs until 06:50.
		expect(staleAt(page, "2026-11-07T06:11:00.001Z")).toBe(false);
		expect(staleAt(page, "2026-11-07T06:49:59.999Z")).toBe(false);
		expect(
			staleAt(
				{ latest_created_at: "2026-11-07T06:00:00.000Z" },
				"2026-11-07T06:50:00.000Z",
			),
		).toBe(false);
		// The backup of 06:00 did not end in its margin: the attention is true.
		expect(staleAt(page, "2026-11-07T07:00:00.000Z")).toBe(false);
		expect(staleAt(page, "2026-11-07T07:00:00.001Z")).toBe(true);
	});

	it("names the last run when it failed, and not when it is complete", () => {
		const failed = {
			epoch,
			created_at: before(1),
			status: "failed" as const,
			size: null,
			failure: { kind: "export_stalled" as const },
		};
		// The failure time is the time when the run ended, not its start: a stalled run ends
		// hours after its start.
		expect(
			exportAttention(
				{
					...empty,
					last_terminal: { ...failed, created_at: before(7) },
					last_terminal_ended_at: before(1),
				},
				now,
			).last_failed,
		).toEqual({
			created_at: before(7),
			failed_at: before(1),
			kind: "export_stalled",
		});
		expect(
			exportAttention(
				{
					...empty,
					last_terminal: {
						...failed,
						status: "complete",
						size: 9,
						failure: null,
					},
				},
				now,
			).last_failed,
		).toBeNull();
	});
});

describe("packed export schedule", () => {
	it("has a slot at each third UTC hour and at no other hour", () => {
		const slots = Array.from({ length: 24 }, (_, hour) => hour).filter((hour) =>
			isExportSlot(Date.UTC(2026, 10, 7, hour)),
		);
		expect(slots).toEqual([0, 3, 6, 9, 12, 15, 18, 21]);
	});

	it("decides the slot from the UTC hour, also for a scheduled time that is some seconds late", () => {
		expect(isExportSlot(Date.parse("2026-11-07T03:00:41.250Z"))).toBe(true);
		expect(isExportSlot(Date.parse("2026-11-07T02:59:59.999Z"))).toBe(false);
		expect(isExportSlot(Date.parse("2026-11-07T04:00:00.000Z"))).toBe(false);
	});

	it.each([
		["2026-11-07T00:00:00.000Z", "2026-11-07T03:00:00.000Z"],
		["2026-11-07T01:30:00.000Z", "2026-11-07T03:00:00.000Z"],
		["2026-11-07T02:59:59.999Z", "2026-11-07T03:00:00.000Z"],
		["2026-11-07T03:00:00.000Z", "2026-11-07T06:00:00.000Z"],
		["2026-11-07T12:20:00.000Z", "2026-11-07T15:00:00.000Z"],
		["2026-11-07T22:10:00.000Z", "2026-11-08T00:00:00.000Z"],
	])("gives for %s the next slot %s", (at, next) => {
		expect(new Date(nextExportSlot(Date.parse(at))).toISOString()).toBe(next);
	});

	it("keeps the stall bound at 6 hours without progress", () => {
		expect(EXPORT_STALLED_MS).toBe(6 * 3_600_000);
	});

	it("starts an owner export at 01:30 UTC, between two slots", async () => {
		const repository = new ExportRepositoryFake();
		const service = new PackedExportService(repository, new ArchiveStoreFake());
		const at = "2026-11-07T01:30:00.000Z";
		repository.work = {
			...repository.work,
			created_at: at,
			objectKey: `backups/${epoch}/${at}.zip`,
		};
		expect(await service.start(at, Date.parse(at))).toEqual({
			epoch,
			created_at: at,
			status: "queued",
			size: null,
			failure: null,
		});
	});
});
