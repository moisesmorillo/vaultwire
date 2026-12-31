import { createTranslator } from "@console/i18n";
import { placeMenu } from "@console/menu";
import {
	issueText,
	parseBudgetCount,
	projectMatches,
	targetFacts,
} from "@console/screens/memory";
import { memory, PROJECT_A, PROJECT_B } from "@console/test-fixtures/data";
import {
	allByRole,
	blocked,
	byRole,
	cellText,
	click,
	enterKey,
	mainText,
	mount,
	nameOf,
	pointerClick,
	press,
	rowOf,
	settle,
	textOf,
	type,
} from "@console/test-fixtures/mount";
import {
	type FakeServer,
	failed,
	fakeServer,
	gate,
	refused,
} from "@console/test-fixtures/server";
import type { OwnerApiMemory } from "@vaultwire/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	document.body.innerHTML = "";
	document.documentElement.lang = "";
});

/** Mount the memory screen at one tab, with an optional change of the state. */
async function open(
	tab: "Projects" | "Import (3)" | "Agents" | "Search by meaning" | "Health",
	change?: (view: OwnerApiMemory) => void,
	server: FakeServer = fakeServer(),
) {
	if (change) {
		const view = memory();
		change(view);
		server.onRead("/memory", view);
	}
	const mounted = await mount("/owner/memory", { server });
	if (tab !== "Projects") await click(byRole("tab", tab));
	return mounted;
}

/** The tab panel. */
function panel(): HTMLElement {
	return document.querySelector('[role="tabpanel"]') as HTMLElement;
}

/** Texts of the cells of each row, as a wide window shows them. */
function rows(): string[][] {
	return allByRole("row").map((row) =>
		Array.from(row.children, (cell) => cellText(cell)),
	);
}

/** Name of the first project of the fixture. */
const ALPHA = "github.com/example/alpha";
/** Name of the second project of the fixture. */
const BETA = "github.com/example/beta";

/** Open the action menu of one project row. */
async function menuOf(path: string): Promise<HTMLElement> {
	await click(byRole("button", `Actions: ${path}`));
	return byRole("menu", `Actions: ${path}`);
}

/** Select one action in the menu of one project row. */
async function pick(path: string, action: string): Promise<void> {
	await click(byRole("menuitem", action, await menuOf(path)));
}

/** Names of the actions in the menu of one project row. The menu closes again. */
async function actionsOf(path: string): Promise<string[]> {
	const names = allByRole("menuitem", undefined, await menuOf(path)).map(
		(item) => nameOf(item),
	);
	await press("Escape", document.activeElement as HTMLElement);
	return names;
}

describe("memory screen", () => {
	it("has one project list, and no row of project buttons above it", async () => {
		await mount("/owner/memory");
		expect(byRole("heading", "Memory").tagName).toBe("H1");
		expect(mainText()).toContain(
			"What your agents remember: the projects, the agents that have access and the limits.",
		);
		expect(allByRole("heading", "Memories")).toHaveLength(0);
		expect(document.querySelector(".vw-links")).toBe(null);
		// Each scope is one row with one real link: general memory first, then each project.
		expect(
			allByRole("row").map((row) => {
				const link = byRole("link", undefined, row);
				return [row.dataset.row, link.textContent, link.getAttribute("href")];
			}),
		).toEqual([
			["general", "General memory", "/owner/memory/records?scope=general"],
			[PROJECT_A, ALPHA, `/owner/memory/records?scope=${PROJECT_A}`],
			[PROJECT_B, BETA, `/owner/memory/records?scope=${PROJECT_B}`],
		]);
	});

	it.each([
		["general", "/owner/memory/records?scope=general"],
		[PROJECT_A, `/owner/memory/records?scope=${PROJECT_A}`],
	])("opens the memories of %s for a click on its row", async (id, url) => {
		await mount("/owner/memory");
		// The click is on a cell and not on the link, so the whole row is the target.
		await click(rowOf(id).lastElementChild as HTMLElement);
		expect(location.pathname + location.search).toBe(url);
		expect(byRole("heading", "Memories").tagName).toBe("H1");
	});

	it("opens the memories of a row with Enter, and the row is one Tab stop", async () => {
		await mount("/owner/memory");
		const row = rowOf(PROJECT_B);
		expect(row.tabIndex).toBe(0);
		expect(byRole("link", undefined, row).tabIndex).toBe(-1);
		await press("Enter", row);
		expect(location.search).toBe(`?scope=${PROJECT_B}`);
	});

	it("has five sections as tabs that the arrow keys move between", async () => {
		await mount("/owner/memory");
		const tabs = allByRole("tab");
		expect(tabs.map((tab) => tab.textContent)).toEqual([
			"Projects",
			"Import (3)",
			"Agents",
			"Search by meaning",
			"Health",
		]);
		expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual([
			"true",
			"false",
			"false",
			"false",
			"false",
		]);
		expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1, -1, -1]);
		expect(panel().getAttribute("aria-labelledby")).toBe(tabs[0]?.id);
		(tabs[0] as HTMLElement).focus();
		await press("ArrowRight", tabs[0] as HTMLElement);
		expect(document.activeElement).toBe(byRole("tab", "Import (3)"));
		expect(byRole("tab", "Import (3)").getAttribute("aria-selected")).toBe(
			"true",
		);
		await press("ArrowLeft", byRole("tab", "Import (3)"));
		await press("ArrowLeft", byRole("tab", "Projects"));
		expect(byRole("tab", "Health").getAttribute("aria-selected")).toBe("true");
	});

	it("keeps the section in the URL, and replaces the history entry", async () => {
		await mount("/owner/memory");
		const entries = history.length;
		await click(byRole("tab", "Agents"));
		expect(location.pathname + location.search).toBe(
			"/owner/memory?tab=machines",
		);
		await click(byRole("tab", "Projects"));
		expect(location.pathname + location.search).toBe("/owner/memory");
		expect(history.length).toBe(entries);
		await mount("/owner/memory?tab=health");
		expect(byRole("tab", "Health").getAttribute("aria-selected")).toBe("true");
	});

	it("explains alias, staged and general memory in plain words where they first show", async () => {
		await mount("/owner/memory");
		const totals = document.querySelector(".vw-metrics") as HTMLElement;
		expect(totals.getAttribute("aria-label")).toBe("Memory totals");
		expect(
			Array.from(totals.querySelectorAll(".vw-metric"), (metric) => [
				// The name of a metric is the first text of its term, before the help button.
				metric.querySelector("dt")?.firstChild?.textContent,
				textOf(metric.querySelector(".vw-metric-value") as Element),
			]),
		).toEqual([
			["Projects", "2"],
			["Repository addresses", "2"],
			["Imported items", "3"],
		]);
		/** Give the help text that a help button describes. */
		const help = (name: string) => {
			const id = byRole("button", `Help: ${name}`).getAttribute(
				"aria-describedby",
			);
			return document.getElementById(id ?? "")?.textContent;
		};
		expect(help("Repository addresses")).toBe(
			"A repository address is where a repository is, for example github.com/you/notes. A project can have more than one, for example after you rename the repository. Agents find the project by each active repository address. (Technical name: alias.)",
		);
		expect(help("Imported items")).toBe(
			"A memory that an agent brought from another tool and that waits for you. It is not memory yet: agents do not read it before you publish it. (Technical name: staged item.)",
		);
		expect(help("General memory")).toBe(
			"General memory holds what applies to all your projects. Agents with permission to read memories find these memories in each project.",
		);
		// The help button is in the row of general memory, and a click on it opens no memories.
		await click(byRole("button", "Help: General memory", rowOf("general")));
		expect(location.pathname).toBe("/owner/memory");
	});
});

