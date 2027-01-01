import { BLOB_GC_GRACE_MS, BlobGcService } from "@worker/application/blob-gc";
import type { BlobGcGuardState } from "@worker/application/blob-gc-guard";
import { memoryGuardStore, storedGuard } from "@worker/test-fixtures/blob-gc";
import { describe, expect, it, vi } from "vitest";

const hash = "a".repeat(64);

/** The database position that the fakes of these tests give. */
const POSITION = { epoch: "e".repeat(32), headSeq: 7, headId: "id-7" };

/** The guard state of a bucket that saw `position` and holds nothing. */
function guardAt(position: typeof POSITION): BlobGcGuardState {
	return { ...position, latchedAt: null, holdAllUntil: null, holds: {} };
}

/** The rollback guard members of a fake repository whose database the guard accepts. */
function guardedRepository() {
	return {
		position: vi.fn(async () => POSITION),
		changeIdentity: vi.fn(
			async (seq: number): Promise<string | null> =>
				seq === POSITION.headSeq ? POSITION.headId : null,
		),
		refuseRestored: vi.fn(),
		reportGate: vi.fn(async () => true),
	};
}

/** The guard members of a fake bucket that holds the guard of {@link POSITION}. */
function guardedBucket() {
	return memoryGuardStore(guardAt(POSITION));
}

