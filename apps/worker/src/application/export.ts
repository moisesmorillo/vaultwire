import type {
	ExportFailure,
	ExportListPage,
	ExportListPageRequest,
	ExportOperationResult,
} from "@vaultwire/protocol";
import {
	EXPORT_SCHEDULE,
	ExportListPageRequestSchema,
	ExportListPageSchema,
	ExportOperationResultSchema,
	MAX_EXPORT_FILE_COUNT,
} from "@vaultwire/protocol";
import { exportArchiveRemovedBefore } from "@worker/application/export-retention";

export { MAX_EXPORT_FILE_COUNT } from "@vaultwire/protocol";

import {
	advanceZip32,
	createZip32Cursor,
	isZip32Complete,
	parseZip32Cursor,
	Zip32LimitFailure,
	type Zip32Member,
	Zip32SourceFailure,
} from "@worker/application/export-zip";

/**
 * Exact encoded archive ceiling in bytes. It is not the database limit and did not rise with it.
 * The ZIP32 fields end at 4,294,967,295 bytes, and one alarm step emits 1 MiB, so this value also
 * bounds the count of alarm steps of one backup. A larger archive fails at start with
 * `export_limit_exceeded`.
 */
export const MAX_EXPORT_ARCHIVE_BYTES = 2_000_000_000;
/** Maximum canonical manifest bytes held while emitting its ZIP member. */
export const MAX_EXPORT_MANIFEST_BYTES = 32 * 1024 * 1024;
/** Fixed R2 multipart part size except the final part. */
export const EXPORT_PART_BYTES = 5 * 1024 * 1024;
/** Maximum encoded archive bytes produced by one native alarm invocation. */
export const EXPORT_STEP_OUTPUT_BYTES = 1 * 1024 * 1024;
/** Maximum source bytes read by one native alarm invocation. */
export const EXPORT_STEP_SOURCE_BYTES = 1 * 1024 * 1024;
/** Maximum immutable source reads issued by one native alarm invocation. */
export const EXPORT_STEP_SOURCE_READS = 16;
/** Length of one hour in milliseconds. */
const HOUR_MS = 60 * 60 * 1000;
/**
 * Time between two scheduled exports, in milliseconds: three hours. It is the interval of the
 * Cron Trigger of each Wrangler configuration, which fires at minute 0 of each third hour.
 * Change the protocol value `EXPORT_SCHEDULE` and that trigger together.
 */
export const EXPORT_INTERVAL_MS = EXPORT_SCHEDULE.intervalHours * HOUR_MS;
/**
 * Time after the start of a schedule slot in which its export can become complete before the
 * owner must look, in milliseconds: one hour. A slot is due when this margin passed.
 * {@link exportAttention} has the rule.
 */
export const EXPORT_STALE_MARGIN_MS = HOUR_MS;
/**
 * Longest time that an active export can stay without progress, in milliseconds: six hours.
 * Progress is a saved checkpoint or an attached upload. An active export without progress for
 * this time is stalled: the service marks it failed, so that it cannot block each later export.
 *
 * The bound is on the time between two checkpoints, not on the time of the whole export. The
 * whole export can be long. One step writes at most {@link EXPORT_STEP_OUTPUT_BYTES} and does at
 * most {@link EXPORT_STEP_SOURCE_READS} source reads. So the largest archive (2 GB) needs about
 * 2,000 steps for its bytes, and {@link MAX_EXPORT_FILE_COUNT} small files need 625 steps or
 * more for their reads: about 2,500 steps in the worst case, with one alarm for each step and a
 * later alarm after each storage retry. Each healthy step saves a checkpoint in seconds. Six
 * hours without one covers a long bucket incident, and is not a slow export.
 */
export const EXPORT_STALLED_MS = 6 * 60 * 60 * 1000;
/** Largest count of old failed export rows that one maintenance run deletes. */
export const EXPORT_FAILED_PRUNE_BATCH = 100;
/** Largest count of finished export rows whose stored cursor one maintenance run replaces. */
export const EXPORT_COMPACT_BATCH = 100;
/** Stable event name for nonterminal typed storage retries. */
const PACKED_EXPORT_STORAGE_RETRY_EVENT = "packed_export_storage_retry";
/** Stable event name for a lost durable checkpoint compare-and-set. */
const PACKED_EXPORT_CHECKPOINT_CAS_MISS_EVENT =
	"packed_export_checkpoint_cas_miss";
/** Stable event name for a capture that failed and left a failure record. */
const PACKED_EXPORT_CAPTURE_FAILED_EVENT = "packed_export_capture_failed";
/** Stable event name for an active export that the service ended as stalled. */
const PACKED_EXPORT_STALLED_EVENT = "packed_export_stalled";
/** Stable event name for a failure that the service could not store as an export row. */
const PACKED_EXPORT_FAILURE_RECORD_FAILED_EVENT =
	"packed_export_failure_record_failed";
