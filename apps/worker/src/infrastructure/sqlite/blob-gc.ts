import {
	type BlobGcCleanup,
	type BlobGcCleanupTotals,
	BlobGcCleanupTotalsSchema,
	type BlobGcStatus,
} from "@vaultwire/protocol";
import type {
	BlobGcObject,
	BlobGcRepository,
} from "@worker/application/blob-gc";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import { isBlobGcRunId } from "@worker/infrastructure/sqlite/blob-gc-id";
import {
	blobGc,
	files,
	meta,
	packedExportFiles,
	packedExports,
	revisions,
	vaultSchema,
} from "@worker/infrastructure/sqlite/schema-model";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

/** Reserve four fixed predicates so each reachability statement stays below 100 bindings. */
const SQLITE_BLOB_GC_BATCH_SIZE = 96;

/**
 * Key of the `meta` row that holds the run totals as one JSON object of the form
 * `BlobGcCleanupTotals`. The row is optional and needs no schema version: an absent row, and a row
 * that does not decode, read as {@link NO_CLEANUP_FACTS}. The row controls no removal and
 * starts no run. It only records what the runs of the owner removed.
 */
export const BLOB_GC_CLEANUP_META_KEY = "blob_gc_cleanup_v1";

/** The cleanup facts of a vault that recorded none: no run and no last cleanup. */
const NO_CLEANUP_FACTS: BlobGcCleanupTotals = Object.freeze({
	run: null,
	last: null,
});

/**
 * Key of the optional `meta` row that holds the {@link BlobGcControl} of the cleanup as one JSON
 * object. An absent row, and a row that does not decode, read as {@link NO_CONTROL}: no planned
 * automatic start, no failure and no known time of an unknown delete state. So bad data starts
 * no run and releases no delete claim.
 */
export const BLOB_GC_CONTROL_META_KEY = "blob_gc_control_v1";

/**
 * Count of failed steps in sequence after which the alarm stops its tries of a run. After the
 * limit, only a request of the owner tries again.
 */
export const BLOB_GC_RETRY_LIMIT = 8;
/** Wait in milliseconds before the first try after a failed step. Each next wait is double. */
const BLOB_GC_RETRY_BASE_MS = 60_000;
/** Longest wait in milliseconds between two tries of the alarm. */
const BLOB_GC_RETRY_MAX_MS = 3_600_000;
/**
 * Time in milliseconds that an `unknown` delete state must last before a request of the owner
 * can release its claim. The service has no proof that the earlier delete request settled, so
 * it never releases the claim by itself.
 */
export const BLOB_GC_UNKNOWN_WAIT_MS = 3_600_000;

/** Control state of the cleanup apart from the run state. Each time is in Unix milliseconds. */
interface BlobGcControl {
	/** Time of the next automatic start, or `null` when none is planned. */
	next_at: number | null;
	/** `true` while the active run is one that the service started by itself. */
	run_automatic: boolean;
	/** Count of failed steps in sequence. A step that succeeds sets it to 0. */
	failures: number;
	/** Time of the next try of the alarm. `null` without a failure and at the retry limit. */
	retry_at: number | null;
	/** Time at which an object start found the delete state `unknown`, or `null`. */
	unknown_since: number | null;
}

/** The control state of a vault that recorded none. */
const NO_CONTROL: BlobGcControl = Object.freeze({
	next_at: null,
	run_automatic: false,
	failures: 0,
	retry_at: null,
	unknown_since: null,
});

/** Persists marked blob hashes and derives reachability from authoritative reference owners. */
export class SqliteBlobGcStore implements BlobGcRepository {
	private readonly db;

	/**
	 * Bind this GC authority to the vault's native SQLite store. `now` gives the Unix time in
	 * milliseconds for the mark time and for the end time of a cleanup.
	 */
	constructor(
		storage: DurableObjectStorage,
		private readonly now: () => number = () => Date.now(),
	) {
		this.db = drizzle(storage, { schema: vaultSchema });
	}