describe("memory import section", () => {
	it("is a tab that always exists, also when no item is staged", async () => {
		await open("Projects", (view) => {
			view.imports = {};
		});
		const tab = byRole("tab", "Import");
		await click(tab);
		expect(location.search).toBe("?tab=import");
		expect(panel().textContent).toContain(
			"Import brings the memories of another tool into Vaultwire. An agent puts each memory in a list for one project.",
		);
		expect(byRole("heading", "Imported items", panel())).toBeTruthy();
		expect(panel().textContent).toContain("No imported items.");
		expect(panel().textContent).toContain(
			"To import, ask an agent that has the Vaultwire memory plugin to import the memory of another tool. Its items then wait here for you. An item that you do not publish expires.",
		);
		expect(allByRole("row")).toHaveLength(0);
	});

	it("lists each project with staged items, and a click on the row opens them", async () => {
		await mount("/owner/memory?tab=import");
		expect(byRole("tab", "Import (3)").getAttribute("aria-selected")).toBe(
			"true",
		);
		expect(rows()).toEqual([[ALPHA, "3"]]);
		const row = rowOf(`import:${PROJECT_A}`);
		expect(byRole("link", ALPHA, row).getAttribute("href")).toBe(
			`/owner/memory/import?project=${PROJECT_A}`,
		);
		expect(textOf(row)).toContain("3 imported items");
		await click(row.lastElementChild as HTMLElement);
		expect(location.pathname + location.search).toBe(
			`/owner/memory/import?project=${PROJECT_A}`,
		);
		// The import screen returns to this section.
		await click(
			byRole(
				"link",
				"Memory",
				document.getElementById("vw-main") as HTMLElement,
			),
		);
		expect(location.pathname + location.search).toBe(
			"/owner/memory?tab=import",
		);
	});

	it("counts one staged item in the singular, and shows the id of a project that the list does not have", async () => {
		await open("Import (3)", (view) => {
			view.imports = { [PROJECT_A]: 1, ["e".repeat(32)]: 2 };
		});
		expect(textOf(rowOf(`import:${PROJECT_A}`))).toContain("1 imported item");
		expect(rows()).toEqual([
			[ALPHA, "1"],
			["e".repeat(32), "2"],
		]);
	});

	it("explains staged where the section shows it", async () => {
		await mount("/owner/memory?tab=import");
		const button = byRole("button", "Help: Imported items", panel());
		expect(
			document.getElementById(button.getAttribute("aria-describedby") ?? "")
				?.textContent,
		).toContain("It is not memory yet");
	});
});

describe("memory project search", () => {
	it("filters the list by project name or alias, in the browser", async () => {
		const { server } = await mount("/owner/memory");
		const reads = server.reads.length;
		const search = byRole("textbox", "Search by project or repository address");
		await type(search, "ALPHA-old");
		expect(allByRole("row").map((row) => row.dataset.row)).toEqual([PROJECT_A]);
		// A screen reader hears the count of the rows that stay.
		expect(panel().querySelector("[aria-live=polite]")?.textContent).toBe(
			"The list shows 1 of 2 projects.",
		);
		await type(search, "beta");
		expect(allByRole("row").map((row) => row.dataset.row)).toEqual([PROJECT_B]);
		await type(search, "general");
		expect(allByRole("row").map((row) => row.dataset.row)).toEqual(["general"]);
		await type(search, "");
		expect(allByRole("row")).toHaveLength(3);
		// The read gives each project, so a search sends no request.
		expect(server.reads.length).toBe(reads);
	});

	it("says when no project matches", async () => {
		await mount("/owner/memory");
		await type(
			byRole("textbox", "Search by project or repository address"),
			"no such",
		);
		expect(allByRole("row")).toHaveLength(0);
		expect(panel().textContent).toContain("No project matches this search.");
	});

	it("matches a name, an id and an alias without a difference of letter case", () => {
		const [alpha] = memory().state.projects;
		if (!alpha) throw new Error("The fixture has a project");
		for (const text of ["", "  ", "Example/ALPHA", PROJECT_A, "alpha-old"])
			expect(projectMatches(alpha, text), text).toBe(true);
		expect(projectMatches(alpha, "beta")).toBe(false);
	});
});

describe("memory row menu", () => {
	it("holds the actions of a row behind one button", async () => {
		await mount("/owner/memory");
		// No action is a button of its own in the list.
		expect(
			allByRole("button", undefined, panel())
				.filter((button) => button.closest("tbody") !== null)
				.map((button) => nameOf(button)),
		).toEqual([
			"Help: General memory",
			`Actions: ${ALPHA}`,
			`Actions: ${BETA}`,
		]);
		const button = byRole("button", `Actions: ${ALPHA}`);
		expect(button.getAttribute("aria-haspopup")).toBe("menu");
		expect(button.getAttribute("aria-expanded")).toBe("false");
		const menu = await menuOf(ALPHA);
		expect(button.getAttribute("aria-expanded")).toBe("true");
		const items = allByRole("menuitem", undefined, menu);
		expect(items.map((item) => nameOf(item))).toEqual([
			"Suspend project",
			`Remove repository address ${ALPHA}`,
		]);
		// The first action has the focus, and the arrow keys move between the actions.
		expect(document.activeElement).toBe(items[0]);
		await press("ArrowDown", items[0] as HTMLElement);
		expect(document.activeElement).toBe(items[1]);
		await press("ArrowDown", items[1] as HTMLElement);
		expect(document.activeElement).toBe(items[0]);
		await press("End", items[0] as HTMLElement);
		expect(document.activeElement).toBe(items[1]);
		await press("Escape", items[1] as HTMLElement);
		expect(allByRole("menu")).toHaveLength(0);
		expect(document.activeElement).toBe(button);
		// A click on the menu button does not open the memories of the row.
		expect(location.pathname).toBe("/owner/memory");
	});

	it("closes for a press outside the menu", async () => {
		await mount("/owner/memory");
		await menuOf(ALPHA);
		await press("ArrowDown");
		document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
		await settle();
		expect(allByRole("menu")).toHaveLength(0);
	});
});

