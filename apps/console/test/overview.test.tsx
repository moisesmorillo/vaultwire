import {
	client,
	clients,
	exportsView,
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
	textOf,
} from "@console/test-fixtures/mount";
import { fakeServer, refused } from "@console/test-fixtures/server";
import { afterEach, describe, expect, it, vi } from "vitest";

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

describe("overview screen", () => {
	it("reads the changes, the clients, the exports, the measurements and the memory state once each", async () => {
		const { server } = await mount("/owner");
		expect([...server.reads].sort()).toEqual([
			"/activity?limit=5",
			"/clients",
			"/exports?limit=50",
			"/measurements",
			"/memory",
			"/session",
		]);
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
				stale_after_hours: 3,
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
			"1 grant waits for provider cleanup on the listed client page. Review",
			"The last backup failed 3 hours ago. The backup storage was not available. Review",
			"2 memory issues are open. Review",
			"1 memory conflict is open. Review",
			"3 staged import items wait for your review. Review",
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
		const stale = { stale: true, stale_after_hours: 3, last_failed: null };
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
			"The newest complete backup is from 20 days ago. A backup must end each hour. Review",
		);
		server.onRead("/exports", {
			...view,
			completed: { count: 0, bytes: 0, latest_created_at: null },
			attention: stale,
		});
		await mount("/owner", { server });
		expect(textOf(section("Needs attention"))).toContain(
			"No backup is complete. Review",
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
			"No item needs attention in the data that loaded. The console did not read: the client pages after the first page",
		);
		expect(
			byRole("link", "Manage clients", attention).getAttribute("href"),
		).toBe("/owner/clients");
		const devices = section("Devices");
		expect(devices.textContent).not.toContain("No device is connected");
		expect(devices.textContent).toContain(
			"No device is on the first client page.",
		);
	});

	it("adds the unread sources below a list that has items", async () => {
		const server = fakeServer();
		server.onRead("/exports", () => refused("unavailable", 503));
		await mount("/owner", { server });
		const attention = section("Needs attention");
		expect(allByRole("list", undefined, attention)[0]?.children.length).toBe(4);
		expect(textOf(attention)).toContain(
			"This list is possibly not complete. The console did not read: the backups",
		);
	});

	it("keeps each other part when one read fails", async () => {
		for (const [read, title] of [
			["/measurements", "Requests today"],
			["/clients", "Devices"],
			["/memory", "Needs attention"],
		] as const) {
			const server = fakeServer();
			server.onRead(read, () => refused("unavailable", 503));
			await mount("/owner", { server });
			expect(allByRole("alert"), read).toHaveLength(0);
			expect(byRole("heading", "Overview")).toBeTruthy();
			if (read !== "/memory")
				expect(textOf(section(title)), read).toContain(
					"This part did not load. The service is not available now.",
				);
			else
				expect(textOf(section(title))).toContain(
					"The console did not read: the state of agent memory",
				);
			// The parts with data stay.
			if (read !== "/clients")
				expect(devices().length, read).toBeGreaterThan(0);
			if (read !== "/measurements")
				expect(textOf(section("Requests today"))).toContain("REST requests");
		}
	});

	it("shows the state of the complete screen only when each read failed", async () => {
		const server = fakeServer();
		for (const read of ["/clients", "/measurements", "/exports", "/memory"])
			server.onRead(read, () => refused("unavailable", 503));
		await mount("/owner", { server });
		expect(byRole("alert").textContent).toContain(
			"The service is not available now",
		);
	});

	it("shows each device with its state and last-seen time, and never a percentage", async () => {
		await mount("/owner");
		expect(devices().map((device) => nameOf(device))).toEqual([
			"Studio laptop Active · Last seen 2026-01-15 11:59",
			"Reading tablet Active · Last seen 2026-01-15 11:00",
			"client-phone Revoked · Not seen yet",
		]);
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
			"client-phone Revoked · Not seen yet",
		);
		localStorage.setItem("vw-sync-view", "large");
		await mount("/owner");
		expect(document.querySelector(".vw-devices")?.className).toBe(
			"vw-devices vw-devices--large",
		);
	});

	it("says when no device is connected and when more clients exist on later pages", async () => {
		const server = fakeServer();
		server.onRead("/clients", {
			clients: clients().clients.filter((item) => item.kind !== "device"),
			next_cursor: "v1:32",
		});
		await mount("/owner", { server });
		expect(section("Devices").textContent).toContain("No device");
		expect(section("Devices").textContent).toContain("first client page");
	});

	it("shows the requests of the day as lower bounds, with a link to all measurements", async () => {
		await mount("/owner");
		const part = section("Requests today");
		expect(textOf(part.querySelector("dl") as Element)).toBe(
			"REST requests 1.2k MCP requests 290",
		);
		expect(part.textContent).toContain(
			"Observed lower bound. observed, fresh.",
		);
		await click(byRole("link", "All measurements", part));
		expect(location.pathname).toBe("/owner/measurements");
	});

	it("counts the clients of the listed page by kind", async () => {
		await mount("/owner");
		const part = section("Clients by kind");
		expect(textOf(part.querySelector("dl") as Element)).toBe(
			"Device 3 Agent 1 App 1",
		);
		expect(part.textContent).toContain("Counts of the first page of clients.");
		expect(part.textContent).not.toMatch(/listed/i);
		await click(byRole("link", "Manage clients", part));
		expect(location.pathname).toBe("/owner/clients");
	});

	it("shows each text in Spanish", async () => {
		document.documentElement.lang = "es";
		await mount("/owner");
		expect(byRole("heading", "Resumen")).toBeTruthy();
		expect(byRole("heading", "Requiere atención")).toBeTruthy();
	});
});