	/** Count unreferenced objects in bounded SQL batches without writing marks. */
	async preview(objects: readonly BlobGcObject[]) {
		let count = 0;
		let bytes = 0;
		for (
			let offset = 0;
			offset < objects.length;
			offset += SQLITE_BLOB_GC_BATCH_SIZE
		) {
			const batch = objects.slice(offset, offset + SQLITE_BLOB_GC_BATCH_SIZE);
			const hashes = batch.map(({ hash }) => hash);
			const referenced = this.referencedHashes(hashes);
			for (const object of batch) {
				if (!referenced.has(object.hash)) {
					count += 1;
					bytes += object.size;
				}
			}
		}
		return { count, bytes };
	}

	/**
	 * Start a confirmed inventory with a new identity and zero freed totals when no earlier run
	 * remains active. While another run is active it changes nothing.
	 */
	async start(): Promise<void> {
		this.db.transaction((tx) => {
			startRun(tx, false);
		});
	}

	/**
	 * Start the automatic cleanup when its planned time came, and tell if a run started. The
	 * caller calls it only in the configured Vault object and only while the deployment enables
	 * the automatic cleanup.
	 *
	 * - No planned time: it stores `nextAt` and starts nothing. So the first enabled alarm, and
	 *   the first one after the switch was off, only plans.
	 * - `now` before the planned time: it changes nothing.
	 * - Planned time came: it stores `nextAt`. It starts a run only when no run is active.
	 */
	async startAutomatic(now: number, nextAt: number): Promise<boolean> {
		return this.db.transaction((tx) => {
			const control = readControl(tx);
			if (control.next_at === null) {
				writeControl(tx, { ...control, next_at: nextAt });
				return false;
			}
			if (now < control.next_at) return false;
			writeControl(tx, { ...control, next_at: nextAt });
			return startRun(tx, true);
		});
	}

	/**
	 * Remove the planned time of the automatic cleanup. The caller calls it while the deployment
	 * does not enable the automatic cleanup. It writes only when a planned time exists.
	 */
	async clearAutomaticPlan(): Promise<void> {
		this.db.transaction((tx) => {
			const control = readControl(tx);
			if (control.next_at !== null)
				writeControl(tx, { ...control, next_at: null });
		});
	}

	/**
	 * Give the retry state of the active run: `null` without a failed step or without a run.
	 * `next_at` is the time of the next try of the alarm, or `null` at {@link BLOB_GC_RETRY_LIMIT}.
	 */
	async retry(): Promise<BlobGcCleanup["retry"]> {
		return this.db.transaction((tx) => retryOf(tx));
	}

	/**
	 * Release the delete claim of an `unknown` delete state on a request of the owner, and tell
	 * if it did. It releases only when an object start recorded the state at least
	 * {@link BLOB_GC_UNKNOWN_WAIT_MS} before `now`. The marks and the phase stay, so the next
	 * batch sends the delete of the same marked hashes again, and the publication fence holds
	 * until that delete settles.
	 */
	async releaseUnknownClaim(now: number): Promise<boolean> {
		return this.db.transaction((tx) => {
			const control = readControl(tx);
			if (
				readMeta(tx, "blob_gc_delete_owner") === "" ||
				readMeta(tx, "blob_gc_delete_state") !== "unknown" ||
				control.unknown_since === null ||
				now < control.unknown_since + BLOB_GC_UNKNOWN_WAIT_MS
			)
				return false;
			writeMeta(tx, "blob_gc_delete_owner", "");
			writeMeta(tx, "blob_gc_delete_state", "");
			writeControl(tx, { ...control, unknown_since: null });
			return true;
		});
	}

	/**
	 * Report the active run, the last cleanup that ended, the automatic plan, the retry state
	 * and the stop of an `unknown` delete state. `run` is `null` while the phase is idle, also
	 * when a stored run remains from a state that did not end. `automaticEnabled` is the switch
	 * of the deployment: without it, the report gives no planned time. A read writes no row.
	 */
	async cleanup(automaticEnabled: boolean): Promise<BlobGcCleanup> {
		return this.db.transaction((tx) => {
			const facts = readCleanup(tx);
			const control = readControl(tx);
			const idle = readMeta(tx, "blob_gc_phase") === "idle";
			const unknown =
				readMeta(tx, "blob_gc_delete_owner") !== "" &&
				readMeta(tx, "blob_gc_delete_state") === "unknown";
			return {
				last: facts.last,
				run: idle ? null : (facts.run ?? { freed_count: 0, freed_bytes: 0 }),
				automatic: {
					enabled: automaticEnabled,
					next_at: automaticEnabled ? control.next_at : null,
				},
				retry: retryOf(tx),
				stopped: unknown
					? {
							continue_at:
								control.unknown_since === null
									? null
									: control.unknown_since + BLOB_GC_UNKNOWN_WAIT_MS,
						}
					: null,
			};
		});
	}

