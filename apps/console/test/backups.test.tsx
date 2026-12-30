import { EPOCH, exportsView } from "@console/test-fixtures/data";
import {
	allByRole,
	byRole,
	click,
	mainText,
	mount,
	nameOf,
	settle,
} from "@console/test-fixtures/mount";
import {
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

/** Texts of the facts of the export schedule. */
function schedule(): string[] {
	const list = document.querySelector('dl[aria-label="Export schedule"]');
	return Array.from(list?.children ?? [], (fact) => nameOf(fact));
}

describe("backups screen", () => {
	it("shows the schedule, the retained snapshots and their size", async () => {
		await mount("/owner/exports");
		expect(byRole("heading", "Packed baseline exports").tagName).toBe("H1");
		expect(mainText()).toContain(
			"Exports run hourly at :00 UTC and remain available for 15 days. Only completed exports can be downloaded.",
		);
		expect(schedule()).toEqual([
			"Last snapshot 2026-01-15 11:00 UTC",
			"Next run 2026-01-15 13:00 UTC",
			"Retained 2 snapshots 2.6 MB",
		]);
	});

	it("lists each completed snapshot with a download link that names its time", async () => {
		await mount("/owner/exports");
		expect(byRole("heading", "Completed snapshots")).toBeTruthy();
		expect(
			allByRole("row").map((row) =>
				Array.from(row.children, (cell) => cell.textContent),
			),
		).toEqual([
			["2026-01-15 11:00 UTC", "2.5 MB", "Download"],
			["2026-01-15 10:00 UTC", "under 0.1 MB", "Download"],
		]);
		const link = byRole("link", "Download the export of 2026-01-15 11:00 UTC");
		// The download is a document of the server, not a screen of the console.
		expect(link.getAttribute("href")).toBe(
			`/owner/exports/${EPOCH}/1/download`,
		);
	});

	it("lists each failed export with its failure kind", async () => {
		await mount("/owner/exports");
		const section = byRole("heading", "Failed exports").closest("section");
		expect(nameOf(byRole("list", undefined, section as HTMLElement))).toBe(
			"2026-01-15 09:00 UTC — export_storage_unavailable",
		);
	});

	it("says when no export is complete and none failed, and hides the retained fact", async () => {
		const server = fakeServer();
		server.onRead("/exports", {
			...exportsView(),
			snapshots: [],
			failed: [],
		});
		await mount("/owner/exports", { server });
		expect(mainText()).toContain("No completed exports.");
		expect(mainText()).toContain("No failed exports.");
		expect(schedule()).toEqual([
			"Last snapshot Unknown",
			"Next run 2026-01-15 13:00 UTC",
		]);
	});

	it("counts one retained snapshot in the singular", async () => {
		const server = fakeServer();
		const view = exportsView();
		server.onRead("/exports", {
			...view,
			snapshots: view.snapshots.slice(0, 1),
		});
		await mount("/owner/exports", { server });
		expect(schedule()[2]).toBe("Retained 1 snapshot 2.5 MB");
	});

	it("starts an export, says that it runs and reads the list again", async () => {
		const server = fakeServer();
		server.onChange("/exports", { status: "queued", failure: null });
		await mount("/owner/exports", { server });
		const reads = server.reads.length;
		await click(byRole("button", "Create export now"));
		expect(server.changes).toEqual([{ path: "/exports", body: {} }]);
		expect(byRole("status").textContent).toBe(
			"The export started. It appears in the list when it is complete.",
		);
		expect(server.reads.slice(reads)).toEqual(["/exports"]);
	});

	it("shows a running start and sends one request for two clicks", async () => {
		const server = fakeServer();
		const held = gate();
		server.onChange("/exports", held.answer);
		await mount("/owner/exports", { server });
		const button = byRole("button", "Create export now") as HTMLButtonElement;
		await click(button);
		expect(button.disabled).toBe(true);
		expect(button.textContent).toBe("Working…");
		button.disabled = false;
		await click(button);
		expect(server.changes).toHaveLength(1);
		held.open({ status: "queued", failure: null });
		await settle();
		expect(byRole("button", "Create export now")).toBeTruthy();
	});

	it("says at once when the export failed, with the failure kind", async () => {
		const server = fakeServer();
		server.onChange("/exports", {
			status: "failed",
			failure: { kind: "export_limit_exceeded" },
		});
		await mount("/owner/exports", { server });
		await click(byRole("button", "Create export now"));
		expect(byRole("alert").textContent).toBe(
			"The export failed: export_limit_exceeded.",
		);
	});

	it("says that nothing changed when the service refused the start", async () => {
		const server = fakeServer();
		server.onChange("/exports", () => refused("unavailable", 503));
		await mount("/owner/exports", { server });
		await click(byRole("button", "Create export now"));
		expect(byRole("alert").textContent).toBe(
			"The service is not available now. Nothing changed. Try again.",
		);
	});

	it("says when the start did not reach the server", async () => {
		const server = fakeServer();
		server.onChange("/exports", () => failed({ kind: "offline" }));
		await mount("/owner/exports", { server });
		await click(byRole("button", "Create export now"));
		expect(byRole("alert").textContent).toBe(
			"You are offline. Nothing changed. Try again.",
		);
	});

	it("shows each text in Spanish", async () => {
		document.documentElement.lang = "es";
		await mount("/owner/exports");
		expect(byRole("button", "Crear exportación ahora")).toBeTruthy();
		expect(mainText()).toContain("Conservadas 2 copias 2,6 MB");
	});
});
