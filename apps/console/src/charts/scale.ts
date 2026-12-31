/**
 * Numbers behind the measurement charts: the range of a history read, the hours of that range
 * with their gaps, the scales of the axes and the totals of each client. This module draws
 * nothing and reads no clock, so each function gives the same answer for the same input. Each
 * function that needs a local day or a local hour has the time zone as a parameter.
 * @packageDocumentation
 */
import type {
	MeasurementHistoryHour,
	MeasurementHistoryResponse,
} from "@vaultwire/protocol";

/** Ranges that the owner can select, shortest first. The first one is the default. */
export const HISTORY_RANGES = ["24h", "7d", "30d"] as const;

/** Name of one range of {@link HISTORY_RANGES}. It is also the value in the URL. */
export type HistoryRange = (typeof HISTORY_RANGES)[number];

/** Count of hours of each range. */
export const RANGE_HOURS: Readonly<Record<HistoryRange, number>> = {
	"24h": 24,
	"7d": 168,
	"30d": 720,
};

/**
 * Count of hours that one bar or one step of a chart covers, for each range. An hour of a long
 * range is thinner than a pixel on a phone, so a long range adds its hours in larger bins.
 */
export const RANGE_BIN_HOURS: Readonly<Record<HistoryRange, 1 | 6 | 24>> = {
	"24h": 1,
	"7d": 6,
	"30d": 24,
};

/** Read a range from a URL value. Each text that is not a range gives the default, 24 hours. */
export function parseRange(text: string | undefined): HistoryRange {
	return HISTORY_RANGES.find((range) => range === text) ?? HISTORY_RANGES[0];
}

/**
 * Give the bounds of a read of the last `hours` hours at the time `now`, in Unix milliseconds.
 * The window ends at the end of the current hour, so the current hour is its last hour. Both
 * bounds are at a whole hour of `hourMs` milliseconds, as the API requires.
 */
export function historyWindow(
	hours: number,
	now: number,
	hourMs: number,
): { from: number; to: number } {
	const to = Math.floor(now / hourMs) * hourMs + hourMs;
	return { from: to - hours * hourMs, to };
}

/**
 * Give the API path of a read of the last `hours` hours at the time `now`, with or without the
 * counts of each client. {@link historyWindow} gives the bounds.
 */
export function historyPath(
	hours: number,
	now: number,
	hourMs: number,
	clients: boolean,
): string {
	const { from, to } = historyWindow(hours, now, hourMs);
	return `/measurements/history?from=${from}&to=${to}&clients=${clients ? 1 : 0}`;
}

/** Feed latency of one hour that has a sample or more. */
export interface SlotLatency {
	/** Count of samples of the hour. */
	readonly samples: number;
	/** Longest sample in milliseconds. */
	readonly max: number;
	/**
	 * A time in milliseconds that the 95th percentile of the hour does not exceed. `null` when
	 * that percentile is above the last bucket bound, so only `max` bounds it.
	 */
	readonly p95: number | null;
	/** Sample counts of the latency buckets of the server, with one more for the longer samples. */
	readonly buckets: readonly number[];
}

/**
 * One hour of a range. `absent` is an hour without an entry: the server recorded nothing in it,
 * which is not a zero. `unknown` is an hour whose stored row is not valid. `observed` has the
 * counts of the hour. Its `latency` is `null` when the hour has no feed sample.
 */
export type HourSlot =
	| { readonly start: number; readonly state: "absent" }
	| { readonly start: number; readonly state: "unknown" }
	| {
			readonly start: number;
			readonly state: "observed";
			readonly rest: number;
			readonly mcp: number;
			readonly latency: SlotLatency | null;
	  };

/** Give the slot of one hour entry of the answer. */
function slotOf(hour: MeasurementHistoryHour): HourSlot {
	if (hour.status === "unknown")
		return { start: hour.hour_start, state: "unknown" };
	const { sample_count, max, p95_upper_bound, bucket_counts } =
		hour.feed_latency;
	return {
		start: hour.hour_start,
		state: "observed",
		rest: hour.requests_rest,
		mcp: hour.requests_mcp,
		latency:
			sample_count === 0 || max === null
				? null
				: {
						samples: sample_count,
						max,
						p95: p95_upper_bound,
						buckets: bucket_counts,
					},
	};
}

