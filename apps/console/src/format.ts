/**
 * Formats of the values that the console shows: byte counts, counts, durations and instants. Each
 * kind of value has one function here, so a value has the same form on each screen. This module
 * is also the one place that selects a time zone: it holds the time zone and the language of the owner,
 * which the preferences store sets, and each date and time function uses them.
 * @packageDocumentation
 */
import type { Translator } from "@console/i18n";
import { DEFAULT_LOCALE_ID, type LocaleId } from "@vaultwire/ui";

/** Smallest byte count that shows as megabytes. Below it, the text of a store is a bound. */
const BYTES_FLOOR = 100_000;

/** Give a number with at most one decimal and no digit groups, in the language of the console. */
function oneDecimal(translator: Translator, value: number): string {
	return new Intl.NumberFormat(translator.locale, {
		maximumFractionDigits: 1,
		useGrouping: false,
	}).format(value);
}

/**
 * Tell if a number can show as a count, a size or a duration: finite and not negative. For any
 * other value, each number function gives the text for an unknown value.
 */
function shows(value: number): boolean {
	return Number.isFinite(value) && value >= 0;
}

/**
 * Show a byte count. This is the one size format of the console: decimal megabytes below one
 * gigabyte and decimal gigabytes from one gigabyte, with one decimal at most. A count below
 * 0.1 MB shows as a bound, not as a number. A size and a limit use this same function, so the
 * two always agree. The text implies no storage capacity. A count that rounds to 1000 MB shows as
 * 1 GB. A count that is not finite or is negative shows as unknown.
 */
export function formatBytes(translator: Translator, bytes: number): string {
	if (!shows(bytes)) return translator.t("common.unknown");
	if (bytes < BYTES_FLOOR) return translator.t("common.underTenthMb");
	// 999.95 MB is the first size that one decimal rounds to 1000 MB.
	const giga = bytes >= 999_950_000;
	return translator.t(giga ? "common.gigabytes" : "common.megabytes", {
		value: oneDecimal(translator, bytes / (giga ? 1_000_000_000 : 1_000_000)),
	});
}

/**
 * Show the byte size of one note or file. From 0.1 MB the text is the one of
 * {@link formatBytes}. Below it, where that function gives only a bound, the text is bytes or
 * decimal kilobytes with one decimal at most, because most notes are that small.
 */
export function formatSize(translator: Translator, bytes: number): string {
	if (!shows(bytes)) return translator.t("common.unknown");
	if (bytes >= BYTES_FLOOR) return formatBytes(translator, bytes);
	if (bytes < 1_000) return translator.t("common.bytes", { value: bytes });
	return translator.t("common.kilobytes", {
		// The value never rounds up to the 100 kB where the megabytes start.
		value: oneDecimal(translator, Math.floor(bytes / 100) / 10),
	});
}

/**
 * Show a whole count in full, with the digit groups of the language: `12,345` in English and
 * `12.345` in Spanish. This is the format of each count that the owner can compare or add. A
 * count that is not finite or is negative shows as unknown.
 */
export function formatInteger(translator: Translator, count: number): string {
	if (!shows(count)) return translator.t("common.unknown");
	return new Intl.NumberFormat(translator.locale, {
		maximumFractionDigits: 0,
		// Spanish groups a number of four digits only when asked.
		useGrouping: "always" as unknown as boolean,
	}).format(count);
}

/**
 * Show a count in a short form, for the headline value of a card and for the scale of a chart.
 * A count below one thousand shows in full. From there the text has one decimal at most: `1.2k`
 * in English and `1,2 mil` in Spanish. A count that rounds to one thousand of a unit shows in
 * the next unit, so 999,950 is `1M` and not `1000k`. A count that is not finite or is negative
 * shows as unknown.
 */
export function formatCompact(translator: Translator, count: number): string {
	if (!shows(count)) return translator.t("common.unknown");
	// The formatter selects the unit before it rounds. Round first, so the unit fits the text.
	const unit = 1_000 ** Math.floor(Math.log10(Math.max(count, 1)) / 3);
	const rounded = (Math.round((count / unit) * 10) / 10) * unit;
	const text = new Intl.NumberFormat(translator.locale, {
		notation: "compact",
		maximumFractionDigits: 1,
	}).format(count < 1_000 ? Math.round(count) : rounded);
	// English writes the thousands with a capital K. The console uses the small letter.
	return translator.locale === "en" ? text.replace("K", "k") : text;
}

