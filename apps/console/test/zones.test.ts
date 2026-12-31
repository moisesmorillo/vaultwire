import {
	findZones,
	listPlace,
	searchText,
	UTC,
	type ZoneGroup,
	zoneGroups,
	zoneOption,
} from "@console/zones";
import { describe, expect, it } from "vitest";

/** An instant of the northern winter: 2026-01-15 12:00 UTC. */
const WINTER = Date.UTC(2026, 0, 15, 12);

/** An instant of the northern summer: 2026-07-15 12:00 UTC. */
const SUMMER = Date.UTC(2026, 6, 15, 12);

/** Synthetic list of time zone names, as a browser gives it. */
const NAMES = [
	"Africa/Sao_Tome",
	"America/Argentina/San_Juan",
	"America/Bogota",
	"America/Santiago",
	"Asia/Kolkata",
	"Etc/GMT+5",
	"Europe/Madrid",
	"Europe/San_Marino",
	"UTC",
];

/** The groups of {@link NAMES} in the northern winter. */
const GROUPS = zoneGroups(WINTER, NAMES);

/** Names of the time zones of a result, in order. */
function namesOf(groups: readonly ZoneGroup[]): string[] {
	return groups.flatMap((group) => group.zones.map((zone) => zone.name));
}

describe("time zone options", () => {
	it("gives the offset of the instant that it gets, not of the clock", () => {
		expect(zoneOption("Europe/Madrid", WINTER)).toMatchObject({
			name: "Europe/Madrid",
			offset: "UTC+1",
			label: "Europe/Madrid (UTC+1)",
		});
		expect(zoneOption("Europe/Madrid", SUMMER).label).toBe(
			"Europe/Madrid (UTC+2)",
		);
		expect(zoneOption("America/Bogota", SUMMER).label).toBe(
			"America/Bogota (UTC-5)",
		);
		expect(zoneOption("Asia/Kolkata", WINTER).offset).toBe("UTC+5:30");
	});

	it("shows UTC and a name that the browser does not know without an offset", () => {
		expect(zoneOption(UTC, WINTER)).toMatchObject({
			label: "UTC",
			offset: null,
		});
		expect(zoneOption("Mars/Olympus_Mons", WINTER)).toMatchObject({
			label: "Mars/Olympus_Mons",
			offset: null,
		});
	});

	it("groups the names by region in order, without the names that have no region and without Etc", () => {
		expect(GROUPS.map((group) => group.region)).toEqual([
			"Africa",
			"America",
			"Asia",
			"Europe",
		]);
		expect(namesOf(GROUPS)).toEqual(
			NAMES.filter((name) => name !== UTC && !name.startsWith("Etc/")),
		);
	});

	it("lists the time zones of this runtime", () => {
		const names = namesOf(zoneGroups(WINTER));
		expect(names).toContain("Europe/Madrid");
		expect(names).toContain("America/Bogota");
	});
});

describe("time zone search", () => {
	it("compares without case, without accents and with spaces for the marks of a name", () => {
		expect(searchText("  BOGOTÁ ")).toBe("bogota");
		expect(searchText("America/Argentina/San_Juan")).toBe(
			"america argentina san juan",
		);
		expect(searchText("São   Tomé")).toBe("sao tome");
		expect(searchText("(UTC+5:30)")).toBe("utc+5:30");
	});

	it("gives each group for an empty search", () => {
		expect(findZones(GROUPS, "")).toEqual(GROUPS);
		expect(findZones(GROUPS, "   ")).toEqual(GROUPS);
	});

	it.each([
		["madrid", ["Europe/Madrid"]],
		["Bogotá", ["America/Bogota"]],
		["BOGOTA", ["America/Bogota"]],
		["utc-5", ["America/Bogota"]],
		["UTC+5:30", ["Asia/Kolkata"]],
		["europe", ["Europe/Madrid", "Europe/San_Marino"]],
		["europe/mad", ["Europe/Madrid"]],
		["sao tome", ["Africa/Sao_Tome"]],
		["argentina", ["America/Argentina/San_Juan"]],
		["no such place", []],
	])("finds %s", (query, names) => {
		expect(namesOf(findZones(GROUPS, query))).toEqual(names);
	});

	it("puts a match at the start of the city name first, and keeps the regions together", () => {
		const found = findZones(GROUPS, "san");
		// "Sao_Tome" has no match. "Santiago" starts with the text, and so do the two "San" names.
		expect(found.map((group) => group.region)).toEqual(["America", "Europe"]);
		expect(namesOf(found)).toEqual([
			"America/Argentina/San_Juan",
			"America/Santiago",
			"Europe/San_Marino",
		]);
		// "ma" starts Madrid and is inside "San_Marino". It is no match inside "America".
		expect(namesOf(findZones(GROUPS, "ma"))).toEqual([
			"Europe/Madrid",
			"Europe/San_Marino",
		]);
		// "an" starts no city: the order is the order of the names.
		expect(namesOf(findZones(GROUPS, "an"))).toEqual([
			"America/Argentina/San_Juan",
			"America/Santiago",
			"Europe/San_Marino",
		]);
	});

	it("puts the region of a city that starts with the text before a region with a match inside", () => {
		const groups = zoneGroups(WINTER, [
			"America/Port_of_Spain",
			"Europe/Paris",
			"Europe/Sofia",
		]);
		// "pa" is inside "Spain" and at the start of "Paris".
		expect(namesOf(findZones(groups, "pa"))).toEqual([
			"Europe/Paris",
			"America/Port_of_Spain",
		]);
	});
});

describe("place of the time zone list", () => {
	it("scrolls nothing when the list has room below the input", () => {
		expect(
			listPlace({ top: 300, bottom: 344 }, { top: 0, height: 900 }, 2000),
		).toEqual({ height: 340, scroll: 0 });
	});

	it("scrolls the page only as far as a short list needs", () => {
		// The list of 90 px ends at 438, and the window ends at 400: 38 px and the margin.
		expect(
			listPlace({ top: 300, bottom: 344 }, { top: 0, height: 400 }, 90),
		).toEqual({ height: 336, scroll: 46 });
	});

	it("moves the input up in the visible area of a phone with a keyboard, and keeps the list in that area", () => {
		// A visible area of 390 by 500 that starts 120 px below the top of the page view.
		const place = listPlace(
			{ top: 456, bottom: 500 },
			{ top: 120, height: 500 },
			2000,
		);
		expect(place).toEqual({ height: 340, scroll: 232 });
		// After the scroll the input is in the visible area, and the list ends 8 px above its end.
		expect(456 - place.scroll).toBeGreaterThanOrEqual(120 + 8);
		expect(500 - place.scroll + 4 + place.height + 8).toBe(120 + 500);
	});

	it("makes the list shorter in a low visible area, and never shorter than three options", () => {
		expect(
			listPlace({ top: 100, bottom: 144 }, { top: 0, height: 300 }, 2000),
		).toEqual({ height: 236, scroll: 92 });
		expect(
			listPlace({ top: 8, bottom: 52 }, { top: 0, height: 120 }, 2000).height,
		).toBe(132);
	});

	it("does not scroll up for an input that is above the visible area", () => {
		expect(
			listPlace({ top: -40, bottom: 4 }, { top: 0, height: 200 }, 2000).scroll,
		).toBe(0);
	});
});