/**
 * Give one slot for each hour of the range of a history answer, oldest first. An hour without an
 * entry becomes an `absent` slot. An entry outside the range is ignored.
 */
export function hourSlots(
	history: Pick<
		MeasurementHistoryResponse,
		"from" | "to" | "hour_ms" | "hours"
	>,
): HourSlot[] {
	const byStart = new Map(history.hours.map((hour) => [hour.hour_start, hour]));
	const count = Math.max(
		0,
		Math.round((history.to - history.from) / history.hour_ms),
	);
	return Array.from({ length: count }, (_, index) => {
		const start = history.from + index * history.hour_ms;
		const hour = byStart.get(start);
		return hour ? slotOf(hour) : { start, state: "absent" };
	});
}

/**
 * Give a time that the nearest-rank 95th percentile of some samples does not exceed. `buckets`
 * has the sample count of each latency bucket, and one more count for the samples above the last
 * bound. `bounds` has the upper bound of each bucket in milliseconds, and `max` is the longest
 * sample. The result is the bound of the bucket of that percentile, or `max` when that is
 * smaller. It is `null` without a sample, and when the percentile is above the last bound. This
 * is the rule of the server for one hour, so the sum of the buckets of some hours gives the
 * bound of those hours together.
 */
export function p95Bound(
	buckets: readonly number[],
	bounds: readonly number[],
	max: number,
): number | null {
	const total = buckets.reduce((sum, count) => sum + count, 0);
	if (total === 0) return null;
	const rank = Math.ceil(0.95 * total);
	let seen = 0;
	for (const [index, count] of buckets.entries()) {
		seen += count;
		if (seen < rank) continue;
		const bound = bounds[index];
		return bound === undefined ? null : Math.min(bound, max);
	}
	return null;
}

/** Feed latency of the hours of one bin. */
export interface BinLatency {
	/** Count of samples. It is 1 or more. */
	readonly samples: number;
	/** Longest sample in milliseconds. */
	readonly max: number;
	/** A time that the 95th percentile does not exceed. `null` above the last bucket bound. */
	readonly p95: number | null;
}

/**
 * Some hours in a row that a chart shows as one bar or one step. `observed` has the state when
 * one hour or more is observed, and the sums of those hours. `unknown` has no observed hour and
 * one bad row or more. `absent` has no data at all: it is a gap, not a zero.
 */
export interface Bin {
	/** Start of the first hour, in Unix milliseconds. */
	readonly start: number;
	/** End of the last hour, in Unix milliseconds. */
	readonly end: number;
	/** Count of hours of the bin. The first and the last bin of a range can be short. */
	readonly hours: number;
	/** Count of observed hours of the bin. */
	readonly observed: number;
	readonly state: HourSlot["state"];
	/** REST requests of the observed hours. Zero without an observed hour. */
	readonly rest: number;
	/** MCP requests of the observed hours. Zero without an observed hour. */
	readonly mcp: number;
	/** Latency of the observed hours. `null` when no hour has a feed sample. */
	readonly latency: BinLatency | null;
	/**
	 * Count of hours of the complete bin. It is `hours`, except for a first or a last bin that
	 * the range cuts: that bin has the nominal size, so 10 hours of a day show as 10 of 24.
	 */
	readonly full: number;
}

/** Formatters of {@link localHour} by time zone. To make one is slow. */
const LOCAL_FORMATS = new Map<string | undefined, Intl.DateTimeFormat>();

/**
 * Give the calendar date and the hour of the day, 0 through 23, of an instant in a time zone.
 * `timeZone` is an IANA name, or `undefined` for the time zone of the device. The date is a
 * key to compare two instants, not a text to show.
 */
export function localHour(
	instant: number,
	timeZone: string | undefined,
): { date: string; hour: number } {
	let format = LOCAL_FORMATS.get(timeZone);
	if (!format) {
		format = new Intl.DateTimeFormat("en-US", {
			timeZone,
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "numeric",
			hourCycle: "h23",
		});
		LOCAL_FORMATS.set(timeZone, format);
	}
	const parts = format.formatToParts(instant);
	/** Give the text of one part of the date. */
	const part = (type: Intl.DateTimeFormatPartTypes) =>
		parts.find((found) => found.type === type)?.value ?? "";
	return {
		date: `${part("year")}-${part("month")}-${part("day")}`,
		hour: Number(part("hour")),
	};
}

