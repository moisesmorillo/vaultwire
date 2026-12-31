import { parseRoute, routeHref } from "@console/router";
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
		expect(parseRoute("/owner/memory", "")).toEqual({ screen: "memory" });
		expect(parseRoute("/owner/memory/records", "?scope=general")).toEqual({
			screen: "records",
			scope: "general",
		});
		expect(
			parseRoute("/owner/memory/import", `?project=${"a".repeat(32)}`),
		).toEqual({ screen: "import", project: "a".repeat(32) });
		expect(parseRoute("/owner/appearance", "")).toEqual({
			screen: "appearance",
		});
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
			{ screen: "backups" },
			{ screen: "storage" },
			{ screen: "measurements" },
			{ screen: "memory" },
			{ screen: "records", scope: "general" },
			{ screen: "import", project: "b".repeat(32) },
			{ screen: "appearance" },
		] as const;
		for (const route of routes) {
			const url = new URL(routeHref(route), "https://vault.example");
			expect(parseRoute(url.pathname, url.search)).toEqual(route);
		}
	});
});
