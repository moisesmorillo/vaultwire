/**
 * The guard of the blob cleanup: the state that protects against a delete and that a restore of
 * the database must not move back. It lives in one object of the bucket, outside the database.
 *
 * It holds three things. First, the position of the database that the last cleanup step saw,
 * with the identity of the change row at that position. Second, the latch of a refusal: after a
 * database that does not continue that history, no cleanup runs until the owner accepts it.
 * Third, the holds: the content hashes that no upload may publish, because a delete request for
 * them is in flight or ended with a result that is not known.
 * @packageDocumentation
 */

/**
 * Milliseconds that a hold lasts after the last delete request for its content, or after the
 * last result that is not known. The bucket publishes no bound for a request in flight, so this
 * value is a margin by judgment and not a proof.
 */
export const BLOB_GC_HOLD_MS = 86_400_000;

/** Seconds that a refused publication of a held content waits before its next try. */
export const BLOB_GC_HELD_RETRY_SECONDS = 300;

/** Largest count of held contents that {@link BlobGcGuard.facts} lists. */
export const BLOB_GC_HELD_LIST_LIMIT = 200;

/**
 * Milliseconds after which an instance reads the guard object again before it answers an
 * upload. It bounds the time in which an instance that makes no write does not know a hold that
 * another instance wrote.
 */
export const BLOB_GC_GUARD_MAX_AGE_MS = 60_000;

/**
 * Count of holds at which no cleanup runs. It bounds the size of the guard object: a delete
 * request adds at most one batch of 100 holds above it.
 */
export const BLOB_GC_HOLD_LIMIT = 1_000;

/**
 * Milliseconds that one read of the guard object can take. A read that does not answer in this
 * time ends as a failed read, so one read that hangs does not stop each later upload.
 */
export const BLOB_GC_GUARD_READ_TIMEOUT_MS = 5_000;

/** Count of conditional writes that one change tries before it fails. */
const GUARD_WRITE_TRIES = 4;

/**
 * The position of a vault database: its epoch, its head sequence and the identity of the change
 * row at that sequence. Two databases with the same history give the same identity. `headId` is
 * `null` when the database has no change row at the head sequence: an empty vault, or a head
 * row that retention removed.
 */
export interface BlobGcPosition {
	/** Epoch of the vault. */
	epoch: string;
	/** Sequence of the newest change of the vault. */
	headSeq: number;
	/** Digest of the change row at `headSeq`, or `null` without that row. */
	headId: string | null;
}

/** One hold of a content hash. */
export interface BlobGcHold {
	/** Unix time in milliseconds of the last delete request or of the last unknown result. */
	at: number;
	/**
	 * `true` while the first delete request for the content is in flight. Such a hold ends when
	 * the guard stores that the request succeeded. `false` when a request for the content was
	 * rejected, has a result that the guard did not store, or came from an instance that ended.
	 * The hold then ends by time only, also after a later request succeeds.
	 */
	pending: boolean;
	/**
	 * `true` on a pending hold when an earlier request for the content has no stored success.
	 * Such a hold does not end when the request in flight succeeds: it then ends by time. So
	 * the bucket tells a request in flight apart from the earlier uncertainty.
	 */
	earlier?: true;
}

/**
 * What names one report of an automatic run: the time of the report and its totals. The owner
 * confirms exactly these values, as the console showed them.
 */
export interface BlobGcReportKey {
	/** Random plan id. A legacy confirmation without it cannot authorize a delete. */
	activation?: string;
	/** Unix time in milliseconds at which the run made the report. */
	at: number;
	/** Count of the files that the report selected. */
	count: number;
	/** Bytes of those files. */
	bytes: number;
}

/** The guard state that the bucket object holds. Each time is in Unix milliseconds. */
export interface BlobGcGuardState {
	/** Epoch of the database that the last step saw, or `null` before the first step. */
	epoch: string | null;
	/** Head sequence of that database. */
	headSeq: number;
	/** Identity of the change row at `headSeq`, or `null` without that row. */
	headId: string | null;
	/** Time at which a database did not continue this history, or `null`. Only the owner clears it. */
	latchedAt: number | null;
	/** Time until which each content is held, after the owner replaced a guard that did not decode. */
	holdAllUntil: number | null;
	/** The holds, by content hash. */
	holds: Readonly<Record<string, BlobGcHold>>;
	/**
	 * The report that the owner confirmed for the automatic cleanup. Absent without one. It is
	 * here and not in the database, so a restore of the database brings back no confirmation.
	 */
	confirmedReport?: BlobGcReportKey;
}

