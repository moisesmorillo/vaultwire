import { client, clients, memory } from "@console/test-fixtures/data";
import {
	allByRole,
	byRole,
	click,
	mainText,
	mount,
	nameOf,
	textOf,
} from "@console/test-fixtures/mount";
import { fakeServer } from "@console/test-fixtures/server";
import { afterEach, describe, expect, it } from "vitest";

afterEach(() => {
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
	it("reads the clients, the measurements and the memory state once each", async () => {
		const { server } = await mount("/owner");
		expect([...server.reads].sort()).toEqual([
			"/clients",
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
		await mount("/owner");
		const list = byRole("list", undefined, section("Needs attention"));
		expect(Array.from(list.children, (item) => nameOf(item))).toEqual([
			"1 grant waits for provider cleanup on the listed client page. Review",
			"2 memory issues are open. Review",
			"1 memory conflict is open. Review",
			"3 staged import items wait for your review. Review",
		]);
		await click(allByRole("link", "Review", list)[1] as HTMLElement);
		expect(location.pathname).toBe("/owner/memory");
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
		await mount("/owner", { server });
		expect(section("Needs attention").textContent).toContain(
			"Nothing needs attention.",
		);
	});

	it("shows each device with its state and last-seen time, and never a percentage", async () => {
		await mount("/owner");
		expect(devices().map((device) => nameOf(device))).toEqual([
			"Studio laptop Active · Last seen 2026-01-15 11:59 UTC",
			"Reading tablet Active · Last seen 2026-01-15 11:00 UTC",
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

	it("shows the devices in each of the three views and keeps the selected view", async () => {
		await mount("/owner");
		const group = document.querySelector(
			'[role="group"][aria-label="Device view"]',
		);
		expect(document.querySelector(".vw-devices")?.className).toBe(
			"vw-devices vw-devices--compact",
		);
		expect(byRole("button", "Compact rings").getAttribute("aria-pressed")).toBe(
			"true",
		);
		await click(byRole("button", "Bars", group as HTMLElement));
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
		await click(byRole("button", "Large rings", group as HTMLElement));
		expect(document.querySelector(".vw-devices")?.className).toBe(
			"vw-devices vw-devices--large",
		);
		// The view stays for the next visit.
		await mount("/owner");
		expect(byRole("button", "Large rings").getAttribute("aria-pressed")).toBe(
			"true",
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
			"device 3 agent 1 app 1",
		);
		expect(part.textContent).toContain("Listed client page only.");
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
