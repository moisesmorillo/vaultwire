import {
	binSlots,
	clientTotals,
	countScale,
	HISTORY_RANGES,
	historyWindow,
	hourSlots,
	latencyPosition,
	latencyScale,
	nearestSlot,
	p95Bound,
	parseRange,
	RANGE_BIN_HOURS,
	RANGE_HOURS,
	runs,
	thinTicks,
	timeTicks,
	tipLeft,
} from "@console/charts/scale";
import { measurementHistory } from "@console/test-fixtures/data";
import type { MeasurementHistoryHour } from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";

/** Length of one hour in milliseconds. */
const HOUR = 3_600_000;

/** Start of the synthetic range: a whole UTC hour. */
const START = Date.UTC(2026, 0, 15, 0);

/** Thirteen empty latency buckets. */
const NO_BUCKETS = Array.from({ length: 13 }, () => 0);

/** One observed hour at `index` hours after the start of the range. */
function observed(
	index: number,
	counts: { rest?: number; mcp?: number } = {},
	latency: { max: number; p95: number | null } | null = { max: 64, p95: 50 },
): ObservedHour {
	return {
		hour_start: START + index * HOUR,
		status: "observed",
		requests_rest: counts.rest ?? 10,
		requests_mcp: counts.mcp ?? 2,
		feed_latency: {
			unit: "milliseconds",
			sample_count: latency ? 8 : 0,
			max: latency?.max ?? null,
			p95_upper_bound: latency?.p95 ?? null,
			// Each sample is in the bucket of the p95, as an answer of the server can have it.
			bucket_counts: latency
				? buckets({
						[latency.p95 === null
							? BOUNDS.length
							: BOUNDS.findIndex((bound) => bound >= (latency.p95 ?? 0))]: 8,
					})
				: NO_BUCKETS,
		},
	};
}

/** An hour of the history that has counts. */
type ObservedHour = Extract<MeasurementHistoryHour, { status: "observed" }>;

/** A history answer of `count` hours from the start with the given hours. */
function history(count: number, hours: MeasurementHistoryHour[]) {
	return {
		from: START,
		to: START + count * HOUR,
		hour_ms: HOUR,
		hours,
	} as const;
}

describe("history range", () => {
	it("has 24 hours, 7 days and 30 days, and reads each other text as 24 hours", () => {
		expect(HISTORY_RANGES).toEqual(["24h", "7d", "30d"]);
		expect(RANGE_HOURS).toEqual({ "24h": 24, "7d": 168, "30d": 720 });
		expect(parseRange("7d")).toBe("7d");
		expect(parseRange("30d")).toBe("30d");
		expect(parseRange("24h")).toBe("24h");
		expect(parseRange(undefined)).toBe("24h");
		expect(parseRange("90d")).toBe("24h");
	});

	it("ends the window at the end of the current hour and starts it a whole count of hours before", () => {
		const now = START + 5 * HOUR + 1_234;
		expect(historyWindow(24, now, HOUR)).toEqual({
			from: START + 6 * HOUR - 24 * HOUR,
			to: START + 6 * HOUR,
		});
		// A time at a whole hour is the start of the current hour, not its end.
		expect(historyWindow(1, START, HOUR)).toEqual({
			from: START,
			to: START + HOUR,
		});
		const month = historyWindow(720, now, HOUR);
		expect((month.to - month.from) / HOUR).toBe(720);
	});
});

/** Bucket bounds of the synthetic history, in milliseconds. */
const BOUNDS = [
	5, 10, 20, 50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 30_000,
];

/** Thirteen bucket counts with the given counts at the given indexes. */
function buckets(counts: Readonly<Record<number, number>>): number[] {
	return NO_BUCKETS.map((_, index) => counts[index] ?? 0);
}

/** One observed hour with feed samples in the given buckets. */
function sampled(
	index: number,
	counts: Readonly<Record<number, number>>,
	max: number,
	p95: number | null,
): MeasurementHistoryHour {
	const hour = observed(index, {}, { max, p95 });
	const bucket_counts = buckets(counts);
	return {
		...hour,
		feed_latency: {
			...hour.feed_latency,
			sample_count: bucket_counts.reduce((sum, count) => sum + count, 0),
			bucket_counts,
		},
	};
}