/** Stable event name for a stall check or a prune that failed and changed nothing. */
const PACKED_EXPORT_MAINTENANCE_FAILED_EVENT =
	"packed_export_maintenance_failed";

/** Selects retained revision bytes or a transaction-frozen live-file fallback. */
export type PackedExportSourceType =
	"revision_text" | "revision_blob" | "snapshot_text" | "snapshot_blob";

/** One captured live path and exact immutable bytes used to restore its cut. */
export interface PackedExportFile {
	/** Zero-based snapshot order and matching ZIP source index. */
	ordinal: number;
	/** Canonical current vault path captured at the snapshot cut. */
	path: string;
	/** Exact immutable revision pinned for the export lifetime. */
	rev: number;
	/** SHA-256 identity captured with the immutable revision. */
	hash: string;
	/** Exact raw payload size in bytes. */
	size: number;
	/** Source authority frozen at capture, independent of later retention or mutation. */
	sourceType: PackedExportSourceType;
}

/** R2 multipart receipt persisted after an accepted part. */
export interface PackedExportPart {
	/** One-based multipart position required by R2 completion. */
	partNumber: number;
	/** Opaque R2 receipt persisted for exact multipart completion. */
	etag: string;
}

/** Persisted operation and pinned metadata loaded for one alarm batch. */
export interface PackedExportWork extends ExportOperationResult {
	/** Stable SQLite row identity formed from epoch and canonical timestamp. */
	id: string;
	/** Private archive key passed only to the infrastructure adapter. */
	objectKey: string;
	/** Unix timestamp in milliseconds used to order active work. */
	startedAt: number;
	/** Opaque active R2 multipart id, or `null` before upload creation. */
	uploadId: string | null;
	/** Exact encoded manifest byte count, read from bounded SQLite chunks. */
	manifestSize: number;
	/** Ordered exact revision metadata for active source reads. */
	files: readonly PackedExportFile[];
	/** Serialized ZIP continuation cursor protected by SQLite compare-and-set. */
	zipState: string;
	/** Uncommitted archive bytes held below one fixed multipart part. */
	pendingPart: Uint8Array;
	/** Accepted R2 parts in their required one-based order. */
	completedParts: readonly PackedExportPart[];
}

/** Compare-and-set values saved after one bounded archive step. */
export interface PackedExportCheckpoint {
	/** Next serialized ZIP cursor after one bounded step. */
	zipState: string;
	/** Bytes not yet large enough to upload as a complete R2 part. */
	pendingPart: Uint8Array;
	/** Accepted multipart receipts, ordered by their part number. */
	completedParts: readonly PackedExportPart[];
}

/** An active export that the repository ended as stalled, with what its cleanup needs. */
export interface StalledExport {
	/** Stable SQLite row identity of the ended export. */
	id: string;
	/** Private archive key of its multipart upload. */
	objectKey: string;
	/** R2 multipart id to abort, or `null` when no upload started. */
	uploadId: string | null;
}