describe("memory projects", () => {
	it("lists each project with its state, grants and aliases, and without its id", async () => {
		await open("Projects");
		expect(panel().textContent).toContain(
			"A project is the memory of one repository. While a project is suspended, its agents cannot read or save its memories.",
		);
		expect(rows().slice(1)).toEqual([
			[
				"github.com/example/alpha",
				"Active",
				"1",
				"2 repository addresses github.com/example/alpha github.com/example/alpha-old Removed",
				"",
			],
			[
				"github.com/example/beta",
				"Suspended",
				"0",
				"0 repository addresses",
				"",
			],
		]);
		// The aliases are folded under their count, and the count is what a phone shows.
		const fold = rowOf(PROJECT_A).querySelector(
			"details",
		) as HTMLDetailsElement;
		expect(fold.open).toBe(false);
		expect(textOf(fold.querySelector("summary") as Element)).toBe(
			"2 repository addresses",
		);
		expect(textOf(rowOf(PROJECT_A))).toContain("1 agent permission");
	});

	it("says when no project exists", async () => {
		await open("Projects", (view) => {
			view.state.projects = [];
		});
		expect(panel().textContent).toContain("No memory projects.");
		// General memory needs no project.
		expect(allByRole("row").map((row) => row.dataset.row)).toEqual(["general"]);
	});

	it("suspends an active project without a confirmation, with the revision that the screen shows", async () => {
		const { server } = await open("Projects");
		const reads = server.reads.length;
		await pick(ALPHA, "Suspend project");
		expect(allByRole("dialog")).toHaveLength(0);
		expect(server.changes).toEqual([
			{
				path: "/memory/actions",
				body: {
					action: {
						action: "set_project_state",
						project_id: PROJECT_A,
						state: "suspended",
						expected_owner_revision: 7,
					},
					confirm_zero: false,
				},
			},
		]);
		expect(byRole("status").textContent).toBe("Project suspended.");
		expect(server.reads.slice(reads)).toEqual(["/memory"]);
	});

	it("resumes a suspended project", async () => {
		const { server } = await open("Projects");
		await pick(BETA, "Resume project");
		expect(server.changes[0]?.body).toMatchObject({
			action: {
				action: "set_project_state",
				project_id: PROJECT_B,
				state: "active",
			},
		});
		expect(byRole("status").textContent).toBe("Project resumed.");
	});

	it("offers Delete only for a project without grants, and asks first", async () => {
		const { server } = await open("Projects");
		expect(await actionsOf(ALPHA)).not.toContain("Delete project");
		expect(await actionsOf(BETA)).toEqual(["Resume project", "Delete project"]);
		await pick(BETA, "Delete project");
		const dialog = byRole(
			"dialog",
			"Delete the project github.com/example/beta?",
		);
		expect(dialog.textContent).toContain(
			"This deletes github.com/example/beta, its repository addresses and its imported items that wait for your review. You cannot undo this.",
		);
		expect(server.changes).toEqual([]);
		await click(byRole("button", "Confirm: delete project", dialog));
		expect(server.changes[0]?.body).toEqual({
			action: {
				action: "delete_project",
				project_id: PROJECT_B,
				expected_owner_revision: 7,
			},
			confirm_zero: false,
		});
		expect(allByRole("dialog")).toHaveLength(0);
		expect(byRole("status").textContent).toBe("Project deleted.");
	});

	it("keeps the dialog and says why a project cannot be deleted", async () => {
		const server = fakeServer();
		server.onChange("/memory/actions", () => refused("project_in_use", 409));
		await open("Projects", undefined, server);
		await pick(BETA, "Delete project");
		await click(byRole("button", "Confirm: delete project"));
		expect(byRole("alert", undefined, byRole("dialog")).textContent).toBe(
			"You cannot delete this project now. An agent has a permission for it, or it has an open conflict, or it has or had memories. Remove the access of its agents and resolve its conflicts, then try again. You cannot delete a project that has or had memories: suspend it.",
		);
	});

	it("offers Withdraw only for an active alias, and asks first", async () => {
		const { server } = await open("Projects");
		// The withdrawn alias of alpha has no action, and beta has no alias.
		expect(
			[...(await actionsOf(ALPHA)), ...(await actionsOf(BETA))].filter((name) =>
				name.startsWith("Remove repository address"),
			),
		).toEqual([`Remove repository address ${ALPHA}`]);
		await pick(ALPHA, `Remove repository address ${ALPHA}`);
		const dialog = byRole(
			"dialog",
			"Remove the repository address github.com/example/alpha?",
		);
		expect(dialog.textContent).toContain(
			"Agents no longer find github.com/example/alpha by github.com/example/alpha. An agent that got its permission through this repository address loses that permission.",
		);
		await click(byRole("button", "Confirm: remove repository address", dialog));
		expect(server.changes[0]?.body).toEqual({
			action: {
				action: "withdraw_alias",
				remote_key: "github.com/example/alpha",
				expected_owner_revision: 7,
			},
			confirm_zero: false,
		});
		expect(byRole("status").textContent).toBe("Repository address removed.");
	});

	it("sends nothing when the owner cancels a confirmation", async () => {
		const { server } = await open("Projects");
		await pick(ALPHA, `Remove repository address ${ALPHA}`);
		await click(byRole("button", "Cancel"));
		expect(allByRole("dialog")).toHaveLength(0);
		expect(server.changes).toEqual([]);
	});

	it.each([
		[
			"alias_gone",
			404,
			"This repository address is no longer active. Examine the project again.",
		],
		["project_gone", 404, "The project no longer exists."],
		[
			"invalid_action",
			400,
			"The service did not accept this request. Reload the page, then try again.",
		],
		[
			"stale_revision",
			412,
			"The state of agent memory changed. Examine it, then try again.",
		],
		[
			"memory_state_unavailable",
			404,
			"The service could not read the state of agent memory. Try again in a moment.",
		],
	])(
		"says why the server refused with %s, and reads the state again",
		async (code, status, text) => {
			const server = fakeServer();
			server.onChange("/memory/actions", () => refused(code, status));
			await open("Projects", undefined, server);
			const reads = server.reads.length;
			await pick(ALPHA, "Suspend project");
			expect(byRole("alert").textContent).toBe(text);
			// A refusal often means that another tab changed the state.
			expect(server.reads.slice(reads)).toEqual(["/memory"]);
		},
	);

	it("uses the new revision for the action after a refusal", async () => {
		const server = fakeServer();
		let refuse = true;
		server.onChange("/memory/actions", () => {
			if (!refuse) return { owner_revision: 9 };
			refuse = false;
			const next = memory();
			next.state.owner_revision = 8;
			server.onRead("/memory", next);
			return refused("stale_revision", 412);
		});
		await open("Projects", undefined, server);
		await pick(ALPHA, "Suspend project");
		await pick(ALPHA, "Suspend project");
		expect(
			server.changes.map(
				(change) =>
					(change.body as { action: { expected_owner_revision: number } })
						.action.expected_owner_revision,
			),
		).toEqual([7, 8]);
		expect(allByRole("alert")).toHaveLength(0);
	});

	it("shows a running action and sends one request for two clicks", async () => {
		const server = fakeServer();
		const held = gate();
		server.onChange("/memory/actions", held.answer);
		await open("Projects", undefined, server);
		await pick(ALPHA, "Suspend project");
		// While the action runs, no menu opens, so no second action can start.
		for (const path of [ALPHA, BETA]) {
			const button = byRole("button", `Actions: ${path}`);
			expect(blocked(button)).toBe(true);
			await click(button);
			expect(allByRole("menu")).toHaveLength(0);
		}
		expect(server.changes).toHaveLength(1);
		held.open({ owner_revision: 8 });
		await settle();
	});

	it("says that the result is unknown when no answer arrived", async () => {
		const server = fakeServer();
		server.onChange("/memory/actions", () => failed({ kind: "offline" }));
		await open("Projects", undefined, server);
		await pick(ALPHA, "Suspend project");
		const alert = byRole("alert").textContent;
		expect(alert).toContain(
			"The console did not get the result of this change. The change is possibly complete.",
		);
		expect(alert).not.toContain("Nothing changed");
	});

	it("says that nothing changed when an action did not leave the browser", async () => {
		const server = fakeServer();
		await open("Projects", undefined, server);
		server.failAll({ kind: "offline" });
		await pick(ALPHA, "Suspend project");
		expect(byRole("alert").textContent).toBe(
			"You are offline. Nothing changed. Try again when you have a connection.",
		);
	});
});