describe("latency of a drawn bin", () => {
	it.each([1, 6, 24] as const)(
		"never has a p95 above the slowest answer, for bins of %i hours of the synthetic history",
		(size) => {
			const answer = measurementHistory(
				START,
				START + 720 * HOUR,
				false,
				"full",
			);
			const last = answer.latency_bucket_upper_bounds_ms.at(-1) ?? 0;
			const measured = binSlots(
				hourSlots(answer),
				size,
				"UTC",
				answer.latency_bucket_upper_bounds_ms,
				HOUR,
			).flatMap((bin) => (bin.latency ? [bin.latency] : []));
			expect(measured.length).toBeGreaterThan(20);
			// The synthetic history has slow hours, so the test covers a p95 without a number.
			if (size === 1)
				expect(measured.some((latency) => latency.p95 === null)).toBe(true);
			for (const latency of measured) {
				// A p95 without a number is above the last bound, so the slowest answer is there too.
				if (latency.p95 === null) expect(latency.max).toBeGreaterThan(last);
				else expect(latency.p95).toBeLessThanOrEqual(latency.max);
			}
		},
	);
});

describe("p95 bound of merged buckets", () => {
	it("is the bound of the bucket that holds the nearest-rank 95th sample", () => {
		// 100 samples: the 95th is in the bucket up to 50 ms.
		expect(p95Bound(buckets({ 2: 90, 3: 6, 5: 4 }), BOUNDS, 180)).toBe(50);
		// 20 samples: rank 19 is in the bucket up to 20 ms.
		expect(p95Bound(buckets({ 2: 19, 6: 1 }), BOUNDS, 400)).toBe(20);
	});

	it("is the maximum when that is below the bound of the bucket", () => {
		expect(p95Bound(buckets({ 3: 10 }), BOUNDS, 31)).toBe(31);
	});

	it("is null when that sample is above the last bound, and when no sample exists", () => {
		expect(p95Bound(buckets({ 2: 10, 12: 10 }), BOUNDS, 41_000)).toBeNull();
		expect(p95Bound(buckets({}), BOUNDS, 0)).toBeNull();
	});
});

