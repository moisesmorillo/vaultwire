import { APP_CSS } from "@console/app.css";
import { blobGc, NOW } from "@console/test-fixtures/data";
import {
	allByRole,
	blocked,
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
import type { OwnerApiBlobGc } from "@vaultwire/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
});

afterEach(() => {
	vi.useRealTimers();
	document.body.innerHTML = "";
	document.documentElement.lang = "";
});

/** The storage facts with other values for some members. */
function view(change: {
	preview?: Partial<NonNullable<OwnerApiBlobGc["preview"]>>;
	status?: Partial<OwnerApiBlobGc["status"]>;
	cleanup?: Partial<NonNullable<OwnerApiBlobGc["cleanup"]>>;
	usage?: Partial<NonNullable<OwnerApiBlobGc["usage"]>>;
}): OwnerApiBlobGc {
	const base = blobGc();
	if (!base.cleanup || !base.usage || !base.preview)
		throw new Error("The fixture has no cleanup facts");
	return {
		preview: { ...base.preview, ...change.preview },
		status: { ...base.status, ...change.status },
		cleanup: { ...base.cleanup, ...change.cleanup },
		usage: { ...base.usage, ...change.usage },
	};
}

/** A fake server whose storage read gives these facts. */
function serverWith(facts: OwnerApiBlobGc) {
	const server = fakeServer();
	server.onRead("/blob-gc", facts);
	return server;
}

/** The warning notices of the screen, in their order. */
function notices(): HTMLElement[] {
	return [
		...document.querySelectorAll<HTMLElement>("main .vw-notice--warning"),
	];
}

/** The main card of the screen. */
function card(): HTMLElement {
	const found = document.querySelector<HTMLElement>(".vw-free");
	if (!found) throw new Error("The screen has no main card");
	return found;
}

/** A cleanup that removes files: 12 of 24 are gone. */
const REMOVING = view({
	preview: { count: 12, bytes: 64_000_000 },
	status: { phase: "deleting", marked_count: 12, marked_bytes: 64_000_000 },
	cleanup: {
		run: { freed_count: 12, freed_bytes: 64_500_000 },
	},
});

/** Words of the service that the screen must not show outside the folded details. */
const JARGON =
	/blob|orphan|sweep|grace|generation|unreferenced|reclaim|marked|\bmark\b|batch|collection|\bR2\b|claim|fence|dry run|huérfan|barrido|recolecci|lote|marcad/i;