	/** Read the durable run identity, phase, and opaque R2 continuation cursor. */
	async runState(): Promise<{
		runId: string | null;
		phase: BlobGcStatus["phase"];
		cursor: string | null;
	}> {
		return this.db.transaction((tx) => {
			const phase = readMeta(tx, "blob_gc_phase");
			if (phase !== "idle" && phase !== "marking" && phase !== "deleting")
				throw new Error("Invalid blob-GC phase");
			const runId = readMeta(tx, "blob_gc_run_id");
			if (
				(phase === "idle" && runId !== "") ||
				(phase !== "idle" && !isBlobGcRunId(runId))
			)
				throw new Error("Invalid blob-GC run identity");
			const cursor = readMeta(tx, "blob_gc_cursor");
			return {
				runId: phase === "idle" ? null : runId,
				phase,
				cursor: phase === "marking" && cursor !== "" ? cursor : null,
			};
		});
	}

	/** Persist failure only while the failed inventory page still owns the current state. */
	async recordInventoryFailure(
		runId: string,
		cursor: string | null,
	): Promise<void> {
		this.db.transaction((tx) => {
			if (
				readMeta(tx, "blob_gc_phase") !== "marking" ||
				readMeta(tx, "blob_gc_run_id") !== runId ||
				readMeta(tx, "blob_gc_cursor") !== (cursor ?? "")
			)
				return;
			writeMeta(tx, "blob_gc_failure", "blob_gc_unavailable");
			countFailure(tx, this.now());
		});
	}

	/** Apply references and advance only when the observed run, phase, and cursor still match. */
	async markAndAdvance(
		runId: string,
		cursor: string | null,
		objects: readonly BlobGcObject[],
		nextCursor: string | null,
	): Promise<boolean> {
		return this.db.transaction((tx) => {
			if (
				readMeta(tx, "blob_gc_phase") !== "marking" ||
				readMeta(tx, "blob_gc_run_id") !== runId ||
				readMeta(tx, "blob_gc_cursor") !== (cursor ?? "")
			)
				return false;
			const markedAt = this.now();
			let inserted = 0;
			for (
				let offset = 0;
				offset < objects.length;
				offset += SQLITE_BLOB_GC_BATCH_SIZE
			) {
				const batch = objects.slice(offset, offset + SQLITE_BLOB_GC_BATCH_SIZE);
				const hashes = batch.map(({ hash }) => hash);
				const referenced = this.referencedHashes(hashes, tx);
				const alreadyMarked = new Set(
					tx
						.select({ hash: blobGc.hash })
						.from(blobGc)
						.where(inArray(blobGc.hash, hashes))
						.all()
						.map(({ hash }) => hash),
				);
				for (const object of batch) {
					if (referenced.has(object.hash) || alreadyMarked.has(object.hash))
						continue;
					tx.insert(blobGc)
						.values({
							hash: object.hash,
							size: object.size,
							markedAt,
						})
						.run();
					inserted += 1;
				}
			}
			if (inserted > 0) incrementGeneration(tx);
			writeMeta(tx, "blob_gc_cursor", nextCursor ?? "");
			if (nextCursor === null) writeMeta(tx, "blob_gc_phase", "deleting");
			writeMeta(tx, "blob_gc_failure", "");
			clearFailures(tx);
			return true;
		});
	}

