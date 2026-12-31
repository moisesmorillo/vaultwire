import {
	EPOCH,
	exportResult,
	exportsView,
	NOW,
} from "@console/test-fixtures/data";
import {
	allByRole,
	blocked,
	byRole,
	cellText,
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
	// The ages of the metrics count from the instant of the synthetic data.
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
});

afterEach(() => {
	vi.useRealTimers();
	document.body.innerHTML = "";
	document.documentElement.lang = "";
});

/**
 * Texts of the metrics of the export schedule: the label, the value and the note of each. The
 * help text of a metric shows on request, so it is not a part of these texts.
 */
function schedule(): string[] {
	const list = document.querySelector('dl[aria-label="Export schedule"]');
	return Array.from(list?.children ?? [], (metric) =>
		[
			metric.querySelector("dt")?.firstChild?.textContent ?? "",
			...Array.from(metric.querySelectorAll("dd > span"), (part) =>
				(part.textContent ?? "").trim(),
			),
		].join(" "),
	);
}

describe("backups screen", () => {
	it("shows the schedule, the retained snapshots and their size", async () => {
		await mount("/owner/exports");
		expect(byRole("heading", "Packed baseline exports").tagName).toBe("H1");
		expect(mainText()).toContain(
			"Exports run hourly at :00 UTC and remain available for 15 days. Only completed exports can be downloaded.",
		);
		expect(schedule()).toEqual([
			// A date shows its age first and the exact time after it.
			"Last snapshot 1 hour ago 2026-01-15 11:00 UTC",
			"Next run in 1 hour 2026-01-15 13:00 UTC",
			"Retained 2 snapshots 2.6 MB",
		]);
	});

	it("lists each completed snapshot with a download link that names its time", async () => {
		await mount("/owner/exports");
		expect(byRole("heading", "Completed snapshots")).toBeTruthy();
		expect(
			allByRole("row").map((row) =>
				Array.from(row.children, (cell) => cellText(cell)),
			),
		).toEqual([
			["2026-01-15 11:00 UTC", "2.5 MB", "Download"],
			["2026-01-15 10:00 UTC", "under 0.1 MB", "Download"],
		]);
		// Each link downloads the archive of its own row, not the newest archive.
		// The download is a document of the server, not a screen of the console.
		expect(
			allByRole("link", /^Download the export of/).map((link) => [
				nameOf(link),
				link.getAttribute("href"),
			]),
		).toEqual([
			[
				"Download the export of 2026-01-15 11:00 UTC",
				`/owner/exports/${EPOCH}/1/download`,
			],
			[
				"Download the export of 2026-01-15 10:00 UTC",
				`/owner/exports/${EPOCH}/2/download`,
			],
		]);
	});

	it("lists each failed export with its failure kind", async () => {
		await mount("/owner/exports");
		const section = byRole("heading", "Failed exports").closest("section");
		expect(nameOf(byRole("list", undefined, section as HTMLElement))).toBe(
			"2026-01-15 09:00 UTC — The export storage was not available. export_storage_unavailable",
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
			// No export is complete, so the screen does not call the time unknown.
			"Last snapshot Never",
			"Next run in 1 hour 2026-01-15 13:00 UTC",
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
		await mount("/owner/exports", { server });
		const reads = server.reads.length;
		await click(byRole("button", "Create export now"));
		expect(server.changes).toEqual([{ path: "/exports", body: {} }]);
		expect(allByRole("status").map((status) => status.textContent)).toContain(
			"The export started. It appears in the list when it is complete.",
		);
		expect(server.reads.slice(reads)).toEqual(["/exports?limit=50"]);
	});

	it("shows a running start and sends one request for two clicks", async () => {
		const server = fakeServer();
		const held = gate();
		server.onChange("/exports", held.answer);
		await mount("/owner/exports", { server });
		const button = byRole("button", "Create export now") as HTMLButtonElement;
		await click(button);
		expect(blocked(button)).toBe(true);
		expect(button.textContent).toBe("Working…");
		await click(button);
		expect(server.changes).toHaveLength(1);
		held.open(exportResult());
		await settle();
		expect(byRole("button", "Create export now")).toBeTruthy();
	});

	it("says at once when the export failed, with the failure kind", async () => {
		const server = fakeServer();
		server.onChange(
			"/exports",
			exportResult({
				status: "failed",
				failure: { kind: "export_limit_exceeded" },
			}),
		);
		await mount("/owner/exports", { server });
		await click(byRole("button", "Create export now"));
		expect(byRole("alert").textContent).toBe(
			"The export failed. The export was larger than its limit.",
		);
	});

	it("says that the result is unknown after an outage, reads the list and lets no start run before that read", async () => {
		const server = fakeServer();
		// A second export has a new server time, so a blind retry can start two exports.
		for (const answer of [
			() => refused("unavailable", 503),
			() => failed({ kind: "offline" }),
			() => failed({ kind: "unexpected", status: 502 }),
			// The export started, the browser sent the request again, and the state was used.
			() => refused("csrf_rejected", 403),
			() => refused("stale_revision", 500),
		]) {
			server.onChange("/exports", answer);
			server.onRead("/exports", exportsView());
			server.changes.length = 0;
			await mount("/owner/exports", { server });
			// The read after the change stays open.
			const held = gate();
			server.onRead("/exports", held.answer);
			const reads = server.reads.length;
			await click(byRole("button", "Create export now"));
			expect(server.reads.slice(reads)).toEqual(["/exports?limit=50"]);
			// No new start can run before that read ends.
			const button = byRole("button", "Create export now");
			expect(blocked(button)).toBe(true);
			await click(button);
			expect(server.changes).toHaveLength(1);
			held.open(exportsView());
			await settle();
			const alert = byRole("alert").textContent ?? "";
			expect(alert).toContain(
				"The console did not get the result of this change. The change is possibly complete.",
			);
			expect(alert).toContain("This screen now shows the current data.");
			expect(alert).not.toContain("Nothing changed");
			expect(blocked(byRole("button", "Create export now"))).toBe(false);
		}
	});

	it("keeps a running start and its unknown result when the owner leaves the screen and returns", async () => {
		const server = fakeServer();
		const held = gate();
		server.onChange("/exports", held.answer);
		await mount("/owner/exports", { server, pollInterval: 40 });
		await click(byRole("button", "Create export now"));
		expect(server.changes).toHaveLength(1);
		await click(byRole("link", "Clients", byRole("navigation")));
		expect(byRole("heading", "Connected clients")).toBeTruthy();
		await click(byRole("link", "Backups", byRole("navigation")));
		// The new screen knows that the start still runs.
		const working = byRole("button", "Working…");
		expect(blocked(working)).toBe(true);
		await click(working);
		expect(server.changes).toHaveLength(1);
		// The request fails after it left the browser, and each read fails too.
		server.onRead("/exports", () => failed({ kind: "offline" }));
		const reads = server.reads.length;
		held.open(failed({ kind: "offline" }));
		await settle();
		expect(byRole("alert").textContent).toContain(
			"The console did not get the result of this change. The change is possibly complete.",
		);
		expect(server.reads.slice(reads)).toContain("/exports?limit=50");
		const button = byRole("button", "Create export now");
		expect(blocked(button)).toBe(true);
		await click(button);
		expect(server.changes).toHaveLength(1);
		// The owner leaves and returns one more time: the guard stays.
		await click(byRole("link", "Clients", byRole("navigation")));
		await click(byRole("link", "Backups", byRole("navigation")));
		expect(blocked(byRole("button", "Create export now"))).toBe(true);
		await click(byRole("button", "Create export now"));
		expect(server.changes).toHaveLength(1);
		// The new screen has no data yet, so it also shows why its read failed.
		expect(
			allByRole("alert")
				.map((alert) => alert.textContent)
				.join(" "),
		).toContain("possibly complete");
		// A good read that started after the change frees the start.
		server.onRead("/exports", exportsView());
		for (let turn = 0; turn < 40; turn += 1) {
			if (!blocked(byRole("button", "Create export now"))) break;
			await new Promise((resolve) => setTimeout(resolve, 50));
			await settle();
		}
		expect(blocked(byRole("button", "Create export now"))).toBe(false);
		await click(byRole("button", "Create export now"));
		expect(server.changes).toHaveLength(2);
	});

	it("shows the screen that returns a start that ended well while the owner was away", async () => {
		const server = fakeServer();
		const held = gate();
		server.onChange("/exports", held.answer);
		await mount("/owner/exports", { server });
		await click(byRole("button", "Create export now"));
		await click(byRole("link", "Clients", byRole("navigation")));
		await click(byRole("link", "Backups", byRole("navigation")));
		const reads = server.reads.length;
		held.open(exportResult());
		await settle();
		// The view that shows the resource now reads the data after the change.
		expect(server.reads.slice(reads)).toContain("/exports?limit=50");
		expect(blocked(byRole("button", "Create export now"))).toBe(false);
		expect(allByRole("alert")).toHaveLength(0);
	});

	it("keeps each start blocked while the read after an unknown result fails, and frees it after a good read", async () => {
		const server = fakeServer();
		server.onChange("/exports", () => failed({ kind: "offline" }));
		const { poll } = await mount("/owner/exports", {
			server,
			pollInterval: 40,
		});
		server.onRead("/exports", () => failed({ kind: "offline" }));
		await click(byRole("button", "Create export now"));
		const button = byRole("button", "Create export now");
		expect(blocked(button)).toBe(true);
		expect(byRole("alert").textContent).toContain(
			"The console reads the current data now. You can make a change after that read.",
		);
		await click(button);
		expect(server.changes).toHaveLength(1);
		server.onRead("/exports", exportsView());
		await poll();
		expect(blocked(byRole("button", "Create export now"))).toBe(false);
		expect(byRole("alert").textContent).toContain(
			"This screen now shows the current data. Examine it before you decide again.",
		);
		await click(byRole("button", "Create export now"));
		expect(server.changes).toHaveLength(2);
	});

	it("says when the start did not leave the browser", async () => {
		const server = fakeServer();
		await mount("/owner/exports", { server });
		server.failAll({ kind: "offline" });
		await click(byRole("button", "Create export now"));
		expect(byRole("alert").textContent).toBe(
			"You are offline. Nothing changed. Try again.",
		);
		expect(blocked(byRole("button", "Create export now"))).toBe(false);
	});

	it("shows each text in Spanish", async () => {
		document.documentElement.lang = "es";
		await mount("/owner/exports");
		expect(byRole("button", "Crear exportación ahora")).toBeTruthy();
		const metrics = Array.from(
			document.querySelectorAll("dl.vw-metrics .vw-metric dd"),
			(value) => nameOf(value),
		);
		expect(metrics).toEqual([
			"hace 1 hora 2026-01-15 11:00 UTC",
			"dentro de 1 hora 2026-01-15 13:00 UTC",
			"2 copias 2,6 MB",
		]);
		expect(mainText()).toContain("Conservadas");
	});
});
