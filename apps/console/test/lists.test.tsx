import {
	activityEntry,
	activityPage,
	client,
	EPOCH,
	exportRun,
	exportsView,
	NOW,
} from "@console/test-fixtures/data";
import {
	allByRole,
	blocked,
	byRole,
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
import { fakeServer, gate } from "@console/test-fixtures/server";
import { act } from "preact/test-utils";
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

/** Texts of the metrics of a named metric row: the label, the value and the note of each. */
function metrics(label: string): string[] {
	const list = document.querySelector(`dl.vw-metrics[aria-label="${label}"]`);
	if (!list) throw new Error(`No metrics ${label}`);
	return Array.from(list.children, (metric) =>
		[
			metric.querySelector("dt")?.firstChild?.textContent ?? "",
			...Array.from(metric.querySelectorAll("dd > span"), (part) =>
				textOf(part),
			),
		].join(" | "),
	);
}

/**
 * Press and release the pointer as one click does: the press on `from`, the click on `to`.
 * A text selection that ends on another element gives a click there with a press elsewhere.
 */
async function pointerClick(from: HTMLElement, to: HTMLElement): Promise<void> {
	await act(async () => {
		from.dispatchEvent(new Event("pointerdown", { bubbles: true }));
	});
	await click(to);
}

/** Find the row of an item, or `null` when the list does not show it. */
function shownRow(id: string): Element | null {
	return document.querySelector(`tr[data-row="${id}"]`);
}

/** Make a client page of `count` synthetic clients that starts at `offset`. */
function clientPage(offset: number, count: number) {
	return Array.from({ length: count }, (_, index) =>
		client({
			client_id: `client-${offset + index}`,
			name: `Synthetic ${offset + index}`,
		}),
	);
}

describe.each([390, 768, 1280, 1920])("row of a list at %i pixels", (width) => {
	it("opens the detail of a client in a modal window when the owner clicks a cell of its row", async () => {
		await mount("/owner/clients", { width });
		expect(allByRole("complementary")).toHaveLength(0);
		const row = rowOf("client-tablet");
		// The last cell holds no link.
		await click(row.lastElementChild as HTMLElement);
		const dialog = byRole("dialog", "Reading tablet");
		expect(dialog.classList.contains("vw-dialog--detail")).toBe(true);
		expect((dialog as HTMLDialogElement).open).toBe(true);
		expect(allByRole("complementary")).toHaveLength(0);
		// The URL keeps the open client.
		expect(location.pathname).toBe("/owner/clients/client-tablet/grants");
		// The grant rows have no icon, so their second line starts at the cell edge.
		expect(dialog.querySelector("table")?.className).toBe(
			"vw-table vw-table--rows vw-table--plain",
		);
		expect(row.closest("table")?.className).toBe("vw-table vw-table--rows");
		await click(byRole("button", "Close", dialog));
		expect(allByRole("dialog")).toHaveLength(0);
		expect(location.pathname).toBe("/owner/clients");
		expect(document.activeElement).toBe(rowOf("client-tablet"));
	});

	it("opens the detail of a change in a modal window and returns the focus to its row", async () => {
		await mount("/owner/activity", { width });
		await click(rowOf("39").lastElementChild as HTMLElement);
		const dialog = byRole("dialog", "Projects/roadmap.md");
		expect(dialog.classList.contains("vw-dialog--detail")).toBe(true);
		expect(location.search).toBe("?seq=39");
		await click(byRole("button", "Close", dialog));
		expect(allByRole("dialog")).toHaveLength(0);
		expect(document.activeElement).toBe(rowOf("39"));
	});
});

describe("row of a list", () => {
	it("shows no underline below the link of a row that opens with a click on each part", async () => {
		const { APP_CSS } = await import("@console/app.css");
		// The whole row shows the hover, so the link of the row adds no second sign.
		expect(APP_CSS).toContain(
			".vw-table tr.vw-focusable .vw-row-link:hover{text-decoration:none}",
		);
		// A row link outside such a row keeps its underline, and each one keeps its focus mark.
		expect(APP_CSS).toContain(
			".vw-row-link:hover{text-decoration:underline;text-underline-offset:3px}",
		);
		expect(APP_CSS).toContain(
			".vw-row-link:focus-visible{outline:2px solid var(--vw-accent);outline-offset:3px}",
		);
	});

	it("is one Tab stop that opens its detail with Enter, and keeps one real link for assistive technology", async () => {
		await mount("/owner/clients");
		const row = rowOf("client-laptop");
		expect(row.tabIndex).toBe(0);
		const links = allByRole("link", undefined, row);
		expect(links.map(nameOf)).toEqual(["Studio laptop"]);
		expect(links[0]?.getAttribute("href")).toBe(
			"/owner/clients/client-laptop/grants",
		);
		// The row is the Tab stop, so its link is not a second stop.
		expect(links[0]?.tabIndex).toBe(-1);
		await press("Enter", row);
		expect(byRole("dialog", "Studio laptop")).toBeTruthy();
		// Another key opens nothing.
		await click(byRole("button", "Close", byRole("dialog")));
		await press(" ", rowOf("client-laptop"));
		await press("ArrowDown", rowOf("client-laptop"));
		expect(allByRole("dialog")).toHaveLength(0);
	});

	it("opens the detail one time for a click on the link of the row", async () => {
		const mounted = await mount("/owner/activity");
		const before = history.length;
		await click(byRole("link", "Projects/plan.md"));
		expect(byRole("dialog", "Projects/plan.md")).toBeTruthy();
		expect(history.length).toBe(before + 1);
		expect(
			mounted.server.reads.filter((path) => path === "/activity/40"),
		).toHaveLength(1);
	});

	it("does only the action of a control inside a row, and opens no detail for it", async () => {
		await mount("/owner/exports");
		const download = allByRole("link", /^Download the backup of/)[0];
		expect(download).toBeTruthy();
		// The row has a detail, and the download inside it is a control of its own.
		const row = download?.closest("tr") as HTMLElement;
		expect(row.tabIndex).toBe(0);
		// A click on a link of a document leaves the page, so the test stops that default.
		download?.addEventListener("click", (event) => event.preventDefault());
		await click(download as HTMLElement);
		expect(allByRole("dialog")).toHaveLength(0);
		expect(location.pathname).toBe("/owner/exports");
		await click(row.firstElementChild as HTMLElement);
		expect(allByRole("dialog")).toHaveLength(1);
	});

	it("opens no detail for Enter on a control inside the row", async () => {
		await mount("/owner/clients");
		const link = byRole("link", "Studio laptop");
		await press("Enter", link);
		// The key event of the link is not the key of the row. The browser makes the click.
		expect(allByRole("dialog")).toHaveLength(0);
	});

	it("closes the detail window with Escape and with a click on the backdrop, and not with a click inside", async () => {
		await mount("/owner/clients");
		await click(rowOf("client-tablet"));
		const dialog = byRole("dialog", "Reading tablet") as HTMLDialogElement;
		await click(dialog.querySelector(".vw-dialog-body") as HTMLElement);
		expect(byRole("dialog", "Reading tablet")).toBeTruthy();
		// A text selection that starts inside and ends on the backdrop is not a click on it.
		await pointerClick(
			dialog.querySelector(".vw-dialog-body") as HTMLElement,
			dialog,
		);
		expect(byRole("dialog", "Reading tablet")).toBeTruthy();
		// A press on the backdrop that ends inside does not close the window either.
		await pointerClick(
			dialog,
			dialog.querySelector(".vw-dialog-body") as HTMLElement,
		);
		expect(byRole("dialog", "Reading tablet")).toBeTruthy();
		// A press and a click on the backdrop have the dialog element as their target.
		await pointerClick(dialog, dialog);
		expect(allByRole("dialog")).toHaveLength(0);
		expect(document.activeElement).toBe(rowOf("client-tablet"));

		await click(rowOf("client-tablet"));
		const again = byRole("dialog", "Reading tablet");
		again.dispatchEvent(new Event("cancel", { cancelable: true }));
		await press("Escape");
		expect(allByRole("dialog")).toHaveLength(0);
		expect(location.pathname).toBe("/owner/clients");
		expect(document.activeElement).toBe(rowOf("client-tablet"));
	});

	it("keeps a confirmation open for a click on its backdrop, because a click beside a question is no answer", async () => {
		await mount("/owner/clients/client-laptop/grants");
		await click(byRole("button", "Remove access"));
		const confirm = byRole("dialog", "Remove the access of Studio laptop?");
		await pointerClick(confirm, confirm);
		expect(
			byRole("dialog", "Remove the access of Studio laptop?"),
		).toBeTruthy();
		expect(byRole("dialog", "Studio laptop")).toBeTruthy();
	});

	it("gives each cell its column name for assistive technology, and shows no label before a cell", async () => {
		await mount("/owner/clients", { width: 390 });
		const row = rowOf("client-agent");
		expect(row.querySelectorAll("[data-label]")).toHaveLength(0);
		expect(
			Array.from(row.querySelectorAll(".vw-cell-label"), (label) =>
				textOf(label),
			),
		).toEqual(["Kind:", "State:"]);
		// The column heads stay in the table for a screen reader.
		expect(
			Array.from(document.querySelectorAll("thead th"), (head) => textOf(head)),
		).toEqual(["Client", "Kind", "Active permissions", "State"]);
	});
});

describe("client icon and kind", () => {
	it("shows an icon by kind beside the name, in the table and in the detail", async () => {
		const server = fakeServer();
		server.onRead("/clients", {
			clients: [
				client({ client_id: "c-phone", name: "Obsidian · iPhone" }),
				client({ client_id: "c-tablet", name: "Reading tablet" }),
				client({ client_id: "c-laptop", name: "Studio laptop" }),
				client({ client_id: "c-plain", name: "Synthetic" }),
				client({ client_id: "c-agent", name: "Research agent", kind: "agent" }),
				client({ client_id: "c-app", name: "Notes app", kind: "app" }),
				client({ client_id: "c-none", name: "Legacy", kind: null }),
			],
			next_cursor: null,
		});
		await mount("/owner/clients", { server });
		/** The drawing of the icon in the first cell of one row. */
		const path = (id: string) =>
			rowOf(id).querySelector("th svg.vw-icon path")?.getAttribute("d");
		const drawn = [
			"c-phone",
			"c-tablet",
			"c-laptop",
			"c-plain",
			"c-agent",
			"c-app",
			"c-none",
		].map(path);
		expect(drawn.every((drawing) => typeof drawing === "string")).toBe(true);
		// Each form has its own drawing.
		expect(new Set(drawn).size).toBe(7);
		// The icon is decoration: the kind is a text in the row.
		expect(
			rowOf("c-agent").querySelector("svg")?.getAttribute("aria-hidden"),
		).toBe("true");
		await click(rowOf("c-agent"));
		const dialog = byRole("dialog", "Research agent");
		expect(dialog.querySelector("h2 svg.vw-icon path")?.getAttribute("d")).toBe(
			path("c-agent"),
		);
	});

	it("shows a short id on a phone for clients that have one name, and for no other client", async () => {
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
				}),
				client({ client_id: "synthetic-0003-gamma7", name: "Studio laptop" }),
			],
			next_cursor: null,
		});
		await mount("/owner/clients", { server, width: 390 });
		/** The id text that a phone shows in the second line of one row. */
		const short = (id: string) =>
			rowOf(id).querySelector("td .vw-only-phone.vw-fact-id")?.textContent;
		// Six characters do not tell the two clients apart, so the short id is longer.
		expect(short("synthetic-0001-alpha9")).toBe("…1-alpha9");
		expect(short("synthetic-0002-alpha9")).toBe("…2-alpha9");
		expect(short("synthetic-0003-gamma7")).toBeUndefined();
		// A wide window keeps the complete id below the name.
		expect(
			rowOf("synthetic-0001-alpha9").querySelector("th small.vw-only-desk")
				?.textContent,
		).toBe("synthetic-0001-alpha9");
	});

	it("shows the earlier path of a rename on a phone", async () => {
		await mount("/owner/activity", { width: 390 });
		const earlier = rowOf("39").querySelector("th small:not(.vw-path-mark)");
		expect(textOf(earlier as Element)).toContain(
			"Earlier name and folder: Drafts/roadmap.md",
		);
		expect(earlier?.classList.contains("vw-only-desk")).toBe(false);
	});

	it("draws one line above the grants of a client, not two", async () => {
		await mount("/owner/clients/client-laptop/grants");
		const dialog = byRole("dialog", "Studio laptop");
		expect(
			dialog
				.querySelector("table")
				?.parentElement?.classList.contains("vw-table-wrap--plain"),
		).toBe(true);
	});

	it("moves the focus to the screen heading when the open client is not in the list", async () => {
		await mount("/owner/clients/client-absent/grants");
		await click(byRole("button", "Close"));
		expect(allByRole("dialog")).toHaveLength(0);
		expect(document.activeElement).toBe(byRole("heading", "Connected clients"));
	});

	it("writes each kind with a capital letter, in English and in Spanish", async () => {
		await mount("/owner/clients");
		const kinds = () =>
			allByRole("row").map((row) =>
				textOf(row.children[1] as Element).replace(/^.*: /, ""),
			);
		expect(kinds()).toEqual(["Device", "Device", "Device", "Agent", "App"]);
		await click(rowOf("client-agent"));
		expect(textOf(byRole("dialog"))).toContain("Kind Agent");
		document.documentElement.lang = "es";
		await mount("/owner/clients");
		expect(kinds()).toEqual([
			"Dispositivo",
			"Dispositivo",
			"Dispositivo",
			"Agente",
			"Aplicación",
		]);
	});
});

