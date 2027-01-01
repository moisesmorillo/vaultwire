import {
	BLOB_GC_GUARD_MAX_AGE_MS,
	BLOB_GC_HOLD_LIMIT,
	BLOB_GC_HOLD_MS,
	BlobGcGuard,
	type BlobGcGuardState,
} from "@worker/application/blob-gc-guard";
import { memoryGuardStore, storedGuard } from "@worker/test-fixtures/blob-gc";
import { describe, expect, it } from "vitest";

/** Epoch of the database of these tests. */
const EPOCH = "e".repeat(32);
/** A content hash that the tests hold. */
const A = "a".repeat(64);
/** A content hash that no test holds. */
const B = "b".repeat(64);
/** Start of the clock of each test, in Unix milliseconds. */
const START = Date.UTC(2100, 0, 1);

/** A guard state at sequence `headSeq`, with the row identity `headId`, and other members. */
function stateAt(
	headSeq: number,
	headId: string | null,
	more: Partial<BlobGcGuardState> = {},
): BlobGcGuardState {
	return {
		epoch: EPOCH,
		headSeq,
		headId,
		latchedAt: null,
		holdAllUntil: null,
		holds: {},
		...more,
	};
}

/** A guard over `store` with a clock that the test moves. */
function guardOver(store: ReturnType<typeof memoryGuardStore>) {
	const clock = { now: START };
	return { guard: new BlobGcGuard(store, () => clock.now), clock };
}

/** Give a lookup of the row identities of a database, by sequence. */
function rows(ids: Record<number, string>) {
	return async (seq: number) => ids[seq] ?? null;
}

