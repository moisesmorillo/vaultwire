import { measurements } from "@console/test-fixtures/data";
import {
	allByRole,
	byRole,
	click,
	mainText,
	mount,
	nameOf,
} from "@console/test-fixtures/mount";
import { fakeServer } from "@console/test-fixtures/server";
import type { MeasurementResponse } from "@vaultwire/protocol";
import { afterEach, describe, expect, it } from "vitest";

afterEach(() => {
	document.body.innerHTML = "";
	document.documentElement.lang = "";
});

/** Mount the screen with a changed measurement response. */
async function mountWith(change: (view: MeasurementResponse) => void) {
	const server = fakeServer();
	const view = measurements();
	change(view);
	server.onRead("/measurements", view);
	return mount("/owner/measurements", { server });
}

/** Texts of the facts of a named fact list. */
function facts(label: string): string[] {
	const list = document.querySelector(`dl[aria-label="${label}"]`);
	return Array.from(list?.children ?? [], (fact) => nameOf(fact));
}

describe("measurements screen", () => {
	it("shows the observation window, the coverage and the freshness", async () => {
		await mount("/owner/measurements");
		expect(byRole("heading", "Service measurements").tagName).toBe("H1");
		expect(mainText()).toContain(
			"UTC window 00:00 to 23:59, observed 00:01 to 12:00, coverage partial",
		);
		expect(mainText()).toContain(
			"Requests are observed lower bounds, not billing totals. Latency: observed, fresh.",
		);
		expect(mainText()).toContain("Fresh");
	});

	it("shows the request and feed measurements with their limits", async () => {
		await mount("/owner/measurements");
		expect(facts("Request and feed measurements")).toEqual([
			"REST requests 1.2k Observed lower bound. observed, fresh.",
			"MCP requests 290 Observed lower bound. observed, fresh.",
			"Feed response preparation p95 42 ms Observed preparation duration. observed, fresh.",
			"Retained samples 2k of 5k Retained samples. Daily cap applied.",
		]);
	});

	it("shows the storage and isolate measurements, with the reason of an unknown value", async () => {
		await mount("/owner/measurements");
		expect(facts("Storage and isolate measurements")).toEqual([
			"Durable Object SQLite bytes 48.0 MB Allocated bytes observed.",
			"Referenced R2 blob bytes Unknown (storage error) Distinct referenced blobs.",
			"Isolate read slots Held 2 of 6 Worker isolate-local observation.",
			"REST read leases held 1 Includes leases past the hold deadline until work settles or the grace reclaims them.",
		]);
		const meter = document.querySelector('[role="img"]');
		expect(meter?.getAttribute("aria-label")).toBe("2 of 6 read slots held");
		expect(meter?.children).toHaveLength(6);
		expect(meter?.querySelectorAll(".is-held")).toHaveLength(2);
	});

	it("lists each observed client with its counts and poll interval", async () => {
		await mount("/owner/measurements");
		expect(
			Array.from(
				document.querySelectorAll("thead th"),
				(cell) => cell.textContent,
			),
		).toEqual([
			"Observed client",
			"REST",
			"MCP",
			"Total",
			"Last feed request",
			"Observed poll interval",
		]);
		expect(
			allByRole("row").map((row) =>
				Array.from(row.children, (cell) => cell.textContent),
			),
		).toEqual([
			[
				"client-laptop",
				"1.2k",
				"0",
				"1.2k",
				"2026-01-15 11:59 UTC",
				"4900–30200 ms",
			],
			[
				"client-agent",
				"40",
				"290",
				"330",
				"2026-01-15 11:58 UTC",
				"unknown (out-of-order requests)",
			],
		]);
	});

	it("shows an interval without values as unknown", async () => {
		await mountWith((view) => {
			const second = view.requests.clients[1];
			if (second) second.poll_cadence_incomplete = false;
		});
		expect(allByRole("row")[1]?.lastElementChild?.textContent).toBe("unknown");
	});

	it("says that no zero counts are inferred when no client is observed", async () => {
		await mountWith((view) => {
			view.requests.clients = [];
		});
		expect(mainText()).toContain(
			"No observed clients. No zero counts are inferred.",
		);
		expect(allByRole("row")).toHaveLength(0);
	});

	it("shows unknown for each value that the server does not have", async () => {
		await mountWith((view) => {
			view.requests.rest_count = null;
			view.requests.mcp_count = null;
			view.feed_latency.p95 = null;
			view.feed_latency.total_sample_count = view.feed_latency.sample_count;
			delete (view as { worker_isolate?: unknown }).worker_isolate;
		});
		expect(facts("Request and feed measurements")).toEqual([
			"REST requests Unknown Observed lower bound. observed, fresh.",
			"MCP requests Unknown Observed lower bound. observed, fresh.",
			"Feed response preparation p95 Unknown Observed preparation duration. observed, fresh.",
			"Retained samples 2k of 2k Retained samples. Daily cap not reached.",
		]);
		expect(facts("Storage and isolate measurements").slice(2)).toEqual([
			"Isolate read slots Unknown Worker isolate-local observation.",
			"REST read leases held Unknown Includes leases past the hold deadline until work settles or the grace reclaims them.",
		]);
		expect(
			document.querySelector('[role="img"]')?.getAttribute("aria-label"),
		).toBe("Read slot usage unknown");
		expect(mainText()).toContain("No samples were removed by the daily cap.");
		expect(mainText()).toContain(
			"Responding Worker isolate capacity: unknown.",
		);
		expect(mainText()).toContain("Physical read pool holds: unknown.");
	});

	it("marks stale request data", async () => {
		await mountWith((view) => {
			view.requests.stale = true;
			view.feed_latency.stale = true;
		});
		expect(mainText()).toContain("Stale");
		expect(mainText()).toContain("Latency: observed, stale.");
		expect(facts("Request and feed measurements")[0]).toBe(
			"REST requests 1.2k Observed lower bound. observed, stale.",
		);
	});

	it("explains what the numbers measure", async () => {
		await mount("/owner/measurements");
		expect(byRole("heading", "About these numbers")).toBeTruthy();
		const text = mainText();
		for (const sentence of [
			"Request observation window: 2026-01-15 00:01 UTC to 2026-01-15 12:00 UTC. Latency observation: observed, fresh. Retained sample window: 2026-01-15 00:02 UTC to 2026-01-15 11:59 UTC.",
			"Feed response preparation p95 measures authenticated router entry to successful /v1/changes response headers. It excludes lazy body production, network transfer, plugin apply, and publication delay.",
			"Earlier samples were removed by the daily cap.",
			"DO SQLite allocated bytes do not imply a capacity. Referenced R2 bytes count distinct blobs, not total bucket allocation.",
			"Responding Worker isolate isolate-test: 2 active read slots, 4 available, limit 6. Hold deadline: 30000 ms. Incomplete read responses that reached the lease deadline since isolate start: 1.",
			// The two counts are different in the fixture, so a swap of the two shows.
			"Held leases: REST 1, MCP 3, including leases past the hold deadline whose work has not settled. Oldest held REST lease: changes, held 1200 ms. Reserved bytes: REST read 2.0 MB, shared under 0.1 MB.",
			"Leases reclaimed after the 5000 ms grace with unsettled work since isolate start: 0.",
		])
			expect(text).toContain(sentence);
	});

	it("gives the keyboard a named group around the table, which scrolls on a narrow window", async () => {
		await mount("/owner/measurements");
		const area = document.querySelector(".vw-table-wrap") as HTMLElement;
		// A scroll area without focus hides its columns from a keyboard user.
		expect(area.tabIndex).toBe(0);
		expect(area.getAttribute("role")).toBe("group");
		expect(area.getAttribute("aria-label")).toBe("Observed clients");
		// A second landmark with the name of its section hides which one is which.
		expect(area.tagName).toBe("DIV");
	});

	it("puts only terms and descriptions in a description list", async () => {
		await mount("/owner/measurements");
		const lists = Array.from(document.querySelectorAll("dl"));
		expect(lists.length).toBeGreaterThan(0);
		for (const list of lists)
			for (const child of Array.from(list.querySelectorAll("*"))) {
				const parent = child.parentElement;
				if (parent === list)
					expect(["DIV", "DT", "DD"]).toContain(child.tagName);
				else if (parent?.parentElement === list && parent.tagName === "DIV")
					expect(["DT", "DD"], child.outerHTML).toContain(child.tagName);
			}
	});

	it("links to the clients and to the measurement JSON of the server", async () => {
		await mount("/owner/measurements");
		const json = byRole("link", "Measurement JSON");
		expect(json.getAttribute("href")).toBe("/owner/measurements?format=json");
		await click(byRole("link", "Connected clients"));
		expect(location.pathname).toBe("/owner/clients");
	});

	it("sends no change", async () => {
		const { server } = await mount("/owner/measurements");
		expect(server.changes).toEqual([]);
		expect(
			allByRole(
				"button",
				/./,
				document.getElementById("vw-main") as HTMLElement,
			),
		).toHaveLength(0);
	});

	it("shows each text in Spanish", async () => {
		document.documentElement.lang = "es";
		await mount("/owner/measurements");
		expect(byRole("heading", "Mediciones del servicio")).toBeTruthy();
	});
});