describe("storage screen", () => {
	it("answers how much space a cleanup frees, with one primary action", async () => {
		await mount("/owner/blob-gc");
		expect(byRole("heading", "Storage").tagName).toBe("H1");
		const main = card();
		expect(byRole("heading", "128.5 MB to free", main).tagName).toBe("H2");
		expect(main.textContent).toContain("24 unused files");
		expect(main.textContent).toContain(
			"An unused file is an attachment that is not in your vault now and that no kept version uses.",
		);
		const actions = allByRole("button", undefined, main);
		expect(actions.map(nameOf)).toEqual(["Free space"]);
		expect(actions[0]?.className).toContain("vw-btn--primary");
		// The automatic cleanup is off, so the card promises none.
		expect(card().textContent).not.toMatch(/automatic/i);
	});

	it("uses the singular for one unused file", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith(view({ preview: { count: 1, bytes: 2_000_000 } })),
		});
		expect(card().textContent).toContain("1 unused file");
		expect(card().textContent).not.toContain("1 unused files");
	});

	it("shows a calm state with the last cleanup when nothing can be freed", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith(view({ preview: { count: 0, bytes: 0 } })),
		});
		const main = card();
		expect(byRole("heading", "Nothing to free", main)).toBeTruthy();
		expect(main.textContent).toContain(
			"The last cleanup, 2 days ago, freed 3.4 MB (7 files).",
		);
		expect(allByRole("button", undefined, main)).toHaveLength(0);
	});

	it("says that no cleanup ran yet", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith(
				view({ preview: { count: 0, bytes: 0 }, cleanup: { last: null } }),
			),
		});
		expect(card().textContent).toContain("No cleanup has run yet.");
	});

	it("shows the screen without the facts that an older service does not give", async () => {
		const { preview, status } = blobGc();
		await mount("/owner/blob-gc", { server: serverWith({ preview, status }) });
		expect(byRole("heading", "128.5 MB to free")).toBeTruthy();
		expect(allByRole("heading", "What uses space")).toHaveLength(0);
	});

	it("does not say that no cleanup ran when the service gives no cleanup facts", async () => {
		const { status } = blobGc();
		await mount("/owner/blob-gc", {
			server: serverWith({ preview: { count: 0, bytes: 0 }, status }),
		});
		expect(byRole("heading", "Nothing to free", card())).toBeTruthy();
		expect(card().textContent).toContain("No data about the last cleanup.");
		expect(card().textContent).not.toContain("No cleanup has run yet.");
	});

	it("shows no freed count when a running cleanup comes without its facts", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith({
				preview: REMOVING.preview,
				status: REMOVING.status,
			}),
		});
		expect(byRole("heading", "Freeing space", card())).toBeTruthy();
		expect(card().textContent).not.toMatch(/Freed \d/);
		expect(allByRole("progressbar")).toHaveLength(0);
		expect(card().textContent).toContain(
			"The service removes the selected files.",
		);
	});

	it("says how old the measurement of the use is", async () => {
		await mount("/owner/blob-gc");
		expect(mainText()).toContain("Measured 4 minutes ago.");
	});

	it("shows what uses space with each size against the limit of the server", async () => {
		await mount("/owner/blob-gc");
		expect(byRole("heading", "What uses space").tagName).toBe("H2");
		const list = document.querySelector('dl[aria-label="What uses space"]');
		expect(
			Array.from(
				list?.querySelectorAll("dt") ?? [],
				(name) => name.firstChild?.textContent,
			),
		).toEqual(["Notes and history", "Attachments", "Backups"]);
		const values = Array.from(
			list?.querySelectorAll("dd") ?? [],
			(value) => value.textContent,
		);
		expect(values[0]).toContain("412 MB");
		expect(values[0]).toContain("of 9 GB limit");
		expect(values[1]).toContain("1.3 GB");
		expect(values[1]).toContain("of 4 GB warning level");
		expect(values[2]).toContain("96.4 MB");
		expect(values[2]).toContain("14 backups");
		const meters = allByRole("meter");
		expect(
			meters.map((meter) => [
				meter.getAttribute("aria-label"),
				meter.getAttribute("aria-valuenow"),
				meter.getAttribute("aria-valuemax"),
				meter.getAttribute("aria-valuetext"),
			]),
		).toEqual([
			["Notes and history", "412000000", "9000000000", "412 MB of 9 GB limit"],
			[
				"Attachments",
				"1300000000",
				"4000000000",
				"1.3 GB of 4 GB warning level",
			],
		]);
		// The bar is the share of the limit that the server gave: 412 of 9000.
		expect(meters[0]?.style.getPropertyValue("--vw-progress")).toBe("4.6%");
	});

	it("gives a plain help text for each use of space", async () => {
		await mount("/owner/blob-gc");
		for (const [label, text] of [
			[
				"Notes and history",
				"the activity history and the other records of the service",
			],
			["Attachments", "Images, PDF files and other files"],
			["Backups", "A backup has a download for 15 days"],
		] as const) {
			const help = byRole("button", `Help: ${label}`);
			const id = help.getAttribute("aria-describedby") ?? "";
			expect(document.getElementById(id)?.textContent).toContain(text);
		}
	});

	it("shows no size and no bar for a use that the service could not measure", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith(
				view({
					usage: {
						database: { bytes: null, limit_bytes: 9_000_000_000 },
						backups: null,
					},
				}),
			),
		});
		const list = document.querySelector('dl[aria-label="What uses space"]');
		const values = Array.from(
			list?.querySelectorAll("dd") ?? [],
			(value) => value.textContent,
		);
		expect(values[0]).toBe("Unknown");
		expect(values[2]).toBe("Unknown");
		expect(
			allByRole("meter").map((meter) => meter.getAttribute("aria-label")),
		).toEqual(["Attachments"]);
	});

	it("keeps the words of the service out of the screen, in English and in Spanish", async () => {
		for (const lang of ["en", "es"]) {
			document.body.innerHTML = "";
			document.documentElement.lang = lang;
			for (const facts of [blobGc(), REMOVING]) {
				document.body.innerHTML = "";
				await mount("/owner/blob-gc", { server: serverWith(facts) });
				const copy = document.querySelector("main")?.cloneNode(true) as Element;
				for (const folded of copy.querySelectorAll("details")) folded.remove();
				expect(copy.textContent).not.toMatch(JARGON);
			}
		}
	});

	it("folds the technical facts in a details section", async () => {
		await mount("/owner/blob-gc", { server: serverWith(REMOVING) });
		const details = document.querySelector("main details");
		expect(details?.hasAttribute("open")).toBe(false);
		expect(details?.querySelector("summary")?.textContent).toBe("Details");
		const facts = Array.from(details?.querySelectorAll("dt") ?? [], (name) => [
			name.textContent,
			name.nextElementSibling?.textContent,
		]);
		expect(facts[5]).toEqual(["Contents that the service refuses", "0"]);
		expect(facts[6]?.[0]).toBe("Last cleanup");
		expect(details?.querySelector("time")?.getAttribute("datetime")).toBe(
			new Date(NOW - 2 * 86_400_000).toISOString(),
		);
		expect(facts.slice(0, 5)).toEqual([
			["State", "Removing files"],
			["Files selected for removal", "12 (64 MB)"],
			["Removal", "None"],
			["Last step", "No failure"],
			["Automatic cleanup", "Off. Only you start a cleanup."],
		]);
	});

	it("asks in plain words before it frees space, and sends one request", async () => {
		const server = fakeServer();
		server.onChange("/blob-gc", { ...blobGc().status, phase: "marking" });
		await mount("/owner/blob-gc", { server });
		await click(byRole("button", "Free space"));
		expect(server.changes).toEqual([]);
		const dialog = byRole("dialog", "Free 128.5 MB?");
		const text = dialog.textContent ?? "";
		expect(text).toContain(
			"This removes 24 files that are not in your vault now and that no kept version uses.",
		);
		expect(text).toContain(
			"Your notes, their history and your backups do not change.",
		);
		expect(text).toContain("You cannot undo this.");
		const reads = server.reads.length;
		await click(byRole("button", "Free space", dialog));
		// The request has the numbers that the owner read, so the service can compare them.
		expect(server.changes).toEqual([
			{
				path: "/blob-gc",
				body: { confirm: { count: 24, bytes: 128_500_000 } },
			},
		]);
		expect(allByRole("dialog")).toHaveLength(0);
		expect(byRole("status").textContent).toBe(
			"The cleanup started. The service continues it by itself.",
		);
		expect(server.reads.slice(reads)).toEqual(["/blob-gc"]);
	});

	it("closes the question without a change", async () => {
		const server = fakeServer();
		await mount("/owner/blob-gc", { server });
		await click(byRole("button", "Free space"));
		await click(byRole("button", "Cancel"));
		expect(allByRole("dialog")).toHaveLength(0);
		expect(server.changes).toEqual([]);
	});

	it("ends the question when the numbers that the owner read change", async () => {
		const server = fakeServer();
		const mounted = await mount("/owner/blob-gc", { server, pollInterval: 40 });
		await click(byRole("button", "Free space"));
		server.onRead(
			"/blob-gc",
			view({ preview: { count: 30, bytes: 150_000_000 } }),
		);
		await mounted.poll();
		const dialog = byRole("dialog", "Free 128.5 MB?");
		expect(byRole("alert", undefined, dialog).textContent).toBe(
			"The numbers changed while this window was open. Close it and read them again.",
		);
		expect(allByRole("button", "Free space", dialog)).toHaveLength(0);
		expect(server.changes).toEqual([]);
	});

	it("ends the question when a cleanup started in the meantime", async () => {
		const server = fakeServer();
		const mounted = await mount("/owner/blob-gc", { server, pollInterval: 40 });
		await click(byRole("button", "Free space"));
		server.onRead("/blob-gc", view({ status: { phase: "marking" } }));
		await mounted.poll();
		const dialog = byRole("dialog", "Free 128.5 MB?");
		expect(allByRole("button", "Free space", dialog)).toHaveLength(0);
		expect(server.changes).toEqual([]);
	});

	it("shows a running request and sends one request for two clicks", async () => {
		const server = fakeServer();
		const held = gate();
		server.onChange("/blob-gc", held.answer);
		await mount("/owner/blob-gc", { server });
		await click(byRole("button", "Free space"));
		const confirm = byRole("button", "Free space", byRole("dialog"));
		await click(confirm);
		expect(blocked(confirm)).toBe(true);
		expect(confirm.textContent).toBe("Working…");
		await click(confirm);
		expect(server.changes).toHaveLength(1);
		held.open({ ...blobGc().status, phase: "marking" });
		await settle();
		expect(allByRole("alert")).toHaveLength(0);
	});

	it("says that the service checks the files while a cleanup selects them", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith(
				view({
					status: { phase: "marking" },
					cleanup: { run: { freed_count: 0, freed_bytes: 0 } },
				}),
			),
		});
		const main = card();
		expect(byRole("heading", "Freeing space", main)).toBeTruthy();
		expect(main.textContent).toContain(
			"The service checks which files are still in use.",
		);
		expect(main.textContent).toContain(
			"The service continues this cleanup by itself. You can leave this page.",
		);
		expect(allByRole("button", "Free space")).toHaveLength(0);
		expect(allByRole("progressbar")).toHaveLength(0);
	});

	it("shows the progress of a cleanup in plain words", async () => {
		await mount("/owner/blob-gc", { server: serverWith(REMOVING) });
		const main = card();
		expect(byRole("heading", "Freeing space", main)).toBeTruthy();
		expect(main.textContent).toContain("Freed 12 of 24 files");
		const bar = byRole("progressbar", "Freed 12 of 24 files", main);
		expect(bar.getAttribute("aria-valuenow")).toBe("12");
		expect(bar.getAttribute("aria-valuemax")).toBe("24");
		expect(allByRole("button", undefined, main)).toHaveLength(0);
	});

	it("says when the service tries a failed step again", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith({
				...REMOVING,
				status: { ...REMOVING.status, failure: "blob_gc_unavailable" },
				cleanup: view({
					cleanup: { retry: { failures: 3, next_at: NOW + 4 * 60_000 } },
				}).cleanup,
			}),
		});
		expect(card().textContent).toContain(
			"A step failed. The service tries it again in 4 minutes.",
		);
	});

	it("says that the service stopped its tries at the limit, and what the owner can do", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith({
				...REMOVING,
				status: { ...REMOVING.status, failure: "blob_gc_unavailable" },
				cleanup: view({
					cleanup: { retry: { failures: 8, next_at: null } },
				}).cleanup,
			}),
		});
		expect(card().textContent).toContain(
			"8 steps failed in sequence, and the service stopped its tries. To try again, open Details and select “Run the next step now”.",
		);
		expect(card().textContent).not.toContain("tries it again");
	});

	it("shows the next automatic cleanup only when the service has it on", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith(
				view({
					cleanup: {
						automatic: {
							enabled: true,
							confirmed: true,
							next_at: NOW + 15 * 3_600_000,
						},
					},
				}),
			),
		});
		expect(card().textContent).toContain(
			"Automatic cleanup: next run in 15 hours.",
		);
		const details = document.querySelector("main details")?.textContent ?? "";
		expect(details).toContain("Automatic cleanupOn");
	});

	it("says when the owner can continue a stopped cleanup, with no action before", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith({
				...REMOVING,
				status: { ...REMOVING.status, delete_state: "unknown" },
				cleanup: view({
					cleanup: { stopped: { continue_at: NOW + 20 * 60_000 } },
				}).cleanup,
			}),
		});
		expect(card().textContent).toContain(
			"You can continue the cleanup in 20 minutes.",
		);
		expect(allByRole("button", undefined, card())).toHaveLength(0);
	});

	it("lets the owner continue a stopped cleanup after the wait, with a question first", async () => {
		const stopped = {
			...REMOVING,
			status: { ...REMOVING.status, delete_state: "unknown" as const },
			cleanup: view({ cleanup: { stopped: { continue_at: NOW - 1 } } }).cleanup,
		};
		const server = serverWith(stopped);
		server.onChange("/blob-gc", { ...REMOVING.status, marked_count: 0 });
		await mount("/owner/blob-gc", { server });
		expect(card().textContent).toContain("You can continue the cleanup now.");
		await click(byRole("button", "Continue the cleanup", card()));
		const dialog = byRole("dialog", "Continue the cleanup?");
		expect(dialog.textContent).toContain(
			"The service cannot prove that its earlier removal request ended. It sends the removal of the same 12 files again.",
		);
		// The truth about the result: the refusal of this content does not end.
		expect(dialog.textContent).toContain(
			"Before the removal, the service checks again that nothing uses these files. The earlier request can still arrive later and remove a file with the same content. So the service refuses an upload with the same content as a file of that request, for 24 hours after the new removal request. The 24 hours are a margin and not a proof.",
		);
		expect(dialog.textContent).not.toMatch(
			/uploads of this content work again/,
		);
		expect(server.changes).toHaveLength(0);
		await click(byRole("button", "Continue the cleanup", dialog));
		expect(server.changes).toHaveLength(1);
		expect(allByRole("dialog", "Continue the cleanup?")).toHaveLength(0);
	});

	it("lets the owner run the next step of a cleanup from the details", async () => {
		const server = serverWith(REMOVING);
		server.onChange("/blob-gc", REMOVING.status);
		await mount("/owner/blob-gc", { server });
		await click(byRole("button", "Run the next step now"));
		// The request can only continue: the service starts no cleanup from it.
		expect(server.changes).toEqual([
			{ path: "/blob-gc", body: { continue: true } },
		]);
		expect(allByRole("dialog")).toHaveLength(0);
	});

	it("starts a confirmed cleanup with a request that has no continue member", async () => {
		const server = fakeServer();
		server.onChange("/blob-gc", REMOVING.status);
		await mount("/owner/blob-gc", { server });
		await click(byRole("button", "Free space", card()));
		await click(byRole("button", "Free space", byRole("dialog")));
		expect(server.changes[0]?.body).not.toHaveProperty("continue");
	});

	it("says what the owner does while the cleanup is stopped", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith({
				...REMOVING,
				status: { ...REMOVING.status, delete_state: "unknown" },
			}),
		});
		expect(card().textContent).toContain(
			"What to do: keep the attachment on your device. Obsidian sends it again by itself when the refusal ends. One hour after the stop, this page lets you continue the cleanup.",
		);
	});

	it("offers no next step while no cleanup runs", async () => {
		await mount("/owner/blob-gc");
		expect(allByRole("button", "Run the next step now")).toHaveLength(0);
	});

	it("says the freed size when a cleanup that the owner watched ends", async () => {
		const server = serverWith(REMOVING);
		const mounted = await mount("/owner/blob-gc", { server, pollInterval: 40 });
		server.onRead(
			"/blob-gc",
			view({
				preview: { count: 0, bytes: 0 },
				cleanup: {
					last: {
						finished_at: NOW,
						freed_count: 24,
						freed_bytes: 128_500_000,
					},
				},
			}),
		);
		await mounted.poll();
		expect(byRole("status").textContent).toBe(
			"Cleanup complete. Freed 128.5 MB.",
		);
		const main = card();
		expect(byRole("heading", "Nothing to free", main)).toBeTruthy();
		expect(main.textContent).toContain(
			"The last cleanup, now, freed 128.5 MB (24 files).",
		);
	});

	it("says that the cleanup stopped when the result of a removal is unknown", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith({
				...REMOVING,
				status: { ...REMOVING.status, delete_state: "unknown" },
			}),
		});
		const main = card();
		expect(byRole("heading", "Cleanup stopped", main)).toBeTruthy();
		expect(main.textContent).toContain(
			"The service does not know if its last removal finished. To keep your files safe, it removes nothing more. Your notes do not change. A new cleanup cannot start while this state lasts.",
		);
		expect(allByRole("button", "Free space")).toHaveLength(0);
		expect(allByRole("button", "Run the next step now")).toHaveLength(0);
		// The marks stay, so the service refuses the upload of the same content.
		expect(main.textContent).toContain(
			"From the stop, the service refuses the upload of an attachment that has the same content as one of the 12 files that the cleanup selected. The removal request that stopped can still arrive later, and it would remove the new upload. For the files of that request, the refusal ends 24 hours after their last removal request. For the other files, it ends with the cleanup. Other uploads work.",
		);
	});

	it("says nothing about refused uploads when a stopped cleanup selected no file", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith({
				...REMOVING,
				status: {
					...REMOVING.status,
					delete_state: "unknown",
					marked_count: 0,
					marked_bytes: 0,
				},
			}),
		});
		expect(byRole("heading", "Cleanup stopped", card())).toBeTruthy();
		expect(card().textContent).not.toContain("refuses the upload");
	});

	it("says that the cleanup keeps a new file and checks each file again before the removal", async () => {
		await mount("/owner/blob-gc");
		const details = document.querySelector("main details")?.textContent ?? "";
		expect(details).toContain(
			"It never selects a file that arrived less than 24 hours before. It selects a file only when it is not in your vault now, and no kept version and no running backup uses it. It makes this check again immediately before the removal. From the selection until the removal, the service refuses each new upload of the same content.",
		);
		expect(details).toContain(
			"A cleanup removes nothing when it selects more than 500 files, or more than 25 files that are more than 1 of each 5 files in the storage. You can then start a cleanup here and confirm its numbers. The automatic cleanup removes 200 files in one UTC day at most, and its first run only counts.",
		);
		expect(details).toContain(
			"The limit is the report count plus 25 files or 10%, whichever is greater. It is at least 50 files.",
		);
		expect(details).not.toContain("one time");
	});

	it("names no time in the past for the next try of a failed step", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith({
				...REMOVING,
				status: { ...REMOVING.status, failure: "blob_gc_unavailable" },
				cleanup: view({
					cleanup: { retry: { failures: 3, next_at: NOW - 4 * 60_000 } },
				}).cleanup,
			}),
		});
		expect(card().textContent).toContain(
			"A step failed. The service tries it again by itself.",
		);
		expect(card().textContent).not.toContain("ago");
	});

	it("shows no next automatic cleanup when its planned time came", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith(
				view({
					cleanup: {
						automatic: {
							enabled: true,
							confirmed: true,
							next_at: NOW - 5 * 60_000,
						},
					},
				}),
			),
		});
		expect(card().textContent).not.toContain("next run");
	});

	it("gives each help button a touch target of 44 px at phone width", () => {
		const phone = APP_CSS.slice(APP_CSS.indexOf("@media (max-width:700px)"));
		expect(phone).toContain(
			".vw-use .vw-tip-btn.vw-focusable{width:var(--vw-tap);height:var(--vw-tap)",
		);
	});

	it("ends the question when a request with an unknown result started a cleanup", async () => {
		const server = fakeServer();
		server.onChange("/blob-gc", () => failed({ kind: "offline" }));
		await mount("/owner/blob-gc", { server });
		await click(byRole("button", "Free space"));
		// The read after the unknown result shows that the cleanup runs.
		server.onRead("/blob-gc", view({ status: { phase: "marking" } }));
		await click(byRole("button", "Free space", byRole("dialog")));
		await settle();
		const dialog = byRole("dialog");
		expect(dialog.textContent).toContain(
			"The numbers changed while this window was open. Close it and read them again.",
		);
		expect(allByRole("button", "Free space", dialog)).toHaveLength(0);
		expect(server.changes).toHaveLength(1);
	});

	it("marks a use at or above its level", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith(
				view({
					usage: {
						attachments: { bytes: 5_200_000_000, warning_bytes: 4_000_000_000 },
					},
				}),
			),
		});
		const [notes, attachments] = allByRole("meter");
		expect(notes?.className).toBe("vw-bar");
		expect(attachments?.className).toBe("vw-bar is-high");
		expect(attachments?.getAttribute("aria-valuenow")).toBe("4000000000");
		expect(attachments?.getAttribute("aria-valuetext")).toBe(
			"5.2 GB of 4 GB warning level",
		);
	});

	it.each([
		["the cleanup outage", () => refused("blob_gc_unavailable", 503)],
		["a refused state", () => refused("csrf_rejected", 403)],
		["an outage with another code", () => refused("unavailable", 503)],
	])(
		"does not offer a new cleanup after %s, because the request possibly ran, until a read succeeds",
		async (_label, answer) => {
			const server = fakeServer();
			server.onChange("/blob-gc", answer);
			await mount("/owner/blob-gc", { server, pollInterval: 40 });
			// The read after the change fails.
			server.onRead("/blob-gc", () => failed({ kind: "offline" }));
			await click(byRole("button", "Free space"));
			const dialog = byRole("dialog");
			await click(byRole("button", "Free space", dialog));
			const alert = byRole("alert", undefined, dialog).textContent ?? "";
			expect(alert).toContain(
				"The console did not get the result of this change. The change is possibly complete.",
			);
			expect(alert).not.toContain("Try again");
			expect(mainText()).not.toContain("{");
			expect(blocked(byRole("button", "Free space", dialog))).toBe(true);
			await click(byRole("button", "Free space", dialog));
			expect(server.changes).toHaveLength(1);
			await click(byRole("button", "Cancel"));
			// The card keeps its action blocked while no read proves the result.
			expect(blocked(byRole("button", "Free space"))).toBe(true);
			server.onRead("/blob-gc", blobGc());
			for (let turn = 0; turn < 40; turn += 1) {
				if (!blocked(byRole("button", "Free space"))) break;
				await new Promise((resolve) => setTimeout(resolve, 50));
				await settle();
			}
			expect(blocked(byRole("button", "Free space"))).toBe(false);
		},
	);

	it("says that the result is unknown when no answer arrived", async () => {
		const server = fakeServer();
		server.onChange("/blob-gc", () => failed({ kind: "offline" }));
		await mount("/owner/blob-gc", { server });
		await click(byRole("button", "Free space"));
		await click(byRole("button", "Free space", byRole("dialog")));
		expect(byRole("alert").textContent).toContain(
			"The console did not get the result of this change. The change is possibly complete.",
		);
	});

	it("does not say again the size of an earlier cleanup when a cleanup that removed nothing ends", async () => {
		// An automatic run that removes nothing keeps the facts of the earlier cleanup.
		const server = serverWith(
			view({ status: { phase: "marking" }, cleanup: { run: null } }),
		);
		const mounted = await mount("/owner/blob-gc", { server, pollInterval: 40 });
		server.onRead("/blob-gc", view({ preview: { count: 0, bytes: 0 } }));
		await mounted.poll();
		expect(byRole("heading", "Nothing to free", card())).toBeTruthy();
		expect(byRole("status").textContent).toBe("");
	});

	it("keeps the state and the way to continue when the service could not count the files", async () => {
		const stopped: OwnerApiBlobGc = {
			...REMOVING,
			preview: null,
			status: { ...REMOVING.status, delete_state: "unknown" },
			cleanup: view({ cleanup: { stopped: { continue_at: NOW - 1 } } }).cleanup,
		};
		const server = serverWith(stopped);
		await mount("/owner/blob-gc", { server });
		expect(byRole("heading", "Cleanup stopped", card())).toBeTruthy();
		expect(byRole("button", "Continue the cleanup", card())).toBeTruthy();

		// Without a count and with no cleanup, the card says so and has no action.
		server.onRead("/blob-gc", { ...blobGc(), preview: null });
		document.body.innerHTML = "";
		await mount("/owner/blob-gc", { server });
		expect(
			byRole("heading", "The unused files are not counted now", card()),
		).toBeTruthy();
		expect(card().textContent).toContain(
			"The service could not count the unused files. This read removed nothing. The other facts of this page are current.",
		);
		expect(allByRole("button", undefined, card())).toHaveLength(0);
		expect(byRole("meter", "Attachments")).toBeTruthy();
	});

	it.each([
		["off", false],
		["on", true],
	])(
		"blocks each cleanup while the second setting is absent, with the switch %s",
		async (_name, enabled) => {
			const server = serverWith(
				view({
					cleanup: {
						automatic: { enabled, confirmed: false, next_at: null },
					},
				}),
			);
			await mount("/owner/blob-gc", { server });
			const notice = notices()[0];
			expect(notices()).toHaveLength(1);
			expect(notice?.textContent).toBe(
				"The cleanup is blocked. The service has no confirmation that only this vault keeps files in this storage. A cleanup removes each file that this vault does not use, also a file that only another vault or an earlier copy of this vault uses. You must make this decision: compare or copy those files first, or accept their loss. Until then, no cleanup starts or continues, by you or by the service. Details has the name of the setting.",
			);
			expect(notice?.textContent).not.toMatch(JARGON);
			const details = document.querySelector("main details")?.textContent ?? "";
			expect(details).toContain(
				"Blocked. The setting BLOB_GC_SHARED_BUCKET_CONFIRMED of the service is not “yes”. No cleanup runs.",
			);
			// The count stays, and the screen has no action that starts or continues a cleanup.
			expect(byRole("heading", "128.5 MB to free", card())).toBeTruthy();
			expect(allByRole("button", "Free space")).toHaveLength(0);
			expect(card().textContent).not.toContain("next run");
			expect(server.changes).toEqual([]);
		},
	);

	it("offers no next step and no continue action for an active cleanup while the second setting is absent", async () => {
		const blocked = view({
			cleanup: {
				automatic: { enabled: false, confirmed: false, next_at: null },
			},
		}).cleanup;
		await mount("/owner/blob-gc", {
			server: serverWith({ ...REMOVING, cleanup: blocked }),
		});
		expect(allByRole("button", "Run the next step now")).toHaveLength(0);
		document.body.innerHTML = "";
		await mount("/owner/blob-gc", {
			server: serverWith({
				...REMOVING,
				status: { ...REMOVING.status, delete_state: "unknown" },
				cleanup: blocked
					? { ...blocked, stopped: { continue_at: NOW - 1 } }
					: blocked,
			}),
		});
		expect(byRole("heading", "Cleanup stopped", card())).toBeTruthy();
		expect(allByRole("button", "Continue the cleanup")).toHaveLength(0);
		expect(notices()).toHaveLength(1);
	});

	it("shows no blocking notice while the switch is off, and none with the two settings", async () => {
		await mount("/owner/blob-gc");
		expect(notices()).toHaveLength(0);
		document.body.innerHTML = "";
		await mount("/owner/blob-gc", {
			server: serverWith(
				view({
					cleanup: {
						automatic: {
							enabled: true,
							confirmed: true,
							next_at: NOW + 3_600_000,
						},
					},
				}),
			),
		});
		expect(notices()).toHaveLength(0);
		expect(card().textContent).toContain("Automatic cleanup: next run");
	});

	/** The facts of an automatic cleanup that stored a report of 1,240 files. */
	const reported = (confirmed: boolean, at = NOW - 3_600_000) =>
		view({
			cleanup: {
				automatic: {
					enabled: true,
					confirmed: true,
					next_at: NOW + 3_600_000,
				},
				report: { at, count: 1_240, bytes: 64_000_000, listed: 5_300 },
				report_state: confirmed ? "confirmed" : "waiting",
			},
		});

	it("shows the report of an automatic run that only counted, and that the cleanup waits for the confirmation", async () => {
		await mount("/owner/blob-gc", { server: serverWith(reported(false)) });
		expect(card().textContent).toContain(
			"An automatic run, 1 hour ago, only counted. It found 1,240 unused files (64 MB) among 5,300 files in the storage, and it removed nothing.",
		);
		const notice = notices()[0];
		expect(notices()).toHaveLength(1);
		expect(notice?.textContent).toContain(
			"The automatic cleanup waits for your confirmation. It removes no file until you confirm this report: 1,240 unused files (64 MB), counted 1 hour ago.",
		);
		expect(notice?.textContent).not.toMatch(JARGON);
		expect(byRole("button", "Confirm this report", notice)).toBeTruthy();
	});

	it("asks before it confirms the report, says that the removal is permanent, and sends the report that the owner read", async () => {
		const server = serverWith(reported(false));
		server.onChange("/blob-gc", reported(false).status);
		await mount("/owner/blob-gc", { server });
		await click(byRole("button", "Confirm this report"));
		const dialog = byRole("dialog", "Confirm this report?");
		expect(dialog.textContent).toContain(
			"After you confirm, the automatic cleanup removes files. Each night it removes the files that this vault does not use then, at most 200 files each day. This report counted 1,240 unused files (64 MB).",
		);
		expect(dialog.textContent).toContain(
			"This also removes each attachment that only the retired earlier copy of this vault uses.",
		);
		expect(dialog.textContent).toContain(
			"A removed file is gone for all time. You cannot undo this.",
		);
		expect(dialog.textContent).toContain(
			"The limit is the report count plus 25 files or 10%, whichever is greater. It is at least 50 files.",
		);
		expect(dialog.textContent).not.toMatch(JARGON);
		expect(server.changes).toEqual([]);
		await click(byRole("button", "Confirm this report", dialog));
		expect(document.body.textContent).not.toContain(
			"The service stored your confirmation of the report.",
		);
		expect(notices()[0]?.textContent).toContain("waits for your confirmation");
		expect(server.changes).toEqual([
			{
				path: "/blob-gc",
				body: {
					confirm_report: {
						at: NOW - 3_600_000,
						count: 1_240,
						bytes: 64_000_000,
					},
				},
			},
		]);
	});

	it("asks again after a stale report POST", async () => {
		const server = serverWith(reported(false));
		server.onChange("/blob-gc", () => refused("blob_gc_report_changed", 409));
		await mount("/owner/blob-gc", { server });
		await click(byRole("button", "Confirm this report"));
		server.onRead("/blob-gc", reported(false, NOW - 60_000));
		await click(byRole("button", "Confirm this report", byRole("dialog")));
		expect(allByRole("dialog")).toHaveLength(0);
		expect(notices()[0]?.textContent).toContain("1 minute ago");
		expect(byRole("button", "Confirm this report")).toBeTruthy();
		expect(server.changes).toHaveLength(1);
	});

	it("offers no confirmation for a refused report", async () => {
		const facts = reported(false);
		if (!facts.cleanup) throw new Error("Missing cleanup");
		facts.cleanup.report_state = "refused";
		facts.cleanup.refusal = {
			kind: "too_many",
			at: NOW,
			count: 1240,
			listed: 5300,
		};
		await mount("/owner/blob-gc", { server: serverWith(facts) });
		expect(allByRole("button", "Confirm this report")).toHaveLength(0);
		expect(notices()[0]?.textContent).toContain("safety limit");
	});

	it("does not confirm a report that changed after the question opened", async () => {
		const server = serverWith(reported(false));
		const mounted = await mount("/owner/blob-gc", { server, pollInterval: 40 });
		await click(byRole("button", "Confirm this report"));
		// A newer run stored another report.
		server.onRead("/blob-gc", reported(false, NOW - 60_000));
		await mounted.poll();
		const dialog = byRole("dialog", "Confirm this report?");
		expect(byRole("alert", undefined, dialog).textContent).toBe(
			"The numbers changed while this window was open. Close it and read them again.",
		);
		// The question has no action that confirms the report of before.
		expect(allByRole("button", "Confirm this report", dialog)).toHaveLength(0);
		expect(server.changes).toEqual([]);
	});

	it("says that the owner confirmed the report, with no action to confirm it again", async () => {
		await mount("/owner/blob-gc", { server: serverWith(reported(true)) });
		expect(notices()).toHaveLength(0);
		expect(allByRole("button", "Confirm this report")).toHaveLength(0);
		expect(card().textContent).toContain(
			"You confirmed this report. The automatic cleanup removes files each night, at most 200 each day.",
		);
	});

	it("shows the report and its confirmation in Spanish", async () => {
		document.documentElement.lang = "es";
		await mount("/owner/blob-gc", { server: serverWith(reported(false)) });
		expect(notices()[0]?.textContent).toContain(
			"La limpieza automática espera tu confirmación. No elimina ningún archivo hasta que confirmes este informe: 1.240 archivos sin uso (64 MB), contados hace 1 hora.",
		);
		await click(byRole("button", "Confirmar este informe"));
		const dialog = byRole("dialog", "¿Confirmar este informe?");
		expect(dialog.textContent).toContain(
			"Esto también elimina cada adjunto que solo usa la copia anterior retirada de esta bóveda.",
		);
		expect(dialog.textContent).toContain(
			"Un archivo eliminado se pierde para siempre. No puedes deshacer esto.",
		);
	});

	it("says why a cleanup that selected too many files removed nothing", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith(
				view({
					cleanup: {
						refusal: {
							kind: "too_many",
							at: NOW - 3_600_000,
							count: 300,
							listed: 1_000,
						},
					},
				}),
			),
		});
		expect(notices().map((notice) => notice.textContent)).toEqual([
			"A cleanup stopped 1 hour ago and removed nothing. It selected 300 of 1,000 files, and that is more than the safety limit. An automatic cleanup never removes that many files. To remove them, select “Free space” and confirm the numbers.",
		]);
		expect(byRole("button", "Free space", card())).toBeTruthy();
	});

	it("says why no cleanup runs when the vault has almost no file", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith(
				view({
					cleanup: {
						refusal: {
							kind: "few_files",
							at: NOW - 3_600_000,
							count: 300,
							listed: 300,
						},
					},
				}),
			),
		});
		expect(notices().map((notice) => notice.textContent)).toEqual([
			"A cleanup stopped 1 hour ago and removed nothing. The storage has 300 files, and the vault of the service has almost no file. This can mean that the service reads the wrong vault. While this lasts, no cleanup removes a file, and no action in this page changes that. Examine the configuration of the service.",
		]);
	});

	it("blocks the cleanup on an older database until the owner accepts that database", async () => {
		const restored = view({
			cleanup: {
				refusal: {
					kind: "database_restored",
					at: NOW - 3_600_000,
					count: 0,
					listed: 0,
				},
			},
		});
		const server = serverWith(restored);
		server.onChange("/blob-gc", restored.status);
		await mount("/owner/blob-gc", { server });
		const notice = notices()[0];
		expect(notice?.textContent).toContain(
			"The cleanup is blocked. The database of the service is not the one that an earlier cleanup read: it is older, or it has other changes, or it is another database. This occurs after a restore of the database. To this database, a file that arrived after its time looks unused. Until you accept this database, no cleanup removes a file, and no refusal of a content ends.",
		);
		// The start is refused by the service, so the card offers none.
		expect(allByRole("button", "Free space")).toHaveLength(0);
		await click(byRole("button", "Use this database", notice));
		const dialog = byRole("dialog", "Use this database for the cleanup?");
		expect(dialog.textContent).toContain(
			"From now on, each cleanup trusts this database. A later cleanup can remove a file that only the newer database used.",
		);
		expect(dialog.textContent).toContain(
			"Accept only when this is the database that your devices sync with now.",
		);
		expect(dialog.textContent).toContain("You cannot undo this.");
		expect(server.changes).toEqual([]);
		server.onRead("/blob-gc", view({}));
		await click(byRole("button", "Use this database", dialog));
		expect(server.changes).toEqual([
			{ path: "/blob-gc", body: { accept_database: true } },
		]);
		expect(allByRole("dialog")).toHaveLength(0);
		expect(byRole("status").textContent).toBe(
			"The cleanup uses this database now. No cleanup started.",
		);
		expect(notices()).toHaveLength(0);
	});

	it("does not say that a cleanup started when the service started none", async () => {
		const server = fakeServer();
		server.onChange("/blob-gc", blobGc().status);
		await mount("/owner/blob-gc", { server });
		await click(byRole("button", "Free space"));
		await click(byRole("button", "Free space", byRole("dialog")));
		expect(server.changes).toHaveLength(1);
		expect(byRole("status").textContent).toBe("");
	});

	it("lists the contents that the service refuses, with the time at which each refusal ends", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith(
				view({
					cleanup: {
						held_count: 12,
						held: [
							{ hash: `${"ab12".repeat(16)}`, release_at: NOW + 3_600_000 },
							{ hash: `${"cd34".repeat(16)}`, release_at: NOW + 7_200_000 },
						],
					},
				}),
			),
		});
		const details = document.querySelector("main details");
		expect(details?.textContent).toContain(
			"Contents that the service refuses12",
		);
		expect(details?.textContent).toContain(
			"The service refuses an upload with the same content as a file whose removal request has an unknown result. A late removal request could remove that upload. The refusal of a content ends 24 hours after its last removal request, and not while a cleanup still selects that content. The 24 hours are a margin: the storage gives no time limit for a late request.",
		);
		const list = details?.querySelector("details");
		expect(list?.hasAttribute("open")).toBe(false);
		expect(list?.querySelector("summary")?.textContent).toBe(
			"Show the refused contents",
		);
		expect(
			Array.from(
				list?.querySelectorAll("li") ?? [],
				(item) => item.textContent,
			),
		).toEqual([
			"Content ab12ab12ab12: the refusal ends in 1 hour at the earliest.",
			"Content cd34cd34cd34: the refusal ends in 2 hours at the earliest.",
		]);
		// The list has the first contents only, and it says so.
		expect(list?.textContent).toContain("The list shows 2 of 12 contents.");
	});

	it("shows the refusal of each attachment, and not only a count of zero, after a damaged safety record was replaced", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith(
				view({ cleanup: { held_all_until: NOW + 7_200_000, held_count: 0 } }),
			),
		});
		expect(notices()).toHaveLength(1);
		expect(notices()[0]?.textContent).toBe(
			"The service refuses each upload of an attachment. This ends in 2 hours. The safety record of the cleanup was replaced, so the service does not know which contents a late removal request can still remove. Your notes sync as before.",
		);
		expect(notices()[0]?.textContent).not.toMatch(JARGON);
		document.body.innerHTML = "";
		document.documentElement.lang = "es";
		await mount("/owner/blob-gc", {
			server: serverWith(
				view({ cleanup: { held_all_until: NOW + 7_200_000 } }),
			),
		});
		expect(notices()[0]?.textContent).toContain(
			"El servicio rechaza cada subida de un adjunto. Esto termina dentro de 2 horas.",
		);
	});

	it("says that no cleanup runs while the refused contents are at their limit, and offers no start", async () => {
		await mount("/owner/blob-gc", {
			server: serverWith(
				view({
					cleanup: {
						held_count: 1_000,
						refusal: { kind: "holds_full", at: NOW, count: 1_000, listed: 0 },
					},
				}),
			),
		});
		expect(notices()[0]?.textContent).toBe(
			"The cleanup is blocked. The service refuses 1,000 contents now, which is the limit. Each refusal ends 24 hours after its last removal request. Then a cleanup can start again.",
		);
		expect(allByRole("button", "Free space")).toHaveLength(0);
		expect(allByRole("button", "Use this database")).toHaveLength(0);
	});

	it("shows no list without a refused content, and says when the count is not known", async () => {
		await mount("/owner/blob-gc");
		const details = document.querySelector("main details");
		expect(details?.textContent).toContain(
			"Contents that the service refuses0",
		);
		expect(details?.querySelector("details")).toBeNull();
		document.body.innerHTML = "";
		await mount("/owner/blob-gc", {
			server: serverWith(view({ cleanup: { held_count: null } })),
		});
		expect(document.querySelector("main details")?.textContent).toContain(
			"Contents that the service refusesUnknown",
		);
	});

	it("blocks the cleanup on a damaged safety record, and says that the repair stops attachment uploads for 24 hours", async () => {
		const damaged = view({
			cleanup: {
				refusal: { kind: "guard_invalid", at: NOW, count: 0, listed: 0 },
			},
		});
		const server = serverWith(damaged);
		server.onChange("/blob-gc", damaged.status);
		await mount("/owner/blob-gc", { server });
		const notice = notices()[0];
		expect(notice?.textContent).toContain(
			"The cleanup is blocked, and the service refuses each upload of an attachment. The safety record of the cleanup in the storage is damaged. So the service does not know which contents a late removal request can still remove. Your notes sync as before.",
		);
		expect(allByRole("button", "Free space")).toHaveLength(0);
		await click(byRole("button", "Use this database", notice));
		const dialog = byRole("dialog", "Use this database for the cleanup?");
		expect(dialog.textContent).toContain(
			"The service writes a new safety record for this database. It cannot know the contents that the damaged record protected. So it refuses each upload of an attachment for 24 hours from now.",
		);
		await click(byRole("button", "Use this database", dialog));
		expect(server.changes).toEqual([
			{ path: "/blob-gc", body: { accept_database: true } },
		]);
	});

	it("shows each new text in Spanish", async () => {
		document.documentElement.lang = "es";
		await mount("/owner/blob-gc", {
			server: serverWith(
				view({
					cleanup: {
						automatic: { enabled: true, confirmed: false, next_at: null },
						held_count: 1,
						held: [{ hash: "ab12".repeat(16), release_at: NOW + 3_600_000 }],
						refusal: {
							kind: "database_restored",
							at: NOW - 3_600_000,
							count: 0,
							listed: 0,
						},
					},
				}),
			),
		});
		const texts = notices().map((notice) => notice.textContent ?? "");
		expect(texts[0]).toContain("La limpieza está bloqueada.");
		expect(texts[1]).toContain(
			"La limpieza está bloqueada. El servicio no tiene la confirmación",
		);
		expect(byRole("button", "Usar esta base de datos")).toBeTruthy();
		expect(document.querySelector("main details details li")?.textContent).toBe(
			"Contenido ab12ab12ab12: el rechazo termina dentro de 1 hora como pronto.",
		);
	});

	it("shows each text in Spanish", async () => {
		document.documentElement.lang = "es";
		await mount("/owner/blob-gc");
		expect(byRole("heading", "Almacenamiento").tagName).toBe("H1");
		expect(byRole("heading", "128,5 MB por liberar")).toBeTruthy();
		expect(card().textContent).toContain("24 archivos sin uso");
		expect(card().textContent).not.toMatch(/automátic/i);
		await click(byRole("button", "Liberar espacio"));
		expect(byRole("dialog", "¿Liberar 128,5 MB?").textContent).toContain(
			"Tus notas, su historial y tus copias de seguridad no cambian.",
		);
	});
});
