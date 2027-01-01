import {
	EPOCH,
	exportResult,
	exportRun,
	exportsView,
	failedRun,
	NOW,
	runningRun,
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
	rowOf,
	settle,
	textOf,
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
	const list = document.querySelector('dl[aria-label="Backup schedule"]');
	return Array.from(list?.children ?? [], (metric) =>
		[
			metric.querySelector("dt")?.firstChild?.textContent ?? "",
			...Array.from(metric.querySelectorAll("dd > span"), (part) =>
				(part.textContent ?? "").trim(),
			),
		].join(" "),
	);
}

/** Cell texts of each body row of the list, as a wide window shows them. */
function rows(): string[][] {
	return allByRole("row").map((row) =>
		Array.from(row.children, (cell) => cellText(cell)),
	);
}

/** Each fact of a detail window as `name: value`. */
function facts(dialog: HTMLElement): string[] {
	return Array.from(
		dialog.querySelectorAll("dl dt"),
		(name) => `${textOf(name)}: ${textOf(name.nextElementSibling as Element)}`,
	);
}

/** Text of the attention notice of the screen. */
function attention(): string {
	return textOf(document.querySelector(".vw-notice--warning") as Element);
}

describe("backups screen", () => {
	it("shows the schedule, the retained snapshots and their size", async () => {
		await mount("/owner/exports");
		expect(byRole("heading", "Backups").tagName).toBe("H1");
		expect(mainText()).toContain(
			"The service starts a backup of your vault each 3 hours. You can download each complete backup for 15 days.",
		);
		expect(schedule()).toEqual([
			// A date shows its age first and the exact time after it.
			"Last backup 1 hour ago 2026-01-15 11:00",
			"Next backup in 3 hours 2026-01-15 15:00",
			"Kept 2 backups 2.6 MB",
		]);
	});

	it("lists each run with its state, its duration and its size, and a download for a complete one", async () => {
		await mount("/owner/exports");
		expect(byRole("heading", "History").tagName).toBe("H2");
		expect(
			allByRole("columnheader").map((header) => header.textContent),
		).toEqual(["Created", "State", "Duration", "Size", "Download"]);
		expect(rows()).toEqual([
			["2026-01-15 11:00", "Complete", "40 s", "2.5 MB", "Download"],
			["2026-01-15 10:00", "Complete", "3 s", "less than 0.1 MB", "Download"],
			// A failed run is a row of the same list, with no size and no download.
			["2026-01-15 09:00", "Failed", "2 s", "", ""],
		]);
		// An empty cell is not a fact, so a phone shows no separator for it.
		expect(
			allByRole("row").map(
				(row) => row.children[3]?.classList.contains("vw-fact") ?? false,
			),
		).toEqual([true, true, false]);
		// A phone shows only the icon of a download, and the link keeps its name.
		expect(
			allByRole("link", /^Download the backup of/)[0]?.querySelector(
				".vw-only-desk",
			)?.textContent,
		).toBe("Download");
		// Each link downloads the archive of its own row, not the newest archive.
		// The download is a document of the server, not a screen of the console.
		expect(
			allByRole("link", /^Download the backup of/).map((link) => [
				nameOf(link),
				link.getAttribute("href"),
			]),
		).toEqual([
			[
				"Download the backup of 2026-01-15 11:00",
				`/owner/exports/${EPOCH}/1/download`,
			],
			[
				"Download the backup of 2026-01-15 10:00",
				`/owner/exports/${EPOCH}/2/download`,
			],
		]);
	});

	it("shows a run in progress as a row from its start, with real progress and its running time", async () => {
		const server = fakeServer();
		server.onRead("/exports", {
			...exportsView(),
			runs: [runningRun(), ...(exportsView().runs ?? [])],
		});
		await mount("/owner/exports", { server });
		expect(rows()[0]).toEqual([
			"2026-01-15 11:58",
			"In progress · 500 of 1,250 files",
			"1 min 5 s",
			"",
			"",
		]);
		const bar = byRole("progressbar");
		expect(bar.getAttribute("aria-label")).toBe(
			"Progress of the backup of 2026-01-15 11:58",
		);
		expect([bar.getAttribute("value"), bar.getAttribute("max")]).toEqual([
			"20000000",
			"50000000",
		]);
	});

	it("reads the list again in a short time while a run is in progress, and stops when it ends", async () => {
		const server = fakeServer();
		server.onRead("/exports", { ...exportsView(), runs: [runningRun()] });
		// The interval of the screen is long: only the short refresh of a run can read again.
		await mount("/owner/exports", { server, pollInterval: 60_000 });
		const reads = server.reads.length;
		server.onRead("/exports", { ...exportsView(), runs: [exportRun()] });
		await vi.waitFor(
			async () => {
				await settle();
				expect(rows()[0]?.[1]).toBe("Complete");
			},
			{ timeout: 4_000, interval: 100 },
		);
		expect(server.reads.length).toBe(reads + 1);
		// No run works now, so no more short refresh comes.
		await new Promise((resolve) => setTimeout(resolve, 2_300));
		await settle();
		expect(server.reads.length).toBe(reads + 1);
	}, 10_000);

	it("shows a copy that the storage removed as a row without a download", async () => {
		const server = fakeServer();
		server.onRead("/exports", {
			...exportsView(),
			runs: [
				exportRun(),
				exportRun({
					started_at: new Date(NOW - 16 * 86_400_000).toISOString(),
					state: "removed",
					download_url: null,
				}),
			],
			completed: { ...exportsView().completed, count: 2, bytes: 5_000_000 },
			retained: { count: 1, bytes: 2_500_000 },
		});
		await mount("/owner/exports", { server });
		expect(rows()[1]).toEqual([
			"2025-12-30 12:00",
			"Expired",
			"40 s",
			"2.5 MB",
			"",
		]);
		expect(allByRole("link", /^Download the backup of/)).toHaveLength(1);
		// The retained metric counts only the copy that the owner can download.
		expect(schedule()[2]).toBe("Kept 1 backup 2.5 MB");
	});

	it("opens the detail of a run with each fact and the download", async () => {
		await mount("/owner/exports");
		const row = rowOf(`${EPOCH}/${new Date(NOW - 3_600_000).toISOString()}`);
		expect(row.tabIndex).toBe(0);
		await click(row.firstElementChild as HTMLElement);
		const dialog = byRole("dialog", "Backup of 2026-01-15 11:00");
		expect(facts(dialog)).toEqual([
			"State: Complete",
			"Started: 1 hour ago · 2026-01-15 11:00",
			"Ended: 59 minutes ago · 2026-01-15 11:00",
			"Duration: 40 s",
			"Size: 2.5 MB",
			"Files: 1,250",
		]);
		expect(
			byRole("link", /^Download the backup of/, dialog).getAttribute("href"),
		).toBe(`/owner/exports/${EPOCH}/1/download`);
		await click(byRole("button", "Close", dialog));
		expect(allByRole("dialog")).toHaveLength(0);
		expect(document.activeElement).toBe(row);
		// The row holds one real control that opens the detail. It is not a second Tab stop.
		const opener = byRole("button", "2026-01-15 11:00", row);
		expect(opener.tabIndex).toBe(-1);
		expect(opener.getAttribute("aria-haspopup")).toBe("dialog");
		await click(opener);
		expect(byRole("dialog", "Backup of 2026-01-15 11:00")).toBeTruthy();
	});

	it("says in the detail why a run failed, in plain words and without a code", async () => {
		const server = fakeServer();
		server.onRead("/exports", {
			...exportsView(),
			runs: [failedRun({ failure: { kind: "export_stalled" } })],
		});
		await mount("/owner/exports", { server });
		await click(allByRole("row")[0]?.firstElementChild as HTMLElement);
		const dialog = byRole("dialog");
		expect(facts(dialog)).toEqual([
			"State: Failed",
			"Started: 3 hours ago · 2026-01-15 09:00",
			"Ended: 2 hours ago · 2026-01-15 09:00",
			"Duration: 2 s",
			"Why it failed: The backup made no progress for 6 hours, and the service stopped it.",
		]);
		expect(dialog.textContent).not.toContain("export_stalled");
		expect(allByRole("link", /^Download/, dialog)).toHaveLength(0);
	});

	it("shows the progress in the detail of a run in progress and says why a removed copy has no download", async () => {
		const server = fakeServer();
		server.onRead("/exports", {
			...exportsView(),
			runs: [runningRun(), exportRun({ state: "removed", download_url: null })],
		});
		await mount("/owner/exports", { server });
		await click(allByRole("row")[0]?.firstElementChild as HTMLElement);
		expect(facts(byRole("dialog"))).toEqual([
			"State: In progress",
			"Started: 1 minute ago · 2026-01-15 11:58",
			"Duration: 1 min 5 s",
			"Files: 500 of 1,250",
			"Data: 20 MB of 50 MB",
		]);
		expect(allByRole("progressbar", undefined, byRole("dialog"))).toHaveLength(
			1,
		);
		await click(byRole("button", "Close", byRole("dialog")));
		await click(allByRole("row")[1]?.firstElementChild as HTMLElement);
		expect(byRole("dialog").textContent).toContain(
			"This backup is more than 15 days old. It has no download.",
		);
	});

	it("says that the backups need attention when the newest complete one is old, with its age", async () => {
		const server = fakeServer();
		const view = exportsView();
		server.onRead("/exports", {
			...view,
			completed: {
				...view.completed,
				latest_created_at: new Date(NOW - 5 * 3_600_000).toISOString(),
			},
			attention: { stale: true, stale_after_hours: 4, last_failed: null },
		});
		await mount("/owner/exports", { server });
		expect(attention()).toBe(
			"Needs attention The newest complete backup is from 5 hours ago. The service starts one each 3 hours. Select Create a backup now. If that backup fails, read its cause in the list.",
		);
	});

	it("says that the last run failed, with its age and the reason, and that no backup is complete", async () => {
		const server = fakeServer();
		const view = exportsView();
		server.onRead("/exports", {
			...view,
			runs: [failedRun()],
			completed: { count: 0, bytes: 0, latest_created_at: null },
			retained: { count: 0, bytes: 0 },
			attention: {
				stale: true,
				stale_after_hours: 4,
				// The run started nine hours before and the service ended it three hours before.
				last_failed: {
					created_at: new Date(NOW - 32_400_000).toISOString(),
					failed_at: new Date(NOW - 10_800_000).toISOString(),
					kind: "export_capture_failed",
				},
			},
		});
		await mount("/owner/exports", { server });
		expect(attention()).toBe(
			"Needs attention The last backup failed 3 hours ago. The service could not read the vault for the backup. No backup is complete. Select Create a backup now.",
		);
	});

	it("shows no attention notice when the backups are current", async () => {
		await mount("/owner/exports");
		expect(document.querySelector(".vw-notice")).toBeNull();
	});

	it("says when no run exists, and hides the retained fact", async () => {
		const server = fakeServer();
		server.onRead("/exports", {
			...exportsView(),
			runs: [],
			failed: [],
			completed: { count: 0, bytes: 0, latest_created_at: null },
			retained: { count: 0, bytes: 0 },
		});
		await mount("/owner/exports", { server });
		expect(mainText()).toContain("No backups.");
		expect(schedule()).toEqual([
			// No export is complete, so the screen does not call the time unknown.
			"Last backup Never",
			"Next backup in 3 hours 2026-01-15 15:00",
		]);
	});

	it("counts one retained snapshot in the singular", async () => {
		const server = fakeServer();
		server.onRead("/exports", {
			...exportsView(),
			retained: { count: 1, bytes: 2_500_000 },
		});
		await mount("/owner/exports", { server });
		expect(schedule()[2]).toBe("Kept 1 backup 2.5 MB");
	});

	it("starts an export, says that it runs and reads the list again", async () => {
		const server = fakeServer();
		await mount("/owner/exports", { server });
		const reads = server.reads.length;
		await click(byRole("button", "Create a backup now"));
		expect(server.changes).toEqual([{ path: "/exports", body: {} }]);
		expect(allByRole("status").map((status) => status.textContent)).toContain(
			"The backup started. The list shows its progress.",
		);
		expect(server.reads.slice(reads)).toEqual(["/exports?limit=50"]);
	});

	it("shows a running start and sends one request for two clicks", async () => {
		const server = fakeServer();
		const held = gate();
		server.onChange("/exports", held.answer);
		await mount("/owner/exports", { server });
		const button = byRole("button", "Create a backup now") as HTMLButtonElement;
		await click(button);
		expect(blocked(button)).toBe(true);
		expect(button.textContent).toBe("Working…");
		await click(button);
		expect(server.changes).toHaveLength(1);
		held.open(exportResult());
		await settle();
		expect(byRole("button", "Create a backup now")).toBeTruthy();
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
		await click(byRole("button", "Create a backup now"));
		expect(byRole("alert").textContent).toBe(
			"The backup failed. The backup was larger than its limit.",
		);
	});

	it("says that the database had no room when the service refused the backup for that reason", async () => {
		const server = fakeServer();
		server.onChange(
			"/exports",
			exportResult({
				status: "failed",
				// The kind for older consoles is general. The reason is the exact kind.
				failure: {
					kind: "export_storage_unavailable",
					reason: "export_no_database_space",
				},
			}),
		);
		await mount("/owner/exports", { server });
		await click(byRole("button", "Create a backup now"));
		expect(byRole("alert").textContent).toBe(
			"The backup failed. The database had no room to prepare the backup. Delete files that you do not need.",
		);
	});

	it.each([
		[
			"export_no_database_space",
			"The database had no room to prepare the backup. Delete files that you do not need.",
		],
		["export_limit_exceeded", "The backup was larger than its limit."],
	] as const)(
		"raises needs attention when the last backup failed with %s",
		async (kind, text) => {
			const server = fakeServer();
			server.onRead("/exports", {
				...exportsView(),
				attention: {
					stale: false,
					stale_after_hours: 4,
					last_failed: {
						created_at: new Date(NOW - 3_600_000).toISOString(),
						failed_at: new Date(NOW - 3_600_000).toISOString(),
						kind,
					},
				},
			});
			await mount("/owner/exports", { server });
			expect(attention()).toContain("Needs attention");
			expect(attention()).toContain(
				`The last backup failed 1 hour ago. ${text}`,
			);
		},
	);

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
			await click(byRole("button", "Create a backup now"));
			expect(server.reads.slice(reads)).toEqual(["/exports?limit=50"]);
			// No new start can run before that read ends.
			const button = byRole("button", "Create a backup now");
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
			expect(blocked(byRole("button", "Create a backup now"))).toBe(false);
		}
	});

	it("keeps a running start and its unknown result when the owner leaves the screen and returns", async () => {
		const server = fakeServer();
		const held = gate();
		server.onChange("/exports", held.answer);
		await mount("/owner/exports", { server, pollInterval: 40 });
		await click(byRole("button", "Create a backup now"));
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
		const button = byRole("button", "Create a backup now");
		expect(blocked(button)).toBe(true);
		await click(button);
		expect(server.changes).toHaveLength(1);
		// The owner leaves and returns one more time: the guard stays.
		await click(byRole("link", "Clients", byRole("navigation")));
		await click(byRole("link", "Backups", byRole("navigation")));
		expect(blocked(byRole("button", "Create a backup now"))).toBe(true);
		await click(byRole("button", "Create a backup now"));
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
			if (!blocked(byRole("button", "Create a backup now"))) break;
			await new Promise((resolve) => setTimeout(resolve, 50));
			await settle();
		}
		expect(blocked(byRole("button", "Create a backup now"))).toBe(false);
		await click(byRole("button", "Create a backup now"));
		expect(server.changes).toHaveLength(2);
	});

	it("shows the screen that returns a start that ended well while the owner was away", async () => {
		const server = fakeServer();
		const held = gate();
		server.onChange("/exports", held.answer);
		await mount("/owner/exports", { server });
		await click(byRole("button", "Create a backup now"));
		await click(byRole("link", "Clients", byRole("navigation")));
		await click(byRole("link", "Backups", byRole("navigation")));
		const reads = server.reads.length;
		held.open(exportResult());
		await settle();
		// The view that shows the resource now reads the data after the change.
		expect(server.reads.slice(reads)).toContain("/exports?limit=50");
		expect(blocked(byRole("button", "Create a backup now"))).toBe(false);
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
		await click(byRole("button", "Create a backup now"));
		const button = byRole("button", "Create a backup now");
		expect(blocked(button)).toBe(true);
		expect(byRole("alert").textContent).toContain(
			"The console reads the current data now. You can make a change after that read.",
		);
		await click(button);
		expect(server.changes).toHaveLength(1);
		server.onRead("/exports", exportsView());
		await poll();
		expect(blocked(byRole("button", "Create a backup now"))).toBe(false);
		expect(byRole("alert").textContent).toContain(
			"This screen now shows the current data. Examine it before you decide again.",
		);
		await click(byRole("button", "Create a backup now"));
		expect(server.changes).toHaveLength(2);
	});

	it("says when the start did not leave the browser", async () => {
		const server = fakeServer();
		await mount("/owner/exports", { server });
		server.failAll({ kind: "offline" });
		await click(byRole("button", "Create a backup now"));
		expect(byRole("alert").textContent).toBe(
			"You are offline. Nothing changed. Try again when you have a connection.",
		);
		expect(blocked(byRole("button", "Create a backup now"))).toBe(false);
	});

	it("shows the state of each run as a chip with an icon and a tone", async () => {
		const server = fakeServer();
		server.onRead("/exports", {
			...exportsView(),
			runs: [
				runningRun(),
				exportRun(),
				failedRun(),
				exportRun({
					started_at: new Date(NOW - 20 * 86_400_000).toISOString(),
					state: "removed",
					download_url: null,
				}),
			],
		});
		await mount("/owner/exports", { server });
		expect(
			allByRole("row").map((row) => {
				const chip = row.children[1]?.querySelector(".vw-chip");
				return [
					chip?.textContent,
					chip?.className,
					chip?.querySelector("svg.vw-icon") !== null,
				];
			}),
		).toEqual([
			["In progress", "vw-chip vw-chip--accent vw-chip--icon", true],
			["Complete", "vw-chip vw-chip--success vw-chip--icon", true],
			["Failed", "vw-chip vw-chip--danger vw-chip--icon", true],
			["Expired", "vw-chip vw-chip--icon", true],
		]);
	});

	it("shows sizes in gigabytes from one gigabyte and counts in the language of the console", async () => {
		/** Give a server with a large retained size. It stores the language of the document. */
		const largeServer = () => {
			const server = fakeServer();
			server.onRead("/exports", {
				...exportsView(),
				runs: [runningRun()],
				retained: { count: 1_358, bytes: 4_060_000_000 },
			});
			return server;
		};
		await mount("/owner/exports", { server: largeServer() });
		expect(schedule()[2]).toBe("Kept 1,358 backups 4.1 GB");
		document.body.innerHTML = "";
		document.documentElement.lang = "es";
		await mount("/owner/exports", { server: largeServer() });
		// The row text shows the no-break space of the count as a space.
		expect(rows()[0]?.[1]).toBe("En curso · 500 de 1.250 archivos");
		expect(mainText()).toContain("4,1 GB");
	});

	it("uses the word backup, and not export, in each text of the screen", async () => {
		const { TEXTS } = await import("@console/texts");
		for (const [language, words] of [
			["en", /export|packed|snapshot/i],
			["es", /exporta|empaquetad/i],
		] as const) {
			const texts = Object.entries(TEXTS[language]).filter(
				([key]) =>
					key.startsWith("backups.") || key === "overview.unread.exports",
			);
			expect(texts.length).toBeGreaterThan(40);
			expect(
				texts.filter(([, text]) => words.test(text)).map(([key]) => key),
			).toEqual([]);
		}
		document.documentElement.lang = "es";
		await mount("/owner/exports");
		expect(byRole("heading", "Copias de seguridad").tagName).toBe("H1");
		expect(mainText()).toContain(
			"El servicio inicia una copia de seguridad de tu bóveda cada 3 horas. Puedes descargar cada copia completa durante 15 días.",
		);
	});

	it("sends no request for a run in progress while the tab is hidden, and reads again when it shows", async () => {
		const server = fakeServer();
		server.onRead("/exports", { ...exportsView(), runs: [runningRun()] });
		/** Set the visibility of the document and tell the page. */
		const show = (state: "visible" | "hidden") => {
			Object.defineProperty(document, "visibilityState", {
				configurable: true,
				get: () => state,
			});
			document.dispatchEvent(new Event("visibilitychange"));
		};
		try {
			await mount("/owner/exports", { server, pollInterval: 60_000 });
			show("hidden");
			const reads = server.reads.length;
			// More than one short refresh time passes. A hidden tab reads nothing.
			await new Promise((resolve) => setTimeout(resolve, 2_400));
			await settle();
			expect(server.reads.length).toBe(reads);
			show("visible");
			await vi.waitFor(
				async () => {
					await settle();
					expect(server.reads.length).toBeGreaterThan(reads);
				},
				{ timeout: 3_000, interval: 100 },
			);
		} finally {
			show("visible");
		}
	}, 10_000);

	it("shows the data of an older service that gives no runs, and not an empty list", async () => {
		const server = fakeServer();
		// The body of a service before OAB-127.10: a page of completed exports and each failed one.
		server.onRead("/exports", {
			next_run: new Date(NOW + 3 * 3_600_000).toISOString(),
			snapshots: [
				{
					epoch: EPOCH,
					created_at: new Date(NOW - 3_600_000).toISOString(),
					size: 2_500_000,
					download_url: `/owner/exports/${EPOCH}/1/download`,
				},
			],
			next_cursor: null,
			previous_cursor: null,
			completed: {
				count: 1,
				bytes: 2_500_000,
				latest_created_at: new Date(NOW - 3_600_000).toISOString(),
			},
			failed: [
				{
					created_at: new Date(NOW - 10_800_000).toISOString(),
					kind: "export_limit_exceeded",
				},
			],
		});
		await mount("/owner/exports", { server });
		// That service gives no start time and no end time, so the duration is empty.
		expect(rows()).toEqual([
			["2026-01-15 11:00", "Complete", "", "2.5 MB", "Download"],
			["2026-01-15 09:00", "Failed", "", "", ""],
		]);
		expect(schedule()).toEqual([
			"Last backup 1 hour ago 2026-01-15 11:00",
			"Next backup in 3 hours 2026-01-15 15:00",
			"Kept 1 backup 2.5 MB",
		]);
		await click(allByRole("row")[1]?.firstElementChild as HTMLElement);
		expect(facts(byRole("dialog"))).toEqual([
			"State: Failed",
			"Why it failed: The backup was larger than its limit.",
		]);
	});

	it("shows a general reason for a failure kind that this console does not know", async () => {
		const server = fakeServer();
		const view = exportsView();
		server.onRead("/exports", {
			...view,
			runs: [failedRun({ failure: { kind: "export_quota_reached" as never } })],
			failed: [
				{
					created_at: new Date(NOW - 10_800_000).toISOString(),
					kind: "export_quota_reached" as never,
				},
			],
		});
		server.onChange(
			"/exports",
			exportResult({
				status: "failed",
				failure: {
					kind: "export_storage_unavailable",
					reason: "export_capture_failed",
				},
			}),
		);
		await mount("/owner/exports", { server });
		// The list shows, and the row has the general reason.
		await click(allByRole("row")[0]?.firstElementChild as HTMLElement);
		expect(facts(byRole("dialog"))).toContain(
			"Why it failed: The service gave no cause.",
		);
		await click(byRole("button", "Close", byRole("dialog")));
		// A start that failed shows the exact reason, not the kind for older consoles.
		await click(byRole("button", "Create a backup now"));
		expect(byRole("alert").textContent).toBe(
			"The backup failed. The service could not read the vault for the backup.",
		);
	});

	it("shows each text in Spanish", async () => {
		document.documentElement.lang = "es";
		await mount("/owner/exports");
		expect(byRole("button", "Crear una copia ahora")).toBeTruthy();
		const metrics = Array.from(
			document.querySelectorAll("dl.vw-metrics .vw-metric dd"),
			(value) => nameOf(value),
		);
		expect(metrics).toEqual([
			"hace 1 hora 2026-01-15 11:00",
			"dentro de 3 horas 2026-01-15 15:00",
			"2 copias 2,6 MB",
		]);
		expect(mainText()).toContain("Conservadas");
		expect(rows().map((row) => row[1])).toEqual([
			"Completa",
			"Completa",
			"Fallida",
		]);
	});
});