describe("bins of a range", () => {
	it("uses one hour for 24 hours, 6 hours for 7 days and one day for 30 days", () => {
		expect(RANGE_BIN_HOURS).toEqual({ "24h": 1, "7d": 6, "30d": 24 });
	});

	it("keeps each hour as its own bin, with the p95 bound of the server, for a bin of one hour", () => {
		const slots = hourSlots(
			history(3, [observed(0, { rest: 3, mcp: 1 }, { max: 64, p95: 50 })]),
		);
		const bins = binSlots(slots, 1, "UTC", BOUNDS, HOUR);
		expect(bins).toHaveLength(3);
		expect(bins[0]).toEqual({
			start: START,
			end: START + HOUR,
			hours: 1,
			observed: 1,
			state: "observed",
			rest: 3,
			mcp: 1,
			latency: { samples: 8, max: 64, p95: 50 },
			full: 1,
		});
		expect(bins[1]).toMatchObject({ state: "absent", hours: 1, observed: 0 });
	});

	it("starts a bin at each multiple of its size on the clock, so the first and the last bin can be short", () => {
		// The range starts at 00:00 UTC plus 3 hours. Bins of 6 hours start at 06:00, 12:00 and so on.
		const hours: MeasurementHistoryHour[] = [];
		const range = {
			from: START + 3 * HOUR,
			to: START + 20 * HOUR,
			hour_ms: HOUR,
			hours,
		} as const;
		const bins = binSlots(hourSlots(range), 6, "UTC", BOUNDS, HOUR);
		expect(bins.map((bin) => [bin.start - START, bin.hours])).toEqual([
			[3 * HOUR, 3],
			[6 * HOUR, 6],
			[12 * HOUR, 6],
			[18 * HOUR, 2],
		]);
		expect(bins.at(-1)?.end).toBe(START + 20 * HOUR);
	});

	it("adds the hours with data, and counts them, so a bin with a gap is not a low value without a reason", () => {
		const bins = binSlots(
			hourSlots(
				history(6, [
					observed(0, { rest: 10, mcp: 1 }),
					observed(2, { rest: 5, mcp: 0 }),
					{
						hour_start: START + 4 * HOUR,
						status: "unknown",
						reason: "invalid_state",
					},
				]),
			),
			6,
			"UTC",
			BOUNDS,
			HOUR,
		);
		expect(bins).toHaveLength(1);
		expect(bins[0]).toMatchObject({
			state: "observed",
			hours: 6,
			observed: 2,
			rest: 15,
			mcp: 1,
		});
	});

	it("leaves a bin without an observed hour as a gap, and keeps a bin of bad rows apart", () => {
		const bins = binSlots(
			hourSlots(
				history(12, [
					{
						hour_start: START + 7 * HOUR,
						status: "unknown",
						reason: "invalid_state",
					},
				]),
			),
			6,
			"UTC",
			BOUNDS,
			HOUR,
		);
		expect(bins.map((bin) => bin.state)).toEqual(["absent", "unknown"]);
		expect(bins[0]).toMatchObject({ rest: 0, mcp: 0, latency: null });
	});

	it("merges the latency buckets of its hours: the p95 bound of all samples and the longest sample", () => {
		const bins = binSlots(
			hourSlots(
				history(6, [
					sampled(0, { 2: 50 }, 18, 18),
					sampled(1, { 2: 40, 3: 6, 5: 4 }, 180, 50),
					observed(2, {}, null),
				]),
			),
			6,
			"UTC",
			BOUNDS,
			HOUR,
		);
		// 100 samples: 90 up to 20 ms, 6 up to 50 ms, 4 up to 200 ms. The 95th is up to 50 ms.
		expect(bins[0]?.latency).toEqual({ samples: 100, max: 180, p95: 50 });
	});

	it("has a null p95 when the 95th sample of the bin is above the last bound", () => {
		const bins = binSlots(
			hourSlots(
				history(2, [
					sampled(0, { 2: 10 }, 18, 18),
					sampled(1, { 12: 10 }, 41_000, null),
				]),
			),
			24,
			"UTC",
			BOUNDS,
			HOUR,
		);
		expect(bins[0]?.latency).toEqual({ samples: 20, max: 41_000, p95: null });
	});

	it("keeps an observed zero as a zero, also when each hour of the range is zero", () => {
		const bins = binSlots(
			hourSlots(
				history(
					24,
					Array.from({ length: 24 }, (_, index) =>
						observed(index, { rest: 0, mcp: 0 }),
					),
				),
			),
			24,
			"UTC",
			BOUNDS,
			HOUR,
		);
		expect(bins).toHaveLength(1);
		expect(bins[0]).toMatchObject({
			state: "observed",
			observed: 24,
			rest: 0,
			mcp: 0,
		});
	});

	it("gives one bin for one hour and 30 bins for 720 hours that start at midnight", () => {
		expect(
			binSlots(hourSlots(history(1, [observed(0)])), 24, "UTC", BOUNDS, HOUR),
		).toHaveLength(1);
		const month = binSlots(
			hourSlots(
				history(
					720,
					Array.from({ length: 720 }, (_, index) =>
						observed(index, { rest: 2, mcp: 1 }),
					),
				),
			),
			24,
			"UTC",
			BOUNDS,
			HOUR,
		);
		expect(month).toHaveLength(30);
		expect(month.every((bin) => bin.rest === 48 && bin.mcp === 24)).toBe(true);
		expect(binSlots([], 24, "UTC", BOUNDS, HOUR)).toEqual([]);
	});
});

/** The bins of `count` absent hours from a UTC instant, in a time zone. */
function binsIn(timeZone: string, from: number, count: number, size: number) {
	return binSlots(
		hourSlots({ from, to: from + count * HOUR, hour_ms: HOUR, hours: [] }),
		size,
		timeZone,
		BOUNDS,
		HOUR,
	);
}