/**
 * Give the bin of some slots in a row. `slots` holds one slot or more. `full` is the count of
 * hours of the complete bin.
 */
function binOf(
	slots: readonly HourSlot[],
	bounds: readonly number[],
	hourMs: number,
	full: number,
): Bin {
	const observed = slots.filter((slot) => slot.state === "observed");
	const measured = observed.flatMap((slot) =>
		slot.latency ? [slot.latency] : [],
	);
	const max = Math.max(0, ...measured.map((latency) => latency.max));
	const buckets = measured.reduce<number[]>(
		(sums, latency) =>
			latency.buckets.map((count, index) => count + (sums[index] ?? 0)),
		[],
	);
	const first = slots[0]?.start ?? 0;
	return {
		start: first,
		end: (slots.at(-1)?.start ?? first) + hourMs,
		hours: slots.length,
		observed: observed.length,
		state:
			observed.length > 0
				? "observed"
				: slots.some((slot) => slot.state === "unknown")
					? "unknown"
					: "absent",
		rest: observed.reduce((sum, slot) => sum + slot.rest, 0),
		mcp: observed.reduce((sum, slot) => sum + slot.mcp, 0),
		latency:
			measured.length === 0
				? null
				: {
						samples: measured.reduce(
							(sum, latency) => sum + latency.samples,
							0,
						),
						max,
						// The rule of the server for one hour gives the bound of the merged buckets.
						p95: p95Bound(buckets, bounds, max),
					},
		full,
	};
}

/**
 * Put the slots of a range in bins of `size` hours: 1, or a divisor of 24. A bin of more than
 * one hour holds the slots of one local calendar date and one block of `size` hours of the
 * local clock, in the time zone `timeZone`. So a bin of 24 hours is one local day, also a day
 * of 23 or 25 hours at a change of the clock, and a day without a midnight. The first and the
 * last bin hold fewer hours when the range cuts their block. `bounds` has the latency bucket
 * bounds of the server, and `hourMs` is the length of one slot.
 */
export function binSlots(
	slots: readonly HourSlot[],
	size: number,
	timeZone: string | undefined,
	bounds: readonly number[],
	hourMs: number,
): Bin[] {
	if (size === 1) return slots.map((slot) => binOf([slot], bounds, hourMs, 1));
	/** Give the key of the local block of an instant. */
	const blockOf = (instant: number) => {
		const { date, hour } = localHour(instant, timeZone);
		return `${date}#${Math.floor(hour / size)}`;
	};
	const groups: { key: string; slots: HourSlot[] }[] = [];
	for (const slot of slots) {
		const key = blockOf(slot.start);
		const open = groups.at(-1);
		if (open?.key === key) open.slots.push(slot);
		else groups.push({ key, slots: [slot] });
	}
	return groups.map((group, index) => {
		const first = group.slots[0]?.start ?? 0;
		const end = (group.slots.at(-1)?.start ?? first) + hourMs;
		// The range cuts a bin when the hour before it, or the hour after it, is in its block.
		const cut =
			(index === 0 && blockOf(first - hourMs) === group.key) ||
			(index === groups.length - 1 && blockOf(end) === group.key);
		return binOf(group.slots, bounds, hourMs, cut ? size : group.slots.length);
	});
}

/** A linear axis of counts that starts at zero. */
export interface CountScale {
	/** Value at the end of the axis. It is 1 or more, also when each count is zero. */
	readonly top: number;
	/** Values of the grid lines, from zero through `top`. */
	readonly ticks: readonly number[];
}

/** Most steps between zero and the end of a count axis. */
const COUNT_STEPS = 4;

/**
 * Give a count axis for values up to `max`. The step is 1, 2 or 5 times a power of ten, the
 * smallest that needs at most four steps, so each tick is a whole number. A `max` of zero gives
 * the axis from 0 to 1, so a chart of zeros still has a scale.
 */
