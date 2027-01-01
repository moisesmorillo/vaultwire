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
	 * `true` while the one delete request for the content is in flight and no earlier request
	 * has an unknown result. Such a hold ends when the request succeeds. `false` after a
	 * rejected request or a request of an instance that ended: the hold then ends by time only.
	 */
	pending: boolean;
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
	/** Load the guard state when this instance did not load it yet. It rejects on a bucket failure. */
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
	/** Count of held contents, or `null` when the guard does not decode. */
	heldCount: number | null;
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
}

/**
 * Keeps the guard state of one Vault instance and writes each change to the bucket first.
 *
 * Cache rule: the instance reads the bucket object one time, before its first use. After that it
 * answers {@link held} from memory, so an upload makes no bucket read for it. Only this class
 * writes the object, and each write is conditional on the version that the instance read. A
 * failed condition shows another writer: the instance then reads again and applies its change
 * to the newer state. So the memory state is never behind a hold that this instance wrote, and
 * it is behind a hold of another instance only until its own next write. The platform runs one
 * instance of a Durable Object at a time, so another writer is an instance that ended.
 *
 * A hold goes to the bucket before its delete request goes out. So a restore of the database
 * cannot remove it, and a new instance finds the request of an instance that ended.
 */
export class BlobGcGuard implements BlobHolds {
	/** The loaded state, or `null` before the first read and after a failed condition. */
	private current: LoadedGuard | null = null;
	/** The content hashes of the delete requests that this instance has in flight. */
	private readonly inFlight = new Set<string>();

	/** Bind the bucket object and the clock, which gives Unix milliseconds. */
	constructor(
		private readonly store: BlobGcGuardStore,
		private readonly now: () => number = () => Date.now(),
	) {}

	/** Load the state when this instance holds none. It rejects when the bucket cannot answer. */
	async ready(): Promise<void> {
		if (this.current === null) await this.load();
	}

	/** Read the bucket object and settle the requests of an instance that ended. */
	private async load(): Promise<LoadedGuard> {
		const read = await this.store.readGuard();
		const loaded: LoadedGuard =
			read.kind === "state"
				? {
						state: this.settle(read.state),
						version: read.version,
						invalid: false,
					}
				: {
						state: EMPTY_GUARD,
						version: read.kind === "invalid" ? read.version : null,
						invalid: read.kind === "invalid",
					};
		this.current = loaded;
		return loaded;
	}