describe("bins at a change of the clock", () => {
	it("keeps one bin for each local day when the day has no midnight (America/Santiago)", () => {
		// 2025-09-06 00:00 local is 04:00 UTC. On 2025-09-07 the clock goes from 23:59 to 01:00.
		const days = binsIn("America/Santiago", Date.UTC(2025, 8, 6, 4), 71, 24);
		expect(days.map((bin) => bin.hours)).toEqual([24, 23, 24]);
		expect(days.every((bin) => bin.full === bin.hours)).toBe(true);
		const blocks = binsIn("America/Santiago", Date.UTC(2025, 8, 6, 4), 71, 6);
		// The first block of the short day has the hours 01:00 through 05:00.
		expect(blocks.map((bin) => bin.hours)).toEqual([
			6, 6, 6, 6, 5, 6, 6, 6, 6, 6, 6, 6,
		]);
	});

	it("keeps one bin for each local day when an hour comes two times (Africa/Cairo)", () => {
		// 2025-10-30 00:00 local is 2025-10-29 21:00 UTC. At the end of that day the clock goes
		// back from 24:00 to 23:00, so the day has 25 hours.
		const days = binsIn("Africa/Cairo", Date.UTC(2025, 9, 29, 21), 73, 24);
		expect(days.map((bin) => bin.hours)).toEqual([25, 24, 24]);
		const blocks = binsIn("Africa/Cairo", Date.UTC(2025, 9, 29, 21), 25, 6);
		expect(blocks.map((bin) => bin.hours)).toEqual([6, 6, 6, 7]);
	});

	it("has days of 23 and 25 hours in America/New_York", () => {
		// 2025-03-09 has 23 hours and 2025-11-02 has 25 hours. Midnight is 05:00 or 04:00 UTC.
		expect(
			binsIn("America/New_York", Date.UTC(2025, 2, 8, 5), 71, 24).map(
				(bin) => bin.hours,
			),
		).toEqual([24, 23, 24]);
		expect(
			binsIn("America/New_York", Date.UTC(2025, 10, 1, 4), 73, 24).map(
				(bin) => bin.hours,
			),
		).toEqual([24, 25, 24]);
	});

	it("puts an hour of the service in the local day and block of its start, in a zone at a half hour (Asia/Kolkata)", () => {
		// 18:00 UTC is 23:30 local. That hour is the last one of its local day.
		const days = binsIn("Asia/Kolkata", Date.UTC(2025, 5, 1, 18), 49, 24);
		expect(days.map((bin) => bin.hours)).toEqual([1, 24, 24]);
		expect(days[1]?.start).toBe(Date.UTC(2025, 5, 1, 19));
		const blocks = binsIn("Asia/Kolkata", Date.UTC(2025, 5, 1, 19), 24, 6);
		expect(blocks.map((bin) => bin.hours)).toEqual([6, 6, 6, 6]);
	});
});

describe("a bin that the range cuts", () => {
	it("has the hours of a complete bin as its full count, so 10 hours of a day do not read as a complete day", () => {
		// The range starts at 14:00 UTC and ends at 10:00 UTC two days later.
		const days = binsIn("UTC", START + 14 * HOUR, 44, 24);
		expect(days.map((bin) => [bin.hours, bin.full])).toEqual([
			[10, 24],
			[24, 24],
			[10, 24],
		]);
		const blocks = binsIn("UTC", START + 3 * HOUR, 17, 6);
		expect(blocks.map((bin) => [bin.hours, bin.full])).toEqual([
			[3, 6],
			[6, 6],
			[6, 6],
			[2, 6],
		]);
	});

	it("is complete when the range starts and ends at the edge of a bin", () => {
		const days = binsIn("UTC", START, 48, 24);
		expect(days.map((bin) => [bin.hours, bin.full])).toEqual([
			[24, 24],
			[24, 24],
		]);
	});
});