describe("memory machines", () => {
	it("lists each live grant with its client, role, project and last use", async () => {
		await open("Agents");
		expect(panel().textContent).toContain(
			"Each row is one permission of an agent to use memory. Remove the access of an agent that you no longer use.",
		);
		expect(rows().map((row) => row.slice(0, 4))).toEqual([
			[
				"Research agent client-agent",
				"Reads and saves memories",
				`github.com/example/alpha ${PROJECT_A}`,
				"2026-01-15 11:50 Permission approved 2026-01-14 12:00",
			],
			// A client without a name shows its id. A grant without a project says so.
			[
				"client-importer client-importer",
				"Imports memories only. It cannot read or save them, and the two switches do not change that.",
				"No project",
				"Never Permission approved 2026-01-15 11:00",
			],
		]);
	});

	it("says when no machine is enrolled", async () => {
		await open("Agents", (view) => {
			view.state.grants = [];
		});
		expect(panel().textContent).toContain(
			"No agent has a permission to use memory.",
		);
	});

	it("shows capture and recall as switches with their state", async () => {
		await open("Agents");
		expect(
			allByRole("switch").map((control) => [
				nameOf(control),
				control.getAttribute("aria-checked"),
			]),
		).toEqual([
			["Allow Research agent to save memories", "true"],
			["Allow Research agent to read memories", "false"],
			["Allow client-importer to save memories", "true"],
			["Allow client-importer to read memories", "true"],
		]);
	});

	it("changes one switch and always sends both values", async () => {
		const { server } = await open("Agents");
		await click(byRole("switch", "Allow Research agent to read memories"));
		expect(server.changes[0]?.body).toEqual({
			action: {
				action: "set_grant_controls",
				grant_id: "memory-grant-1",
				capture_enabled: true,
				recall_enabled: true,
				expected_owner_revision: 7,
			},
			confirm_zero: false,
		});
		expect(byRole("status").textContent).toBe("The permission changed.");
		await click(byRole("switch", "Allow client-importer to save memories"));
		expect(server.changes[1]?.body).toMatchObject({
			action: {
				grant_id: "memory-grant-2",
				capture_enabled: false,
				recall_enabled: true,
			},
		});
	});

	it("says when the grant of a switch is no longer live", async () => {
		const server = fakeServer();
		server.onChange("/memory/actions", () => refused("grant_gone", 404));
		await open("Agents", undefined, server);
		await click(byRole("switch", "Allow Research agent to save memories"));
		expect(byRole("alert").textContent).toBe(
			"This permission no longer exists. Examine the list again.",
		);
	});

	it("asks before it revokes a client and says that vault grants stop too", async () => {
		const { server } = await open("Agents");
		await pick("Research agent", "Remove access of Research agent");
		const dialog = byRole("dialog", "Remove the access of Research agent?");
		expect(dialog.textContent).toContain(
			"Research agent loses all its permissions: for agent memory and for your vault. To connect again, it must ask for access and you must approve it.",
		);
		await click(byRole("button", "Confirm: remove access", dialog));
		expect(server.changes[0]?.body).toEqual({
			action: {
				action: "revoke_client",
				grant_id: "memory-grant-1",
				expected_owner_revision: 7,
			},
			confirm_zero: false,
		});
		expect(byRole("status").textContent).toBe("Access removed.");
	});
});

describe("memory semantic recall", () => {
	it("shows the budget, who set it and its use", async () => {
		await open("Search by meaning");
		expect(panel().textContent).toContain(
			"An agent finds memories by their meaning, not only by their words. This limit is a safety limit for the searches by meaning. Above the limit, agents find memories by their words only.",
		);
		expect(panel().textContent).toContain(
			"Limit that you set: 200 searches per day, 4000 per month.",
		);
		expect(panel().textContent).toContain(
			"Use: 12 searches today, 340 this month. The service also prepares memories for this search, with the same limits. It keeps 5 of that monthly preparation for repairs.",
		);
		expect(
			(byRole("textbox", "Searches per UTC day") as HTMLInputElement).value,
		).toBe("200");
		expect(
			(byRole("textbox", "Searches per UTC month") as HTMLInputElement).value,
		).toBe("4000");
	});

	it("says when the budget is the default, when recall is off and when use is not counted", async () => {
		await open("Search by meaning", (view) => {
			view.budget_source = "default";
			view.state.budget = { daily_recalls: 0, monthly_recalls: 100 };
			view.issues.budget_use = null;
		});
		expect(panel().textContent).toContain(
			"Default limit: 0 searches per day, 100 per month. The search by meaning is off.",
		);
		expect(panel().textContent).toContain("Use: not counted yet.");
	});

	it("saves a new budget", async () => {
		const { server } = await open("Search by meaning");
		await type(byRole("textbox", "Searches per UTC day"), "50");
		await type(byRole("textbox", "Searches per UTC month"), "900");
		await click(byRole("button", "Save limit"));
		expect(server.changes[0]?.body).toEqual({
			action: {
				action: "set_semantic_budget",
				budget: { daily_recalls: 50, monthly_recalls: 900 },
				expected_owner_revision: 7,
			},
			confirm_zero: false,
		});
		expect(byRole("status").textContent).toBe("Limit saved.");
	});

	it("sends the confirmation of a zero budget only when the owner checks it", async () => {
		const { server } = await open("Search by meaning");
		await type(byRole("textbox", "Searches per UTC day"), "0");
		await click(byRole("checkbox", "Confirm a limit of zero"));
		await click(byRole("button", "Save limit"));
		expect(server.changes[0]?.body).toMatchObject({
			action: { budget: { daily_recalls: 0, monthly_recalls: 4000 } },
			confirm_zero: true,
		});
	});

	it.each([
		[
			"invalid_budget",
			"Write whole numbers from 0 through 1000000. The daily limit cannot be larger than the monthly limit.",
		],
		[
			"confirm_zero_required",
			"Confirm the limit of zero. With zero, agents find memories by their words only.",
		],
	])(
		"keeps the form and says why the server refused with %s",
		async (code, text) => {
			const server = fakeServer();
			server.onChange("/memory/actions", () => refused(code, 400));
			await open("Search by meaning", undefined, server);
			await type(byRole("textbox", "Searches per UTC day"), "0");
			await click(byRole("button", "Save limit"));
			expect(byRole("alert").textContent).toBe(text);
			expect(
				(byRole("textbox", "Searches per UTC day") as HTMLInputElement).value,
			).toBe("0");
		},
	);
});

describe("memory health", () => {
	it("lists each open issue with its sentence and first-seen time", async () => {
		await open("Health");
		const part = byRole("heading", "Problems").closest(
			"section",
		) as HTMLElement;
		expect(part.textContent).toContain(
			"Some problems close by themselves, after a later check or a later save is successful. When a problem names a file, correct, move or delete that file in Obsidian. The text of each problem says what to do.",
		);
		expect(
			Array.from(byRole("list", undefined, part).children, (item) =>
				textOf(item),
			),
		).toEqual([
			"Agents cannot replace memories in github.com/example/alpha: the project is at its limit of replaced memories. First seen 2026-01-15 10:00",
			"The service cannot read the format of a memory note, so agents do not get it: Agents/Memory/general/broken.md. Correct the note in Obsidian, or delete it. First seen 2026-01-15 11:00",
		]);
	});

	it("lists each open conflict and marks one as resolved", async () => {
		const { server } = await open("Health");
		const part = byRole("heading", "Conflicts").closest(
			"section",
		) as HTMLElement;
		expect(part.textContent).toContain(
			"A conflict is a memory that has two versions: an agent replaced it after another change. Both versions stay in your vault. Compare them in Obsidian, then mark the conflict as resolved.",
		);
		expect(part.textContent).toContain(
			"github.com/example/alpha, opened 2026-01-15 11:30",
		);
		await click(
			byRole(
				"button",
				"Mark as resolved: Agents/Memory/repos/alpha/conflict.md",
			),
		);
		expect(server.changes[0]?.body).toEqual({
			action: {
				action: "resolve_conflict",
				conflict_id: "c".repeat(32),
				expected_owner_revision: 7,
			},
			confirm_zero: false,
		});
		expect(byRole("status").textContent).toBe("Conflict marked as resolved.");
	});

	it("says when the conflict is no longer open", async () => {
		const server = fakeServer();
		server.onChange("/memory/actions", () => refused("conflict_gone", 404));
		await open("Health", undefined, server);
		await click(byRole("button", /^Mark /));
		expect(byRole("alert").textContent).toBe(
			"The conflict is no longer open. Examine the list again.",
		);
	});

	it("lists the quarantine files and says when more exist", async () => {
		await open("Health");
		const part = byRole("heading", "Files set aside").closest(
			"section",
		) as HTMLElement;
		expect(part.textContent).toContain(
			"Files that are set aside from agent memory, in their own folder. Agents never read these files.",
		);
		expect(part.textContent).toContain("Agents/Memory/quarantine/old.md");
		expect(part.textContent).toContain(
			"The folder has more files than this list shows.",
		);
	});

	it("says when no issue, conflict or quarantine file exists", async () => {
		await open("Health", (view) => {
			view.issues.issues = [];
			view.conflicts = [];
			view.quarantine = { paths: [], more: false };
		});
		expect(panel().textContent).toContain("No open problems.");
		expect(panel().textContent).toContain("No open conflicts.");
		expect(panel().textContent).toContain("No files set aside.");
		expect(panel().textContent).not.toContain(
			"The folder has more files than this list shows.",
		);
	});
});