	/**
	 * Count each pending hold whose request this instance did not send as a request with an
	 * unknown result, from now: the instance that sent it ended and cannot report its result.
	 */
	private settle(state: BlobGcGuardState): BlobGcGuardState {
		const now = this.now();
		const holds: Record<string, BlobGcHold> = {};
		for (const [hash, hold] of Object.entries(state.holds))
			holds[hash] =
				hold.pending && !this.inFlight.has(hash)
					? { at: Math.max(hold.at, now), pending: false }
					: hold;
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

	/**
	 * Tell if no upload may publish `hash` now. It fails closed: `true` before the state is
	 * loaded and while the guard object does not decode. A hold does not end while the latch is
	 * set. The marks of an active cleanup refuse their contents in the database, apart from this.
	 */
	held(hash: string): boolean {
		const current = this.current;
		if (current === null || current.invalid) return true;
		const now = this.now();
		const { state } = current;
		if (state.holdAllUntil !== null && now < state.holdAllUntil) return true;
		const hold = state.holds[hash];
		return hold !== undefined && this.active(state, hold, now);
	}

	/**
	 * Apply `change` to the newest state and write the result with the version condition. It
	 * first settles the requests of an ended instance and drops the holds that ended. It writes
	 * nothing when the result equals the stored state. With `replace`, it also writes over an
	 * object that does not decode.
	 *
	 * @throws When the bucket fails, when the object does not decode and `replace` is not set,
	 * or when the condition failed {@link GUARD_WRITE_TRIES} times. The memory state then keeps
	 * each hold that it had.
	 */
	private async update(
		change: (state: BlobGcGuardState, now: number) => BlobGcGuardState,
		replace = false,
	): Promise<void> {
		for (let tries = 0; tries < GUARD_WRITE_TRIES; tries += 1) {
			const base = this.current ?? (await this.load());
			if (base.invalid && !replace)
				throw new Error("The blob cleanup guard does not decode");
			const now = this.now();
			const changed = change(this.settle(base.state), now);
			const holds: Record<string, BlobGcHold> = {};
			for (const [hash, hold] of Object.entries(changed.holds))
				if (this.active(changed, hold, now)) holds[hash] = hold;
			const next: BlobGcGuardState = {
				...changed,
				holdAllUntil:
					changed.holdAllUntil !== null && now < changed.holdAllUntil
						? changed.holdAllUntil
						: null,
				holds,
			};
			if (
				!base.invalid &&
				base.version !== null &&
				JSON.stringify(next) === JSON.stringify(base.state)
			)
				return;
			const version = await this.store.writeGuard(next, base.version);
			if (version !== null) {
				this.current = { state: next, version, invalid: false };
				return;
			}
			// Another writer changed the object: read it again and apply the change to it.
			await this.load();
		}
		throw new Error("The blob cleanup guard changed during each write");
	}

	/**
	 * Compare the database with the guard, and tell if a cleanup may run on it.
	 *
	 * - A guard that does not decode, and a set latch: `false`.
	 * - No stored position: it stores `position` and gives `true`.
	 * - Another epoch, a lower head sequence, or another change row at the sequence of the
	 *   guard: the database does not continue the history that the guard saw. It sets the latch
	 *   and gives `false`. The latch stays when a later database has the same numbers again.
	 * - No change row at the sequence of the guard: retention removed it when the database is at
	 *   that same sequence, and then the numbers decide. When the database is ahead, the history
	 *   cannot be compared, and it sets the latch.
	 * - Else it stores `position` when it differs, and gives `true`.
	 *
	 * `identityAt` gives the identity of the change row of the database at a sequence, or `null`.
	 * @throws When the bucket cannot give or store the guard. The caller then removes nothing.
	 */
	async check(
		position: BlobGcPosition,
		identityAt: (seq: number) => Promise<string | null>,
	): Promise<boolean> {
		await this.ready();
		const current = this.current;
		if (current === null || current.invalid) return false;
		const { state } = current;
		if (state.latchedAt !== null) return false;
		if (state.epoch !== null) {
			const seen =
				state.headId === null ? null : await identityAt(state.headSeq);
			const sameHistory =
				state.headId === null ||
				seen === state.headId ||
				(seen === null && position.headSeq === state.headSeq);
			if (
				position.epoch !== state.epoch ||
				position.headSeq < state.headSeq ||
				!sameHistory
			) {
				await this.update((newest, now) => ({
					...newest,
					latchedAt: newest.latchedAt ?? now,
				}));
				return false;
			}
			// A head row that retention removed keeps the stored identity of that sequence.
			if (position.headSeq === state.headSeq && position.headId === null)
				return true;
		}
		await this.update((newest) =>
			newest.latchedAt !== null
				? newest
				: {
						...newest,
						epoch: position.epoch,
						headSeq: position.headSeq,
						headId: position.headId,
					},
		);
		return this.current?.state.latchedAt === null;
	}

	/**
	 * Accept `position` on a request of the owner: store it, also when it is lower, and clear
	 * the latch. The holds stay and end by their times. When the guard object did not decode,
	 * its holds are lost, so each content is held for {@link BLOB_GC_HOLD_MS} from now.
	 */
	async accept(position: BlobGcPosition): Promise<void> {
		await this.ready();
		const lost = this.current?.invalid === true;
		await this.update(
			(newest, now) => ({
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

	/**
	 * Store a hold for each hash before its delete request goes out. A content without a hold
	 * gets a pending one. A content with a hold keeps its kind, and its time restarts.
	 * @throws When the hold is not in the bucket. The caller then sends no delete request.
	 */
	async beforeDelete(hashes: readonly string[]): Promise<void> {
		for (const hash of hashes) this.inFlight.add(hash);
		try {
			await this.update((newest, now) => {
				const holds = { ...newest.holds };
				for (const hash of hashes)
					holds[hash] = { at: now, pending: holds[hash]?.pending ?? true };
				return { ...newest, holds };
			});
		} catch (error) {
			for (const hash of hashes) this.inFlight.delete(hash);
			throw error;
		}
	}

	/**
	 * Record the result of the delete request for `hashes`. After a request that succeeded, a
	 * pending hold ends, and a hold with an earlier unknown result stays for its time. After a
	 * rejected request, each hold lasts {@link BLOB_GC_HOLD_MS} from now: a rejection does not
	 * prove that the request has no effect later.
	 * @throws When the bucket does not store the result. Each hold then stays, with no end in
	 * this instance, until a later call stores a result or a new instance settles it.
	 */
	async afterDelete(
		hashes: readonly string[],
		succeeded: boolean,
	): Promise<void> {
		const sent = new Set(hashes);
		await this.update((newest, now) => {
			const holds: Record<string, BlobGcHold> = {};
			for (const [hash, hold] of Object.entries(newest.holds)) {
				if (!sent.has(hash)) holds[hash] = hold;
				else if (!succeeded) holds[hash] = { at: now, pending: false };
				// A hold that is not pending has an earlier request with an unknown result.
				else if (!hold.pending) holds[hash] = hold;
			}
			return { ...newest, holds };
		});
		// Only a stored result ends the request: until then its holds stay pending.
		for (const hash of hashes) this.inFlight.delete(hash);
	}

	/** Give the guard facts for the owner from the loaded state. Call {@link ready} first. */
	facts(): BlobGcGuardFacts {
		const current = this.current;
		if (current === null || current.invalid)
			return { invalid: true, latchedAt: null, heldCount: null, held: [] };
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
			heldCount: held.length,
			held: held.slice(0, BLOB_GC_HELD_LIST_LIMIT),
		};
	}
}