	/**
	 * Settle a persisted delete claim when a new Durable Object instance starts.
	 *
	 * A claim with no mark left ends the run here, without an owner action. This is safe: marks
	 * are removed only by {@link clear}, which releases the claim in the same transaction, and
	 * no mark is added in the delete phase. So a claim with no mark was taken with no mark, and
	 * the service sent no delete request under it.
	 *
	 * A claim with marks becomes `unknown`: the service has no proof that its delete request
	 * settled. The first start that finds this state records the time, so the owner can
	 * continue after {@link BLOB_GC_UNKNOWN_WAIT_MS} ({@link releaseUnknownClaim}).
	 */
	markInterruptedDeleteUnknown(): void {
		this.db.transaction((tx) => {
			if (readMeta(tx, "blob_gc_delete_owner") === "") return;
			const marked =
				tx.select({ hash: blobGc.hash }).from(blobGc).limit(1).all().length > 0;
			if (!marked && readMeta(tx, "blob_gc_phase") === "deleting") {
				finishRun(tx, this.now());
				return;
			}
			if (readMeta(tx, "blob_gc_delete_state") === "active")
				writeMeta(tx, "blob_gc_delete_state", "unknown");
			const control = readControl(tx);
			if (control.unknown_since === null)
				writeControl(tx, { ...control, unknown_since: this.now() });
		});
	}

	/**
	 * Take the durable delete claim for the next batch of marks, and give the objects that the
	 * caller deletes. The claim has no timeout and holds across the full R2 request.
	 *
	 * The transaction of the claim checks each mark of the batch again against the references
	 * ({@link referencedHashes}): a current file, a kept version and a backup in progress. It
	 * removes the mark of an object in use and advances the publication generation, and it
	 * never gives that object. So the decision to delete reads the references of this instant,
	 * not those of the time of the mark. After it, the mark refuses each publication of that
	 * content until the delete settles.
	 *
	 * The result is `null`, and no claim is taken, while another caller holds the claim, outside
	 * the delete phase, and when each object of this batch is in use while other marks stay. The
	 * next call then reads the next marks. The result is empty, with the claim, when no mark
	 * stays: the caller then ends the run ({@link finish}).
	 */
	async claimDeleteBatch(
		owner: string,
	): Promise<readonly BlobGcObject[] | null> {
		if (!isBlobGcRunId(owner)) throw new Error("Invalid blob-GC delete owner");
		return this.db.transaction((tx) => {
			if (
				readMeta(tx, "blob_gc_phase") !== "deleting" ||
				readMeta(tx, "blob_gc_delete_owner") !== ""
			)
				return null;
			const marked = tx
				.select({ hash: blobGc.hash, size: blobGc.size })
				.from(blobGc)
				.orderBy(blobGc.hash)
				.limit(SQLITE_BLOB_GC_BATCH_SIZE)
				.all();
			const used = this.referencedHashes(
				marked.map(({ hash }) => hash),
				tx,
			);
			const unused = marked.filter(({ hash }) => !used.has(hash));
			if (used.size > 0) {
				tx.delete(blobGc)
					.where(inArray(blobGc.hash, [...used]))
					.run();
				incrementGeneration(tx);
				const left =
					tx.select({ hash: blobGc.hash }).from(blobGc).limit(1).all().length >
					0;
				if (unused.length === 0 && left) return null;
			}
			writeMeta(tx, "blob_gc_delete_owner", owner);
			writeMeta(tx, "blob_gc_delete_state", "active");
			return unused;
		});
	}

	/** Keep a typed failure and release only the caller's settled delete claim. */
	async recordFailure(owner?: string): Promise<void> {
		this.db.transaction((tx) => {
			if (owner !== undefined) {
				if (readMeta(tx, "blob_gc_delete_owner") !== owner) return;
				writeMeta(tx, "blob_gc_delete_owner", "");
				writeMeta(tx, "blob_gc_delete_state", "");
			}
			writeMeta(tx, "blob_gc_failure", "blob_gc_unavailable");
			countFailure(tx, this.now());
		});
	}

