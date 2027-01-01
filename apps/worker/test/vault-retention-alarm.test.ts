import {
	env,
	evictDurableObject,
	runDurableObjectAlarm,
	runInDurableObject,
} from "cloudflare:test";
import type { BlobGcObjectStore } from "@worker/application/blob-gc";
import { BLOB_GC_HOLD_LIMIT } from "@worker/application/blob-gc-guard";
import { Vault } from "@worker/infrastructure/durable-object/vault";
import {
	BLOB_GC_GUARD_KEY,
	R2BlobGcStore,
} from "@worker/infrastructure/r2/blob-gc";
import type { SqliteBlobGcStore } from "@worker/infrastructure/sqlite/blob-gc";
import {
	changeLogicalPayloadBytes,
	SQLITE_CAPACITY_LIMITS,
} from "@worker/infrastructure/sqlite/capacity";
import type { SqliteMeasurementsStore } from "@worker/infrastructure/sqlite/measurements";
import { seedCurrentFiles } from "@worker/test-fixtures/blob-gc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Milliseconds in one retention day for the alarm continuation fixture. */
const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Start of a mocked clock, far after the real time. workerd delivers an alarm by the real clock.
 * So an alarm at a mocked time that already passed runs at once, beside the calls of the test.
 */
const FAR_START = Date.UTC(2099, 11, 15, 12);
/** UTC hour used by the native retention scheduler after its final batch. */
const RETENTION_NIGHTLY_HOUR_UTC = 3;

/** Return the next 03:00 UTC deadline after a given epoch timestamp. */
function expectedNextNightlyDeadline(now: number): number {
	const current = new Date(now);
	const todayAtNightly = Date.UTC(
		current.getUTCFullYear(),
		current.getUTCMonth(),
		current.getUTCDate(),
		RETENTION_NIGHTLY_HOUR_UTC,
	);
	return now < todayAtNightly
		? todayAtNightly
		: Date.UTC(
				current.getUTCFullYear(),
				current.getUTCMonth(),
				current.getUTCDate() + 1,
				RETENTION_NIGHTLY_HOUR_UTC,
			);
}

/** Insert expired feed rows and set their complete logical byte counters. */
function seedExpiredFeed(
	storage: DurableObjectStorage,
	count: number,
	now: number,
): void {
	let bytes = 0;
	for (let seq = 1; seq <= count; seq += 1) {
		const at = now - 31 * DAY_MS;
		const row = {
			seq,
			op: "put",
			path: `feed/${seq}.md`,
			rev: 1,
			hash: `hash-${seq}`,
			origin: "alarm-test",
			at,
		};
		storage.sql.exec(
			"INSERT INTO changes(seq,op,path,rev,hash,origin,at) VALUES (?, ?, ?, ?, ?, ?, ?)",
			row.seq,
			row.op,
			row.path,
			row.rev,
			row.hash,
			row.origin,
			row.at,
		);
		bytes += changeLogicalPayloadBytes(row);
	}
	storage.sql.exec(
		"UPDATE meta SET value = ? WHERE key = 'head_seq'",
		String(count),
	);
	storage.sql.exec(
		"UPDATE meta SET value = ? WHERE key = 'history_changes_bytes'",
		String(bytes),
	);
	storage.sql.exec(
		"UPDATE meta SET value = ? WHERE key = 'history_pressure_bytes'",
		String(bytes),
	);
}

/**
 * The Vault objects of the test that runs. The hook after each test removes their alarms, so no
 * alarm of an ended test runs later on an object that holds stand-ins or fixture rows.
 */
const ownedVaults: DurableObjectStub<Vault>[] = [];

/** Record `stub` as an object of the test that runs, and give it back. */
function own(stub: DurableObjectStub<Vault>): DurableObjectStub<Vault> {
	ownedVaults.push(stub);
	return stub;
}

/** Give a Vault object under a new id, which only the test that runs uses. */
function ownVault(): DurableObjectStub<Vault> {
	return own(env.VAULTS.get(env.VAULTS.newUniqueId()));
}

/**
 * Give a Vault object under a new name, with that name. Blob cleanup runs only in the object of
 * the configured name, so a test of cleanup sets `VAULT_OBJECT_NAME` of the instance to it.
 */
function configuredVault(): { stub: DurableObjectStub<Vault>; name: string } {
	const name = `vault-${crypto.randomUUID()}`;
	return { stub: own(env.VAULTS.get(env.VAULTS.idFromName(name))), name };
}

/**
 * Run `body` while the clock that the Vault reads stays at {@link FAR_START}, then give the real
 * clock back. Use it for a test that compares an alarm time with the clock. The real clock can be
 * less than one continuation interval before the nightly time, and then the nightly time is the
 * earlier alarm. An alarm at this mocked time is also decades after the real time, so workerd
 * does not deliver it. A new object sets its first alarm from the real clock before `body`
 * starts, so a test that calls the handler removes that alarm first, as the runtime does.
 */
async function atFarStart(body: () => Promise<void>): Promise<void> {
	const clock = vi.spyOn(Date, "now").mockReturnValue(FAR_START);
	try {
		await body();
	} finally {
		clock.mockRestore();
	}
}

/** Install local service fakes that return selected alarm work states. */
function setAlarmWork(
	instance: object,
	work: {
		retentionMore?: boolean;
		exportsPending?: boolean;
		gcMore?: boolean;
		memoryMore?: boolean;
	},
): void {
	Reflect.set(instance, "retentionStore", {
		runBatch: () => ({ more: work.retentionMore ?? false }),
	});
	Reflect.set(instance, "packedExportService", {
		runBatch: async () => work.exportsPending ?? false,
	});
	Reflect.set(instance, "mutationCoordinator", {
		reconcileMemoryBatch: () => work.memoryMore ?? false,
		memoryReconcilePending: () => work.memoryMore ?? false,
	});
	// These tests are about alarm times. The identity guard of blob cleanup has its own test.
	Reflect.set(instance, "isConfiguredVault", () => true);
	Reflect.set(instance, "sharedBucketConfirmed", () => true);
	/** Give a blob-GC run with more work, or an idle one, as the fake asks. */
	const gcStatus = async () => ({
		phase: work.gcMore ? "marking" : "idle",
		delete_state: "idle",
	});
	Reflect.set(instance, "blobGcService", {
		status: gcStatus,
		collectBatch: gcStatus,
		observeDatabase: async () => undefined,
		clearReportConfirmation: async () => undefined,
	});
	Reflect.set(instance, "blobGcStore", {
		startAutomatic: async () => false,
		stopAutomatic: async () => undefined,
		retry: async () => null,
	});
}

/**
 * Put `text` at `blobs/<hash>` and give the hash. The local bucket sets the upload time to the
 * real time, so a test moves the clock of the cleanup to make an object old.
 */
async function putBlob(hash: string, text: string): Promise<string> {
	await env.R2_BUCKET.put(`blobs/${hash}`, text);
	return hash;
}

/** The spy on `Date.now` of a test, which sets the time that the Vault reads. */
interface MockedClock {
	/** Set the time, in milliseconds, that each later read of the clock gives. */
	mockReturnValue(now: number): unknown;
}