/**
 * Show a duration in milliseconds. This is the one duration format of the console: whole
 * milliseconds below one second, seconds with one decimal at most below one minute, then the
 * two largest units of minutes and seconds, of hours and minutes, or of days and hours from 24
 * hours. A second part that is zero does not show. A value never rounds up to the next unit. A
 * duration that is not finite or is negative shows as unknown.
 */
export function formatDuration(
	translator: Translator,
	milliseconds: number,
): string {
	if (!shows(milliseconds)) return translator.t("common.unknown");
	const whole = Math.floor(milliseconds);
	if (whole < 1_000)
		return translator.t("common.milliseconds", { value: whole });
	if (whole < 60_000)
		return translator.t("common.seconds", {
			value: oneDecimal(translator, Math.floor(whole / 100) / 10),
		});
	const seconds = Math.floor(whole / 1_000);
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60)
		return seconds % 60 === 0
			? translator.t("common.minutes", { value: minutes })
			: translator.t("common.minutesSeconds", {
					minutes,
					seconds: seconds % 60,
				});
	const hours = Math.floor(minutes / 60);
	if (hours >= 24)
		return hours % 24 === 0
			? translator.t("common.days", { value: Math.floor(hours / 24) })
			: translator.t("common.daysHours", {
					days: Math.floor(hours / 24),
					hours: hours % 24,
				});
	return minutes % 60 === 0
		? translator.t("common.hours", { value: hours })
		: translator.t("common.hoursMinutes", { hours, minutes: minutes % 60 });
}

/**
 * Give the part that `part` is of `whole` as a CSS percentage from `0%` through `100%`, with
 * one decimal at most. It is for the width of a bar. It is not a text for the owner, so it does
 * not follow the language. A whole that is zero, or a value that is not a number, gives `0%`: no
 * share.
 */
export function formatShare(part: number, whole: number): string {
	const ratio = whole > 0 ? part / whole : 0;
	const percent = Math.min(
		100,
		Math.max(0, Number.isFinite(ratio) ? ratio * 100 : 0),
	);
	return `${Number(percent.toFixed(1))}%`;
}

/** Read an instant. `null` for an absent value and for a value that is not a date. */
function instant(value: string | number | null | undefined): Date | null {
	if (value === null || value === undefined) return null;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? null : date;
}

/** Give the IANA name of the time zone of this device now. */
export function deviceTimeZone(): string {
	return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Time zone that the owner selected. `null` for the time zone of the device. */
let ownerZone: string | null = null;

/** Language of the texts that a function makes without a translator, such as a zone name. */
let language: LocaleId = DEFAULT_LOCALE_ID;

/** Clock formatters by time zone name. To make one is slow. */
const CLOCKS = new Map<string, Intl.DateTimeFormat | null>();

/**
 * Give the formatter of the wall clock of one time zone: Gregorian date and 24-hour time in
 * ASCII digits. `null` when this browser does not know the time zone name.
 */
function clockOf(zone: string): Intl.DateTimeFormat | null {
	let clock = CLOCKS.get(zone);
	if (clock === undefined) {
		try {
			clock = new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
				timeZone: zone,
				year: "numeric",
				month: "2-digit",
				day: "2-digit",
				hour: "2-digit",
				minute: "2-digit",
				second: "2-digit",
				hourCycle: "h23",
			});
		} catch {
			clock = null;
		}
		CLOCKS.set(zone, clock);
	}
	return clock;
}

/**
 * Set the time zone and the language of each later format. `timeZone` is an IANA name, or `null`
 * for the time zone of the device. A name that this browser does not know counts as `null`, and
 * no text makes the call throw. Each format reads the time zone of the device again, so a device
 * that moves to another zone shows the new one. The preferences store is the one caller in the
 * application, and it calls before the screens render.
 */
export function setFormatPreferences(next: {
	readonly timeZone: string | null;
	readonly locale: LocaleId;
}): void {
	ownerZone =
		next.timeZone !== null && clockOf(next.timeZone) ? next.timeZone : null;
	language = next.locale;
}