export function countScale(max: number): CountScale {
	const highest = Math.max(1, Math.ceil(max));
	let step = 1;
	for (let power = 1; ; power *= 10) {
		const fit = [1, 2, 5].find(
			(factor) => Math.ceil(highest / (factor * power)) <= COUNT_STEPS,
		);
		if (fit !== undefined) {
			step = fit * power;
			break;
		}
	}
	const steps = Math.ceil(highest / step);
	return {
		top: steps * step,
		ticks: Array.from({ length: steps + 1 }, (_, index) => index * step),
	};
}

/**
 * A logarithmic axis of durations in milliseconds. Latencies go from some milliseconds to many
 * seconds, and a linear axis would press the usual values flat against the base line.
 */
export interface LatencyScale {
	/** Value at the base of the axis: a power of ten, 1 ms or more. */
	readonly bottom: number;
	/** Value at the end of the axis. It is larger than `bottom` and at most `bound`. */
	readonly top: number;
	/** Values of the grid lines, from `bottom` through `top`. */
	readonly ticks: readonly number[];
	/** Last bucket bound of the server in milliseconds. A longer value has no exact place. */
	readonly bound: number;
	/** True when a value is above `bound` or is a null p95. The chart then has a lane for them. */
	readonly overflow: boolean;
}

/** Position of the lane above the axis, as a part of the axis height. */
const OVERFLOW_POSITION = 1.14;

/**
 * Give the latency axis of some values. `null` is a p95 above the last bucket bound. `bound` is
 * that last bound, from the server. The axis covers each value at or below the bound, and ends
 * at the smallest 1, 2 or 5 of a power of ten that is not below the longest of them. A narrow
 * axis has a tick at each 1, 2 and 5 of a power of ten, which are the bucket bounds of the
 * server. A wide axis has a tick at each power of ten. Without a value it goes from 1 to 100.
 */
export function latencyScale(
	values: readonly (number | null)[],
	bound: number,
): LatencyScale {
	const inside = values.filter(
		(value): value is number => value !== null && value <= bound,
	);
	const lowest = Math.max(1, inside.length ? Math.min(...inside) : 1);
	const highest = Math.max(1, inside.length ? Math.max(...inside) : 100);
	let bottom = 10 ** Math.floor(Math.log10(lowest));
	const power = 10 ** Math.floor(Math.log10(highest));
	const factor = [1, 2, 5].find((step) => step * power >= highest) ?? 10;
	let top = Math.min(bound, factor * power);
	// An axis needs two different ends. It grows down, so it does not pass the longest value.
	if (top <= bottom) {
		if (bottom > 1) bottom /= 10;
		else top = 10;
	}
	const decades = Math.log10(top / bottom);
	const factors = decades <= 2 ? [1, 2, 5] : [1];
	const ticks: number[] = [];
	for (let power = bottom; power < top; power *= 10)
		for (const factor of factors)
			if (factor * power < top) ticks.push(factor * power);
	ticks.push(top);
	return {
		bottom,
		top,
		ticks,
		bound,
		overflow: inside.length < values.length,
	};
}

/**
 * Give the place of a duration on a latency axis: 0 at the base, 1 at the end. A value below
 * the base, also zero, is at the base. `null` and each value above the last bound are in the
 * lane above the axis, at one fixed place above 1.
 */
export function latencyPosition(
	scale: LatencyScale,
	value: number | null,
): number {
	if (value === null || value > scale.bound) return OVERFLOW_POSITION;
	const clamped = Math.min(scale.top, Math.max(scale.bottom, value));
	return (
		Math.log10(clamped / scale.bottom) / Math.log10(scale.top / scale.bottom)
	);
}

/** Some values in a row without a gap. `start` is the index of the first one. */
export interface Run {
	readonly start: number;
	readonly values: readonly number[];
}

/**
 * Split a row of values at each `null`. A line draws one run without a break and never joins
 * two runs, so an hour without data shows as a gap and not as a slope to or from zero.
 */
export function runs(values: readonly (number | null)[]): Run[] {
	const found: { start: number; values: number[] }[] = [];
	let open: { start: number; values: number[] } | null = null;
	for (const [index, value] of values.entries()) {
		if (value === null) {
			open = null;
			continue;
		}
		if (!open) {
			open = { start: index, values: [] };
			found.push(open);
		}
		open.values.push(value);
	}
	return found;
}

