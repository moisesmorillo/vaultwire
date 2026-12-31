import { formatHour, formatInteger } from "@console/format";
import { createTranslator } from "@console/i18n";
import {
	type HistoryFill,
	historyOf,
	measurements,
} from "@console/test-fixtures/data";
import {
	allByRole,
	blocked,
	byRole,
	cellText,
	choose,
	click,
	mainText,
	mount,
	nameOf,
	press,
	rowOf,
	settle,
	textOf,
} from "@console/test-fixtures/mount";
import {
	fakeServer,
	gate,
	refused,
	servePreferences,
} from "@console/test-fixtures/server";
import type {
	MeasurementHistoryHour,
	MeasurementResponse,
} from "@vaultwire/protocol";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Length of one hour in milliseconds. */
const HOUR = 3_600_000;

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

/** Mount the screen with a history that has `fill` data in each range. */
async function mountFilled(fill: HistoryFill, path = "/owner/measurements") {
	const server = fakeServer();
	server.onRead("/measurements/history", (_body, read) =>
		historyOf(read, fill),
	);
	return mount(path, { server });
}

/** Texts of the items of a named list. */
function items(label: string): string[] {
	const list = document.querySelector(`[aria-label="${label}"]`);
	return Array.from(list?.children ?? [], (item) => nameOf(item));
}

/** Each term of a named description list with its description. */
function pairs(label: string): string[] {
	const list = document.querySelector(`dl[aria-label="${label}"]`);
	return Array.from(list?.querySelectorAll("dt") ?? [], (term) =>
		`${textOf(term)} ${textOf(term.nextElementSibling as Element)}`.trim(),
	);
}

/** The range, in hours, and the client flag of each history read, in order. */
function historyReads(reads: readonly string[]) {
	return reads
		.filter((path) => path.startsWith("/measurements/history?"))
		.map((path) => {
			const query = new URLSearchParams(path.split("?")[1]);
			const from = Number(query.get("from"));
			const to = Number(query.get("to"));
			return {
				hours: (to - from) / HOUR,
				clients: query.get("clients"),
				to,
				from,
			};
		});
}

/** The block of one chart, found by its title. */
function chart(title: string): HTMLElement {
	return byRole("heading", title).closest(".vw-chart") as HTMLElement;
}

/** The control of a chart that reads one hour with the keyboard. */
function reader(title: string): HTMLElement {
	return chart(title).querySelector('[role="slider"]') as HTMLElement;
}

/** The help button of a subject. */
function help(subject: string): HTMLElement {
	return byRole("button", `Help: ${subject}`);
}

/** The help text that shows now. `null` when none shows. */
function tip(): string | null {
	const found = document.querySelectorAll('[role="tooltip"]');
	expect(found.length).toBeLessThanOrEqual(1);
	return found[0] ? textOf(found[0]) : null;
}

/** Move the focus to an element, or away from it, and wait. */
async function focus(element: HTMLElement, on = true): Promise<void> {
	await act(async () => {
		if (on) element.focus();
		else element.blur();
	});
	await settle();
}

/** Press a pointer down on an element and wait. */
async function pointerDown(element: Element): Promise<void> {
	await act(async () => {
		element.dispatchEvent(new Event("pointerdown", { bubbles: true }));
	});
	await settle();
}

/** One observed hour of a crafted history. */
function hour(
	start: number,
	rest: number,
	mcp: number,
	latency: { max: number; p95: number | null } | null,
): MeasurementHistoryHour {
	return {
		hour_start: start,
		status: "observed",
		requests_rest: rest,
		requests_mcp: mcp,
		feed_latency: {
			unit: "milliseconds",
			sample_count: latency ? 38 : 0,
			max: latency?.max ?? null,
			p95_upper_bound: latency?.p95 ?? null,
			// Each sample is in the bucket of the p95, as an answer of the server can have it.
			bucket_counts: Array.from({ length: 13 }, (_, index) =>
				latency && index === (latency.p95 === null ? 12 : 3) ? 38 : 0,
			),
		},
		clients: [
			{ client_id: "client-laptop", requests_rest: rest, requests_mcp: 0 },
			{ client_id: "client-agent", requests_rest: 0, requests_mcp: mcp },
		],
		other_clients: { requests_rest: 0, requests_mcp: 0 },
	};
}

/**
 * Mount the screen with a history of four known hours at the end of the range: the last hour,
 * a slow hour with a p95 above the last bound, an hour with a bad row and an hour without a
 * feed sample.
 */
async function mountCrafted(path = "/owner/measurements") {
	const server = fakeServer();
	server.onRead("/measurements/history", (_body, read) => {
		const base = historyOf(read, "empty");
		return {
			...base,
			hours: [
				hour(base.to - 6 * HOUR, 7, 0, null),
				{
					hour_start: base.to - 4 * HOUR,
					status: "unknown",
					reason: "invalid_state",
				},
				hour(base.to - 3 * HOUR, 12, 1, { max: 41_000, p95: null }),
				hour(base.to - HOUR, 41, 3, { max: 64, p95: 50 }),
			],
		};
	});
	const mounted = await mount(path, { server });
	const to = historyReads(server.reads)[0]?.to ?? 0;
	/** Label of the hour that starts `back` hours before the end of the range. */
	const label = (back: number) =>
		formatHour(createTranslator("en"), to - back * HOUR, undefined).full;
	return { ...mounted, label, to };
}

describe("measurements screen", () => {
	it("shows the numbers of the day as the metric cards of each other list screen", async () => {
		await mount("/owner/measurements");
		const group = document.querySelector(
			"#vw-main .vw-metric-group",
		) as Element;
		const list = group.firstElementChild as Element;
		expect(list.tagName).toBe("DL");
		expect(list.className).toBe("vw-metrics");
		expect(list.getAttribute("aria-label")).toMatch(/\d{4}-\d\d-\d\d/);
		const cards = Array.from(list.children);
		expect(cards).toHaveLength(4);
		for (const card of cards) {
			expect(card.className).toBe("vw-metric");
			expect(card.querySelector("dt button")).toBeTruthy();
			expect(card.querySelector("dd .vw-metric-value")).toBeTruthy();
		}
		// The picture of the read slots is the note of its card.
		expect(
			cards[3]?.querySelector("dd .vw-metric-note .vw-meter"),
		).toBeTruthy();
		// The old strip, which shared its rules with the page, is not on the screen.
		expect(document.querySelector("#vw-main .vw-stats")).toBeNull();
	});

	it("shows the heading and the freshness of the request data", async () => {
		await mount("/owner/measurements");
		expect(byRole("heading", "Service measurements").tagName).toBe("H1");
		expect(mainText()).toContain("Up to date");
	});

	it("shows the numbers of today without a note about the kind of observation", async () => {
		await mount("/owner/measurements");
		expect(items("UTC day 2026-01-15")).toEqual([
			"Sync from the plugin 1.2k",
			"Requests from agents 290",
			"Sync response time 42 ms",
			"Reads in progress 2 of 6",
		]);
		// The kind of observation is a diagnostic fact now, not a note below each number.
		const today = document.querySelector('[aria-label="UTC day 2026-01-15"]');
		expect(textOf(today as Element)).not.toMatch(/lower bound|observed|fresh/i);
	});

	it("keeps the meter of the read slots, one part for each slot", async () => {
		await mount("/owner/measurements");
		const meter = document.querySelector('.vw-meter[role="img"]');
		expect(meter?.getAttribute("aria-label")).toBe("2 of 6 reads in progress");
		expect(meter?.children).toHaveLength(6);
		expect(meter?.querySelectorAll(".is-held")).toHaveLength(2);
	});

	it("shows unknown for each value of today that the server does not have", async () => {
		await mountWith((view) => {
			view.requests.rest_count = null;
			view.requests.mcp_count = null;
			view.feed_latency.p95 = null;
			delete (view as { worker_isolate?: unknown }).worker_isolate;
		});
		expect(items("UTC day 2026-01-15")).toEqual([
			"Sync from the plugin Unknown",
			"Requests from agents Unknown",
			"Sync response time Unknown",
			"Reads in progress Unknown",
		]);
		expect(
			document
				.querySelector('.vw-meter[role="img"]')
				?.getAttribute("aria-label"),
		).toBe("The number of reads in progress is unknown");
	});

	it("marks stale request data", async () => {
		await mountWith((view) => {
			view.requests.stale = true;
			view.feed_latency.stale = true;
		});
		expect(mainText()).toContain("Old data");
		expect(pairs("Diagnostics")).toContain("Request data Measured, old");
		expect(pairs("Diagnostics")).toContain("Response time data Measured, old");
	});
});

describe("range of the history", () => {
	it("reads the last 24 hours with the client counts at the start", async () => {
		const before = Date.now();
		const { server } = await mount("/owner/measurements");
		const reads = historyReads(server.reads);
		expect(reads).toHaveLength(1);
		expect(reads[0]).toMatchObject({ hours: 24, clients: "1" });
		// The window ends at the end of the current hour, at a whole hour.
		const to = reads[0]?.to ?? 0;
		expect(to % HOUR).toBe(0);
		expect(to).toBeGreaterThan(before);
		expect(to - HOUR).toBeLessThanOrEqual(Date.now());
		expect(byRole("button", "24 hours").getAttribute("aria-pressed")).toBe(
			"true",
		);
		expect(location.search).toBe("");
	});

	it("reads 7 days and puts the range in the URL when the owner selects it", async () => {
		const { server } = await mount("/owner/measurements");
		server.reads.length = 0;
		await click(byRole("button", "7 days"));
		expect(location.pathname + location.search).toBe(
			"/owner/measurements?range=7d",
		);
		expect(historyReads(server.reads)).toMatchObject([
			{ hours: 168, clients: "1" },
		]);
		expect(byRole("button", "7 days").getAttribute("aria-pressed")).toBe(
			"true",
		);
		expect(byRole("button", "24 hours").getAttribute("aria-pressed")).toBe(
			"false",
		);
		// The read of today does not run again for a new range.
		expect(server.reads.filter((path) => path === "/measurements")).toEqual([]);
	});

	it("reads 30 days without clients, and the last 7 days with clients, from a URL with that range", async () => {
		const { server } = await mount("/owner/measurements?range=30d");
		expect(byRole("button", "30 days").getAttribute("aria-pressed")).toBe(
			"true",
		);
		const reads = historyReads(server.reads);
		expect(reads).toMatchObject([
			{ hours: 720, clients: "0" },
			{ hours: 168, clients: "1" },
		]);
		expect(reads[0]?.to).toBe(reads[1]?.to);
		expect(textOf(chart("Requests by client"))).toContain(
			"This chart shows the last 7 days. The service gives client counts for at most 7 days.",
		);
	});

	it("goes back to 24 hours without a range in the URL", async () => {
		await mount("/owner/measurements?range=7d");
		await click(byRole("button", "24 hours"));
		expect(location.pathname + location.search).toBe("/owner/measurements");
	});

	it("drops a late answer of a range that the owner left", async () => {
		const server = fakeServer();
		const held = gate();
		server.onRead("/measurements/history", (_body, read) =>
			historyReads([read])[0]?.hours === 24 ? held.answer() : historyOf(read),
		);
		await mount("/owner/measurements", { server });
		expect(allByRole("status", "Loading…")).toHaveLength(1);
		await click(byRole("button", "7 days"));
		const rows = chart("Requests for each 6 hours").querySelectorAll(
			"tbody tr",
		).length;
		// 7 days have 28 bins of 6 hours or more, and 24 hours have at most 24.
		expect(rows).toBeGreaterThan(24);
		const to = historyReads(server.reads)[0]?.to ?? 0;
		held.open(historyOf(`?from=${to - 24 * HOUR}&to=${to}&clients=1`, "empty"));
		await settle();
		expect(mainText()).not.toContain("No data in this range yet");
		expect(
			chart("Requests for each 6 hours").querySelectorAll("tbody tr"),
		).toHaveLength(rows);
	});

	it("says that the history did not load, and keeps the numbers of today", async () => {
		const server = fakeServer();
		server.onRead("/measurements/history", () => refused("unavailable", 503));
		await mount("/owner/measurements", { server });
		const notice = allByRole("status").find((status) =>
			status.textContent?.includes("The history did not load."),
		);
		expect(notice).toBeTruthy();
		expect(allByRole("alert")).toHaveLength(0);
		expect(items("UTC day 2026-01-15")).toHaveLength(4);
		expect(allByRole("heading", "Requests by hour")).toHaveLength(0);
	});
});

