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

	it("reads the table view of the measurements with its filter, its page and its open hour", () => {
		const route = parseRoute(
			"/owner/measurements",
			"?range=30d&view=table&requests=1&before=1798624800000&size=100&hour=1798621200000",
		);
		expect(route).toEqual({
			screen: "measurements",
			range: "30d",
			view: "table",
			requests: true,
			before: 1798624800000,
			size: 100,
			hour: 1798621200000,
		});
		expect(routeHref(route)).toBe(
			"/owner/measurements?range=30d&view=table&requests=1&before=1798624800000&size=100&hour=1798621200000",
		);
		// The charts are the default view, so their URL names no view.
		for (const view of ["charts", "list", ""])
			expect(parseRoute("/owner/measurements", `?view=${view}`)).toEqual({
				screen: "measurements",
			});
		expect(parseRoute("/owner/measurements", "?view=table")).toEqual({
			screen: "measurements",
			view: "table",
		});
		expect(routeHref({ screen: "measurements", view: "table" })).toBe(
			"/owner/measurements?view=table",
		);
	});

	it("keeps the filter and the row count of the table for the charts, and drops its page and its open hour", () => {
		const route = parseRoute(
			"/owner/measurements",
			"?requests=1&before=1798624800000&size=100&hour=1798621200000",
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
				before: 1798624800000,
				hour: 1798621200000,
			}),
		).toBe("/owner/measurements");
	});

	it("ignores a table filter, page or hour that is not of the contract", () => {
		for (const bad of ["0", "-1", "1.5", "abc", "true", "01"])
			expect(
				parseRoute(
					"/owner/measurements",
					`?view=table&requests=${bad}&before=${bad}&hour=${bad}&size=${bad}`,
				),
				bad,
			).toEqual({ screen: "measurements", view: "table" });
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
