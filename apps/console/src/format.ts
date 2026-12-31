/**
 * Formats of the values that the console shows: byte counts, counts and UTC instants. They match
 * the formats of the retired server-rendered pages.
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