describe("history charts", () => {
	it("says that a range has no data, with the time that the service keeps the history", async () => {
		await mountFilled("empty");
		expect(byRole("heading", "No data in this range yet")).toBeTruthy();
		expect(mainText()).toContain(
			"The service keeps one record for each hour that has a request, for 30 days.",
		);
		expect(document.querySelectorAll(".vw-chart svg")).toHaveLength(0);
		expect(allByRole("heading", "Requests by hour")).toHaveLength(0);
		// The range stays, so the owner can look at a longer one.
		expect(byRole("button", "7 days")).toBeTruthy();
	});

	it("draws one bar for each hour of 24 hours, for each 6 hours of 7 days and for each day of 30 days", async () => {
		await mountFilled("full");
		/** Count of the places of a chart, from the range of its reader. */
		const places = (title: string) =>
			Number(reader(title).getAttribute("aria-valuemax")) + 1;
		expect(places("Requests by hour")).toBe(24);
		expect(places("Sync response time by hour")).toBe(24);
		await click(byRole("button", "7 days"));
		// A range that does not start at a multiple of 6 hours has one short bin more.
		expect([28, 29]).toContain(places("Requests for each 6 hours"));
		expect(
			byRole("heading", "Sync response time for each 6 hours"),
		).toBeTruthy();
		await click(byRole("button", "30 days"));
		expect([30, 31]).toContain(places("Requests by day"));
		expect(byRole("heading", "Sync response time by day")).toBeTruthy();
		// A bar of some hours says how many of its hours have data.
		const control = reader("Requests by day");
		await focus(control);
		// The last day is the current one. The range cuts it, and the text says so: its hours
		// are a part of 24, not a complete count.
		expect(control.getAttribute("aria-valuetext")).toMatch(
			/: plugin [\d,]+, agents [\d,]+, total [\d,]+, hours with data: \d+ of 24$/,
		);
		await press("ArrowLeft", control);
		expect(control.getAttribute("aria-valuetext")).toMatch(
			/hours with data: \d+ of 2[345]$/,
		);
		expect(
			Array.from(
				chart("Requests by day").querySelectorAll("thead th"),
				(cell) => cell.textContent,
			),
		).toEqual(["Time", "Plugin", "Agents", "Total", "Hours with data"]);
	});

	it("names each series in a legend and marks the second one with a pattern, not with color only", async () => {
		await mountFilled("full");
		expect(items("Series of Requests by hour")).toEqual(["Plugin", "Agents"]);
		const requests = chart("Requests by hour");
		expect(
			requests.querySelectorAll(".vw-chart-bar.is-hatched").length,
		).toBeGreaterThan(0);
		expect(requests.querySelector("pattern")).toBeTruthy();
		expect(items("Series of Sync response time by hour")).toEqual([
			"Time for 95 of 100 responses",
			"Up to the slowest response",
		]);
	});

	it("leaves a gap for an hour without data and gives it no row in the table", async () => {
		const { label } = await mountCrafted();
		const requests = chart("Requests by hour");
		// Three observed hours have a mark. The bad hour and the 20 absent hours have none.
		expect(requests.querySelectorAll("[data-hour]")).toHaveLength(3);
		const table = requests.querySelector("table") as HTMLElement;
		expect(table.closest(".vw-sr")).toBeTruthy();
		expect(textOf(table.querySelector("caption") as HTMLElement)).toBe(
			"Requests by hour: times with data",
		);
		expect(
			Array.from(table.querySelectorAll("tbody tr"), (row) =>
				Array.from(row.children, (cell) => cell.textContent),
			),
		).toEqual([
			[label(6), "7", "0", "7"],
			[label(4), "The stored data of this time is not valid"],
			[label(3), "12", "1", "13"],
			[label(1), "41", "3", "44"],
		]);
	});

	it("shows a p95 above the last bound of the server in words, with that bound", async () => {
		const { label } = await mountCrafted();
		const table = chart("Sync response time by hour").querySelector(
			"table",
		) as HTMLElement;
		expect(
			Array.from(table.querySelectorAll("tbody tr"), (row) =>
				Array.from(row.children, (cell) => cell.textContent),
			),
		).toEqual([
			[label(6), "No sync response in this time"],
			[label(4), "The stored data of this time is not valid"],
			[label(3), "above 30 s", "41 s", "38"],
			[label(1), "50 ms", "64 ms", "38"],
		]);
		// The axis has a lane for that hour, named with the same bound.
		expect(textOf(chart("Sync response time by hour"))).toContain("above 30 s");
	});

	it("draws the slowest answer as a band from the p95 line up, not as a second line", async () => {
		await mountCrafted();
		const crafted = chart("Sync response time by hour");
		expect(crafted.querySelectorAll(".vw-chart-line.is-faint")).toHaveLength(0);
		// One hour has a p95 of 50 ms and a slowest answer of 64 ms: one band. The slow hour has
		// its p95 and its slowest answer above the last bound: both are in the lane, with no band.
		expect(
			crafted.querySelectorAll(".vw-chart-svg .vw-chart-band"),
		).toHaveLength(1);
		expect(
			Array.from(
				crafted.querySelectorAll(".vw-legend li"),
				(entry) => entry.textContent,
			),
		).toEqual(["Time for 95 of 100 responses", "Up to the slowest response"]);
	});

	it("draws each band from the place of the slowest answer down to the p95 line", async () => {
		const server = fakeServer();
		// Two hours in a row with one p95 of 50 ms. The slowest answer is 64 ms, then 400 ms.
		server.onRead("/measurements/history", (_body, read) => {
			const base = historyOf(read, "empty");
			return {
				...base,
				hours: [
					hour(base.to - 2 * HOUR, 5, 0, { max: 64, p95: 50 }),
					hour(base.to - HOUR, 5, 0, { max: 400, p95: 50 }),
				],
			};
		});
		await mount("/owner/measurements", { server });
		const latency = chart("Sync response time by hour");
		const [near, far] = Array.from(
			latency.querySelectorAll(".vw-chart-svg .vw-chart-band"),
			(band) => ({
				top: Number(band.getAttribute("y")),
				height: Number(band.getAttribute("height")),
			}),
		);
		if (!near || !far) throw new Error("two bands expected");
		// The line of the two hours is level, at the base of the two bands.
		const line = latency
			.querySelector(".vw-chart-svg .vw-chart-line")
			?.getAttribute("d") as string;
		const level = Number(/^M[\d.]+,([\d.]+)H[\d.]+V\1H[\d.]+$/.exec(line)?.[1]);
		expect(level).toBeGreaterThan(0);
		expect(near.top + near.height).toBeCloseTo(level, 0);
		expect(far.top + far.height).toBeCloseTo(level, 0);
		// A slower answer is higher on the chart: its band starts nearer to the top.
		expect(near.height).toBeGreaterThan(1);
		expect(far.top).toBeLessThan(near.top - 20);
	});

	it("gives a small count a bar that shows", async () => {
		const server = fakeServer();
		server.onRead("/measurements/history", (_body, read) => {
			const base = historyOf(read, "empty");
			return {
				...base,
				hours: [
					hour(base.to - 2 * HOUR, 1, 1, null),
					hour(base.to - HOUR, 5_000, 0, null),
				],
			};
		});
		await mount("/owner/measurements", { server });
		const small = chart("Requests by hour").querySelector(
			".vw-chart-svg g[data-hour]",
		) as Element;
		// One request of 5,000 is less than a tenth of a pixel. Each part still has 2 px.
		const marks = Array.from(small.querySelectorAll(".vw-chart-bar"));
		expect(marks).toHaveLength(2);
		const rest = marks[0] as Element;
		expect(Number(rest.getAttribute("height"))).toBeGreaterThanOrEqual(2);
		expect(marks[1]?.getAttribute("d")).toMatch(/^M/);
	});

	it("keeps the table for a screen reader out of the layout, so it never widens the page", async () => {
		await mountFilled("full");
		for (const title of ["Requests by hour", "Sync response time by hour"]) {
			const table = chart(title).querySelector("table") as HTMLElement;
			// A table grows to its content and ignores a width. The box around it does not.
			expect(table.classList.contains("vw-sr")).toBe(false);
			expect(table.parentElement?.tagName).toBe("DIV");
			expect(table.parentElement?.classList.contains("vw-sr")).toBe(true);
		}
	});

	it("selects the bar under a tap, and keeps it when the pointer of a touch leaves", async () => {
		await mountCrafted();
		const control = reader("Requests by hour");
		/** Send a pointer event of a touch at a horizontal place. */
		const touch = async (type: string, clientX: number) => {
			await act(async () => {
				const event = new Event(type, { bubbles: true });
				Object.assign(event, { clientX, pointerType: "touch" });
				control.dispatchEvent(event);
			});
			await settle();
		};
		// Without layout a chart is 720 px wide: 52 px of axis, then 24 bars of 27.4 px.
		const x = 52 + 7.5 * ((720 - 52 - 10) / 24);
		await touch("pointerdown", x);
		await touch("pointerup", x);
		await touch("pointerleave", x);
		expect(control.getAttribute("aria-valuenow")).toBe("7");
		expect(document.activeElement).toBe(control);
		expect(
			chart("Requests by hour").querySelector(".vw-chart-tip"),
		).toBeTruthy();
	});

	it("closes a readout that the pointer opened with Escape", async () => {
		await mountCrafted();
		const control = reader("Requests by hour");
		await act(async () => {
			const event = new Event("pointermove", { bubbles: true });
			Object.assign(event, { clientX: 300, pointerType: "mouse" });
			control.dispatchEvent(event);
		});
		await settle();
		expect(
			chart("Requests by hour").querySelector(".vw-chart-tip"),
		).toBeTruthy();
		// The control does not have the focus, so the key goes to the document.
		expect(document.activeElement).not.toBe(control);
		await press("Escape");
		expect(chart("Requests by hour").querySelector(".vw-chart-tip")).toBeNull();
	});

	it("reads one hour with the keyboard: the last hour first, then each arrow moves one hour", async () => {
		const { label } = await mountCrafted();
		const control = reader("Requests by hour");
		expect(control.getAttribute("aria-label")).toBe(
			"Requests by hour. Use the arrow keys to read one bar.",
		);
		expect(control.tabIndex).toBe(0);
		expect(chart("Requests by hour").querySelector(".vw-chart-tip")).toBeNull();
		await focus(control);
		expect(control.getAttribute("aria-valuetext")).toBe(
			`${label(1)}: plugin 41, agents 3, total 44`,
		);
		expect(control.getAttribute("aria-valuenow")).toBe("23");
		expect(control.getAttribute("aria-valuemax")).toBe("23");
		const shown = chart("Requests by hour").querySelector(
			".vw-chart-tip",
		) as HTMLElement;
		expect(textOf(shown)).toBe(`${label(1)} Plugin 41 Agents 3 Total 44`);
		await press("ArrowLeft", control);
		expect(control.getAttribute("aria-valuetext")).toBe(
			`${label(2)}: No data for this time`,
		);
		await press("ArrowLeft", control);
		expect(control.getAttribute("aria-valuetext")).toBe(
			`${label(3)}: plugin 12, agents 1, total 13`,
		);
		await press("ArrowRight", control);
		await press("ArrowRight", control);
		await press("ArrowRight", control);
		expect(control.getAttribute("aria-valuenow")).toBe("23");
		await press("Home", control);
		expect(control.getAttribute("aria-valuenow")).toBe("0");
		await press("End", control);
		expect(control.getAttribute("aria-valuenow")).toBe("23");
		await press("Escape", control);
		expect(chart("Requests by hour").querySelector(".vw-chart-tip")).toBeNull();
	});

	it("reads the latency of one hour with the keyboard, also above the last bound", async () => {
		const { label } = await mountCrafted();
		const control = reader("Sync response time by hour");
		await focus(control);
		expect(control.getAttribute("aria-valuetext")).toBe(
			`${label(1)}: 95 of 100 responses took 50 ms or less, slowest 64 ms, 38 responses`,
		);
		await press("ArrowLeft", control);
		await press("ArrowLeft", control);
		expect(control.getAttribute("aria-valuetext")).toBe(
			`${label(3)}: 95 of 100 responses took more than 30 s, slowest 41 s, 38 responses`,
		);
		await press("ArrowLeft", control);
		expect(control.getAttribute("aria-valuetext")).toBe(
			`${label(4)}: The stored data of this time is not valid`,
		);
		await focus(control, false);
		expect(
			chart("Sync response time by hour").querySelector(".vw-chart-tip"),
		).toBeNull();
	});

	it("shows the requests of each client, largest first, with the other clients last", async () => {
		const server = fakeServer();
		server.onRead("/measurements/history", (_body, read) => {
			const base = historyOf(read, "empty");
			const last = hour(base.to - HOUR, 5, 30, null);
			return {
				...base,
				hours: [
					{ ...last, other_clients: { requests_rest: 900, requests_mcp: 0 } },
				],
			};
		});
		await mount("/owner/measurements", { server });
		expect(items("Requests by client")).toEqual([
			"Research agent with a long descriptive name Plugin 0 · Agents 30 30",
			"Studio laptop Plugin 5 · Agents 0 5",
			"Other clients Plugin 900 · Agents 0 900",
		]);
	});

	it("says that the range has no data for the clients when no hour of it is observed, and never a zero", async () => {
		const server = fakeServer();
		// One hour with a bad row and 23 hours without a row: no hour says that requests were zero.
		server.onRead("/measurements/history", (_body, read) => {
			const base = historyOf(read, "empty");
			return {
				...base,
				hours: [
					{
						hour_start: base.to - HOUR,
						status: "unknown",
						reason: "invalid_state",
					},
				],
			};
		});
		await mount("/owner/measurements", { server });
		const text = textOf(chart("Requests by client"));
		expect(text).toContain("No data for this time");
		expect(text).not.toContain("No client made a request");
	});

	it("says that no client made a request only when an observed hour names none", async () => {
		const server = fakeServer();
		server.onRead("/measurements/history", (_body, read) => {
			const base = historyOf(read, "empty");
			return {
				...base,
				hours: [{ ...hour(base.to - HOUR, 0, 0, null), clients: [] }],
			};
		});
		await mount("/owner/measurements", { server });
		expect(textOf(chart("Requests by client"))).toContain(
			"No client made a request in this range.",
		);
	});

	it("keeps the two time charts when the read of the client counts of 30 days fails", async () => {
		const server = fakeServer();
		server.onRead("/measurements/history", (_body, read) =>
			read.includes("clients=1")
				? refused("unavailable", 503)
				: historyOf(read, "full"),
		);
		await mount("/owner/measurements?range=30d", { server });
		expect(byRole("heading", "Requests by day")).toBeTruthy();
		expect(byRole("heading", "Sync response time by day")).toBeTruthy();
		// Only the chart of the clients says that its data did not load.
		const clients = chart("Requests by client");
		expect(textOf(clients)).toContain("The client counts did not load.");
		expect(clients.querySelector('[role="status"]')).toBeTruthy();
		expect(clients.querySelector(".vw-bars")).toBeNull();
		expect(mainText()).not.toContain("The history did not load.");
	});
});