describe("memory issue sentences", () => {
	const translator = createTranslator("en");
	const state = memory().state;
	/** Give the sentence of one issue. */
	const sentence = (
		kind: string,
		subject: string,
		scope: string | null = null,
	) =>
		issueText(
			translator,
			{ kind, subject, scope, first_seen: 0 } as never,
			state,
		);

	it.each([
		[
			"database",
			"Agents cannot save new memories in github.com/example/alpha: the database of your vault is full.",
		],
		[
			"vault_files",
			"Agents cannot save new memories in github.com/example/alpha: the vault is at its file limit.",
		],
		[
			"pilot_files",
			"Agents cannot save new memories in github.com/example/alpha: the memory folder is at its file limit.",
		],
		[
			"active_entries",
			"Agents cannot save new memories in github.com/example/alpha: the project is at its limit of memories. Delete memories that you do not need.",
		],
		[
			"archive",
			"Agents cannot replace memories in github.com/example/alpha: the project is at its limit of replaced memories.",
		],
		[
			"conflicts",
			"Agents cannot replace memories in github.com/example/alpha: the project has too many open conflicts. Resolve a conflict first. This problem closes after the next successful replacement.",
		],
		[
			"reconcile",
			"Agents cannot save new memories in github.com/example/alpha: the database has no space for a repair.",
		],
		[
			"new_limit",
			"Agents cannot save new memories in github.com/example/alpha. It is at a limit that this console does not know (new_limit).",
		],
		[
			"limit",
			"Agents cannot save new memories in github.com/example/alpha. It is at a limit that this console does not know (limit).",
		],
	])(
		"names the project and the reason of the capacity limit %s",
		(limit, text) => {
			expect(sentence("capacity", `${PROJECT_A}:${limit}`)).toBe(text);
			// An older subject has the limit alone and the project in the scope.
			expect(sentence("capacity", limit, PROJECT_A)).toBe(text);
		},
	);

	it("shows the id of a project that the list does not have", () => {
		expect(sentence("capacity", "unknown-project:database")).toBe(
			"Agents cannot save new memories in unknown-project: the database of your vault is full.",
		);
	});

	it.each([
		[
			"oversized",
			"A memory note is larger than 4,096 bytes, so agents do not get it: note.md. Make the note shorter in Obsidian.",
		],
		[
			"invalid",
			"The service cannot read the format of a memory note, so agents do not get it: note.md. Correct the note in Obsidian, or delete it.",
		],
		[
			"mismatch",
			"A memory note has data that does not agree with the records of the service, so agents do not get it: note.md. Restore an earlier version of the note in Obsidian, or delete the note.",
		],
		[
			"misnamed",
			"A memory note has a file name that does not match its memory ID, so agents do not get it: note.md. Give the file the name of its memory ID in Obsidian.",
		],
		[
			"duplicate",
			"A memory note repeats another memory, so agents do not get it: note.md. Delete this note in Obsidian, or change its text.",
		],
		[
			"unbound",
			"A file in a memory folder is not a memory of the service, so agents do not get it: note.md. Move it out of the memory folder in Obsidian, or delete it.",
		],
		[
			"inactive",
			"A file is in the place of a memory that is no longer in use, and agents do not get it: note.md. Move it out of the memory folder in Obsidian, or delete it.",
		],
		[
			"index_debt",
			"A memory is not yet ready for the search by meaning, so agents find it by its words only: note.md. This problem closes after the next change to that memory.",
		],
		[
			"projection_error",
			"The service could not process a change to note.md. It tries again by itself.",
		],
		[
			"configuration",
			"The service has no value for the setting note.md, so it records no memory. Set this value in the configuration of the service.",
		],
		[
			"issue_overflow",
			"More problems are open than the service records. Correct the problems of this list first.",
		],
	])("gives the sentence of the issue kind %s", (kind, text) => {
		expect(sentence(kind, "note.md")).toBe(text);
	});

	it("gives each sentence in Spanish too", () => {
		const spanish = createTranslator("es");
		const text = issueText(
			spanish,
			{
				kind: "capacity",
				subject: `${PROJECT_A}:archive`,
				scope: null,
				first_seen: 0,
			} as never,
			state,
		);
		expect(text).toContain("github.com/example/alpha");
		expect(text).not.toContain("Replacements stopped");
	});
});

/** The owner revision of each memory action that the application sent. */
function sentRevisions(server: FakeServer): number[] {
	return server.changes.map(
		(change) =>
			(change.body as { action: { expected_owner_revision: number } }).action
				.expected_owner_revision,
	);
}

/** The memory state after another place moved the alias of alpha to beta, at revision 9. */
function movedState(): OwnerApiMemory {
	const next = memory();
	next.state.owner_revision = 9;
	const [alpha, beta] = next.state.projects;
	if (!alpha || !beta) throw new Error("The fixture has two projects");
	beta.aliases = alpha.aliases.splice(0, 1);
	return next;
}

/**
 * Each confirmation of the memory screen: its tab, its opener, its confirm button and its action.
 * The opener of a project confirmation is the row of the project and the action in its menu.
 */
const CONFIRMATIONS = [
	[
		"Projects",
		`${ALPHA} > Remove repository address ${ALPHA}`,
		"Confirm: remove repository address",
		"withdraw_alias",
	],
	[
		"Projects",
		`${BETA} > Delete project`,
		"Confirm: delete project",
		"delete_project",
	],
	[
		"Agents",
		"Research agent > Remove access of Research agent",
		"Confirm: remove access",
		"revoke_client",
	],
] as const;

/** Open one confirmation of {@link CONFIRMATIONS}. */
async function openConfirmation(opener: string): Promise<void> {
	const [path, action] = opener.split(" > ");
	if (!path || !action) throw new Error("An opener names a row and an action");
	await pick(path, action);
}

