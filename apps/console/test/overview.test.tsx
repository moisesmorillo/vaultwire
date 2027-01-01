import { APP_CSS } from "@console/app.css";
import {
	client,
	clients,
	exportsView,
	historyOf,
	memory,
	NOW,
} from "@console/test-fixtures/data";
import {
	allByRole,
	byRole,
	click,
	mainText,
	mount,
	nameOf,
	press,
	textOf,
} from "@console/test-fixtures/mount";
import {
	fakeServer,
	refused,
	servePreferences,
} from "@console/test-fixtures/server";
import type { MeasurementHistoryHour } from "@vaultwire/protocol";
import { ICON_PATHS } from "@vaultwire/ui";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Length of one hour in milliseconds. */
const HOUR = 3_600_000;

// The clock of each test is the instant of the fixtures, so each age and each bound of the
// history read is a fixed text. Only `Date` is replaced: the timers of the pollers stay real.
beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
});

afterEach(() => {
	vi.useRealTimers();
	document.body.innerHTML = "";
	document.documentElement.lang = "";
	document.documentElement.removeAttribute("data-vw-theme");
	localStorage.clear();
});

/** The section with this heading. */
function section(title: string): HTMLElement {
	return byRole("heading", title).closest("section") as HTMLElement;
}

/** The device indicators. */
function devices(): Element[] {
	return Array.from(document.querySelectorAll(".vw-devices > *"));
}

/** The drawing of the first icon inside an element. */
function iconOf(element: Element | null | undefined): string | null {
	return element?.querySelector("svg.vw-icon path")?.getAttribute("d") ?? null;
}

/** Paths of the reads, with the changing bounds of the history read removed. */
function readPaths(reads: readonly string[]): string[] {
	return reads
		.map((path) =>
			path.startsWith("/measurements/history?")
				? "/measurements/history"
				: path,
		)
		.sort();
}

/** One observed hour of a synthetic history, with 40 feed samples. */
function observedHour(
	hour_start: number,
	requests_rest: number,
	requests_mcp: number,
): MeasurementHistoryHour {
	return {
		hour_start,
		status: "observed",
		requests_rest,
		requests_mcp,
		feed_latency: {
			unit: "milliseconds",
			sample_count: 40,
			max: 120,
			p95_upper_bound: 100,
			bucket_counts: [0, 0, 0, 0, 40, 0, 0, 0, 0, 0, 0, 0, 0],
		},
	};
}

/**
 * A server whose history has data in two hours only: the last hour of the range, and the hour
 * three hours before the end. Each other hour is absent.
 */
function craftedServer() {
	const server = fakeServer();
	server.onRead("/measurements/history", (_body, path) => {
		const answer = historyOf(path, "empty");
		return {
			...answer,
			hours: [
				observedHour(answer.to - 3 * HOUR, 12, 1),
				observedHour(answer.to - HOUR, 1241, 3),
			],
		};
	});
	return server;
}

/** The control that reads one bar of the requests chart. */
function reader(): HTMLElement {
	return document.querySelector(
		'[role="slider"][aria-label^="Requests by hour"]',
	) as HTMLElement;
}