describe("time zone of the measurements", () => {
	/** Mount the screen with one observed hour, and the time zone that the owner saved. */
	async function mountZone(zone: string | null) {
		const server = fakeServer();
		servePreferences(server, {
			revision: 4,
			theme: null,
			language: "en",
			time_zone: zone,
		});
		server.onRead("/measurements/history", (_body, read) => {
			const base = historyOf(read, "empty");
			return { ...base, hours: [hour(base.to - HOUR, 41, 3, null)] };
		});
		await mount("/owner/measurements", { server });
		return { server, to: historyReads(server.reads)[0]?.to ?? 0 };
	}

	it("shows the hours and the days of the charts in the time zone of the Profile, and says so", async () => {
		const { to } = await mountZone("Asia/Kolkata");
		const en = createTranslator("en");
		expect(mainText()).toContain(
			"Hours and days show in the time zone of your Profile (Asia/Kolkata).",
		);
		expect(mainText()).not.toContain("time zone of this device");
		const control = reader("Requests by hour");
		await focus(control);
		const here = formatHour(en, to - HOUR, "Asia/Kolkata").full;
		// The device of the test is in UTC, so its label of the same hour is another text.
		expect(here).not.toBe(formatHour(en, to - HOUR, undefined).full);
		expect(here).toMatch(/:30$/);
		expect(control.getAttribute("aria-valuetext")).toBe(
			`${here}: plugin 41, agents 3, total 44`,
		);
	});

	it("uses the time zone of the device for an owner without a saved time zone, and says so", async () => {
		const { to } = await mountZone(null);
		expect(mainText()).toContain(
			"Hours and days show in the time zone of this device.",
		);
		const control = reader("Requests by hour");
		await focus(control);
		expect(control.getAttribute("aria-valuetext")).toBe(
			`${formatHour(createTranslator("en"), to - HOUR, undefined).full}: plugin 41, agents 3, total 44`,
		);
	});

	it("puts no UTC label beside a time of the time zone of the owner", async () => {
		await mountZone("Asia/Kolkata");
		// The time of the last feed request of a client, and the spans of the diagnostics.
		expect(
			allByRole("row").some((row) =>
				textOf(row).includes("last sync 2026-01-15 17:29"),
			),
		).toBe(true);
		expect(mainText()).not.toMatch(/\d\d:\d\d UTC to /);
		// The measured day is a UTC day, and its recorded times are UTC times.
		expect(mainText()).toContain(
			"UTC day 2026-01-15. Recorded from 00:01 to 12:00 UTC.",
		);
	});
});

describe("storage", () => {
	/** Widths of the drawn parts of the storage bars: the track, then the size. */
	const widths = () =>
		Array.from(
			document.querySelectorAll(".vw-bars--storage .vw-bar rect"),
			(bar) => bar.getAttribute("width"),
		);

	it("shows the database as a part of the limit that the server reports", async () => {
		await mount("/owner/measurements");
		expect(items("Storage")).toEqual([
			"Notes and history 48 MB of 9 GB",
			"Attachments Unknown (storage error)",
		]);
		// One bar: a track for the limit and the size on it. 48 MB of 9 GB shows as 0.5%.
		expect(widths()).toEqual(["100%", "0.5%"]);
	});

	it("draws no bar for the attachments, which have no limit", async () => {
		await mountWith((view) => {
			view.storage.referenced_blob_bytes = {
				status: "observed",
				value: 12_000_000,
			};
		});
		expect(items("Storage")).toEqual([
			"Notes and history 48 MB of 9 GB",
			"Attachments 12 MB",
		]);
		expect(widths()).toEqual(["100%", "0.5%"]);
	});

	it("names the bar in the help of the database only when the bar shows", async () => {
		await mount("/owner/measurements");
		await click(help("Notes and history"));
		expect(tip()).toBe(
			"Size of the database that holds your notes and their history, read when this page loaded. The bar shows the size as a part of the limit of the service.",
		);
	});

	it("does not name a bar in the help of the database for a server that reports no limit", async () => {
		await mountWith((view) => {
			delete view.storage.database_limit_bytes;
		});
		await click(help("Notes and history"));
		expect(tip()).toBe(
			"Size of the database that holds your notes and their history, read when this page loaded.",
		);
	});

	it("shows the sizes only, and no bar, for a server that reports no limit", async () => {
		await mountWith((view) => {
			delete view.storage.database_limit_bytes;
			view.storage.referenced_blob_bytes = {
				status: "observed",
				value: 12_000_000,
			};
		});
		expect(items("Storage")).toEqual([
			"Notes and history 48 MB",
			"Attachments 12 MB",
		]);
		expect(document.querySelectorAll(".vw-bars--storage .vw-bar")).toHaveLength(
			0,
		);
		expect(
			textOf(document.querySelector(".vw-bars--storage") as Element),
		).not.toMatch(/ of |limit/i);
	});

	it("shows no bar for a database size that the server does not know", async () => {
		await mountWith((view) => {
			view.storage.database_bytes = {
				status: "unknown",
				reason: "storage_error",
			};
		});
		expect(items("Storage")[0]).toBe(
			"Notes and history Unknown (storage error)",
		);
		expect(widths()).toEqual([]);
	});
});

