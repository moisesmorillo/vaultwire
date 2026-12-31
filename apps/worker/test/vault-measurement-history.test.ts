import { env, runInDurableObject } from "cloudflare:test";
import {
	MEASUREMENT_HISTORY_LIMITS,
	MeasurementHistoryResponseSchema,
	MeasurementHourSchema,
} from "@vaultwire/protocol";
import {
	createMeasurementHistory,
	MEASUREMENT_HISTORY_PRUNE_BATCH,
} from "@worker/application/measurement-history";
import { SqliteMeasurementHistoryStore } from "@worker/infrastructure/sqlite/measurement-history";
import { describe, expect, it } from "vitest";

/** Milliseconds of one history hour. */
const HOUR = MEASUREMENT_HISTORY_LIMITS.hourMs;
/** Retention of the history in milliseconds. */
const RETENTION = MEASUREMENT_HISTORY_LIMITS.retentionHours * HOUR;
/** Synthetic owner subject of the Vault under test. */
const OWNER = "synthetic-owner";

/** Start of the UTC hour of a Unix millisecond time. */
function hourOf(at: number): number {
	return at - (at % HOUR);
}

/** Count the stored hour rows. */
function rowCount(storage: DurableObjectStorage): number {
	return storage.sql
		.exec<{ count: number }>("SELECT COUNT(*) AS count FROM measurement_hours")
		.one().count;
}

/** Insert hour rows with a synthetic value. A prune does not read the value. */
function seedRows(
	storage: DurableObjectStorage,
	newest: number,
	count: number,
): void {
	for (let index = 0; index < count; index += 1)
		storage.sql.exec(
			"INSERT INTO measurement_hours (hour_start, value) VALUES (?, 'synthetic')",
			newest - index * HOUR,
		);
}

describe("native Vault measurement history", () => {
	it("stores one validated row for each hour and one write for each observation", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, (_instance, state) => {
			const now = Date.UTC(2026, 11, 30, 10, 30);
			const store = new SqliteMeasurementHistoryStore(state.storage);
			const history = createMeasurementHistory(store, () => now);
			/** Count of the rows that this connection changed so far. */
			const changedRows = () =>
				state.storage.sql.exec("SELECT total_changes() AS changes").one()
					.changes as number;
			const changesBefore = changedRows();
			history.recordRequest({
				client_id: "device-1",
				protocol: "rest",
				feed_request: true,
				observed_at: now,
			});
			history.recordFeedPreparation({
				client_id: "device-1",
				observed_at: now + 12,
				duration_ms: 12,
			});
			history.recordRequest({
				client_id: "agent-1",
				protocol: "mcp",
				feed_request: false,
				observed_at: hourOf(now) - 1,
			});
			// Three observations change three rows: no other table and no index row.
			expect(changedRows() - changesBefore).toBe(3);
			const rows = state.storage.sql
				.exec<{ hour_start: number; value: string }>(
					"SELECT hour_start, value FROM measurement_hours ORDER BY hour_start",
				)
				.toArray();
			expect(rows.map((row) => row.hour_start)).toEqual([
				hourOf(now) - HOUR,
				hourOf(now),
			]);
			const current = MeasurementHourSchema.parse(
				JSON.parse(rows[1]?.value ?? ""),
			);
			expect(current).toMatchObject({
				requests_rest: 1,
				requests_mcp: 0,
				feed_sample_count: 1,
				feed_max_ms: 12,
			});
			expect(
				store.readHours(hourOf(now), hourOf(now) + HOUR).map((row) => row.hour),
			).toEqual([current]);
		});
	});

	it("reads an invalid row as unknown and leaves it unchanged", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, (_instance, state) => {
			const now = Date.UTC(2026, 11, 30, 10, 30);
			const store = new SqliteMeasurementHistoryStore(state.storage);
			const history = createMeasurementHistory(store, () => now);
			seedRows(state.storage, hourOf(now), 1);
			state.storage.sql.exec(
				"INSERT INTO measurement_hours (hour_start, value) VALUES (?, ?)",
				hourOf(now) - HOUR,
				JSON.stringify({ version: 1, hour_start: hourOf(now) }),
			);
			history.recordRequest({
				client_id: "device-1",
				protocol: "rest",
				feed_request: false,
				observed_at: now,
			});
			expect(
				history.read({
					from: hourOf(now) - HOUR,
					to: hourOf(now) + HOUR,
					include_clients: false,
				}).hours,
			).toEqual([
				{
					hour_start: hourOf(now) - HOUR,
					status: "unknown",
					reason: "invalid_state",
				},
				{ hour_start: hourOf(now), status: "unknown", reason: "invalid_state" },
			]);
			expect(
				state.storage.sql
					.exec("SELECT value FROM measurement_hours WHERE hour_start = ?", [
						hourOf(now),
					])
					.toArray(),
			).toEqual([{ value: "synthetic" }]);
		});
	});

	it("deletes the rows older than 30 days in bounded batches", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, (_instance, state) => {
			const now = Date.UTC(2026, 11, 30, 10, 30);
			const history = createMeasurementHistory(
				new SqliteMeasurementHistoryStore(state.storage),
				() => now,
			);
			const oldest = hourOf(now) - RETENTION;
			// Two kept rows: the oldest kept hour and the current hour.
			seedRows(state.storage, hourOf(now), 1);
			seedRows(state.storage, oldest, 1);
			seedRows(
				state.storage,
				oldest - HOUR,
				MEASUREMENT_HISTORY_PRUNE_BATCH + 5,
			);
			expect(history.prune(now)).toBe(true);
			expect(rowCount(state.storage)).toBe(7);
			// The batch deletes the oldest rows first.
			expect(
				state.storage.sql
					.exec<{ oldest: number }>(
						"SELECT MIN(hour_start) AS oldest FROM measurement_hours",
					)
					.one().oldest,
			).toBe(oldest - 5 * HOUR);
			expect(history.prune(now)).toBe(false);
			expect(
				state.storage.sql
					.exec("SELECT hour_start FROM measurement_hours ORDER BY hour_start")
					.toArray(),
			).toEqual([{ hour_start: oldest }, { hour_start: hourOf(now) }]);
		});
	});
});