/**
 * Give the indexes of the bins that get a label on the time axis, for bins of `size` hours in
 * the time zone `timeZone`. A chart of hours marks each bin whose local hour is a multiple of
 * 6. A chart of larger bins marks the first bin of each local day: the bin whose hour before
 * its start is in another local date. `hourMs` is the length of one hour.
 */
export function timeTicks(
	bins: readonly { readonly start: number }[],
	size: number,
	timeZone: string | undefined,
	hourMs: number,
): number[] {
	return bins.flatMap((bin, index) => {
		const { date, hour } = localHour(bin.start, timeZone);
		const marked =
			size === 1
				? hour % 6 === 0
				: localHour(bin.start - hourMs, timeZone).date !== date;
		return marked ? [index] : [];
	});
}

/**
 * Keep each `n`th tick, with the smallest `n` that puts `minGap` pixels or more between two
 * kept ticks. `slotWidth` is the width of one slot in pixels. The first tick always stays.
 */
export function thinTicks(
	ticks: readonly number[],
	slotWidth: number,
	minGap: number,
): number[] {
	const first = ticks[0];
	if (first === undefined) return [];
	let step = 1;
	while (
		step < ticks.length &&
		((ticks[step] ?? first) - first) * slotWidth < minGap
	)
		step += 1;
	return ticks.filter((_, index) => index % step === 0);
}

/**
 * Give the index of the slot under a horizontal position. `x` is in pixels from the start of the
 * first slot. A position outside the plot gives the first or the last slot. The caller gives
 * one slot or more and a width above zero: a chart frame always has them.
 */
export function nearestSlot(
	x: number,
	slotWidth: number,
	count: number,
): number {
	return Math.min(count - 1, Math.max(0, Math.floor(x / slotWidth)));
}

/** Pixels between the cursor of a chart and its readout box. */
const TIP_GAP = 12;

/**
 * Give the left side of the readout box of a chart, in pixels from the left side of the chart.
 * `x` is the place of the cursor. The box of `tipWidth` pixels goes after the cursor in the
 * first half of a chart of `chartWidth` pixels, and before it in the second half. It never
 * leaves the chart: it then covers the cursor. A box wider than the chart starts at the left.
 */
export function tipLeft(
	x: number,
	tipWidth: number,
	chartWidth: number,
): number {
	const wanted = x > chartWidth / 2 ? x - TIP_GAP - tipWidth : x + TIP_GAP;
	return Math.max(0, Math.min(chartWidth - tipWidth, wanted));
}

/** Request counts of one client, or of a group of clients, over a range. */
export interface ClientTotal {
	/** Client ID, as the server gives it. */
	readonly id: string;
	readonly rest: number;
	readonly mcp: number;
}

/** Request counts of a range by client. */
export interface ClientTotals {
	/** Named clients, largest total first. Equal totals are in the order of the client IDs. */
	readonly clients: readonly ClientTotal[];
	/**
	 * Requests of the clients that the server did not name, because an hour names a bounded
	 * count of clients. `null` when no hour has such requests.
	 */
	readonly other: { readonly rest: number; readonly mcp: number } | null;
}

/**
 * Add the client counts of the hours of a history answer that asked for clients. An hour that is
 * not observed, and an hour without client counts, adds nothing.
 */
export function clientTotals(
	hours: readonly MeasurementHistoryHour[],
): ClientTotals {
	const byId = new Map<string, { id: string; rest: number; mcp: number }>();
	const other = { rest: 0, mcp: 0 };
	for (const hour of hours) {
		if (hour.status !== "observed") continue;
		for (const client of hour.clients ?? []) {
			const total = byId.get(client.client_id) ?? {
				id: client.client_id,
				rest: 0,
				mcp: 0,
			};
			total.rest += client.requests_rest;
			total.mcp += client.requests_mcp;
			byId.set(client.client_id, total);
		}
		other.rest += hour.other_clients?.requests_rest ?? 0;
		other.mcp += hour.other_clients?.requests_mcp ?? 0;
	}
	const clients = [...byId.values()].sort(
		(a, b) =>
			b.rest + b.mcp - (a.rest + a.mcp) ||
			(a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
	);
	return { clients, other: other.rest + other.mcp > 0 ? other : null };
}