describe("clients of today", () => {
	/** The cells of each body row of the client table, as text. */
	const rows = () =>
		Array.from(document.querySelectorAll(".vw-table-wrap tbody tr"), (row) =>
			Array.from(row.children, (cell) => textOf(cell)),
		);

	it("names the UTC day and the recorded time of the answer, and never says today", async () => {
		// The answer is the one of the day before: the page loaded one minute after midnight UTC.
		await mountWith((view) => {
			/** Move an instant of the answer one day back. */
			const before = (instant: number | null) =>
				instant === null ? null : instant - 86_400_000;
			view.day_start = before(view.day_start);
			view.day_end = before(view.day_end);
			view.observed_from = before(view.observed_from);
			view.observed_through = before(view.observed_through);
		});
		expect(byRole("heading", "Clients of the UTC day")).toBeTruthy();
		const section = byRole("heading", "Clients of the UTC day").closest(
			"section",
		) as HTMLElement;
		expect(textOf(section)).toContain(
			"UTC day 2026-01-14. Recorded from 00:01 to 12:00 UTC.",
		);
		expect(items("UTC day 2026-01-14")).toHaveLength(4);
		expect(mainText()).not.toMatch(/today/i);
	});

	it("says that the time of the data is unknown for an answer without its window", async () => {
		await mountWith((view) => {
			view.day_start = null;
			view.day_end = null;
			view.observed_from = null;
			view.observed_through = null;
		});
		expect(items("UTC day, date unknown")).toHaveLength(4);
		expect(mainText()).toContain(
			"The service did not say which time this data covers.",
		);
	});

	it("lists each client with its name, its counts and the time between its feed requests", async () => {
		await mount("/owner/measurements");
		const area = document.querySelector(".vw-table-wrap") as HTMLElement;
		expect(area.getAttribute("aria-label")).toBe("Clients of the UTC day");
		// A scroll area without focus hides its columns from a keyboard user.
		expect(area.tabIndex).toBe(0);
		expect(area.getAttribute("role")).toBe("group");
		expect(
			Array.from(area.querySelectorAll("thead th"), (cell) => cell.textContent),
		).toEqual([
			"Client",
			"Plugin",
			"Agents",
			"Total",
			"Last sync",
			"Time between syncs",
		]);
		// A phone shows the words "REST", "MCP" and "last sync" in the second line of a card.
		expect(rows()).toEqual([
			[
				"Studio laptop client-laptop",
				"Plugin 1,200",
				"Agents 0",
				"1,200",
				"last sync 2026-01-15 11:59",
				"5–30 s",
			],
			[
				"Research agent with a long descriptive name client-agent",
				"Plugin 40",
				"Agents 290",
				"330",
				"last sync 2026-01-15 11:58",
				"Unknown",
			],
		]);
	});

	it("uses the list pattern: a card of two lines on a phone and a table on a wide window", async () => {
		await mount("/owner/measurements");
		const table = document.querySelector(".vw-table-wrap table") as HTMLElement;
		expect(table.classList.contains("vw-table--rows")).toBe(true);
		expect(table.classList.contains("vw-table--stack")).toBe(false);
		const row = table.querySelector("tbody tr") as HTMLElement;
		// Line 1 has the icon of the client and its name. The name is not an identifier.
		expect(row.querySelector(".vw-cell-head .vw-cell-title svg")).toBeTruthy();
		expect(row.querySelector(".vw-cell-head .vw-mono")).toBeNull();
		// Line 1 ends with the total, and line 2 has three facts. The interval shows on a wide
		// window only.
		expect(row.querySelectorAll(".vw-fact")).toHaveLength(3);
		const cells = Array.from(row.children);
		expect(cells[3]?.classList.contains("vw-cell-end")).toBe(true);
		expect(cells[3]?.textContent).toBe("1,200");
		expect(
			cells[5]?.firstElementChild?.classList.contains("vw-only-desk"),
		).toBe(true);
		expect(cells[4]?.querySelector(".vw-only-phone")?.textContent?.trim()).toBe(
			"last sync",
		);
		expect(cells[4]?.querySelector(".vw-only-desk")?.textContent?.trim()).toBe(
			"2026-01-15",
		);
	});

	it("shows the id of a client that the client list does not have, with the icon of an unknown client", async () => {
		const server = fakeServer();
		server.onRead("/clients", () => refused("unavailable", 503));
		await mount("/owner/measurements", { server });
		expect(rows().map((cells) => cells[0])).toEqual([
			"client-laptop",
			"client-agent",
		]);
	});

	it("gives the two times between sync requests in a help text", async () => {
		await mount("/owner/measurements");
		await click(help("Time between syncs, Studio laptop"));
		expect(tip()).toBe(
			"The shortest time between two sync requests of this client in this UTC day was 4,900 ms. The longest time was 30,200 ms.",
		);
	});

	it("says in a help text why an interval is unknown", async () => {
		await mount("/owner/measurements");
		await click(
			help("Time between syncs, Research agent with a long descriptive name"),
		);
		expect(tip()).toBe(
			"Some sync requests of this client arrived out of order, so the service cannot calculate this time.",
		);
	});

	it("shows an interval without values as unknown", async () => {
		await mountWith((view) => {
			const second = view.requests.clients[1];
			if (second) second.poll_cadence_incomplete = false;
		});
		expect(rows()[1]?.at(-1)).toBe("Unknown");
		await click(
			help("Time between syncs, Research agent with a long descriptive name"),
		);
		expect(tip()).toBe(
			"The service needs two sync requests of this client in this UTC day to calculate this time.",
		);
	});

	it("says that an empty list does not mean zero requests", async () => {
		await mountWith((view) => {
			view.requests.clients = [];
		});
		expect(mainText()).toContain(
			"No client has a recorded request in this UTC day. That does not mean zero requests.",
		);
		expect(document.querySelector(".vw-table-wrap")).toBeNull();
	});

	it("links to the clients", async () => {
		await mount("/owner/measurements");
		await click(byRole("link", "Connected clients"));
		expect(location.pathname).toBe("/owner/clients");
	});
});

describe("diagnostics", () => {
	it("explains each technical fact in plain words, with its technical name at the end", async () => {
		await mount("/owner/measurements");
		const fold = document.querySelector("details") as HTMLDetailsElement;
		fold.open = true;
		await click(help("Service instance"));
		expect(tip()).toBe(
			"The service runs as one or more instances. The numbers below are of the instance that answered this page. They start again when that instance restarts. (Technical name: Worker isolate.)",
		);
		await click(help("Reads at one time"));
		expect(tip()).toContain("(Technical name: read slots.)");
	});

	it("is folded at the end and holds the facts of the instance and of its reads", async () => {
		await mount("/owner/measurements");
		const fold = document.querySelector("details") as HTMLDetailsElement;
		expect(fold.open).toBe(false);
		expect(textOf(fold.querySelector("summary") as HTMLElement)).toBe(
			"Diagnostics",
		);
		// It is the last block of the screen.
		expect(fold.parentElement?.lastElementChild).toBe(fold);
		expect(pairs("Diagnostics")).toEqual([
			"Day 2026-01-15 00:00 to 2026-01-15 23:59",
			"Recorded 2026-01-15 00:01 to 2026-01-15 12:00",
			"Coverage Partial",
			"Request data Measured, up to date",
			"Response time data Measured, up to date",
			"Response times kept 2,048 of 5,000 The daily limit removed older response times.",
			"First and last response time 2026-01-15 00:02 to 2026-01-15 11:59",
			"Service instance isolate-test",
			"Reads at one time 2 in use, 4 free, limit 6",
			"Longest time of one read 30 s",
			"Reads that reached that time 1",
			// The two counts are different in the fixture, so a swap of the two shows.
			"Reads not yet complete Plugin 1, agents 3",
			"Oldest read of the plugin changes, 1.2 s",
			"Working memory in reserve Plugin reads 2 MB, other requests less than 0.1 MB",
			"Late reads whose memory was released (5 s of extra time) 0",
		]);
	});

	it("shows unknown for each fact of an instance that the answer does not have", async () => {
		await mountWith((view) => {
			view.feed_latency.total_sample_count = view.feed_latency.sample_count;
			delete (view as { worker_isolate?: unknown }).worker_isolate;
		});
		expect(pairs("Diagnostics").slice(5)).toEqual([
			"Response times kept 2,048 of 2,048 The daily limit removed no response time.",
			"First and last response time 2026-01-15 00:02 to 2026-01-15 11:59",
			"Service instance Unknown",
		]);
	});

	it("shows unknown for the lease facts of an older server, and no oldest read without one", async () => {
		await mountWith((view) => {
			const isolate = view.worker_isolate;
			if (!isolate) throw new Error("The fixture has no isolate");
			delete isolate.held_rest_slots;
			delete isolate.reclaimed_unsettled_count;
			delete isolate.rest_read_bytes;
			isolate.oldest_rest_lease = null;
		});
		expect(pairs("Diagnostics").slice(11)).toEqual([
			"Reads not yet complete Unknown",
			"Oldest read of the plugin None",
			"Working memory in reserve Unknown",
		]);
	});

	it("puts only terms and descriptions in each description list", async () => {
		await mount("/owner/measurements");
		const lists = Array.from(document.querySelectorAll("dl"));
		expect(lists.length).toBeGreaterThan(1);
		for (const list of lists)
			for (const child of Array.from(list.querySelectorAll("*"))) {
				const parent = child.parentElement;
				if (parent === list)
					expect(["DIV", "DT", "DD"]).toContain(child.tagName);
				else if (parent?.parentElement === list && parent.tagName === "DIV")
					expect(["DT", "DD"], child.outerHTML).toContain(child.tagName);
			}
	});

	it("links to the measurement JSON of the server", async () => {
		await mount("/owner/measurements");
		const json = byRole("link", "Raw data (JSON)");
		expect(json.getAttribute("href")).toBe("/owner/measurements?format=json");
	});
});