describe("overview screen", () => {
	it("reads the changes, the clients, the exports, the request history and the memory state once each", async () => {
		const { server } = await mount("/owner");
		// The numbers of today are on the Measurements screen. The overview does not read them.
		expect(readPaths(server.reads)).toEqual([
			"/activity?limit=5",
			"/clients",
			"/exports?limit=50",
			"/measurements/history",
			"/memory",
			"/session",
		]);
		// One history read: the last 24 hours up to the end of this hour, without client counts.
		const history = server.reads.find((path) =>
			path.startsWith("/measurements/history?"),
		);
		const query = new URLSearchParams(history?.split("?")[1]);
		// The clock is 2026-01-15 12:00 UTC, so the range ends at 13:00 UTC.
		expect(query.get("from")).toBe(String(Date.UTC(2026, 0, 14, 13)));
		expect(query.get("to")).toBe(String(Date.UTC(2026, 0, 15, 13)));
		expect(query.get("clients")).toBe("0");
		expect(byRole("heading", "Overview").tagName).toBe("H1");
	});

	it("reads no memory state without agent memory", async () => {
		const server = fakeServer();
		server.onRead("/session", {
			service: { host: "vault.example", worker_version: "0.0.0-test" },
			memory_enabled: false,
		});
		await mount("/owner", { server });
		expect(server.reads).not.toContain("/memory");
		expect(mainText()).not.toContain("memory");
	});

	it("lists what needs attention, each with a link to the place that handles it", async () => {
		// The age of the failed backup counts from the instant of the synthetic data.
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(NOW);
		const server = fakeServer();
		server.onRead("/exports", {
			...exportsView(),
			attention: {
				stale: false,
				stale_after_hours: 4,
				last_failed: {
					created_at: new Date(NOW - 32_400_000).toISOString(),
					failed_at: new Date(NOW - 10_800_000).toISOString(),
					kind: "export_storage_unavailable",
				},
			},
		});
		await mount("/owner", { server });
		const list = byRole("list", undefined, section("Needs attention"));
		expect(Array.from(list.children, (item) => nameOf(item))).toEqual([
			"The removal of 1 permission is not complete. Open Clients and select Remove access again. Review",
			"The last backup failed 3 hours ago. The backup storage was not available. Review",
			"Agent memory has 2 problems. Open Memory, then Health, to read them. Review",
			"1 memory has two versions. Compare them in Obsidian, then mark the conflict as resolved in Memory. Review",
			"3 imported items wait for your review. Publish or discard each one in Memory. Review",
		]);
		expect(
			allByRole("link", "Review", list).map((link) =>
				link.getAttribute("href"),
			),
		).toEqual([
			"/owner/clients",
			"/owner/exports",
			"/owner/memory",
			"/owner/memory",
			"/owner/memory",
		]);
		await click(allByRole("link", "Review", list)[2] as HTMLElement);
		expect(location.pathname).toBe("/owner/memory");
	});

	it("says that the newest complete backup is old, and that none is complete", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(NOW);
		const server = fakeServer();
		const view = exportsView();
		const stale = { stale: true, stale_after_hours: 4, last_failed: null };
		server.onRead("/exports", {
			...view,
			completed: {
				count: 2,
				bytes: 2_550_000,
				latest_created_at: new Date(NOW - 20 * 86_400_000).toISOString(),
			},
			attention: stale,
		});
		await mount("/owner", { server });
		expect(textOf(section("Needs attention"))).toContain(
			"The newest complete backup is from 20 days ago. The service starts one each 3 hours. Select Create a backup now. If that backup fails, read its cause in the list. Review",
		);
		server.onRead("/exports", {
			...view,
			completed: { count: 0, bytes: 0, latest_created_at: null },
			attention: stale,
		});
		await mount("/owner", { server });
		expect(textOf(section("Needs attention"))).toContain(
			"No backup is complete. Select Create a backup now. Review",
		);
	});

	it("does not count an old failed export when the last run is complete", async () => {
		await mount("/owner");
		// The synthetic list has a failed export that is older than two complete ones.
		expect(textOf(section("Needs attention"))).not.toContain("backup");
	});

	it("says when nothing needs attention", async () => {
		const server = fakeServer();
		server.onRead("/clients", {
			clients: [client()],
			next_cursor: null,
		});
		server.onRead("/memory", {
			...memory(),
			imports: {},
			conflicts: [],
			issues: { ...memory().issues, issues: [] },
		});
		server.onRead("/exports", exportsView());
		await mount("/owner", { server });
		expect(section("Needs attention").textContent).toBe(
			"Needs attentionNothing needs attention.",
		);
	});

	/** A server where nothing needs attention on the data that the overview reads. */
	function quietServer() {
		const server = fakeServer();
		server.onRead("/clients", { clients: [client()], next_cursor: null });
		server.onRead("/memory", {
			...memory(),
			imports: {},
			conflicts: [],
			issues: { ...memory().issues, issues: [] },
		});
		server.onRead("/exports", exportsView());
		return server;
	}

	it("makes no claim about client pages that it did not read", async () => {
		const server = quietServer();
		// 32 active applications fill the first page. A later page can hold cleanup debt or a device.
		server.onRead("/clients", {
			clients: Array.from({ length: 32 }, (_, index) =>
				client({ client_id: `client-app-${index}`, kind: "app" }),
			),
			next_cursor: "v1:32",
		});
		await mount("/owner", { server });
		const attention = section("Needs attention");
		expect(attention.textContent).not.toContain("Nothing needs attention.");
		expect(textOf(attention)).toContain(
			"No item needs attention in the data that loaded. The console did not read the clients after the first 32.",
		);
		expect(
			byRole("link", "Manage clients", attention).getAttribute("href"),
		).toBe("/owner/clients");
		const devices = section("Devices");
		expect(devices.textContent).not.toContain("No device is connected");
		expect(devices.textContent).toContain(
			"No device is among the first 32 clients.",
		);
	});

	it("adds the unread sources below a list that has items", async () => {
		const server = fakeServer();
		server.onRead("/exports", () => refused("unavailable", 503));
		await mount("/owner", { server });
		const attention = section("Needs attention");
		expect(allByRole("list", undefined, attention)).toHaveLength(1);
		expect(allByRole("list", undefined, attention)[0]?.children.length).toBe(4);
		// One line names what the console did not read.
		expect(byRole("status", undefined, attention).textContent).toBe(
			"This list is possibly not complete. The console did not read the backups.",
		);
	});

	it("keeps each other part when one read fails", async () => {
		for (const [read, title] of [
			["/measurements/history", "Requests"],
			["/clients", "Devices"],
			["/memory", "Needs attention"],
		] as const) {
			const server = fakeServer();
			server.onRead(read, () => refused("unavailable", 503));
			await mount("/owner", { server });
			expect(allByRole("alert"), read).toHaveLength(0);
			expect(byRole("heading", "Overview")).toBeTruthy();
			if (read === "/clients")
				expect(textOf(section(title)), read).toContain(
					"This part did not load. The service is not available now.",
				);
			else if (read === "/measurements/history") {
				// The failure of the history shows in the card of the requests only.
				expect(textOf(section(title))).toContain(
					"The history did not load. The service is not available now.",
				);
				expect(
					allByRole("status").filter((status) =>
						status.textContent?.includes("did not load"),
					),
				).toHaveLength(1);
				expect(reader()).toBeNull();
			} else
				expect(textOf(section(title))).toContain(
					"The console did not read the state of agent memory.",
				);
			// The parts with data stay.
			if (read !== "/clients")
				expect(devices().length, read).toBeGreaterThan(0);
			if (read !== "/measurements/history") expect(reader()).toBeTruthy();
		}
	});

	it("gives each section its own failure when the clients and the exports do not load", async () => {
		const server = craftedServer();
		for (const read of ["/clients", "/exports"])
			server.onRead(read, () => refused("unavailable", 503));
		await mount("/owner", { server });
		// No state of the complete screen: each section has its own state.
		expect(allByRole("alert")).toHaveLength(0);
		const attention = section("Needs attention");
		// The items of the read that gave data stay, with one line for the reads without data.
		expect(
			Array.from(byRole("list", undefined, attention).children, (item) =>
				nameOf(item),
			),
		).toEqual([
			"Agent memory has 2 problems. Open Memory, then Health, to read them. Review",
			"1 memory has two versions. Compare them in Obsidian, then mark the conflict as resolved in Memory. Review",
			"3 imported items wait for your review. Publish or discard each one in Memory. Review",
		]);
		expect(byRole("status", undefined, attention).textContent).toBe(
			"This list is possibly not complete. The console did not read the registered clients and the backups.",
		);
		for (const title of ["Devices", "Clients by kind"])
			expect(textOf(section(title)), title).toContain(
				"This part did not load. The service is not available now.",
			);
		// The chart and the newest changes have reads of their own, and they show.
		expect(reader()).toBeTruthy();
		expect(
			byRole("list", "Latest changes", section("Latest changes")).children
				.length,
		).toBeGreaterThan(0);
	});

	it("shows the state of the complete screen when the session ended", async () => {
		const server = fakeServer();
		server.failAll({ kind: "session" });
		await mount("/owner", { server });
		expect(mainText()).toContain("Your session ended");
		expect(document.querySelector(".vw-section")).toBeNull();
	});

	it("shows each device with its state and last-seen time, and never a percentage", async () => {
		await mount("/owner");
		expect(devices().map((device) => nameOf(device))).toEqual([
			"Studio laptop Active · 1 min. ago",
			"Reading tablet Active · 1 hr. ago",
			"client-phone Access removed · No activity yet",
		]);
		// The age is a time element. Its title has the exact time.
		const seen = devices()[0]?.querySelector("time");
		expect(seen?.getAttribute("datetime")).toBe("2026-01-15T11:59:00.000Z");
		expect(seen?.getAttribute("title")).toBe("2026-01-15 11:59");
		expect(section("Devices").textContent).not.toMatch(/%/);
		expect(
			section("Devices").querySelector("progress,[role=progressbar]"),
		).toBe(null);
		// The indicator shows a state: on for a device with an active grant.
		expect(
			devices().map((device) =>
				device.querySelector(".vw-dial")?.classList.contains("is-live"),
			),
		).toEqual([true, true, false]);
	});

	it("opens the details of a device", async () => {
		await mount("/owner");
		await click(devices()[1] as HTMLElement);
		expect(location.pathname).toBe("/owner/clients/client-tablet/grants");
	});

	it("has no selector of the device view: the Profile has it", async () => {
		await mount("/owner");
		expect(
			document.querySelector('[role="group"][aria-label="Device view"]'),
		).toBeNull();
		expect(allByRole("button", /rings|Bars/)).toEqual([]);
	});

	it("shows the devices in each of the three views that the Profile sets", async () => {
		await mount("/owner");
		expect(document.querySelector(".vw-devices")?.className).toBe(
			"vw-devices vw-devices--compact",
		);
		localStorage.setItem("vw-sync-view", "bars");
		await mount("/owner");
		expect(document.querySelector(".vw-devices")?.className).toBe(
			"vw-devices vw-devices--bars",
		);
		expect(
			devices().map((device) =>
				device.querySelector(".vw-track")?.classList.contains("is-active"),
			),
		).toEqual([true, true, false]);
		expect(devices().map((device) => nameOf(device))[2]).toBe(
			"client-phone Access removed · No activity yet",
		);
		localStorage.setItem("vw-sync-view", "large");
		await mount("/owner");
		expect(document.querySelector(".vw-devices")?.className).toBe(
			"vw-devices vw-devices--large",
		);
	});

	it("says when no device is among the clients that it read, and when the list has only a part of the devices", async () => {
		const server = fakeServer();
		server.onRead("/clients", {
			clients: clients().clients.filter((item) => item.kind !== "device"),
			next_cursor: "v1:32",
		});
		await mount("/owner", { server });
		expect(section("Devices").textContent).toBe(
			"DevicesNo device is among the first 2 clients.",
		);
		server.onRead("/clients", { ...clients(), next_cursor: "v1:32" });
		await mount("/owner", { server });
		expect(section("Devices").textContent).toContain(
			"This list has only the devices among the first 5 clients.",
		);
	});

	it("offers a retry in a section that did not load, and shows the section after it", async () => {
		const server = fakeServer();
		server.onRead("/clients", () => refused("unavailable", 503));
		await mount("/owner", { server });
		const notice = byRole("status", undefined, section("Devices"));
		server.onRead("/clients", clients());
		await click(byRole("button", "Try again", notice));
		expect(devices()).toHaveLength(3);
	});

	it("shows the requests of the last 24 hours as a chart, one place for each hour, REST and MCP stacked", async () => {
		await mount("/owner", { server: craftedServer() });
		const part = section("Requests");
		expect(byRole("heading", "Requests by hour", part).tagName).toBe("H3");
		// The two observed hours have a bar. The 22 absent hours have none, and never a zero mark.
		expect(part.querySelectorAll("[data-hour]")).toHaveLength(2);
		expect(part.querySelector(".vw-chart-zero")).toBeNull();
		expect(part.querySelectorAll("[data-hour] .is-hatched")).toHaveLength(2);
		const legend = part.querySelector(
			'[aria-label="Series of Requests by hour"]',
		) as HTMLElement;
		expect(Array.from(legend.children, (item) => nameOf(item))).toEqual([
			"Plugin",
			"Agents",
		]);
		// The flat numbers of the day are gone.
		expect(part.querySelector("dl")).toBeNull();
		expect(byRole("button", "Help: Requests by hour", part)).toBeTruthy();
	});

	it("reads one hour of the requests chart with the keyboard, and says when an hour has no data", async () => {
		await mount("/owner", { server: craftedServer() });
		const control = reader();
		expect(control.getAttribute("aria-label")).toBe(
			"Requests by hour. Use the arrow keys to read one bar.",
		);
		expect(control.tabIndex).toBe(0);
		expect(control.getAttribute("aria-valuemax")).toBe("23");
		await act(async () => {
			control.focus();
		});
		expect(control.getAttribute("aria-valuetext")).toBe(
			"Jan 15, 12:00: plugin 1,241, agents 3, total 1,244",
		);
		await press("ArrowLeft", control);
		expect(control.getAttribute("aria-valuetext")).toBe(
			"Jan 15, 11:00: No data for this time",
		);
		expect(control.getAttribute("aria-valuetext")).not.toMatch(/\b0\b.*total/);
		await press("ArrowLeft", control);
		expect(control.getAttribute("aria-valuetext")).toBe(
			"Jan 15, 10:00: plugin 12, agents 1, total 13",
		);
	});

	it("gives a screen reader the hours with data as a table, out of the layout", async () => {
		await mount("/owner", { server: craftedServer() });
		const table = section("Requests").querySelector("table") as HTMLElement;
		expect(table.closest(".vw-sr")).toBeTruthy();
		expect(textOf(table.querySelector("caption") as HTMLElement)).toBe(
			"Requests by hour: times with data",
		);
		expect(
			Array.from(table.querySelectorAll("tbody tr"), (row) =>
				Array.from(row.querySelectorAll("td"), (cell) => cell.textContent),
			),
		).toEqual([
			["12", "1", "13"],
			["1,241", "3", "1,244"],
		]);
	});

	it("adds the requests of the hours with data, and links to all measurements", async () => {
		await mount("/owner", { server: craftedServer() });
		const part = section("Requests");
		expect(textOf(part)).toContain(
			"Last 24 hours: 1,253 sync requests from the plugin and 4 requests from agents, in the hours with data.",
		);
		await click(byRole("link", "See all measurements", part));
		expect(location.pathname).toBe("/owner/measurements");
	});

	it("says in the help of the chart that the service can count fewer requests than the real number", async () => {
		await mount("/owner", { server: craftedServer() });
		const button = byRole("button", "Help: Requests by hour");
		await act(async () => {
			button.focus();
		});
		expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(
			"Requests that the service recorded in the time of each bar. The real number can be higher, because the service does not record each request. A place without a bar has no data. That does not mean zero requests.",
		);
	});

	it("says which hour has the newest data of the chart", async () => {
		await mount("/owner", { server: craftedServer() });
		// The clock is 12:00 UTC. The newest hour with data starts at 12:00 UTC.
		expect(textOf(section("Requests"))).toContain(
			"Last 24 hours: 1,253 sync requests from the plugin and 4 requests from agents, in the hours with data. The newest hour with data starts at 2026-01-15 12:00.",
		);
	});

	it("says that the last 24 hours have no data, and never shows a zero", async () => {
		const server = fakeServer();
		server.onRead("/measurements/history", (_body, path) =>
			historyOf(path, "empty"),
		);
		await mount("/owner", { server });
		const part = section("Requests");
		expect(textOf(part)).toContain("No data in this range yet");
		expect(part.textContent).not.toMatch(/\d+ REST/);
		expect(reader()).toBeNull();
		expect(byRole("link", "See all measurements", part)).toBeTruthy();
	});

	it("says that the stored data of the hours is not valid, and adds no requests, when no hour is observed", async () => {
		const server = fakeServer();
		server.onRead("/measurements/history", (_body, path) => {
			const answer = historyOf(path, "empty");
			return {
				...answer,
				hours: [
					{
						hour_start: answer.to - HOUR,
						status: "unknown",
						reason: "invalid_state",
					},
				],
			};
		});
		await mount("/owner", { server });
		const part = section("Requests");
		expect(part.textContent).not.toMatch(/\d+ REST/);
		await act(async () => {
			reader().focus();
		});
		expect(reader().getAttribute("aria-valuetext")).toBe(
			"Jan 15, 12:00: The stored data of this time is not valid",
		);
	});

	it("shows the clients of the listed page by kind as one divided bar, with the counts in a legend", async () => {
		await mount("/owner");
		const part = section("Clients by kind");
		const legend = byRole("list", "Clients by kind", part);
		// Each entry has an icon and a text, so the color of its key is not the only sign.
		expect(Array.from(legend.children, (item) => textOf(item))).toEqual([
			"Computer 1",
			"Tablet 1",
			"Other device 1",
			"Agent 1",
			"App 1",
		]);
		expect(Array.from(legend.children, (item) => iconOf(item))).toEqual([
			ICON_PATHS.laptop,
			ICON_PATHS.tablet,
			ICON_PATHS.devices,
			ICON_PATHS.agent,
			ICON_PATHS.app,
		]);
		// The bar has one part for each kind, in the order of the legend, and is decoration.
		const bar = part.querySelector("svg.vw-kinds-bar") as SVGElement;
		expect(bar.getAttribute("aria-hidden")).toBe("true");
		expect(
			Array.from(bar.querySelectorAll("rect"), (rect) =>
				rect.getAttribute("width"),
			),
		).toEqual(["20%", "20%", "20%", "20%", "20%"]);
		expect(
			Array.from(bar.querySelectorAll("rect"), (rect) =>
				rect.getAttribute("x"),
			),
		).toEqual(["0%", "20%", "40%", "60%", "80%"]);
		// Each key of the legend has the look of its part of the bar.
		expect(
			Array.from(legend.querySelectorAll(".vw-kinds-key rect"), (rect) =>
				rect.getAttribute("class"),
			),
		).toEqual(
			Array.from(bar.querySelectorAll("rect"), (rect) =>
				rect.getAttribute("class"),
			),
		);
		// Each part has its own category color, and the key of the legend has the same one.
		expect(
			Array.from(bar.querySelectorAll("rect"), (rect) =>
				rect.getAttribute("class"),
			),
		).toEqual(
			[0, 1, 2, 3, 4].map((index) => `vw-kinds-part vw-kinds-part--${index}`),
		);
		for (let index = 0; index < 7; index += 1)
			expect(APP_CSS).toContain(
				`.vw-kinds-part--${index}{fill:var(--vw-category-${index + 1})}`,
			);
		expect(APP_CSS).not.toContain("fill-opacity:.8");
		// The flat counts are gone.
		expect(part.querySelector("dl")).toBeNull();
		// The read has each client, so the counts need no note.
		expect(part.textContent).not.toMatch(/Counts of|first page|listed/i);
		await click(byRole("link", "Manage clients", part));
		expect(location.pathname).toBe("/owner/clients");
	});

	it("gives each kind a part of the bar as wide as its count, and no part for a kind without a client", async () => {
		const server = fakeServer();
		server.onRead("/clients", {
			clients: [
				client({ client_id: "c-1", name: "Synthetic phone" }),
				client({ client_id: "c-2", name: "Second phone" }),
				client({ client_id: "c-3", name: "Third phone" }),
				client({ client_id: "c-4", name: "Legacy", kind: null }),
			],
			next_cursor: null,
		});
		await mount("/owner", { server });
		const part = section("Clients by kind");
		expect(
			Array.from(byRole("list", "Clients by kind", part).children, (item) =>
				textOf(item),
			),
		).toEqual(["Phone 3", "Unknown kind 1"]);
		expect(
			Array.from(part.querySelectorAll("svg.vw-kinds-bar rect"), (rect) =>
				rect.getAttribute("width"),
			),
		).toEqual(["75%", "25%"]);
	});

	it("gives the parts of the bar widths that add to exactly 100 percent", async () => {
		const server = fakeServer();
		server.onRead("/clients", {
			clients: [
				client({ client_id: "c-1", name: "Studio laptop" }),
				client({ client_id: "c-2", name: "Synthetic phone" }),
				client({ client_id: "c-3", name: "Reading tablet" }),
			],
			next_cursor: null,
		});
		await mount("/owner", { server });
		const parts = Array.from(
			section("Clients by kind").querySelectorAll("svg.vw-kinds-bar rect"),
		);
		// Each edge is a rounded share, so a part ends where the next part starts.
		expect(parts.map((part) => part.getAttribute("x"))).toEqual([
			"0%",
			"33.3%",
			"66.7%",
		]);
		expect(parts.map((part) => part.getAttribute("width"))).toEqual([
			"33.3%",
			"33.4%",
			"33.3%",
		]);
	});

	it("says how many clients the counts cover when more clients exist", async () => {
		const server = fakeServer();
		server.onRead("/clients", {
			clients: Array.from({ length: 32 }, (_, index) =>
				client({ client_id: `client-app-${index}`, kind: "app" }),
			),
			next_cursor: "v1:32",
		});
		await mount("/owner", { server });
		const part = section("Clients by kind");
		expect(textOf(part)).toContain(
			"These numbers count the first 32 clients only.",
		);
		expect(part.textContent).not.toMatch(/page/i);
	});

	it("names the time zone of the chart hours: the device, or the Profile when the owner saved one", async () => {
		await mount("/owner", { server: craftedServer() });
		expect(textOf(section("Requests"))).toContain(
			"Hours and days show in the time zone of this device.",
		);
		const server = craftedServer();
		servePreferences(server, {
			revision: 4,
			theme: null,
			language: "en",
			time_zone: "Asia/Kolkata",
		});
		await mount("/owner", { server });
		expect(textOf(section("Requests"))).toContain(
			"Hours and days show in the time zone of your Profile (Asia/Kolkata).",
		);
		expect(textOf(section("Requests"))).not.toContain("of this device");
	});

	it("says that the page has no client, and draws no bar", async () => {
		const server = fakeServer();
		server.onRead("/clients", { clients: [], next_cursor: null });
		await mount("/owner", { server });
		const part = section("Clients by kind");
		expect(part.querySelector("svg.vw-kinds-bar")).toBeNull();
		expect(textOf(part)).toContain("No connected clients.");
	});

	it("shows the icon of the kind of each device in the rings and in the bar rows", async () => {
		const server = fakeServer();
		server.onRead("/clients", {
			clients: [
				client({ client_id: "c-phone", name: "Obsidian · iPhone" }),
				client({ client_id: "c-tablet", name: "Reading tablet" }),
				client({ client_id: "c-laptop", name: "Studio laptop" }),
				client({ client_id: "c-plain", name: "Synthetic" }),
			],
			next_cursor: null,
		});
		await mount("/owner", { server });
		const expected = [
			ICON_PATHS.phone,
			ICON_PATHS.tablet,
			ICON_PATHS.laptop,
			ICON_PATHS.devices,
		];
		for (const view of ["compact", "large", "bars"]) {
			localStorage.setItem("vw-sync-view", view);
			await mount("/owner", { server });
			expect(devices().map(iconOf), view).toEqual(expected);
		}
		// The details of a device have the same icon before the name.
		await click(devices()[0] as HTMLElement);
		expect(location.pathname).toBe("/owner/clients/c-phone/grants");
		expect(
			iconOf(byRole("dialog", "Obsidian · iPhone").querySelector("h2")),
		).toBe(ICON_PATHS.phone);
	});

	it("tells two devices with one name apart by a short id, and adds no id to another device", async () => {
		const server = fakeServer();
		server.onRead("/clients", {
			clients: [
				client({
					client_id: "synthetic-0001-alpha9",
					name: "Obsidian · iPhone",
				}),
				client({
					client_id: "synthetic-0002-alpha9",
					name: "Obsidian · iPhone",
					last_seen_at: null,
				}),
				client({ client_id: "synthetic-0003-gamma7", name: "Studio laptop" }),
			],
			next_cursor: null,
		});
		await mount("/owner", { server });
		for (const view of ["compact", "large", "bars"]) {
			localStorage.setItem("vw-sync-view", view);
			await mount("/owner", { server });
			// The name is alone in the element that cuts a long text. The short id is outside
			// it, in an element that no rule cuts, so a long name cannot hide the id.
			expect(
				devices().map((device) => textOf(device.querySelector("b") as Element)),
				view,
			).toEqual(["Obsidian · iPhone", "Obsidian · iPhone", "Studio laptop"]);
			const ids = devices().map((device) =>
				device.querySelector(".vw-device-id"),
			);
			expect(
				ids.map((id) => id?.textContent ?? null),
				view,
			).toEqual(["…1-alpha9", "…2-alpha9", null]);
			for (const id of ids) expect(id?.closest("b") ?? null, view).toBeNull();
			expect(
				devices().map((device) => nameOf(device)),
				view,
			).toEqual(
				view === "bars"
					? [
							"Obsidian · iPhone …1-alpha9 · Active · 1 min. ago",
							"Obsidian · iPhone …2-alpha9 · Active · No activity yet",
							"Studio laptop Active · 1 min. ago",
						]
					: [
							"Obsidian · iPhone …1-alpha9 Active · 1 min. ago",
							"Obsidian · iPhone …2-alpha9 Active · No activity yet",
							"Studio laptop Active · 1 min. ago",
						],
			);
		}
		// The id wraps and no rule cuts it: the two-line limit is on the name only.
		expect(APP_CSS).toContain(
			".vw-devices .vw-device-id{white-space:normal;overflow:visible;overflow-wrap:anywhere;font:var(--vw-text-xs)/1.5 var(--vw-font-mono)}",
		);
		expect(APP_CSS).not.toContain(".vw-devices b span");
	});

	it("shows exactly two rings in a row on a phone, in the compact and in the large view", () => {
		const phone = APP_CSS.slice(
			APP_CSS.lastIndexOf("@media (max-width:700px){"),
		);
		expect(phone).toContain(
			".vw-devices--compact,.vw-devices--large{grid-template-columns:repeat(2,minmax(0,1fr))}",
		);
		// Each width has the ring above its name, and a name gets a second line before it is cut.
		expect(APP_CSS).toContain(
			".vw-devices--compact .vw-device{flex-direction:column;gap:9px}",
		);
		expect(APP_CSS).toContain(
			".vw-devices .vw-caption b{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;white-space:normal;overflow-wrap:anywhere}",
		);
		expect(APP_CSS).not.toMatch(
			/\.vw-devices--compact \.vw-device\{flex-direction:row/,
		);
		// Each ring starts at the top of its row, so a short caption does not move its ring down.
		expect(APP_CSS).toContain(
			".vw-devices--compact .vw-device,.vw-devices--large .vw-device{justify-content:flex-start}",
		);
		// A wider window keeps as many rings in a row as fit.
		expect(APP_CSS.slice(0, APP_CSS.indexOf("@media"))).not.toContain(
			"repeat(2,minmax(0,1fr))",
		);
	});

	it("shows each text in Spanish", async () => {
		document.documentElement.lang = "es";
		await mount("/owner");
		expect(byRole("heading", "Resumen")).toBeTruthy();
		expect(byRole("heading", "Requiere atención")).toBeTruthy();
		expect(
			nameOf(
				byRole("list", undefined, section("Requiere atención"))
					.children[0] as Element,
			),
		).toBe(
			"El retiro de 1 permiso no está completo. Abre Clientes y elige Retirar acceso otra vez. Revisar",
		);
	});

	it("shows the requests chart and the kinds of the clients in Spanish", async () => {
		document.documentElement.lang = "es";
		await mount("/owner", { server: craftedServer() });
		const part = section("Solicitudes");
		expect(byRole("heading", "Solicitudes por hora", part)).toBeTruthy();
		expect(textOf(part)).toContain(
			"Últimas 24 horas: 1.253 solicitudes de sincronización del plugin y 4 solicitudes de agentes, en las horas con datos.",
		);
		expect(byRole("link", "Ver todas las mediciones", part)).toBeTruthy();
		expect(
			Array.from(byRole("list", "Clientes por tipo").children, (item) =>
				textOf(item),
			),
		).toEqual([
			"Computadora 1",
			"Tableta 1",
			"Otro dispositivo 1",
			"Agente 1",
			"Aplicación 1",
		]);
	});
});