/** Run actual Vault alarm delivery against native SQLite retention. */
describe("Vault retention alarm lifecycle", () => {
	// Each test uses a new vault with its own epoch. The rollback guard of the cleanup is one
	// object of the shared bucket, so the guard of an earlier test would refuse each run.
	beforeEach(async () => {
		await env.R2_BUCKET.delete(BLOB_GC_GUARD_KEY);
	});

	// A pending alarm stays in the storage of its object after the test. workerd delivers it at
	// its real time, also while a later test runs, to an instance that can hold stand-ins.
	afterEach(async () => {
		for (const stub of ownedVaults.splice(0))
			await runInDurableObject(stub, (_instance, state) =>
				state.storage.deleteAlarm(),
			);
	});

	it.each([
		["an export alone", { exportsPending: true }, 1_000],
		[
			"an export with retention and GC work",
			{ exportsPending: true, retentionMore: true, gcMore: true },
			1_000,
		],
		["retention work alone", { retentionMore: true }, 60_000],
		["GC work alone", { gcMore: true }, 60_000],
		["memory reconcile work alone", { memoryMore: true }, 60_000],
		[
			"an export with memory reconcile work",
			{ exportsPending: true, memoryMore: true },
			1_000,
		],
	])(
		"schedules %s at its continuation interval",
		async (_case, work, expectedDelay) => {
			const stub = ownVault();
			await runInDurableObject(stub, (instance, state) =>
				atFarStart(async () => {
					setAlarmWork(instance, work);
					// The runtime consumes the pending alarm before it calls the handler.
					await state.storage.deleteAlarm();

					await instance.alarm();

					expect(await state.storage.getAlarm()).toBe(
						FAR_START + expectedDelay,
					);
				}),
			);
		},
	);

	it("requests an alarm at once when memory reconcile is pending at startup", async () => {
		const stub = ownVault();
		await runInDurableObject(stub, async (_instance, state) => {
			const nightly = await state.storage.getAlarm();
			await atFarStart(async () => {
				const vault = new Vault(state, {
					...env,
					MEMORY_ENABLED: "true",
					SERVICE_ORIGIN: "https://service.test",
				});
				await Reflect.get(vault, "initialization");
				const alarm = await state.storage.getAlarm();
				expect(alarm).not.toBe(nightly);
				expect(alarm).toBe(FAR_START + 1);
			});
		});
	});

	it("requests an alarm at once when a record lacks its local vector at startup", async () => {
		const stub = ownVault();
		// The clock is fixed for each start, so an alarm "at once" is never a real time.
		await runInDurableObject(stub, (_instance, state) =>
			atFarStart(async () => {
				const memoryEnv = {
					...env,
					MEMORY_ENABLED: "true",
					SERVICE_ORIGIN: "https://service.test",
					AI: {} as Ai,
					MEMORY_VECTORS: {} as Vectorize,
				};
				/** An alarm time much later than each time that a start can request. */
				const far = FAR_START + DAY_MS;
				/** Start a new instance with a far alarm and return the alarm that it leaves. */
				const alarmAfterStart = async () => {
					await state.storage.setAlarm(far);
					const vault = new Vault(state, memoryEnv);
					await Reflect.get(vault, "initialization");
					return { vault, alarm: await state.storage.getAlarm() };
				};
				const { vault } = await alarmAfterStart();
				const coordinator = Reflect.get(vault, "mutationCoordinator") as {
					/** Run one reconcile page and return whether more pages remain. */
					reconcileMemoryBatch(): boolean;
				};
				while (coordinator.reconcileMemoryBatch());
				expect((await alarmAfterStart()).alarm).toBe(far);

				state.storage.sql.exec(
					"INSERT INTO memory_registry SELECT 'general', 'old', 'old.md', value, 1, 'fact', 'When tests run', 'Use bun.', 1 FROM meta WHERE key = 'epoch'",
				);
				state.storage.sql.exec(
					"INSERT INTO memory_vector_state SELECT 'old', 'general', 'old', value, 1, 1, 'present', 1, 0, 0, 'present', 'settled', 1 FROM meta WHERE key = 'epoch'",
				);
				expect((await alarmAfterStart()).alarm).toBe(FAR_START + 1);
			}),
		);
	});

	it.each([
		["a later nightly alarm", 24 * 60 * 60 * 1000, true, "repair"],
		["an earlier pending alarm", 1_000, true, "kept"],
		["no repair request", 24 * 60 * 60 * 1000, false, "kept"],
	])(
		"requests a memory repair alarm after a committed write with %s",
		async (_case, pendingDelay, repair, expected) => {
			const stub = ownVault();
			await runInDurableObject(stub, (instance, state) =>
				atFarStart(async () => {
					const pending = FAR_START + pendingDelay;
					await state.storage.setAlarm(pending);
					Reflect.set(instance, "textStore", {
						commitText: async () => ({ ok: true }),
					});
					let requests = repair ? 1 : 0;
					Reflect.set(instance, "mutationCoordinator", {
						takeMemoryRepairRequest: () => {
							requests -= 1;
							return requests >= 0;
						},
					});
					await Reflect.apply(instance.commitText, instance, [
						{},
						{},
						"ticket",
						"text",
					]);
					expect(await state.storage.getAlarm()).toBe(
						expected === "kept" ? pending : FAR_START + 60_000,
					);
				}),
			);
		},
	);

	it.each([
		["the batches end", false],
		["a batch throws", true],
	])(
		"keeps an earlier alarm that was requested while the alarm ran when %s",
		async (_case, fails) => {
			const stub = ownVault();
			await runInDurableObject(stub, (instance, state) =>
				atFarStart(async () => {
					setAlarmWork(instance, {});
					await state.storage.deleteAlarm();
					const requested = FAR_START + 5_000;
					Reflect.set(instance, "blobGcService", {
						clearReportConfirmation: async () => undefined,
						status: async () => ({ phase: "marking", delete_state: "idle" }),
						collectBatch: async () => {
							await state.storage.setAlarm(requested);
							if (fails) throw new Error("synthetic batch failure");
							return { phase: "idle", delete_state: "idle" };
						},
					});

					const run = instance.alarm();

					if (fails) await expect(run).rejects.toThrow("synthetic");
					else await run;
					expect(await state.storage.getAlarm()).toBe(requested);
				}),
			);
		},
	);

	it.each([
		["more rows are due", { trouble: false }, 1_000],
		["a call failed", { trouble: true }, 60_000],
		["the batch throws", null, 60_000],
	])("sets the index alarm when %s", async (_case, result, delay) => {
		const stub = ownVault();
		await runInDurableObject(stub, (instance, state) =>
			atFarStart(async () => {
				setAlarmWork(instance, {});
				await state.storage.deleteAlarm();
				Reflect.set(instance, "memoryIndexer", {
					runBatch: async () => {
						if (result === null) throw new Error("synthetic index failure");
						return { dueAt: Date.now(), ...result };
					},
				});

				await instance.alarm();

				expect(await state.storage.getAlarm()).toBe(FAR_START + delay);
			}),
		);
	});

	it("runs no index batch for other work inside the retry wait, and runs it after the wait", async () => {
		const stub = ownVault();
		await runInDurableObject(stub, async (instance, state) => {
			const clock = vi.spyOn(Date, "now");
			try {
				const start = FAR_START;
				clock.mockReturnValue(start);
				let batches = 0;
				let trouble = true;
				Reflect.set(instance, "memorySemantic", {});
				Reflect.set(instance, "memoryIndexer", {
					runBatch: async () => {
						batches += 1;
						return { dueAt: null, trouble };
					},
				});
				setAlarmWork(instance, {});
				await state.storage.deleteAlarm();
				await instance.alarm();
				expect(batches).toBe(1);
				expect(await state.storage.getAlarm()).toBe(start + 60_000);

				// New index work in the wait does not move the alarm earlier.
				clock.mockReturnValue(start + 2_000);
				(Reflect.get(instance, "noteMemoryIndexWork") as () => void).call(
					instance,
				);
				await vi.waitFor(() =>
					expect(Reflect.get(instance, "memoryIndexAlarmPending")).toBe(false),
				);
				expect(await state.storage.getAlarm()).toBe(start + 60_000);

				// Export alarms run in the wait. They skip the index batch.
				setAlarmWork(instance, { exportsPending: true });
				for (const now of [start + 3_000, start + 59_999]) {
					clock.mockReturnValue(now);
					await state.storage.deleteAlarm();
					await instance.alarm();
					expect(batches).toBe(1);
				}

				// The last export alarm leaves the index time, and the index work runs then.
				setAlarmWork(instance, {});
				await state.storage.deleteAlarm();
				await instance.alarm();
				expect(batches).toBe(1);
				expect(await state.storage.getAlarm()).toBe(start + 60_000);
				clock.mockReturnValue(start + 60_000);
				trouble = false;
				await state.storage.deleteAlarm();
				await instance.alarm();
				expect(batches).toBe(2);
			} finally {
				clock.mockRestore();
			}
		});
	});

	it("scans retention at most once per minute during a steady flow of captures", async () => {
		const stub = ownVault();
		await runInDurableObject(stub, async (instance, state) => {
			const clock = vi.spyOn(Date, "now");
			try {
				setAlarmWork(instance, {});
				const scans: number[] = [];
				Reflect.set(instance, "retentionStore", {
					runBatch: (now: number) => {
						scans.push(now);
						return { more: false };
					},
				});
				let batches = 0;
				Reflect.set(instance, "memorySemantic", {});
				Reflect.set(instance, "memoryIndexer", {
					runBatch: async () => {
						batches += 1;
						return { dueAt: null, trouble: false };
					},
				});
				await state.storage.deleteAlarm();
				for (let second = 0; second < 180; second += 1) {
					const now = FAR_START + second * 1_000;
					clock.mockReturnValue(now);
					const alarm = await state.storage.getAlarm();
					if (alarm !== null && alarm <= now) {
						await state.storage.deleteAlarm();
						await instance.alarm();
					}
					(Reflect.get(instance, "noteMemoryIndexWork") as () => void).call(
						instance,
					);
					// Each storage read lets the request go on, so no wall time enters the test.
					while (Reflect.get(instance, "memoryIndexAlarmPending") === true)
						await state.storage.getAlarm();
				}
				// One batch for each 5 seconds of work, so no batch is lost and none is added.
				expect(batches).toBe(36);
				expect(scans).toHaveLength(3);
				expect((scans[1] ?? 0) - (scans[0] ?? 0)).toBeGreaterThanOrEqual(
					60_000,
				);
				expect((scans[2] ?? 0) - (scans[1] ?? 0)).toBeGreaterThanOrEqual(
					60_000,
				);
			} finally {
				clock.mockRestore();
			}
		});
	});

	it("runs the nightly scan also when an idle scan ended seconds before", async () => {
		const stub = ownVault();
		await runInDurableObject(stub, async (instance) => {
			const clock = vi.spyOn(Date, "now");
			try {
				setAlarmWork(instance, {});
				const scans: number[] = [];
				Reflect.set(instance, "retentionStore", {
					runBatch: (now: number) => {
						scans.push(now);
						return { more: false };
					},
				});
				const nightly = Date.UTC(2099, 11, 15, RETENTION_NIGHTLY_HOUR_UTC);
				for (const now of [nightly - 30_000, nightly - 10_000, nightly]) {
					clock.mockReturnValue(now);
					await instance.alarm();
				}
				expect(scans).toEqual([nightly - 30_000, nightly]);
			} finally {
				clock.mockRestore();
			}
		});
	});

	it("keeps the nightly alarm over an eviction and scans at that alarm", async () => {
		const stub = ownVault();
		// The clock is fixed, so no nightly time passes between a handler and its check.
		await atFarStart(async () => {
			const nightly = expectedNextNightlyDeadline(FAR_START);
			await runInDurableObject(stub, async (instance, state) => {
				await state.storage.deleteAlarm();
				await instance.alarm();
				seedExpiredFeed(state.storage, 1, FAR_START);
			});
			await evictDurableObject(stub);
			const alarm = await runInDurableObject(stub, (_instance, state) =>
				state.storage.getAlarm(),
			);
			expect(alarm).toBe(nightly);
			// The run is seconds after the idle scan. A new instance has no idle time, so it scans.
			expect(await runDurableObjectAlarm(stub)).toBe(true);
			await runInDurableObject(stub, async (_instance, state) => {
				expect(
					state.storage.sql.exec("SELECT seq FROM changes").toArray(),
				).toEqual([]);
				expect(await state.storage.getAlarm()).toBe(nightly);
			});
		});
	});

	it.each([
		["keeps an earlier index alarm", 5_000, 5_000],
		["brings a later alarm to 60 seconds", 3_600_000, 60_000],
	])(
		"%s when the owner starts a blob collection",
		async (_case, pending, expected) => {
			const stub = ownVault();
			await runInDurableObject(stub, (instance, state) =>
				atFarStart(async () => {
					Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: "owner" });
					// This test is about the alarm time. The identity guard has its own test.
					Reflect.set(instance, "isConfiguredVault", () => true);
					Reflect.set(instance, "sharedBucketConfirmed", () => true);
					Reflect.set(instance, "blobGcService", {
						clearReportConfirmation: async () => undefined,
						startBatch: async () => ({
							phase: "marking",
							delete_state: "idle",
						}),
					});
					await state.storage.setAlarm(FAR_START + pending);
					await instance.collectBlobGcBatch("owner");
					expect(await state.storage.getAlarm()).toBe(FAR_START + expected);
				}),
			);
		},
	);

	it("keeps the nightly alarm when no export, retention, or GC work remains", async () => {
		const stub = ownVault();
		await runInDurableObject(stub, (instance, state) =>
			atFarStart(async () => {
				setAlarmWork(instance, {});
				// The runtime consumes the pending alarm before it calls the handler.
				await state.storage.deleteAlarm();

				await instance.alarm();

				expect(await state.storage.getAlarm()).toBe(
					expectedNextNightlyDeadline(FAR_START),
				);
			}),
		);
	});
	it.each([
		[
			"the final minute before 03:00 UTC",
			"2026-10-28T02:59:30.000Z",
			"2026-10-28T03:00:00.000Z",
		],
		[
			"the exact 03:00 UTC boundary",
			"2026-10-28T03:00:00.000Z",
			"2026-10-29T03:00:00.000Z",
		],
		[
			"after the 03:00 UTC boundary",
			"2026-10-28T03:00:01.000Z",
			"2026-10-29T03:00:00.000Z",
		],
	])("expects the next nightly deadline at %s", (_case, now, expected) => {
		expect(expectedNextNightlyDeadline(Date.parse(now))).toBe(
			Date.parse(expected),
		);
	});

	it("schedules bounded continuation separately from the nightly cycle and resumes after each alarm", async () => {
		const stub = ownVault();
		await runInDurableObject(stub, async (instance, state) => {
			const initialAlarm = await state.storage.getAlarm();
			expect(initialAlarm).toBeGreaterThan(Date.now());
			seedExpiredFeed(state.storage, 65, Date.now());

			// The runtime consumes the pending alarm before it calls the handler.
			await state.storage.deleteAlarm();
			await instance.alarm();

			expect(
				state.storage.sql.exec("SELECT seq FROM changes").toArray(),
			).toHaveLength(1);
			expect(
				state.storage.sql
					.exec(
						"SELECT value FROM meta WHERE key = 'retention_pruned_feed_seq'",
					)
					.toArray(),
			).toEqual([{ value: "65" }]);
			const continuation = await state.storage.getAlarm();
			expect(continuation).toBeGreaterThan(Date.now());
			expect(continuation).toBeLessThanOrEqual(Date.now() + 60_000);

			const beforeNightlyAlarm = Date.now();
			await state.storage.deleteAlarm();
			await instance.alarm();
			const afterNightlyAlarm = Date.now();

			expect(
				state.storage.sql.exec("SELECT seq FROM changes").toArray(),
			).toEqual([]);
			expect(
				state.storage.sql
					.exec(
						"SELECT value FROM meta WHERE key = 'retention_pruned_feed_seq'",
					)
					.toArray(),
			).toEqual([{ value: "66" }]);
			const nightly = await state.storage.getAlarm();
			const deadlinesDuringAlarm = new Set([
				expectedNextNightlyDeadline(beforeNightlyAlarm),
				expectedNextNightlyDeadline(afterNightlyAlarm),
			]);
			expect([...deadlinesDuringAlarm]).toContain(nightly);
		});
	});

	it("does not poll an unresolved durable blob delete claim", async () => {
		const stub = ownVault();
		await runInDurableObject(stub, async (instance, state) => {
			const owner = "55555555-5555-4555-8555-555555555555";
			state.storage.sql.exec(
				"UPDATE meta SET value = 'deleting' WHERE key = 'blob_gc_phase'",
			);
			state.storage.sql.exec(
				"UPDATE meta SET value = '11111111-1111-4111-8111-111111111111' WHERE key = 'blob_gc_run_id'",
			);
			state.storage.sql.exec(
				"UPDATE meta SET value = ? WHERE key = 'blob_gc_delete_owner'",
				owner,
			);
			state.storage.sql.exec(
				"UPDATE meta SET value = 'unknown' WHERE key = 'blob_gc_delete_state'",
			);
			state.storage.sql.exec(
				"INSERT INTO blob_gc(hash,size,marked_at) VALUES (?,4,1)",
				"a".repeat(64),
			);
			await atFarStart(async () => {
				// The runtime consumes the pending alarm before it calls the handler.
				await state.storage.deleteAlarm();

				await instance.alarm();

				expect(await state.storage.getAlarm()).toBe(
					expectedNextNightlyDeadline(FAR_START),
				);
			});
			expect(
				state.storage.sql.exec("SELECT hash FROM blob_gc").toArray(),
			).toEqual([{ hash: "a".repeat(64) }]);
		});
	});

	it("keeps rows and durable progress intact after a native maintenance fault", async () => {
		const stub = ownVault();
		await runInDurableObject(stub, async (instance, state) => {
			seedExpiredFeed(state.storage, 1, Date.now());
			state.storage.sql.exec(
				"UPDATE meta SET value = '0' WHERE key = 'history_changes_bytes'",
			);

			await atFarStart(async () => {
				// The runtime consumes the pending alarm before it calls the handler.
				await state.storage.deleteAlarm();
				await expect(instance.alarm()).rejects.toThrow(
					"Invalid logical history metadata",
				);
				expect(await state.storage.getAlarm()).toBe(FAR_START + 60_000);
			});

			expect(
				state.storage.sql.exec("SELECT seq FROM changes").toArray(),
			).toEqual([{ seq: 1 }]);
			expect(
				state.storage.sql
					.exec(
						"SELECT value FROM meta WHERE key IN ('retention_category','retention_pruned_feed_seq') ORDER BY key",
					)
					.toArray(),
			).toEqual([{ value: "changes" }, { value: "0" }]);
		});
	});

	it("removes nothing from the shared bucket in a Vault object that is not the configured one", async () => {
		const { stub: current, name } = configuredVault();
		const other = ownVault();
		const needed = "c3".repeat(32);
		const unused = "d4".repeat(32);
		await env.R2_BUCKET.put(`blobs/${needed}`, "needed");
		await env.R2_BUCKET.put(`blobs/${unused}`, "unused");
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		try {
			// Only the current object knows the revision that needs the blob.
			await runInDurableObject(current, async (_instance, state) => {
				seedCurrentFiles(state.storage, 1);
				state.storage.sql.exec(
					"INSERT INTO revisions(path,rev,hash,size,kind,blob_hash,deleted,origin,at) VALUES ('needed.pdf',1,?,6,'blob',?,0,'fixture',?)",
					needed,
					needed,
					Date.now(),
				);
			});
			await runInDurableObject(other, async (instance, state) => {
				// The other object has the same owner and the same bucket, and another id.
				Reflect.set(instance, "env", {
					...env,
					OWNER_SUBJECT: "owner",
					VAULT_OBJECT_NAME: name,
					BLOB_GC_SHARED_BUCKET_CONFIRMED: "yes",
				});
				const service = Reflect.get(instance, "blobGcService") as object;
				const bucket = Reflect.get(service, "objects") as BlobGcObjectStore;
				const list = vi.spyOn(bucket, "list");
				const remove = vi.spyOn(bucket, "delete");

				// A forced start and a read of the inventory do nothing.
				expect(await instance.collectBlobGcBatch("owner")).toBeNull();
				expect(await instance.previewBlobGc("owner")).toBeNull();
				expect(await instance.readBlobGcStatus("owner")).toBeNull();
				expect(
					state.storage.sql
						.exec("SELECT value FROM meta WHERE key='blob_gc_phase'")
						.toArray(),
				).toEqual([{ value: "idle" }]);

				// A run that this object holds from an earlier version does not continue: not in
				// the selection phase, and not in the removal phase with a mark of the needed blob.
				state.storage.sql.exec(
					"UPDATE meta SET value = 'marking' WHERE key = 'blob_gc_phase'",
				);
				state.storage.sql.exec(
					"UPDATE meta SET value = '11111111-1111-4111-8111-111111111111' WHERE key = 'blob_gc_run_id'",
				);
				await state.storage.deleteAlarm();
				const before = Date.now();
				await instance.alarm();
				// The refused run asks for no continuation alarm.
				expect([
					expectedNextNightlyDeadline(before),
					expectedNextNightlyDeadline(Date.now()),
				]).toContain(await state.storage.getAlarm());
				state.storage.sql.exec(
					"UPDATE meta SET value = 'deleting' WHERE key = 'blob_gc_phase'",
				);
				state.storage.sql.exec(
					"INSERT INTO blob_gc(hash,size,marked_at) VALUES (?,6,1)",
					needed,
				);
				await state.storage.deleteAlarm();
				await instance.alarm();
				expect(await instance.collectBlobGcBatch("owner")).toBeNull();

				expect(list).not.toHaveBeenCalled();
				expect(remove).not.toHaveBeenCalled();
				expect(
					state.storage.sql.exec("SELECT hash FROM blob_gc").toArray(),
				).toEqual([{ hash: needed }]);
			});
			expect(await env.R2_BUCKET.head(`blobs/${needed}`)).not.toBeNull();
			expect(await env.R2_BUCKET.head(`blobs/${unused}`)).not.toBeNull();
			expect(warn).toHaveBeenCalledWith(
				"blob cleanup refused: this is not the configured vault object",
			);

			// The configured object runs the cleanup: it keeps the needed blob.
			await runInDurableObject(current, async (instance) => {
				Reflect.set(instance, "env", {
					...env,
					OWNER_SUBJECT: "owner",
					VAULT_OBJECT_NAME: name,
					BLOB_GC_SHARED_BUCKET_CONFIRMED: "yes",
				});
				// The objects are older than the grace window for this run.
				const clock = vi
					.spyOn(Date, "now")
					.mockReturnValue(Date.now() + DAY_MS + 60_000);
				try {
					for (let step = 0; step < 3; step += 1)
						await instance.collectBlobGcBatch("owner");
					expect(await instance.readBlobGcStatus("owner")).toMatchObject({
						phase: "idle",
					});
				} finally {
					clock.mockRestore();
				}
			});
			expect(await env.R2_BUCKET.head(`blobs/${needed}`)).not.toBeNull();
			expect(await env.R2_BUCKET.head(`blobs/${unused}`)).toBeNull();
		} finally {
			warn.mockRestore();
			await env.R2_BUCKET.delete([`blobs/${needed}`, `blobs/${unused}`]);
		}
	});

	it("refuses blob cleanup when no vault object name is configured", async () => {
		const stub = ownVault();
		await runInDurableObject(stub, async (instance) => {
			Reflect.set(instance, "env", {
				...env,
				OWNER_SUBJECT: "owner",
				VAULT_OBJECT_NAME: "",
			});
			const warn = vi
				.spyOn(console, "warn")
				.mockImplementation(() => undefined);
			try {
				expect(await instance.collectBlobGcBatch("owner")).toBeNull();
			} finally {
				warn.mockRestore();
			}
		});
	});

	it("starts no cleanup from an alarm while the switch is not on", async () => {
		const { stub, name } = configuredVault();
		const unused = "e5".repeat(32);
		await env.R2_BUCKET.put(`blobs/${unused}`, "unused");
		try {
			await runInDurableObject(stub, async (instance, state) => {
				const clock = vi.spyOn(Date, "now");
				try {
					const nightly = expectedNextNightlyDeadline(FAR_START);
					// Absent, and each value that is not exactly "on", means off.
					for (const value of [undefined, "", "true", "ON", "off"]) {
						Reflect.set(instance, "env", {
							...env,
							VAULT_OBJECT_NAME: name,
							BLOB_GC_AUTOMATIC: value,
						});
						for (const now of [nightly, nightly + 60_000, nightly + DAY_MS]) {
							clock.mockReturnValue(now);
							await state.storage.deleteAlarm();
							await instance.alarm();
						}
					}
				} finally {
					clock.mockRestore();
				}
				expect(
					state.storage.sql
						.exec("SELECT value FROM meta WHERE key='blob_gc_phase'")
						.toArray(),
				).toEqual([{ value: "idle" }]);
				expect(
					state.storage.sql
						.exec("SELECT key FROM meta WHERE key='blob_gc_cleanup_v1'")
						.toArray(),
				).toEqual([]);
			});
			expect(await env.R2_BUCKET.head(`blobs/${unused}`)).not.toBeNull();
		} finally {
			await env.R2_BUCKET.delete(`blobs/${unused}`);
		}
	});

	/** The Worker variables of a configured vault with the two settings of the automatic cleanup. */
	function automaticEnv(name: string): typeof env {
		return {
			...env,
			OWNER_SUBJECT: "owner",
			VAULT_OBJECT_NAME: name,
			BLOB_GC_AUTOMATIC: "on",
			BLOB_GC_SHARED_BUCKET_CONFIRMED: "yes",
		};
	}

	/** Run one alarm of `instance` at the mocked time `now`. */
	async function alarmAt(
		instance: Vault,
		state: DurableObjectState,
		clock: MockedClock,
		now: number,
	): Promise<void> {
		clock.mockReturnValue(now);
		await state.storage.deleteAlarm();
		await instance.alarm();
	}

	/**
	 * Bring the automatic cleanup of `instance` past its plan and its report night, and confirm
	 * the report. Give the time of the first night that removes files.
	 */
	async function passReportNight(
		instance: Vault,
		state: DurableObjectState,
		clock: MockedClock,
	): Promise<number> {
		const first = expectedNextNightlyDeadline(FAR_START);
		await alarmAt(instance, state, clock, first);
		const reportNight = expectedNextNightlyDeadline(first);
		for (let step = 0; step < 3; step += 1)
			await alarmAt(instance, state, clock, reportNight + step * 60_000);
		await confirmReport(instance);
		return expectedNextNightlyDeadline(reportNight);
	}

	/** Confirm the stored report as the owner does in the console, and give that report. */
	async function confirmReport(instance: Vault) {
		const report = (await instance.readStorageFacts("owner"))?.cleanup.report;
		if (!report) throw new Error("The Vault stored no report");
		const { at, count, bytes } = report;
		await instance.confirmBlobGcReport("owner", { at, count, bytes });
		return report;
	}

	it.each([
		"removed",
		"replaced",
		"off",
		"missing activation",
		"late",
		"late latch",
		"late holds",
		"late limits",
		"late activation",
		"late success",
	])(
		"checks each delete gate after a guard or activation change: %s",
		async (change) => {
			const { stub, name } = configuredVault();
			const hash = await putBlob("c1".repeat(32), "unused");
			try {
				await runInDurableObject(stub, async (instance, state) => {
					const settings = automaticEnv(name);
					Reflect.set(instance, "env", settings);
					seedCurrentFiles(state.storage, 1);
					const clock = vi.spyOn(Date, "now").mockReturnValue(FAR_START);
					try {
						const night = await passReportNight(instance, state, clock);
						if (change === "off") {
							const off = new Vault(state, {
								...settings,
								BLOB_GC_AUTOMATIC: "off",
							});
							await off.readBlobGcStatus("owner");
							instance = new Vault(state, settings);
						}
						const objects = Reflect.get(
							Reflect.get(instance, "blobGcService"),
							"objects",
						) as BlobGcObjectStore;
						const remove = vi.spyOn(objects, "delete");
						if (change.startsWith("late")) {
							vi.spyOn(objects, "readGuard").mockRejectedValueOnce(
								new Error("offline"),
							);
							await alarmAt(instance, state, clock, night);
							expect((await instance.readBlobGcStatus("owner"))?.phase).toBe(
								"idle",
							);
							expect(remove).not.toHaveBeenCalled();
							const guard = await bucketGuard();
							if (!guard) throw new Error("Missing guard");
							if (change === "late latch") guard.latched_at = night;
							if (change === "late holds")
								guard.holds = Object.fromEntries(
									Array.from({ length: BLOB_GC_HOLD_LIMIT }, (_, index) => [
										index.toString(16).padStart(64, "0"),
										{ at: night, pending: false },
									]),
								);
							if (change === "late activation")
								guard.confirmed_report = {
									...(guard.confirmed_report as object),
									activation: "obsolete",
								};
							await env.R2_BUCKET.put(BLOB_GC_GUARD_KEY, JSON.stringify(guard));
						}
						await alarmAt(instance, state, clock, night + 60_000);
						if (
							["late latch", "late holds", "late activation"].includes(change)
						) {
							expect((await instance.readBlobGcStatus("owner"))?.phase).toBe(
								"idle",
							);
							expect(remove).not.toHaveBeenCalled();
							return;
						}
						if (change !== "off")
							expect((await instance.readBlobGcStatus("owner"))?.phase).toBe(
								"deleting",
							);
						if (change === "late limits") {
							// The first hold write conflicts, then the database no longer passes the file ratio.
							const guard = await bucketGuard();
							await env.R2_BUCKET.put(
								BLOB_GC_GUARD_KEY,
								JSON.stringify({ ...guard, hold_all_until: night - 1 }),
							);
							await alarmAt(instance, state, clock, night + 60_500);
							expect(remove).not.toHaveBeenCalled();
							state.storage.sql.exec("UPDATE files SET deleted = 1");
						}
						if (change === "missing activation") {
							const guard = await bucketGuard();
							if (!guard?.confirmed_report)
								throw new Error("Missing confirmation");
							Reflect.deleteProperty(
								guard.confirmed_report as object,
								"activation",
							);
							await env.R2_BUCKET.put(BLOB_GC_GUARD_KEY, JSON.stringify(guard));
						}
						if (change === "removed")
							await env.R2_BUCKET.delete(BLOB_GC_GUARD_KEY);
						if (change === "replaced" || change === "late") {
							const guard = await bucketGuard();
							if (!guard) throw new Error("Missing guard");
							delete guard.confirmed_report;
							await env.R2_BUCKET.put(BLOB_GC_GUARD_KEY, JSON.stringify(guard));
						}
						for (let step = 1; step <= 3; step += 1)
							await alarmAt(
								instance,
								state,
								clock,
								night + 61_000 + (step - 1) * 61_000,
							);
						if (change === "late success") {
							expect(remove).toHaveBeenCalledExactlyOnceWith([hash]);
							expect(
								(await instance.readStorageFacts("owner"))?.cleanup.last
									?.freed_count,
							).toBe(1);
							return;
						}
						expect(remove).not.toHaveBeenCalled();
						expect(await env.R2_BUCKET.head(`blobs/${hash}`)).not.toBeNull();
					} finally {
						clock.mockRestore();
					}
				});
			} finally {
				await env.R2_BUCKET.delete(`blobs/${hash}`);
			}
		},
	);

	it.each(["enabled restart", "off restart", "failed clear", "restored plan"])(
		"binds confirmation to a plan: %s",
		async (scenario) => {
			const { stub, name } = configuredVault();
			const hash = await putBlob("d4".repeat(32), "unused");
			try {
				await runInDurableObject(stub, async (instance, state) => {
					const settings = automaticEnv(name);
					Reflect.set(instance, "env", settings);
					seedCurrentFiles(state.storage, 1);
					const clock = vi.spyOn(Date, "now").mockReturnValue(FAR_START);
					try {
						const night = await passReportNight(instance, state, clock);
						const original = (await instance.readStorageFacts("owner"))
							?.cleanup;
						expect(original?.report_state).toBe("confirmed");
						const old = state.storage.sql
							.exec<{ value: string }>(
								"SELECT value FROM meta WHERE key='blob_gc_control_v1'",
							)
							.one().value;
						const plan = JSON.parse(old);
						expect(plan.activation).toEqual(expect.any(String));
						expect(plan.report.activation).toBe(plan.activation);
						expect(await bucketGuard()).toMatchObject({
							confirmed_report: { activation: plan.activation },
						});
						if (scenario === "enabled restart") {
							const restart = new Vault(state, { ...settings });
							expect(
								(await restart.readStorageFacts("owner"))?.cleanup,
							).toEqual(original);
							await alarmAt(restart, state, clock, night);
							expect((await restart.readBlobGcStatus("owner"))?.phase).toBe(
								"deleting",
							);
							const active = new Vault(state, settings);
							await alarmAt(active, state, clock, night + 60_000);
							expect(await env.R2_BUCKET.head(`blobs/${hash}`)).toBeNull();
							return;
						}
						const read = vi.spyOn(R2BlobGcStore.prototype, "readGuard");
						const write = vi.spyOn(R2BlobGcStore.prototype, "writeGuard");
						try {
							const off = new Vault(state, {
								...settings,
								BLOB_GC_AUTOMATIC: "off",
							});
							// A start must not wait for the bucket: a hung request would block the vault.
							await off.readBlobGcStatus("owner");
							expect(read).not.toHaveBeenCalled();
							expect(write).not.toHaveBeenCalled();
							expect(
								(await off.readStorageFacts("owner"))?.cleanup.report,
							).toBeNull();
							// "off restart" has no alarm while the switch is off.
							if (scenario !== "off restart") {
								if (scenario === "failed clear")
									write.mockRejectedValueOnce(new Error("offline"));
								await alarmAt(off, state, clock, FAR_START);
								expect(write).toHaveBeenCalled();
							}
						} finally {
							read.mockRestore();
							write.mockRestore();
						}
						if (scenario !== "restored plan")
							expect(await bucketGuard()).toHaveProperty("confirmed_report");
						else
							expect(await bucketGuard()).not.toHaveProperty(
								"confirmed_report",
							);
						// Repeat the exact times and totals so that only the activation distinguishes the reports.
						const on = new Vault(state, settings);
						const first = expectedNextNightlyDeadline(FAR_START);
						await alarmAt(on, state, clock, first);
						await alarmAt(on, state, clock, expectedNextNightlyDeadline(first));
						if (scenario === "restored plan") {
							await confirmReport(on);
							expect(
								(await on.readStorageFacts("owner"))?.cleanup,
							).toMatchObject({
								report: original?.report,
								report_state: "confirmed",
							});
							expect((await bucketGuard())?.confirmed_report).not.toMatchObject(
								{ activation: plan.activation },
							);
							state.storage.sql.exec(
								"UPDATE meta SET value=? WHERE key='blob_gc_control_v1'",
								old,
							);
						}
						const current =
							scenario === "restored plan" ? new Vault(state, settings) : on;
						expect(
							(await current.readStorageFacts("owner"))?.cleanup,
						).toMatchObject({
							report: original?.report,
							report_state: "waiting",
						});
						await alarmAt(current, state, clock, night);
						await alarmAt(current, state, clock, night + 60_000);
						expect(await env.R2_BUCKET.head(`blobs/${hash}`)).not.toBeNull();
						if (scenario === "off restart") {
							await confirmReport(current);
							expect((await bucketGuard())?.confirmed_report).toMatchObject({
								activation: expect.any(String),
							});
							expect((await bucketGuard())?.confirmed_report).not.toMatchObject(
								{ activation: plan.activation },
							);
						}
					} finally {
						clock.mockRestore();
					}
				});
			} finally {
				await env.R2_BUCKET.delete(`blobs/${hash}`);
			}
		},
	);

	it("clears a confirmation without a plan at an alarm with the switch off", async () => {
		const { stub, name } = configuredVault();
		await runInDurableObject(stub, async (instance, state) => {
			const settings = automaticEnv(name);
			Reflect.set(instance, "env", settings);
			const clock = vi.spyOn(Date, "now").mockReturnValue(FAR_START);
			try {
				await passReportNight(instance, state, clock);
				expect(await bucketGuard()).toHaveProperty("confirmed_report");
				state.storage.sql.exec(
					"DELETE FROM meta WHERE key='blob_gc_control_v1'",
				);
				const off = new Vault(state, { ...settings, BLOB_GC_AUTOMATIC: "off" });
				await alarmAt(off, state, clock, FAR_START);
				expect(await bucketGuard()).not.toHaveProperty("confirmed_report");
			} finally {
				clock.mockRestore();
			}
		});
	});

	it("only reports in the first night after activation, then removes at night, and keeps new and used files", async () => {
		const { stub, name } = configuredVault();
		const needed = await putBlob("a7".repeat(32), "needed");
		const unused = await putBlob("b8".repeat(32), "unused");
		const fresh = "c9".repeat(32);
		await env.R2_BUCKET.put("backups/night.zip", "archive");
		try {
			await runInDurableObject(stub, async (instance, state) => {
				Reflect.set(instance, "env", automaticEnv(name));
				seedCurrentFiles(state.storage, 1);
				state.storage.sql.exec(
					"INSERT INTO revisions(path,rev,hash,size,kind,blob_hash,deleted,origin,at) VALUES ('needed.pdf',1,?,6,'blob',?,0,'fixture',?)",
					needed,
					needed,
					FAR_START,
				);
				const clock = vi.spyOn(Date, "now");
				try {
					// The first alarm with the two settings only plans the next night.
					const first = expectedNextNightlyDeadline(FAR_START);
					await alarmAt(instance, state, clock, first);
					expect((await instance.readBlobGcStatus("owner"))?.phase).toBe(
						"idle",
					);
					const reportNight = expectedNextNightlyDeadline(first);
					expect(
						(await instance.readStorageFacts("owner"))?.cleanup,
					).toMatchObject({
						automatic: { enabled: true, confirmed: true, next_at: reportNight },
						report: null,
					});

					// The first night only reports: one unused file of two, and no removal.
					for (let step = 0; step < 4; step += 1)
						await alarmAt(instance, state, clock, reportNight + step * 60_000);
					expect(await instance.readBlobGcStatus("owner")).toMatchObject({
						phase: "idle",
						marked_count: 0,
					});
					const facts = (await instance.readStorageFacts("owner"))?.cleanup;
					expect(facts?.report).toEqual({
						at: reportNight,
						count: 1,
						bytes: 6,
						listed: 2,
					});
					expect(facts?.last).toBeNull();
					expect(facts?.report_state).toBe("waiting");
					expect(await env.R2_BUCKET.head(`blobs/${unused}`)).not.toBeNull();

					// Without a confirmation, the next night reports again and removes nothing.
					const secondNight = expectedNextNightlyDeadline(reportNight);
					for (let step = 0; step < 4; step += 1)
						await alarmAt(instance, state, clock, secondNight + step * 60_000);
					expect(await env.R2_BUCKET.head(`blobs/${unused}`)).not.toBeNull();
					const again = (await instance.readStorageFacts("owner"))?.cleanup;
					expect(again).toMatchObject({
						report: { at: secondNight, count: 1, bytes: 6 },
						report_state: "waiting",
						last: null,
					});
					// A confirmation of other numbers, and one of another subject, change nothing.
					expect(
						await instance.confirmBlobGcReport("owner", {
							at: reportNight,
							count: 1,
							bytes: 6,
						}),
					).toBe("blob_gc_report_changed");
					await instance.confirmBlobGcReport("owner", {
						at: secondNight,
						count: 2,
						bytes: 6,
					});
					expect(
						await instance.confirmBlobGcReport("another", {
							at: secondNight,
							count: 1,
							bytes: 6,
						}),
					).toBeNull();
					expect(
						(await instance.readStorageFacts("owner"))?.cleanup.report_state,
					).toBe("waiting");
					expect(await bucketGuard()).not.toHaveProperty("confirmed_report");
					// The owner confirms the stored report. The confirmation is in the bucket.
					expect(
						await instance.confirmBlobGcReport("owner", {
							at: secondNight,
							count: 1,
							bytes: 6,
						}),
					).toMatchObject({ phase: "idle" });
					expect(
						(await instance.readStorageFacts("owner"))?.cleanup.report_state,
					).toBe("confirmed");
					expect(await bucketGuard()).toMatchObject({
						confirmed_report: { at: secondNight, count: 1, bytes: 6 },
					});

					// A file that arrives 1 hour before the next run is inside the grace window.
					// The local bucket stamps it with the real time, so the list gives it that age.
					const planned = expectedNextNightlyDeadline(secondNight);
					const bucket = Reflect.get(
						Reflect.get(instance, "blobGcService") as object,
						"objects",
					) as BlobGcObjectStore;
					const list = bucket.list.bind(bucket);
					vi.spyOn(bucket, "list").mockImplementation(async (cursor) => {
						const page = await list(cursor);
						return {
							...page,
							objects: page.objects.map((object) =>
								object.hash === fresh
									? { ...object, uploadedAt: planned - 3_600_000 }
									: object,
							),
						};
					});
					await env.R2_BUCKET.put(`blobs/${fresh}`, "fresh");

					for (let step = 0; step < 4; step += 1)
						await alarmAt(instance, state, clock, planned + step * 60_000);
					expect(await instance.readBlobGcStatus("owner")).toMatchObject({
						phase: "idle",
						delete_state: "idle",
					});
					expect(
						(await instance.readStorageFacts("owner"))?.cleanup.last,
					).toMatchObject({ freed_count: 1, freed_bytes: 6 });
					expect(await env.R2_BUCKET.head(`blobs/${unused}`)).toBeNull();

					// The switch goes off: the report and its confirmation leave. After the switch
					// comes on again, the stored confirmation of before is of no use.
					Reflect.set(instance, "env", {
						...automaticEnv(name),
						BLOB_GC_AUTOMATIC: undefined,
					});
					const off = expectedNextNightlyDeadline(planned);
					await alarmAt(instance, state, clock, off);
					expect(await bucketGuard()).not.toHaveProperty("confirmed_report");
					expect(
						(await instance.readStorageFacts("owner"))?.cleanup,
					).toMatchObject({ report: null, report_state: "none" });
				} finally {
					clock.mockRestore();
				}
			});
			expect(await env.R2_BUCKET.head(`blobs/${unused}`)).toBeNull();
			expect(await env.R2_BUCKET.head(`blobs/${needed}`)).not.toBeNull();
			expect(await env.R2_BUCKET.head(`blobs/${fresh}`)).not.toBeNull();
			expect(await env.R2_BUCKET.head("backups/night.zip")).not.toBeNull();
		} finally {
			await env.R2_BUCKET.delete([
				`blobs/${needed}`,
				`blobs/${unused}`,
				`blobs/${fresh}`,
				"backups/night.zip",
			]);
		}
	});

	it("keeps a file whose kept version comes back between the night that selects it and the removal", async () => {
		const { stub, name } = configuredVault();
		const restored = await putBlob("e1".repeat(32), "restored");
		const unused = await putBlob("f2".repeat(32), "unused");
		try {
			await runInDurableObject(stub, async (instance, state) => {
				Reflect.set(instance, "env", automaticEnv(name));
				seedCurrentFiles(state.storage, 1);
				const clock = vi.spyOn(Date, "now");
				try {
					const planned = await passReportNight(instance, state, clock);
					// The run starts and selects the two files, which nothing uses.
					await alarmAt(instance, state, clock, planned);
					expect(await instance.readBlobGcStatus("owner")).toMatchObject({
						phase: "deleting",
						delete_state: "idle",
						marked_count: 2,
					});
					// Before the removal, a kept version refers to one of them again. The row comes
					// on a path that is not a publication, as after a database of another time.
					state.storage.sql.exec(
						"INSERT INTO revisions(path,rev,hash,size,kind,blob_hash,deleted,origin,at) VALUES ('restored.pdf',1,?,8,'blob',?,0,'fixture',?)",
						restored,
						restored,
						planned,
					);
					for (let step = 1; step < 4; step += 1)
						await alarmAt(instance, state, clock, planned + step * 60_000);
					expect(await instance.readBlobGcStatus("owner")).toMatchObject({
						phase: "idle",
						delete_state: "idle",
						marked_count: 0,
					});
					expect(
						(await instance.readStorageFacts("owner"))?.cleanup.last,
					).toMatchObject({ freed_count: 1, freed_bytes: 6 });
				} finally {
					clock.mockRestore();
				}
			});
			expect(await env.R2_BUCKET.head(`blobs/${restored}`)).not.toBeNull();
			expect(await env.R2_BUCKET.head(`blobs/${unused}`)).toBeNull();
		} finally {
			await env.R2_BUCKET.delete([`blobs/${restored}`, `blobs/${unused}`]);
		}
	});

	it.each([undefined, "", "true", "YES", "no"])(
		"plans and starts no automatic cleanup while the second setting is %j",
		async (confirmed) => {
			const { stub, name } = configuredVault();
			const unused = await putBlob("a1".repeat(32), "unused");
			try {
				await runInDurableObject(stub, async (instance, state) => {
					Reflect.set(instance, "env", {
						...automaticEnv(name),
						BLOB_GC_SHARED_BUCKET_CONFIRMED: confirmed,
					});
					seedCurrentFiles(state.storage, 1);
					const clock = vi.spyOn(Date, "now");
					try {
						let night = expectedNextNightlyDeadline(FAR_START);
						for (let count = 0; count < 4; count += 1) {
							await alarmAt(instance, state, clock, night);
							night = expectedNextNightlyDeadline(night);
						}
						expect(await instance.readBlobGcStatus("owner")).toMatchObject({
							phase: "idle",
							marked_count: 0,
						});
						expect(
							(await instance.readStorageFacts("owner"))?.cleanup,
						).toMatchObject({
							automatic: { enabled: true, confirmed: false, next_at: null },
							report: null,
						});
					} finally {
						clock.mockRestore();
					}
				});
				expect(await env.R2_BUCKET.head(`blobs/${unused}`)).not.toBeNull();
			} finally {
				await env.R2_BUCKET.delete(`blobs/${unused}`);
			}
		},
	);

	it("ends an automatic run at the next alarm after a setting goes off, and removes nothing more", async () => {
		const { stub, name } = configuredVault();
		const unused = await putBlob("a2".repeat(32), "unused");
		try {
			await runInDurableObject(stub, async (instance, state) => {
				Reflect.set(instance, "env", automaticEnv(name));
				seedCurrentFiles(state.storage, 1);
				const clock = vi.spyOn(Date, "now");
				try {
					const planned = await passReportNight(instance, state, clock);
					await alarmAt(instance, state, clock, planned);
					expect(await instance.readBlobGcStatus("owner")).toMatchObject({
						phase: "deleting",
						marked_count: 1,
					});
					// The next deploy has the switch off. The run is in its removal phase.
					Reflect.set(instance, "env", {
						...automaticEnv(name),
						BLOB_GC_AUTOMATIC: undefined,
					});
					for (let step = 1; step < 4; step += 1)
						await alarmAt(instance, state, clock, planned + step * 60_000);
					expect(await instance.readBlobGcStatus("owner")).toMatchObject({
						phase: "idle",
						marked_count: 0,
						delete_state: "idle",
					});
				} finally {
					clock.mockRestore();
				}
			});
			expect(await env.R2_BUCKET.head(`blobs/${unused}`)).not.toBeNull();
		} finally {
			await env.R2_BUCKET.delete(`blobs/${unused}`);
		}
	});

	/** Read the guard object of the bucket as its stored JSON, or `null`. */
	async function bucketGuard(): Promise<Record<string, unknown> | null> {
		const object = await env.R2_BUCKET.get(BLOB_GC_GUARD_KEY);
		return object === null ? null : await object.json();
	}

	/** Make `seq` the head of the database, with one change row there for the file `path`. */
	function setHead(storage: DurableObjectStorage, seq: number, path: string) {
		storage.sql.exec("DELETE FROM changes WHERE seq = ?", seq);
		storage.sql.exec(
			"INSERT INTO changes(seq,op,path,rev,hash,origin,at) VALUES (?, 'put', ?, 1, 'h', 'fixture', ?)",
			seq,
			path,
			FAR_START,
		);
		storage.sql.exec(
			"UPDATE meta SET value = ? WHERE key = 'head_seq'",
			String(seq),
		);
	}

	it("removes nothing in a database that does not continue the history of an earlier cleanup, until the owner accepts it", async () => {
		const { stub, name } = configuredVault();
		const unused = await putBlob("a3".repeat(32), "unused");
		try {
			await runInDurableObject(stub, async (instance, state) => {
				Reflect.set(instance, "env", automaticEnv(name));
				seedCurrentFiles(state.storage, 1);
				const bucket = Reflect.get(
					Reflect.get(instance, "blobGcService") as object,
					"objects",
				) as BlobGcObjectStore;
				const remove = vi.spyOn(bucket, "delete");
				const clock = vi.spyOn(Date, "now");
				try {
					// An alarm at head sequence 50 writes the guard outside the database.
					setHead(state.storage, 50, "fifty.md");
					const first = expectedNextNightlyDeadline(FAR_START);
					await alarmAt(instance, state, clock, first);
					const written = await bucketGuard();
					expect(written).toMatchObject({ head_seq: 50, latched_at: null });
					expect(written?.head_id).toMatch(/^[0-9a-f]{64}$/);

					// The database goes back to sequence 10, as after a restore. A run that it
					// holds from that time, a start of the owner and the nights remove nothing.
					setHead(state.storage, 10, "ten.md");
					const store = Reflect.get(
						instance,
						"blobGcStore",
					) as SqliteBlobGcStore;
					await store.start();
					await store.markAndAdvance(
						(await store.runState()).runId ?? "",
						null,
						[{ hash: unused, size: 6 }],
						null,
					);
					let night = expectedNextNightlyDeadline(first);
					for (let count = 0; count < 3; count += 1) {
						await alarmAt(instance, state, clock, night);
						await alarmAt(instance, state, clock, night + 60_000);
						expect(
							await instance.collectBlobGcBatch("owner", false, {
								count: 1,
								bytes: 6,
							}),
						).toMatchObject({ phase: "idle", marked_count: 0 });
						// Forty new changes bring the restored database to sequence 50 again,
						// with another change there. The refusal stays.
						if (count === 0) setHead(state.storage, 50, "other.md");
						// Then the numbers pass the guard. The refusal still stays.
						if (count === 1) setHead(state.storage, 60, "sixty.md");
						night = expectedNextNightlyDeadline(night);
					}
					expect(remove).not.toHaveBeenCalled();
					expect(
						(await instance.readStorageFacts("owner"))?.cleanup.refusal,
					).toMatchObject({ kind: "database_restored" });
					// The guard did not follow the other database, and the latch is in the bucket.
					expect(await bucketGuard()).toMatchObject({
						head_seq: 50,
						head_id: written?.head_id,
						latched_at: expect.any(Number),
					});
					expect(await env.R2_BUCKET.head(`blobs/${unused}`)).not.toBeNull();

					// Another subject cannot accept the database. The owner can.
					expect(await instance.acceptBlobGcDatabase("another")).toBeNull();
					expect(await bucketGuard()).toMatchObject({ head_seq: 50 });
					expect(await instance.acceptBlobGcDatabase("owner")).toMatchObject({
						phase: "idle",
					});
					expect(await bucketGuard()).toMatchObject({
						head_seq: 60,
						latched_at: null,
					});
					expect(
						(await instance.readStorageFacts("owner"))?.cleanup.refusal,
					).toBeNull();
					// The acceptance started nothing. A start of the owner then removes the file.
					expect(remove).not.toHaveBeenCalled();
					for (let step = 0; step < 3; step += 1)
						await instance.collectBlobGcBatch("owner");
					expect(remove).toHaveBeenCalledExactlyOnceWith([unused]);
				} finally {
					clock.mockRestore();
				}
			});
			expect(await env.R2_BUCKET.head(`blobs/${unused}`)).toBeNull();
		} finally {
			await env.R2_BUCKET.delete(`blobs/${unused}`);
		}
	});

	it("keeps the refusal of a database for a new instance, and offers the owner action for a guard that does not decode", async () => {
		for (const text of [
			JSON.stringify({
				version: 2,
				epoch: "f".repeat(32),
				head_seq: 900,
				head_id: null,
				latched_at: 5,
				hold_all_until: null,
				holds: {},
			}),
			"{not a guard",
		]) {
			await env.R2_BUCKET.put(BLOB_GC_GUARD_KEY, text);
			const { stub, name } = configuredVault();
			await runInDurableObject(stub, async (instance, state) => {
				Reflect.set(instance, "env", automaticEnv(name));
				seedCurrentFiles(state.storage, 1);
				const kind = text.startsWith("{not")
					? "guard_invalid"
					: "database_restored";
				expect(
					(await instance.readStorageFacts("owner"))?.cleanup.refusal,
				).toMatchObject({ kind });
				expect(await instance.collectBlobGcBatch("owner")).toMatchObject({
					phase: "idle",
				});
				expect(await instance.acceptBlobGcDatabase("owner")).toMatchObject({
					phase: "idle",
				});
				const after = (await instance.readStorageFacts("owner"))?.cleanup;
				expect(after?.refusal).toBeNull();
				expect(await bucketGuard()).toMatchObject({ latched_at: null });
				// The holds of a damaged guard are lost. The facts show the block of all contents.
				expect(after?.held_all_until ?? null).toEqual(
					kind === "guard_invalid" ? expect.any(Number) : null,
				);
			});
		}
	});

	it("starts no cleanup while the held contents are at their limit, and tells the owner", async () => {
		const holds = Object.fromEntries(
			Array.from({ length: BLOB_GC_HOLD_LIMIT }, (_unused, index) => [
				index.toString(16).padStart(64, "0"),
				{ at: FAR_START, pending: false },
			]),
		);
		await env.R2_BUCKET.put(
			BLOB_GC_GUARD_KEY,
			JSON.stringify({
				version: 2,
				epoch: null,
				head_seq: 0,
				head_id: null,
				latched_at: null,
				hold_all_until: null,
				holds,
			}),
		);
		const { stub, name } = configuredVault();
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", automaticEnv(name));
			seedCurrentFiles(state.storage, 1);
			const clock = vi.spyOn(Date, "now").mockReturnValue(FAR_START);
			try {
				expect(await instance.collectBlobGcBatch("owner")).toMatchObject({
					phase: "idle",
				});
				expect(
					(await instance.readStorageFacts("owner"))?.cleanup,
				).toMatchObject({
					refusal: { kind: "holds_full" },
					held_count: BLOB_GC_HOLD_LIMIT,
				});
			} finally {
				clock.mockRestore();
			}
		});
	});

	it("refuses each start and each next step without the second setting, and ends a run of the owner at the next alarm", async () => {
		const { stub, name } = configuredVault();
		const unused = await putBlob("a4".repeat(32), "unused");
		try {
			await runInDurableObject(stub, async (instance, state) => {
				const confirmed = {
					...env,
					OWNER_SUBJECT: "owner",
					VAULT_OBJECT_NAME: name,
					BLOB_GC_SHARED_BUCKET_CONFIRMED: "yes",
				};
				Reflect.set(instance, "env", {
					...confirmed,
					BLOB_GC_SHARED_BUCKET_CONFIRMED: undefined,
				});
				seedCurrentFiles(state.storage, 1);
				const bucket = Reflect.get(
					Reflect.get(instance, "blobGcService") as object,
					"objects",
				) as BlobGcObjectStore;
				const remove = vi.spyOn(bucket, "delete");
				const clock = vi.spyOn(Date, "now");
				try {
					const start = expectedNextNightlyDeadline(FAR_START) + 2 * DAY_MS;
					// Nothing can delete without the setting, so an idle alarm writes no guard.
					await env.R2_BUCKET.delete(BLOB_GC_GUARD_KEY);
					await alarmAt(instance, state, clock, start - 60_000);
					expect(await env.R2_BUCKET.head(BLOB_GC_GUARD_KEY)).toBeNull();
					clock.mockReturnValue(start);
					// The preview stays, and a start does nothing.
					expect(await instance.previewBlobGc("owner")).toEqual({
						count: 1,
						bytes: 6,
					});
					for (const continueOnly of [false, true])
						expect(
							await instance.collectBlobGcBatch("owner", continueOnly, {
								count: 1,
								bytes: 6,
							}),
						).toMatchObject({ phase: "idle", marked_count: 0 });
					expect(
						(await instance.readStorageFacts("owner"))?.cleanup.automatic,
					).toMatchObject({ confirmed: false });

					// A run that the owner started with the setting. Then a deploy removes it.
					Reflect.set(instance, "env", confirmed);
					expect(await instance.collectBlobGcBatch("owner")).toMatchObject({
						phase: "deleting",
						marked_count: 1,
					});
					Reflect.set(instance, "env", {
						...confirmed,
						BLOB_GC_SHARED_BUCKET_CONFIRMED: "no",
					});
					expect(
						await instance.collectBlobGcBatch("owner", true),
					).toMatchObject({ phase: "deleting", marked_count: 1 });
					await alarmAt(instance, state, clock, start + 60_000);
					expect(await instance.readBlobGcStatus("owner")).toMatchObject({
						phase: "idle",
						marked_count: 0,
					});
					expect(remove).not.toHaveBeenCalled();
				} finally {
					clock.mockRestore();
				}
			});
			expect(await env.R2_BUCKET.head(`blobs/${unused}`)).not.toBeNull();
		} finally {
			await env.R2_BUCKET.delete(`blobs/${unused}`);
		}
	});

	it("refuses the upload of a held content before its bytes arrive, and lists the held contents for the owner", async () => {
		const held = "c5".repeat(32);
		const free = "c6".repeat(32);
		// A delete request of an instance that ended: its hold is in the bucket and pending.
		await env.R2_BUCKET.put(
			BLOB_GC_GUARD_KEY,
			JSON.stringify({
				version: 2,
				epoch: null,
				head_seq: 0,
				head_id: null,
				latched_at: null,
				hold_all_until: null,
				holds: { [held]: { at: FAR_START - 60_000, pending: true } },
			}),
		);
		const { stub, name } = configuredVault();
		await runInDurableObject(stub, async (instance) => {
			Reflect.set(instance, "env", automaticEnv(name));
			const ticket = { ok: true, ticket: { id: "1".repeat(32) } };
			const authorize = vi.fn(async () => ticket);
			Reflect.set(instance, "mutationCoordinator", {
				...(Reflect.get(instance, "mutationCoordinator") as object),
				authorizeBlob: authorize,
			});
			Reflect.set(instance, "blobGuideGate", async () => ({ ok: true }));
			const get = vi.spyOn(env.R2_BUCKET, "get");
			const clock = vi.spyOn(Date, "now").mockReturnValue(FAR_START);
			try {
				/** Ask for the upload of the content `hash`. */
				const upload = (hash: string) =>
					instance.authorizeBlob(
						{} as never,
						{ op: "put", payload_hash: hash } as never,
						"admission",
						"rest",
					);
				expect(await upload(held)).toEqual({
					ok: false,
					failure: { kind: "blob_gc_in_progress", retry_after_seconds: 300 },
				});
				expect(await upload(free)).toBe(ticket);
				expect(await upload(free)).toBe(ticket);
				// The three uploads made one read of the guard object. The new instance stored
				// one time that the result of the earlier request is unknown.
				expect(
					get.mock.calls.filter(([key]) => key === BLOB_GC_GUARD_KEY),
				).toHaveLength(1);
				expect((await bucketGuard())?.holds).toEqual({
					[held]: { at: FAR_START, pending: false },
				});
				// The hold ends 24 hours after the new instance found the request.
				const cleanup = (await instance.readStorageFacts("owner"))?.cleanup;
				expect(cleanup).toMatchObject({
					held_count: 1,
					held: [{ hash: held, release_at: FAR_START + DAY_MS }],
				});
				clock.mockReturnValue(FAR_START + DAY_MS);
				expect(await upload(held)).toBe(ticket);
			} finally {
				clock.mockRestore();
				get.mockRestore();
			}
		});
	});

	it("removes nothing from a storage with files when the vault has no file, at night and on a start of the owner", async () => {
		const { stub, name } = configuredVault();
		const hashes = ["b1", "b2", "b3"].map((pair) => pair.repeat(32));
		for (const hash of hashes) await putBlob(hash, "orphan");
		try {
			await runInDurableObject(stub, async (instance, state) => {
				Reflect.set(instance, "env", automaticEnv(name));
				const clock = vi.spyOn(Date, "now");
				try {
					let night = await passReportNight(instance, state, clock);
					for (let count = 0; count < 2; count += 1) {
						for (let step = 0; step < 4; step += 1)
							await alarmAt(instance, state, clock, night + step * 60_000);
						night = expectedNextNightlyDeadline(night);
					}
					const facts = (await instance.readStorageFacts("owner"))?.cleanup;
					expect(facts?.refusal).toMatchObject({
						kind: "few_files",
						count: 3,
						listed: 3,
					});
					// The report run saw the same selection and did not end the report phase.
					expect(facts?.report).toMatchObject({ count: 3, listed: 3 });
					expect(facts?.report_state).toBe("refused");
					if (!facts?.report) throw new Error("Missing refused report");
					expect(
						await instance.confirmBlobGcReport("owner", facts.report),
					).toBe("blob_gc_report_changed");
					expect(await bucketGuard()).not.toHaveProperty("confirmed_report");
					// The exact numbers of the owner do not pass this rule.
					for (let step = 0; step < 3; step += 1)
						expect(
							await instance.collectBlobGcBatch("owner", false, {
								count: 3,
								bytes: 18,
							}),
						).toMatchObject({ phase: "idle", marked_count: 0 });
				} finally {
					clock.mockRestore();
				}
			});
			for (const hash of hashes)
				expect(await env.R2_BUCKET.head(`blobs/${hash}`)).not.toBeNull();
		} finally {
			await env.R2_BUCKET.delete(hashes.map((hash) => `blobs/${hash}`));
		}
	});

	it("starts no automatic cleanup in an object that is not the configured one", async () => {
		const { name } = configuredVault();
		const other = ownVault();
		const unused = await putBlob("d0".repeat(32), "unused");
		try {
			await runInDurableObject(other, async (instance, state) => {
				Reflect.set(instance, "env", {
					...env,
					VAULT_OBJECT_NAME: name,
					BLOB_GC_AUTOMATIC: "on",
					BLOB_GC_SHARED_BUCKET_CONFIRMED: "yes",
				});
				const clock = vi.spyOn(Date, "now");
				try {
					const nightly = expectedNextNightlyDeadline(FAR_START);
					for (const now of [nightly, nightly + DAY_MS, nightly + 2 * DAY_MS]) {
						clock.mockReturnValue(now);
						await state.storage.deleteAlarm();
						await instance.alarm();
					}
				} finally {
					clock.mockRestore();
				}
				expect(
					state.storage.sql
						.exec(
							"SELECT key FROM meta WHERE key IN ('blob_gc_control_v1','blob_gc_cleanup_v1')",
						)
						.toArray(),
				).toEqual([]);
				expect(
					state.storage.sql
						.exec("SELECT value FROM meta WHERE key='blob_gc_phase'")
						.toArray(),
				).toEqual([{ value: "idle" }]);
			});
			expect(await env.R2_BUCKET.head(`blobs/${unused}`)).not.toBeNull();
		} finally {
			await env.R2_BUCKET.delete(`blobs/${unused}`);
		}
	});

	it("waits longer after each bucket failure and stops its tries at the limit", async () => {
		const { stub, name } = configuredVault();
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", {
				...env,
				OWNER_SUBJECT: "owner",
				VAULT_OBJECT_NAME: name,
				BLOB_GC_SHARED_BUCKET_CONFIRMED: "yes",
			});
			const bucket = Reflect.get(
				Reflect.get(instance, "blobGcService") as object,
				"objects",
			) as BlobGcObjectStore;
			const list = vi
				.spyOn(bucket, "list")
				.mockRejectedValue(new Error("synthetic bucket failure"));
			const clock = vi.spyOn(Date, "now");
			try {
				// 12:00 UTC, so no nightly time is near a retry time.
				const start = expectedNextNightlyDeadline(FAR_START) + 9 * 3_600_000;
				clock.mockReturnValue(start);
				await state.storage.deleteAlarm();
				// The start of the owner is the first failed step.
				expect(await instance.collectBlobGcBatch("owner")).toMatchObject({
					phase: "marking",
					failure: "blob_gc_unavailable",
				});
				expect(await state.storage.getAlarm()).toBe(start + 60_000);

				const minute = 60_000;
				const waits = [2, 4, 8, 16, 32, 60].map((minutes) => minutes * minute);
				let now = start + minute;
				for (const wait of waits) {
					// An alarm before the retry time runs no batch and keeps that time.
					const calls = list.mock.calls.length;
					clock.mockReturnValue(now - 1);
					await state.storage.deleteAlarm();
					await instance.alarm();
					expect(list.mock.calls.length).toBe(calls);
					expect(await state.storage.getAlarm()).toBe(now);

					clock.mockReturnValue(now);
					await state.storage.deleteAlarm();
					await instance.alarm();
					expect(list.mock.calls.length).toBe(calls + 1);
					expect(await state.storage.getAlarm()).toBe(now + wait);
					now += wait;
				}
				// The eighth failure in sequence is the limit: the alarm plans no more try.
				clock.mockReturnValue(now);
				await state.storage.deleteAlarm();
				await instance.alarm();
				expect(await state.storage.getAlarm()).toBe(
					expectedNextNightlyDeadline(now),
				);
				expect(
					(await instance.readStorageFacts("owner"))?.cleanup.retry,
				).toEqual({ failures: 8, next_at: null });
				const calls = list.mock.calls.length;
				clock.mockReturnValue(expectedNextNightlyDeadline(now));
				await state.storage.deleteAlarm();
				await instance.alarm();
				expect(list.mock.calls.length).toBe(calls);

				// A request of the owner tries again. After a step that succeeds, the alarm
				// continues at the normal interval.
				list.mockResolvedValue({ objects: [], cursor: "next-page" });
				const later = expectedNextNightlyDeadline(now) + 3_600_000;
				clock.mockReturnValue(later);
				await state.storage.deleteAlarm();
				expect(await instance.collectBlobGcBatch("owner")).toMatchObject({
					phase: "marking",
					failure: null,
				});
				expect(await state.storage.getAlarm()).toBe(later + minute);
				expect(
					(await instance.readStorageFacts("owner"))?.cleanup.retry,
				).toBeNull();
			} finally {
				clock.mockRestore();
			}
		});
	});

	it("continues an unknown delete only on a request of the owner after the wait", async () => {
		const { stub, name } = configuredVault();
		const marked = "e1".repeat(32);
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", {
				...env,
				OWNER_SUBJECT: "owner",
				VAULT_OBJECT_NAME: name,
				BLOB_GC_AUTOMATIC: "on",
				BLOB_GC_SHARED_BUCKET_CONFIRMED: "yes",
			});
			const bucket = Reflect.get(
				Reflect.get(instance, "blobGcService") as object,
				"objects",
			) as BlobGcObjectStore;
			const remove = vi.spyOn(bucket, "delete").mockResolvedValue(undefined);
			const store = Reflect.get(instance, "blobGcStore") as SqliteBlobGcStore;
			const clock = vi.spyOn(Date, "now");
			try {
				const start = expectedNextNightlyDeadline(FAR_START);
				clock.mockReturnValue(start);
				// A run in the delete phase with an open claim, then a restart of the object.
				seedCurrentFiles(state.storage, 1);
				await store.start();
				const run = (await store.runState()).runId ?? "";
				await store.markAndAdvance(
					run,
					null,
					[{ hash: marked, size: 4 }],
					null,
				);
				await store.claimDeleteBatch(crypto.randomUUID());
				store.markInterruptedDeleteUnknown();
				const continueAt = start + 3_600_000;
				expect(
					(await instance.readStorageFacts("owner"))?.cleanup.stopped,
				).toEqual({ continue_at: continueAt });

				// No alarm releases the claim, also long after the wait and with the switch on.
				for (const now of [start + 60_000, continueAt + DAY_MS]) {
					clock.mockReturnValue(now);
					await state.storage.deleteAlarm();
					await instance.alarm();
				}
				// A request of the owner before the wait changes nothing.
				clock.mockReturnValue(continueAt - 1);
				expect(await instance.collectBlobGcBatch("owner")).toMatchObject({
					delete_state: "unknown",
					marked_count: 1,
				});
				expect(remove).not.toHaveBeenCalled();

				// After the wait, it sends the delete of the same marked hash again.
				clock.mockReturnValue(continueAt);
				expect(await instance.collectBlobGcBatch("owner")).toMatchObject({
					phase: "deleting",
					delete_state: "idle",
					marked_count: 0,
				});
				expect(remove).toHaveBeenCalledExactlyOnceWith([marked]);
			} finally {
				clock.mockRestore();
			}
		});
	});

	it("gives the owner the cleanup facts and the storage use, and nothing to another subject", async () => {
		const stub = ownVault();
		await runInDurableObject(stub, async (instance) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: "owner" });
			expect(await instance.readStorageFacts("another")).toBeNull();
			const facts = await instance.readStorageFacts("owner");
			expect(facts?.cleanup).toEqual({
				run: null,
				last: null,
				automatic: { enabled: false, confirmed: false, next_at: null },
				retry: null,
				stopped: null,
				report: null,
				refusal: null,
				held: [],
				held_count: 0,
				held_all_until: null,
				report_state: "none",
			});
			expect(facts?.usage).toEqual({
				database: {
					bytes: expect.any(Number),
					limit_bytes: SQLITE_CAPACITY_LIMITS.databaseLimitBytes,
				},
				attachments: {
					bytes: 0,
					warning_bytes: SQLITE_CAPACITY_LIMITS.blobAlertBytes,
				},
				backups: { count: 0, bytes: 0 },
				measured_at: expect.any(Number),
			});
			expect(facts?.usage.database.bytes).toBeGreaterThan(0);
		});
	});

	it("measures the storage use at most one time in 10 minutes", async () => {
		const stub = ownVault();
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: "owner" });
			const store = Reflect.get(
				instance,
				"measurementStore",
			) as SqliteMeasurementsStore;
			const scan = vi.spyOn(store, "readStorage");
			const clock = vi.spyOn(Date, "now");
			try {
				const start = 1_900_000_000_000;
				clock.mockReturnValue(start);
				const first = await instance.readStorageFacts("owner");
				expect(first?.usage.measured_at).toBe(start);
				expect(scan).toHaveBeenCalledTimes(1);

				// A reference that arrives later shows only after the next measurement.
				state.storage.sql.exec(
					"INSERT INTO revisions(path,rev,hash,size,kind,blob_hash,deleted,origin,at) VALUES ('a.pdf',1,?,9,'blob',?,0,'fixture',1)",
					"f2".repeat(32),
					"f2".repeat(32),
				);
				// Each poll of the console in the next 10 minutes reads no row for the use.
				for (const later of [15_000, 300_000, 599_999]) {
					clock.mockReturnValue(start + later);
					const again = await instance.readStorageFacts("owner");
					expect(again?.usage).toEqual(first?.usage);
				}
				expect(scan).toHaveBeenCalledTimes(1);

				clock.mockReturnValue(start + 600_000);
				const fresh = await instance.readStorageFacts("owner");
				expect(scan).toHaveBeenCalledTimes(2);
				expect(fresh?.usage.measured_at).toBe(start + 600_000);
				expect(fresh?.usage.attachments.bytes).toBe(9);
			} finally {
				clock.mockRestore();
			}
		});
	});

	it("counts as backups only the archives that the storage still keeps", async () => {
		const stub = ownVault();
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: "owner" });
			const now = 1_900_000_000_000;
			const day = 86_400_000;
			/** Record one export that started 60 seconds before `finishedAt`. */
			const record = (
				id: string,
				status: string,
				finishedAt: number | null,
				size: number | null,
			) =>
				state.storage.sql.exec(
					"INSERT INTO packed_exports(id,epoch,created_at,head_seq,status,object_key,started_at,finished_at,size,zip_state,manifest_size,completed_parts) VALUES (?,?,?,1,?,?,?,?,?,'{}',0,'[]')",
					id,
					"0123456789abcdef0123456789abcdef",
					`2026-01-01T00:00:00.${id}Z`,
					status,
					`backups/${id}.zip`,
					(finishedAt ?? now) - 60_000,
					finishedAt,
					size,
				);
			record("001", "complete", now - 60_000, 100);
			record("002", "complete", now - 15 * day + 1, 20);
			// The storage removed these two archives: they ended 15 days before, or more.
			record("003", "complete", now - 15 * day, 4_000);
			record("004", "complete", now - 400 * day, 8_000);
			record("005", "failed", now - 60_000, null);
			record("006", "uploading", null, null);
			const clock = vi.spyOn(Date, "now").mockReturnValue(now);
			try {
				expect(
					(await instance.readStorageFacts("owner"))?.usage.backups,
				).toEqual({ count: 2, bytes: 120 });
			} finally {
				clock.mockRestore();
			}
		});
	});

	it("starts no cleanup from a continuation request when no cleanup is active", async () => {
		const { stub, name } = configuredVault();
		await runInDurableObject(stub, async (instance) => {
			Reflect.set(instance, "env", {
				...env,
				OWNER_SUBJECT: "owner",
				VAULT_OBJECT_NAME: name,
				BLOB_GC_SHARED_BUCKET_CONFIRMED: "yes",
			});
			// The cleanup that the owner saw ended before the request arrived.
			expect(await instance.collectBlobGcBatch("owner", true)).toMatchObject({
				phase: "idle",
			});
			expect(await instance.readBlobGcStatus("owner")).toMatchObject({
				phase: "idle",
			});
			// The request without the member starts one, and a continuation then advances it.
			const bucket = Reflect.get(
				Reflect.get(instance, "blobGcService") as object,
				"objects",
			) as BlobGcObjectStore;
			vi.spyOn(bucket, "list").mockResolvedValue({
				objects: [],
				cursor: "next-page",
			});
			expect(await instance.collectBlobGcBatch("owner")).toMatchObject({
				phase: "marking",
			});
			vi.spyOn(bucket, "list").mockResolvedValue({ objects: [], cursor: null });
			expect(await instance.collectBlobGcBatch("owner", true)).toMatchObject({
				phase: "deleting",
			});
		});
	});
});
