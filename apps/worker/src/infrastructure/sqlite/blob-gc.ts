import {
	BLOB_GC_LIMITS,
	type BlobGcCleanup,
	BlobGcCleanupSchema,
	type BlobGcCleanupTotals,
	BlobGcCleanupTotalsSchema,
	type BlobGcPreview,
	BlobGcPreviewSchema,
	type BlobGcStatus,
	blobGcReportCeiling,
} from "@vaultwire/protocol";
import type {
	BlobGcObject,
	BlobGcPosition,
	BlobGcReportKey,
	BlobGcRepository,
} from "@worker/application/blob-gc";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import { isBlobGcRunId } from "@worker/infrastructure/sqlite/blob-gc-id";
import {
	changeIdentityText,
	prunedChangeIdentity,
	sha256Hex,
} from "@worker/infrastructure/sqlite/change-identity";
import {
	blobGc,
	changes,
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

/**
 * Largest count of files that a run removes without the exact numbers that the owner confirmed.
 * An automatic run that selects more removes nothing.
 */
export const BLOB_GC_MAX_COUNT = BLOB_GC_LIMITS.maxCount;
/**
 * A run that selects more than one file in this count of listed files, which is 20 percent,
 * needs the exact numbers that the owner confirmed.
 */
const BLOB_GC_MAX_SHARE_DIVISOR = BLOB_GC_LIMITS.shareDivisor;
/** Count of selected files up to which the share rule does not apply, for a small storage. */
const BLOB_GC_SHARE_FLOOR = BLOB_GC_LIMITS.shareFloor;
/** Largest count of files that one automatic run removes. The next night removes the next ones. */
export const BLOB_GC_NIGHT_CAP = BLOB_GC_LIMITS.nightCap;
/**
 * Count of listed files for each current file of the vault above which no run removes a file.
 * A vault with no current file, or with almost none, beside a storage with many files is the
 * sign of a Vault object that reads the wrong database.
 */
const BLOB_GC_LISTED_PER_FILE = 100;

/** The report of an automatic run that only counted, as the cleanup facts give it. */
type BlobGcReport = NonNullable<BlobGcCleanup["report"]>;

/** Tell if `confirmed` names exactly the stored `report`: its time and its totals. */
function sameReport(
	{ report, activation }: BlobGcControl,
	confirmed: BlobGcReportKey | null,
): boolean {
	return (
		report !== null &&
		confirmed !== null &&
		activation !== null &&
		activation === confirmed.activation &&
		report.at === confirmed.at &&
		report.count === confirmed.count &&
		report.bytes === confirmed.bytes
	);
}
/** The refusal of the last run, as the cleanup facts give it. */
type BlobGcRefusal = NonNullable<BlobGcCleanup["refusal"]>;

/** Control state of the cleanup apart from the run state. Each time is in Unix milliseconds. */
interface BlobGcControl {
	/** Random id of this plan, its report and each automatic step. A restart keeps the id. */
	activation: string | null;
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
	/** The activation still needs a report that passed the selection limits. */
	report_due: boolean;
	/** `true` while the active run only reports: it writes no mark and removes nothing. */
	run_report: boolean;
	/** Count of the files that the active run listed so far, new ones included. */
	listed: number;
	/** Count of the files that the active run found without a reference so far. */
	candidates: number;
	/** Bytes of the files that the active run found without a reference so far. */
	candidate_bytes: number;
	/** The numbers that the owner confirmed for the active run, or `null`. */
	confirm: BlobGcPreview | null;
	/** Result of the last automatic run that only counted, or `null`. */
	report: BlobGcReport | null;
	/** Refusal of the last run, or `null`. */
	refusal: BlobGcRefusal | null;
	/** The UTC day, in days from the Unix epoch, that `day_deleted` counts. `null` before a count. */
	day: number | null;
	/** Count of the files that the automatic runs removed in the UTC day `day`. */
	day_deleted: number;
}

/** The control state of a vault that recorded none. */
const NO_CONTROL: BlobGcControl = Object.freeze({
	activation: null,
	next_at: null,
	run_automatic: false,
	failures: 0,
	retry_at: null,
	unknown_since: null,
	report_due: false,
	run_report: false,
	listed: 0,
	candidates: 0,
	candidate_bytes: 0,
	confirm: null,
	report: null,
	refusal: null,
	day: null,
	day_deleted: 0,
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
	 * remains active. While another run is active it changes nothing. `confirm` holds the count
	 * and the bytes of the unused files that the owner read and confirmed: only with the exact
	 * numbers does the run remove more than its safety limit ({@link markAndAdvance}).
	 */
	async start(confirm?: BlobGcPreview): Promise<void> {
		this.db.transaction((tx) => {
			startRun(tx, { automatic: false, report: false, confirm });
		});
	}

	/**
	 * Start the automatic cleanup when its planned time came, and tell if a run started. The
	 * caller calls it only in the configured Vault object and only while the deployment enables
	 * the automatic cleanup.
	 *
	 * - No plan or no activation id: store `nextAt` with a new random id. The first enabled alarm, and
	 *   the first one after the switch was off, only plans. It also makes the first run a report
	 *   run.
	 * - `now` before the planned time: it changes nothing.
	 * - Planned time came: it stores `nextAt`. It starts a run only when no run is active.
	 *
	 * `confirmed` is the report that the owner confirmed, from the guard outside the database,
	 * or `null`. The run can remove files only when `confirmed` names exactly the stored report.
	 * Else the run only reports: it writes no mark, removes nothing and stores a new report. So
	 * the first run after a plan reports, and each later run reports until the owner confirms.
	 */
	async startAutomatic(
		now: number,
		nextAt: number,
		confirmed: BlobGcReportKey | null,
	): Promise<boolean> {
		return this.db.transaction((tx) => {
			const control = readControl(tx);
			if (control.next_at === null || control.activation === null) {
				if (control.run_automatic) return false;
				writeControl(tx, {
					...control,
					activation: crypto.randomUUID(),
					next_at: nextAt,
					report_due: true,
					report: null,
				});
				return false;
			}
			if (now < control.next_at) return false;
			writeControl(tx, { ...control, next_at: nextAt });
			return startRun(tx, {
				automatic: true,
				report: control.report_due || !sameReport(control, confirmed),
			});
		});
	}

	/** Read the eligible report and its private plan id together. A refused report has no key. */
	reportKey(): BlobGcReportKey | null {
		return this.db.transaction((tx) => {
			const { activation, report, report_due } = readControl(tx);
			if (!activation || !report || report_due) return null;
			const { at, count, bytes } = report;
			return { activation, at, count, bytes };
		});
	}

	/**
	 * Tell if the active run can go on with `confirmed`, the report that the owner confirmed.
	 * An automatic run that can remove files needs the confirmation of the stored report at
	 * each step. Without it the run ends here with no more removal: the marks leave and the
	 * publication generation advances. A run with an open delete claim stays until its request
	 * settles, and it also gets `false`. A report run, a run of the owner and no run give `true`.
	 */
	async reportGate(confirmed: BlobGcReportKey | null): Promise<boolean> {
		return this.db.transaction((tx) => {
			const control = readControl(tx);
			if (
				readMeta(tx, "blob_gc_phase") === "idle" ||
				!control.run_automatic ||
				control.run_report ||
				sameReport(control, confirmed)
			)
				return true;
			if (readMeta(tx, "blob_gc_delete_owner") === "")
				abandonRun(tx, this.now(), null);
			return false;
		});
	}

	/**
	 * Stop the automatic cleanup. The caller calls it at each alarm while the deployment does
	 * not let the service start a cleanup. It removes the planned time and the report, so a
	 * later activation starts with a report run again. It also ends an automatic run that is
	 * active: the marks leave, the publication generation advances, and the phase is idle. With
	 * `all`, it ends a run of the owner in the same way: the caller sets it while the deployment
	 * lets no cleanup run. A run with an open delete claim stays until that request settles. It
	 * writes only when something changes. It gives `true` when it removed a plan or a report:
	 * the caller then also removes the confirmation of the report.
	 */
	async stopAutomatic(all = false): Promise<boolean> {
		return this.db.transaction((tx) => {
			const control = readControl(tx);
			const planned =
				control.activation !== null ||
				control.next_at !== null ||
				control.report_due ||
				control.report !== null;
			if (planned)
				writeControl(tx, {
					...control,
					activation: null,
					next_at: null,
					report_due: false,
					report: null,
				});
			if (
				(all || control.run_automatic) &&
				readMeta(tx, "blob_gc_phase") !== "idle" &&
				readMeta(tx, "blob_gc_delete_owner") === ""
			)
				abandonRun(tx, this.now(), null);
			return planned;
		});
	}

	/**
	 * Give the position of the database for the guard: the epoch, the head sequence and the
	 * identity of the change row at the head sequence ({@link changeIdentity}).
	 */
	async position(): Promise<BlobGcPosition> {
		const { epoch, headSeq } = this.db.transaction((tx) => ({
			epoch: readMeta(tx, "epoch"),
			headSeq: parseGeneration(readMeta(tx, "head_seq")),
		}));
		return { epoch, headSeq, headId: await this.changeIdentity(headSeq) };
	}

	/**
	 * Give the identity of the change row at `seq`: the SHA-256 digest of each column of the
	 * row, as lowercase hexadecimal text. Two databases give the same identity only for the same
	 * change, so a database that was restored and then changed gives another one at a sequence
	 * that both have. The digest holds no readable text of the row. Retention keeps the identity
	 * of the last row that it removed, so that row still answers. `null` when the database has
	 * no row at `seq` and did not keep it: the sequence is not used, or retention removed a
	 * later row also.
	 */
	async changeIdentity(seq: number): Promise<string | null> {
		return this.db.transaction((tx) => {
			const row = tx
				.select()
				.from(changes)
				.where(eq(changes.seq, seq))
				.all()[0];
			return row
				? sha256Hex(changeIdentityText(row))
				: prunedChangeIdentity(tx, seq);
		});
	}

	/**
	 * End the active run without a removal, because the guard refuses the database. A run with
	 * an open delete claim stays, because its request can still settle, and it gets no next
	 * batch while the refusal lasts. The refusal itself is latched in the bucket guard, where a
	 * restore of the database cannot remove it.
	 */
	async refuseRestored(): Promise<void> {
		this.db.transaction((tx) => {
			if (
				readMeta(tx, "blob_gc_phase") !== "idle" &&
				readMeta(tx, "blob_gc_delete_owner") === ""
			)
				abandonRun(tx, this.now(), null);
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
	 * of the deployment, and `confirmed` is its second setting, which confirms that no other
	 * vault keeps files in the storage: without both, the report gives no planned time. It also
	 * gives the report of the first automatic run and the refusal of the last run. The held
	 * contents and the refusal of a database are in the bucket guard and not in the database:
	 * `held` is empty and `held_count` is `null` here, and the caller adds the guard facts. A
	 * read writes no row.
	 */
	async cleanup(
		automaticEnabled: boolean,
		confirmed = true,
		confirmation: BlobGcReportKey | null = null,
	): Promise<BlobGcCleanup> {
		return this.db.transaction((tx) => {
			const facts = readCleanup(tx);
			const control = readControl(tx);
			const { report } = control;
			const idle = readMeta(tx, "blob_gc_phase") === "idle";
			const unknown =
				readMeta(tx, "blob_gc_delete_owner") !== "" &&
				readMeta(tx, "blob_gc_delete_state") === "unknown";
			return {
				last: facts.last,
				run: idle ? null : (facts.run ?? { freed_count: 0, freed_bytes: 0 }),
				automatic: {
					enabled: automaticEnabled,
					confirmed,
					next_at: automaticEnabled && confirmed ? control.next_at : null,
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
				report,
				refusal: control.refusal,
				held: [],
				held_count: null,
				held_all_until: null,
				report_state:
					report === null
						? "none"
						: control.report_due
							? "refused"
							: automaticEnabled &&
									confirmed &&
									sameReport(control, confirmation)
								? "confirmed"
								: "waiting",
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

	/**
	 * Apply references and advance only when the observed run, phase, and cursor still match.
	 * `objects` are the files of the page that are old enough, and `listed` is the count of each
	 * file of the page, new ones included.
	 *
	 * It counts each object without a reference as selected. It writes a mark for it, except in
	 * a report run, which writes none, and in an automatic run from the delete budget that the
	 * UTC day has left on ({@link dayBudget}).
	 *
	 * At the last page, the same transaction applies the safety rules to the whole selection,
	 * before a delete phase can start:
	 *
	 * 1. The storage has files, and the vault has no current file or fewer than one for each
	 *    {@link BLOB_GC_LISTED_PER_FILE} listed files: the run ends with the refusal `few_files`.
	 * 2. The selection has more than {@link BLOB_GC_MAX_COUNT} files, or more than
	 *    {@link BLOB_GC_SHARE_FLOOR} files and more than one fifth of the listed files: the run
	 *    ends with the refusal `too_many`. A run of the owner goes on when the owner confirmed
	 *    exactly the count and the bytes of the selection.
	 * 3. A report run stores its report and ends.
	 * 4. An automatic run that exceeds the confirmed report ceiling
	 *    ({@link blobGcReportCeiling}) stores a new report and ends. The owner must confirm that one.
	 *
	 * A run that ends here removes its marks and deletes nothing.
	 */
	async markAndAdvance(
		runId: string,
		cursor: string | null,
		objects: readonly BlobGcObject[],
		nextCursor: string | null,
		listed: number = objects.length,
	): Promise<boolean> {
		return this.db.transaction((tx) => {
			if (
				readMeta(tx, "blob_gc_phase") !== "marking" ||
				readMeta(tx, "blob_gc_run_id") !== runId ||
				readMeta(tx, "blob_gc_cursor") !== (cursor ?? "")
			)
				return false;
			const markedAt = this.now();
			const before = readControl(tx);
			const budget = dayBudget(before, markedAt);
			let marked =
				tx.select({ count: sql<number>`count(*)` }).from(blobGc).all()[0]
					?.count ?? 0;
			let inserted = 0;
			let candidates = 0;
			let candidateBytes = 0;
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
					if (referenced.has(object.hash)) continue;
					candidates += 1;
					candidateBytes += object.size;
					if (
						alreadyMarked.has(object.hash) ||
						before.run_report ||
						(before.run_automatic && marked >= budget)
					)
						continue;
					tx.insert(blobGc)
						.values({
							hash: object.hash,
							size: object.size,
							markedAt,
						})
						.run();
					inserted += 1;
					marked += 1;
				}
			}
			if (inserted > 0) incrementGeneration(tx);
			const control: BlobGcControl = {
				...before,
				listed: before.listed + listed,
				candidates: before.candidates + candidates,
				candidate_bytes: before.candidate_bytes + candidateBytes,
				failures: 0,
				retry_at: null,
			};
			writeControl(tx, control);
			writeMeta(tx, "blob_gc_cursor", nextCursor ?? "");
			writeMeta(tx, "blob_gc_failure", "");
			if (nextCursor !== null) return true;
			const kind = refusalKind(tx, control);
			const selection = {
				at: markedAt,
				count: control.candidates,
				listed: control.listed,
			};
			if (control.run_report) {
				abandonRun(tx, markedAt, kind === null ? null : { kind, ...selection });
				writeControl(tx, {
					...readControl(tx),
					report: { ...selection, bytes: control.candidate_bytes },
					// A refused report run did not prove a normal night: the next run reports again.
					report_due: kind !== null,
				});
			} else if (kind !== null)
				abandonRun(tx, markedAt, { kind, ...selection });
			else if (
				control.run_automatic &&
				(control.report === null ||
					control.candidates > blobGcReportCeiling(control.report.count))
			) {
				// The selection grew past what the owner confirmed: report it, remove nothing.
				abandonRun(tx, markedAt, null);
				writeControl(tx, {
					...readControl(tx),
					report: { ...selection, bytes: control.candidate_bytes },
				});
			} else writeMeta(tx, "blob_gc_phase", "deleting");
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
	 * settled. The bucket guard holds the contents of that request, because it stored them
	 * before the request went out. The first start that finds this state records the time, so
	 * the owner can continue after {@link BLOB_GC_UNKNOWN_WAIT_MS} ({@link releaseUnknownClaim}).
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
	 * An automatic run takes at most the delete budget that the UTC day has left
	 * ({@link dayBudget}), which each automatic run of that day shares. With no budget left, the
	 * run ends here: its marks leave, and a later night selects them again.
	 *
	 * The result is `null`, and no claim is taken, while another caller holds the claim, outside
	 * the delete phase, when the budget ended the run, and when each object of this batch is in
	 * use while other marks stay. The next call then reads the next marks. The result is empty, with the claim, when no mark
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
			const control = readControl(tx);
			// A retry must pass the current file ratio as well as the original selection limits.
			const kind = refusalKind(tx, control);
			if (
				kind !== null ||
				(control.run_automatic &&
					(control.report === null ||
						control.candidates > blobGcReportCeiling(control.report.count)))
			) {
				abandonRun(
					tx,
					this.now(),
					kind === null
						? null
						: {
								kind,
								at: this.now(),
								count: control.candidates,
								listed: control.listed,
							},
				);
				return null;
			}
			const budget = control.run_automatic
				? dayBudget(control, this.now())
				: SQLITE_BLOB_GC_BATCH_SIZE;
			const marked = tx
				.select({ hash: blobGc.hash, size: blobGc.size })
				.from(blobGc)
				.orderBy(blobGc.hash)
				.limit(Math.min(SQLITE_BLOB_GC_BATCH_SIZE, Math.max(budget, 1)))
				.all();
			if (budget <= 0 && marked.length > 0) {
				abandonRun(tx, this.now(), null);
				return null;
			}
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

	/**
	 * Keep a typed failure and release only the caller's delete claim. The marks stay for the
	 * next try. The bucket guard holds the contents of a rejected delete request.
	 */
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
	 * also adds each cleared mark to the freed totals of the run, and for an automatic run to the
	 * delete count of the UTC day. The caller clears only after the object store confirmed the
	 * delete, so a failed delete counts nothing.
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
				const control = readControl(tx);
				if (control.run_automatic) {
					const today = utcDay(this.now());
					writeControl(tx, {
						...control,
						day: today,
						day_deleted:
							(control.day === today ? control.day_deleted : 0) + freedCount,
					});
				}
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

/** How a run starts: who started it, whether it only reports, and the confirmed numbers. */
interface RunStart {
	/** `true` when the service started the run by itself. */
	automatic: boolean;
	/** `true` for a run that writes no mark and removes nothing. */
	report: boolean;
	/** The numbers that the owner confirmed, for a run of the owner. */
	confirm?: BlobGcPreview;
}

/**
 * Start a run with a new identity and zero freed totals, and give `true`. While another run is
 * active it changes nothing and gives `false`. A new run starts with no counted failure and no
 * counted file. It removes the refusal of an earlier run, except the refusal of a restored
 * database, which only the owner removes.
 */
function startRun(tx: VaultTransaction, start: RunStart): boolean {
	if (readMeta(tx, "blob_gc_phase") !== "idle") return false;
	writeMeta(tx, "blob_gc_phase", "marking");
	writeMeta(tx, "blob_gc_cursor", "");
	writeMeta(tx, "blob_gc_run_id", crypto.randomUUID());
	writeMeta(tx, "blob_gc_failure", "");
	writeCleanup(tx, {
		...readCleanup(tx),
		run: { freed_count: 0, freed_bytes: 0 },
	});
	const control = readControl(tx);
	writeControl(tx, {
		...control,
		run_automatic: start.automatic,
		run_report: start.report,
		failures: 0,
		retry_at: null,
		listed: 0,
		candidates: 0,
		candidate_bytes: 0,
		confirm: start.confirm ?? null,
		refusal: null,
	});
	return true;
}

/** Give the UTC day of `now`, in days from the Unix epoch. */
function utcDay(now: number): number {
	return Math.floor(now / 86_400_000);
}

/**
 * Give the count of files that the automatic runs may still remove in the UTC day of `now`:
 * {@link BLOB_GC_NIGHT_CAP} less the files that they removed in that day. Each automatic run
 * shares it, so a run that a restart delayed to the next day uses the budget of that day, and
 * the run of that night gets only what is left.
 */
function dayBudget(control: BlobGcControl, now: number): number {
	const used = control.day === utcDay(now) ? control.day_deleted : 0;
	return Math.max(0, BLOB_GC_NIGHT_CAP - used);
}

/**
 * End the run in the caller's transaction: idle phase, no claim, no failure. With `record`, it
 * records the run as the last cleanup with the end time `now` and the freed totals. An
 * automatic run that removed nothing keeps the earlier last cleanup, so an empty nightly run
 * hides no fact. Without `record`, only a run that removed a file is recorded.
 */
function finishRun(tx: VaultTransaction, now: number, record = true): void {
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
			freedCount === 0 && (control.run_automatic || !record)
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
		run_report: false,
		failures: 0,
		retry_at: null,
		unknown_since: null,
		listed: 0,
		candidates: 0,
		candidate_bytes: 0,
		confirm: null,
	});
}

/**
 * End the run before its next removal, in the caller's transaction. Each mark leaves, and the
 * publication generation advances when a mark left, so an upload of that content works again.
 * The caller calls it only while no delete claim is open. `refusal` is the safety rule that
 * ended the run, or `null` when the switch ended it.
 */
function abandonRun(
	tx: VaultTransaction,
	now: number,
	refusal: BlobGcRefusal | null,
): void {
	if (tx.select({ hash: blobGc.hash }).from(blobGc).limit(1).all().length > 0) {
		tx.delete(blobGc).run();
		incrementGeneration(tx);
	}
	finishRun(tx, now, false);
	if (refusal !== null) writeControl(tx, { ...readControl(tx), refusal });
}

/**
 * Apply the safety rules to the whole selection of a run, and give the rule that refuses it, or
 * `null`. See `SqliteBlobGcStore.markAndAdvance` for the rules.
 */
function refusalKind(
	tx: VaultTransaction,
	control: BlobGcControl,
): "few_files" | "too_many" | null {
	const current =
		tx
			.select({ count: sql<number>`count(*)` })
			.from(files)
			.where(eq(files.deleted, 0))
			.all()[0]?.count ?? 0;
	if (control.listed > 0 && current * BLOB_GC_LISTED_PER_FILE < control.listed)
		return "few_files";
	const many =
		control.candidates > BLOB_GC_MAX_COUNT ||
		(control.candidates > BLOB_GC_SHARE_FLOOR &&
			control.candidates * BLOB_GC_MAX_SHARE_DIVISOR > control.listed);
	if (!many) return null;
	const confirmed =
		!control.run_automatic &&
		control.confirm !== null &&
		control.confirm.count === control.candidates &&
		control.confirm.bytes === control.candidate_bytes;
	return confirmed ? null : "too_many";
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

/** Give `value` when it is a count, and else 0. */
function countOf(value: unknown): number {
	return Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
}

/**
 * Read the stored control state. An absent row, text that is not JSON and a value of another
 * form give {@link NO_CONTROL}. A bad value of a member that a later Worker added gives the
 * value of {@link NO_CONTROL} for that member.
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
		const more = parsed as Record<string, unknown>;
		const activation =
			typeof more.activation === "string" && more.activation
				? more.activation
				: null;
		return {
			next_at,
			run_automatic,
			failures,
			retry_at,
			unknown_since,
			// A row of an earlier Worker has none of the members below.
			activation,
			report_due: more.report_due === true,
			run_report: more.run_report === true,
			listed: countOf(more.listed),
			candidates: countOf(more.candidates),
			candidate_bytes: countOf(more.candidate_bytes),
			confirm: BlobGcPreviewSchema.safeParse(more.confirm).data ?? null,
			report: readReport(more.report, activation),
			refusal:
				BlobGcCleanupSchema.shape.refusal.safeParse(more.refusal).data ?? null,
			day: isTimeOrNull(more.day) ? more.day : null,
			day_deleted: countOf(more.day_deleted),
		};
	} catch {
		return NO_CONTROL;
	}
}

/** Check the private plan id before the strict public schema checks the report fields. */
function readReport(value: unknown, plan: string | null): BlobGcReport | null {
	if (!plan || !value || typeof value !== "object" || !("activation" in value))
		return null;
	const { activation, ...report } = value;
	if (activation !== plan) return null;
	return BlobGcCleanupSchema.shape.report.safeParse(report).data ?? null;
}

/** Store the plan id with its report. The public cleanup facts never expose the id. */
function writeControl(tx: VaultTransaction, control: BlobGcControl): void {
	const value = JSON.stringify({
		...control,
		report: control.report && {
			...control.report,
			activation: control.activation,
		},
	});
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