describe("place of the readout box", () => {
	it("goes after the cursor in the first half of the chart and before it in the second half", () => {
		expect(tipLeft(100, 150, 720)).toBe(112);
		expect(tipLeft(600, 150, 720)).toBe(600 - 12 - 150);
	});

	it("stays inside the chart box when the box is narrow", () => {
		// A phone: the box is 232 px wide in a chart of 358 px.
		expect(tipLeft(170, 232, 358)).toBe(358 - 232);
		expect(tipLeft(200, 232, 358)).toBe(0);
		for (let x = 0; x <= 358; x += 7) {
			const left = tipLeft(x, 232, 358);
			expect(left).toBeGreaterThanOrEqual(0);
			expect(left + 232).toBeLessThanOrEqual(358);
		}
		// A box wider than the chart starts at the left side.
		expect(tipLeft(50, 400, 358)).toBe(0);
	});
});

describe("hour slots", () => {
	it("gives one slot for each hour of the range and marks an hour without an entry as absent, not as zero", () => {
		const slots = hourSlots(
			history(4, [observed(0, { rest: 3, mcp: 1 }), observed(3, { rest: 0 })]),
		);
		expect(slots.map((slot) => slot.state)).toEqual([
			"observed",
			"absent",
			"absent",
			"observed",
		]);
		expect(slots.map((slot) => slot.start)).toEqual([
			START,
			START + HOUR,
			START + 2 * HOUR,
			START + 3 * HOUR,
		]);
		expect(slots[0]).toMatchObject({ rest: 3, mcp: 1 });
		// An observed zero stays a zero.
		expect(slots[3]).toMatchObject({ state: "observed", rest: 0, mcp: 2 });
		expect(slots[1]).toEqual({ start: START + HOUR, state: "absent" });
	});

	it("keeps an hour with a bad stored row apart from an hour without data", () => {
		const slots = hourSlots(
			history(2, [
				{
					hour_start: START + HOUR,
					status: "unknown",
					reason: "invalid_state",
				},
			]),
		);
		expect(slots).toEqual([
			{ start: START, state: "absent" },
			{ start: START + HOUR, state: "unknown" },
		]);
	});

	it("reads a null p95 with samples as above the last bound, and no sample as no latency", () => {
		const slots = hourSlots(
			history(3, [
				observed(0, {}, { max: 41_000, p95: null }),
				observed(1, {}, null),
				observed(2, {}, { max: 64, p95: 50 }),
			]),
		);
		expect(slots[0]).toMatchObject({
			latency: {
				samples: 8,
				max: 41_000,
				p95: null,
				buckets: buckets({ 12: 8 }),
			},
		});
		expect(slots[1]).toMatchObject({ state: "observed", latency: null });
		expect(slots[2]).toMatchObject({ latency: { max: 64, p95: 50 } });
	});

	it("handles a range of one hour and of 720 hours", () => {
		expect(hourSlots(history(1, [observed(0)]))).toHaveLength(1);
		const month = hourSlots(
			history(
				720,
				Array.from({ length: 720 }, (_, index) => observed(index)),
			),
		);
		expect(month).toHaveLength(720);
		expect(month.every((slot) => slot.state === "observed")).toBe(true);
		expect(month.at(-1)?.start).toBe(START + 719 * HOUR);
	});

	it("ignores an hour outside the range", () => {
		const slots = hourSlots(history(1, [observed(0), observed(5)]));
		expect(slots).toHaveLength(1);
	});
});

describe("count scale", () => {
	it("ends at a round number at or above the largest count, with at most five ticks", () => {
		expect(countScale(87)).toEqual({ top: 100, ticks: [0, 50, 100] });
		expect(countScale(100)).toEqual({ top: 100, ticks: [0, 50, 100] });
		expect(countScale(7)).toEqual({ top: 8, ticks: [0, 2, 4, 6, 8] });
		expect(countScale(1_530)).toEqual({
			top: 2_000,
			ticks: [0, 500, 1_000, 1_500, 2_000],
		});
		expect(countScale(3)).toEqual({ top: 3, ticks: [0, 1, 2, 3] });
	});

	it("keeps a real scale when each count is zero", () => {
		expect(countScale(0)).toEqual({ top: 1, ticks: [0, 1] });
	});

	it("uses whole numbers only, because a count has no fraction", () => {
		for (const max of [1, 2, 3, 5, 9, 11, 49, 999, 12_345])
			for (const tick of countScale(max).ticks)
				expect(Number.isInteger(tick), `${max}: ${tick}`).toBe(true);
	});
});

