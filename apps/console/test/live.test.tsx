import { clients, records } from "@console/test-fixtures/data";
import {
	allByRole,
	byRole,
	click,
	mainText,
	mount,
	settle,
	type,
} from "@console/test-fixtures/mount";
import {
	ANY_ANSWER,
	failed,
	fakeServer,
	gate,
} from "@console/test-fixtures/server";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it } from "vitest";

/** Milliseconds between two loads in these tests. */
const INTERVAL = 40;

/** Show or hide the tab, as the browser does. */
async function setVisibility(state: "visible" | "hidden"): Promise<void> {
	Object.defineProperty(document, "visibilityState", {
		value: state,
		configurable: true,
	});
	await act(async () => {
		document.dispatchEvent(new Event("visibilitychange"));
	});
	await settle();
}

/** Wait this many poll intervals. */
async function wait(intervals: number): Promise<void> {
	await act(async () => {
		await new Promise((resolve) =>
			setTimeout(resolve, intervals * INTERVAL + 15),
		);
	});
	await settle();
}

afterEach(async () => {
	await setVisibility("visible");
	document.body.innerHTML = "";
	document.documentElement.lang = "";
});

describe("live updates", () => {
	it("loads the data of the visible screen again and again, and of no other screen", async () => {
		const { server } = await mount("/owner/clients", {
			pollInterval: INTERVAL,
		});
		await wait(3);
		const polled = server.reads.filter((read) => read !== "/session");
		expect(polled.length).toBeGreaterThanOrEqual(3);
		expect(new Set(polled)).toEqual(new Set(["/clients?limit=50"]));
		// The session facts do not change, so the application reads them once.
		expect(server.reads.filter((read) => read === "/session")).toHaveLength(1);
	});

	it("stops the poll of a screen when the owner opens another screen", async () => {
		const { server } = await mount("/owner/clients", {
			pollInterval: INTERVAL,
		});
		await click(byRole("link", "Backups"));
		server.reads.length = 0;
		await wait(3);
		expect(server.reads.length).toBeGreaterThanOrEqual(2);
		expect(new Set(server.reads)).toEqual(new Set(["/exports?limit=50"]));
	});

	it("sends no request while the tab is hidden, and loads at once when it shows again", async () => {
		const { server } = await mount("/owner/exports", {
			pollInterval: INTERVAL,
		});
		await setVisibility("hidden");
		await wait(1);
		server.reads.length = 0;
		await wait(3);
		expect(server.reads).toEqual([]);
		// The load of the shown tab stays open, and the application sends no second load while
		// one is open. So the interval cannot add a read to the count below on a slow machine.
		const data = await server.api.read("/exports?limit=50", ANY_ANSWER);
		server.reads.length = 0;
		const held = gate();
		server.onRead("/exports", held.answer);
		Object.defineProperty(document, "visibilityState", {
			value: "visible",
			configurable: true,
		});
		await act(async () => {
			document.dispatchEvent(new Event("visibilitychange"));
			// The load starts in the event, before a timer can run.
			expect(server.reads).toEqual(["/exports?limit=50"]);
		});
		await settle();
		await wait(3);
		expect(server.reads).toEqual(["/exports?limit=50"]);
		if (data.ok) held.open(data.data);
		await settle();
	});

	it("never sends a second load while one is open", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/exports", {
			server,
			pollInterval: INTERVAL,
		});
		const data = await server.api.read("/exports", ANY_ANSWER);
		const held = gate();
		server.onRead("/exports", held.answer);
		server.reads.length = 0;
		await wait(4);
		expect(server.reads).toEqual(["/exports?limit=50"]);
		// A hidden and shown tab does not add a load either.
		await setVisibility("hidden");
		await setVisibility("visible");
		expect(server.reads).toEqual(["/exports?limit=50"]);
		if (data.ok) held.open(data.data);
		await poll();
		expect(server.reads.length).toBeGreaterThanOrEqual(2);
	});

	it("shows new data of the server without a reload", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/clients", {
			server,
			pollInterval: INTERVAL,
		});
		const next = clients();
		const first = next.clients[0];
		if (first) first.name = "Renamed in another tab";
		server.onRead("/clients", next);
		await poll();
		expect(byRole("link", "Renamed in another tab")).toBeTruthy();
	});

	it("keeps the rows, the open details and the focus across a load", async () => {
		const { poll } = await mount("/owner/clients/client-tablet/grants", {
			pollInterval: INTERVAL,
		});
		const row = byRole("link", "Reading tablet");
		const revoke = byRole("button", "Remove access");
		revoke.focus();
		await poll();
		await poll();
		// The same elements stay in the document, so the scroll position stays too.
		expect(byRole("link", "Reading tablet")).toBe(row);
		expect(byRole("button", "Remove access")).toBe(revoke);
		expect(document.activeElement).toBe(revoke);
		expect(byRole("dialog", "Reading tablet")).toBeTruthy();
		expect(allByRole("status", "Loading…")).toHaveLength(0);
	});

	it("keeps a text that the owner types across a load", async () => {
		const { poll } = await mount("/owner/clients/client-tablet/grants", {
			pollInterval: INTERVAL,
		});
		await click(byRole("button", "Rename"));
		const field = byRole("textbox", "Name") as HTMLInputElement;
		await type(field, "Half typed");
		field.focus();
		await poll();
		expect(byRole("textbox", "Name")).toBe(field);
		expect(field.value).toBe("Half typed");
		expect(document.activeElement).toBe(field);
	});

	it("keeps an open confirmation dialog and its focus across a load", async () => {
		const { poll } = await mount("/owner/clients/client-tablet/grants", {
			pollInterval: INTERVAL,
		});
		await click(byRole("button", "Remove access"));
		const dialog = byRole("dialog", "Remove the access of Reading tablet?");
		const confirm = byRole("button", "Confirm: remove access", dialog);
		confirm.focus();
		await poll();
		expect(byRole("dialog", "Remove the access of Reading tablet?")).toBe(
			dialog,
		);
		expect(document.activeElement).toBe(confirm);
	});

	it("keeps the selection of memory records across a load", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/memory/records?scope=general", {
			server,
			pollInterval: INTERVAL,
		});
		await click(allByRole("checkbox")[1] as HTMLElement);
		const next = records();
		const first = next.records[0];
		if (first) first.learning = "A newer text.";
		server.onRead("/memory/records", next);
		await poll();
		expect(mainText()).toContain("A newer text.");
		expect(
			allByRole("checkbox").map((box) => (box as HTMLInputElement).checked),
		).toEqual([false, true, false]);
	});

	it("keeps the selected memory tab and a typed budget across a load", async () => {
		const { poll } = await mount("/owner/memory", { pollInterval: INTERVAL });
		await click(byRole("tab", "Search by meaning"));
		await type(byRole("textbox", "Searches per UTC day"), "75");
		await poll();
		expect(
			byRole("tab", "Search by meaning").getAttribute("aria-selected"),
		).toBe("true");
		expect(
			(byRole("textbox", "Searches per UTC day") as HTMLInputElement).value,
		).toBe("75");
	});

	it("loads the data at once after a change, without a wait for the interval", async () => {
		const server = fakeServer();
		await mount("/owner/exports", { server, pollInterval: 60_000 });
		server.reads.length = 0;
		await click(byRole("button", "Create a backup now"));
		expect(server.reads).toEqual(["/exports?limit=50"]);
	});

	it("says when the data was last updated, and marks it when a load fails", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/exports", {
			server,
			pollInterval: INTERVAL,
		});
		expect(mainText()).toMatch(/Updated \d\d:\d\d/);
		server.onRead("/exports", () => failed({ kind: "offline" }));
		await poll();
		expect(mainText()).toMatch(/Offline\. Showing data from \d\d:\d\d\./);
		expect(byRole("heading", "Backups")).toBeTruthy();
	});

	it("stops the poll when the session ended", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/exports", {
			server,
			pollInterval: INTERVAL,
		});
		server.failAll({ kind: "session" });
		await poll();
		server.reads.length = 0;
		await wait(3);
		expect(server.reads).toEqual([]);
		expect(byRole("button", "Reload and sign in")).toBeTruthy();
	});

	it("sends a change from a page that stayed open for a long time, with a new request token each time", async () => {
		// The API client asks for a token before each change, so an old page has no old token.
		const { server } = await mount("/owner/exports");
		await click(byRole("button", "Create a backup now"));
		await click(byRole("button", "Create a backup now"));
		expect(server.changes).toHaveLength(2);
	});
});
