import {
	MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS,
	MEASUREMENT_HISTORY_LIMITS,
	MeasurementHistoryResponseSchema,
	MeasurementHourSchema,
	OwnerMeasurementHistoryQuerySchema,
	OwnerMeasurementHistoryRequestSchema,
} from "@protocol/schemas/measurements";
import { describe, expect, it } from "vitest";

/** Milliseconds of one history hour. */
const HOUR = 3_600_000;
/** Start of a synthetic UTC hour: 2026-12-30T10:00:00.000Z. */
const START = Date.UTC(2026, 11, 30, 10);
/** Empty bucket counts of one hour. */
const NO_SAMPLES = MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS.map(() => 0).concat(0);

/** Build a valid stored hour with one REST client and no feed sample. */
function hour(overrides: Record<string, unknown> = {}) {
	return {
		version: 1,
		hour_start: START,
		requests_rest: 2,
		requests_mcp: 1,
		clients: [{ client_id: "device-1", requests_rest: 2, requests_mcp: 0 }],
		other_requests_rest: 0,
		other_requests_mcp: 1,
		feed_sample_count: 0,
		feed_max_ms: null,
		feed_bucket_counts: NO_SAMPLES,
		...overrides,
	};
}

describe("measurement history contracts", () => {
	it("fixes the hour, the retention, the client bound and the latency buckets", () => {
		expect(MEASUREMENT_HISTORY_LIMITS).toEqual({
			hourMs: HOUR,
			retentionHours: 720,
			clientsPerHour: 32,
			clientRangeHours: 168,
		});
		expect(MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS).toEqual([
			5, 10, 20, 50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 30_000,
		]);
	});

	it("accepts a stored hour whose client and bucket totals agree", () => {
		expect(MeasurementHourSchema.safeParse(hour()).success).toBe(true);
		const buckets = [...NO_SAMPLES];
		buckets[1] = 2;
		expect(
			MeasurementHourSchema.safeParse(
				hour({
					feed_sample_count: 2,
					feed_max_ms: 9,
					feed_bucket_counts: buckets,
				}),
			).success,
		).toBe(true);
	});

	it.each([
		["a start that is not a UTC hour", { hour_start: START + 1 }],
		["client totals that differ from the hour", { other_requests_mcp: 0 }],
		[
			"a repeated client",
			{
				clients: [
					{ client_id: "device-1", requests_rest: 1, requests_mcp: 0 },
					{ client_id: "device-1", requests_rest: 1, requests_mcp: 0 },
				],
			},
		],
		["a sample count without buckets", { feed_sample_count: 1 }],
		[
			"no observation",
			{
				requests_rest: 0,
				requests_mcp: 0,
				clients: [],
				other_requests_mcp: 0,
			},
		],
		[
			"a maximum below its highest occupied bucket",
			{
				feed_sample_count: 1,
				feed_max_ms: 1,
				feed_bucket_counts: [...NO_SAMPLES.slice(0, -1), 1],
			},
		],
		[
			"a maximum above its highest occupied bucket",
			{
				feed_sample_count: 1,
				feed_max_ms: 11,
				feed_bucket_counts: [0, 1, ...NO_SAMPLES.slice(2)],
			},
		],
		["a maximum without a sample", { feed_max_ms: 4 }],
		["a short bucket list", { feed_bucket_counts: [0] }],
		["another version", { version: 2 }],
		[
			"more clients than the bound",
			{
				requests_rest: 33,
				requests_mcp: 0,
				other_requests_mcp: 0,
				clients: Array.from({ length: 33 }, (_, index) => ({
					client_id: `client-${index}`,
					requests_rest: 1,
					requests_mcp: 0,
				})),
			},
		],
	])("refuses a stored hour with %s", (_name, overrides) => {
		expect(MeasurementHourSchema.safeParse(hour(overrides)).success).toBe(
			false,
		);
	});

	it("accepts a maximum at each edge of its highest occupied bucket", () => {
		for (const [index, max] of [
			[0, 0],
			[1, 6],
			[1, 10],
			[12, 30_001],
		] as const) {
			const buckets = [...NO_SAMPLES];
			buckets[index] = 1;
			expect(
				MeasurementHourSchema.safeParse(
					hour({
						feed_sample_count: 1,
						feed_max_ms: max,
						feed_bucket_counts: buckets,
					}),
				).success,
				`${index}:${max}`,
			).toBe(true);
		}
	});

	it("accepts a range of whole UTC hours up to the retention", () => {
		const request = {
			owner_subject: "synthetic-owner",
			from: START,
			to: START + 720 * HOUR,
			include_clients: false,
		};
		expect(OwnerMeasurementHistoryRequestSchema.parse(request)).toEqual(
			request,
		);
	});

	it("bounds a range with clients to 168 hours", () => {
		const request = {
			owner_subject: "synthetic-owner",
			from: START,
			to: START + 168 * HOUR,
			include_clients: true,
		};
		expect(
			OwnerMeasurementHistoryRequestSchema.safeParse(request).success,
		).toBe(true);
		expect(
			OwnerMeasurementHistoryRequestSchema.safeParse({
				...request,
				to: START + 169 * HOUR,
			}).success,
		).toBe(false);
		expect(
			OwnerMeasurementHistoryRequestSchema.safeParse({
				...request,
				to: START + 169 * HOUR,
				include_clients: false,
			}).success,
		).toBe(true);
		const query = { from: String(START), clients: "1" };
		expect(
			OwnerMeasurementHistoryQuerySchema.safeParse({
				...query,
				to: String(START + 168 * HOUR),
			}).success,
		).toBe(true);
		expect(
			OwnerMeasurementHistoryQuerySchema.safeParse({
				...query,
				to: String(START + 169 * HOUR),
			}).success,
		).toBe(false);
	});

	it.each([
		["an empty range", START, START],
		["a reversed range", START + HOUR, START],
		["a start inside an hour", START + 1, START + HOUR],
		["an end inside an hour", START, START + HOUR - 1],
		["a range longer than the retention", START, START + 721 * HOUR],
	])("refuses %s", (_name, from, to) => {
		expect(
			OwnerMeasurementHistoryRequestSchema.safeParse({
				owner_subject: "synthetic-owner",
				from,
				to,
				include_clients: false,
			}).success,
		).toBe(false);
	});

	it("reads the query of the owner route", () => {
		expect(
			OwnerMeasurementHistoryQuerySchema.parse({
				from: String(START),
				to: String(START + HOUR),
			}),
		).toEqual({ from: START, to: START + HOUR, include_clients: false });
		expect(
			OwnerMeasurementHistoryQuerySchema.parse({
				from: "0",
				to: String(HOUR),
				clients: "1",
			}),
		).toEqual({ from: 0, to: HOUR, include_clients: true });
		for (const query of [
			{ to: String(START + HOUR) },
			{ from: `${START}.0`, to: String(START + HOUR) },
			{ from: `0${START}`, to: String(START + HOUR) },
			{ from: `-${START}`, to: String(START + HOUR) },
			{ from: String(START), to: String(START + HOUR), clients: "true" },
			{ from: String(START), to: String(START + HOUR), other: "1" },
			{ from: String(START), to: String(START + 721 * HOUR) },
		])
			expect(OwnerMeasurementHistoryQuerySchema.safeParse(query).success).toBe(
				false,
			);
	});

	it("accepts an answer with an observed hour and an unknown hour", () => {
		const answer = {
			from: START,
			to: START + 2 * HOUR,
			hour_ms: HOUR,
			retention_hours: 720,
			retained_from: START - 720 * HOUR,
			client_limit: 32,
			client_range_hours: 168,
			latency_bucket_upper_bounds_ms: [
				...MEASUREMENT_HISTORY_LATENCY_BOUNDS_MS,
			],
			hours: [
				{
					hour_start: START,
					status: "observed",
					requests_rest: 2,
					requests_mcp: 1,
					feed_latency: {
						unit: "milliseconds",
						sample_count: 0,
						max: null,
						p95_upper_bound: null,
						bucket_counts: NO_SAMPLES,
					},
					clients: [
						{ client_id: "device-1", requests_rest: 2, requests_mcp: 0 },
					],
					other_clients: { requests_rest: 0, requests_mcp: 1 },
				},
				{
					hour_start: START + HOUR,
					status: "unknown",
					reason: "invalid_state",
				},
			],
		};
		expect(MeasurementHistoryResponseSchema.parse(answer)).toEqual(answer);
		expect(
			MeasurementHistoryResponseSchema.safeParse({
				...answer,
				hours: [{ hour_start: START, status: "unknown" }],
			}).success,
		).toBe(false);
	});
});
