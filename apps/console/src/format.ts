/**
 * Formats of the values that the console shows: byte counts, counts and UTC instants. They match
 * the formats of the retired server-rendered pages. The hour labels of the charts are the
 * exception: they show the time of a time zone, in {@link formatHour} only.
 * @packageDocumentation
 */
import type { Translator } from "@console/i18n";

/** Smallest byte count that shows as a number. Below it, the text is a bound. */
const BYTES_FLOOR = 100_000;

/** Show a byte observation as decimal megabytes. It implies no storage capacity. */
export function formatBytes(translator: Translator, bytes: number): string {
	if (bytes < BYTES_FLOOR) return translator.t("common.underTenthMb");
	const value = new Intl.NumberFormat(translator.locale, {
		minimumFractionDigits: 1,
		maximumFractionDigits: 1,
		useGrouping: false,
	}).format(bytes / 1_000_000);
	return translator.t("common.megabytes", { value });
}

/**
 * Show the byte size of one note or file in the largest decimal unit that keeps a whole part:
 * bytes, kilobytes or megabytes, with at most one decimal.
 */
export function formatSize(translator: Translator, bytes: number): string {
	if (bytes < 1_000) return translator.t("common.bytes", { value: bytes });
	const mega = bytes >= 1_000_000;
	const value = new Intl.NumberFormat(translator.locale, {
		maximumFractionDigits: 1,
		useGrouping: false,
	}).format(bytes / (mega ? 1_000_000 : 1_000));
	return translator.t(mega ? "common.megabytes" : "common.kilobytes", {
		value,
	});
}

/** Show a count. From one thousand, the text is thousands with at most one decimal. */
export function formatCount(count: number): string {
	if (count < 1_000) return String(count);
	return `${Number((count / 1_000).toFixed(1))}k`;
}

/**
 * Show a count in the short form of the language of the console: `1.2K` in English and
 * `1,2 mil` in Spanish, with at most one decimal. A count below one thousand shows in full.
 */
export function formatCompact(translator: Translator, count: number): string {
	return new Intl.NumberFormat(translator.locale, {
		notation: "compact",
		maximumFractionDigits: 1,
	}).format(count);
}

/**
 * Show a byte limit: decimal gigabytes with at most one decimal from one gigabyte, else as
 * {@link formatBytes} shows a size.
 */
export function formatLimit(translator: Translator, bytes: number): string {
	if (bytes < 1_000_000_000) return formatBytes(translator, bytes);
	const value = new Intl.NumberFormat(translator.locale, {
		maximumFractionDigits: 1,
	}).format(bytes / 1_000_000_000);
	return translator.t("common.gigabytes", { value });
}

/** Show a whole number in full, with the digit groups of the language. */
export function formatWhole(translator: Translator, count: number): string {
	return new Intl.NumberFormat(translator.locale).format(count);
}

/** Show a duration in milliseconds with its unit. */
export function formatDuration(
	translator: Translator,
	milliseconds: number,
): string {
	return translator.t("common.milliseconds", { value: milliseconds });
}

/** Read an instant. `null` for an absent value and for a value that is not a date. */
function instant(value: string | number | null | undefined): Date | null {
	if (value === null || value === undefined) return null;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? null : date;
}

/** Show an instant as `YYYY-MM-DD HH:mm UTC`. An absent or bad instant shows as unknown. */
export function formatUtcDateTime(
	translator: Translator,
	value: string | number | null | undefined,
): string {
	const date = instant(value);
	if (!date) return translator.t("common.unknown");
	return translator.t("common.utc", {
		value: date.toISOString().slice(0, 16).replace("T", " "),
	});
}

/** Show an instant as `HH:mm` in UTC. An absent or bad instant shows as unknown. */
export function formatUtcTime(
	translator: Translator,
	value: string | number | null | undefined,
): string {
	const date = instant(value);
	return date
		? date.toISOString().slice(11, 16)
		: translator.t("common.unknown");
}

/** Seconds of each unit of an age, from the largest unit. A month has 30 days here. */
const AGE_UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
	["year", 31_536_000],
	["month", 2_592_000],
	["day", 86_400],
	["hour", 3_600],
	["minute", 60],
];

/**
 * Show an instant as its distance from `now` in the language of the console, such as
 * "20 days ago" or "in 14 minutes". The unit is the largest one that has a whole part. A distance
 * below one minute shows as "now". An absent or bad instant shows as unknown. `now` is in
 * milliseconds since the epoch.
 */