/** SQLite authority for a pinned current-file snapshot and its durable checkpoints. */
export interface PackedExportRepository {
	/** Capture one immutable cut, with idempotency and active-work admission in one transaction. */
	capture(createdAt: string, now: number): Promise<PackedExportWork>;
	/** Capture a snapshot only when no queued or uploading export owns the vault. */
	captureWhenIdle(
		createdAt: string,
		now: number,
	): Promise<PackedExportWork | null>;
	/** Load the oldest queued or uploading export with its pinned file list. */
	nextActive(): Promise<PackedExportWork | null>;
	/** Check for active work without materializing its manifest or source rows. */
	hasActive(): Promise<boolean>;
	/** Read one exact manifest range from bounded SQLite chunks. */
	readManifestRange(
		exportId: string,
		offset: number,
		length: number,
	): Promise<Uint8Array>;
	/** Read one exact immutable source range and settle its stream before return. */
	readSourceRange(
		exportId: string,
		ordinal: number,
		offset: number,
		length: number,
	): Promise<Uint8Array>;
	/**
	 * Save cursor, multipart receipt, and remainder only at the observed cursor. A saved
	 * checkpoint also stores `now`, in milliseconds, as the last progress time of the export.
	 */
	checkpoint(
		exportId: string,
		observedZipState: string,
		checkpoint: PackedExportCheckpoint,
		now: number,
	): Promise<boolean>;
	/**
	 * Attach the R2 upload id to a row that does not own one yet. An attached upload also stores
	 * `now`, in milliseconds, as the last progress time of the export.
	 */
	attachUpload(
		exportId: string,
		observedZipState: string,
		uploadId: string,
		now: number,
	): Promise<boolean>;
	/** Publish completion only for the exact completed ZIP cursor and final object size. */
	complete(
		exportId: string,
		observedZipState: string,
		size: number,
	): Promise<boolean>;
	/** Record a typed failure and release pins after source reads settle. */
	fail(
		exportId: string,
		observedZipState: string,
		failure: ExportFailure,
	): Promise<void>;
	/**
	 * Keep the failure of a capture whose transaction rolled back, as a failed row with the
	 * identity `createdAt`, the time `now` and the fixed reason `failure`. It stores no source
	 * row. When a row with that identity exists, it changes nothing and gives that row. It must
	 * depend on as little stored state as possible: no counter, and no code of the capture.
	 * `null` when it could store no row.
	 */
	recordCaptureFailure(
		createdAt: string,
		now: number,
		failure: ExportFailure,
	): Promise<ExportOperationResult | null>;
	/**
	 * Store `now` as the time of a start that failed and left no export row. It is the second
	 * durable signal of a failure, and it needs no export row.
	 */
	noteFailedAttempt(now: number): Promise<void>;
	/**
	 * Give each queued or uploading export without progress since `progressBefore`, in
	 * milliseconds. It loads no manifest or cursor.
	 */
	listStalled(progressBefore: number): Promise<readonly StalledExport[]>;
	/**
	 * Mark each queued or uploading export without progress since `progressBefore` as failed
	 * with the reason `export_stalled` and the finish time `now`, and release its pins and source
	 * rows. It loads no manifest or cursor, so a row that no step can load is also recoverable.
	 * Gives the archive key and the multipart id of each ended export.
	 */
	failStalled(
		progressBefore: number,
		now: number,
	): Promise<readonly StalledExport[]>;
	/**
	 * Delete at most `limit` failed export rows that ended at or before `finishedBefore`, oldest
	 * first. Gives the count of deleted rows. It deletes no row in another state.
	 */
	pruneFailed(finishedBefore: number, limit: number): Promise<number>;
	/**
	 * Replace the stored ZIP cursor and part list of at most `limit` finished rows that still
	 * hold them: a complete row keeps its file count, and a failed row keeps nothing. Gives the
	 * count of changed rows.
	 */
	compactFinished(limit: number): Promise<number>;
	/** List durable export outcomes in newest-first order for the owner page. */
	listResults(): Promise<readonly ExportOperationResult[]>;
	/**
	 * Give one page of runs in each state with the completed totals.
	 * `now` is the time of the read in milliseconds: it decides which archives the bucket rule
	 * removed (`isExportArchiveRetained`).
	 */
	listResultPage(
		request: ExportListPageRequest,
		now: number,
	): Promise<ExportListPage>;
	/** Return key and exact size only when its export row is complete. */
	getCompletedArchive(
		exportId: string,
	): Promise<{ key: string; size: number } | null>;
}

/** Dedicated R2 backup-bucket capability for bounded multipart archive writes. */
export interface PackedArchiveStore {
	/** Start one multipart upload for the deterministic snapshot key. */
	create(key: string): Promise<string>;
	/** Upload one known-length part and return its durable R2 receipt. */
	putPart(
		key: string,
		uploadId: string,
		partNumber: number,
		bytes: Uint8Array,
	): Promise<PackedExportPart>;
	/** Complete a multipart upload from the stored receipts in part order. */
	complete(
		key: string,
		uploadId: string,
		parts: readonly PackedExportPart[],
	): Promise<number>;
	/** Find a completed object after a lost completion response. */
	head(key: string): Promise<{ key: string; size: number } | null>;
	/** Abort one known incomplete multipart upload after a typed failure. */
	abort(key: string, uploadId: string): Promise<void>;
	/** Stream one completed archive without copying it into application memory. */
	get(
		key: string,
	): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>;
}

/** Mark exact encoded archive, member, or manifest bounds as exceeded. */
export class PackedExportLimitFailure extends Error {
	/** Mark an exact encoded archive, member, or manifest bound as exceeded. */
	constructor() {
		super("Packed export exceeds its product limits");
	}
}

/** Mark R2 outcomes that need a later alarm retry instead of a false terminal failure. */
export class PackedExportStorageFailure extends Error {
	/** Preserve a retryable archive-storage boundary without exposing provider details. */
	constructor() {
		super("Packed archive storage is temporarily unavailable");
	}
}

/** Distinguish unavailable pinned source bytes from R2 archive write failures. */
export class PackedExportSourceFailure extends Error {
	/** Mark a missing or invalid immutable revision range as a typed source failure. */
	constructor() {
		super("Packed export source is unavailable");
	}
}

/**
 * A capture failed and the service could store no failed row for it. The service wrote the fixed
 * log line, and the failed-attempt signal when it could. The message is fixed and holds no
 * stored content.
 */