	/**
	 * Clear exact marks and release the delete claim in the same transaction. The transaction
	 * also adds each cleared mark to the freed totals of the run. The caller clears only after
	 * the object store confirmed the delete, so a failed delete counts nothing.
	 */
	async clear(objects: readonly BlobGcObject[], owner: string): Promise<void> {
		this.db.transaction((tx) => {
			if (readMeta(tx, "blob_gc_delete_owner") !== owner)
				throw new Error("Blob-GC delete claim changed before settlement");
			let removed = false;
			let freedCount = 0;
			let freedBytes = 0;
			for (const object of objects) {
				const current = tx
					.select({ hash: blobGc.hash })
					.from(blobGc)
					.where(
						and(eq(blobGc.hash, object.hash), eq(blobGc.size, object.size)),
					)
					.all()[0];
				if (!current) continue;
				tx.delete(blobGc)
					.where(
						and(eq(blobGc.hash, object.hash), eq(blobGc.size, object.size)),
					)
					.run();
				removed = true;
				freedCount += 1;
				freedBytes += object.size;
			}
			if (removed) {
				incrementGeneration(tx);
				const facts = readCleanup(tx);
				writeCleanup(tx, {
					...facts,
					run: {
						freed_count: (facts.run?.freed_count ?? 0) + freedCount,
						freed_bytes: (facts.run?.freed_bytes ?? 0) + freedBytes,
					},
				});
			}
			writeMeta(tx, "blob_gc_delete_owner", "");
			writeMeta(tx, "blob_gc_delete_state", "");
			writeMeta(tx, "blob_gc_failure", "");
			clearFailures(tx);
		});
	}

	/**
	 * Finish only when this delete owner holds the fence and no marks remain. The transaction
	 * also records the run as the last cleanup ({@link finishRun}).
	 */
	async finish(owner: string): Promise<void> {
		this.db.transaction((tx) => {
			if (
				readMeta(tx, "blob_gc_phase") !== "deleting" ||
				readMeta(tx, "blob_gc_delete_owner") !== owner ||
				tx.select({ hash: blobGc.hash }).from(blobGc).limit(1).all().length > 0
			)
				throw new Error("Blob-GC run cannot finish before delete settlement");
			finishRun(tx, this.now());
		});
	}

	/** Report phase, delete state, failure, and durable mark totals. */
	async status(): Promise<BlobGcStatus> {
		return this.db.transaction((tx) => {
			const row = tx
				.select({
					count: sql<number>`count(*)`,
					bytes: sql<number>`coalesce(sum(${blobGc.size}), 0)`,
				})
				.from(blobGc)
				.all()[0];
			const phase = readMeta(tx, "blob_gc_phase");
			if (phase !== "idle" && phase !== "marking" && phase !== "deleting")
				throw new Error("Invalid blob-GC phase");
			const failure = readMeta(tx, "blob_gc_failure");
			if (failure !== "" && failure !== "blob_gc_unavailable")
				throw new Error("Invalid blob-GC failure");
			const deleteOwner = readMeta(tx, "blob_gc_delete_owner");
			const deleteState = readMeta(tx, "blob_gc_delete_state");
			if (
				(deleteOwner === "" && deleteState !== "") ||
				(deleteOwner !== "" &&
					deleteState !== "active" &&
					deleteState !== "unknown")
			)
				throw new Error("Invalid blob-GC delete state");
			return {
				phase,
				marked_count: row?.count ?? 0,
				marked_bytes: row?.bytes ?? 0,
				delete_state:
					deleteOwner === ""
						? "idle"
						: deleteState === "active"
							? "active"
							: "unknown",
				failure: failure === "" ? null : failure,
			};
		});
	}

	/** Select candidate hashes referenced by current files, retained revisions, or active exports. */
	private referencedHashes(
		hashes: readonly string[],
		tx: VaultTransaction | typeof this.db = this.db,
	): Set<string> {
		if (hashes.length === 0) return new Set();
		const values = new Set<string>();
		for (const row of tx
			.selectDistinct({ hash: files.blobHash })
			.from(files)
			.where(and(eq(files.deleted, 0), inArray(files.blobHash, hashes)))
			.all())
			if (row.hash) values.add(row.hash);
		for (const row of tx
			.selectDistinct({ hash: revisions.blobHash })
			.from(revisions)
			.where(inArray(revisions.blobHash, hashes))
			.all())
			if (row.hash) values.add(row.hash);
		for (const row of tx
			.selectDistinct({ hash: packedExportFiles.hash })
			.from(packedExportFiles)
			.innerJoin(
				packedExports,
				eq(packedExports.id, packedExportFiles.exportId),
			)
			.where(
				and(
					inArray(packedExportFiles.hash, hashes),
					or(
						eq(packedExports.status, "queued"),
						eq(packedExports.status, "uploading"),
					),
					or(
						eq(packedExportFiles.sourceType, "revision_blob"),
						eq(packedExportFiles.sourceType, "snapshot_blob"),
					),
				),
			)
			.all())
			values.add(row.hash);
		return values;
	}
}

