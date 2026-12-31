import {
	formatAge,
	formatBytes,
	formatCompact,
	formatCount,
	formatHour,
	formatLatency,
	formatLimit,
	formatSize,
	formatSpan,
	formatUtcDateTime,
	formatUtcTime,
	isoInstant,
} from "@console/format";
import { createTranslator } from "@console/i18n";
import { describe, expect, it } from "vitest";

const en = createTranslator("en");
const es = createTranslator("es");

describe("console formats", () => {
	it("shows small byte counts as a bound and larger counts as decimal megabytes", () => {
		expect(formatBytes(en, 99_999)).toBe("under 0.1 MB");
		expect(formatBytes(en, 100_000)).toBe("0.1 MB");
		expect(formatBytes(en, 1_234_567_890)).toBe("1234.6 MB");
		expect(formatBytes(es, 2_500_000)).toBe("2,5 MB");
		expect(formatBytes(es, 5)).toBe("menos de 0,1 MB");
	});

	it("shows the size of a note in bytes, kilobytes or megabytes", () => {
		expect(formatSize(en, 0)).toBe("0 B");
		expect(formatSize(en, 999)).toBe("999 B");
		expect(formatSize(en, 1_000)).toBe("1 kB");
		expect(formatSize(en, 2_048)).toBe("2 kB");
		expect(formatSize(es, 262_144)).toBe("262,1 kB");
		expect(formatSize(en, 1_500_000)).toBe("1.5 MB");
	});

	it("shortens counts from one thousand", () => {
		expect(formatCount(999)).toBe("999");
		expect(formatCount(1_000)).toBe("1k");
		expect(formatCount(1_240)).toBe("1.2k");
	});

	it("shows instants in UTC and names an instant that it cannot read", () => {
		expect(formatUtcDateTime(en, Date.UTC(2026, 0, 2, 3, 4))).toBe(
			"2026-01-02 03:04 UTC",
		);
		expect(formatUtcDateTime(en, "2026-01-02T03:04:05.000Z")).toBe(
			"2026-01-02 03:04 UTC",
		);
		expect(formatUtcDateTime(en, null)).toBe("Unknown");
		expect(formatUtcDateTime(es, "not a date")).toBe("Desconocido");
		expect(formatUtcTime(en, Date.UTC(2026, 0, 2, 3, 4))).toBe("03:04");
		expect(formatUtcTime(es, undefined)).toBe("Desconocido");
	});

	it("shows the hour of a chart in the time zone that the caller gives", () => {
		const instant = Date.UTC(2026, 0, 15, 3);
		expect(formatHour(en, instant, "UTC")).toEqual({
			time: "03:00",
			day: "Jan 15",
			full: "Jan 15, 03:00",
			hour: 3,
		});
		// Five hours behind UTC, the same instant is in the evening of the day before.
		expect(formatHour(en, instant, "America/Bogota")).toEqual({
			time: "22:00",
			day: "Jan 14",
			full: "Jan 14, 22:00",
			hour: 22,
		});
		expect(formatHour(es, instant, "UTC")).toEqual({
			time: "03:00",
			day: "15 ene",
			full: "15 ene, 03:00",
			hour: 3,
		});
		// Midnight is hour 0 of the new day, never hour 24.
		expect(formatHour(en, Date.UTC(2026, 0, 15), "UTC")).toMatchObject({
			time: "00:00",
			hour: 0,
		});
		// A zone with a half-hour offset keeps its minutes.
		expect(formatHour(en, instant, "Asia/Kolkata").time).toBe("08:30");
	});

	it("uses the time zone of the device when the caller gives none", () => {
		const instant = Date.UTC(2026, 0, 15, 3);
		const device = new Intl.DateTimeFormat().resolvedOptions().timeZone;
		expect(formatHour(en, instant, undefined)).toEqual(
			formatHour(en, instant, device),
		);
	});

	it("shows a latency in milliseconds, and in seconds from one second", () => {
		expect(formatLatency(en, 0)).toBe("0 ms");
		expect(formatLatency(en, 64)).toBe("64 ms");
		expect(formatLatency(en, 999)).toBe("999 ms");
		expect(formatLatency(en, 1_000)).toBe("1 s");
		expect(formatLatency(en, 2_500)).toBe("2.5 s");
		expect(formatLatency(es, 2_500)).toBe("2,5 s");
		expect(formatLatency(en, 30_000)).toBe("30 s");
	});

	it("selects the plural form of the language and fills the count", () => {
		expect(en.plural("records.selected", 1)).toBe("1 memory selected");
		expect(en.plural("records.selected", 3)).toBe("3 memories selected");
		expect(es.plural("records.selected", 1)).toBe("1 recuerdo seleccionado");
		expect(en.t("clients.revoke.title", { name: "{count}" })).toBe(
			"Revoke {count}?",
		);
	});

	it("shows an instant as its distance from now, in the language of the console", () => {
		const now = Date.UTC(2026, 0, 15, 12, 0, 0);
		const minute = 60_000;
		const day = 86_400_000;
		expect(formatAge(en, now - 20 * day, now)).toBe("20 days ago");
		expect(formatAge(en, now + 14 * minute, now)).toBe("in 14 minutes");
		expect(formatAge(en, now - 3 * 3_600_000, now)).toBe("3 hours ago");
		expect(formatAge(en, now - 45 * day, now)).toBe("last month");
		expect(formatAge(en, now - 800 * day, now)).toBe("2 years ago");
		expect(formatAge(es, now - 20 * day, now)).toBe("hace 20 días");
		expect(formatAge(es, now + 14 * minute, now)).toBe("dentro de 14 minutos");
		// The unit is the largest one with a whole part, so 59 minutes is not one hour.
		expect(formatAge(en, now - 59 * minute, now)).toBe("59 minutes ago");
		expect(formatAge(en, new Date(now - 2 * day).toISOString(), now)).toBe(
			"2 days ago",
		);
	});

	it("shows a distance below one minute as now, and a bad instant as unknown", () => {
		const now = Date.UTC(2026, 0, 15, 12, 0, 0);
		expect(formatAge(en, now - 59_000, now)).toBe("now");
		expect(formatAge(en, now + 30_000, now)).toBe("now");
		expect(formatAge(es, now, now)).toBe("ahora");
		expect(formatAge(en, null, now)).toBe("Unknown");
		expect(formatAge(es, "not a date", now)).toBe("Desconocido");
		expect(isoInstant(now)).toBe("2026-01-15T12:00:00.000Z");
		expect(isoInstant(undefined)).toBeUndefined();
	});
});