export class PackedExportUnrecordedFailure extends Error {
	/** Mark a failure that left no export row. */
	constructor() {
		super("Packed export failure was not recorded");
	}
}

/** Coordinates idempotent snapshot capture and bounded ZIP continuation. */
export class PackedExportService {
	private activeStep: Promise<void> | null = null;
	/** End of the last serialised stall decision or step. Each new one starts after it. */
	private serial: Promise<unknown> = Promise.resolve();

	/** Bind the snapshot authority and dedicated backup-bucket adapter for owner and scheduled exports. */
	constructor(
		private readonly repository: PackedExportRepository,
		private readonly archive: PackedArchiveStore,
	) {}

	/** Start or replay the export with one exclusive active-work reservation. */
	start(createdAt: string, now: number): Promise<ExportOperationResult>;
	/** Skip creation when another export owns the vault, for scheduled starts only. */
	start(
		createdAt: string,
		now: number,
		skipWhenBusy: true,
	): Promise<ExportOperationResult | null>;
	/**
	 * Capture or replay one timestamp identity after the repository's atomic active-work check.
	 * It first ends a stalled export, so an old active row cannot block the start. That stall
	 * decision waits for a step in flight: a step that completes the upload at this moment must
	 * end before the start can call its export stalled. A capture
	 * that fails rolls its transaction back. The service then keeps a failed row with a fixed
	 * reason and gives that failed state, so the failure is never silent.
	 *
	 * When the failed row cannot be stored, the service writes one fixed log line and stores the
	 * time of the start as a second signal that needs no row. Then it throws
	 * {@link PackedExportUnrecordedFailure}. It also throws when `now` is invalid.
	 */
	async start(
		createdAt: string,
		now: number,
		skipWhenBusy = false,
	): Promise<ExportOperationResult | null> {
		if (!Number.isSafeInteger(now) || now < 0)
			throw new Error("Invalid packed export start time");
		await this.exclusive(() => this.maintain(now));
		let work: PackedExportWork | null;
		try {
			work = skipWhenBusy
				? await this.repository.captureWhenIdle(createdAt, now)
				: await this.repository.capture(createdAt, now);
		} catch (error) {
			const failure = classifyCaptureFailure(error);
			console.warn(
				JSON.stringify({
					event_name: PACKED_EXPORT_CAPTURE_FAILED_EVENT,
					created_at: createdAt,
					failure_kind: failure.kind,
					error_name: error instanceof Error ? error.name : "unknown",
				}),
			);
			return await this.recordFailure(createdAt, now, failure);
		}
		if (!work) return null;
		if (work.status === "queued" || work.status === "uploading") {
			try {
				createZip32Cursor(archiveMembers(work), MAX_EXPORT_ARCHIVE_BYTES);
			} catch (error) {
				const failure = classifyFailure(error);
				await this.failWork(work, work.uploadId, failure);
				return ExportOperationResultSchema.parse({
					epoch: work.epoch,
					created_at: work.created_at,
					status: "failed",
					size: null,
					failure,
				});
			}
		}
		return ExportOperationResultSchema.parse(publicResult(work));
	}

	/** Check for queued or uploading work without loading file snapshots. */
	hasPending(): Promise<boolean> {
		return this.repository.hasActive();
	}

	/**
	 * Store a capture failure as a failed row and give its state. When no row can be stored, it
	 * writes the fixed log line, stores the failed-attempt signal and throws
	 * {@link PackedExportUnrecordedFailure}. The log line says if the signal is stored.
	 */
	private async recordFailure(
		createdAt: string,
		now: number,
		failure: ExportFailure,
	): Promise<ExportOperationResult> {
		try {
			const recorded = await this.repository.recordCaptureFailure(
				createdAt,
				now,
				failure,
			);
			if (recorded) return ExportOperationResultSchema.parse(recorded);
		} catch {
			// The signal and the log line below report this second failure.
		}
		let signalStored = true;
		try {
			await this.repository.noteFailedAttempt(now);
		} catch {
			signalStored = false;
		}
		console.error(
			JSON.stringify({
				event_name: PACKED_EXPORT_FAILURE_RECORD_FAILED_EVENT,
				created_at: createdAt,
				failure_kind: failure.kind,
				signal_stored: signalStored,
			}),
		);
		throw new PackedExportUnrecordedFailure();
	}

	/**
	 * Run one output-bounded step and one fixed-size multipart part at most. `now` is the time
	 * of the step in milliseconds. Before the step, an active export without progress for
	 * {@link EXPORT_STALLED_MS} becomes failed. Gives `true` while active work remains.
	 */
	async runBatch(now: number = Date.now()): Promise<boolean> {
		if (this.activeStep) {
			await this.activeStep;
			return (await this.repository.nextActive()) !== null;
		}
		const operation = this.exclusive(async () => {
			await this.maintain(now);
			await this.runOneBatch(now);
		});
		this.activeStep = operation;
		try {
			await operation;
		} finally {
			this.activeStep = null;
		}
		return (await this.repository.nextActive()) !== null;
	}