/** What a read of the guard object gives. `version` names the stored object for a conditional write. */
export type BlobGcGuardRead =
	| { kind: "absent" }
	| { kind: "invalid"; version: string }
	| { kind: "state"; version: string; state: BlobGcGuardState };

/** The bucket object of the guard, with a write that is conditional on the version read. */
export interface BlobGcGuardStore {
	/** Read the guard object. It rejects when the bucket cannot answer. */
	readGuard(): Promise<BlobGcGuardRead>;
	/**
	 * Replace the guard object only while its version is `version`, or create it only while none
	 * exists when `version` is `null`. Give the new version, or `null` when the condition failed
	 * and nothing was written. So a writer with an old state cannot put it over a newer one.
	 */
	writeGuard(
		state: BlobGcGuardState,
		version: string | null,
	): Promise<string | null>;
}

/** What the publication of an attachment asks the guard. */
export interface BlobHolds {
	/**
	 * Make the guard state of this instance current enough for an upload: read the bucket object
	 * at the first use and when the last read is older than {@link BLOB_GC_GUARD_MAX_AGE_MS}. It
	 * rejects on a bucket failure, and the caller then refuses the upload.
	 */
	ready(): Promise<void>;
	/** Tell if no upload may publish `hash` now. `true` also while the state is not loaded. */
	held(hash: string): boolean;
}

/** The guard facts for the owner. */
export interface BlobGcGuardFacts {
	/** `true` when the guard object does not decode. Each run and each upload is then refused. */
	invalid: boolean;
	/** Time of the latched refusal, or `null`. */
	latchedAt: number | null;
	/** `true` while the holds are at {@link BLOB_GC_HOLD_LIMIT}. No cleanup runs then. */
	full: boolean;
	/** Time until which each content is held, or `null`. */
	holdAllUntil: number | null;
	/** Count of held contents, or `null` when the guard does not decode. */
	heldCount: number | null;
	/** The report that the owner confirmed, or `null`. */
	confirmedReport: BlobGcReportKey | null;
	/** The held contents with their earliest release times, at most {@link BLOB_GC_HELD_LIST_LIMIT}. */
	held: { hash: string; release_at: number }[];
}

/** The state of a guard that no step wrote yet. */
const EMPTY_GUARD: BlobGcGuardState = Object.freeze({
	epoch: null,
	headSeq: 0,
	headId: null,
	latchedAt: null,
	holdAllUntil: null,
	holds: Object.freeze({}),
});

/** The guard state that this instance holds in memory, with the version of its bucket object. */
interface LoadedGuard {
	/** The state. For an object that does not decode, the empty state. */
	state: BlobGcGuardState;
	/** Version of the bucket object, or `null` while none exists. */
	version: string | null;
	/** `true` when the bucket object does not decode. */
	invalid: boolean;
	/** `true` while the state has a change that the bucket does not hold yet. */
	dirty: boolean;
	/** Time at which the bucket last gave or took this state. */
	readAt: number;
}

/** What the comparison of a database with the guard gives. */
type GuardDecision = "latch" | "keep" | "advance";

/**
 * Keeps the guard state of one Vault instance and writes each change to the bucket first.
 *
 * Cache rule: the instance reads the bucket object at its first use, with one read that each
 * caller shares. After that it answers {@link held} from memory. {@link ready} reads the object
 * again when the last read or write is older than {@link BLOB_GC_GUARD_MAX_AGE_MS}, so an
 * instance that makes no write is behind a hold of another instance for that time at most. A
 * read never replaces a state that this instance set after the read started.
 *
 * Each change goes through one queue, so two changes of one instance never overlap. Each write
 * is conditional on the version that the instance read. A failed condition shows another
 * writer: the instance then reads again and decides again on the newer state.
 *
 * A hold goes to the bucket before its delete request goes out. So a restore of the database
 * cannot remove it, and a new instance finds the request of an instance that ended.
 */
export class BlobGcGuard implements BlobHolds {
	/** The loaded state, or `null` before the first read. */
	private current: LoadedGuard | null = null;
	/** Count of the times that {@link current} was set. A read compares it to find a newer state. */
	private stamp = 0;
	/** The bucket read in progress, which each caller shares. */
	private reading: Promise<void> | null = null;
	/** The end of the last queued change. */
	private queue: Promise<unknown> = Promise.resolve();
	/** The content hashes of the delete requests that this instance has in flight. */
	private readonly inFlight = new Set<string>();
	/**
	 * The requests of ended instances that this instance counted as unknown, by content hash:
	 * `from` is the time of the pending hold that it found, and `at` is the time that it gave.
	 */
	private readonly settled = new Map<string, { from: number; at: number }>();