describe("numbers in the language of the console", () => {
	it("shows a count in full below one thousand, then in the short form of the language", () => {
		expect(formatCompact(en, 999)).toBe("999");
		expect(formatCompact(en, 1_240)).toBe("1.2K");
		expect(formatCompact(en, 2_000)).toBe("2K");
		// Spanish has the decimal comma and its own word for thousands.
		expect(formatCompact(es, 1_240)).toBe("1,2\u00a0mil");
		expect(formatCompact(es, 2_000)).toBe("2\u00a0mil");
		expect(formatCompact(es, 290)).toBe("290");
	});

	it("shows a span of two durations with one unit", () => {
		// From ten seconds, tenths of a second say nothing.
		expect(formatSpan(en, 4_900, 30_200)).toBe("5–30 s");
		expect(formatSpan(en, 1_200, 4_900)).toBe("1.2–4.9 s");
		expect(formatSpan(es, 1_200, 4_900)).toBe("1,2–4,9 s");
		expect(formatSpan(en, 40, 800)).toBe("40–800 ms");
		// Two ends with the same text show one time.
		expect(formatSpan(en, 30_100, 30_300)).toBe("30 s");
	});

	it("shows a byte limit in gigabytes from one gigabyte, without a decimal that is zero", () => {
		expect(formatLimit(en, 2_000_000_000)).toBe("2 GB");
		expect(formatLimit(es, 1_500_000_000)).toBe("1,5 GB");
		expect(formatLimit(en, 500_000_000)).toBe("500.0 MB");
	});
});