	/** List completed and failed terminal outcomes without exposing archive keys. */
	async list(): Promise<readonly ExportOperationResult[]> {
		return (await this.repository.listResults()).map((item) =>
			ExportOperationResultSchema.parse(item),
		);
	}

	/**
	 * Give one page of runs in each state, newest first, with the totals of each completed
	 * outcome. `now` is the time of the read in milliseconds. Throws a
	 * `ZodError` on a request outside the contract.
	 */
	async listPage(
		input: unknown,
		now: number = Date.now(),
	): Promise<ExportListPage> {
		return ExportListPageSchema.parse(
			await this.repository.listResultPage(
				ExportListPageRequestSchema.parse(input),
				now,
			),
		);
	}

	/**
	 * Run `work` after each earlier stall decision and step ends, and before each later one
	 * starts. A stall decision and a step never overlap, in either order. A fault of earlier work
	 * does not stop `work`.
	 */
	private exclusive<Result>(work: () => Promise<Result>): Promise<Result> {
		const run = this.serial.then(work, work);
		this.serial = run.catch(() => undefined);
		return run;
	}

	/**
	 * Do the work that keeps the exports usable before a start or a step: end a stalled export,
	 * delete one batch of old failed rows, and replace one batch of old stored cursors. A fault here must not stop the start or the step,
	 * so it gives one fixed log line and nothing else.
	 */
	private async maintain(now: number): Promise<void> {
		try {
			await this.recoverStalled(now);
			await this.repository.pruneFailed(
				// A failed row has no archive, so it goes at the age at which an archive goes.
				exportArchiveRemovedBefore(now),
				EXPORT_FAILED_PRUNE_BATCH,
			);
			await this.repository.compactFinished(EXPORT_COMPACT_BATCH);
		} catch (error) {
			console.warn(
				JSON.stringify({
					event_name: PACKED_EXPORT_MAINTENANCE_FAILED_EVENT,
					error_name: error instanceof Error ? error.name : "unknown",
				}),
			);
		}
	}

	/**
	 * End each active export without progress for {@link EXPORT_STALLED_MS} at `now`, and abort
	 * its multipart upload. A failed abort changes nothing: the bucket rule removes an
	 * incomplete upload after seven days.
	 *
	 * Before it ends an export, it reconciles a complete cursor with the bucket. The bucket can
	 * commit an archive and lose the reply. That archive is valid, so the export becomes complete
	 * and not failed. While the bucket cannot answer for a complete cursor, the export stays as
	 * it is: an archive that maybe exists must not become unreachable.
	 */
	private async recoverStalled(now: number): Promise<void> {
		const progressBefore = now - EXPORT_STALLED_MS;
		if ((await this.repository.listStalled(progressBefore)).length === 0)
			return;
		if ((await this.reconcileCompleted()) === "unknown") return;
		const stalled = await this.repository.failStalled(progressBefore, now);
		for (const item of stalled) {
			console.warn(
				JSON.stringify({
					event_name: PACKED_EXPORT_STALLED_EVENT,
					export_id: item.id,
				}),
			);
			if (!item.uploadId) continue;
			try {
				await this.archive.abort(item.objectKey, item.uploadId);
			} catch {
				// The failed export stays unavailable if R2 cannot confirm the abort.
			}
		}
	}

	/**
	 * Publish the active export as complete when its cursor is complete and the bucket holds its
	 * archive with the exact size. `done` when it became complete. `unknown` when the cursor is
	 * complete and the bucket did not answer. `none` in each other case, also for a row that no
	 * step can load.
	 */
	private async reconcileCompleted(): Promise<"done" | "unknown" | "none"> {
		let work: PackedExportWork | null;
		let expectedSize: number;
		try {
			work = await this.repository.nextActive();
			if (!work?.zipState || work.pendingPart.byteLength > 0) return "none";
			const cursor = parseZip32Cursor(work.zipState);
			if (!isZip32Complete(cursor)) return "none";
			expectedSize = cursor.archiveOffset;
		} catch {
			return "none";
		}
		let existing: { key: string; size: number } | null;
		try {
			existing = await this.archive.head(work.objectKey);
		} catch {
			console.warn(
				JSON.stringify({
					event_name: PACKED_EXPORT_STORAGE_RETRY_EVENT,
					export_id: work.id,
					step_kind: "reconcile",
					error_name: "PackedExportStorageFailure",
				}),
			);
			return "unknown";
		}
		if (
			!existing ||
			existing.key !== work.objectKey ||
			existing.size !== expectedSize
		)
			return "none";
		return (await this.repository.complete(
			work.id,
			work.zipState,
			expectedSize,
		))
			? "done"
			: "none";
	}