describe("blob cleanup guard", () => {
	it("holds only the contents of a delete request, and releases them when the request succeeds", async () => {
		const store = memoryGuardStore();
		const { guard } = guardOver(store);
		await guard.beforeDelete([A]);
		// The hold is in the bucket before the delete request goes out.
		expect(storedGuard(store).holds).toEqual({
			[A]: { at: START, pending: true },
		});
		expect(guard.held(A)).toBe(true);
		expect(guard.held(B)).toBe(false);
		await guard.afterDelete([A], true);
		expect(storedGuard(store).holds).toEqual({});
		expect(guard.held(A)).toBe(false);
	});

	it("holds a content for 24 hours from the last rejected or repeated delete request", async () => {
		const store = memoryGuardStore();
		const { guard, clock } = guardOver(store);
		await guard.beforeDelete([A]);
		clock.now = START + 1_000;
		await guard.afterDelete([A], false);
		expect(storedGuard(store).holds[A]).toEqual({
			at: START + 1_000,
			pending: false,
		});
		// A retry that succeeds does not prove the end of the first request: the time restarts.
		clock.now = START + 3_600_000;
		await guard.beforeDelete([A]);
		await guard.afterDelete([A], true);
		expect(storedGuard(store).holds[A]).toEqual({
			at: START + 3_600_000,
			pending: false,
		});
		clock.now = START + 3_600_000 + BLOB_GC_HOLD_MS - 1;
		expect(guard.held(A)).toBe(true);
		clock.now += 1;
		expect(guard.held(A)).toBe(false);
		expect(guard.facts().held).toEqual([]);
	});

	it("counts a request of an earlier instance as unknown, from the time of the new instance", async () => {
		const store = memoryGuardStore(
			stateAt(5, null, {
				holds: { [A]: { at: START - 60_000, pending: true } },
			}),
		);
		const { guard, clock } = guardOver(store);
		await guard.ready();
		expect(guard.facts().held).toEqual([
			{ hash: A, release_at: START + BLOB_GC_HOLD_MS },
		]);
		clock.now = START + BLOB_GC_HOLD_MS - 1;
		expect(guard.held(A)).toBe(true);
		clock.now = START + BLOB_GC_HOLD_MS;
		expect(guard.held(A)).toBe(false);
	});

	it("reads the bucket one time for each instance, and refuses each content before that read and after a failed one", async () => {
		const store = memoryGuardStore();
		const { guard } = guardOver(store);
		expect(guard.held(A)).toBe(true);
		store.fail(true);
		await expect(guard.ready()).rejects.toThrow();
		expect(guard.held(A)).toBe(true);
		store.fail(false);
		await guard.ready();
		await guard.ready();
		expect(store.reads).toBe(1);
		expect(guard.held(A)).toBe(false);
	});

	it("sends no delete when it cannot store the hold first", async () => {
		const store = memoryGuardStore();
		const { guard } = guardOver(store);
		await guard.ready();
		store.fail(true);
		await expect(guard.beforeDelete([A])).rejects.toThrow();
		store.fail(false);
		expect(store.text).toBeNull();
	});

	it("keeps the hold when it cannot store the result of the request", async () => {
		const store = memoryGuardStore();
		const { guard, clock } = guardOver(store);
		await guard.beforeDelete([A]);
		store.fail(true);
		await expect(guard.afterDelete([A], true)).rejects.toThrow();
		store.fail(false);
		clock.now = START + 10 * BLOB_GC_HOLD_MS;
		expect(guard.held(A)).toBe(true);
	});

	it.each([
		["a lower sequence", stateAt(1_000, "id-1000"), 995, { 995: "id-995" }],
		[
			"another change at the sequence of the guard, after a restore and new changes",
			stateAt(1_000, "id-1000"),
			1_001,
			{ 1000: "other-1000", 1001: "id-1001" },
		],
		[
			"no change row at the sequence of the guard while the database is ahead",
			stateAt(1_000, "id-1000"),
			1_001,
			{ 1001: "id-1001" },
		],
	])("latches a refusal for %s", async (_name, initial, headSeq, ids) => {
		const store = memoryGuardStore(initial);
		const { guard } = guardOver(store);
		const position = {
			epoch: EPOCH,
			headSeq,
			headId: ids[headSeq as keyof typeof ids] ?? null,
		};
		expect(await guard.check(async () => position, rows(ids))).toBe(false);
		expect(storedGuard(store)).toMatchObject({
			headSeq: 1_000,
			headId: "id-1000",
			latchedAt: START,
		});
	});

	it("latches for another epoch, and stays latched when the database reaches the sequence of the guard again", async () => {
		const store = memoryGuardStore(stateAt(50, "id-50"));
		const { guard } = guardOver(store);
		const restored = { epoch: EPOCH, headSeq: 10, headId: "id-10" };
		expect(await guard.check(async () => restored, rows({ 10: "id-10" }))).toBe(
			false,
		);
		// Forty writes later the numbers are equal, and the row is even the same.
		const again = { epoch: EPOCH, headSeq: 50, headId: "id-50" };
		expect(await guard.check(async () => again, rows({ 50: "id-50" }))).toBe(
			false,
		);
		expect(storedGuard(store).latchedAt).toBe(START);
		// A new instance reads the latch from the bucket.
		const later = guardOver(store).guard;
		expect(await later.check(async () => again, rows({ 50: "id-50" }))).toBe(
			false,
		);
		const other = { epoch: "f".repeat(32), headSeq: 60, headId: "id-60" };
		const fresh = memoryGuardStore(stateAt(50, "id-50"));
		expect(
			await guardOver(fresh).guard.check(async () => other, rows({})),
		).toBe(false);
	});

	it("follows a database that is ahead with the same history, and one whose head row retention removed", async () => {
		const store = memoryGuardStore(stateAt(50, "id-50"));
		const { guard } = guardOver(store);
		const ahead = { epoch: EPOCH, headSeq: 56, headId: "id-56" };
		expect(
			await guard.check(async () => ahead, rows({ 50: "id-50", 56: "id-56" })),
		).toBe(true);
		expect(storedGuard(store)).toMatchObject({ headSeq: 56, headId: "id-56" });
		const writes = store.writes;
		// The same position writes nothing. Retention then removes the head row.
		expect(await guard.check(async () => ahead, rows({ 56: "id-56" }))).toBe(
			true,
		);
		expect(
			await guard.check(async () => ({ ...ahead, headId: null }), rows({})),
		).toBe(true);
		expect(store.writes).toBe(writes);
		expect(storedGuard(store).latchedAt).toBeNull();
	});

	it("releases no hold while the latch is set, and releases the old ones after the owner accepts", async () => {
		const store = memoryGuardStore(
			stateAt(50, "id-50", { holds: { [A]: { at: START, pending: false } } }),
		);
		const { guard, clock } = guardOver(store);
		const restored = { epoch: EPOCH, headSeq: 10, headId: "id-10" };
		expect(await guard.check(async () => restored, rows({}))).toBe(false);
		clock.now = START + 5 * BLOB_GC_HOLD_MS;
		expect(guard.held(A)).toBe(true);
		expect(guard.facts()).toMatchObject({ latchedAt: START, heldCount: 1 });
		await guard.accept(restored);
		expect(storedGuard(store)).toEqual(stateAt(10, "id-10"));
		expect(guard.held(A)).toBe(false);
		expect(await guard.check(async () => restored, rows({ 10: "id-10" }))).toBe(
			true,
		);
	});

	it("fails closed on a guard that does not decode, and lets the owner replace it", async () => {
		const store = memoryGuardStore("{not json");
		const { guard, clock } = guardOver(store);
		const position = { epoch: EPOCH, headSeq: 10, headId: "id-10" };
		expect(await guard.check(async () => position, rows({}))).toBe(false);
		expect(guard.held(A)).toBe(true);
		expect(guard.facts()).toMatchObject({ invalid: true, heldCount: null });
		await expect(guard.beforeDelete([A])).rejects.toThrow();
		expect(store.text).toBe("{not json");
		await guard.accept(position);
		// The lost guard held unknown contents: each upload waits 24 hours.
		expect(storedGuard(store)).toEqual(
			stateAt(10, "id-10", { holdAllUntil: START + BLOB_GC_HOLD_MS }),
		);
		expect(guard.held(A)).toBe(true);
		clock.now = START + BLOB_GC_HOLD_MS;
		expect(guard.held(A)).toBe(false);
	});

	it("does not let a delayed writer put an older state over a newer one", async () => {
		const store = memoryGuardStore(stateAt(10, "id-10"));
		const slow = guardOver(store).guard;
		const fast = guardOver(store).guard;
		await slow.ready();
		const at11 = { epoch: EPOCH, headSeq: 11, headId: "id-11" };
		expect(
			await fast.check(async () => at11, rows({ 10: "id-10", 11: "id-11" })),
		).toBe(true);
		// The slow writer still holds the state of sequence 10. Its write of a hold must not
		// put sequence 10 back: the condition fails, it reads again, and it keeps sequence 11.
		await slow.beforeDelete([A]);
		expect(storedGuard(store)).toMatchObject({
			headSeq: 11,
			headId: "id-11",
			holds: { [A]: { at: START, pending: true } },
		});
	});

	it("makes one read for two first uses, and does not let a read that ends late replace a newer state", async () => {
		const store = memoryGuardStore(stateAt(5, null));
		const read = store.readGuard.bind(store);
		/** End the wait of the slow read. */
		let release = () => {};
		const slow = new Promise<void>((resolve) => {
			release = resolve;
		});
		let calls = 0;
		store.readGuard = async () => {
			calls += 1;
			const result = await read();
			// Only the first read ends late, with the state from before the hold.
			if (calls === 1) await slow;
			return result;
		};
		const { guard, clock } = guardOver(store);
		const first = guard.ready();
		/** A delete request that rejects: it records a hold for 24 hours. */
		const work = (async () => {
			await guard.beforeDelete([A]);
			await guard.afterDelete([A], false);
		})();
		await new Promise((resolve) => setTimeout(resolve, 0));
		release();
		await Promise.all([first, guard.ready(), work]);
		expect(calls).toBe(1);
		expect(guard.held(A)).toBe(true);
		expect(storedGuard(store).holds).toEqual({
			[A]: { at: START, pending: false },
		});

		// A later read that started before a write of this instance is also older than it.
		clock.now = START + BLOB_GC_GUARD_MAX_AGE_MS;
		calls = 0;
		const slowAgain = new Promise<void>((resolve) => {
			release = resolve;
		});
		store.readGuard = async () => {
			const result = await read();
			await slowAgain;
			return result;
		};
		const refresh = guard.ready();
		await new Promise((resolve) => setTimeout(resolve, 0));
		store.readGuard = read;
		await guard.beforeDelete([B]);
		await guard.afterDelete([B], false);
		release();
		await refresh;
		expect(guard.held(B)).toBe(true);
	});

	it("reads the guard again before an upload when its last read is older than the fixed time", async () => {
		const store = memoryGuardStore(stateAt(5, null));
		const idle = guardOver(store);
		const other = guardOver(store).guard;
		await idle.guard.ready();
		await other.beforeDelete([A]);
		await other.afterDelete([A], false);
		// The instance that makes no write does not know the hold of the other one yet.
		idle.clock.now = START + BLOB_GC_GUARD_MAX_AGE_MS - 1;
		await idle.guard.ready();
		expect(idle.guard.held(A)).toBe(false);
		idle.clock.now = START + BLOB_GC_GUARD_MAX_AGE_MS;
		await idle.guard.ready();
		expect(idle.guard.held(A)).toBe(true);
		// A read that fails refuses the upload: the state is too old to trust.
		idle.clock.now = START + 2 * BLOB_GC_GUARD_MAX_AGE_MS;
		store.fail(true);
		await expect(idle.guard.ready()).rejects.toThrow();
	});

	it.each([
		["stays at sequence 10 in its database, and gets the refusal", 10, false],
		["reads sequence 11 in its database, and keeps the guard", 11, true],
	])(
		"does not put position 10 over position 11 after a write conflict, when it %s",
		async (_name, after, accepted) => {
			const store = memoryGuardStore(stateAt(9, "id-9"));
			const write = store.writeGuard.bind(store);
			let first = true;
			// The write of position 10 pauses. Another writer stores position 11 before it.
			store.writeGuard = async (state, version) => {
				if (first) {
					first = false;
					await write(stateAt(11, "id-11"), version);
				}
				return write(state, version);
			};
			const ids = { 9: "id-9", 10: "id-10", 11: "id-11" };
			let reads = 0;
			/** The database is at sequence 10 for the first read, and then at `after`. */
			const position = async () => {
				reads += 1;
				const headSeq = reads === 1 ? 10 : after;
				return { epoch: EPOCH, headSeq, headId: `id-${headSeq}` };
			};
			const { guard } = guardOver(store);
			expect(await guard.check(position, rows(ids))).toBe(accepted);
			expect(storedGuard(store)).toMatchObject({
				headSeq: 11,
				headId: "id-11",
				latchedAt: accepted ? null : START,
			});
			// A database that was restored to sequence 10 does not pass.
			/** A database that was restored to sequence 10. */
			const restored = async () => ({
				epoch: EPOCH,
				headSeq: 10,
				headId: "id-10",
			});
			expect(await guardOver(store).guard.check(restored, rows(ids))).toBe(
				false,
			);
		},
	);

	it("keeps the hold of a rejected delete whose result it could not store, also after a later delete succeeds", async () => {
		const store = memoryGuardStore(stateAt(5, null));
		const { guard, clock } = guardOver(store);
		await guard.beforeDelete([A]);
		// The request rejects, and the bucket does not store that result.
		store.fail(true);
		await expect(guard.afterDelete([A], false)).rejects.toThrow();
		store.fail(false);
		expect(storedGuard(store).holds).toEqual({
			[A]: { at: START, pending: true },
		});
		// The retry succeeds. The first request can still arrive, so the hold stays.
		clock.now = START + 1_000;
		await guard.beforeDelete([A]);
		expect(storedGuard(store).holds).toEqual({
			[A]: { at: START + 1_000, pending: true, earlier: true },
		});
		await guard.afterDelete([A], true);
		expect(storedGuard(store).holds).toEqual({
			[A]: { at: START + 1_000, pending: false },
		});
		clock.now = START + 1_000 + BLOB_GC_HOLD_MS - 1;
		expect(guard.held(A)).toBe(true);
		clock.now = START + 1_000 + BLOB_GC_HOLD_MS;
		expect(guard.held(A)).toBe(false);
	});

	it("holds a content while its delete request is in flight, also after the time of an earlier hold", async () => {
		const store = memoryGuardStore(
			stateAt(5, null, { holds: { [A]: { at: START, pending: false } } }),
		);
		const { guard, clock } = guardOver(store);
		await guard.beforeDelete([A]);
		clock.now = START + 2 * BLOB_GC_HOLD_MS;
		expect(guard.held(A)).toBe(true);
	});

	it("stores the unknown result of a request of an earlier instance one time, so a later instance does not move its end", async () => {
		const store = memoryGuardStore(
			stateAt(5, null, {
				holds: { [A]: { at: START - 60_000, pending: true } },
			}),
		);
		await guardOver(store).guard.ready();
		expect(storedGuard(store).holds).toEqual({
			[A]: { at: START, pending: false },
		});
		const later = guardOver(store);
		later.clock.now = START + 3_600_000;
		await later.guard.ready();
		expect(later.guard.facts().held).toEqual([
			{ hash: A, release_at: START + BLOB_GC_HOLD_MS },
		]);
		later.clock.now = START + BLOB_GC_HOLD_MS;
		expect(later.guard.held(A)).toBe(false);
	});

	it("keeps the time of the unknown result when it cannot store it and reads the guard again", async () => {
		const store = memoryGuardStore(
			stateAt(5, null, {
				holds: { [A]: { at: START - 60_000, pending: true } },
			}),
		);
		const write = store.writeGuard.bind(store);
		store.writeGuard = async () => {
			throw new Error("synthetic guard write failure");
		};
		const { guard, clock } = guardOver(store);
		await guard.ready();
		clock.now = START + BLOB_GC_GUARD_MAX_AGE_MS;
		await guard.ready();
		expect(guard.facts().held).toEqual([
			{ hash: A, release_at: START + BLOB_GC_HOLD_MS },
		]);
		store.writeGuard = write;
		clock.now = START + 2 * BLOB_GC_GUARD_MAX_AGE_MS;
		await guard.ready();
		expect(storedGuard(store).holds).toEqual({
			[A]: { at: START, pending: false },
		});
	});

	it("refuses each run while the holds are at their limit, with no latch, and gives the block of all contents", async () => {
		const holds = Object.fromEntries(
			Array.from({ length: BLOB_GC_HOLD_LIMIT }, (_unused, index) => [
				index.toString(16).padStart(64, "0"),
				{ at: START, pending: false },
			]),
		);
		const store = memoryGuardStore(
			stateAt(5, "id-5", { holds, holdAllUntil: START + 1_000 }),
		);
		const { guard, clock } = guardOver(store);
		/** The database stays at the sequence of the guard. */
		const position = async () => ({ epoch: EPOCH, headSeq: 5, headId: "id-5" });
		expect(await guard.check(position, rows({ 5: "id-5" }))).toBe(false);
		expect(guard.facts()).toMatchObject({
			full: true,
			latchedAt: null,
			heldCount: BLOB_GC_HOLD_LIMIT,
			holdAllUntil: START + 1_000,
		});
		expect(storedGuard(store).latchedAt).toBeNull();
		// The holds end by time. Then a run is accepted again.
		clock.now = START + BLOB_GC_HOLD_MS;
		expect(guard.facts()).toMatchObject({ full: false, holdAllUntil: null });
		expect(await guard.check(position, rows({ 5: "id-5" }))).toBe(true);
	});

	it("counts the 24 hours from the restart when a retry rejects and the bucket does not store that result", async () => {
		const store = memoryGuardStore(
			stateAt(5, null, {
				holds: { [A]: { at: START - 5_000, pending: false } },
			}),
		);
		const { guard, clock } = guardOver(store);
		// The retry starts. Its hold says that a request is in flight, and that an earlier one
		// has no stored success.
		await guard.beforeDelete([A]);
		expect(storedGuard(store).holds).toEqual({
			[A]: { at: START, pending: true, earlier: true },
		});
		// It rejects 20 seconds later, and the bucket does not store that result.
		clock.now = START + 20_000;
		store.fail(true);
		await expect(guard.afterDelete([A], false)).rejects.toThrow();
		store.fail(false);
		// A new instance counts from its own time, which is after the rejection.
		const later = guardOver(store);
		later.clock.now = START + 30_000;
		await later.guard.ready();
		expect(storedGuard(store).holds).toEqual({
			[A]: { at: START + 30_000, pending: false },
		});
		later.clock.now = START + BLOB_GC_HOLD_MS + 20_000;
		expect(later.guard.held(A)).toBe(true);
		later.clock.now = START + 30_000 + BLOB_GC_HOLD_MS;
		expect(later.guard.held(A)).toBe(false);
	});

	it("keeps a retry that succeeded held by time, from the time of its request", async () => {
		const store = memoryGuardStore(
			stateAt(5, null, {
				holds: { [A]: { at: START - 5_000, pending: false } },
			}),
		);
		const { guard } = guardOver(store);
		await guard.beforeDelete([A]);
		await guard.afterDelete([A], true);
		expect(storedGuard(store).holds).toEqual({
			[A]: { at: START, pending: false },
		});
	});

	it("does not remove the new hold of another instance when it holds an ended hold of the same content", async () => {
		const store = memoryGuardStore(
			stateAt(5, null, { holds: { [A]: { at: START, pending: false } } }),
		);
		const first = guardOver(store);
		await first.guard.ready();
		// The hold ended. Another instance removes it and starts a new delete of the content.
		const other = guardOver(store);
		other.clock.now = START + 2 * BLOB_GC_HOLD_MS;
		await other.guard.beforeDelete([A]);
		expect(storedGuard(store).holds).toEqual({
			[A]: { at: START + 2 * BLOB_GC_HOLD_MS, pending: true },
		});
		// The first instance reads again. It must not use the time of its ended hold.
		first.clock.now = START + 2 * BLOB_GC_HOLD_MS + BLOB_GC_GUARD_MAX_AGE_MS;
		await first.guard.ready();
		expect(first.guard.held(A)).toBe(true);
		expect(storedGuard(store).holds).toEqual({
			[A]: { at: first.clock.now, pending: false },
		});
	});

	it("makes the hold again when a delete rejects and the bucket has no hold for its content", async () => {
		const store = memoryGuardStore(stateAt(5, null));
		const { guard, clock } = guardOver(store);
		await guard.beforeDelete([A]);
		// Another writer stored a state without the hold.
		const read = await store.readGuard();
		if (read.kind !== "state") throw new Error("The guard must decode");
		await store.writeGuard({ ...read.state, holds: {} }, read.version);
		clock.now = START + 1_000;
		await guard.afterDelete([A], false);
		expect(storedGuard(store).holds).toEqual({
			[A]: { at: START + 1_000, pending: false },
		});
	});

	it("ends a guard read that does not answer in the fixed time as a failed read, and reads again at the next use", async () => {
		const store = memoryGuardStore(stateAt(5, null));
		const read = store.readGuard.bind(store);
		store.readGuard = () => new Promise(() => {});
		const guard = new BlobGcGuard(store, () => START, 20);
		await expect(guard.ready()).rejects.toThrow("did not answer");
		expect(guard.held(A)).toBe(true);
		store.readGuard = read;
		await guard.ready();
		expect(guard.held(A)).toBe(false);
	});

	it("keeps the report that the owner confirmed in the bucket, and removes it on a clear and when the owner accepts a database", async () => {
		const store = memoryGuardStore(stateAt(5, "id-5"));
		const { guard } = guardOver(store);
		const report = { at: START - 1_000, count: 12, bytes: 3_400 };
		await guard.ready();
		expect(guard.confirmedReport()).toBeNull();
		await guard.confirmReport(report);
		expect(storedGuard(store).confirmedReport).toEqual(report);
		// A new instance, as after a restore of the database, reads it from the bucket.
		const later = guardOver(store).guard;
		await later.ready();
		expect(later.confirmedReport()).toEqual(report);
		expect(later.facts().confirmedReport).toEqual(report);
		const writes = store.writes;
		await later.clearReport();
		expect(storedGuard(store).confirmedReport ?? null).toBeNull();
		// A clear without a confirmation writes nothing.
		await later.clearReport();
		expect(store.writes).toBe(writes + 1);
		await later.confirmReport(report);
		await later.accept({ epoch: EPOCH, headSeq: 5, headId: "id-5" });
		expect(later.confirmedReport()).toBeNull();
		expect(storedGuard(store).confirmedReport ?? null).toBeNull();
	});

	it("forgets the time that it gave to a request of an ended instance when that pending hold is gone", async () => {
		const pending = stateAt(5, null, {
			holds: { [A]: { at: START - 60_000, pending: true } },
		});
		/** Count the requests of ended instances that `guard` still remembers. */
		const remembered = (guard: BlobGcGuard) =>
			(Reflect.get(guard, "settled") as Map<string, unknown>).size;
		// The bucket stored the result: nothing is left to remember.
		const stored = memoryGuardStore(pending);
		const first = guardOver(stored).guard;
		await first.ready();
		expect(storedGuard(stored).holds[A]).toEqual({ at: START, pending: false });
		expect(remembered(first)).toBe(0);
		// The bucket did not store it: the instance remembers the time. Then another writer
		// removes the hold, and the next read forgets the time.
		const failing = memoryGuardStore(pending);
		const write = failing.writeGuard.bind(failing);
		failing.writeGuard = async () => {
			throw new Error("synthetic guard write failure");
		};
		const second = guardOver(failing);
		await second.guard.ready();
		expect(remembered(second.guard)).toBe(1);
		const read = await failing.readGuard();
		if (read.kind !== "state") throw new Error("The guard must decode");
		await write({ ...read.state, holds: {} }, read.version);
		second.clock.now = START + BLOB_GC_GUARD_MAX_AGE_MS;
		await second.guard.ready();
		expect(remembered(second.guard)).toBe(0);
	});
});
