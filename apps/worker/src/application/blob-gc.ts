import type { BlobGcPreview, BlobGcStatus } from "@vaultwire/protocol";
import { BlobGcPreviewSchema, BlobGcStatusSchema } from "@vaultwire/protocol";
import {
	BlobGcGuard,
	type BlobGcGuardFacts,
	type BlobGcGuardStore,
	type BlobGcPosition,
	type BlobGcReportKey,
	type BlobHolds,
} from "@worker/application/blob-gc-guard";

export type {
	BlobGcPosition,
	BlobGcReportKey,
} from "@worker/application/blob-gc-guard";

/** Maximum R2 pages read during one owner preview. */
export const BLOB_GC_MAX_LIST_PAGES = 32;
/** Maximum object keys passed to one SQLite or R2 batch operation. */
export const BLOB_GC_BATCH_SIZE = 100;
/** Keep opaque R2 cursors small inside the SQLite metadata row. */
const MAX_BLOB_GC_CURSOR_BYTES = 16_000;

/** One validated content-addressed object found in the blobs namespace. */
export interface BlobGcObject {
	/** Lowercase SHA-256 digest from the object key. */
	hash: string;
	/** Exact stored byte size. */
	size: number;
}

/** One object of the inventory with the time at which the bucket received it. */
export interface BlobGcListedObject extends BlobGcObject {
	/** Upload time that the bucket reports, in Unix milliseconds. */
	uploadedAt: number;
}

/**
 * Age in milliseconds below which the cleanup never selects an object. A new upload reaches the
 * bucket before its reference reaches SQLite, so a new object can have no reference yet.
 */
export const BLOB_GC_GRACE_MS = 86_400_000;

/** Longest time in milliseconds between two guard checks of a cleanup that does not run. */
const BLOB_GC_GUARD_CHECK_MS = 600_000;

/**
 * Read-only R2 inventory and destructive delete operations limited to blob objects, and the
 * guard object of the cleanup, which lives in the same bucket outside the blob prefix.
 */
export interface BlobGcObjectStore extends BlobGcGuardStore {
	/** Return one bounded page of `blobs/` objects with their upload times, never backups. */
	list(
		cursor: string | null,
	): Promise<{ objects: readonly BlobGcListedObject[]; cursor: string | null }>;
	/** Delete exact content-addressed hashes from `blobs/`. */
	delete(hashes: readonly string[]): Promise<void>;
}

/** SQLite authority for reachability, durable marks, and resumable GC progress. */
export interface BlobGcRepository {
	/** Count listed objects with no live, retained, or active-export reference. */
	preview(objects: readonly BlobGcObject[]): Promise<BlobGcPreview>;
	/**
	 * Start a confirmed inventory only when no earlier run is active. `confirm` holds the count
	 * and the bytes of the unused files that the owner confirmed.
	 */
	start(confirm?: BlobGcPreview): Promise<void>;
	/** Give the epoch, the head sequence and the identity of the head change row of the database. */
	position(): Promise<BlobGcPosition>;
	/** Give the identity of the change row at `seq`, or `null` when the database has none. */
	changeIdentity(seq: number): Promise<string | null>;
	/** End an active run without a removal, because the guard refuses the database. */
	refuseRestored(): Promise<void>;
	/**
	 * Tell if the active run can go on with `confirmed`, the report that the owner confirmed.
	 * An automatic run that can remove files ends here without that confirmation.
	 */
	reportGate(confirmed: BlobGcReportKey | null): Promise<boolean>;
	/** Return the durable run identity, phase, and current R2 cursor. */
	runState(): Promise<{
		runId: string | null;
		phase: BlobGcStatus["phase"];
		cursor: string | null;
	}>;
	/**
	 * Apply one inventory page only while its run, phase, and cursor remain current. `listed` is
	 * the count of each file of the page, new ones included. At the last page, the repository
	 * applies the safety rules to the whole selection and can end the run without a removal.
	 */
	markAndAdvance(
		runId: string,
		cursor: string | null,
		objects: readonly BlobGcObject[],
		nextCursor: string | null,
		listed: number,
	): Promise<boolean>;
	/** Record failure only if the inventory run and cursor still match. */
	recordInventoryFailure(runId: string, cursor: string | null): Promise<void>;
	/**
	 * Claim one durable delete batch without a timeout. In the transaction of the claim, check
	 * each mark of the batch against the references again, remove the mark of an object in use,
	 * and give only the objects without a reference. Return null, with no claim, while another
	 * owner holds the claim or when this batch has no object to delete and other marks stay.
	 */
	claimDeleteBatch(owner: string): Promise<readonly BlobGcObject[] | null>;
	/** Record a failure and release only the caller's claim. */
	recordFailure(owner?: string): Promise<void>;
	/** Clear exact marks, clear settled failure state, and release the claim in one transaction. */
	clear(objects: readonly BlobGcObject[], owner: string): Promise<void>;
	/** Finish after this owner clears the final mark and failure state atomically. */
	finish(owner: string): Promise<void>;
	/** Report current phase, delete claim, failure, and durable mark count and bytes. */
	status(): Promise<BlobGcStatus>;
}

