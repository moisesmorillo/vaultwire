import {
	formatAge,
	formatBytes,
	formatCount,
	formatSize,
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