describe("latency scale", () => {
	it("covers the values with bucket bounds as ticks and no lane when no value is above the last bound", () => {
		const scale = latencyScale([20, 50, 64], 30_000);
		expect(scale).toEqual({
			bottom: 10,
			top: 100,
			ticks: [10, 20, 50, 100],
			bound: 30_000,
			overflow: false,
		});
		expect(latencyPosition(scale, 10)).toBe(0);
		expect(latencyPosition(scale, 100)).toBe(1);
		expect(latencyPosition(scale, 20)).toBeCloseTo(Math.log10(2), 6);
	});

	it("uses one tick for each factor of ten on a wide range, and never passes the last bound", () => {
		const scale = latencyScale([3, 20_000], 30_000);
		expect(scale.bottom).toBe(1);
		expect(scale.top).toBe(20_000);
		expect(scale.ticks).toEqual([1, 10, 100, 1_000, 10_000, 20_000]);
		expect(latencyScale([3, 29_000], 30_000).top).toBe(30_000);
	});

	it("ends at the smallest 1, 2 or 5 of a power of ten that is not below the longest value", () => {
		expect(latencyScale([50, 433], 30_000).top).toBe(500);
		expect(latencyScale([50, 120], 30_000).top).toBe(200);
		// One value that is a power of ten: the axis ends there, and starts one power below.
		expect(latencyScale([10_000, 10_000], 30_000)).toMatchObject({
			bottom: 1_000,
			top: 10_000,
			ticks: [1_000, 2_000, 5_000, 10_000],
		});
		expect(latencyScale([1], 30_000)).toMatchObject({ bottom: 1, top: 10 });
	});

	it("adds a lane above the last bound for a null p95, and puts each longer value in it", () => {
		const scale = latencyScale([20, null], 30_000);
		expect(scale.overflow).toBe(true);
		// The lane is above each value of the scale.
		expect(latencyPosition(scale, null)).toBeGreaterThan(1);
		expect(latencyPosition(scale, 41_000)).toBe(latencyPosition(scale, null));
		expect(latencyPosition(scale, 30_000)).toBeLessThanOrEqual(1);
	});

	it("keeps a real scale for zero milliseconds, for one value and for no value", () => {
		const zero = latencyScale([0], 30_000);
		expect(zero.bottom).toBe(1);
		expect(latencyPosition(zero, 0)).toBe(0);
		expect(latencyScale([], 30_000)).toMatchObject({
			bottom: 1,
			top: 100,
		});
		const one = latencyScale([50], 30_000);
		expect(one.top).toBeGreaterThan(one.bottom);
	});
});

describe("runs", () => {
	it("splits the values at each gap, so a line never crosses an hour without data", () => {
		expect(runs([1, 2, null, null, 3, null, 4, 5, 6])).toEqual([
			{ start: 0, values: [1, 2] },
			{ start: 4, values: [3] },
			{ start: 6, values: [4, 5, 6] },
		]);
		expect(runs([null, null])).toEqual([]);
		expect(runs([])).toEqual([]);
		expect(runs([0, 0])).toEqual([{ start: 0, values: [0, 0] }]);
	});
});

