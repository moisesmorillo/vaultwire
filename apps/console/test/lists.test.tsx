import {
	activityPage,
	client,
	EPOCH,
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
	textOf,
} from "@console/test-fixtures/mount";
import { fakeServer } from "@console/test-fixtures/server";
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
		const download = allByRole("link", /^Download the export of/)[0];
		expect(download).toBeTruthy();
		// A row of this list has no detail: the server gives no more facts than the row shows.
		const row = download?.closest("tr") as HTMLElement;
		expect(row.tabIndex).toBe(-1);
		await click(row.firstElementChild as HTMLElement);
		expect(allByRole("dialog")).toHaveLength(0);
		expect(location.pathname).toBe("/owner/exports");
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
		// A click on the backdrop has the dialog element as its target.
		await click(dialog);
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
		await click(byRole("button", "Revoke"));
		const confirm = byRole("dialog", "Revoke Studio laptop?");
		await click(confirm);
		expect(byRole("dialog", "Revoke Studio laptop?")).toBeTruthy();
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
		).toEqual(["Client", "Kind", "Active grants", "State"]);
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
	it("shows the totals of the client page with one note, and no words about a listed page", async () => {
		await mount("/owner/clients");
		expect(metrics("Totals of this page")).toEqual([
			"Active grants | 4",
			"Revoked grants | 3",
			"Cleanup pending | 1",
		]);
		const text = mainText();
		expect(text.match(/Totals of this page/g)).toHaveLength(1);
		expect(text).not.toMatch(/listed page/i);
		expect(text).not.toContain("Listed client page only");
		expect(text).not.toMatch(/registry|provider token/i);
	});

	it("says in plain words what an active grant is, on request, with the pointer, the focus or a touch", async () => {
		await mount("/owner/clients");
		const help = byRole("button", "About: Active grants");
		const tip = document.getElementById(
			help.getAttribute("aria-describedby") ?? "",
		);
		expect(tip?.getAttribute("role")).toBe("tooltip");
		expect(tip?.textContent).toBe(
			"A grant is the permission that you gave a client on the consent page. While a grant is active, the client can read and change your vault. Revoke the client to stop it.",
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

	it("shows a date as its age first and the exact time below it", async () => {
		await mount("/owner/exports");
		expect(metrics("Export schedule")).toEqual([
			"Last snapshot | 1 hour ago | 2026-01-15 11:00 UTC",
			"Next run | in 1 hour | 2026-01-15 13:00 UTC",
			"Retained | 2 snapshots | 2.6 MB",
		]);
		const exact = document.querySelector("dl.vw-metrics time");
		expect(exact?.getAttribute("datetime")).toBe("2026-01-15T11:00:00.000Z");
	});

	it("shows the ages in Spanish", async () => {
		document.documentElement.lang = "es";
		await mount("/owner/exports");
		const list = document.querySelector("dl.vw-metrics") as Element;
		expect(textOf(list)).toContain("hace 1 hora");
		expect(textOf(list)).toContain("dentro de 1 hora");
	});

	it("shows the facts of the activity page above its table", async () => {
		await mount("/owner/activity");
		expect(metrics("Totals of this page")).toEqual([
			"Changes | 4",
			"Newest change | 2 minutes ago | 2026-01-15 11:58 UTC",
			"Oldest change | yesterday | 2026-01-14 12:00 UTC",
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
		server.onRead("/activity", (_body: unknown, path: string) => {
			const query = new URLSearchParams(path.split("?")[1] ?? "");
			if (query.has("before"))
				return activityPage({ next_before: null, next_after: 39 });
			if (query.has("after"))
				return activityPage({ next_before: 37, next_after: null });
			return activityPage({ next_before: 37, next_after: null });
		});
		await mount("/owner/activity", { server });
		expect(server.reads).toContain("/activity?limit=50");
		const pager = byRole("navigation", "Pages");
		expect(blocked(byRole("button", "Previous", pager))).toBe(true);
		await click(byRole("link", "Next", pager));
		expect(location.search).toBe("?before=37");
		expect(server.reads.at(-2)).toBe("/activity?limit=50&before=37");
		expect(blocked(byRole("button", "Next"))).toBe(true);
		// The page toward the newest change is the previous page.
		await click(byRole("link", "Previous"));
		expect(location.search).toBe("?after=39");
		expect(server.reads.at(-2)).toBe("/activity?limit=50&after=39");
		await choose(byRole("combobox", "Rows per page"), "100");
		expect(location.search).toBe("?size=100");
		expect(server.reads.at(-2)).toBe("/activity?limit=100");
	});

	it("pages the completed backups and keeps the totals of all of them", async () => {
		const server = fakeServer();
		const view = exportsView();
		server.onRead("/exports", (_body: unknown, path: string) => {
			const query = new URLSearchParams(path.split("?")[1] ?? "");
			const second = query.get("cursor") === "v1:50";
			return {
				...view,
				snapshots: [
					{
						epoch: EPOCH,
						created_at: new Date(
							NOW - (second ? 90_000_000 : 3_600_000),
						).toISOString(),
						size: 300_000,
						download_url: `/owner/exports/${EPOCH}/${second ? 9 : 1}/download`,
					},
				],
				next_cursor: second ? null : "v1:50",
				previous_cursor: second ? "v1:0" : null,
				completed: {
					count: 70,
					bytes: 21_000_000,
					latest_created_at: new Date(NOW - 3_600_000).toISOString(),
				},
			};
		});
		await mount("/owner/exports", { server });
		expect(server.reads).toContain("/exports?limit=50");
		await click(byRole("link", "Next"));
		expect(location.search).toBe("?cursor=v1%3A50");
		expect(server.reads.at(-1)).toBe("/exports?limit=50&cursor=v1%3A50");
		// The second page shows an old backup, and the totals still cover each backup.
		expect(metrics("Export schedule")).toEqual([
			"Last snapshot | 1 hour ago | 2026-01-15 11:00 UTC",
			"Next run | in 1 hour | 2026-01-15 13:00 UTC",
			"Retained | 70 snapshots | 21.0 MB",
		]);
		await click(byRole("link", "Previous"));
		expect(location.search).toBe("");
	});
});