describe("help of the measurements", () => {
	it("has no block of prose about the numbers, and a help button for each chart and each fact that needs one", async () => {
		await mountWith((view) => {
			view.storage.referenced_blob_bytes = { status: "observed", value: 1 };
		});
		expect(allByRole("heading", "About these numbers")).toHaveLength(0);
		expect(
			allByRole("button", /^Help: /).map((button) =>
				button.getAttribute("aria-label"),
			),
		).toEqual([
			"Help: Sync from the plugin",
			"Help: Requests from agents",
			"Help: Sync response time",
			"Help: Reads in progress",
			"Help: Requests by hour",
			"Help: Sync response time by hour",
			"Help: Requests by client",
			"Help: Notes and history",
			"Help: Attachments",
			"Help: Time between syncs, Studio laptop",
			"Help: Time between syncs, Research agent with a long descriptive name",
			// Each fact of the diagnostics has a help text for its technical name.
			"Help: Day",
			"Help: Recorded",
			"Help: Coverage",
			"Help: Request data",
			"Help: Response time data",
			"Help: Response times kept",
			"Help: First and last response time",
			"Help: Service instance",
			"Help: Reads at one time",
			"Help: Longest time of one read",
			"Help: Reads that reached that time",
			"Help: Reads not yet complete",
			"Help: Oldest read of the plugin",
			"Help: Working memory in reserve",
			"Help: Late reads whose memory was released (5 s of extra time)",
		]);
		expect(tip()).toBeNull();
	});

	it("opens on focus, names the button with its text, and closes with Escape", async () => {
		await mount("/owner/measurements");
		const button = help("Sync response time");
		expect(button.getAttribute("aria-expanded")).toBe("false");
		await focus(button);
		expect(tip()).toBe(
			"How fast the service answers the plugin when it asks for changes. The service keeps a limited number of response times for each UTC day. Of each 100 that it kept, 95 were this time or less. The time starts when the request arrives and ends when the response starts. It does not include the download or the work of the plugin. (Technical name: p95 of the feed.)",
		);
		expect(button.getAttribute("aria-expanded")).toBe("true");
		const described = button.getAttribute("aria-describedby") ?? "";
		expect(document.getElementById(described)?.getAttribute("role")).toBe(
			"tooltip",
		);
		await press("Escape", button);
		expect(tip()).toBeNull();
		expect(button.getAttribute("aria-expanded")).toBe("false");
		expect(button.hasAttribute("aria-describedby")).toBe(false);
		// The focus stays on the button, so the next Tab continues from it.
		expect(document.activeElement).toBe(button);
	});

	it("closes when the focus leaves", async () => {
		await mount("/owner/measurements");
		const button = help("Requests by hour");
		await focus(button);
		expect(tip()).toContain("That does not mean zero requests.");
		await focus(button, false);
		expect(tip()).toBeNull();
	});

	it("opens on a tap, stays open, and closes on a second tap or a tap outside", async () => {
		await mount("/owner/measurements");
		const button = help("Requests by client");
		await click(button);
		expect(tip()).toBe(
			"Requests of each client in the range. The service names at most 32 clients in one hour and adds the requests of the others to “Other clients”.",
		);
		await click(button);
		expect(tip()).toBeNull();
		await click(button);
		expect(tip()).not.toBeNull();
		// A press inside the help text does not close it, so the owner can select the text.
		await pointerDown(document.querySelector('[role="tooltip"]') as Element);
		expect(tip()).not.toBeNull();
		await pointerDown(byRole("heading", "Service measurements"));
		expect(tip()).toBeNull();
	});

	it("opens while the pointer is over the button and closes when it leaves", async () => {
		await mount("/owner/measurements");
		const button = help("Notes and history");
		/** Send one mouse pointer event to the button. */
		const pointer = (type: string) =>
			act(async () => {
				const event = new Event(type, { bubbles: false });
				Object.defineProperty(event, "pointerType", { value: "mouse" });
				button.parentElement?.dispatchEvent(event);
			});
		await pointer("pointerenter");
		expect(tip()).toContain("Size of the database");
		await pointer("pointerleave");
		expect(tip()).toBeNull();
		// A help text that a tap opened stays when the pointer leaves.
		await click(button);
		await pointer("pointerleave");
		expect(tip()).not.toBeNull();
	});

	it("shows one help text at a time", async () => {
		await mount("/owner/measurements");
		await click(help("Sync from the plugin"));
		await click(help("Requests from agents"));
		expect(tip()).toContain(
			"Requests that your agents and apps sent to read or change your notes",
		);
		expect(help("Sync from the plugin").getAttribute("aria-expanded")).toBe(
			"false",
		);
		expect(help("Requests from agents").getAttribute("aria-expanded")).toBe(
			"true",
		);
	});

	it("sends no change, and each button of the screen is a range or a help button", async () => {
		const { server } = await mount("/owner/measurements");
		expect(server.changes).toEqual([]);
		const main = document.getElementById("vw-main") as HTMLElement;
		expect(
			allByRole("button", /./, main)
				.map(nameOf)
				.filter((name) => !name.startsWith("Help: ")),
		).toEqual(["Charts", "Table", "24 hours", "7 days", "30 days"]);
	});
});

/** The table of the hours. */
function hourTable(label = "History by hour"): HTMLElement {
	return document.querySelector(
		`[role="group"][aria-label="${label}"] table`,
	) as HTMLElement;
}

/** The cells of each row of the hour table, as a wide window shows them. */
function hourRows(): string[][] {
	return Array.from(hourTable().querySelectorAll("tbody tr"), (row) =>
		Array.from(row.children, (cell) => cellText(cell)),
	);
}

/** The ids of the rows of the hour table, in order. Each id is the start of its hour. */
function hourIds(): number[] {
	return Array.from(
		hourTable().querySelectorAll<HTMLElement>("tbody tr"),
		(row) => Number(row.dataset.row),
	);
}

/** The end of the range of a history read that starts now: the end of the current hour. */
function rangeEnd(): number {
	return Math.floor(Date.now() / HOUR) * HOUR + HOUR;
}

/** The sentence that says which hours the table shows. */
function shownHours(): string {
	return textOf(document.querySelector(".vw-hours-count") as Element);
}

/**
 * The time of each test of the table: half past an hour. The tests read the hours of the
 * synthetic history by their place from the current hour, so the real date must not select them.
 */
const TABLE_NOW = Date.UTC(2026, 5, 15, 10, 30);

/**
 * Stop the clock of the tests of a group at `now`. Only the date is fake: the timers run, so a
 * poll and a wait work as before. A test moves the clock with `vi.setSystemTime`.
 */
function freezeClock(now: number): void {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(now);
	});
	afterEach(() => {
		vi.useRealTimers();
	});
}

/** Make a fake server whose owner saved a time zone, with a full history. */
function zoneServer(zone: string) {
	const server = fakeServer();
	servePreferences(server, {
		revision: 4,
		theme: null,
		language: "en",
		time_zone: zone,
	});
	server.onRead("/measurements/history", (_body, read) => historyOf(read));
	return server;
}

/**
 * Tell if the synthetic full history has data for the hour that starts at `start`. The fixture
 * gives no data, or data that is not valid, to some hours by their count from the epoch.
 */
function hasData(start: number): boolean {
	const index = start / HOUR;
	return index % 29 !== 5 && index % 29 !== 6 && index % 53 !== 17;
}

/**
 * Find the first hour with data in the synthetic full history, from `start` toward the past
 * (`step` -1) or toward now (`step` 1). So no test needs a date whose hours have data.
 */
function hourWithData(start: number, step: 1 | -1): number {
	let found = start;
	while (!hasData(found)) found += step * HOUR;
	return found;
}

/** The names of the hours of the table rows, in order. */
function hourNames(): string[] {
	return hourRows().map((cells) => cells[0] ?? "");
}

