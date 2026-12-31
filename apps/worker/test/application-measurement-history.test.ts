import {
	MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS,
	MEASUREMENT_HISTORY_LIMITS,
	type MeasurementHistoryHour,
	type MeasurementHour,
} from "@vaultwire/protocol";
import {
	createMeasurementHistory,
	MEASUREMENT_HISTORY_PRUNE_BATCH,
	type MeasurementHistoryStore,
} from "@worker/application/measurement-history";
import { describe, expect, it } from "vitest";

/** Milliseconds of one history hour. */
const HOUR = MEASUREMENT_HISTORY_LIMITS.hourMs;
/** Start of a synthetic UTC hour: 2026-12-30T22:00:00.000Z. */
const START = Date.UTC(2026, 11, 30, 22);

/** In-memory hour rows. A `null` value stands for a stored row that is not valid. */
function memoryStore(): MeasurementHistoryStore & {
	rows: Map<number, MeasurementHour | null>;
} {
	const rows = new Map<number, MeasurementHour | null>();
	return {
		rows,
		/** Change one row, and leave an invalid row as it is. */
		updateHour(hourStart, change) {
			const current = rows.get(hourStart);
			if (current === null) return;
			rows.set(hourStart, change(current ?? null));
		},
		/** Give the projected rows of the range in ascending order. */
		readHours(from, to, project) {
			return [...rows]
				.filter(([start]) => start >= from && start < to)
				.sort(([left], [right]) => left - right)
				.map(([hour_start, hour]) => project({ hour_start, hour }));
		},
		/** Delete the oldest rows before the cutoff, up to the limit. */
		pruneBefore(cutoff, limit) {
			const old = [...rows.keys()]
				.filter((start) => start < cutoff)
				.sort((left, right) => left - right);
			for (const start of old.slice(0, limit)) rows.delete(start);
			return old.length > limit;
		},
	};
}

/** Narrow one answer hour to its observed form. */
function observed(hour: MeasurementHistoryHour | undefined) {
	if (hour?.status !== "observed") throw new Error("Expected an observed hour");
	return hour;
}