describe("time ticks", () => {
	it("marks each sixth hour of the day on a chart of hours, and the first bin of each day on a chart of larger bins", () => {
		const day = Array.from({ length: 24 }, (_, index) => ({
			start: START + (index + 3) * HOUR,
		}));
		expect(timeTicks(day, 1, "UTC", HOUR)).toEqual([3, 9, 15, 21]);
		// Bins of 6 hours from 03:00: a short one, then 06:00, 12:00, 18:00, 00:00 and so on.
		const blocks = [3, 6, 12, 18, 24, 30, 36, 42, 48].map((hour) => ({
			start: START + hour * HOUR,
		}));
		expect(timeTicks(blocks, 6, "UTC", HOUR)).toEqual([4, 8]);
		// A first bin that starts at the start of a day has a label too.
		expect(timeTicks([{ start: START }], 24, "UTC", HOUR)).toEqual([0]);
	});

	it("marks the first bin of a day that has no midnight", () => {
		// America/Santiago, 2025-09-07: the clock goes from 23:59 to 01:00.
		const first = Date.UTC(2025, 8, 7, 4);
		const hours = [-1, 0, 1].map((offset) => ({
			start: first + offset * HOUR,
		}));
		expect(timeTicks(hours, 24, "America/Santiago", HOUR)).toEqual([1]);
	});

	it("drops ticks at a regular step until the labels have room", () => {
		const ticks = [0, 24, 48, 72, 96, 120, 144];
		// 2 px for each hour: 48 px between two ticks.
		expect(thinTicks(ticks, 2, 40)).toEqual(ticks);
		expect(thinTicks(ticks, 1, 40)).toEqual([0, 48, 96, 144]);
		expect(thinTicks(ticks, 0.4, 40)).toEqual([0, 120]);
		expect(thinTicks([], 1, 40)).toEqual([]);
		expect(thinTicks([5], 1, 40)).toEqual([5]);
	});
});

describe("nearest slot", () => {
	it("gives the slot under a horizontal position and stays inside the range", () => {
		expect(nearestSlot(0, 10, 24)).toBe(0);
		expect(nearestSlot(9.9, 10, 24)).toBe(0);
		expect(nearestSlot(10, 10, 24)).toBe(1);
		expect(nearestSlot(-50, 10, 24)).toBe(0);
		expect(nearestSlot(9_999, 10, 24)).toBe(23);
	});
});

describe("client totals", () => {
	/** An observed hour with the counts of its clients. */
	const withClients = (
		index: number,
		clients: [string, number, number][],
		other: [number, number] = [0, 0],
	): MeasurementHistoryHour => ({
		...observed(index),
		clients: clients.map(([client_id, requests_rest, requests_mcp]) => ({
			client_id,
			requests_rest,
			requests_mcp,
		})),
		other_clients: { requests_rest: other[0], requests_mcp: other[1] },
	});

	it("adds the counts of each client over the hours and sorts by the total, largest first", () => {
		const totals = clientTotals([
			withClients(0, [
				["client-agent", 1, 30],
				["client-laptop", 40, 0],
			]),
			withClients(1, [
				["client-laptop", 25, 0],
				["client-phone", 5, 0],
			]),
		]);
		expect(totals.clients).toEqual([
			{ id: "client-laptop", rest: 65, mcp: 0 },
			{ id: "client-agent", rest: 1, mcp: 30 },
			{ id: "client-phone", rest: 5, mcp: 0 },
		]);
		expect(totals.other).toBeNull();
	});

	it("keeps the clients past the hour bound apart, whatever their total", () => {
		const totals = clientTotals([
			withClients(0, [["client-laptop", 4, 0]], [900, 20]),
			withClients(1, [["client-laptop", 1, 0]], [100, 0]),
		]);
		expect(totals.clients).toEqual([{ id: "client-laptop", rest: 5, mcp: 0 }]);
		expect(totals.other).toEqual({ rest: 1_000, mcp: 20 });
	});

	it("orders equal totals by the client ID, so the order does not change between two loads", () => {
		const totals = clientTotals([
			withClients(0, [
				["client-b", 2, 0],
				["client-a", 1, 1],
			]),
		]);
		expect(totals.clients.map((client) => client.id)).toEqual([
			"client-a",
			"client-b",
		]);
	});

	it("gives no client for hours without client counts, for a bad hour and for no hour", () => {
		expect(clientTotals([])).toEqual({ clients: [], other: null });
		expect(
			clientTotals([
				observed(0),
				{ hour_start: START, status: "unknown", reason: "invalid_state" },
			]),
		).toEqual({ clients: [], other: null });
	});
});
