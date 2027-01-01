import {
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
		expect(await guard.check(position, rows(ids))).toBe(false);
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
		expect(await guard.check(restored, rows({ 10: "id-10" }))).toBe(false);
		// Forty writes later the numbers are equal, and the row is even the same.
		const again = { epoch: EPOCH, headSeq: 50, headId: "id-50" };
		expect(await guard.check(again, rows({ 50: "id-50" }))).toBe(false);
		expect(storedGuard(store).latchedAt).toBe(START);
		// A new instance reads the latch from the bucket.
		const later = guardOver(store).guard;
		expect(await later.check(again, rows({ 50: "id-50" }))).toBe(false);
		const other = { epoch: "f".repeat(32), headSeq: 60, headId: "id-60" };
		const fresh = memoryGuardStore(stateAt(50, "id-50"));
		expect(await guardOver(fresh).guard.check(other, rows({}))).toBe(false);
	});

	it("follows a database that is ahead with the same history, and one whose head row retention removed", async () => {
		const store = memoryGuardStore(stateAt(50, "id-50"));
		const { guard } = guardOver(store);
		const ahead = { epoch: EPOCH, headSeq: 56, headId: "id-56" };
		expect(await guard.check(ahead, rows({ 50: "id-50", 56: "id-56" }))).toBe(
			true,
		);
		expect(storedGuard(store)).toMatchObject({ headSeq: 56, headId: "id-56" });
		const writes = store.writes;
		// The same position writes nothing. Retention then removes the head row.
		expect(await guard.check(ahead, rows({ 56: "id-56" }))).toBe(true);
		expect(await guard.check({ ...ahead, headId: null }, rows({}))).toBe(true);
		expect(store.writes).toBe(writes);
		expect(storedGuard(store).latchedAt).toBeNull();
	});

	it("releases no hold while the latch is set, and releases the old ones after the owner accepts", async () => {
		const store = memoryGuardStore(
			stateAt(50, "id-50", { holds: { [A]: { at: START, pending: false } } }),
		);
		const { guard, clock } = guardOver(store);
		const restored = { epoch: EPOCH, headSeq: 10, headId: "id-10" };
		expect(await guard.check(restored, rows({}))).toBe(false);
		clock.now = START + 5 * BLOB_GC_HOLD_MS;
		expect(guard.held(A)).toBe(true);
		expect(guard.facts()).toMatchObject({ latchedAt: START, heldCount: 1 });
		await guard.accept(restored);
		expect(storedGuard(store)).toEqual(stateAt(10, "id-10"));
		expect(guard.held(A)).toBe(false);
		expect(await guard.check(restored, rows({ 10: "id-10" }))).toBe(true);
	});

	it("fails closed on a guard that does not decode, and lets the owner replace it", async () => {
		const store = memoryGuardStore("{not json");
		const { guard, clock } = guardOver(store);
		const position = { epoch: EPOCH, headSeq: 10, headId: "id-10" };
		expect(await guard.check(position, rows({}))).toBe(false);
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
		expect(await fast.check(at11, rows({ 10: "id-10", 11: "id-11" }))).toBe(
			true,
		);
		// The slow writer still holds the state of sequence 10. Its write of a hold must not
		// put sequence 10 back: the condition fails, it reads again, and it keeps sequence 11.
		await slow.beforeDelete([A]);
		expect(storedGuard(store)).toMatchObject({
			headSeq: 11,
			headId: "id-11",
			holds: { [A]: { at: START, pending: true } },
		});
	});
});