describe("metrics above a list", () => {
	it("is a group of cards, and the note of the page totals is the caption of the group", async () => {
		await mount("/owner/clients");
		const group = document.querySelector(".vw-metric-group") as Element;
		expect(Array.from(group.children, (child) => child.className)).toEqual([
			"vw-metrics",
			"vw-metric-caption",
		]);
		expect(textOf(group.lastElementChild as Element)).toBe(
			"Totals of this page",
		);
		expect(group.querySelectorAll(".vw-metric")).toHaveLength(3);
		// No note floats between the cards and the table.
		expect(group.nextElementSibling?.classList.contains("vw-note")).toBe(false);
		await mount("/owner/activity");
		expect(
			textOf(document.querySelector(".vw-metric-caption") as Element),
		).toBe("Totals of this page");
		// A group that is not the totals of a page has no caption.
		await mount("/owner/exports");
		expect(document.querySelector(".vw-metric-group")).toBeTruthy();
		expect(document.querySelector(".vw-metric-caption")).toBeNull();
	});

	it("shows the totals of the client page with one note, and no words about a listed page", async () => {
		await mount("/owner/clients");
		expect(metrics("Totals of this page")).toEqual([
			"Active permissions | 4",
			"Removed permissions | 3",
			"Removal not complete | 1",
		]);
		const text = mainText();
		expect(text.match(/Totals of this page/g)).toHaveLength(1);
		expect(text).not.toMatch(/listed page/i);
		expect(text).not.toContain("Listed client page only");
		expect(text).not.toMatch(/registry|provider token/i);
	});

	it("says in plain words what an active grant is, on request, with the pointer, the focus or a touch", async () => {
		await mount("/owner/clients");
		const help = byRole("button", "Help: Active permissions");
		const tip = document.getElementById(
			help.getAttribute("aria-describedby") ?? "",
		);
		expect(tip?.getAttribute("role")).toBe("tooltip");
		expect(tip?.textContent).toBe(
			"A permission is what you approved for a client on the consent page. While a permission is active, the client can read and change your vault. Select Remove access to remove all the permissions of a client. (Technical name: grant.)",
		);
		const wrap = help.parentElement as HTMLElement;
		// Hover and focus show the text through the style sheet. A touch sets a state.
		expect(wrap.className).toBe("vw-tip");
		expect(help.getAttribute("aria-expanded")).toBe("false");
		await click(help);
		expect(wrap.classList.contains("is-open")).toBe(true);
		expect(help.getAttribute("aria-expanded")).toBe("true");
		expect(document.activeElement).toBe(help);
		await click(help);
		expect(wrap.classList.contains("is-closed")).toBe(true);
		await click(help);
		await press("Escape", help);
		expect(wrap.classList.contains("is-closed")).toBe(true);
		expect(help.getAttribute("aria-expanded")).toBe("false");
	});

	it("closes the help text with Escape when the pointer opened it, and with a touch outside it", async () => {
		await mount("/owner/clients");
		const help = byRole("button", "Help: Active permissions");
		const wrap = help.parentElement as HTMLElement;
		// The pointer is on the button, and the button does not have the focus.
		await act(async () => {
			wrap.dispatchEvent(new Event("mouseenter"));
		});
		expect(document.activeElement).not.toBe(help);
		await press("Escape");
		expect(wrap.classList.contains("is-closed")).toBe(true);
		// The text can show again after the pointer leaves.
		await act(async () => {
			wrap.dispatchEvent(new Event("mouseleave"));
		});
		expect(wrap.className).toBe("vw-tip");
		// Escape with no help text open is not for the help text.
		await press("Escape");
		expect(wrap.className).toBe("vw-tip");
		// A touch opens the text. A touch on another part of the page closes it, also in a
		// browser that does not move the focus for a touch.
		await click(help);
		expect(wrap.classList.contains("is-open")).toBe(true);
		await act(async () => {
			help.dispatchEvent(new Event("pointerdown", { bubbles: true }));
		});
		expect(wrap.classList.contains("is-open")).toBe(true);
		await act(async () => {
			rowOf("client-tablet").dispatchEvent(
				new Event("pointerdown", { bubbles: true }),
			);
		});
		expect(wrap.classList.contains("is-open")).toBe(false);
		expect(help.getAttribute("aria-expanded")).toBe("false");
	});

	it("gives each metric a short label for a phone and keeps the complete label for a wide window", async () => {
		await mount("/owner/clients");
		const list = document.querySelector("dl.vw-metrics") as Element;
		expect(
			Array.from(list.querySelectorAll("dt"), (term) => [
				term.querySelector(".vw-only-desk")?.textContent,
				term.querySelector(".vw-only-phone")?.textContent,
			]),
		).toEqual([
			["Active permissions", "Active"],
			["Removed permissions", "Removed"],
			["Removal not complete", "Not complete"],
		]);
		document.documentElement.lang = "es";
		await mount("/owner/clients");
		expect(
			Array.from(
				document.querySelectorAll("dl.vw-metrics dt .vw-only-phone"),
				(label) => label.textContent,
			),
		).toEqual(["Activos", "Retirados", "Incompletos"]);
	});

	it("says what the retained count holds: only the copies that the owner can download", async () => {
		await mount("/owner/exports");
		const help = byRole("button", "Help: Kept");
		expect(
			document.getElementById(help.getAttribute("aria-describedby") ?? "")
				?.textContent,
		).toBe(
			'The backups that you can download now, and their size. A backup has a download for 15 days after it is complete. An older backup stays in the list with the state "Expired", and this count does not include it.',
		);
	});

	it("shows a date as its age first and the exact time below it", async () => {
		await mount("/owner/exports");
		expect(metrics("Backup schedule")).toEqual([
			"Last backup | 1 hour ago | 2026-01-15 11:00",
			"Next backup | in 3 hours | 2026-01-15 15:00",
			"Kept | 2 backups | 2.6 MB",
		]);
		const exact = document.querySelector("dl.vw-metrics time");
		expect(exact?.getAttribute("datetime")).toBe("2026-01-15T11:00:00.000Z");
	});

	it("shows the ages in Spanish", async () => {
		document.documentElement.lang = "es";
		await mount("/owner/exports");
		const list = document.querySelector("dl.vw-metrics") as Element;
		expect(textOf(list)).toContain("hace 1 hora");
		expect(textOf(list)).toContain("dentro de 3 horas");
	});

	it("shows the facts of the activity page above its table", async () => {
		await mount("/owner/activity");
		expect(metrics("Totals of this page")).toEqual([
			"Changes | 4",
			"Newest change | 2 minutes ago | 2026-01-15 11:58",
			"Oldest change | yesterday | 2026-01-14 12:00",
		]);
	});
});