	/**
	 * Bind the bucket object, the clock, which gives Unix milliseconds, and the longest time of
	 * one read of the object in milliseconds.
	 */
	constructor(
		private readonly store: BlobGcGuardStore,
		private readonly now: () => number = () => Date.now(),
		private readonly readTimeoutMs = BLOB_GC_GUARD_READ_TIMEOUT_MS,
	) {}

	/**
	 * Read the bucket object. It rejects when the bucket fails, and also when the bucket does
	 * not answer in the read time: the answer of that read is then not used.
	 */
	private fetch(): Promise<BlobGcGuardRead> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<never>((_resolve, reject) => {
			timer = setTimeout(
				() =>
					reject(new Error("The blob cleanup guard did not answer in time")),
				this.readTimeoutMs,
			);
		});
		return Promise.race([this.store.readGuard(), late]).finally(() =>
			clearTimeout(timer),
		);
	}

	/** Set the state of this instance and count the change. */
	private set(loaded: LoadedGuard): void {
		this.current = loaded;
		this.stamp += 1;
	}

	/** Run `work` after each earlier queued change ended, also one that failed. */
	private serial<T>(work: () => Promise<T>): Promise<T> {
		const run = this.queue.then(work, work);
		this.queue = run.catch(() => undefined);
		return run;
	}

	/**
	 * Read the guard state at the first use and when it is older than
	 * {@link BLOB_GC_GUARD_MAX_AGE_MS}. Then store an unknown result that the read found
	 * ({@link settle}), one time. A failure of that write changes nothing: the memory keeps it.
	 */
	async ready(): Promise<void> {
		await this.load();
		if (this.current?.dirty && !this.current.invalid)
			await this.update((state) => state).catch(() => undefined);
	}

	/** Refresh the guard without a separate settlement write that could retry a delete step. */
	private async load(): Promise<void> {
		const current = this.current;
		if (
			current === null ||
			this.now() - current.readAt >= BLOB_GC_GUARD_MAX_AGE_MS
		)
			await this.read();
	}

	/**
	 * Read the bucket object with one request that each concurrent caller shares. The result
	 * does not replace a state that this instance set after the read started: that state is
	 * newer than the read.
	 */
	private read(): Promise<void> {
		this.reading ??= (async () => {
			const stamp = this.stamp;
			const read = await this.fetch();
			if (this.stamp === stamp) this.set(this.decode(read));
		})().finally(() => {
			this.reading = null;
		});
		return this.reading;
	}

	/** Read the bucket object inside a queued change, after a failed write condition. */
	private async reload(): Promise<void> {
		this.set(this.decode(await this.fetch()));
	}

	/** Make the memory state from a bucket read, with the requests of an ended instance settled. */
	private decode(read: BlobGcGuardRead): LoadedGuard {
		const readAt = this.now();
		if (read.kind !== "state")
			return {
				state: EMPTY_GUARD,
				version: read.kind === "invalid" ? read.version : null,
				invalid: read.kind === "invalid",
				dirty: false,
				readAt,
			};
		const state = this.settle(read.state);
		return {
			state,
			version: read.version,
			invalid: false,
			dirty: JSON.stringify(state) !== JSON.stringify(read.state),
			readAt,
		};
	}

	/**
	 * Count each pending hold whose request this instance did not send as a request with an
	 * unknown result: the instance that sent it ended and cannot report its result. The hold
	 * gets the time of this instance, which is never before the time of the request. A later
	 * read of the same request keeps that time, so the end of the hold does not move while the
	 * bucket does not hold the change yet. A pending hold with another request time is another
	 * request, and it gets a new time.
	 */
	private settle(state: BlobGcGuardState): BlobGcGuardState {
		const now = this.now();
		const holds: Record<string, BlobGcHold> = {};
		for (const [hash, hold] of Object.entries(state.holds)) {
			if (!hold.pending || this.inFlight.has(hash)) {
				holds[hash] = hold;
				continue;
			}
			const known = this.settled.get(hash);
			const at =
				known !== undefined && known.from === hold.at
					? known.at
					: Math.max(hold.at, now);
			this.settled.set(hash, { from: hold.at, at });
			holds[hash] = { at, pending: false };
		}
		// A remembered time is of use only while the bucket still has that pending hold.
		for (const hash of [...this.settled.keys()])
			if (state.holds[hash]?.pending !== true) this.settled.delete(hash);
		return { ...state, holds };
	}

	/** Tell if a hold still refuses its content at `now` in `state`. */
	private active(state: BlobGcGuardState, hold: BlobGcHold, now: number) {
		return (
			hold.pending ||
			state.latchedAt !== null ||
			now < hold.at + BLOB_GC_HOLD_MS
		);
	}

	/** Count the holds of `state` that still refuse their content at `now`. */
	private activeCount(state: BlobGcGuardState, now: number): number {
		return Object.values(state.holds).filter((hold) =>
			this.active(state, hold, now),
		).length;
	}

	/**
	 * Tell if no upload may publish `hash` now. It fails closed: `true` before the state is
	 * loaded and while the guard object does not decode. A content with a delete request of this
	 * instance in flight is held for all that time. A hold does not end while the latch is set.
	 * The marks of an active cleanup refuse their contents in the database, apart from this.
	 */
	held(hash: string): boolean {
		const current = this.current;
		if (current === null || current.invalid) return true;
		if (this.inFlight.has(hash)) return true;
		const now = this.now();
		const { state } = current;
		if (state.holdAllUntil !== null && now < state.holdAllUntil) return true;
		const hold = state.holds[hash];
		return hold !== undefined && this.active(state, hold, now);
	}

	/**
	 * Write `changed` with the condition on the version of `base`, without the holds that
	 * ended. Only a forced hold write stores an unchanged state. It gives `false` when
	 * the condition failed: it then read the newer object, and the caller decides again.
	 * @throws When the bucket fails.
	 */
	private async put(
		changed: BlobGcGuardState,
		base: LoadedGuard,
		force = false,
	): Promise<boolean> {
		const now = this.now();
		const holds: Record<string, BlobGcHold> = {};
		for (const [hash, hold] of Object.entries(changed.holds))
			if (this.inFlight.has(hash) || this.active(changed, hold, now))
				holds[hash] = hold;
		const next: BlobGcGuardState = {
			...changed,
			holdAllUntil:
				changed.holdAllUntil !== null && now < changed.holdAllUntil
					? changed.holdAllUntil
					: null,
			holds,
		};
		if (
			!force &&
			!base.dirty &&
			!base.invalid &&
			base.version !== null &&
			JSON.stringify(next) === JSON.stringify(base.state)
		)
			return true;
		const version = await this.store.writeGuard(next, base.version);
		if (version === null) {
			await this.reload();
			return false;
		}
		this.set({
			state: next,
			version,
			invalid: false,
			dirty: false,
			readAt: now,
		});
		// The bucket holds each settled time now, so no remembered time is of use.
		this.settled.clear();
		return true;
	}

	/**
	 * Apply `change` to the newest state in the queue of this instance, and write the result
	 * ({@link put}). A checked delete forces a write and fails on any change to its stamp.
	 * Other writes apply `change` again after a conflict. With
	 * `replace`, it also writes over an object that does not decode.
	 *
	 * @throws When the bucket fails, when the object does not decode and `replace` is not set,
	 * or when the condition failed {@link GUARD_WRITE_TRIES} times. The memory state then keeps
	 * each hold that it had.
	 */
	private update(
		change: (state: BlobGcGuardState, now: number) => BlobGcGuardState,
		replace = false,
		checkedStamp?: number,
	): Promise<void> {
		return this.serial(async () => {
			for (let tries = 0; tries < GUARD_WRITE_TRIES; tries += 1) {
				if (this.current === null) await this.read();
				const base = this.current;
				if (base === null)
					throw new Error("The blob cleanup guard is not loaded");
				if (base.invalid && !replace)
					throw new Error("The blob cleanup guard does not decode");
				if (checkedStamp !== undefined && checkedStamp !== this.stamp)
					throw new Error("The checked cleanup guard changed");
				if (
					await this.put(
						change(base.state, this.now()),
						base,
						checkedStamp !== undefined,
					)
				)
					return;
				if (checkedStamp !== undefined) break;
			}
			throw new Error("The blob cleanup guard changed during each write");
		});
	}

	/**
	 * Compare the position `at` of the database with the guard `state`.
	 *
	 * - No stored position: `advance`.
	 * - Another epoch, a lower head sequence, or another change row at the sequence of the
	 *   guard: the database does not continue the history that the guard saw. `latch`.
	 * - No change row at the sequence of the guard: when the database is at that same sequence,
	 *   the numbers decide. When the database is ahead, the history cannot be compared: `latch`.
	 * - The same position: `keep`. Else `advance`.
	 */
	private async compare(
		state: BlobGcGuardState,
		at: BlobGcPosition,
		identityAt: (seq: number) => Promise<string | null>,
	): Promise<GuardDecision> {
		if (state.epoch === null) return "advance";
		const seen = state.headId === null ? null : await identityAt(state.headSeq);
		const sameHistory =
			state.headId === null ||
			seen === state.headId ||
			(seen === null && at.headSeq === state.headSeq);
		if (at.epoch !== state.epoch || at.headSeq < state.headSeq || !sameHistory)
			return "latch";
		// A head row that is gone keeps the stored identity of that sequence.
		return at.headSeq === state.headSeq &&
			(at.headId === null || at.headId === state.headId)
			? "keep"
			: "advance";
	}

	/**
	 * Compare the database with the guard ({@link compare}), and tell if a cleanup may run on it.
	 *
	 * A guard that does not decode, a set latch, and holds at {@link BLOB_GC_HOLD_LIMIT} give
	 * `false`. A database that does not continue the history of the guard sets the latch and
	 * gives `false`. The latch stays when a later database has the same numbers again. Else the
	 * guard stores the position when it differs, and the result is `true`.
	 *
	 * `position` reads the position of the database. The guard reads it inside its queue, and
	 * again after each failed write condition. A delete uses `onChecked` to pin the guard stamp
	 * and stops on a conflict instead. So it never stores a position that is behind the
	 * one that another writer stored: it compares the newer guard with the database again.
	 * `identityAt` gives the identity of the change row of the database at a sequence, or `null`.
	 * @throws When the bucket cannot give or store the guard. The caller then removes nothing.
	 */
	async check(
		position: () => Promise<BlobGcPosition>,
		identityAt: (seq: number) => Promise<string | null>,
		onChecked?: (stamp: number) => void,
	): Promise<boolean> {
		if (onChecked) await this.load();
		else await this.ready();
		return this.serial(async () => {
			for (let tries = 0; tries < GUARD_WRITE_TRIES; tries += 1) {
				const base = this.current;
				if (base === null || base.invalid) return false;
				const { state } = base;
				if (state.latchedAt !== null) return false;
				if (this.activeCount(state, this.now()) >= BLOB_GC_HOLD_LIMIT)
					return false;
				const at = await position();
				const decision = await this.compare(state, at, identityAt);
				if (base !== this.current)
					throw new Error("The cleanup guard changed during the check");
				if (decision === "keep") {
					onChecked?.(this.stamp);
					return true;
				}
				const next: BlobGcGuardState =
					decision === "latch"
						? { ...state, latchedAt: this.now() }
						: {
								...state,
								epoch: at.epoch,
								headSeq: at.headSeq,
								headId: at.headId,
							};
				if (await this.put(next, base)) {
					if (decision === "advance") onChecked?.(this.stamp);
					return decision === "advance";
				}
				if (onChecked) break;
			}
			throw new Error("The blob cleanup guard changed during each write");
		});
	}

	/**
	 * Accept `position` on a request of the owner: store it, also when it is lower, and clear
	 * the latch. The holds stay and end by their times. When the guard object did not decode,
	 * its holds are lost, so each content is held for {@link BLOB_GC_HOLD_MS} from now. It also
	 * removes the confirmation of a report: the owner must confirm a report of this database.
	 */
	async accept(position: BlobGcPosition): Promise<void> {
		await this.ready();
		const lost = this.current?.invalid === true;
		await this.update(
			({ confirmedReport: _removed, ...newest }, now) => ({
				...newest,
				epoch: position.epoch,
				headSeq: position.headSeq,
				headId: position.headId,
				latchedAt: null,
				holdAllUntil: lost ? now + BLOB_GC_HOLD_MS : newest.holdAllUntil,
			}),
			true,
		);
	}

	/** Give the report that the owner confirmed, or `null`. Call {@link ready} first. */
	confirmedReport(): BlobGcReportKey | null {
		const current = this.current;
		return current === null || current.invalid
			? null
			: (current.state.confirmedReport ?? null);
	}

	/**
	 * Store `report` as the report that the owner confirmed for the automatic cleanup.
	 * @throws When the bucket does not store it. No run then removes a file for it.
	 */
	async confirmReport(report: BlobGcReportKey): Promise<void> {
		await this.ready();
		await this.update((newest) => ({
			...newest,
			confirmedReport: {
				...(report.activation ? { activation: report.activation } : {}),
				at: report.at,
				count: report.count,
				bytes: report.bytes,
			},
		}));
	}

	/** Remove the confirmation of a report. It writes nothing when the guard holds none. */
	async clearReport(): Promise<void> {
		await this.ready();
		if (this.confirmedReport() === null) return;
		await this.update(({ confirmedReport: _removed, ...newest }) => newest);
	}

	/**
	 * Store a pending hold for each hash before its delete request goes out. A content that has
	 * a hold that did not end had an earlier request without a stored success: a rejected one, one with a result
	 * that the bucket did not store, or one of an instance that ended. That earlier request can
	 * still arrive. So its new hold is marked `earlier`: it is pending for the request in
	 * flight, and after that request it ends by time only. When this instance ends before it
	 * stores the result, the next instance counts the time from its own start.
	 * The service passes the stamp from the database check. A conflict stops that step.
	 * @throws When the hold is not in the bucket. The caller then sends no delete request.
	 */
	async beforeDelete(
		hashes: readonly string[],
		checkedStamp?: number,
	): Promise<void> {
		const added = hashes.filter((hash) => !this.inFlight.has(hash));
		for (const hash of hashes) this.inFlight.add(hash);
		try {
			await this.update(
				(newest, now) => {
					const holds = { ...newest.holds };
					for (const hash of hashes) {
						const before = holds[hash];
						// A hold that ended by time is no earlier uncertainty.
						holds[hash] =
							before !== undefined && this.active(newest, before, now)
								? { at: now, pending: true, earlier: true }
								: { at: now, pending: true };
					}
					return { ...newest, holds };
				},
				false,
				checkedStamp,
			);
		} catch (error) {
			for (const hash of added) this.inFlight.delete(hash);
			throw error;
		}
	}

	/**
	 * Record the result of the delete request for `hashes`. After a request that succeeded, a
	 * pending hold without an earlier request ends, and a hold with one lasts
	 * {@link BLOB_GC_HOLD_MS} from the time of this request. After a rejected request, each
	 * content is held for {@link BLOB_GC_HOLD_MS} from now, also when the bucket has no hold for
	 * it: a rejection does not prove that the request has no effect later.
	 * @throws When the bucket does not store the result. Each hold then stays in the bucket as
	 * it was before the request, and this instance holds the contents until a later call
	 * stores a result. The next request for such a content makes its hold end by time only.
	 */
	async afterDelete(
		hashes: readonly string[],
		succeeded: boolean,
	): Promise<void> {
		const sent = new Set(hashes);
		await this.update((newest, now) => {
			const holds: Record<string, BlobGcHold> = {};
			for (const [hash, hold] of Object.entries(newest.holds)) {
				if (!sent.has(hash) || !hold.pending) holds[hash] = hold;
				// An earlier request has no stored success: the hold ends by time.
				else if (hold.earlier) holds[hash] = { at: hold.at, pending: false };
			}
			// A rejection holds each content from now, also one whose hold another writer removed.
			if (!succeeded)
				for (const hash of hashes) holds[hash] = { at: now, pending: false };
			return { ...newest, holds };
		});
		// Only a stored result ends the request: until then its contents stay held.
		for (const hash of hashes) this.inFlight.delete(hash);
	}

	/** Give the guard facts for the owner from the loaded state. Call {@link ready} first. */
	facts(): BlobGcGuardFacts {
		const current = this.current;
		if (current === null || current.invalid)
			return {
				invalid: true,
				latchedAt: null,
				full: false,
				holdAllUntil: null,
				heldCount: null,
				confirmedReport: null,
				held: [],
			};
		const now = this.now();
		const { state } = current;
		const held = Object.entries(state.holds)
			.filter(([, hold]) => this.active(state, hold, now))
			.map(([hash, hold]) => ({
				hash,
				release_at: hold.at + BLOB_GC_HOLD_MS,
			}))
			.sort(
				(left, right) =>
					left.release_at - right.release_at ||
					left.hash.localeCompare(right.hash),
			);
		return {
			invalid: false,
			latchedAt: state.latchedAt,
			full: held.length >= BLOB_GC_HOLD_LIMIT,
			holdAllUntil:
				state.holdAllUntil !== null && now < state.holdAllUntil
					? state.holdAllUntil
					: null,
			heldCount: held.length,
			confirmedReport: state.confirmedReport ?? null,
			held: held.slice(0, BLOB_GC_HELD_LIST_LIMIT),
		};
	}
}
