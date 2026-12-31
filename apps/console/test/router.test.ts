import { isRetiredPath, parseRoute, routeHref, rowsOf } from "@console/router";
import { describe, expect, it } from "vitest";

describe("console routes", () => {
	it("reads each page URL of the console", () => {
		expect(parseRoute("/owner", "")).toEqual({ screen: "overview" });
		expect(parseRoute("/owner/", "")).toEqual({ screen: "overview" });
		expect(parseRoute("/owner/clients", "?cursor=abc")).toEqual({
			screen: "clients",
			cursor: "abc",
		});
		expect(parseRoute("/owner/clients/client%2Fone/grants", "")).toEqual({
			screen: "clients",
			clientId: "client/one",
		});
		expect(
			parseRoute("/owner/clients/one/grants", "?cursor=g2&list=c2"),
		).toEqual({
			screen: "clients",
			clientId: "one",
			cursor: "c2",
			grantsCursor: "g2",
		});
		expect(parseRoute("/owner/exports", "")).toEqual({ screen: "backups" });
		expect(parseRoute("/owner/blob-gc", "")).toEqual({ screen: "storage" });
		expect(parseRoute("/owner/measurements", "?format=html")).toEqual({
			screen: "measurements",
		});
		expect(parseRoute("/owner/measurements", "?range=7d")).toEqual({
			screen: "measurements",
			range: "7d",
		});
		expect(parseRoute("/owner/measurements", "?range=30d")).toEqual({
			screen: "measurements",
			range: "30d",
		});
		// The default range and a range that does not exist leave the route without a range.
		expect(parseRoute("/owner/measurements", "?range=24h")).toEqual({
			screen: "measurements",
		});
		expect(parseRoute("/owner/measurements", "?range=1y")).toEqual({
			screen: "measurements",
		});
		expect(parseRoute("/owner/memory", "")).toEqual({ screen: "memory" });
		expect(parseRoute("/owner/memory", "?tab=import")).toEqual({
			screen: "memory",
			tab: "import",
		});
		// The project list is the section of a URL without a name, and of an unknown name.
		for (const tab of ["projects", "other", ""])
			expect(parseRoute("/owner/memory", `?tab=${tab}`)).toEqual({
				screen: "memory",
			});
		expect(
			parseRoute("/owner/memory/records", "?scope=general&record=abc"),
		).toEqual({ screen: "records", scope: "general", record: "abc" });
		expect(parseRoute("/owner/memory/records", "?scope=general")).toEqual({
			screen: "records",
			scope: "general",
		});
		expect(
			parseRoute("/owner/memory/import", `?project=${"a".repeat(32)}`),
		).toEqual({ screen: "import", project: "a".repeat(32) });
		expect(parseRoute("/owner/profile", "")).toEqual({ screen: "profile" });
	});

	it("opens the Profile for the retired Appearance URL, and names that URL as retired", () => {
		expect(parseRoute("/owner/appearance", "")).toEqual({ screen: "profile" });
		expect(routeHref({ screen: "profile" })).toBe("/owner/profile");
		expect(isRetiredPath("/owner/appearance")).toBe(true);
		expect(isRetiredPath("/owner/profile")).toBe(false);
		expect(isRetiredPath("/owner/blob-gc")).toBe(false);
	});

	it("gives the overview the URL with the final slash and reads both forms", () => {
		// Cloudflare Access covers `/owner/*` only, so a link never gives the bare `/owner`.
		expect(routeHref({ screen: "overview" })).toBe("/owner/");
		expect(routeHref({ screen: "missing" })).toBe("/owner/");
		for (const path of ["/owner", "/owner/"])
			expect(parseRoute(path, ""), path).toEqual({ screen: "overview" });
		expect(parseRoute(routeHref({ screen: "overview" }), "")).toEqual({
			screen: "overview",
		});
	});

	/** A fixed clock for the routes of the measurement table: half past an hour. */
	const NOW = Date.UTC(2026, 5, 15, 10, 30);
	/** Length of one hour in milliseconds. */
	const HOUR = 3_600_000;
	/** End of the range of a history read at {@link NOW}: the end of the current hour. */
	const TO = Date.UTC(2026, 5, 15, 11);
	/** Read the route of a measurements URL at {@link NOW}. */
	const measure = (search: string) =>
		parseRoute("/owner/measurements", search, NOW);

	it("reads the table view of the measurements with its filter, its page and its open hour", () => {
		const before = TO - 100 * HOUR;
		const earlier = TO - 50 * HOUR;
		const hour = TO - 120 * HOUR;
		const search = `?range=30d&view=table&requests=1&before=${before}&trail=0.${earlier}&size=100&hour=${hour}`;
		const route = measure(search);
		expect(route).toEqual({
			screen: "measurements",
			range: "30d",
			view: "table",
			requests: true,
			before,
			trail: [0, earlier],
			size: 100,
			hour,
		});
		expect(routeHref(route)).toBe(`/owner/measurements${search}`);
		// The charts are the default view, so their URL names no view.
		for (const view of ["charts", "list", ""])
			expect(measure(`?view=${view}`)).toEqual({ screen: "measurements" });
		expect(measure("?view=table")).toEqual({
			screen: "measurements",
			view: "table",
		});
		expect(routeHref({ screen: "measurements", view: "table" })).toBe(
			"/owner/measurements?view=table",
		);
	});

	it("keeps the filter and the row count of the table for the charts, and drops its page and its open hour", () => {
		const route = measure(
			`?requests=1&before=${TO - 5 * HOUR}&trail=0&size=100&hour=${TO - 3 * HOUR}`,
		);
		expect(route).toEqual({
			screen: "measurements",
			requests: true,
			size: 100,
		});
		expect(routeHref(route)).toBe("/owner/measurements?requests=1&size=100");
		// The charts have no page and no open hour, so a route to them gives none in the URL.
		expect(
			routeHref({
				screen: "measurements",
				before: TO - 5 * HOUR,
				trail: [0],
				hour: TO - 3 * HOUR,
			}),
		).toBe("/owner/measurements");
	});

	it("reads the hours of the measurement table at the two ends of the range", () => {
		// The newest hour of the range is the current hour, and the oldest one starts the range.
		for (const hour of [TO - HOUR, TO - 24 * HOUR])
			expect(measure(`?view=table&hour=${hour}`)).toEqual({
				screen: "measurements",
				view: "table",
				hour,
			});
		// A page starts below its cursor, so the cursor is above the oldest hour.
		for (const before of [TO - HOUR, TO - 23 * HOUR])
			expect(measure(`?view=table&before=${before}`)).toEqual({
				screen: "measurements",
				view: "table",
				before,
			});
		expect(measure(`?range=7d&view=table&hour=${TO - 168 * HOUR}`)).toEqual({
			screen: "measurements",
			range: "7d",
			view: "table",
			hour: TO - 168 * HOUR,
		});
	});

	it("uses the default for each value of the measurement table that is not of the contract", () => {
		const good = TO - 3 * HOUR;
		const table = { screen: "measurements", view: "table" };
		const cases: [string, string, object][] = [
			// Malformed numbers.
			...["0", "-1", "1.5", "abc", "true", "01", " 5", "1e12", ""].flatMap(
				(bad): [string, string, object][] => [
					[`hour ${bad}`, `?view=table&hour=${bad}`, table],
					[`before ${bad}`, `?view=table&before=${bad}`, table],
					[`size ${bad}`, `?view=table&size=${bad}`, table],
					[`requests ${bad}`, `?view=table&requests=${bad}`, table],
					[
						`trail ${bad}`,
						// `0` alone is a trail: the first page. A trail of two has it in a bad place.
						`?view=table&before=${good}&trail=${bad}.${bad}`,
						{
							...table,
							before: good,
						},
					],
				],
			),
			// A number that a date cannot hold, and the largest safe whole number.
			["hour above each date", "?view=table&hour=8640000000000001", table],
			["hour max safe", "?view=table&hour=9007199254740991", table],
			["before max safe", "?view=table&before=9007199254740991", table],
			["hour too long", "?view=table&hour=99999999999999999999", table],
			// Not at a whole hour.
			["hour inside an hour", `?view=table&hour=${good + 1}`, table],
			["before inside an hour", `?view=table&before=${good + 60_000}`, table],
			// In the future.
			["hour in the future", `?view=table&hour=${TO}`, table],
			["hour tomorrow", `?view=table&hour=${TO + 24 * HOUR}`, table],
			["before in the future", `?view=table&before=${TO}`, table],
			// Before the range that the screen reads.
			["hour before 24 hours", `?view=table&hour=${TO - 25 * HOUR}`, table],
			[
				"before at the oldest hour",
				`?view=table&before=${TO - 24 * HOUR}`,
				table,
			],
			[
				"hour before 7 days",
				`?range=7d&view=table&hour=${TO - 169 * HOUR}`,
				{ ...table, range: "7d" },
			],
			["hour at the epoch", `?view=table&hour=${HOUR}`, table],
			// A name that occurs two times.
			["two hours", `?view=table&hour=${good}&hour=${good}`, table],
			["two cursors", `?view=table&before=${good}&before=${good}`, table],
			["two sizes", "?view=table&size=100&size=100", table],
			["two filters", "?view=table&requests=1&requests=1", table],
			["two views", "?view=table&view=table", { screen: "measurements" }],
			["two ranges", "?range=7d&range=30d&view=table", table],
			// A view that does not exist.
			["view Table", "?view=Table", { screen: "measurements" }],
			// A trail that is not the cursors of earlier pages, newest first after the first page.
			...[
				`${good}`,
				`0.${good - HOUR}`,
				`0.${TO}`,
				`${good + HOUR}.0`,
				"0.0",
				`0.${good + 2 * HOUR}.${good + 3 * HOUR}`,
				`0.${good + HOUR + 1}`,
			].map((trail): [string, string, object] => [
				`trail ${trail}`,
				`?view=table&before=${good}&trail=${trail}`,
				{ ...table, before: good },
			]),
			["trail without a cursor", "?view=table&trail=0", table],
			[
				"trail that is too long",
				`?range=30d&view=table&before=${TO - 100 * HOUR}&trail=${["0", ...Array.from({ length: 20 }, (_, index) => String(TO - (index + 1) * HOUR))].join(".")}`,
				{ ...table, range: "30d", before: TO - 100 * HOUR },
			],
		];
		for (const [name, search, route] of cases)
			expect(measure(search), name).toEqual(route);
	});

	it("gives a table URL with a bad hour no value that a date format can refuse", () => {
		for (const bad of ["9007199254740991", "8640000000000001", "-1", "x"]) {
			const route = measure(`?view=table&hour=${bad}&before=${bad}`);
			if (route.screen !== "measurements") throw new Error("another screen");
			expect(route.hour, bad).toBeUndefined();
			expect(route.before, bad).toBeUndefined();
		}
	});

	it("reads the filters, the range and the open change of the activity screen", () => {
		expect(parseRoute("/owner/activity", "")).toEqual({ screen: "activity" });
		const route = parseRoute(
			"/owner/activity",
			"?client=client-a&folder=Projects%2FOne&q=plan&before=120&seq=118",
		);
		expect(route).toEqual({
			screen: "activity",
			client: "client-a",
			folder: "Projects/One",
			query: "plan",
			before: 120,
			seq: 118,
		});
		expect(routeHref(route)).toBe(
			"/owner/activity?client=client-a&folder=Projects%2FOne&q=plan&before=120&seq=118",
		);
		expect(routeHref({ screen: "activity" })).toBe("/owner/activity");
		expect(
			parseRoute("/owner/activity", routeHref(route).split("?")[1] ?? ""),
		).toEqual(route);
	});

	it("ignores an activity range or change that is not a positive whole number", () => {
		for (const bad of [
			"0",
			"-1",
			"1.5",
			"abc",
			"1e3",
			"01",
			" 5",
			"99999999999999999",
		])
			expect(
				parseRoute("/owner/activity", `?before=${bad}&seq=${bad}`),
				bad,
			).toEqual({ screen: "activity" });
	});

	it("keeps the page size and the page position of each list in the URL", () => {
		expect(parseRoute("/owner/clients", "?cursor=v1%3A100&size=100")).toEqual({
			screen: "clients",
			cursor: "v1:100",
			size: 100,
		});
		expect(
			parseRoute("/owner/clients/one/grants", "?list=v1%3A50&size=100"),
		).toEqual({
			screen: "clients",
			clientId: "one",
			cursor: "v1:50",
			size: 100,
		});
		expect(parseRoute("/owner/exports", "?cursor=v1%3A50&size=100")).toEqual({
			screen: "backups",
			cursor: "v1:50",
			size: 100,
		});
		expect(parseRoute("/owner/activity", "?after=12&size=100")).toEqual({
			screen: "activity",
			after: 12,
			size: 100,
		});
		expect(routeHref({ screen: "backups", cursor: "v1:50", size: 100 })).toBe(
			"/owner/exports?cursor=v1%3A50&size=100",
		);
		expect(routeHref({ screen: "activity", after: 12, size: 100 })).toBe(
			"/owner/activity?after=12&size=100",
		);
	});

	it("gives the default page size one URL form, and ignores a size that is not offered", () => {
		for (const size of ["50", "25", "1000", "abc", "100.0", ""])
			expect(parseRoute("/owner/clients", `?size=${size}`), size).toEqual({
				screen: "clients",
			});
		expect(rowsOf({})).toBe(50);
		expect(rowsOf({ size: 100 })).toBe(100);
		expect(routeHref({ screen: "clients", size: 50 })).toBe(
			"/owner/clients?size=50",
		);
	});

	it("keeps one direction of an activity range", () => {
		expect(parseRoute("/owner/activity", "?before=30&after=12")).toEqual({
			screen: "activity",
			before: 30,
		});
		expect(routeHref({ screen: "activity", before: 30, after: 12 })).toBe(
			"/owner/activity?before=30",
		);
		expect(parseRoute("/owner/activity", "?after=0")).toEqual({
			screen: "activity",
		});
	});

	it("gives the missing screen for an unknown path or a bad escape", () => {
		expect(parseRoute("/owner/nothing", "")).toEqual({ screen: "missing" });
		expect(parseRoute("/owner/clients/%E0%A4%A/grants", "")).toEqual({
			screen: "missing",
		});
		expect(parseRoute("/owner/clients/a/b/grants", "")).toEqual({
			screen: "missing",
		});
	});

	it("writes the URL that reads back as the same route", () => {
		const routes = [
			{ screen: "overview" },
			{ screen: "clients" },
			{ screen: "clients", cursor: "a b" },
			{ screen: "clients", clientId: "client/one?x" },
			{ screen: "clients", clientId: "c", cursor: "next" },
			{ screen: "clients", clientId: "c", grantsCursor: "g2" },
			{ screen: "clients", clientId: "c", cursor: "n", grantsCursor: "g" },
			{ screen: "clients", cursor: "v1:100", size: 100 },
			{ screen: "clients", clientId: "c", cursor: "v1:100", size: 100 },
			{ screen: "backups" },
			{ screen: "backups", cursor: "v1:50" },
			{ screen: "backups", size: 100 },
			{ screen: "activity", before: 40, size: 100 },
			{ screen: "activity", after: 40, seq: 44 },
			{ screen: "storage" },
			{ screen: "measurements" },
			{ screen: "measurements", range: "7d" },
			{ screen: "measurements", range: "30d" },
			{ screen: "memory" },
			{ screen: "memory", tab: "import" },
			{ screen: "memory", tab: "health" },
			{ screen: "records", scope: "general" },
			{ screen: "records", scope: "general", record: "c".repeat(32) },
			{ screen: "import", project: "b".repeat(32) },
			{ screen: "profile" },
		] as const;
		for (const route of routes) {
			const url = new URL(routeHref(route), "https://vault.example");
			expect(parseRoute(url.pathname, url.search)).toEqual(route);
		}
	});
});