/** Read one present blob-GC metadata value from the active transaction. */
function readMeta(tx: VaultTransaction, key: string): string {
	const value = tx
		.select({ value: meta.value })
		.from(meta)
		.where(eq(meta.key, key))
		.all()[0]?.value;
	if (value === undefined) throw new Error(`Missing blob-GC metadata: ${key}`);
	return value;
}

/** Write one blob-GC control value in the caller's atomic transaction. */
function writeMeta(tx: VaultTransaction, key: string, value: string): void {
	tx.update(meta).set({ value }).where(eq(meta.key, key)).run();
}

/**
 * Start a run with a new identity and zero freed totals, and give `true`. While another run is
 * active it changes nothing and gives `false`. `automatic` tells if the service started the run
 * by itself. A new run starts with no counted failure.
 */
function startRun(tx: VaultTransaction, automatic: boolean): boolean {
	if (readMeta(tx, "blob_gc_phase") !== "idle") return false;
	writeMeta(tx, "blob_gc_phase", "marking");
	writeMeta(tx, "blob_gc_cursor", "");
	writeMeta(tx, "blob_gc_run_id", crypto.randomUUID());
	writeMeta(tx, "blob_gc_failure", "");
	writeCleanup(tx, {
		...readCleanup(tx),
		run: { freed_count: 0, freed_bytes: 0 },
	});
	writeControl(tx, {
		...readControl(tx),
		run_automatic: automatic,
		failures: 0,
		retry_at: null,
	});
	return true;
}

/**
 * End the run in the caller's transaction: idle phase, no claim, no failure. It records the run
 * as the last cleanup with the end time `now` and the freed totals. An automatic run that
 * removed nothing keeps the earlier last cleanup, so an empty nightly run hides no fact.
 */
function finishRun(tx: VaultTransaction, now: number): void {
	writeMeta(tx, "blob_gc_phase", "idle");
	writeMeta(tx, "blob_gc_cursor", "");
	writeMeta(tx, "blob_gc_run_id", "");
	writeMeta(tx, "blob_gc_failure", "");
	writeMeta(tx, "blob_gc_delete_owner", "");
	writeMeta(tx, "blob_gc_delete_state", "");
	const facts = readCleanup(tx);
	const control = readControl(tx);
	const freedCount = facts.run?.freed_count ?? 0;
	writeCleanup(tx, {
		run: null,
		last:
			control.run_automatic && freedCount === 0
				? facts.last
				: {
						finished_at: now,
						freed_count: freedCount,
						freed_bytes: facts.run?.freed_bytes ?? 0,
					},
	});
	writeControl(tx, {
		...control,
		run_automatic: false,
		failures: 0,
		retry_at: null,
		unknown_since: null,
	});
}

/**
 * Count one failed step and plan the next try of the alarm: 1 minute after the first failure,
 * then double for each next one, at most {@link BLOB_GC_RETRY_MAX_MS}. At
 * {@link BLOB_GC_RETRY_LIMIT} it plans no try.
 */
function countFailure(tx: VaultTransaction, now: number): void {
	const control = readControl(tx);
	const failures = control.failures + 1;
	writeControl(tx, {
		...control,
		failures,
		retry_at:
			failures >= BLOB_GC_RETRY_LIMIT
				? null
				: now +
					Math.min(
						BLOB_GC_RETRY_BASE_MS * 2 ** (failures - 1),
						BLOB_GC_RETRY_MAX_MS,
					),
	});
}

/** Record that a step succeeded: no counted failure and no planned try. It writes only then. */
function clearFailures(tx: VaultTransaction): void {
	const control = readControl(tx);
	if (control.failures !== 0 || control.retry_at !== null)
		writeControl(tx, { ...control, failures: 0, retry_at: null });
}