	/** Stream a completed archive only when SQLite and R2 agree on its exact size. */
	async getDownload(
		exportId: string,
	): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null> {
		const expected = await this.repository.getCompletedArchive(exportId);
		if (!expected) return null;
		const object = await this.archive.get(expected.key);
		if (!object) return null;
		if (object.size !== expected.size) {
			await object.body.cancel().catch(() => undefined);
			throw new Error("Packed export download size differs from its record");
		}
		return object;
	}

	/** Advance one durable export by bounded source demand and a cursor CAS at the time `now`. */
	private async runOneBatch(now: number): Promise<void> {
		const work = await this.repository.nextActive();
		if (!work) return;
		let uploadId = work.uploadId;
		let stepKind = "advance";
		try {
			const members = archiveMembers(work);
			if (work.manifestSize > MAX_EXPORT_MANIFEST_BYTES)
				throw new PackedExportLimitFailure();
			const cursor = work.zipState
				? parseZip32Cursor(work.zipState)
				: createZip32Cursor(members, MAX_EXPORT_ARCHIVE_BYTES);
			if (!uploadId) {
				stepKind = "create";
				uploadId = await this.archive.create(work.objectKey);
				if (
					!(await this.repository.attachUpload(
						work.id,
						work.zipState,
						uploadId,
						now,
					))
				) {
					await this.archive.abort(work.objectKey, uploadId);
					return;
				}
			}
			if (isZip32Complete(cursor)) {
				if (work.pendingPart.byteLength > 0) {
					if (work.pendingPart.byteLength >= EXPORT_PART_BYTES)
						throw new Error("Packed export remainder exceeds its limit");
					stepKind = "put";
					const part = await this.archive.putPart(
						work.objectKey,
						uploadId,
						work.completedParts.length + 1,
						work.pendingPart,
					);
					stepKind = "checkpoint_final_remainder";
					const saved = await this.repository.checkpoint(
						work.id,
						work.zipState,
						{
							zipState: work.zipState,
							pendingPart: new Uint8Array(),
							completedParts: [...work.completedParts, part],
						},
						now,
					);
					if (!saved) {
						console.warn(
							JSON.stringify({
								event_name: PACKED_EXPORT_CHECKPOINT_CAS_MISS_EVENT,
								export_id: work.id,
								step_kind: stepKind,
								error_name: "CheckpointCasMiss",
								error_message:
									"Packed export checkpoint compare-and-set did not save",
							}),
						);
						return;
					}
					return;
				}
				stepKind = "complete";
				await this.completeArchive(work, uploadId, cursor.archiveOffset);
				return;
			}

			const step = await advanceZip32(
				members,
				cursor,
				async (memberIndex, offset, length) => {
					stepKind = "read";
					if (memberIndex === 0)
						return await this.repository.readManifestRange(
							work.id,
							offset,
							length,
						);
					try {
						return await this.repository.readSourceRange(
							work.id,
							memberIndex - 1,
							offset,
							length,
						);
					} catch (error) {
						if (error instanceof PackedExportStorageFailure) throw error;
						throw new PackedExportSourceFailure();
					}
				},
				{
					maxOutputBytes: EXPORT_STEP_OUTPUT_BYTES,
					maxSourceReads: EXPORT_STEP_SOURCE_READS,
					maxSourceBytes: EXPORT_STEP_SOURCE_BYTES,
				},
			);
			if (
				step.bytes.byteLength > EXPORT_STEP_OUTPUT_BYTES ||
				step.sourceBytes > EXPORT_STEP_SOURCE_BYTES ||
				step.sourceReads > EXPORT_STEP_SOURCE_READS
			)
				throw new Error("Packed export step exceeded its source budget");

			const combined = appendBytes(work.pendingPart, step.bytes);
			let pendingPart = combined;
			const completedParts = [...work.completedParts];
			if (
				combined.byteLength >= EXPORT_PART_BYTES ||
				(isZip32Complete(step.cursor) && combined.byteLength > 0)
			) {
				const partSize = Math.min(combined.byteLength, EXPORT_PART_BYTES);
				stepKind = "put";
				const part = await this.archive.putPart(
					work.objectKey,
					uploadId,
					completedParts.length + 1,
					combined.slice(0, partSize),
				);
				completedParts.push(part);
				pendingPart = combined.slice(partSize);
			}
			stepKind = "checkpoint_step";
			const saved = await this.repository.checkpoint(
				work.id,
				work.zipState,
				{
					zipState: JSON.stringify(step.cursor),
					pendingPart,
					completedParts,
				},
				now,
			);
			if (!saved) {
				console.warn(
					JSON.stringify({
						event_name: PACKED_EXPORT_CHECKPOINT_CAS_MISS_EVENT,
						export_id: work.id,
						step_kind: stepKind,
						error_name: "CheckpointCasMiss",
						error_message:
							"Packed export checkpoint compare-and-set did not save",
					}),
				);
				return;
			}
		} catch (error) {
			if (error instanceof PackedExportStorageFailure) {
				console.warn(
					JSON.stringify({
						event_name: PACKED_EXPORT_STORAGE_RETRY_EVENT,
						export_id: work.id,
						step_kind: stepKind,
						error_name: "PackedExportStorageFailure",
						error_message: error.message,
					}),
				);
				return;
			}
			await this.failWork(work, uploadId, classifyFailure(error));
		}
	}

