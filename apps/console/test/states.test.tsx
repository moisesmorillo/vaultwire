import { PROJECT_A } from "@console/test-fixtures/data";
import {
	allByRole,
	byRole,
	click,
	mainText,
	mount,
	settle,
} from "@console/test-fixtures/mount";
import {
	ANY_ANSWER,
	failed,
	fakeServer,
	gate,
	refused,
} from "@console/test-fixtures/server";
import { afterEach, describe, expect, it } from "vitest";

afterEach(() => {
	document.body.innerHTML = "";
	document.documentElement.lang = "";
});

/** Each screen that reads data: its URL, the read that gives its data, and its main heading. */
const SCREENS = [
	["/owner", "/clients", "Overview"],
	["/owner/clients", "/clients", "Connected clients"],
	["/owner/exports", "/exports", "Backups"],
	["/owner/blob-gc", "/blob-gc", "Storage"],
	["/owner/measurements", "/measurements", "Service measurements"],
	["/owner/memory", "/memory", "Memory"],
	["/owner/memory/records?scope=general", "/memory/records", "Memories"],
	[`/owner/memory/import?project=${PROJECT_A}`, "/memory/import", "Import"],
] as const;

describe.each(SCREENS)("states of %s", (path, read, title) => {
	it("says that the versions differ and offers a page reload when an answer has another contract", async () => {
		const server = fakeServer();
		server.onRead(read, () => failed({ kind: "mismatch", status: 200 }));
		await mount(path, { server });
		const alert = byRole("alert");
		expect(alert.textContent).toContain(
			"The console and the service have different versions",
		);
		expect(alert.textContent).toContain(
			"Reload the page to get the current console.",
		);
		// The server answered, so the text must not say that it did not.
		expect(alert.textContent).not.toContain("did not answer");
		expect(byRole("button", "Reload the page", alert)).toBeTruthy();
		expect(allByRole("button", "Try again", alert)).toHaveLength(0);
	});

	it("shows a loading state with the heading, then the data", async () => {
		const server = fakeServer();
		const held = gate();
		const data = await server.api.read(read, ANY_ANSWER);
		server.reads.length = 0;
		server.onRead(read, held.answer);
		await mount(path, { server });
		expect(byRole("heading", title).tagName).toBe("H1");
		expect(byRole("status", "Loading…")).toBeTruthy();
		if (!data.ok) throw new Error("The fixture has no data for this read");
		held.open(data.data);
		await settle();
		expect(allByRole("status", "Loading…")).toHaveLength(0);
	});

	it("says that the data did not load and loads it on a retry", async () => {
		const server = fakeServer();
		server.failAll({ kind: "unexpected", status: 500 });
		await mount(path, { server });
		if (path === "/owner") {
			// Each section of the overview has its own failure and its own retry. The state of
			// the complete screen is for an ended session, a version difference and no network.
			expect(allByRole("alert")).toHaveLength(0);
			// The newest changes and the chart try again by themselves. The parts that come from
			// the reads of the screen have a control.
			const notice = allByRole("status").find(
				(status) =>
					status.textContent?.includes("This part did not load.") &&
					status.querySelector("button"),
			);
			expect(notice?.textContent).toContain(
				"The console did not understand the answer of the service. Reload the page.",
			);
			server.failAll(null);
			await click(byRole("button", "Try again", notice));
			expect(document.querySelectorAll(".vw-devices > *").length).toBe(3);
			return;
		}
		const alert = byRole("alert");
		expect(alert.textContent).toContain("The data did not load");
		expect(alert.textContent).toContain("Your data did not change.");
		server.failAll(null);
		await click(byRole("button", "Try again", alert));
		expect(allByRole("alert")).toHaveLength(0);
		expect(byRole("heading", title)).toBeTruthy();
	});

	it("says when the console is offline", async () => {
		const server = fakeServer();
		server.failAll({ kind: "offline" });
		await mount(path, { server });
		expect(byRole("alert").textContent).toContain("You are offline");
		expect(byRole("button", "Try again")).toBeTruthy();
	});

	it("offers a new sign-in when the session ended", async () => {
		const server = fakeServer();
		server.failAll({ kind: "session" });
		await mount(path, { server });
		expect(mainText()).toContain("Your session ended");
		expect(mainText()).toContain("Cloudflare Access needs a new sign-in.");
		expect(byRole("button", "Reload and sign in")).toBeTruthy();
		// A screen without a session has no data and no action of its own.
		expect(allByRole("row")).toHaveLength(0);
	});

	it("says when the service is not available", async () => {
		const server = fakeServer();
		server.onRead(read, () => refused("unavailable", 503));
		await mount(path, { server });
		// The overview has more reads, so one failed read is a notice in its part of the screen.
		const notices = allByRole(path === "/owner" ? "status" : "alert").filter(
			(notice) => notice.textContent?.includes("The service is not available"),
		);
		expect(notices.length).toBeGreaterThan(0);
	});

	it("keeps the old data and says that it is old when a later read fails", async () => {
		const server = fakeServer();
		// The interval is long, so no automatic load comes between the click and the count.
		const { poll } = await mount(path, { server, pollInterval: 300 });
		// Without a network no section of the overview can load, so one failed read is enough.
		const reads = [read];
		for (const name of reads)
			server.onRead(name, () => failed({ kind: "offline" }));
		await poll();
		const banner = allByRole("status").find((status) =>
			status.textContent?.includes("You are offline"),
		);
		expect(banner?.textContent).toMatch(
			/Offline\. Showing data from \d\d:\d\d\./,
		);
		expect(byRole("heading", title)).toBeTruthy();
		expect(allByRole("alert")).toHaveLength(0);
		await click(byRole("button", "Try again", banner));
		// The path without its query, so a second read below the same path does not count.
		expect(
			server.reads.filter((sent) => sent.split("?")[0] === read).length,
		).toBe(3);
	});
});

describe("refused reads", () => {
	it("says when the signed-in account is not the owner", async () => {
		const server = fakeServer();
		server.onRead("/clients", () => refused("forbidden", 403));
		await mount("/owner/clients", { server });
		expect(byRole("alert").textContent).toContain(
			"The account that you used is not the owner of this vault. Sign in with the account of the owner.",
		);
	});

	it("says when a memory scope does not exist", async () => {
		const server = fakeServer();
		server.onRead("/memory/records", () => refused("not_found", 404));
		await mount("/owner/memory/records?scope=general", { server });
		expect(byRole("alert").textContent).toContain("This page does not exist");
	});

	it("says that the read removed nothing when the storage facts are not available", async () => {
		const server = fakeServer();
		server.onRead("/blob-gc", () => refused("blob_gc_unavailable", 503));
		await mount("/owner/blob-gc", { server });
		const alert = byRole("alert");
		expect(alert.textContent).toContain(
			"The storage facts are not available now",
		);
		expect(alert.textContent).toContain(
			"The service could not count the unused files. This read removed nothing. Try again in a moment.",
		);
	});
});