/** Give the retry state of the active run, or `null` without a run or without a failure. */
function retryOf(tx: VaultTransaction): BlobGcCleanup["retry"] {
	const control = readControl(tx);
	if (readMeta(tx, "blob_gc_phase") === "idle" || control.failures === 0)
		return null;
	return { failures: control.failures, next_at: control.retry_at };
}

/** Tell if `value` is a time in Unix milliseconds or `null`. */
function isTimeOrNull(value: unknown): value is number | null {
	return value === null || (Number.isSafeInteger(value) && Number(value) >= 0);
}

/**
 * Read the stored control state. An absent row, text that is not JSON and a value of another
 * form give {@link NO_CONTROL}.
 */
function readControl(tx: VaultTransaction): BlobGcControl {
	const value = tx
		.select({ value: meta.value })
		.from(meta)
		.where(eq(meta.key, BLOB_GC_CONTROL_META_KEY))
		.all()[0]?.value;
	if (value === undefined) return NO_CONTROL;
	try {
		const parsed: unknown = JSON.parse(value);
		if (typeof parsed !== "object" || parsed === null) return NO_CONTROL;
		const { next_at, run_automatic, failures, retry_at, unknown_since } =
			parsed as Record<string, unknown>;
		if (
			!isTimeOrNull(next_at) ||
			typeof run_automatic !== "boolean" ||
			typeof failures !== "number" ||
			!Number.isSafeInteger(failures) ||
			failures < 0 ||
			!isTimeOrNull(retry_at) ||
			!isTimeOrNull(unknown_since)
		)
			return NO_CONTROL;
		return { next_at, run_automatic, failures, retry_at, unknown_since };
	} catch {
		return NO_CONTROL;
	}
}

/** Store the control state in the caller's transaction. It makes the row when it is absent. */
function writeControl(tx: VaultTransaction, control: BlobGcControl): void {
	const value = JSON.stringify(control);
	tx.insert(meta)
		.values({ key: BLOB_GC_CONTROL_META_KEY, value })
		.onConflictDoUpdate({ target: meta.key, set: { value } })
		.run();
}

/**
 * Read the stored cleanup facts. An absent row, text that is not JSON and a value of another
 * form give {@link NO_CLEANUP_FACTS}, so bad data fails no read.
 */
function readCleanup(tx: VaultTransaction): BlobGcCleanupTotals {
	const value = tx
		.select({ value: meta.value })
		.from(meta)
		.where(eq(meta.key, BLOB_GC_CLEANUP_META_KEY))
		.all()[0]?.value;
	if (value === undefined) return NO_CLEANUP_FACTS;
	try {
		const parsed = BlobGcCleanupTotalsSchema.safeParse(JSON.parse(value));
		return parsed.success ? parsed.data : NO_CLEANUP_FACTS;
	} catch {
		return NO_CLEANUP_FACTS;
	}
}

/** Store the cleanup facts in the caller's transaction. It makes the row when it is absent. */
function writeCleanup(tx: VaultTransaction, facts: BlobGcCleanupTotals): void {
	const value = JSON.stringify(BlobGcCleanupTotalsSchema.parse(facts));
	tx.insert(meta)
		.values({ key: BLOB_GC_CLEANUP_META_KEY, value })
		.onConflictDoUpdate({ target: meta.key, set: { value } })
		.run();
}

/** Parse a canonical, nonnegative publication-fence generation from metadata. */
function parseGeneration(value: string | undefined): number {
	const generation = Number(value);
	if (
		value === undefined ||
		!Number.isSafeInteger(generation) ||
		generation < 0 ||
		String(generation) !== value
	)
		throw new Error("Invalid blob-GC publication generation");
	return generation;
}

/** Advance the durable publication fence in the same transaction as mark changes. */
function incrementGeneration(tx: VaultTransaction): void {
	const row = tx
		.select({ value: meta.value })
		.from(meta)
		.where(eq(meta.key, "blob_gc_generation"))
		.all()[0];
	const current = parseGeneration(row?.value);
	if (!Number.isSafeInteger(current + 1))
		throw new Error("Blob-GC generation limit reached");
	tx.update(meta)
		.set({ value: String(current + 1) })
		.where(eq(meta.key, "blob_gc_generation"))
		.run();
}
