import {
	chartTimeZone,
	deviceTimeZone,
	formatAge,
	formatBytes,
	formatCompact,
	formatDateTime,
	formatDuration,
	formatHour,
	formatInteger,
	formatShare,
	formatSize,
	formatSpan,
	formatTime,
	formatUtcDay,
	formatUtcTime,
	formatZoneMark,
	isoInstant,
	knowsTimeZone,
	setFormatPreferences,
	zoneOffset,
} from "@console/format";
import { createTranslator } from "@console/i18n";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const en = createTranslator("en");
const es = createTranslator("es");

describe("console formats", () => {
	it("shows small byte counts as a bound and larger counts as decimal megabytes", () => {
		expect(formatBytes(en, 99_999)).toBe("less than 0.1 MB");
		expect(formatBytes(en, 100_000)).toBe("0.1 MB");
		expect(formatBytes(en, 999_949_999)).toBe("999.9 MB");
		// One decimal at most: a zero decimal does not show.
		expect(formatBytes(en, 12_000_000)).toBe("12 MB");
		expect(formatBytes(es, 500_000_000)).toBe("500 MB");
		// From one gigabyte the unit is gigabytes, with one decimal at most.
		expect(formatBytes(en, 1_000_000_000)).toBe("1 GB");
		expect(formatBytes(en, 1_234_567_890)).toBe("1.2 GB");
		expect(formatBytes(en, 4_060_000_000)).toBe("4.1 GB");
		expect(formatBytes(es, 4_060_000_000)).toBe("4,1 GB");
		expect(formatBytes(en, 2_000_000_000_000)).toBe("2000 GB");
		expect(formatBytes(es, 2_500_000)).toBe("2,5 MB");
		expect(formatBytes(es, 5)).toBe("menos de 0,1 MB");
	});

	it("shows each duration with one function: milliseconds, seconds, then the two largest units", () => {
		expect(formatDuration(en, 0)).toBe("0 ms");
		expect(formatDuration(en, 64)).toBe("64 ms");
		expect(formatDuration(en, 999)).toBe("999 ms");
		expect(formatDuration(en, 1_000)).toBe("1 s");
		expect(formatDuration(en, 2_500)).toBe("2.5 s");
		expect(formatDuration(es, 2_500)).toBe("2,5 s");
		expect(formatDuration(en, 30_000)).toBe("30 s");
		// A part of a second never rounds up to the next unit.
		expect(formatDuration(en, 59_999)).toBe("59.9 s");
		expect(formatDuration(en, 60_000)).toBe("1 min");
		expect(formatDuration(es, 65_000)).toBe("1 min 5 s");
		expect(formatDuration(en, 3_599_000)).toBe("59 min 59 s");
		expect(formatDuration(en, 2 * 3_600_000)).toBe("2 h");
		expect(formatDuration(en, 6 * 3_600_000 + 61_000)).toBe("6 h 1 min");
		// A clock difference between the browser and the service must not show a negative time.
		expect(formatDuration(en, -5_000)).toBe("Unknown");
	});

	it("shows the size of one note below 0.1 MB in bytes or kilobytes, then as each other size", () => {
		expect(formatSize(en, 0)).toBe("0 B");
		expect(formatSize(en, 999)).toBe("999 B");
		expect(formatSize(en, 1_000)).toBe("1 kB");
		expect(formatSize(en, 2_048)).toBe("2 kB");
		expect(formatSize(es, 99_940)).toBe("99,9 kB");
		// From 0.1 MB, the text is the one of formatBytes.
		expect(formatSize(es, 262_144)).toBe("0,3 MB");
		expect(formatSize(en, 1_500_000)).toBe("1.5 MB");
		expect(formatSize(en, 1_500_000_000)).toBe("1.5 GB");
	});

	it("shows instants in UTC with the name when the owner selected UTC", () => {
		setFormatPreferences({ timeZone: "UTC", locale: "en" });
		expect(formatDateTime(en, Date.UTC(2026, 0, 2, 3, 4))).toBe(
			"2026-01-02 03:04 UTC",
		);
		expect(formatDateTime(en, "2026-01-02T03:04:59.000Z")).toBe(
			"2026-01-02 03:04 UTC",
		);
		expect(formatDateTime(en, null)).toBe("Unknown");
		expect(formatDateTime(es, "not a date")).toBe("Desconocido");
		expect(formatTime(en, Date.UTC(2026, 0, 2, 3, 4))).toBe("03:04");
		expect(formatTime(es, undefined)).toBe("Desconocido");
		expect(formatZoneMark(Date.UTC(2026, 0, 2))).toBe("UTC");
	});

	it("shows instants in a time zone with a 30-minute offset, without a name on each value", () => {
		setFormatPreferences({ timeZone: "Asia/Kolkata", locale: "en" });
		expect(formatDateTime(en, Date.UTC(2026, 0, 2, 3, 4))).toBe(
			"2026-01-02 08:34",
		);
		// The day changes with the time zone.
		expect(formatDateTime(en, Date.UTC(2026, 0, 2, 20, 0))).toBe(
			"2026-01-03 01:30",
		);
		expect(formatTime(en, Date.UTC(2026, 0, 2, 3, 4))).toBe("08:34");
		expect(zoneOffset("Asia/Kolkata", Date.UTC(2026, 0, 2))).toBe("UTC+5:30");
		expect(zoneOffset("Asia/Kathmandu", Date.UTC(2026, 0, 2))).toBe("UTC+5:45");
		expect(zoneOffset("UTC", Date.UTC(2026, 0, 2))).toBe("UTC+0");
	});

	it("shows the day and the time of a measured UTC day in UTC for each owner time zone", () => {
		// A measured day is a UTC day, so its date and its recorded times do not follow the owner.
		setFormatPreferences({ timeZone: "Asia/Kolkata", locale: "es" });
		expect(formatUtcDay(Date.UTC(2026, 0, 2, 23, 59))).toBe("2026-01-02");
		expect(formatUtcTime(Date.UTC(2026, 0, 2, 23, 59))).toBe("23:59");
		expect(formatUtcTime(Date.UTC(2026, 0, 2, 0, 1, 59))).toBe("00:01");
	});

	it("follows a daylight saving change of the time zone", () => {
		setFormatPreferences({ timeZone: "America/New_York", locale: "en" });
		// In 2026 the clocks of New York go from 01:59 to 03:00 on March 8.
		const before = Date.UTC(2026, 2, 8, 6, 59);
		const after = Date.UTC(2026, 2, 8, 7, 0);
		expect(formatDateTime(en, before)).toBe("2026-03-08 01:59");
		expect(formatDateTime(en, after)).toBe("2026-03-08 03:00");
		expect(zoneOffset("America/New_York", before)).toBe("UTC-5");
		expect(zoneOffset("America/New_York", after)).toBe("UTC-4");
		// And back from 01:59 to 01:00 on November 1.
		expect(formatTime(en, Date.UTC(2026, 10, 1, 5, 59))).toBe("01:59");
		expect(formatTime(en, Date.UTC(2026, 10, 1, 6, 0))).toBe("01:00");
	});

	describe("ages across a clock change", () => {
		afterEach(() => setFormatPreferences({ timeZone: null, locale: "en" }));
		const hour = 3_600_000;

		it("counts calendar days on a 25-hour day", () => {
			setFormatPreferences({ timeZone: "America/New_York", locale: "en" });
			// November 1, 2026 has 25 hours in New York. 23:45 that day is 04:45 UTC on the 2nd.
			const now = Date.UTC(2026, 10, 2, 4, 45);
			// 00:15 of the same local date, 24.5 hours before.
			expect(formatDateTime(en, now - 24.5 * hour)).toBe("2026-11-01 00:15");
			expect(formatAge(en, now - 24.5 * hour, now)).toBe("24 hours ago");
			// 23:45 of the date before, 25 hours before.
			expect(formatAge(en, now - 25 * hour, now)).toBe("yesterday");
			expect(formatAge(es, now - 25 * hour, now)).toBe("ayer");
		});

		it("gives the age with short unit names on request", () => {
			setFormatPreferences({ timeZone: null, locale: "en" });
			const now = Date.UTC(2026, 0, 15, 12, 0);
			expect(formatAge(en, now - 2 * 60_000, now, "short")).toBe("2 min. ago");
			expect(formatAge(es, now - 2 * 60_000, now, "short")).toBe("hace 2 min");
			expect(formatAge(en, now - 2 * 60_000, now)).toBe("2 minutes ago");
		});

		it("shortens only the minutes and the hours in the short form, in each language", () => {
			setFormatPreferences({ timeZone: "UTC", locale: "en" });
			const now = Date.UTC(2026, 0, 15, 12, 0);
			const day = 24 * hour;
			/** The short ages of one language, from one minute to two years. */
			const ages = (translator: typeof en) =>
				[
					60_000,
					4 * 60_000,
					hour,
					5 * hour,
					day,
					3 * day,
					31 * day,
					335 * day,
					366 * day,
					800 * day,
				].map((distance) =>
					formatAge(translator, now - distance, now, "short"),
				);
			expect(ages(en)).toEqual([
				"1 min. ago",
				"4 min. ago",
				"1 hr. ago",
				"5 hr. ago",
				"yesterday",
				"3 days ago",
				"last month",
				"11 months ago",
				"last year",
				"2 years ago",
			]);
			// The short Spanish form of a month is "m" and of a year is "a". These show in full.
			expect(ages(es)).toEqual([
				"hace 1 min",
				"hace 4 min",
				"hace 1 h",
				"hace 5 h",
				"ayer",
				"hace 3 días",
				"el mes pasado",
				"hace 11 meses",
				"el año pasado",
				"hace 2 años",
			]);
		});

		it("shows a time after now as now in the short form", () => {
			setFormatPreferences({ timeZone: "UTC", locale: "en" });
			const now = Date.UTC(2026, 0, 15, 12, 0);
			// The clock of a device can be before the clock of the service.
			expect(formatAge(en, now + 4 * 60_000, now, "short")).toBe("now");
			expect(formatAge(es, now + 4 * 60_000, now, "short")).toBe("ahora");
			expect(formatAge(es, now + 3 * 24 * hour, now, "short")).toBe("ahora");
			// The long form keeps the direction.
			expect(formatAge(en, now + 4 * 60_000, now)).toBe("in 4 minutes");
		});

		it("counts calendar days on a 23-hour day", () => {
			setFormatPreferences({ timeZone: "America/New_York", locale: "en" });
			// March 8, 2026 has 23 hours in New York. 00:30 on the 9th is 04:30 UTC.
			const now = Date.UTC(2026, 2, 9, 4, 30);
			// 23 hours before is 00:30 of the 8th: the date before, and less than 24 hours.
			expect(formatAge(en, now - 23 * hour, now)).toBe("23 hours ago");
			// 24 hours before is 23:30 of the 7th: two dates before.
			expect(formatDateTime(en, now - 24 * hour)).toBe("2026-03-07 23:30");
			expect(formatAge(en, now - 24 * hour, now)).toBe("2 days ago");
			expect(formatAge(en, now + 30 * hour, now)).toBe("tomorrow");
		});

		it("uses the dates of a zone with a 30-minute offset", () => {
			setFormatPreferences({ timeZone: "Asia/Kolkata", locale: "en" });
			// 20:00 UTC on January 2 is 01:30 on January 3 in India.
			const now = Date.UTC(2026, 0, 2, 20, 0);
			// 25 hours before is 00:30 on January 2 in India: yesterday.
			expect(formatAge(en, now - 25 * hour, now)).toBe("yesterday");
			// 26 hours before is 23:30 on January 1 in India: two dates before.
			expect(formatAge(en, now - 26 * hour, now)).toBe("2 days ago");
			setFormatPreferences({ timeZone: "UTC", locale: "en" });
			expect(formatAge(en, now - 26 * hour, now)).toBe("yesterday");
		});
	});

	describe("with the time zone of the device", () => {
		const earlier = process.env.TZ;
		beforeEach(() => {
			process.env.TZ = "America/Bogota";
		});
		afterEach(() => {
			if (earlier === undefined) delete process.env.TZ;
			else process.env.TZ = earlier;
			setFormatPreferences({ timeZone: null, locale: "en" });
		});

		it("shows instants in the time zone of the device, without a name", () => {
			setFormatPreferences({ timeZone: null, locale: "en" });
			expect(deviceTimeZone()).toBe("America/Bogota");
			expect(formatDateTime(en, Date.UTC(2026, 0, 2, 3, 4))).toBe(
				"2026-01-01 22:04",
			);
			expect(formatTime(en, Date.UTC(2026, 0, 2, 3, 4))).toBe("22:04");
			expect(formatZoneMark(Date.UTC(2026, 0, 2))).toBeNull();
		});

		it("names the time zone one time only when it is not the time zone of the device", () => {
			setFormatPreferences({ timeZone: "America/Bogota", locale: "en" });
			expect(formatZoneMark(Date.UTC(2026, 0, 2))).toBeNull();
			setFormatPreferences({ timeZone: "Asia/Kolkata", locale: "en" });
			expect(formatZoneMark(Date.UTC(2026, 0, 2))).toBe("GMT+5:30");
			setFormatPreferences({ timeZone: "Asia/Kolkata", locale: "es" });
			expect(formatZoneMark(Date.UTC(2026, 6, 2))).toBe("GMT+5:30");
		});

		it("follows a new time zone of the device without a new call of the store", () => {
			setFormatPreferences({ timeZone: null, locale: "en" });
			expect(formatTime(en, Date.UTC(2026, 0, 2, 3, 4))).toBe("22:04");
			process.env.TZ = "Asia/Kolkata";
			expect(formatTime(en, Date.UTC(2026, 0, 2, 3, 4))).toBe("08:34");
			expect(formatDateTime(en, Date.UTC(2026, 0, 2, 20, 0))).toBe(
				"2026-01-03 01:30",
			);
		});

		it("gives the charts the saved time zone, else the one of the device now", () => {
			setFormatPreferences({ timeZone: null, locale: "en" });
			expect(chartTimeZone()).toEqual({ name: "America/Bogota", saved: false });
			process.env.TZ = "Europe/Madrid";
			expect(chartTimeZone()).toEqual({ name: "Europe/Madrid", saved: false });
			setFormatPreferences({ timeZone: "Asia/Tokyo", locale: "en" });
			expect(chartTimeZone()).toEqual({ name: "Asia/Tokyo", saved: true });
			setFormatPreferences({ timeZone: "Mars/Olympus_Mons", locale: "en" });
			expect(chartTimeZone()).toEqual({ name: "Europe/Madrid", saved: false });
		});

		it("throws for no stored text, and says which names the browser knows", () => {
			for (const text of [
				"",
				" ",
				"Mars/Olympus_Mons",
				"America/",
				"a".repeat(300),
				"UTC\u0000",
				"Etc/GMT+99",
			]) {
				expect(knowsTimeZone(text), text).toBe(false);
				expect(() =>
					setFormatPreferences({ timeZone: text, locale: "en" }),
				).not.toThrow();
				expect(formatDateTime(en, Date.UTC(2026, 0, 2, 3, 4))).toBe(
					"2026-01-01 22:04",
				);
				expect(formatZoneMark(0)).toBeNull();
				expect(zoneOffset(text, 0)).toBeNull();
			}
			expect(knowsTimeZone("Asia/Kolkata")).toBe(true);
		});

		it("uses the time zone of the device for a name that the browser does not know", () => {
			setFormatPreferences({ timeZone: "Mars/Olympus_Mons", locale: "en" });
			expect(formatDateTime(en, Date.UTC(2026, 0, 2, 3, 4))).toBe(
				"2026-01-01 22:04",
			);
			expect(formatZoneMark(Date.UTC(2026, 0, 2))).toBeNull();
			expect(zoneOffset("Mars/Olympus_Mons", Date.UTC(2026, 0, 2))).toBeNull();
		});
	});

	it("shows the hour of a chart in the time zone that the caller gives", () => {
		const instant = Date.UTC(2026, 0, 15, 3);
		expect(formatHour(en, instant, "UTC")).toEqual({
			time: "03:00",
			day: "Jan 15",
			full: "Jan 15, 03:00",
		});
		// Five hours behind UTC, the same instant is in the evening of the day before.
		expect(formatHour(en, instant, "America/Bogota")).toEqual({
			time: "22:00",
			day: "Jan 14",
			full: "Jan 14, 22:00",
		});
		expect(formatHour(es, instant, "UTC")).toEqual({
			time: "03:00",
			day: "15 ene",
			full: "15 ene, 03:00",
		});
		// Midnight is hour 0 of the new day, never hour 24.
		expect(formatHour(en, Date.UTC(2026, 0, 15), "UTC")).toMatchObject({
			time: "00:00",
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

	it("selects the plural form of the language and fills the count", () => {
		expect(en.plural("records.selected", 1)).toBe("1 memory selected");
		expect(en.plural("records.selected", 3)).toBe("3 memories selected");
		expect(es.plural("records.selected", 1)).toBe("1 recuerdo seleccionado");
		expect(en.t("clients.revoke.title", { name: "{count}" })).toBe(
			"Remove the access of {count}?",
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
		expect(formatCompact(en, 1_240)).toBe("1.2k");
		expect(formatCompact(en, 2_000)).toBe("2k");
		expect(formatCompact(en, 1_500_000)).toBe("1.5M");
		// Spanish has the decimal comma and its own word for thousands.
		expect(formatCompact(es, 1_240)).toBe("1,2\u00a0mil");
		expect(formatCompact(es, 2_000)).toBe("2\u00a0mil");
		expect(formatCompact(es, 290)).toBe("290");
	});

	it("shows a count that rounds to one thousand of a unit in the next unit", () => {
		/** Give the short form of each count on the two sides of a unit boundary. */
		const shown = (translator: typeof en) =>
			[999, 1_000, 999_949, 999_950, 1_000_000].map((count) =>
				formatCompact(translator, count),
			);
		expect(shown(en)).toEqual(["999", "1k", "999.9k", "1M", "1M"]);
		expect(shown(es)).toEqual([
			"999",
			"1\u00a0mil",
			"999,9\u00a0mil",
			"1\u00a0M",
			"1\u00a0M",
		]);
		expect(formatCompact(en, 999_949_999)).toBe("999.9M");
		expect(formatCompact(en, 999_950_000)).toBe("1B");
	});

	it("shows an exact count in full, with the digit groups of the language", () => {
		expect(formatInteger(en, 12_345)).toBe("12,345");
		expect(formatInteger(es, 12_345)).toBe("12.345");
		// Spanish groups a number of four digits too, so 1.250 is not read as a decimal of English.
		expect(formatInteger(es, 1_250)).toBe("1.250");
		expect(formatInteger(en, 0)).toBe("0");
		expect(formatInteger(en, 999)).toBe("999");
	});

	it("shows a size that rounds to 1000 MB as 1 GB", () => {
		expect(formatBytes(en, 999_949_999)).toBe("999.9 MB");
		expect(formatBytes(en, 999_950_000)).toBe("1 GB");
		expect(formatBytes(en, 1_000_000_000)).toBe("1 GB");
		expect(formatBytes(es, 999_950_000)).toBe("1 GB");
	});

	it("shows days from 24 hours", () => {
		expect(formatDuration(en, 23 * 3_600_000 + 59 * 60_000)).toBe(
			"23 h 59 min",
		);
		expect(formatDuration(en, 24 * 3_600_000)).toBe("1 d");
		expect(formatDuration(en, 72 * 3_600_000)).toBe("3 d");
		expect(formatDuration(es, 77 * 3_600_000 + 20 * 60_000)).toBe("3 d 5 h");
	});

	it("shows the text for an unknown value for a number that is not finite or is negative", () => {
		for (const value of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
			expect(formatCompact(en, value)).toBe("Unknown");
			expect(formatInteger(en, value)).toBe("Unknown");
			expect(formatBytes(en, value)).toBe("Unknown");
			expect(formatSize(en, value)).toBe("Unknown");
			expect(formatDuration(es, value)).toBe("Desconocido");
		}
	});

	it("gives no share for a whole of zero or for a value that is not a number", () => {
		expect(formatShare(5, 0)).toBe("0%");
		expect(formatShare(0, 0)).toBe("0%");
		expect(formatShare(Number.NaN, 4)).toBe("0%");
		expect(formatShare(1, Number.POSITIVE_INFINITY)).toBe("0%");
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

	it("gives a part of a whole as a CSS percentage from 0 through 100", () => {
		expect(formatShare(1, 4)).toBe("25%");
		expect(formatShare(1, 3)).toBe("33.3%");
		expect(formatShare(5, 4)).toBe("100%");
		expect(formatShare(-1, 4)).toBe("0%");
	});

	it("has one function for each kind of number", async () => {
		const names = Object.keys(await import("@console/format"));
		// A second function for a count, a size, a duration or a date gives two formats.
		for (const gone of [
			"formatCount",
			"formatWhole",
			"formatStorage",
			"formatLimit",
			"formatLatency",
			"formatElapsed",
			"formatUtcDateTime",
		])
			expect(names).not.toContain(gone);
	});
});