describe.each(CONFIRMATIONS)(
	"memory confirmation of %s: %s",
	(tab, opener, confirm, action) => {
		it("sends the revision that the owner read, and never a newer one, when the state moved", async () => {
			const server = fakeServer();
			// The server refuses an old revision, as the real one does.
			server.onChange("/memory/actions", (body) =>
				(body as { action: { expected_owner_revision: number } }).action
					.expected_owner_revision === 9
					? { owner_revision: 10 }
					: refused("stale_revision", 412),
			);
			await open(tab, undefined, server);
			await openConfirmation(opener);
			// Another place changes the state. This screen did not read it yet.
			server.onRead("/memory", movedState());
			await click(byRole("button", confirm));
			expect(server.changes).toHaveLength(1);
			expect(sentRevisions(server)).toEqual([7]);
			expect(server.changes[0]?.body).toMatchObject({ action: { action } });
			// The refusal and the new state end this confirmation. No button sends revision 9.
			const dialog = byRole("dialog");
			expect(allByRole("button", confirm)).toHaveLength(0);
			expect(textOf(dialog)).toContain(
				"The state of agent memory changed. Examine it, then try again.",
			);
			expect(textOf(dialog)).toContain(
				"The state of agent memory changed after this confirmation opened, so the console sent nothing new.",
			);
			// The dialog has the close control of its header and the Close button of its actions.
			const close = allByRole("button", "Close", dialog).at(-1) as HTMLElement;
			expect(document.activeElement).toBe(close);
			await click(close);
			expect(allByRole("dialog")).toHaveLength(0);
			expect(sentRevisions(server)).toEqual([7]);
		});

		it("ends the confirmation when a poll brings a new revision before the confirm", async () => {
			const server = fakeServer();
			const { poll } = await mount("/owner/memory", {
				server,
				pollInterval: 40,
			});
			if (tab !== "Projects") await click(byRole("tab", tab));
			await openConfirmation(opener);
			expect(byRole("button", confirm)).toBeTruthy();
			server.onRead("/memory", movedState());
			await poll();
			expect(allByRole("button", confirm)).toHaveLength(0);
			expect(textOf(byRole("dialog"))).toContain(
				"Close this window, examine the current state, then decide again.",
			);
			expect(server.changes).toEqual([]);
		});

		it("keeps the confirmation while a poll brings the same revision", async () => {
			const server = fakeServer();
			const { poll } = await mount("/owner/memory", {
				server,
				pollInterval: 40,
			});
			if (tab !== "Projects") await click(byRole("tab", tab));
			await openConfirmation(opener);
			await poll();
			await click(byRole("button", confirm));
			expect(sentRevisions(server)).toEqual([7]);
			expect(allByRole("dialog")).toHaveLength(0);
		});
	},
);

describe("memory confirmation of a target that changed at the same revision", () => {
	it("ends the revocation when the client has another name, and sends nothing", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/memory", {
			server,
			pollInterval: 40,
		});
		await click(byRole("tab", "Agents"));
		await pick("Research agent", "Remove access of Research agent");
		expect(byRole("button", "Confirm: remove access")).toBeTruthy();
		// A rename of a client does not move the owner revision.
		const renamed = memory();
		const grant = renamed.state.grants[0];
		if (!grant) throw new Error("The fixture has a grant");
		grant.client_name = "Another machine";
		server.onRead("/memory", renamed);
		await poll();
		const dialog = byRole("dialog");
		expect(textOf(dialog)).toContain("Research agent");
		expect(allByRole("button", "Confirm: remove access")).toHaveLength(0);
		expect(textOf(dialog)).toContain(
			"Close this window, examine the current state, then decide again.",
		);
		expect(server.changes).toEqual([]);
	});

	it("sends nothing when the newest data, not yet on the screen, has another client name", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/memory", {
			server,
			pollInterval: 40,
		});
		await click(byRole("tab", "Agents"));
		await pick("Research agent", "Remove access of Research agent");
		const confirm = byRole("button", "Confirm: remove access");
		const renamed = memory();
		const grant = renamed.state.grants[0];
		if (!grant) throw new Error("The fixture has a grant");
		grant.client_name = "Another machine";
		server.onRead("/memory", renamed);
		await poll();
		confirm.click();
		await settle();
		expect(server.changes).toEqual([]);
	});

	it("gives equal facts only for an equal target", () => {
		const { state } = memory();
		const grant = state.grants[0];
		const project = state.projects[0];
		const alias = project?.aliases[0];
		if (!grant || !project || !alias) throw new Error("The fixture is empty");
		const actions = [
			{ action: "revoke_client", grant_id: grant.grant_id },
			{ action: "withdraw_alias", remote_key: alias.remote_key },
			{ action: "delete_project", project_id: project.project_id },
			{ action: "set_project_state", project_id: project.project_id },
		];
		for (const action of actions) {
			expect(targetFacts(state, action)).toBe(
				targetFacts(memory().state, action),
			);
			expect(targetFacts(state, action)).not.toBeNull();
		}
		const next = memory().state;
		const [nextGrant] = next.grants;
		const [nextProject] = next.projects;
		const nextAlias = nextProject?.aliases[0];
		if (!nextGrant || !nextProject || !nextAlias) throw new Error("Empty");
		nextGrant.client_name = "Renamed";
		nextProject.display_path = "github.com/example/renamed";
		nextAlias.display = "github.com/example/other";
		for (const action of actions)
			expect(targetFacts(next, action)).not.toBe(targetFacts(state, action));
		next.grants = [];
		next.projects = [];
		for (const action of actions) expect(targetFacts(next, action)).toBeNull();
		expect(targetFacts(state, { action: "set_semantic_budget" })).toBe("");
	});
});

describe("memory confirmation", () => {
	it("needs a new decision on the current target after the state moved", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/memory", {
			server,
			pollInterval: 40,
		});
		await pick(ALPHA, `Remove repository address ${ALPHA}`);
		expect(textOf(byRole("dialog"))).toContain(
			"Agents no longer find github.com/example/alpha by github.com/example/alpha.",
		);
		server.onRead("/memory", movedState());
		await poll();
		await click(
			allByRole("button", "Close", byRole("dialog"))[0] as HTMLElement,
		);
		// The new dialog names the project that the alias belongs to now.
		await pick(BETA, `Remove repository address ${ALPHA}`);
		expect(textOf(byRole("dialog"))).toContain(
			"Agents no longer find github.com/example/beta by github.com/example/alpha.",
		);
		await click(byRole("button", "Confirm: remove repository address"));
		expect(sentRevisions(server)).toEqual([9]);
	});

	it("ends the confirmation when the server says that the target left", async () => {
		const server = fakeServer();
		server.onChange("/memory/actions", () => refused("alias_gone", 404));
		await open("Projects", undefined, server);
		await pick(ALPHA, `Remove repository address ${ALPHA}`);
		await click(byRole("button", "Confirm: remove repository address"));
		expect(
			allByRole("button", "Confirm: remove repository address"),
		).toHaveLength(0);
		expect(textOf(byRole("dialog"))).toContain(
			"This repository address is no longer active. Examine the project again.",
		);
	});

	it("keeps the confirm button for a refusal that does not change the facts", async () => {
		const server = fakeServer();
		server.onChange("/memory/actions", () => refused("project_in_use", 409));
		await open("Projects", undefined, server);
		await pick(BETA, "Delete project");
		await click(byRole("button", "Confirm: delete project"));
		expect(byRole("button", "Confirm: delete project")).toBeTruthy();
	});
});

describe("memory budget form", () => {
	it.each([
		["", "4000"],
		["  ", "4000"],
		["200", ""],
		["1e2", "4000"],
		["-1", "4000"],
		["1.5", "4000"],
		["1000001", "1000001"],
	])(
		"sends nothing for the daily text %j and the monthly text %j",
		async (daily, monthly) => {
			const { server } = await open("Search by meaning");
			await type(byRole("textbox", "Searches per UTC day"), daily);
			await type(byRole("textbox", "Searches per UTC month"), monthly);
			// An empty field with the zero confirmation was a valid stop request.
			await click(byRole("checkbox", "Confirm a limit of zero"));
			await click(byRole("button", "Save limit"));
			expect(server.changes).toEqual([]);
			expect(byRole("alert").textContent).toBe(
				"Write a whole number from 0 through 1000000 in each field. An empty field is not zero.",
			);
			expect(
				allByRole("textbox").filter(
					(field) => field.getAttribute("aria-invalid") === "true",
				).length,
			).toBeGreaterThan(0);
		},
	);

	it("sends nothing when the daily budget is larger than the monthly budget", async () => {
		const { server } = await open("Search by meaning");
		await type(byRole("textbox", "Searches per UTC day"), "500");
		await type(byRole("textbox", "Searches per UTC month"), "100");
		await click(byRole("button", "Save limit"));
		expect(server.changes).toEqual([]);
		expect(byRole("alert").textContent).toBe(
			"The daily limit cannot be larger than the monthly limit.",
		);
	});

	it("reads a count from decimal digits only", () => {
		expect(parseBudgetCount("0")).toBe(0);
		expect(parseBudgetCount(" 250 ")).toBe(250);
		expect(parseBudgetCount("1000000")).toBe(1_000_000);
		for (const text of ["", " ", "1000001", "12345678", "0x10", "١٢", "1,000"])
			expect(parseBudgetCount(text), text).toBeNull();
	});
});