/** Typed transient failure when inventory or R2 work exceeds the safe batch contract. */
export class BlobGcUnavailable extends Error {
	/** Name the bounded GC scan failure without exposing provider details. */
	constructor() {
		super("Blob garbage collection cannot complete this batch now");
	}
}

/** Coordinates bounded inventory, atomic marking, deletion, and visible retry state. */
export class BlobGcService {
	/**
	 * Bind the SQLite authority and namespace-limited object capability. `now` gives the Unix
	 * time in milliseconds for the grace window of {@link BLOB_GC_GRACE_MS}.
	 */
	constructor(
		private readonly repository: BlobGcRepository,
		private readonly objects: BlobGcObjectStore,
		private readonly now: () => number = () => Date.now(),
	) {
		this.guard = new BlobGcGuard(objects, now);
	}

	/** Time of the last guard check of {@link observeDatabase}, or `null` before the first. */
	private observedAt: number | null = null;

	/** The guard state in the bucket: the position, the latch and the holds. */
	private readonly guard: BlobGcGuard;

	/** The holds that the publication of an attachment must respect. */
	get holds(): BlobHolds {
		return this.guard;
	}

	/**
	 * Compare the database with the guard in the bucket ({@link BlobGcGuard.check}), and tell if
	 * a run may go on. When the guard refuses the database, it ends an active run without a
	 * removal and gives `false`. The refusal is latched in the bucket, so it stays until the
	 * owner accepts the database ({@link acceptDatabase}).
	 *
	 * @throws When the bucket cannot give or store the guard. The caller then removes nothing.
	 */
	private async databaseAccepted(
		onChecked?: (stamp: number) => void,
	): Promise<boolean> {
		const accepted = await this.guard.check(
			() => this.repository.position(),
			(seq) => this.repository.changeIdentity(seq),
			onChecked,
		);
		if (!accepted) await this.repository.refuseRestored();
		return accepted;
	}

	/**
	 * Give the guard facts for the owner: the latch, a guard that does not decode, and the held
	 * contents. `null` when the bucket cannot give the guard now.
	 */
	async guardFacts(): Promise<BlobGcGuardFacts | null> {
		try {
			await this.guard.ready();
			return this.guard.facts();
		} catch {
			return null;
		}
	}

	/**
	 * Check the guard in the bucket while no run is active, at most one time in
	 * {@link BLOB_GC_GUARD_CHECK_MS}. So the guard follows the database between two cleanups,
	 * and the screen shows a restored database before a run starts. A bucket failure changes
	 * nothing: each run makes its own check.
	 */
	async observeDatabase(): Promise<void> {
		const now = this.now();
		if (
			this.observedAt !== null &&
			now - this.observedAt < BLOB_GC_GUARD_CHECK_MS
		)
			return;
		this.observedAt = now;
		try {
			await this.databaseAccepted();
		} catch {
			// The next run checks the guard again and fails closed.
		}
	}

	/**
	 * Give the report that the owner confirmed for the automatic cleanup, from the guard in the
	 * bucket, or `null`.
	 * @throws When the bucket cannot give the guard. The caller then starts no automatic run.
	 */
	async confirmedReport(): Promise<BlobGcReportKey | null> {
		await this.guard.ready();
		return this.guard.confirmedReport();
	}

	/**
	 * Store in the guard that the owner confirmed `report`. From then, an automatic run with
	 * that stored report can remove files. It starts no run.
	 */
	async confirmReport(report: BlobGcReportKey): Promise<BlobGcStatus> {
		await this.guard.confirmReport(report);
		return this.status();
	}

	/** Remove the confirmation of a report from the guard, when the automatic cleanup stops. */
	async clearReportConfirmation(): Promise<void> {
		await this.guard.clearReport();
	}

	/**
	 * Accept the current database on a request of the owner: move the guard to its position,
	 * also when that position is lower, and clear the latch. It also replaces a guard that does
	 * not decode. It starts no run.
	 */
	async acceptDatabase(): Promise<BlobGcStatus> {
		await this.guard.accept(await this.repository.position());
		return this.status();
	}

	/**
	 * Keep only the objects that the bucket received at least {@link BLOB_GC_GRACE_MS} before
	 * now. An object without a valid upload time counts as new. The preview and each run, of
	 * the owner and automatic, use this one filter, so a new object is never selected.
	 */
	private settled(objects: readonly BlobGcListedObject[]): BlobGcObject[] {
		const limit = this.now() - BLOB_GC_GRACE_MS;
		return validateObjects(
			objects.filter(
				({ uploadedAt }) =>
					Number.isSafeInteger(uploadedAt) && uploadedAt <= limit,
			),
		);
	}