describe("table view of the history", () => {
	freezeClock(TABLE_NOW);

	it("shows the charts first, with a selector of the view that has no view in the URL", async () => {
		await mountFilled("full");
		const selector = document.querySelector(
			'[role="group"][aria-label="View"]',
		) as HTMLElement;
		expect(allByRole("button", undefined, selector).map(nameOf)).toEqual([
			"Charts",
			"Table",
		]);
		expect(byRole("button", "Charts").getAttribute("aria-pressed")).toBe(
			"true",
		);
		expect(byRole("button", "Table").getAttribute("aria-pressed")).toBe(
			"false",
		);
		expect(location.search).toBe("");
		expect(hourTable()).toBeNull();
		expect(byRole("heading", "Requests by hour")).toBeTruthy();
	});

	it("shows the table in place of the charts, with the view in the URL and no new read", async () => {
		const { server } = await mountFilled("full");
		const reads = server.reads.length;
		await click(byRole("button", "Table"));
		expect(location.pathname + location.search).toBe(
			"/owner/measurements?view=table",
		);
		expect(byRole("button", "Table").getAttribute("aria-pressed")).toBe("true");
		expect(allByRole("heading", "Requests by hour")).toHaveLength(0);
		expect(hourTable()).toBeTruthy();
		// The table shows the answer that the charts read.
		expect(server.reads).toHaveLength(reads);
		// The other parts of the screen stay.
		expect(byRole("heading", "Storage")).toBeTruthy();
		await click(byRole("button", "Charts"));
		expect(location.pathname + location.search).toBe("/owner/measurements");
		expect(byRole("heading", "Requests by hour")).toBeTruthy();
		expect(hourTable()).toBeNull();
	});

	it("has one row for each hour, newest first, with the hour, the requests, the feed answer time and the clients", async () => {
		const { label, to } = await mountCrafted("/owner/measurements?view=table");
		expect(
			Array.from(hourTable().querySelectorAll("thead th"), (cell) =>
				textOf(cell),
			),
		).toEqual(["Hour", "Plugin", "Agents", "Response time", "Clients"]);
		expect(hourIds()).toEqual(
			Array.from({ length: 24 }, (_, index) => to - (index + 1) * HOUR),
		);
		const rows = hourRows();
		expect(rows[0]).toEqual([label(1), "41", "3", "≤ 50 ms", "2"]);
		// A p95 above the last bound of the server shows with that bound.
		expect(rows[2]).toEqual([label(3), "12", "1", "> 30 s", "2"]);
		// An hour without a feed answer says so. An observed zero is a zero.
		expect(rows[5]).toEqual([label(6), "7", "0", "No response", "1"]);
		expect(shownHours()).toBe("Hours 1 to 24 of 24");
	});

	it("says no data for an hour without data, and never a zero", async () => {
		const { label } = await mountCrafted("/owner/measurements?view=table");
		const rows = hourRows();
		expect(rows[1]).toEqual([label(2), "No data"]);
		expect(rows[3]).toEqual([
			label(4),
			"The stored data of this time is not valid",
		]);
		// An hour without data has no detail to open.
		const absent = hourTable().querySelectorAll("tbody tr")[1] as HTMLElement;
		expect(absent.hasAttribute("tabindex")).toBe(false);
		expect(absent.querySelector("a")).toBeNull();
		await click(absent);
		expect(allByRole("dialog")).toHaveLength(0);
		expect(location.search).toBe("?view=table");
	});

	it("says that the range has no data in place of a table of empty hours", async () => {
		await mountFilled("empty", "/owner/measurements?view=table");
		expect(byRole("heading", "No data in this range yet")).toBeTruthy();
		expect(hourTable()).toBeNull();
		expect(byRole("button", "Table").getAttribute("aria-pressed")).toBe("true");
	});

	it("filters to the hours with requests at once, with the filter in the URL", async () => {
		const { label } = await mountCrafted("/owner/measurements?view=table");
		const filter = byRole("checkbox", "Only hours with requests");
		expect((filter as HTMLInputElement).checked).toBe(false);
		await click(filter);
		expect(location.search).toBe("?view=table&requests=1");
		expect(hourRows().map((cells) => cells[0])).toEqual([
			label(1),
			label(3),
			label(6),
		]);
		expect(shownHours()).toBe("Hours 1 to 3 of 3");
		// The filter replaces the history entry, as the filters of the activity do.
		await click(byRole("checkbox", "Only hours with requests"));
		expect(location.search).toBe("?view=table");
		expect(hourRows()).toHaveLength(24);
	});

	it("says that no hour has a request when the filter leaves none", async () => {
		const server = fakeServer();
		// The hour has a feed sample only, so it is observed and has no request.
		server.onRead("/measurements/history", (_body, read) => {
			const base = historyOf(read, "empty");
			return {
				...base,
				hours: [hour(base.to - 2 * HOUR, 0, 0, { max: 40, p95: 40 })],
			};
		});
		await mount("/owner/measurements?view=table&requests=1", { server });
		expect(hourTable()).toBeNull();
		expect(mainText()).toContain("No recorded hours match.");
		expect(
			(byRole("checkbox", "Only hours with requests") as HTMLInputElement)
				.checked,
		).toBe(true);
	});

	it("shares the range with the charts, and a new range starts at the newest hour", async () => {
		const before = rangeEnd() - 30 * HOUR;
		const { server } = await mountFilled(
			"full",
			`/owner/measurements?view=table&requests=1&before=${before}&size=100`,
		);
		await click(byRole("button", "7 days"));
		expect(location.search).toBe("?range=7d&view=table&requests=1&size=100");
		expect(historyReads(server.reads).at(-1)).toMatchObject({
			hours: 168,
			clients: "1",
		});
		expect(hourIds()[0]).toBe(rangeEnd() - HOUR);
		await click(byRole("button", "Charts"));
		expect(location.search).toBe("?range=7d&requests=1&size=100");
		expect(byRole("heading", "Requests for each 6 hours")).toBeTruthy();
	});

	it("pages 30 days in the console over one read of the hours, with 50 or 100 rows", async () => {
		const { server } = await mountFilled(
			"full",
			"/owner/measurements?range=30d&view=table",
		);
		const to = rangeEnd();
		const reads = server.reads.length;
		expect(historyReads(server.reads).map((read) => read.hours)).toEqual([
			720, 168,
		]);
		expect(hourIds()).toEqual(
			Array.from({ length: 50 }, (_, index) => to - (index + 1) * HOUR),
		);
		expect(shownHours()).toBe("Hours 1 to 50 of 720");
		const paging = byRole("navigation", "Pages");
		expect(blocked(byRole("button", "Previous", paging))).toBe(true);
		expect(allByRole("link", "Newest", paging)).toHaveLength(0);
		await click(byRole("link", "Next", paging));
		expect(location.search).toBe(
			`?range=30d&view=table&before=${to - 50 * HOUR}&trail=0`,
		);
		expect(hourIds()[0]).toBe(to - 51 * HOUR);
		expect(shownHours()).toBe("Hours 51 to 100 of 720");
		// The step moves the focus to the heading of the screen, as each list does.
		expect(document.activeElement).toBe(
			byRole("heading", "Service measurements"),
		);
		await click(byRole("link", "Previous", byRole("navigation", "Pages")));
		expect(location.search).toBe("?range=30d&view=table");
		await choose(byRole("combobox", "Rows per page"), "100");
		expect(location.search).toBe("?range=30d&view=table&size=100");
		expect(hourIds()).toHaveLength(100);
		// No step and no row count reads the service again.
		expect(server.reads).toHaveLength(reads);
	});

	it("ends the paging at the oldest hour of the range", async () => {
		const to = rangeEnd();
		await mountFilled(
			"full",
			`/owner/measurements?range=7d&view=table&size=100&before=${to - 100 * HOUR}`,
		);
		expect(hourIds()).toHaveLength(68);
		expect(shownHours()).toBe("Hours 101 to 168 of 168");
		const paging = byRole("navigation", "Pages");
		expect(blocked(byRole("button", "Next", paging))).toBe(true);
		expect(byRole("link", "Newest", paging).getAttribute("href")).toBe(
			"/owner/measurements?range=7d&view=table&size=100",
		);
	});

	it("opens the detail of an hour with a click on its row, with each number and the clients of the hour", async () => {
		const { label, to } = await mountCrafted("/owner/measurements?view=table");
		const start = to - HOUR;
		const row = rowOf(String(start));
		expect(row.getAttribute("tabindex")).toBe("0");
		// The row keeps one real link, out of the Tab order.
		const link = row.querySelector("a") as HTMLElement;
		expect(link.getAttribute("href")).toBe(
			`/owner/measurements?view=table&hour=${start}`,
		);
		expect(link.getAttribute("tabindex")).toBe("-1");
		await click(row.children[2] as HTMLElement);
		expect(location.search).toBe(`?view=table&hour=${start}`);
		const dialog = byRole("dialog");
		const end = formatHour(createTranslator("en"), to, undefined).time;
		expect(nameOf(dialog)).toBe(`${label(1)} to ${end}`);
		expect(dialog.classList.contains("vw-dialog--detail")).toBe(true);
		expect(pairs("Numbers of this hour")).toEqual([
			"Sync from the plugin 41",
			"Requests from agents 3",
			"Total requests 44",
			"Responses measured 38",
			"Time for 95 of 100 responses ≤ 50 ms",
			"Slowest response 64 ms",
		]);
		expect(pairs("Sync responses by time")).toEqual([
			"Above 20 ms, up to 50 ms 38",
		]);
		expect(items("Requests by client")).toEqual([
			"Studio laptop Plugin 41 · Agents 0 41",
			"Research agent with a long descriptive name Plugin 0 · Agents 3 3",
		]);
		expect(rowOf(String(start)).classList.contains("is-selected")).toBe(true);
		await click(byRole("button", "Close", dialog));
		expect(allByRole("dialog")).toHaveLength(0);
		expect(location.search).toBe("?view=table");
		expect(document.activeElement).toBe(rowOf(String(start)));
	});

	it("opens the detail with Enter on a row", async () => {
		const { to } = await mountCrafted("/owner/measurements?view=table");
		const row = rowOf(String(to - 3 * HOUR));
		await press("Enter", row);
		expect(location.search).toBe(`?view=table&hour=${to - 3 * HOUR}`);
		// The p95 of this hour is above the last bound of the server.
		expect(pairs("Numbers of this hour")).toContain(
			"Time for 95 of 100 responses > 30 s",
		);
		expect(pairs("Sync responses by time")).toEqual(["Above 30 s 38"]);
	});

	it("says in the detail that an hour has no feed answer, and shows no list of answer times", async () => {
		const { to } = await mountCrafted(
			`/owner/measurements?view=table&hour=${rangeEnd() - 6 * HOUR}`,
		);
		expect(to).toBe(rangeEnd());
		expect(pairs("Numbers of this hour")).toEqual([
			"Sync from the plugin 7",
			"Requests from agents 0",
			"Total requests 7",
			"Responses measured 0",
		]);
		expect(textOf(byRole("dialog"))).toContain("No sync response in this time");
		expect(pairs("Sync responses by time")).toEqual([]);
		// A client without a request in the hour is not a client of the hour.
		expect(items("Requests by client")).toEqual([
			"Studio laptop Plugin 7 · Agents 0 7",
		]);
	});

	it("says in the detail of an hour of a direct link without data that it has no data", async () => {
		await mountCrafted(
			`/owner/measurements?view=table&hour=${rangeEnd() - 2 * HOUR}`,
		);
		const dialog = byRole("dialog");
		expect(textOf(dialog)).toContain("No data for this time");
		expect(dialog.querySelector("dl")).toBeNull();
		// The detail of a direct link has no list entry behind it, so a close replaces it.
		await click(byRole("button", "Close", dialog));
		expect(location.search).toBe("?view=table");
	});

	it("opens no detail for an hour of the URL that is not in the range", async () => {
		await mountCrafted(
			`/owner/measurements?view=table&hour=${rangeEnd() - 400 * HOUR}`,
		);
		expect(allByRole("dialog")).toHaveLength(0);
		expect(hourRows()).toHaveLength(24);
	});

	it.each([
		"hour=9007199254740991",
		"hour=8640000000000001",
		"before=9007199254740991",
		"hour=-1&before=abc&size=7&requests=yes",
		"hour=1&hour=2",
		`hour=${TABLE_NOW + 48 * HOUR}`,
	])("keeps the whole screen for the bad table URL value %s", async (bad) => {
		await mountCrafted(`/owner/measurements?view=table&${bad}`);
		expect(hourRows()).toHaveLength(24);
		expect(allByRole("dialog")).toHaveLength(0);
		expect(shownHours()).toBe("Hours 1 to 24 of 24");
		// Each part of the screen below the history is there.
		expect(byRole("heading", "Storage")).toBeTruthy();
		expect(byRole("heading", "Clients of the UTC day")).toBeTruthy();
		expect(allByRole("alert")).toHaveLength(0);
	});

	it("shows the clients of the last 7 days only in a range of 30 days, and says so", async () => {
		const to = rangeEnd();
		const old = hourWithData(to - 190 * HOUR, -1);
		await mountFilled(
			"full",
			`/owner/measurements?range=30d&view=table&size=100&before=${to - 100 * HOUR}`,
		);
		// The page holds the hours 101 through 200. The clients end at hour 168.
		const inside = rowOf(String(hourWithData(to - 168 * HOUR, 1)));
		const outside = rowOf(String(hourWithData(to - 169 * HOUR, -1)));
		expect(cellText(inside.lastElementChild as Element)).toMatch(/^\d+/);
		expect(cellText(outside.lastElementChild as Element)).toBe(
			"— Not available",
		);
		expect(mainText()).toContain(
			"The service gives the clients of the last 7 days only.",
		);
		await click(rowOf(String(old)));
		expect(textOf(byRole("dialog"))).toContain(
			"The service gives the clients of the last 7 days only.",
		);
		expect(
			byRole("dialog").querySelector('[aria-label="Requests by client"]'),
		).toBeNull();
	});

	it("counts the clients past the client bound of an hour as more clients", async () => {
		const to = rangeEnd();
		// Each hour whose index gives 4 for the rest of 9 has requests of other clients.
		const index = Array.from({ length: 24 }, (_, back) => to / HOUR - 1 - back)
			.filter((value) => value % 29 !== 5 && value % 29 !== 6)
			.find((value) => value % 9 === 4 && value % 53 !== 17) as number;
		await mountFilled("full", "/owner/measurements?view=table");
		const row = rowOf(String(index * HOUR));
		expect(cellText(row.lastElementChild as Element)).toMatch(/^[12] or more$/);
		await click(row);
		expect(items("Requests by client").at(-1)).toBe(
			"Other clients Plugin 6 · Agents 0 6",
		);
	});

	it("keeps the selector, the filter, the page and the open detail through a poll", async () => {
		const to = rangeEnd();
		const before = to - 100 * HOUR;
		const open = Array.from(
			{ length: 40 },
			(_, back) => before - (back + 1) * HOUR,
		).find((start) => {
			const index = start / HOUR;
			return index % 29 !== 5 && index % 29 !== 6 && index % 53 !== 17;
		}) as number;
		const server = fakeServer();
		server.onRead("/measurements/history", (_body, read) => historyOf(read));
		const search = `?range=30d&view=table&requests=1&before=${before}&size=100&hour=${open}`;
		const { poll } = await mount(`/owner/measurements${search}`, {
			server,
			pollInterval: 20,
		});
		const ids = hourIds();
		expect(ids).toHaveLength(100);
		expect(ids[0]).toBeLessThan(before);
		const dialog = byRole("dialog");
		const numbers = pairs("Numbers of this hour");
		expect(numbers).toHaveLength(6);
		const reads = historyReads(server.reads).length;
		await poll();
		await poll();
		expect(historyReads(server.reads).length).toBeGreaterThan(reads);
		expect(location.search).toBe(search);
		expect(hourIds()).toEqual(ids);
		// The poll keeps the dialog element, so the focus and the scroll place stay in it.
		expect(byRole("dialog")).toBe(dialog);
		expect(pairs("Numbers of this hour")).toEqual(numbers);
		expect(byRole("button", "Table").getAttribute("aria-pressed")).toBe("true");
		expect(byRole("button", "30 days").getAttribute("aria-pressed")).toBe(
			"true",
		);
		expect(
			(byRole("checkbox", "Only hours with requests") as HTMLInputElement)
				.checked,
		).toBe(true);
		expect(
			(byRole("combobox", "Rows per page") as HTMLSelectElement).value,
		).toBe("100");
	});

	it("keeps the open detail with its numbers when a poll moves its hour out of the range", async () => {
		const server = fakeServer();
		server.onRead("/measurements/history", (_body, read) => historyOf(read));
		const oldest = hourWithData(rangeEnd() - 24 * HOUR, 1);
		const { poll } = await mount(
			`/owner/measurements?view=table&hour=${oldest}`,
			{ server, pollInterval: 20 },
		);
		const numbers = pairs("Numbers of this hour");
		expect(numbers).toHaveLength(6);
		expect(mainText()).not.toContain("This hour left the selected range.");
		expect(textOf(byRole("dialog"))).not.toContain("left the selected range");
		// Some hours pass, and a poll reads a range that starts after the open hour.
		vi.setSystemTime(Date.now() + 8 * HOUR);
		await poll();
		await poll();
		expect(hourIds()).not.toContain(oldest);
		expect(pairs("Numbers of this hour")).toEqual(numbers);
		expect(textOf(byRole("status", "This hour left the selected range."))).toBe(
			"This hour left the selected range.",
		);
		expect(location.search).toBe(`?view=table&hour=${oldest}`);
	});

	it("blocks the rows and the paging while a new range loads, and keeps the rows of the range before", async () => {
		const server = fakeServer();
		const held = gate();
		server.onRead("/measurements/history", (_body, read) =>
			historyReads([read])[0]?.hours === 168 ? held.answer() : historyOf(read),
		);
		await mount("/owner/measurements?view=table&size=100", { server });
		const ids = hourIds();
		await click(byRole("button", "7 days"));
		expect(hourIds()).toEqual(ids);
		const feed = hourTable().closest(".vw-feed") as HTMLElement;
		expect(feed.getAttribute("aria-busy")).toBe("true");
		const row = rowOf(String(ids[0]));
		expect(row.getAttribute("aria-disabled")).toBe("true");
		expect(row.querySelector("a")).toBeNull();
		await click(row);
		expect(allByRole("dialog")).toHaveLength(0);
		const to = rangeEnd();
		held.open(historyOf(`?from=${to - 168 * HOUR}&to=${to}&clients=1`));
		await settle();
		expect(hourIds()).toHaveLength(100);
		expect(
			(hourTable().closest(".vw-feed") as HTMLElement).getAttribute(
				"aria-busy",
			),
		).toBe("false");
	});

	it("uses the list pattern: a card of two lines on a phone and a table on a wide window", async () => {
		const { to } = await mountCrafted("/owner/measurements?view=table");
		const table = hourTable();
		expect(table.classList.contains("vw-table--rows")).toBe(true);
		// The rows have no icon, so line 2 starts at the edge of the cell.
		expect(table.classList.contains("vw-table--plain")).toBe(true);
		const cells = Array.from(rowOf(String(to - HOUR)).children);
		expect(cells[0]?.classList.contains("vw-cell-head")).toBe(true);
		// Line 2 has the two request counts and the feed answer time, each with a short name.
		expect(
			cells
				.slice(1, 4)
				.map(
					(cell) =>
						cell.classList.contains("vw-fact") &&
						cell.querySelector(".vw-only-phone")?.textContent?.trim(),
				),
		).toEqual(["Plugin", "Agents", "response"]);
		// Line 1 ends with the clients of the hour.
		expect(cells[4]?.classList.contains("vw-cell-end")).toBe(true);
		expect(cellText(cells[4] as Element)).toBe("2");
		expect(cells[4]?.querySelector(".vw-only-phone")?.textContent).toBe(
			"2 clients",
		);
		// A row without data has its sentence on line 2.
		const absent = Array.from(rowOf(String(to - 2 * HOUR)).children);
		expect(absent).toHaveLength(2);
		expect(absent[1]?.classList.contains("vw-fact")).toBe(true);
		expect(absent[1]?.getAttribute("colspan")).toBe("4");
	});

	it("returns to the exact page that the owner left when a newer hour arrived", async () => {
		const server = fakeServer();
		server.onRead("/measurements/history", (_body, read) => historyOf(read));
		const { poll } = await mount("/owner/measurements?range=7d&view=table", {
			server,
			pollInterval: 20,
		});
		const to = rangeEnd();
		const first = hourIds();
		expect(first[0]).toBe(to - HOUR);
		await click(byRole("link", "Next", byRole("navigation", "Pages")));
		const second = hourIds();
		expect(second[0]).toBe(to - 51 * HOUR);
		await click(byRole("link", "Next", byRole("navigation", "Pages")));
		expect(location.search).toBe(
			`?range=7d&view=table&before=${to - 100 * HOUR}&trail=0.${to - 50 * HOUR}`,
		);
		const third = hourIds();
		// One hour passes, and a poll reads the range that now has one newer hour.
		vi.setSystemTime(TABLE_NOW + HOUR);
		await poll();
		await poll();
		expect(hourIds()).toEqual(third);
		expect(shownHours()).toBe("Hours 102 to 151 of 168");
		await click(byRole("link", "Previous", byRole("navigation", "Pages")));
		expect(hourIds()).toEqual(second);
		expect(shownHours()).toBe("Hours 52 to 101 of 168");
		expect(location.search).toBe(
			`?range=7d&view=table&before=${to - 50 * HOUR}&trail=0`,
		);
		await click(byRole("link", "Previous", byRole("navigation", "Pages")));
		// The first page has no cursor, so it is the newest hours, with the new one.
		expect(location.search).toBe("?range=7d&view=table");
		expect(hourIds()).toEqual([to, ...first.slice(0, 49)]);
		expect(shownHours()).toBe("Hours 1 to 50 of 168");
	});

	it("finds the page before a page of a direct link from the rows", async () => {
		const to = rangeEnd();
		await mountFilled(
			"full",
			`/owner/measurements?range=7d&view=table&before=${to - 120 * HOUR}`,
		);
		expect(shownHours()).toBe("Hours 121 to 168 of 168");
		await click(byRole("link", "Previous", byRole("navigation", "Pages")));
		expect(shownHours()).toBe("Hours 71 to 120 of 168");
	});

	it("shows no client count for an hour whose client counts do not add up to its total", async () => {
		const server = fakeServer();
		// The read of the clients runs after the read of the hours, and the newest hour got a
		// request between them.
		server.onRead("/measurements/history", (_body, read) => {
			const base = historyOf(read, "empty");
			const newest = base.to - HOUR;
			return {
				...base,
				hours: [
					hour(newest - HOUR, 5, 0, null),
					read.includes("clients=1")
						? hour(newest, 2, 0, null)
						: { ...hour(newest, 1, 0, null), clients: undefined },
				],
			};
		});
		await mount("/owner/measurements?range=30d&view=table", { server });
		const newest = rangeEnd() - HOUR;
		expect(hourRows()[0]?.slice(1)).toEqual([
			"1",
			"0",
			"No response",
			"— Not available",
		]);
		// The hour before it has the same counts in the two reads.
		expect(hourRows()[1]?.slice(1)).toEqual(["5", "0", "No response", "1"]);
		await click(rowOf(String(newest)));
		const dialog = byRole("dialog");
		expect(pairs("Numbers of this hour")[2]).toBe("Total requests 1");
		expect(textOf(dialog)).toContain(
			"The client counts of this hour are from a newer read than its totals. They show after the next update.",
		);
		expect(
			dialog.querySelector('[aria-label="Requests by client"]'),
		).toBeNull();
	});

	it("shows client bars that add up to the total of the hour", async () => {
		await mountFilled("full", "/owner/measurements?range=30d&view=table");
		for (const id of hourIds().slice(0, 6)) {
			const row = rowOf(String(id));
			if (row.children.length < 5) continue;
			const [rest, mcp] = [1, 2].map((index) =>
				Number(cellText(row.children[index] as Element)),
			);
			await click(row);
			const bars = Array.from(
				byRole("dialog").querySelectorAll(".vw-bar-value"),
				(value) => Number(value.textContent),
			);
			expect(bars.length).toBeGreaterThan(0);
			expect(bars.reduce((sum, value) => sum + value, 0)).toBe(
				(rest ?? 0) + (mcp ?? 0),
			);
			await click(byRole("button", "Close", byRole("dialog")));
		}
	});

	it("says that no recorded hour matches the filter when the range has a bad row only, and never that no request happened", async () => {
		const server = fakeServer();
		server.onRead("/measurements/history", (_body, read) => {
			const base = historyOf(read, "empty");
			return {
				...base,
				hours: [
					{
						hour_start: base.to - 3 * HOUR,
						status: "unknown",
						reason: "invalid_state",
					},
				],
			};
		});
		await mount("/owner/measurements?view=table&requests=1", { server });
		expect(shownHours()).toBe("No recorded hours match.");
		expect(mainText()).not.toMatch(/has a request|no request/i);
	});

	it("says in the table that the client counts did not load, also on a phone", async () => {
		const server = fakeServer();
		server.onRead("/measurements/history", (_body, read) =>
			read.includes("clients=1")
				? refused("unavailable", 503)
				: historyOf(read, "full"),
		);
		await mount("/owner/measurements?range=30d&view=table", {
			server,
			width: 390,
		});
		const feed = hourTable().closest(".vw-feed") as HTMLElement;
		const notice = allByRole("status", undefined, feed).find((status) =>
			status.textContent?.includes("The client counts did not load."),
		) as HTMLElement;
		expect(notice.classList.contains("vw-notice")).toBe(true);
		// The notice is before the table, and it is not a text of a wide window only.
		expect(
			notice.compareDocumentPosition(hourTable()) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(notice.closest(".vw-only-desk")).toBeNull();
		expect(hourRows()).toHaveLength(50);
	});

	it("shows no notice about the client counts when their read gave them", async () => {
		await mountFilled("full", "/owner/measurements?range=30d&view=table");
		expect(mainText()).not.toContain("The client counts did not load.");
	});

	it("names the hours in the time zone of the Profile, also a zone of a half hour", async () => {
		vi.setSystemTime(Date.UTC(2026, 5, 15, 10, 30));
		const server = zoneServer("Asia/Kolkata");
		await mount("/owner/measurements?view=table", { server });
		expect(mainText()).toContain(
			"Hours and days show in the time zone of your Profile (Asia/Kolkata).",
		);
		expect(mainText()).not.toContain("time zone of this device");
		// The clock is at 10:30 UTC, and the newest hour starts at 10:00 UTC.
		expect(hourNames().slice(0, 3)).toEqual([
			"Jun 15, 15:30",
			"Jun 15, 14:30",
			"Jun 15, 13:30",
		]);
		const open = hourIds().find(
			(id) => rowOf(String(id)).children.length === 5,
		) as number;
		await click(rowOf(String(open)));
		const en = createTranslator("en");
		expect(nameOf(byRole("dialog"))).toBe(
			`${formatHour(en, open, "Asia/Kolkata").full} to ${formatHour(en, open + HOUR, "Asia/Kolkata").time}`,
		);
		expect(nameOf(byRole("dialog"))).toMatch(/:30 to \d\d:30$/);
	});

	it("has 25 rows for the day that the clock goes back, and names the hour that repeats with its distance from UTC", async () => {
		// The clocks of New York go back at 06:00 UTC of 2026-11-01.
		vi.setSystemTime(Date.UTC(2026, 10, 2, 12, 30));
		const server = zoneServer("America/New_York");
		await mount("/owner/measurements?range=7d&view=table&size=100", {
			server,
		});
		const names = hourNames();
		const day = names.filter((name) => name.startsWith("Nov 1,"));
		expect(day).toHaveLength(25);
		expect(new Set(names).size).toBe(names.length);
		expect(day.filter((name) => name.includes("01:00"))).toEqual([
			"Nov 1, 01:00 (UTC-5)",
			"Nov 1, 01:00 (UTC-4)",
		]);
		// Each other hour has no distance in its name.
		expect(names.filter((name) => name.includes("UTC"))).toHaveLength(2);
		const repeated = Date.UTC(2026, 10, 1, 5);
		expect(cellText(rowOf(String(repeated)).children[0] as Element)).toBe(
			"Nov 1, 01:00 (UTC-4)",
		);
	});

	it("names the repeated hour with its distance from UTC in the detail window", async () => {
		vi.setSystemTime(Date.UTC(2026, 10, 2, 12, 30));
		const server = zoneServer("America/New_York");
		const repeated = Date.UTC(2026, 10, 1, 6);
		await mount(
			`/owner/measurements?range=7d&view=table&size=100&hour=${repeated}`,
			{ server },
		);
		expect(nameOf(byRole("dialog"))).toBe("Nov 1, 01:00 (UTC-5) to 02:00");
	});

	it("has 23 rows for the day that the clock goes forward", async () => {
		// The clocks of New York go forward at 07:00 UTC of 2026-03-08.
		vi.setSystemTime(Date.UTC(2026, 2, 9, 12, 30));
		const server = zoneServer("America/New_York");
		await mount("/owner/measurements?range=7d&view=table&size=100", {
			server,
		});
		const names = hourNames();
		const day = names.filter((name) => name.startsWith("Mar 8,"));
		expect(day).toHaveLength(23);
		expect(day).not.toContain("Mar 8, 02:00");
		expect(names.filter((name) => name.includes("UTC"))).toHaveLength(0);
	});

	it("has rows of one day that add up to the bar of that day, also a day of 25 hours", async () => {
		vi.setSystemTime(Date.UTC(2026, 10, 2, 12, 30));
		const server = zoneServer("America/New_York");
		await mount("/owner/measurements?range=30d", { server });
		const bar = Array.from(
			chart("Requests by day").querySelectorAll("tbody tr"),
			(row) => Array.from(row.children, (cell) => cell.textContent ?? ""),
		).find((cells) => cells[0] === "Nov 1") as string[];
		/** Read the count of one hour. An hour of this fixture has less than 1,000 requests. */
		const count = (text: string | undefined) => Number(text ?? "");
		/** Show a count as the bar shows it. */
		const short = (value: number) =>
			formatInteger(createTranslator("en"), value);
		await click(byRole("button", "Table"));
		await choose(byRole("combobox", "Rows per page"), "100");
		const day = hourRows().filter(
			(cells) => cells[0]?.startsWith("Nov 1,") && cells.length === 5,
		);
		expect(day.length).toBeGreaterThan(20);
		const sum = (index: number) =>
			day.reduce((total, cells) => total + count(cells[index]), 0);
		expect(sum(1) + sum(2)).toBeGreaterThan(1_000);
		expect([short(sum(1)), short(sum(2)), short(sum(1) + sum(2))]).toEqual([
			bar[1],
			bar[2],
			bar[3],
		]);
	});

	it("drops a late answer of a range that the owner left in the table view", async () => {
		const server = fakeServer();
		const held = gate();
		server.onRead("/measurements/history", (_body, read) =>
			historyReads([read])[0]?.hours === 24 ? held.answer() : historyOf(read),
		);
		await mount("/owner/measurements?view=table", { server });
		await click(byRole("button", "7 days"));
		const ids = hourIds();
		expect(ids).toHaveLength(50);
		const to = rangeEnd();
		held.open(historyOf(`?from=${to - 24 * HOUR}&to=${to}&clients=1`, "empty"));
		await settle();
		expect(mainText()).not.toContain("No data in this range yet");
		expect(hourIds()).toEqual(ids);
		expect(shownHours()).toBe("Hours 1 to 50 of 168");
	});

	it("keeps the focus in the filter when it changes", async () => {
		await mountCrafted("/owner/measurements?view=table");
		const filter = byRole("checkbox", "Only hours with requests");
		filter.focus();
		await click(filter);
		expect(location.search).toBe("?view=table&requests=1");
		// The control is the same element, so the focus did not move.
		expect(byRole("checkbox", "Only hours with requests")).toBe(filter);
		expect(document.activeElement).toBe(filter);
	});

	it("adds no history entry for a view, a range or a filter, and one for an open detail", async () => {
		const { to } = await mountCrafted("/owner/measurements");
		const entries = history.length;
		await click(byRole("button", "Table"));
		await click(byRole("checkbox", "Only hours with requests"));
		await click(byRole("button", "7 days"));
		await click(byRole("button", "24 hours"));
		expect(history.length).toBe(entries);
		expect(location.search).toBe("?view=table&requests=1");
		await click(rowOf(String(to - HOUR)));
		expect(history.length).toBe(entries + 1);
		expect(byRole("dialog")).toBeTruthy();
		// Back closes the detail and keeps the view and the filter.
		await act(async () => {
			history.back();
		});
		await settle();
		expect(allByRole("dialog")).toHaveLength(0);
		expect(location.search).toBe("?view=table&requests=1");
		expect(
			(byRole("checkbox", "Only hours with requests") as HTMLInputElement)
				.checked,
		).toBe(true);
		expect(hourRows()).toHaveLength(3);
	});

	it("keeps the open detail with its numbers when a later read gives a range without data", async () => {
		const server = fakeServer();
		let fill: HistoryFill = "full";
		server.onRead("/measurements/history", (_body, read) =>
			historyOf(read, fill),
		);
		const open = Array.from(
			{ length: 6 },
			(_, back) => rangeEnd() - (back + 1) * HOUR,
		).find((start) => {
			const index = start / HOUR;
			return index % 29 !== 5 && index % 29 !== 6 && index % 53 !== 17;
		}) as number;
		const { poll } = await mount(
			`/owner/measurements?view=table&hour=${open}`,
			{ server, pollInterval: 20 },
		);
		const numbers = pairs("Numbers of this hour");
		expect(numbers).toHaveLength(6);
		fill = "empty";
		await poll();
		await poll();
		expect(byRole("heading", "No data in this range yet")).toBeTruthy();
		expect(pairs("Numbers of this hour")).toEqual(numbers);
		expect(textOf(byRole("dialog"))).toContain(
			"This hour left the selected range.",
		);
	});

	it("says that an empty range has no data without the word for a chart", async () => {
		await mountFilled("empty", "/owner/measurements?view=table");
		expect(mainText()).toContain(
			"The history shows here after the next request of a client.",
		);
		expect(mainText().replace("Charts Table", "")).not.toMatch(/chart/i);
	});

	it("explains the sync response time of the table with a help button in its column", async () => {
		await mountCrafted("/owner/measurements?view=table");
		const head = hourTable().querySelectorAll("thead th")[3] as HTMLElement;
		const button = byRole("button", "Help: Sync response time", head);
		await focus(button);
		expect(tip()).toBe(
			"Of each 100 sync responses of the hour, 95 were ready in this time or less. The time starts when the request arrives and ends when the response starts.",
		);
	});

	it("gives the title of the detail window a larger size than its section titles", async () => {
		const { to } = await mountCrafted(
			`/owner/measurements?view=table&hour=${rangeEnd() - HOUR}`,
		);
		expect(to).toBe(rangeEnd());
		const dialog = byRole("dialog");
		expect(dialog.querySelector(".vw-hours-detail")).toBeTruthy();
		// The window title is the one second-level heading, and each section title is below it.
		expect(dialog.querySelectorAll("h2")).toHaveLength(1);
		const sections = Array.from(dialog.querySelectorAll("h3"));
		expect(sections.map((title) => textOf(title))).toEqual([
			"Sync responses by time",
			"Requests by client",
		]);
		for (const title of sections)
			expect(title.className).toBe("vw-hours-subhead");
	});

	it("shows the table view in Spanish", async () => {
		document.documentElement.lang = "es";
		const { to } = await mountCrafted("/owner/measurements?view=table");
		expect(byRole("button", "Tabla").getAttribute("aria-pressed")).toBe("true");
		expect(byRole("button", "Gráficas")).toBeTruthy();
		// The screen has one Spanish word for a chart.
		expect(mainText()).not.toMatch(/gráfico/i);
		expect(byRole("checkbox", "Solo horas con solicitudes")).toBeTruthy();
		expect(
			Array.from(
				hourTable("Historial por hora").querySelectorAll("thead th"),
				(cell) => textOf(cell),
			),
		).toEqual(["Hora", "Plugin", "Agentes", "Tiempo de respuesta", "Clientes"]);
		expect(
			cellText(rowOf(String(to - 2 * HOUR)).lastElementChild as Element),
		).toBe("Sin datos");
		expect(shownHours()).toBe("Horas 1 a 24 de 24");
		await click(rowOf(String(to - HOUR)));
		expect(pairs("Números de esta hora")[2]).toBe("Solicitudes totales 44");
	});
});

describe("measurements in Spanish", () => {
	it("shows the heading, the range, the charts and the help in Spanish", async () => {
		document.documentElement.lang = "es";
		await mountFilled("full");
		expect(byRole("heading", "Mediciones del servicio")).toBeTruthy();
		expect(byRole("button", "7 días")).toBeTruthy();
		expect(byRole("heading", "Solicitudes por hora")).toBeTruthy();
		expect(
			byRole("heading", "Tiempo de respuesta de la sincronización por hora"),
		).toBeTruthy();
		await click(byRole("button", "Ayuda: Solicitudes por hora"));
		expect(tip()).toContain("Eso no significa cero solicitudes.");
	});

	it("shows the numbers with the decimal comma and the words of Spanish", async () => {
		document.documentElement.lang = "es";
		await mount("/owner/measurements");
		expect(items("Día UTC 2026-01-15")[0]).toBe(
			"Sincronización del plugin 1,2 mil",
		);
		expect(items("Almacenamiento")[0]).toBe("Notas e historial 48 MB de 9 GB");
		const cells = Array.from(
			document.querySelectorAll(".vw-table-wrap tbody tr:first-child > *"),
			(cell) => textOf(cell),
		);
		expect(cells[1]).toBe("Plugin 1.200");
		expect(cells[5]).toBe("5–30 s");
	});

	it("shows the empty history in Spanish", async () => {
		document.documentElement.lang = "es";
		await mountFilled("empty");
		expect(
			byRole("heading", "Todavía no hay datos en este rango"),
		).toBeTruthy();
	});
});