	/** Complete multipart output or recover exact-size completion after a lost reply. */
	private async completeArchive(
		work: PackedExportWork,
		uploadId: string,
		expectedSize: number,
	): Promise<void> {
		const existing = await this.archive.head(work.objectKey);
		if (existing) {
			if (existing.key !== work.objectKey || existing.size !== expectedSize)
				throw new Error("Packed export object conflicts with its checkpoint");
			await this.repository.complete(work.id, work.zipState, expectedSize);
			return;
		}
		const size = await this.archive.complete(
			work.objectKey,
			uploadId,
			work.completedParts,
		);
		if (size !== expectedSize)
			throw new Error("Packed export object size differs from its checkpoint");
		await this.repository.complete(work.id, work.zipState, size);
	}

	/** Record the typed failure after all started reads settle and abort known multipart work. */
	private async failWork(
		work: PackedExportWork,
		uploadId: string | null,
		failure: ExportFailure,
	): Promise<void> {
		if (uploadId) {
			try {
				await this.archive.abort(work.objectKey, uploadId);
			} catch {
				// The failed export stays unavailable if R2 cannot confirm the abort.
			}
		}
		await this.repository.fail(work.id, work.zipState, failure);
	}
}

/** Classify deterministic ZIP limits and missing pinned sources before hiding other faults. */
function classifyFailure(error: unknown): ExportFailure {
	if (
		error instanceof PackedExportSourceFailure ||
		error instanceof Zip32SourceFailure
	)
		return { kind: "export_source_unavailable" };
	if (
		error instanceof PackedExportLimitFailure ||
		error instanceof Zip32LimitFailure
	)
		return { kind: "export_limit_exceeded" };
	return { kind: "export_storage_unavailable" };
}

/**
 * Classify the fault of a capture. A fault without a typed kind is `export_capture_failed`: the
 * capture reads and writes SQLite only, so the archive storage is not its cause.
 */
function classifyCaptureFailure(error: unknown): ExportFailure {
	const failure = classifyFailure(error);
	return failure.kind === "export_storage_unavailable"
		? { kind: "export_capture_failed" }
		: failure;
}

/** What the exports need from the owner, as `GET /exports` gives it. */
export interface ExportAttention {
	/** True when no complete export is newer than the stale bound. */
	stale: boolean;
	/**
	 * Hours from a backup that started at its slot to the attention, when no later backup is
	 * complete: one schedule interval and its margin.
	 */
	stale_after_hours: number;
	/**
	 * The run that ended last when it failed: its identity time, the time when the service
	 * recorded the failure, and its reason. For a start that left no run, both times are the time
	 * of that start and the reason is `unknown`.
	 */
	last_failed: {
		created_at: string;
		failed_at: string;
		kind: ExportFailure["kind"] | "unknown";
	} | null;
}

/**
 * Say what the exports of one list page need from the owner at `now`, in milliseconds. The
 * rule counts from the schedule slots, not from the age of the newest export. The due slot is
 * the last slot whose start is more than {@link EXPORT_STALE_MARGIN_MS} before `now`. The
 * exports are stale when the newest complete one has an identity time at or before the slot
 * that precedes the due slot. So the hours between two slots raise nothing, and a missed slot
 * raises the attention one hour after its start: four hours after the last backup of a slot.
 * An owner export between two slots makes the next slot skip while it runs. That export
 * counts for the skipped slot, and the export of the slot after it has its own hour to end.
 * Without a complete export, the same rule uses the creation time of the Vault: a Vault with no backup at all also needs the owner. Only a new Vault is quiet, because
 * its first scheduled export is still to come.
 *
 * The last failure is the run that ended last, when it failed. A start that failed and left no
 * run counts when it is newer than each run that ended.
 */