describe("measurement history rules", () => {
	it("puts each observation in the UTC hour of its time", () => {
		const store = memoryStore();
		const history = createMeasurementHistory(store, () => START + HOUR + 5);
		history.recordRequest({
			client_id: "device-1",
			protocol: "rest",
			feed_request: true,
			observed_at: START + HOUR - 1,
		});
		history.recordRequest({
			client_id: "device-1",
			protocol: "rest",
			feed_request: false,
			observed_at: START + HOUR,
		});
		history.recordRequest({
			client_id: "agent-1",
			protocol: "mcp",
			feed_request: false,
			observed_at: START + HOUR + 1,
		});
		const answer = history.read({
			from: START,
			to: START + 2 * HOUR,
			include_clients: true,
		});
		expect(answer.hours.map((hour) => hour.hour_start)).toEqual([
			START,
			START + HOUR,
		]);
		expect(observed(answer.hours[0])).toMatchObject({
			requests_rest: 1,
			requests_mcp: 0,
			clients: [{ client_id: "device-1", requests_rest: 1, requests_mcp: 0 }],
			other_clients: { requests_rest: 0, requests_mcp: 0 },
		});
		expect(observed(answer.hours[1])).toMatchObject({
			requests_rest: 1,
			requests_mcp: 1,
			clients: [
				{ client_id: "device-1", requests_rest: 1, requests_mcp: 0 },
				{ client_id: "agent-1", requests_rest: 0, requests_mcp: 1 },
			],
		});
	});

	it("keeps the hours of two UTC days apart and leaves an idle hour absent", () => {
		const store = memoryStore();
		// START is 22:00. The third hour after it is 01:00 of the next UTC day.
		const nextDay = START + 3 * HOUR;
		const history = createMeasurementHistory(store, () => nextDay + 10);
		for (const observed_at of [START + 59 * 60_000, nextDay + 1])
			history.recordRequest({
				client_id: "device-1",
				protocol: "rest",
				feed_request: false,
				observed_at,
			});
		const answer = history.read({
			from: START,
			to: nextDay + HOUR,
			include_clients: false,
		});
		expect(answer.hours.map((hour) => hour.hour_start)).toEqual([
			START,
			nextDay,
		]);
		expect(new Date(nextDay).getUTCDate()).not.toBe(
			new Date(START).getUTCDate(),
		);
		expect(observed(answer.hours[0]).clients).toBeUndefined();
		expect(observed(answer.hours[0]).other_clients).toBeUndefined();
	});

	it("names at most 32 clients in one hour and counts the rest as other", () => {
		const store = memoryStore();
		const history = createMeasurementHistory(store, () => START + 1_000);
		const limit = MEASUREMENT_HISTORY_LIMITS.clientsPerHour;
		for (let index = 0; index < limit + 2; index += 1)
			history.recordRequest({
				client_id: `client-${index}`,
				protocol: index % 2 === 0 ? "rest" : "mcp",
				feed_request: false,
				observed_at: START + index,
			});
		// A client that the hour already names still counts under its name.
		history.recordRequest({
			client_id: "client-0",
			protocol: "mcp",
			feed_request: false,
			observed_at: START + 500,
		});
		// The bound belongs to one hour. The next hour names the late client.
		history.recordRequest({
			client_id: `client-${limit + 1}`,
			protocol: "rest",
			feed_request: false,
			observed_at: START + HOUR,
		});
		const answer = history.read({
			from: START,
			to: START + 2 * HOUR,
			include_clients: true,
		});
		const first = observed(answer.hours[0]);
		expect(first.clients).toHaveLength(limit);
		expect(first.clients?.[0]).toEqual({
			client_id: "client-0",
			requests_rest: 1,
			requests_mcp: 1,
		});
		expect(first.other_clients).toEqual({ requests_rest: 1, requests_mcp: 1 });
		expect(first.requests_rest + first.requests_mcp).toBe(limit + 3);
		expect(observed(answer.hours[1]).clients).toEqual([
			{ client_id: `client-${limit + 1}`, requests_rest: 1, requests_mcp: 0 },
		]);
		expect(answer.client_limit).toBe(limit);
	});

	it("names clients in recording order, not in the order of their timestamps", () => {
		const store = memoryStore();
		const history = createMeasurementHistory(store, () => START + 1_000);
		const limit = MEASUREMENT_HISTORY_LIMITS.clientsPerHour;
		for (let index = 0; index < limit - 1; index += 1)
			history.recordRequest({
				client_id: `client-${index}`,
				protocol: "rest",
				feed_request: false,
				observed_at: START + 100 + index,
			});
		// The later request is recorded first and takes the last name of the hour.
		history.recordRequest({
			client_id: "recorded-first",
			protocol: "rest",
			feed_request: false,
			observed_at: START + 900,
		});
		history.recordRequest({
			client_id: "recorded-second",
			protocol: "mcp",
			feed_request: false,
			observed_at: START + 1,
		});
		const hour = observed(
			history.read({ from: START, to: START + HOUR, include_clients: true })
				.hours[0],
		);
		expect(hour.clients?.at(-1)?.client_id).toBe("recorded-first");
		expect(
			hour.clients?.some((client) => client.client_id === "recorded-second"),
		).toBe(false);
		expect(hour.other_clients).toEqual({ requests_rest: 0, requests_mcp: 1 });
	});

	it("derives an upper bound of the hour p95 from the latency buckets", () => {
		const store = memoryStore();
		const history = createMeasurementHistory(store, () => START + 1_000);
		// 19 samples of 7 ms and one of 150 ms: the nearest-rank p95 is sample 19, in bucket (5, 10].
		for (let index = 0; index < 19; index += 1)
			history.recordFeedPreparation({
				client_id: "device-1",
				observed_at: START + index,
				duration_ms: 7,
			});
		history.recordFeedPreparation({
			client_id: "device-1",
			observed_at: START + 20,
			duration_ms: 150,
		});
		// Next hour: one sample on a bound, and one sample above the last bound.
		history.recordFeedPreparation({
			client_id: "device-1",
			observed_at: START + HOUR,
			duration_ms: 5,
		});
		history.recordFeedPreparation({
			client_id: "device-1",
			observed_at: START + HOUR + 1,
			duration_ms: 45_000,
		});
		const answer = history.read({
			from: START,
			to: START + 2 * HOUR,
			include_clients: false,
		});
		const first = observed(answer.hours[0]);
		expect(first.feed_latency).toMatchObject({
			unit: "milliseconds",
			sample_count: 20,
			max: 150,
			p95_upper_bound: 10,
		});
		expect(first.feed_latency.bucket_counts[1]).toBe(19);
		expect(first.feed_latency.bucket_counts[5]).toBe(1);
		// A sample needs no request row: this hour has samples and zero requests.
		expect(first.requests_rest).toBe(0);
		const second = observed(answer.hours[1]);
		expect(second.feed_latency.bucket_counts[0]).toBe(1);
		expect(second.feed_latency.bucket_counts.at(-1)).toBe(1);
		// The p95 is in the open last bucket, which has no bound. The maximum is beside it.
		expect(second.feed_latency.p95_upper_bound).toBeNull();
		expect(second.feed_latency.max).toBe(45_000);
		expect(answer.latency_bucket_upper_bounds_ms).toEqual([
			...MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS,
		]);
	});

	it("reports an hour without a sample with null latency values", () => {
		const store = memoryStore();
		const history = createMeasurementHistory(store, () => START + 1_000);
		history.recordRequest({
			client_id: "agent-1",
			protocol: "mcp",
			feed_request: false,
			observed_at: START,
		});
		const answer = history.read({
			from: START,
			to: START + HOUR,
			include_clients: false,
		});
		expect(observed(answer.hours[0]).feed_latency).toMatchObject({
			sample_count: 0,
			max: null,
			p95_upper_bound: null,
		});
	});

	it("marks an invalid stored hour unknown and does not write over it", () => {
		const store = memoryStore();
		store.rows.set(START, null);
		const history = createMeasurementHistory(store, () => START + 1_000);
		history.recordRequest({
			client_id: "device-1",
			protocol: "rest",
			feed_request: false,
			observed_at: START + 1,
		});
		expect(store.rows.get(START)).toBeNull();
		expect(
			history.read({ from: START, to: START + HOUR, include_clients: true })
				.hours,
		).toEqual([
			{ hour_start: START, status: "unknown", reason: "invalid_state" },
		]);
	});

	it("answers only the hours of the last 30 days", () => {
		const store = memoryStore();
		const retention = MEASUREMENT_HISTORY_LIMITS.retentionHours * HOUR;
		let now = START - retention + 10;
		const history = createMeasurementHistory(store, () => now);
		for (const observed_at of [START - retention, START - retention + HOUR])
			history.recordRequest({
				client_id: "device-1",
				protocol: "rest",
				feed_request: false,
				observed_at,
			});
		// The clock of the caller can be a little ahead: the next hour is accepted.
		expect(store.rows.size).toBe(2);
		// Exactly 720 hours later, the first hour is the oldest hour of the answer.
		now = START + 30 * 60_000;
		const range = {
			from: START - retention,
			to: START,
			include_clients: false,
		};
		const kept = history.read(range);
		expect(kept.retained_from).toBe(START - retention);
		expect(kept.hours.map((hour) => hour.hour_start)).toEqual([
			START - retention,
			START - retention + HOUR,
		]);
		// One hour later the first hour is past the retention, also before a prune deletes it.
		now += HOUR;
		const later = history.read(range);
		expect(later.retained_from).toBe(START - retention + HOUR);
		expect(later.hours.map((hour) => hour.hour_start)).toEqual([
			START - retention + HOUR,
		]);
		expect(store.rows.size).toBe(2);
	});

	it("drops an observation outside the retention or after the next hour", () => {
		const store = memoryStore();
		const retention = MEASUREMENT_HISTORY_LIMITS.retentionHours * HOUR;
		const history = createMeasurementHistory(store, () => START + 10);
		for (const observed_at of [START - retention - 1, START + 2 * HOUR])
			history.recordRequest({
				client_id: "device-1",
				protocol: "rest",
				feed_request: false,
				observed_at,
			});
		history.recordFeedPreparation({
			client_id: "device-1",
			observed_at: START - retention - 1,
			duration_ms: 3,
		});
		expect(store.rows.size).toBe(0);
	});

	it("prunes the hours older than 30 days in bounded batches", () => {
		const store = memoryStore();
		const retention = MEASUREMENT_HISTORY_LIMITS.retentionHours * HOUR;
		const history = createMeasurementHistory(store, () => START);
		const empty = MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS.map(() => 0).concat(0);
		const total = MEASUREMENT_HISTORY_PRUNE_BATCH + 3;
		for (let index = 0; index <= total; index += 1) {
			const hour_start = START - retention + HOUR - index * HOUR;
			store.rows.set(hour_start, {
				version: 1,
				hour_start,
				requests_rest: 0,
				requests_mcp: 0,
				clients: [],
				other_requests_rest: 0,
				other_requests_mcp: 0,
				feed_sample_count: 0,
				feed_max_ms: null,
				feed_bucket_counts: empty,
			});
		}
		// Two rows are inside the retention: its first hour and the hour after it.
		expect(history.prune(START)).toBe(true);
		expect(store.rows.size).toBe(total + 1 - MEASUREMENT_HISTORY_PRUNE_BATCH);
		expect(history.prune(START)).toBe(false);
		expect([...store.rows.keys()].sort((left, right) => left - right)).toEqual([
			START - retention,
			START - retention + HOUR,
		]);
		expect(history.prune(START)).toBe(false);
	});
});