describe("blob garbage collection", () => {
	it("keeps all marks after partial R2 deletion and completes a safe retry", async () => {
		const marked = [
			{ hash, size: 13 },
			{ hash: "b".repeat(64), size: 17 },
		];
		const remainingObjects = new Set(marked.map(({ hash }) => hash));
		let failure: "blob_gc_unavailable" | null = null;
		let attempts = 0;
		const repository = {
			...guardedRepository(),
			preview: vi.fn(async () => ({ count: 0, bytes: 0 })),
			start: vi.fn(),
			runState: vi.fn(async () => ({
				runId: "11111111-1111-4111-8111-111111111111",
				phase: "deleting" as const,
				cursor: null,
			})),
			markAndAdvance: vi.fn(async () => true),
			recordInventoryFailure: vi.fn(),
			claimDeleteBatch: vi.fn(async () => [...marked]),
			recordFailure: vi.fn(async () => {
				failure = "blob_gc_unavailable";
			}),
			clear: vi.fn(async (objects: typeof marked) => {
				const hashes = new Set(objects.map(({ hash }) => hash));
				for (let index = marked.length - 1; index >= 0; index -= 1)
					if (hashes.has(marked[index]?.hash ?? "")) marked.splice(index, 1);
				failure = null;
			}),
			status: vi.fn(async () => ({
				phase: "deleting" as const,
				marked_count: marked.length,
				marked_bytes: marked.reduce((sum, object) => sum + object.size, 0),
				delete_state: "idle" as const,
				failure,
			})),
			finish: vi.fn(),
		};
		const storage = {
			...guardedBucket(),
			list: vi.fn(async () => ({ objects: [], cursor: null })),
			delete: vi.fn(async (hashes: readonly string[]) => {
				attempts += 1;
				if (attempts === 1) {
					remainingObjects.delete(hashes[0] ?? "");
					throw new Error("synthetic partial R2 failure");
				}
				for (const objectHash of hashes) remainingObjects.delete(objectHash);
			}),
		};
		const service = new BlobGcService(repository, storage);

		expect(await service.collectBatch()).toMatchObject({
			phase: "deleting",
			marked_count: 2,
			marked_bytes: 30,
			failure: "blob_gc_unavailable",
		});
		expect(remainingObjects).toEqual(new Set([marked[1]?.hash]));
		expect(marked).toHaveLength(2);
		expect(repository.clear).not.toHaveBeenCalled();
		expect(repository.recordFailure).toHaveBeenCalledOnce();

		expect(await service.collectBatch()).toMatchObject({
			phase: "deleting",
			marked_count: 0,
			marked_bytes: 0,
			delete_state: "idle",
			failure: null,
		});
		expect(remainingObjects).toEqual(new Set());
		expect(storage.delete).toHaveBeenCalledTimes(2);
		expect(repository.clear).toHaveBeenCalledOnce();
	});

	it("excludes overlapping owner and alarm deletes through full settlement", async () => {
		const marked = [{ hash, size: 13 }];
		let deleteOwner = "";
		let resolveFirstDelete: (() => void) | undefined;
		let resolveSecondDelete: (() => void) | undefined;
		let objectPresent = false;
		const repository = {
			...guardedRepository(),
			preview: vi.fn(async () => ({ count: 0, bytes: 0 })),
			start: vi.fn(),
			runState: vi.fn(async () => ({
				runId: "11111111-1111-4111-8111-111111111111",
				phase: "deleting" as const,
				cursor: null,
			})),
			markAndAdvance: vi.fn(async () => true),
			recordInventoryFailure: vi.fn(),
			claimDeleteBatch: vi.fn(async (owner: string) => {
				if (deleteOwner !== "") return null;
				deleteOwner = owner;
				return [...marked];
			}),
			recordFailure: vi.fn(async (owner?: string) => {
				if (owner === deleteOwner) deleteOwner = "";
			}),
			clear: vi.fn(async (_objects, owner: string) => {
				if (owner !== deleteOwner) throw new Error("delete claim changed");
				marked.length = 0;
				deleteOwner = "";
			}),
			status: vi.fn(async () => ({
				phase: "deleting" as const,
				marked_count: marked.length,
				marked_bytes: marked.length * 13,
				delete_state:
					deleteOwner === "" ? ("idle" as const) : ("active" as const),
				failure: null,
			})),
			finish: vi.fn(),
		};
		const storage = {
			...guardedBucket(),
			list: vi.fn(async () => ({ objects: [], cursor: null })),
			delete: vi.fn(async () => {
				const call = storage.delete.mock.calls.length;
				await new Promise<void>((resolve) => {
					if (call === 1) resolveFirstDelete = resolve;
					else resolveSecondDelete = resolve;
				});
				objectPresent = false;
			}),
		};
		const service = new BlobGcService(repository, storage);
		const alarmRun = service.collectBatch();
		try {
			await vi.waitFor(() => expect(storage.delete).toHaveBeenCalledOnce());
			const ownerRun = service.collectBatch();
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(storage.delete).toHaveBeenCalledOnce();

			resolveFirstDelete?.();
			await alarmRun;
			objectPresent = true;
			resolveSecondDelete?.();
			await ownerRun;

			expect(objectPresent).toBe(true);
			expect(repository.clear).toHaveBeenCalledOnce();
		} finally {
			resolveFirstDelete?.();
			resolveSecondDelete?.();
		}
	});

	it("does not start collection without an owner confirmation", async () => {
		const repository = {
			...guardedRepository(),
			preview: vi.fn(async () => ({ count: 0, bytes: 0 })),
			start: vi.fn(),
			runState: vi.fn(async () => ({
				runId: null,
				phase: "idle" as const,
				cursor: null,
			})),
			markAndAdvance: vi.fn(async () => true),
			recordInventoryFailure: vi.fn(),
			claimDeleteBatch: vi.fn(async () => null),
			recordFailure: vi.fn(),
			clear: vi.fn(),
			finish: vi.fn(),
			status: vi.fn(async () => ({
				phase: "idle" as const,
				marked_count: 0,
				marked_bytes: 0,
				delete_state: "idle" as const,
				failure: null,
			})),
		};
		const storage = {
			...guardedBucket(),
			list: vi.fn(async () => ({ objects: [], cursor: null })),
			delete: vi.fn(),
		};

		await new BlobGcService(repository, storage).collectBatch();

		expect(repository.start).not.toHaveBeenCalled();
		expect(storage.list).not.toHaveBeenCalled();
	});

	it("previews listed blobs without changing durable marks", async () => {
		const repository = {
			...guardedRepository(),
			preview: vi.fn(
				async (blobs: readonly { hash: string; size: number }[]) => ({
					count: blobs.length,
					bytes: blobs.reduce((sum, blob) => sum + blob.size, 0),
				}),
			),
			start: vi.fn(),
			runState: vi.fn(async () => ({
				runId: null,
				phase: "idle" as const,
				cursor: null,
			})),
			markAndAdvance: vi.fn(async () => true),
			recordInventoryFailure: vi.fn(),
			claimDeleteBatch: vi.fn(async () => null),
			recordFailure: vi.fn(),
			finish: vi.fn(),
			clear: vi.fn(),
			status: vi.fn(async () => ({
				phase: "idle" as const,
				marked_count: 0,
				marked_bytes: 0,
				delete_state: "idle" as const,
				failure: null,
			})),
		};
		const storage = {
			...guardedBucket(),
			list: vi.fn(async () => ({
				objects: [{ hash, size: 13, uploadedAt: 0 }],
				cursor: null,
			})),
			delete: vi.fn(),
		};
		const service = new BlobGcService(repository, storage);

		expect(await service.preview()).toEqual({ count: 1, bytes: 13 });
		expect(repository.preview).toHaveBeenCalledWith([{ hash, size: 13 }]);
		expect(repository.markAndAdvance).not.toHaveBeenCalled();
		expect(repository.clear).not.toHaveBeenCalled();
		expect(storage.delete).not.toHaveBeenCalled();
	});

	it("never selects an object that the bucket received less than 24 hours before", async () => {
		const now = 10 * BLOB_GC_GRACE_MS;
		const settled = { hash, size: 13 };
		const page = {
			objects: [
				{ ...settled, uploadedAt: now - BLOB_GC_GRACE_MS },
				{
					hash: "b".repeat(64),
					size: 17,
					uploadedAt: now - BLOB_GC_GRACE_MS + 1,
				},
				{ hash: "c".repeat(64), size: 19, uploadedAt: now },
				{ hash: "d".repeat(64), size: 23, uploadedAt: Number.NaN },
			],
			cursor: null,
		};
		const status = {
			phase: "marking" as const,
			marked_count: 0,
			marked_bytes: 0,
			delete_state: "idle" as const,
			failure: null,
		};
		const repository = {
			...guardedRepository(),
			preview: vi.fn(async (objects: readonly { size: number }[]) => ({
				count: objects.length,
				bytes: objects.reduce((sum, { size }) => sum + size, 0),
			})),
			start: vi.fn(),
			runState: vi.fn(async () => ({
				runId: "11111111-1111-4111-8111-111111111111",
				phase: "marking" as const,
				cursor: null,
			})),
			markAndAdvance: vi.fn(async () => true),
			recordInventoryFailure: vi.fn(),
			claimDeleteBatch: vi.fn(),
			recordFailure: vi.fn(),
			clear: vi.fn(),
			finish: vi.fn(),
			status: vi.fn(async () => status),
		};
		const objects = {
			...guardedBucket(),
			list: vi.fn(async () => page),
			delete: vi.fn(),
		};
		const service = new BlobGcService(repository, objects, () => now);

		// The preview, the start of the owner and a continuation use the same filter.
		expect(await service.preview()).toEqual({ count: 1, bytes: 13 });
		await service.startBatch();
		await service.collectBatch();
		expect(repository.markAndAdvance).toHaveBeenCalledTimes(2);
		// The last member is the count of each listed file, new ones included.
		for (const call of repository.markAndAdvance.mock.calls)
			expect(call).toEqual([
				"11111111-1111-4111-8111-111111111111",
				null,
				[settled],
				null,
				4,
			]);
		expect(objects.delete).not.toHaveBeenCalled();
	});
	it("selects no object whose upload time is after the time of the service, and none from the first 24 hours of the clock", async () => {
		const page = {
			objects: [
				// The clock of the bucket is ahead of the clock of the service.
				{ hash, size: 13, uploadedAt: 5_000 + 1 },
				{
					hash: "b".repeat(64),
					size: 17,
					uploadedAt: 5_000 + BLOB_GC_GRACE_MS,
				},
				// The clock of the service is behind by more than the window.
				{ hash: "c".repeat(64), size: 19, uploadedAt: 0 },
			],
			cursor: null,
		};
		const preview = vi.fn(async (objects: readonly { size: number }[]) => ({
			count: objects.length,
			bytes: 0,
		}));
		const repository = {
			preview,
		} as unknown as ConstructorParameters<typeof BlobGcService>[0];
		const objects = {
			...guardedBucket(),
			list: vi.fn(async () => page),
			delete: vi.fn(),
		};

		// At time 5,000 the limit is before 0: no object is old enough.
		expect(
			await new BlobGcService(repository, objects, () => 5_000).preview(),
		).toEqual({ count: 0, bytes: 0 });
		expect(preview).toHaveBeenCalledWith([]);
	});
	/** A fake repository in `phase` with the database position `position`. */
	function fakeRepository(
		phase: "idle" | "marking" | "deleting",
		position = POSITION,
	) {
		const status = {
			phase,
			marked_count: 0,
			marked_bytes: 0,
			delete_state: "idle" as const,
			failure: null,
		};
		return {
			...guardedRepository(),
			position: vi.fn(async () => position),
			preview: vi.fn(async () => ({ count: 0, bytes: 0 })),
			start: vi.fn(),
			runState: vi.fn(async () => ({
				runId: phase === "idle" ? null : "11111111-1111-4111-8111-111111111111",
				phase,
				cursor: null,
			})),
			markAndAdvance: vi.fn(async () => true),
			recordInventoryFailure: vi.fn(),
			claimDeleteBatch: vi.fn(async () => [{ hash, size: 13 }]),
			recordFailure: vi.fn(),
			clear: vi.fn(),
			finish: vi.fn(),
			status: vi.fn(async () => status),
		};
	}

	/** A fake bucket whose guard object holds `guard`, or none. */
	function fakeBucket(guard: BlobGcGuardState | string | null) {
		const store = memoryGuardStore(guard ?? undefined);
		/** The bucket state in which each delete request of the test arrived. */
		const seen: BlobGcGuardState[] = [];
		return Object.assign(store, {
			seen,
			list: vi.fn(async () => ({ objects: [], cursor: null })),
			delete: vi.fn(async (_hashes: readonly string[]) => {
				seen.push(storedGuard(store));
			}),
		});
	}

	it.each([
		["a lower head sequence", guardAt({ ...POSITION, headSeq: 8 })],
		["another epoch", guardAt({ ...POSITION, epoch: "f".repeat(32) })],
		[
			"another change row at the sequence of the guard",
			guardAt({ ...POSITION, headId: "other" }),
		],
		[
			"a latch that an earlier step set",
			{ ...guardAt(POSITION), latchedAt: 5 },
		],
		["no guard that decodes", "{not json"],
	])(
		"starts and continues no run when the bucket guard shows %s",
		async (_name, guard) => {
			for (const phase of ["idle", "marking", "deleting"] as const) {
				const repository = fakeRepository(phase);
				const bucket = fakeBucket(guard);
				const service = new BlobGcService(repository, bucket);
				await service.startBatch({ count: 1, bytes: 13 });
				await service.collectBatch();
				expect(repository.refuseRestored).toHaveBeenCalled();
				expect(repository.start).not.toHaveBeenCalled();
				expect(repository.markAndAdvance).not.toHaveBeenCalled();
				expect(repository.claimDeleteBatch).not.toHaveBeenCalled();
				expect(bucket.list).not.toHaveBeenCalled();
				expect(bucket.delete).not.toHaveBeenCalled();
				// A refused database never moves the position of the guard.
				if (typeof guard !== "string")
					expect(storedGuard(bucket)).toMatchObject({
						epoch: guard.epoch,
						headSeq: guard.headSeq,
						headId: guard.headId,
					});
				// The owner sees the refusal also after a new instance started.
				const facts = await new BlobGcService(repository, bucket).guardFacts();
				expect(facts?.invalid || facts?.latchedAt !== null).toBe(true);
			}
		},
	);

	it("writes the guard when none exists and when the database is ahead, and not when they are equal", async () => {
		for (const [guard, writes] of [
			[null, 1],
			[guardAt({ ...POSITION, headSeq: 6, headId: "id-6" }), 1],
			[guardAt(POSITION), 0],
		] as const) {
			const repository = fakeRepository("marking");
			repository.changeIdentity.mockImplementation(async (seq) => `id-${seq}`);
			const bucket = fakeBucket(guard);
			await new BlobGcService(repository, bucket).collectBatch();
			expect(bucket.writes).toBe(writes);
			expect(storedGuard(bucket)).toEqual(guardAt(POSITION));
			expect(repository.refuseRestored).not.toHaveBeenCalled();
			expect(bucket.list).toHaveBeenCalledOnce();
		}
	});

	it("counts a step as failed and removes nothing when it cannot read the guard", async () => {
		const repository = fakeRepository("deleting");
		const bucket = fakeBucket(guardAt(POSITION));
		bucket.fail(true);
		await new BlobGcService(repository, bucket).collectBatch();
		expect(repository.recordFailure).toHaveBeenCalledOnce();
		expect(repository.claimDeleteBatch).not.toHaveBeenCalled();
		expect(bucket.delete).not.toHaveBeenCalled();
	});

	it("moves the guard to the current database and clears the latch only when the owner accepts the database", async () => {
		const repository = fakeRepository("idle");
		const bucket = fakeBucket({
			...guardAt({ ...POSITION, headSeq: 900, headId: "id-900" }),
			latchedAt: 5,
		});
		const service = new BlobGcService(repository, bucket);
		await service.observeDatabase();
		expect(storedGuard(bucket)).toMatchObject({ headSeq: 900, latchedAt: 5 });
		await service.acceptDatabase();
		expect(storedGuard(bucket)).toEqual(guardAt(POSITION));
		expect(await service.guardFacts()).toMatchObject({
			invalid: false,
			latchedAt: null,
		});
	});

	it("checks the guard of an idle cleanup at most one time in 10 minutes", async () => {
		let now = 1_000_000;
		const repository = fakeRepository("idle");
		const bucket = fakeBucket(guardAt(POSITION));
		const service = new BlobGcService(repository, bucket, () => now);
		await service.observeDatabase();
		await service.observeDatabase();
		expect(repository.position).toHaveBeenCalledOnce();
		now += 600_000;
		await service.observeDatabase();
		expect(repository.position).toHaveBeenCalledTimes(2);
		// A bucket failure of this check changes nothing and fails nothing.
		now += 600_000;
		repository.position.mockResolvedValue({ ...POSITION, headSeq: 8 });
		bucket.fail(true);
		await expect(service.observeDatabase()).resolves.toBeUndefined();
	});

	it("stores the hold in the bucket before the delete request, and removes it after a delete that succeeded", async () => {
		const repository = fakeRepository("deleting");
		const bucket = fakeBucket(guardAt(POSITION));
		const service = new BlobGcService(repository, bucket, () => 9_000);
		await service.collectBatch();
		expect(bucket.seen).toEqual([
			{ ...guardAt(POSITION), holds: { [hash]: { at: 9_000, pending: true } } },
		]);
		expect(storedGuard(bucket).holds).toEqual({});
		expect(repository.clear).toHaveBeenCalledOnce();
		expect(service.holds.held(hash)).toBe(false);
	});

	it("sends no delete request when it cannot store the hold", async () => {
		const repository = fakeRepository("deleting");
		const bucket = fakeBucket(guardAt(POSITION));
		const service = new BlobGcService(repository, bucket);
		await service.holds.ready();
		bucket.writeGuard = async () => {
			throw new Error("synthetic guard write failure");
		};
		await service.collectBatch();
		expect(bucket.delete).not.toHaveBeenCalled();
		expect(repository.recordFailure).toHaveBeenCalledWith(expect.any(String));
		expect(repository.clear).not.toHaveBeenCalled();
	});

	it("holds only the contents of a rejected delete request, for 24 hours from the rejection", async () => {
		let now = 9_000;
		const repository = fakeRepository("deleting");
		const bucket = fakeBucket(guardAt(POSITION));
		bucket.delete.mockImplementation(async () => {
			now = 12_000;
			throw new Error("synthetic rejection");
		});
		const service = new BlobGcService(repository, bucket, () => now);
		await service.collectBatch();
		expect(repository.recordFailure).toHaveBeenCalledWith(expect.any(String));
		expect(repository.clear).not.toHaveBeenCalled();
		expect(storedGuard(bucket).holds).toEqual({
			[hash]: { at: 12_000, pending: false },
		});
		expect(await service.guardFacts()).toMatchObject({
			heldCount: 1,
			held: [{ hash, release_at: 12_000 + 86_400_000 }],
		});
		expect(service.holds.held(hash)).toBe(true);
		expect(service.holds.held("c".repeat(64))).toBe(false);
	});

	it("gives the numbers that the owner confirmed to the start of the run", async () => {
		const repository = fakeRepository("idle");
		await new BlobGcService(
			repository,
			fakeBucket(guardAt(POSITION)),
		).startBatch({
			count: 3,
			bytes: 9,
		});
		expect(repository.start).toHaveBeenCalledWith({ count: 3, bytes: 9 });
	});
});