describe("paging control", () => {
	it("asks the service for 50 clients and shows no paging control for a list of one page", async () => {
		const mounted = await mount("/owner/clients");
		expect(mounted.server.reads).toContain("/clients?limit=50");
		expect(allByRole("navigation", "Pages")).toHaveLength(0);
	});

	it("moves to the next and the previous client page with the cursors of the service", async () => {
		const server = fakeServer();
		server.onRead("/clients", (_body: unknown, path: string) => {
			const query = new URLSearchParams(path.split("?")[1] ?? "");
			const offset = Number((query.get("cursor") ?? "v1:0").slice(3));
			const limit = Number(query.get("limit"));
			return {
				clients: clientPage(offset, Math.min(limit, 120 - offset)),
				next_cursor: offset + limit < 120 ? `v1:${offset + limit}` : null,
				previous_cursor:
					offset > 0 ? `v1:${Math.max(offset - limit, 0)}` : null,
			};
		});
		await mount("/owner/clients", { server });
		const pager = byRole("navigation", "Pages");
		expect(allByRole("row")).toHaveLength(50);
		// The first page has no page before it. The control keeps its place and is blocked.
		expect(blocked(byRole("button", "Previous", pager))).toBe(true);
		await click(byRole("link", "Next", pager));
		// The link of the first page is gone, so the screen heading gets the focus.
		expect(document.activeElement).toBe(byRole("heading", "Connected clients"));
		expect(location.search).toBe("?cursor=v1%3A50");
		expect(server.reads.at(-1)).toBe("/clients?limit=50&cursor=v1%3A50");
		expect(nameOf(allByRole("row")[0] as Element)).toContain("Synthetic 50");
		await click(byRole("link", "Next"));
		expect(location.search).toBe("?cursor=v1%3A100");
		expect(allByRole("row")).toHaveLength(20);
		expect(blocked(byRole("button", "Next"))).toBe(true);
		await click(byRole("link", "Previous"));
		expect(location.search).toBe("?cursor=v1%3A50");
		await click(byRole("link", "Previous"));
		// The first page has the URL without a cursor.
		expect(location.search).toBe("");
		expect(nameOf(allByRole("row")[0] as Element)).toContain("Synthetic 0");
	});

	it("selects 100 rows, keeps the size in the URL and starts at the first page", async () => {
		const server = fakeServer();
		server.onRead("/clients", (_body: unknown, path: string) => {
			const limit = Number(
				new URLSearchParams(path.split("?")[1] ?? "").get("limit"),
			);
			return {
				clients: clientPage(0, limit),
				next_cursor: `v1:${limit}`,
				previous_cursor: null,
			};
		});
		await mount("/owner/clients?cursor=v1%3A50", { server });
		const size = byRole("combobox", "Rows per page");
		expect((size as HTMLSelectElement).value).toBe("50");
		expect(
			Array.from(size.querySelectorAll("option"), (option) => option.value),
		).toEqual(["50", "100"]);
		await choose(size, "100");
		expect(location.search).toBe("?size=100");
		expect(server.reads.at(-1)).toBe("/clients?limit=100");
		expect(allByRole("row")).toHaveLength(100);
		expect(
			(byRole("combobox", "Rows per page") as HTMLSelectElement).value,
		).toBe("100");
		// An open detail keeps the size and the position of its list.
		await click(byRole("link", "Next"));
		await click(allByRole("row")[0] as HTMLElement);
		expect(location.search).toBe("?list=v1%3A100&size=100");
	});

	it("pages the changes in both directions with the cursors of the service", async () => {
		const server = fakeServer();
		const newest = activityPage({ next_before: 37, next_after: null });
		const older = activityPage({
			entries: [36, 35, 34, 33].map((seq) =>
				activityEntry({ seq, path: `Older/note-${seq}.md` }),
			),
			next_before: null,
			next_after: 36,
		});
		/** Holds the next read of the older page, when a test sets it. */
		let held: ReturnType<typeof gate> | null = null;
		server.onRead("/activity", (_body: unknown, path: string) => {
			const query = new URLSearchParams(path.split("?")[1] ?? "");
			if (!query.has("before")) return newest;
			return held ? held.answer() : older;
		});
		/** Sequences of the rows on the screen, in order. */
		const shown = () =>
			Array.from(
				document.querySelectorAll("tbody tr[data-row]"),
				(row) => (row as HTMLElement).dataset.row,
			);
		const { poll } = await mount("/owner/activity", {
			server,
			pollInterval: 40,
		});
		expect(server.reads).toContain("/activity?limit=50");
		expect(shown()).toEqual(["40", "39", "38", "37"]);
		const pager = byRole("navigation", "Pages");
		expect(blocked(byRole("button", "Previous", pager))).toBe(true);
		await click(byRole("link", "Next", pager));
		expect(location.search).toBe("?before=37");
		expect(server.reads).toContain("/activity?limit=50&before=37");
		expect(shown()).toEqual(["36", "35", "34", "33"]);
		expect(blocked(byRole("button", "Next"))).toBe(true);
		expect(document.activeElement).toBe(byRole("heading", "Activity"));
		// A poll of the older page starts and stays open.
		held = gate();
		await poll();
		// The page toward the newest change is the previous page. It has the first rows again.
		await click(byRole("link", "Previous"));
		expect(location.search).toBe("?after=36");
		expect(server.reads).toContain("/activity?limit=50&after=36");
		expect(shown()).toEqual(["40", "39", "38", "37"]);
		expect(shownRow("36")).toBeNull();
		// The old poll ends last. Its rows are of another page, so the screen ignores them.
		held.open(older);
		held = null;
		await settle();
		expect(shown()).toEqual(["40", "39", "38", "37"]);
		expect(location.search).toBe("?after=36");
		await choose(byRole("combobox", "Rows per page"), "100");
		expect(location.search).toBe("?size=100");
		expect(server.reads).toContain("/activity?limit=100");
	});

	it("pages the backup runs and keeps the totals of all of them", async () => {
		const server = fakeServer();
		const view = exportsView();
		server.onRead("/exports", (_body: unknown, path: string) => {
			const query = new URLSearchParams(path.split("?")[1] ?? "");
			const second = query.get("cursor") === "v1:50";
			return {
				...view,
				runs: [
					exportRun({
						started_at: new Date(
							NOW - (second ? 90_000_000 : 3_600_000),
						).toISOString(),
						size: 300_000,
						download_url: `/owner/exports/${EPOCH}/${second ? 9 : 1}/download`,
					}),
				],
				next_cursor: second ? null : "v1:50",
				previous_cursor: second ? "v1:0" : null,
				completed: {
					count: 70,
					bytes: 21_000_000,
					latest_created_at: new Date(NOW - 3_600_000).toISOString(),
				},
				retained: { count: 70, bytes: 21_000_000 },
			};
		});
		await mount("/owner/exports", { server });
		expect(server.reads).toContain("/exports?limit=50");
		await click(byRole("link", "Next"));
		expect(location.search).toBe("?cursor=v1%3A50");
		expect(server.reads.at(-1)).toBe("/exports?limit=50&cursor=v1%3A50");
		// The second page shows an old backup, and the totals still cover each backup.
		expect(metrics("Backup schedule")).toEqual([
			"Last backup | 1 hour ago | 2026-01-15 11:00",
			"Next backup | in 3 hours | 2026-01-15 15:00",
			"Kept | 70 backups | 21 MB",
		]);
		await click(byRole("link", "Previous"));
		expect(location.search).toBe("");
	});
});