export function formatAge(
	translator: Translator,
	value: string | number | null | undefined,
	now: number = Date.now(),
): string {
	const date = instant(value);
	if (!date) return translator.t("common.unknown");
	const format = new Intl.RelativeTimeFormat(translator.locale, {
		numeric: "auto",
	});
	const seconds = (date.getTime() - now) / 1_000;
	const unit = AGE_UNITS.find(([, size]) => Math.abs(seconds) >= size);
	if (!unit) return format.format(0, "second");
	return format.format(Math.trunc(seconds / unit[1]), unit[0]);
}

/** Give the ISO 8601 text of an instant, for a `time` element. `undefined` for a bad instant. */
export function isoInstant(
	value: string | number | null | undefined,
): string | undefined {
	return instant(value)?.toISOString();
}

/** Show a latency: whole milliseconds below one second, then seconds with at most one decimal. */
export function formatLatency(
	translator: Translator,
	milliseconds: number,
): string {
	if (milliseconds < 1_000) return formatDuration(translator, milliseconds);
	const value = new Intl.NumberFormat(translator.locale, {
		maximumFractionDigits: 1,
		useGrouping: false,
	}).format(milliseconds / 1_000);
	return translator.t("common.seconds", { value });
}

/**
 * Show the span between two durations in milliseconds with one unit, such as `5–30 s`. The unit
 * is milliseconds when the longer one is below one second, else seconds. Seconds have one
 * decimal below ten seconds and none from there. Two ends with the same text show as one time.
 */
export function formatSpan(
	translator: Translator,
	shortest: number,
	longest: number,
): string {
	const seconds = longest >= 1_000;
	const format = new Intl.NumberFormat(translator.locale, {
		maximumFractionDigits: seconds && longest < 10_000 ? 1 : 0,
		useGrouping: false,
	});
	const [from, to] = [shortest, longest].map((value) =>
		format.format(seconds ? value / 1_000 : value),
	);
	return translator.t(seconds ? "common.seconds" : "common.milliseconds", {
		value: from === to ? to : `${from}–${to}`,
	});
}

/**
 * Time zone of the hour labels today: `undefined`, which is the time zone of the device. A
 * caller passes it to {@link formatHour}. A later task passes the time zone of the owner there.
 */
export const DEVICE_TIME_ZONE: string | undefined = undefined;

/** Texts of one hour of a chart, in one time zone. */
export interface HourLabel {
	/** Time of day on a 24-hour clock, as `HH:mm`. */
	readonly time: string;
	/** Day and short month, in the order of the language: `Jan 15` or `15 ene`. */
	readonly day: string;
	/** Day and time, for a value readout. */
	readonly full: string;
	/** Hour of the day, 0 through 23, for the place of the axis labels. */
	readonly hour: number;
}

/** Formatters of {@link formatHour} by language and time zone. To make one is slow. */
const HOUR_FORMATS = new Map<
	string,
	{ clock: Intl.DateTimeFormat; day: Intl.DateTimeFormat }
>();

/**
 * Give the label texts of the hour that starts at `value`, a Unix time in milliseconds. This is
 * the only function that makes an hour label, so it is the only place that selects a time zone.
 * `timeZone` is an IANA name, or `undefined` for the time zone of the device. Throws a
 * `RangeError` when the name is not a time zone.
 */
export function formatHour(
	translator: Translator,
	value: number,
	timeZone: string | undefined,
): HourLabel {
	const key = `${translator.locale}|${timeZone ?? ""}`;
	let formats = HOUR_FORMATS.get(key);
	if (!formats) {
		const zone = timeZone === undefined ? {} : { timeZone };
		formats = {
			clock: new Intl.DateTimeFormat("en", {
				...zone,
				hour: "2-digit",
				minute: "2-digit",
				hourCycle: "h23",
			}),
			day: new Intl.DateTimeFormat(translator.locale, {
				...zone,
				day: "numeric",
				month: "short",
			}),
		};
		HOUR_FORMATS.set(key, formats);
	}
	const date = new Date(value);
	const parts = formats.clock.formatToParts(date);
	/** Give the digits of one part of the clock time. */
	const part = (type: "hour" | "minute") =>
		parts.find((found) => found.type === type)?.value ?? "00";
	const time = `${part("hour")}:${part("minute")}`;
	const day = formats.day.format(date);
	return { time, day, full: `${day}, ${time}`, hour: Number(part("hour")) };
}