describe("focus on the memory screen", () => {
	it("keeps the focus on the control of an action, while it runs and after it", async () => {
		const server = fakeServer();
		const held = gate();
		server.onChange("/memory/actions", held.answer);
		await open("Projects", undefined, server);
		const button = byRole("button", `Actions: ${ALPHA}`);
		await pick(ALPHA, "Suspend project");
		expect(blocked(button)).toBe(true);
		expect(document.activeElement).toBe(button);
		const next = memory();
		next.state.owner_revision = 8;
		const [alpha] = next.state.projects;
		if (alpha) alpha.state = "suspended";
		server.onRead("/memory", next);
		held.open({ owner_revision: 8 });
		await settle();
		// The same control now holds the Resume action, and it still has the focus.
		expect(document.activeElement).toBe(button);
		expect(button.isConnected).toBe(true);
		expect(await actionsOf(ALPHA)).toContain("Resume project");
	});

	it("keeps the focus on a switch after it changes", async () => {
		const { server } = await open("Agents");
		const control = byRole("switch", "Allow Research agent to save memories");
		control.focus();
		await click(control);
		expect(server.changes).toHaveLength(1);
		expect(document.activeElement).toBe(control);
		expect(document.activeElement).not.toBe(document.body);
	});

	it("keeps the focus in the dialog after a refused confirmation", async () => {
		const server = fakeServer();
		server.onChange("/memory/actions", () => refused("project_in_use", 409));
		await open("Projects", undefined, server);
		await pick(BETA, "Delete project");
		const confirm = byRole("button", "Confirm: delete project");
		confirm.focus();
		await click(confirm);
		expect(byRole("dialog").contains(document.activeElement)).toBe(true);
		expect(document.activeElement).toBe(
			byRole("button", "Confirm: delete project"),
		);
	});
});

/** The owner revision moved to 9, and one project changed: its state, or nothing of it. */
function nextState(change?: (view: OwnerApiMemory) => void): OwnerApiMemory {
	const next = memory();
	next.state.owner_revision = 9;
	change?.(next);
	return next;
}

describe("memory row menu with the events of a real pointer and keyboard", () => {
	it.each([
		[BETA, "Delete project", "Delete the project"],
		[
			ALPHA,
			`Remove repository address ${ALPHA}`,
			"Remove the repository address",
		],
	])(
		"opens the confirmation of %s > %s, and not the memories of the row",
		async (path, action, word) => {
			const { server } = await open("Projects");
			await pointerClick(byRole("menuitem", action, await menuOf(path)));
			expect(location.pathname).toBe("/owner/memory");
			expect(nameOf(byRole("dialog"))).toContain(word);
			expect(server.changes).toEqual([]);
		},
	);

	it.each([
		[ALPHA, "Suspend project"],
		[BETA, "Resume project"],
	])("sends %s > %s one time, and stays on the list", async (path, action) => {
		const { server } = await open("Projects");
		await pointerClick(byRole("menuitem", action, await menuOf(path)));
		expect(location.pathname).toBe("/owner/memory");
		expect(server.changes).toHaveLength(1);
	});

	it("does the action for Enter on it, and stays on the list", async () => {
		await open("Projects");
		await enterKey(byRole("menuitem", "Delete project", await menuOf(BETA)));
		expect(location.pathname).toBe("/owner/memory");
		expect(byRole("dialog")).toBeTruthy();
	});

	it("opens for a pointer click and for Enter on its button, and stays on the list", async () => {
		await open("Projects");
		const button = byRole("button", `Actions: ${ALPHA}`);
		await pointerClick(button);
		expect(byRole("menu")).toBeTruthy();
		await pointerClick(button);
		expect(allByRole("menu")).toHaveLength(0);
		await enterKey(button);
		expect(byRole("menu")).toBeTruthy();
		expect(location.pathname).toBe("/owner/memory");
	});

	it("keeps each pointer, click and key event of the menu away from the row", async () => {
		await open("Projects");
		const seen: string[] = [];
		const row = rowOf(PROJECT_A);
		for (const type of [
			"pointerdown",
			"mousedown",
			"pointerup",
			"mouseup",
			"click",
			"keydown",
		])
			row.addEventListener(type, () => seen.push(type));
		const menu = await menuOf(ALPHA);
		// The padding of the menu is the menu element itself.
		await pointerClick(menu);
		await press("ArrowDown", byRole("menuitem", "Suspend project", menu));
		await pointerClick(byRole("button", `Actions: ${ALPHA}`));
		expect(seen).toEqual([]);
		expect(location.pathname).toBe("/owner/memory");
	});

	it("only closes for a click outside it, also when the click is on a row", async () => {
		await open("Projects");
		await menuOf(ALPHA);
		const cell = rowOf(PROJECT_B).querySelector("td") as HTMLElement;
		await pointerClick(cell);
		expect(allByRole("menu")).toHaveLength(0);
		expect(location.pathname).toBe("/owner/memory");
		// The next click on the row opens it.
		await pointerClick(cell);
		expect(location.pathname).toBe("/owner/memory/records");
	});

	it("does not open the row for a click on an alias of the open list or on a help text", async () => {
		await open("Projects");
		const fold = rowOf(PROJECT_A).querySelector("details") as HTMLElement;
		fold.setAttribute("open", "");
		await pointerClick(fold.querySelector("li bdi") as HTMLElement);
		await pointerClick(fold.querySelector("ul") as HTMLElement);
		await pointerClick(
			rowOf("general").querySelector("[role=tooltip]") as HTMLElement,
		);
		expect(location.pathname).toBe("/owner/memory");
	});
});