describe("focus after a navigation", () => {
	/** Send one event of a pointer or of the keyboard to the document. */
	function input(type: "pointerdown" | "keydown"): void {
		document.dispatchEvent(
			type === "keydown"
				? new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
				: new MouseEvent("pointerdown", { bubbles: true }),
		);
	}

	it("moves the focus to the page title, which is not a Tab stop", async () => {
		await mount("/owner/clients");
		await click(byRole("link", "Overview", byRole("navigation")));
		const title = byRole("heading", "Overview");
		expect(document.activeElement).toBe(title);
		expect(title.tabIndex).toBe(-1);
		expect(title.getAttribute("tabindex")).toBe("-1");
	});

	it("marks the title as quiet for a pointer, so no focus ring shows", async () => {
		await mount("/owner/clients");
		input("pointerdown");
		await click(byRole("link", "Overview", byRole("navigation")));
		const title = byRole("heading", "Overview");
		expect(document.activeElement).toBe(title);
		expect(title.hasAttribute("data-quiet")).toBe(true);
		// The ring of the title is a `:focus-visible` rule, and the quiet mark removes it.
		expect(APP_CSS).toContain(
			".vw-heading h1[data-quiet]:focus-visible{outline:none}",
		);
		expect(APP_CSS).not.toMatch(/\.vw-heading h1:focus\{/);
	});

	it("keeps the focus ring of the title for the keyboard", async () => {
		await mount("/owner/clients");
		input("pointerdown");
		input("keydown");
		await click(byRole("link", "Overview", byRole("navigation")));
		const title = byRole("heading", "Overview");
		expect(document.activeElement).toBe(title);
		expect(title.hasAttribute("data-quiet")).toBe(false);
		// A later focus that a pointer starts is quiet again.
		title.blur();
		input("pointerdown");
		title.focus();
		expect(title.hasAttribute("data-quiet")).toBe(true);
	});
});