describe("Vault measurement history operations", () => {
	it("records each observation by hour and beside the daily aggregate", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
			const now = Date.now();
			const current = hourOf(now);
			await instance.recordMeasurementRequest({
				client_id: "device-1",
				protocol: "rest",
				feed_request: true,
				observed_at: current,
			});
			await instance.recordFeedPreparation({
				client_id: "device-1",
				observed_at: current,
				duration_ms: 30,
			});
			await instance.recordMeasurementRequest({
				client_id: "agent-1",
				protocol: "mcp",
				feed_request: false,
				observed_at: current - 1,
			});
			const answer = MeasurementHistoryResponseSchema.parse(
				await instance.readMeasurementHistory({
					owner_subject: OWNER,
					from: current - HOUR,
					to: current + HOUR,
					include_clients: true,
				}),
			);
			expect(answer.retained_from).toBe(current - RETENTION);
			expect(answer.hours).toEqual([
				{
					hour_start: current - HOUR,
					status: "observed",
					requests_rest: 0,
					requests_mcp: 1,
					feed_latency: {
						unit: "milliseconds",
						sample_count: 0,
						max: null,
						p95_upper_bound: null,
						bucket_counts: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
					},
					clients: [
						{ client_id: "agent-1", requests_rest: 0, requests_mcp: 1 },
					],
					other_clients: { requests_rest: 0, requests_mcp: 0 },
				},
				{
					hour_start: current,
					status: "observed",
					requests_rest: 1,
					requests_mcp: 0,
					feed_latency: {
						unit: "milliseconds",
						sample_count: 1,
						max: 30,
						p95_upper_bound: 30,
						bucket_counts: [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
					},
					clients: [
						{ client_id: "device-1", requests_rest: 1, requests_mcp: 0 },
					],
					other_clients: { requests_rest: 0, requests_mcp: 0 },
				},
			]);
			// The daily aggregate still records each observation that its day accepts.
			expect(
				state.storage.sql
					.exec("SELECT 1 FROM meta WHERE key = 'service_measurements_v1'")
					.toArray(),
			).toHaveLength(1);
		});
	});

	it("keeps the daily aggregate when the hour table fails", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
			Reflect.set(instance, "measurementHistory", {
				recordRequest: () => {
					throw new Error("synthetic failure");
				},
			});
			await instance.recordMeasurementRequest({
				client_id: "device-1",
				protocol: "rest",
				feed_request: false,
				observed_at: Date.now(),
			});
			const daily = await instance.readMeasurements({ owner_subject: OWNER });
			expect(daily?.requests.rest_count).toBe(1);
			expect(rowCount(state.storage)).toBe(0);
		});
	});

	it("refuses a subject that is not the configured owner before any read", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance) => {
			const current = hourOf(Date.now());
			const request = {
				owner_subject: "another-subject",
				from: current,
				to: current + HOUR,
				include_clients: true,
			};
			Reflect.set(instance, "measurementHistory", {
				read: () => {
					throw new Error("the history was read");
				},
			});
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
			expect(await instance.readMeasurementHistory(request)).toBeNull();
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: undefined });
			expect(
				await instance.readMeasurementHistory({
					...request,
					owner_subject: OWNER,
				}),
			).toBeNull();
		});
	});

	it("refuses a range that is longer than the retention", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
			const current = hourOf(Date.now());
			await expect(
				instance.readMeasurementHistory({
					owner_subject: OWNER,
					from: current - RETENTION - HOUR,
					to: current,
					include_clients: false,
				}),
			).rejects.toThrow();
		});
	});

	it("continues the other alarm work when the prune of the hours fails", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "measurementHistory", {
				prune: () => {
					throw new Error("synthetic failure");
				},
			});
			let exportBatches = 0;
			Reflect.set(instance, "packedExportService", {
				runBatch: async () => {
					exportBatches += 1;
					return false;
				},
			});
			const started = Date.now();
			await expect(instance.alarm()).resolves.toBeUndefined();
			expect(exportBatches).toBe(1);
			// A failed prune counts as no more hours: the alarm does not retry each minute.
			const next = await state.storage.getAlarm();
			expect((next ?? 0) - started).toBeGreaterThan(61_000);
		});
	});

	it("prunes old hours in the retention step of the alarm", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance, state) => {
			const current = hourOf(Date.now());
			seedRows(state.storage, current, 1);
			seedRows(
				state.storage,
				current - RETENTION - HOUR,
				MEASUREMENT_HISTORY_PRUNE_BATCH + 1,
			);
			const started = Date.now();
			await instance.alarm();
			expect(rowCount(state.storage)).toBe(2);
			// Work remains, so the alarm continues in one minute and not at the nightly time.
			const next = await state.storage.getAlarm();
			expect(next).not.toBeNull();
			expect((next ?? 0) - started).toBeLessThanOrEqual(61_000);
			await instance.alarm();
			expect(
				state.storage.sql
					.exec("SELECT hour_start FROM measurement_hours")
					.toArray(),
			).toEqual([{ hour_start: current }]);
		});
	});
});