describe("memory row menu while another place changes the state", () => {
	it.each([
		[ALPHA, "Suspend project", "Resume project", 0, "suspended"],
		[BETA, "Resume project", "Suspend project", 1, "active"],
	] as const)(
		"closes the menu of %s when a poll turns %s into %s, and sends nothing",
		async (path, shown, other, at, state) => {
			const server = fakeServer();
			const { poll } = await mount("/owner/memory", {
				server,
				pollInterval: 40,
			});
			const menu = await menuOf(path);
			const item = byRole("menuitem", shown, menu);
			server.onRead(
				"/memory",
				nextState((view) => {
					const project = view.state.projects[at];
					if (project) project.state = state;
				}),
			);
			await poll();
			// The action under the pointer never becomes the opposite action.
			expect(allByRole("menuitem", other)).toHaveLength(0);
			expect(allByRole("menu")).toHaveLength(0);
			expect(document.activeElement).toBe(byRole("button", `Actions: ${path}`));
			expect(item.isConnected).toBe(false);
			expect(server.changes).toEqual([]);
			expect(await actionsOf(path)).toContain(other);
		},
	);

	it.each([
		[ALPHA, "Suspend project"],
		[BETA, "Resume project"],
	])(
		"closes the menu of %s with %s when a poll brings a new revision, so no action holds a revision that the owner did not read",
		async (path, action) => {
			const server = fakeServer();
			const { poll } = await mount("/owner/memory", {
				server,
				pollInterval: 40,
			});
			await menuOf(path);
			server.onRead("/memory", nextState());
			await poll();
			expect(allByRole("menu")).toHaveLength(0);
			expect(server.changes).toEqual([]);
			// The owner opens the menu again, and the action holds the revision of that menu.
			await pick(path, action);
			expect(sentRevisions(server)).toEqual([9]);
		},
	);

	it.each([
		[ALPHA, "Suspend project"],
		[BETA, "Resume project"],
	])(
		"sends %s > %s at the revision of the open menu, and stops at the refusal of the server",
		async (path, action) => {
			const server = fakeServer();
			server.onChange("/memory/actions", () => refused("stale_revision", 412));
			await open("Projects", undefined, server);
			const menu = await menuOf(path);
			// Another place changes the state. This screen did not read it yet.
			server.onRead("/memory", nextState());
			await click(byRole("menuitem", action, menu));
			expect(sentRevisions(server)).toEqual([7]);
			expect(mainText()).toContain(
				"The state of agent memory changed. Examine it, then try again.",
			);
			expect(allByRole("dialog")).toHaveLength(0);
		},
	);

	it("keeps the actions that the menu showed when it opened", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/memory", { server, pollInterval: 40 });
		const menu = await menuOf(ALPHA);
		// The same data arrives again. The menu stays as it is.
		await poll();
		expect(menu.isConnected).toBe(true);
		expect(
			allByRole("menuitem", undefined, menu).map((item) => nameOf(item)),
		).toEqual(["Suspend project", `Remove repository address ${ALPHA}`]);
	});

	it("moves the focus to the title when a poll removes the row of the open menu", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/memory", { server, pollInterval: 40 });
		await menuOf(ALPHA);
		server.onRead(
			"/memory",
			nextState((view) => {
				view.state.projects.shift();
			}),
		);
		await poll();
		expect(allByRole("menu")).toHaveLength(0);
		expect(document.activeElement).toBe(byRole("heading", "Memory"));
	});

	it("moves the focus to the button when a poll removes the action that had the focus, and Escape still closes a new menu", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/memory", { server, pollInterval: 40 });
		const menu = await menuOf(ALPHA);
		await press("End", document.activeElement as HTMLElement);
		expect(document.activeElement).toBe(
			byRole("menuitem", `Remove repository address ${ALPHA}`, menu),
		);
		server.onRead("/memory", movedState());
		await poll();
		const button = byRole("button", `Actions: ${ALPHA}`);
		expect(document.activeElement).toBe(button);
		await click(button);
		await press("Escape", document.activeElement as HTMLElement);
		expect(allByRole("menu")).toHaveLength(0);
		expect(document.activeElement).toBe(button);
	});
});

describe("memory confirmation that a change ended", () => {
	it("stays ended when the target gets its old facts back, until the owner closes it", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/memory", { server, pollInterval: 40 });
		await click(byRole("tab", "Agents"));
		await pick("Research agent", "Remove access of Research agent");
		expect(byRole("button", "Confirm: remove access")).toBeTruthy();
		const renamed = memory();
		const grant = renamed.state.grants[0];
		if (!grant) throw new Error("The fixture has a grant");
		grant.client_name = "Another machine";
		server.onRead("/memory", renamed);
		await poll();
		expect(allByRole("button", "Confirm: remove access")).toHaveLength(0);
		// The name changes back. The owner did not review the facts again.
		server.onRead("/memory", memory());
		await poll();
		const dialog = byRole("dialog");
		expect(allByRole("button", "Confirm: remove access")).toHaveLength(0);
		expect(textOf(dialog)).toContain(
			"Close this window, examine the current state, then decide again.",
		);
		expect(server.changes).toEqual([]);
		// A new confirmation is a new review.
		await click(allByRole("button", "Close", dialog)[0] as HTMLElement);
		await pick("Research agent", "Remove access of Research agent");
		await click(byRole("button", "Confirm: remove access"));
		expect(sentRevisions(server)).toEqual([7]);
	});
});

describe("memory search result", () => {
	it("shows only the row of general memory for its name, and no empty message", async () => {
		await open("Projects");
		await type(
			byRole("textbox", "Search by project or repository address"),
			"general",
		);
		expect(allByRole("row").map((row) => row.dataset.row)).toEqual(["general"]);
		expect(mainText()).not.toContain("No project matches this search.");
	});
});

describe("memory machines menu", () => {
	it("holds Revoke in the menu of the row, like a project row", async () => {
		await open("Agents");
		expect(allByRole("button", /^Revoke/)).toHaveLength(0);
		const button = byRole("button", "Actions: Research agent");
		expect(button.getAttribute("aria-haspopup")).toBe("menu");
		const menu = await menuOf("Research agent");
		expect(
			allByRole("menuitem", undefined, menu).map((item) => nameOf(item)),
		).toEqual(["Remove access of Research agent"]);
		await pointerClick(byRole("menuitem", undefined, menu));
		expect(
			byRole("dialog", "Remove the access of Research agent?"),
		).toBeTruthy();
	});
});

describe("memory section tabs on a phone", () => {
	it("scrolls the open section into view in the row of tabs", async () => {
		const seen: string[] = [];
		const spy = vi
			.spyOn(HTMLElement.prototype, "scrollIntoView")
			.mockImplementation(function (this: HTMLElement) {
				seen.push(this.textContent ?? "");
			});
		try {
			await mount("/owner/memory?tab=health", { width: 390 });
			expect(seen).toEqual(["Health"]);
			await click(byRole("tab", "Agents"));
			expect(seen).toEqual(["Health", "Agents"]);
		} finally {
			spy.mockRestore();
		}
	});

	it("marks each edge of the row that hides a tab, so the edge fades", async () => {
		await mount("/owner/memory", { width: 390 });
		const list = document.querySelector("[role=tablist]") as HTMLElement;
		/** Set the scroll facts of the row, then tell the row. */
		const scroll = async (left: number) => {
			Object.defineProperty(list, "scrollWidth", {
				value: 600,
				configurable: true,
			});
			Object.defineProperty(list, "clientWidth", {
				value: 358,
				configurable: true,
			});
			Object.defineProperty(list, "scrollLeft", {
				value: left,
				configurable: true,
			});
			list.dispatchEvent(new Event("scroll"));
			await settle();
		};
		await scroll(0);
		expect(list.className).toContain("is-more-end");
		expect(list.className).not.toContain("is-more-start");
		await scroll(100);
		expect(list.className).toContain("is-more-start");
		expect(list.className).toContain("is-more-end");
		await scroll(242);
		expect(list.className).toContain("is-more-start");
		expect(list.className).not.toContain("is-more-end");
	});
});

describe("row menu place", () => {
	const view = { width: 390, height: 800 };
	const size = { width: 200, height: 150 };

	it("opens below its button, with its right edge at the right edge of the button", () => {
		expect(
			placeMenu({ top: 100, bottom: 140, right: 380 }, size, view),
		).toEqual({ top: 144, left: 180 });
	});

	it("opens above its button when the room below is too small", () => {
		expect(
			placeMenu({ top: 700, bottom: 740, right: 380 }, size, view),
		).toEqual({ top: 546, left: 180 });
	});

	it("stays in the window when no side has room, and at the left edge", () => {
		expect(
			placeMenu(
				{ top: 60, bottom: 100, right: 150 },
				{ width: 200, height: 760 },
				view,
			),
		).toEqual({ top: 32, left: 8 });
	});
});