	/**
	 * Scan bounded R2 pages and measure reclaimable bytes without changing marks. It counts no
	 * object inside the grace window.
	 */
	async preview(): Promise<BlobGcPreview> {
		const total = { count: 0, bytes: 0 };
		let cursor: string | null = null;
		for (
			let pageNumber = 0;
			pageNumber < BLOB_GC_MAX_LIST_PAGES;
			pageNumber += 1
		) {
			const page = await this.objects.list(cursor);
			const measured = await this.repository.preview(
				this.settled(page.objects),
			);
			total.count += measured.count;
			total.bytes += measured.bytes;
			if (
				!Number.isSafeInteger(total.count) ||
				!Number.isSafeInteger(total.bytes)
			)
				throw new BlobGcUnavailable();
			cursor = validateCursor(page.cursor);
			if (cursor === null) return BlobGcPreviewSchema.parse(total);
		}
		throw new BlobGcUnavailable();
	}

	/**
	 * Start one collection only after confirmation, then run its first bounded batch. `confirm`
	 * holds the numbers that the owner confirmed. A database that the cleanup guard refuses
	 * starts nothing.
	 */
	async startBatch(confirm?: BlobGcPreview): Promise<BlobGcStatus> {
		if (!(await this.databaseAccepted())) return this.status();
		await this.repository.start(confirm);
		return this.collectBatch();
	}

	/** Advance one bounded batch only while an owner-confirmed run remains active. */
	async collectBatch(): Promise<BlobGcStatus> {
		const state = await this.repository.runState();
		if (state.phase === "idle")
			return BlobGcStatusSchema.parse(await this.repository.status());
		try {
			// Each step that can mark or delete checks the cleanup guard first.
			let checkedStamp = -1;
			if (
				!(await this.databaseAccepted(
					state.phase === "deleting"
						? (stamp) => {
								checkedStamp = stamp;
							}
						: undefined,
				))
			)
				return this.status();
			// An automatic run removes files only for the report that the owner confirmed.
			if (!(await this.repository.reportGate(this.guard.confirmedReport())))
				return this.status();
			if (state.phase === "marking") {
				if (state.runId === null) throw new BlobGcUnavailable();
				const page = await this.objects.list(state.cursor);
				const applied = await this.repository.markAndAdvance(
					state.runId,
					state.cursor,
					this.settled(page.objects),
					validateCursor(page.cursor),
					page.objects.length,
				);
				if (!applied)
					return BlobGcStatusSchema.parse(await this.repository.status());
			} else if (state.phase === "deleting") {
				const owner = crypto.randomUUID();
				const claimed = await this.repository.claimDeleteBatch(owner);
				if (claimed === null)
					return BlobGcStatusSchema.parse(await this.repository.status());
				// The hashes of a delete request that went to the bucket and did not settle yet.
				let sent: readonly string[] | null = null;
				try {
					const marked = validateObjects(claimed);
					if (marked.length === 0) await this.repository.finish(owner);
					else {
						const hashes = marked.map(({ hash }) => hash);
						// The hold is in the bucket before the request. Without it, no request goes out.
						await this.guard.beforeDelete(hashes, checkedStamp);
						sent = hashes;
						await this.objects.delete(hashes);
						sent = null;
						// When the bucket does not store this result, the holds stay. That is safe.
						await this.guard.afterDelete(hashes, true).catch(() => undefined);
						await this.repository.clear(marked, owner);
					}
				} catch {
					// A rejection does not prove that the request has no effect later.
					if (sent !== null)
						await this.guard.afterDelete(sent, false).catch(() => undefined);
					await this.repository.recordFailure(owner);
				}
			}
		} catch {
			if (state.phase === "marking" && state.runId !== null)
				await this.repository.recordInventoryFailure(state.runId, state.cursor);
			else await this.repository.recordFailure();
		}
		return BlobGcStatusSchema.parse(await this.repository.status());
	}

	/** Return the durable owner-visible phase and mark measurement. */
	status(): Promise<BlobGcStatus> {
		return this.repository
			.status()
			.then((result) => BlobGcStatusSchema.parse(result));
	}
}

/** Reject oversized external cursors before they enter a durable SQLite row. */
function validateCursor(cursor: string | null): string | null {
	if (
		cursor !== null &&
		new TextEncoder().encode(cursor).byteLength > MAX_BLOB_GC_CURSOR_BYTES
	)
		throw new BlobGcUnavailable();
	return cursor;
}

/** Reject malformed inventory and duplicate hashes before they cross an authority boundary. */
function validateObjects(objects: readonly BlobGcObject[]): BlobGcObject[] {
	const seen = new Set<string>();
	return objects.map((object) => {
		if (
			!/^[0-9a-f]{64}$/.test(object.hash) ||
			!Number.isSafeInteger(object.size) ||
			object.size < 0 ||
			seen.has(object.hash)
		)
			throw new BlobGcUnavailable();
		seen.add(object.hash);
		return { hash: object.hash, size: object.size };
	});
}