/** Tell if this browser knows a time zone name. It never throws, whatever the text. */
export function knowsTimeZone(zone: string): boolean {
	return clockOf(zone) !== null;
}

/** Time zone names that mean UTC as the choice of the owner. */
const UTC_ZONES: readonly string[] = ["UTC", "Etc/UTC"];

/** The wall clock of an instant in one time zone. */
interface WallClock {
	/** Date as `YYYY-MM-DD`. */
	readonly date: string;
	/** Time as `HH:mm`, on a 24-hour clock. */
	readonly time: string;
	/** Minutes that the time zone is ahead of UTC at the instant. */
	readonly offset: number;
}

/** Read the wall clock of `date` in `zone`. `null` when the browser does not know the zone. */
function wallClock(date: Date, zone: string): WallClock | null {
	const clock = clockOf(zone);
	if (!clock) return null;
	const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
	for (const part of clock.formatToParts(date)) parts[part.type] = part.value;
	const { year = "", month = "", day = "", hour = "", minute = "" } = parts;
	const local = Date.UTC(
		Number(year),
		Number(month) - 1,
		Number(day),
		Number(hour),
		Number(minute),
		Number(parts.second),
	);
	return {
		date: `${year}-${month}-${day}`,
		time: `${hour}:${minute}`,
		offset: Math.round((local - date.getTime()) / 60_000),
	};
}

/** Read the wall clock of `date` in the time zone of the owner, else of the device, else UTC. */
function ownerClock(date: Date): WallClock {
	return (
		wallClock(date, ownerZone ?? deviceTimeZone()) ?? {
			date: date.toISOString().slice(0, 10),
			time: date.toISOString().slice(11, 16),
			offset: 0,
		}
	);
}

/**
 * Show an instant as `YYYY-MM-DD HH:mm` in the time zone of the owner. The text has no time zone
 * name: {@link formatZoneMark} gives the name, and a screen shows it one time. The exception is
 * the owner who selected UTC: the text then ends with `UTC`, as before the owner could select a
 * time zone. An absent or bad instant shows as unknown.
 */
export function formatDateTime(
	translator: Translator,
	value: string | number | null | undefined,
): string {
	const date = instant(value);
	if (!date) return translator.t("common.unknown");
	const clock = ownerClock(date);
	const text = `${clock.date} ${clock.time}`;
	return ownerZone !== null && UTC_ZONES.includes(ownerZone)
		? translator.t("common.utc", { value: text })
		: text;
}

/**
 * Show an instant as `HH:mm` in the time zone of the owner, without a time zone name. An absent
 * or bad instant shows as unknown.
 */
export function formatTime(
	translator: Translator,
	value: string | number | null | undefined,
): string {
	const date = instant(value);
	return date ? ownerClock(date).time : translator.t("common.unknown");
}

/**
 * Give the short name of the time zone of the owner at an instant, such as `GMT-5`, `CEST` or
 * `UTC`, for the one place of a screen that names the time zone. `null` when the times need no
 * name: the owner selected no time zone, or selected the time zone of this device. The owner who
 * selected UTC always gets the name. `at` is in milliseconds since the epoch.
 */
export function formatZoneMark(at: number = Date.now()): string | null {
	if (ownerZone === null) return null;
	if (ownerZone === deviceTimeZone() && !UTC_ZONES.includes(ownerZone))
		return null;
	try {
		const parts = new Intl.DateTimeFormat(language, {
			timeZone: ownerZone,
			timeZoneName: "short",
		}).formatToParts(at);
		return (
			parts.find((part) => part.type === "timeZoneName")?.value ?? ownerZone
		);
	} catch {
		return ownerZone;
	}
}

/**
 * Give the distance of a time zone from UTC at an instant, as `UTC-5`, `UTC+5:30` or `UTC+0`.
 * `null` when this browser does not know the time zone name. `at` is in milliseconds since the
 * epoch.
 */