export function exportAttention(
	page: Pick<
		ExportListPage,
		| "latest_created_at"
		| "oldest_started_at"
		| "last_terminal"
		| "last_terminal_ended_at"
		| "vault_created_at"
		| "failed_attempt_at"
	>,
	now: number,
): ExportAttention {
	const dueSlot = exportSlotStart(now - EXPORT_STALE_MARGIN_MS - 1);
	const reference =
		page.latest_created_at ?? page.vault_created_at ?? page.oldest_started_at;
	const last = page.last_terminal;
	const endedAt = page.last_terminal_ended_at;
	const attemptAt = page.failed_attempt_at;
	const unrecorded =
		attemptAt !== null &&
		(endedAt === null || Date.parse(attemptAt) > Date.parse(endedAt));
	return {
		stale:
			reference !== null &&
			Date.parse(reference) <= dueSlot - EXPORT_INTERVAL_MS,
		stale_after_hours: (EXPORT_INTERVAL_MS + EXPORT_STALE_MARGIN_MS) / HOUR_MS,
		last_failed: unrecorded
			? { created_at: attemptAt, failed_at: attemptAt, kind: "unknown" }
			: last?.status === "failed"
				? {
						created_at: last.created_at,
						failed_at: endedAt ?? last.created_at,
						kind: last.failure?.kind ?? "unknown",
					}
				: null,
	};
}

/**
 * Say if the scheduled time `scheduledTime`, in Unix milliseconds, is in an hour of the export
 * schedule: a UTC hour that the schedule interval divides (00, 03 and so on to 21). Only the
 * scheduled time of the event decides. The clock at run time and the time of the last export
 * do not, so a late or failed run moves no later slot. A trigger that fires at another hour
 * starts no export.
 */
export function isExportSlot(scheduledTime: number): boolean {
	return (
		new Date(scheduledTime).getUTCHours() % EXPORT_SCHEDULE.intervalHours === 0
	);
}

/** Give the start of the schedule slot that holds the time `at`, in Unix milliseconds. */
function exportSlotStart(at: number): number {
	return at - (at % EXPORT_INTERVAL_MS);
}

/**
 * Give the start of the first schedule slot after `now`, in Unix milliseconds. At the exact
 * start of a slot it gives the next one. An owner export and a missed slot do not move it.
 */
export function nextExportSlot(now: number): number {
	return exportSlotStart(now) + EXPORT_INTERVAL_MS;
}

/** Map captured metadata to ZIP members, with current bytes below `files/`. */
function archiveMembers(work: PackedExportWork): Zip32Member[] {
	return packedArchiveMembers(work.manifestSize, work.files);
}

/**
 * Give the ZIP members of an archive with a manifest of `manifestSize` bytes and the current
 * bytes of `files` below `files/`. Throws {@link PackedExportLimitFailure} when the manifest
 * size or the file count is outside the product limits.
 */
export function packedArchiveMembers(
	manifestSize: number,
	files: readonly Pick<PackedExportFile, "path" | "size">[],
): Zip32Member[] {
	if (
		!Number.isSafeInteger(manifestSize) ||
		manifestSize < 1 ||
		manifestSize > MAX_EXPORT_MANIFEST_BYTES
	)
		throw new PackedExportLimitFailure();
	const members: Zip32Member[] = [
		{ name: "manifest.json", size: manifestSize },
		...files.map(({ path, size }) => ({ name: `files/${path}`, size })),
	];
	if (members.length > MAX_EXPORT_FILE_COUNT + 1)
		throw new PackedExportLimitFailure();
	return members;
}

/**
 * Throw when the exact encoded archive of these members cannot fit
 * {@link MAX_EXPORT_ARCHIVE_BYTES} or the ZIP32 fields. A capture calls it before its first
 * write, so an archive that is too large costs no copy. Throws {@link PackedExportLimitFailure}
 * for each limit. Another fault of the ZIP encoder, such as an unsafe path, passes unchanged.
 */
export function assertPackedArchiveFits(
	manifestSize: number,
	files: readonly Pick<PackedExportFile, "path" | "size">[],
): void {
	const members = packedArchiveMembers(manifestSize, files);
	try {
		createZip32Cursor(members, MAX_EXPORT_ARCHIVE_BYTES);
	} catch (error) {
		if (error instanceof Zip32LimitFailure)
			throw new PackedExportLimitFailure();
		throw error;
	}
}

/** Append one bounded ZIP output chunk to the persisted multipart remainder. */
function appendBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
	const bytes = new Uint8Array(left.byteLength + right.byteLength);
	bytes.set(left);
	bytes.set(right, left.byteLength);
	return bytes;
}

/** Return the canonical protocol fields and hide SQLite cursor and key details. */
function publicResult(work: PackedExportWork): ExportOperationResult {
	return {
		epoch: work.epoch,
		created_at: work.created_at,
		status: work.status,
		size: work.size,
		failure: work.failure,
	};
}