export function zoneOffset(zone: string, at: number): string | null {
	const clock = wallClock(new Date(at), zone);
	if (!clock) return null;
	const minutes = Math.abs(clock.offset);
	const rest = minutes % 60;
	return `UTC${clock.offset < 0 ? "-" : "+"}${Math.floor(minutes / 60)}${
		rest ? `:${String(rest).padStart(2, "0")}` : ""
	}`;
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
 * below one minute shows as "now". From 24 hours, the count of days is the distance between the
 * two calendar dates in the time zone of the owner, so "yesterday" is the date before today
 * also on a day of 23 or 25 hours. Two instants of one date that are 24 hours apart show as
 * hours. An absent or bad instant shows as unknown. `now` is in milliseconds since the epoch.
 * `style` selects the unit names: `long` gives "2 minutes ago", `short` gives "2 min. ago".
 * The short form shortens the minutes and the hours only, because the short Spanish names of
 * the other units are one letter. It is for the age of a past event, so it shows an instant
 * after `now` as "now": a clock that is not exact must not put a past event in the future.
 */
export function formatAge(
	translator: Translator,
	value: string | number | null | undefined,
	now: number = Date.now(),
	style: "long" | "short" = "long",
): string {
	const date = instant(value);
	if (!date) return translator.t("common.unknown");
	const seconds = (date.getTime() - now) / 1_000;
	const unit =
		style === "short" && seconds > 0
			? undefined
			: AGE_UNITS.find(([, size]) => Math.abs(seconds) >= size);
	const format = new Intl.RelativeTimeFormat(translator.locale, {
		numeric: "auto",
		style: unit?.[0] === "hour" || unit?.[0] === "minute" ? style : "long",
	});
	if (!unit) return format.format(0, "second");
	if (unit[0] !== "day")
		return format.format(Math.trunc(seconds / unit[1]), unit[0]);
	// "Yesterday" is a calendar day of the owner, and a day with a clock change has 23 or 25
	// hours. So the day count is the distance between the two local dates.
	const days = Math.round(
		(Date.parse(ownerClock(date).date) -
			Date.parse(ownerClock(new Date(now)).date)) /
			86_400_000,
	);
	return days === 0
		? format.format(Math.trunc(seconds / 3_600), "hour")
		: format.format(days, "day");
}

/**
 * Give the UTC date of an instant as `2026-01-15`. A measured day is a UTC day, so this date
 * does not follow the time zone of the owner. The text that holds it says UTC. `at` is in
 * milliseconds since the epoch and must be a valid instant.
 */
export function formatUtcDay(at: number): string {
	return new Date(at).toISOString().slice(0, 10);
}

/**
 * Give the UTC time of an instant as `00:01`, for a time in a measured UTC day. The text that
 * holds it says UTC. `at` is in milliseconds since the epoch and must be a valid instant.
 */
export function formatUtcTime(at: number): string {
	return new Date(at).toISOString().slice(11, 16);
}

/**
 * Give the ISO 8601 text of an instant in UTC, for the `datetime` attribute of a `time` element.
 * A program reads it, so it does not follow the time zone of the owner. `undefined` for a bad
 * instant.
 */
export function isoInstant(
	value: string | number | null | undefined,
): string | undefined {
	return instant(value)?.toISOString();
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

/** The time zone of the hour labels and of the day bins of the charts. */
export interface ChartTimeZone {
	/** IANA name that this browser knows, so {@link formatHour} does not throw for it. */
	readonly name: string;
	/** True for the time zone that the owner saved. False for the time zone of the device. */
	readonly saved: boolean;
}

/**
 * Give the time zone of the charts: the one that the owner saved, else the one of the device
 * now. The name of the device time zone is explicit, so a device that moves to another zone
 * gets new labels and new day bins.
 */
export function chartTimeZone(): ChartTimeZone {
	return { name: ownerZone ?? deviceTimeZone(), saved: ownerZone !== null };
}

/** Texts of one hour of a chart, in one time zone. */
export interface HourLabel {
	/** Time of day on a 24-hour clock, as `HH:mm`. */
	readonly time: string;
	/** Day and short month, in the order of the language: `Jan 15` or `15 ene`. */
	readonly day: string;
	/** Day and time, for a value readout. */
	readonly full: string;
}

/** Formatters of {@link formatHour} by language and time zone. To make one is slow. */
const HOUR_FORMATS = new Map<
	string,
	{ clock: Intl.DateTimeFormat; day: Intl.DateTimeFormat }
>();

/**
 * Give the label texts of the hour that starts at `value`, a Unix time in milliseconds. This is
 * the only function that makes an hour label. Its caller gets the time zone from
 * {@link chartTimeZone}.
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
	return { time, day, full: `${day}, ${time}` };
}
