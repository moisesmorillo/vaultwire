import { createTranslator } from "@console/i18n";
import {
	issueText,
	parseBudgetCount,
	targetFacts,
} from "@console/screens/memory";
import { memory, PROJECT_A, PROJECT_B } from "@console/test-fixtures/data";
import {
	allByRole,
	blocked,
	byRole,
	click,
	mainText,
	mount,
	nameOf,
	press,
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
import { afterEach, describe, expect, it } from "vitest";

afterEach(() => {
	document.body.innerHTML = "";
	document.documentElement.lang = "";
});

/** Mount the memory screen at one tab, with an optional change of the state. */
async function open(
	tab: "Projects" | "Machines" | "Semantic recall" | "Health",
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

/** Texts of the cells of each row. */
function rows(): string[][] {
	return allByRole("row").map((row) =>
		Array.from(row.children, (cell) => textOf(cell)),
	);
}

describe("memory screen", () => {
	it("links to the memories of each project and to general memory", async () => {
		await mount("/owner/memory");
		expect(byRole("heading", "Memory").tagName).toBe("H1");
		expect(mainText()).toContain(
			"Projects, machines and limits of agent memory.",
		);
		const part = byRole("heading", "Memories").closest(
			"section",
		) as HTMLElement;
		expect(part.textContent).toContain("Read what agents learned.");
		expect(
			allByRole("link", undefined, part).map((link) => [
				link.textContent,
				link.getAttribute("href"),
			]),
		).toEqual([
			["github.com/example/alpha", `/owner/memory/records?scope=${PROJECT_A}`],
			["github.com/example/beta", `/owner/memory/records?scope=${PROJECT_B}`],
			["General memory", "/owner/memory/records?scope=general"],
		]);
	});

	it("links to the staged import items of a project, with their count", async () => {
		await mount("/owner/memory");
		const part = byRole("heading", "Import").closest("section") as HTMLElement;
		expect(part.textContent).toContain(
			"Review staged items before publication.",
		);
		const link = byRole("link", "github.com/example/alpha (3 items)", part);
		await click(link);
		expect(location.pathname + location.search).toBe(
			`/owner/memory/import?project=${PROJECT_A}`,
		);
	});

	it("hides the import section when no item is staged", async () => {
		await open("Projects", (view) => {
			view.imports = {};
		});
		expect(allByRole("heading", "Import")).toHaveLength(0);
	});

	it("counts one staged item in the singular", async () => {
		await open("Projects", (view) => {
			view.imports = { [PROJECT_A]: 1 };
		});
		expect(byRole("link", "github.com/example/alpha (1 item)")).toBeTruthy();
	});

	it("has four sections as tabs that the arrow keys move between", async () => {
		await mount("/owner/memory");
		const tabs = allByRole("tab");
		expect(tabs.map((tab) => tab.textContent)).toEqual([
			"Projects",
			"Machines",
			"Semantic recall",
			"Health",
		]);
		expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual([
			"true",
			"false",
			"false",
			"false",
		]);
		expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1, -1]);
		expect(panel().getAttribute("aria-labelledby")).toBe(tabs[0]?.id);
		(tabs[0] as HTMLElement).focus();
		await press("ArrowRight", tabs[0] as HTMLElement);
		expect(document.activeElement).toBe(byRole("tab", "Machines"));
		expect(byRole("tab", "Machines").getAttribute("aria-selected")).toBe(
			"true",
		);
		await press("ArrowLeft", byRole("tab", "Machines"));
		await press("ArrowLeft", byRole("tab", "Projects"));
		expect(byRole("tab", "Health").getAttribute("aria-selected")).toBe("true");
	});
});

describe("memory projects", () => {
	it("lists each project with its id, state, grants and aliases", async () => {
		await open("Projects");
		expect(panel().textContent).toContain(
			"A suspended project stops all its grants.",
		);
		expect(rows().map((row) => row.slice(0, 4))).toEqual([
			[
				`github.com/example/alpha ${PROJECT_A}`,
				"active",
				"1",
				"github.com/example/alpha active Withdraw github.com/example/alpha-old withdrawn",
			],
			[`github.com/example/beta ${PROJECT_B}`, "suspended", "0", ""],
		]);
	});

	it("says when no project exists", async () => {
		await open("Projects", (view) => {
			view.state.projects = [];
		});
		expect(panel().textContent).toContain("No memory projects.");
	});

	it("suspends an active project without a confirmation, with the revision that the screen shows", async () => {
		const { server } = await open("Projects");
		const reads = server.reads.length;
		await click(byRole("button", "Suspend: github.com/example/alpha"));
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
		expect(byRole("status").textContent).toBe("The project is suspended.");
		expect(server.reads.slice(reads)).toEqual(["/memory"]);
	});

	it("resumes a suspended project", async () => {
		const { server } = await open("Projects");
		await click(byRole("button", "Resume: github.com/example/beta"));
		expect(server.changes[0]?.body).toMatchObject({
			action: {
				action: "set_project_state",
				project_id: PROJECT_B,
				state: "active",
			},
		});
		expect(byRole("status").textContent).toBe("The project is active.");
	});

	it("offers Delete only for a project without grants, and asks first", async () => {
		const { server } = await open("Projects");
		expect(
			allByRole("button", /^Delete/).map((button) => nameOf(button)),
		).toEqual(["Delete: github.com/example/beta"]);
		await click(byRole("button", "Delete: github.com/example/beta"));
		const dialog = byRole("dialog", "Delete github.com/example/beta?");
		expect(dialog.textContent).toContain(
			"Delete github.com/example/beta and its aliases. You cannot undo this action.",
		);
		expect(server.changes).toEqual([]);
		await click(byRole("button", "Confirm: delete", dialog));
		expect(server.changes[0]?.body).toEqual({
			action: {
				action: "delete_project",
				project_id: PROJECT_B,
				expected_owner_revision: 7,
			},
			confirm_zero: false,
		});
		expect(allByRole("dialog")).toHaveLength(0);
		expect(byRole("status").textContent).toBe("The project is deleted.");
	});

	it("keeps the dialog and says why a project cannot be deleted", async () => {
		const server = fakeServer();
		server.onChange("/memory/actions", () => refused("project_in_use", 409));
		await open("Projects", undefined, server);
		await click(byRole("button", "Delete: github.com/example/beta"));
		await click(byRole("button", "Confirm: delete"));
		expect(byRole("alert", undefined, byRole("dialog")).textContent).toBe(
			"The project has a live grant, an open conflict or memory records. Revoke its machines and resolve its conflicts first. A project with memory records cannot be deleted yet.",
		);
	});

	it("offers Withdraw only for an active alias, and asks first", async () => {
		const { server } = await open("Projects");
		expect(allByRole("button", /^Withdraw/)).toHaveLength(1);
		await click(byRole("button", "Withdraw github.com/example/alpha"));
		const dialog = byRole("dialog", "Withdraw github.com/example/alpha?");
		expect(dialog.textContent).toContain(
			"Withdraw github.com/example/alpha from github.com/example/alpha. Grants pinned to this alias stop.",
		);
		await click(byRole("button", "Confirm: withdraw", dialog));
		expect(server.changes[0]?.body).toEqual({
			action: {
				action: "withdraw_alias",
				remote_key: "github.com/example/alpha",
				expected_owner_revision: 7,
			},
			confirm_zero: false,
		});
		expect(byRole("status").textContent).toBe("The alias is withdrawn.");
	});

	it("sends nothing when the owner cancels a confirmation", async () => {
		const { server } = await open("Projects");
		await click(byRole("button", "Withdraw github.com/example/alpha"));
		await click(byRole("button", "Cancel"));
		expect(allByRole("dialog")).toHaveLength(0);
		expect(server.changes).toEqual([]);
	});

	it.each([
		["alias_gone", 404, "The alias is no longer active."],
		["project_gone", 404, "The project no longer exists."],
		["invalid_action", 400, "The form is not valid."],
		[
			"stale_revision",
			412,
			"The memory state changed. Review it and try again.",
		],
		["memory_state_unavailable", 404, "The memory state is not available."],
	])(
		"says why the server refused with %s, and reads the state again",
		async (code, status, text) => {
			const server = fakeServer();
			server.onChange("/memory/actions", () => refused(code, status));
			await open("Projects", undefined, server);
			const reads = server.reads.length;
			await click(byRole("button", "Suspend: github.com/example/alpha"));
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
		await click(byRole("button", "Suspend: github.com/example/alpha"));
		await click(byRole("button", "Suspend: github.com/example/alpha"));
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
		const button = byRole(
			"button",
			"Suspend: github.com/example/alpha",
		) as HTMLButtonElement;
		await click(button);
		expect(blocked(button)).toBe(true);
		await click(button);
		await click(byRole("button", "Resume: github.com/example/beta"));
		expect(server.changes).toHaveLength(1);
		held.open({ owner_revision: 8 });
		await settle();
	});

	it("says that the result is unknown when no answer arrived", async () => {
		const server = fakeServer();
		server.onChange("/memory/actions", () => failed({ kind: "offline" }));
		await open("Projects", undefined, server);
		await click(byRole("button", "Suspend: github.com/example/alpha"));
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
		await click(byRole("button", "Suspend: github.com/example/alpha"));
		expect(byRole("alert").textContent).toBe(
			"You are offline. Nothing changed. Try again.",
		);
	});
});

describe("memory machines", () => {
	it("lists each live grant with its client, role, project and last use", async () => {
		await open("Machines");
		expect(panel().textContent).toContain(
			"Each row is one live memory grant. Revoke a machine that you no longer use.",
		);
		expect(rows().map((row) => row.slice(0, 4))).toEqual([
			[
				"Research agent client-agent",
				"adapter",
				`github.com/example/alpha ${PROJECT_A}`,
				"2026-01-15 11:50 UTC Created 2026-01-14 12:00 UTC",
			],
			// A client without a name shows its id. A grant without a project says so.
			[
				"client-importer client-importer",
				"importer",
				"No project",
				"Never Created 2026-01-15 11:00 UTC",
			],
		]);
	});

	it("says when no machine is enrolled", async () => {
		await open("Machines", (view) => {
			view.state.grants = [];
		});
		expect(panel().textContent).toContain("No enrolled machines.");
	});

	it("shows capture and recall as switches with their state", async () => {
		await open("Machines");
		expect(
			allByRole("switch").map((control) => [
				nameOf(control),
				control.getAttribute("aria-checked"),
			]),
		).toEqual([
			["Capture for Research agent", "true"],
			["Recall for Research agent", "false"],
			["Capture for client-importer", "true"],
			["Recall for client-importer", "true"],
		]);
	});

	it("changes one switch and always sends both values", async () => {
		const { server } = await open("Machines");
		await click(byRole("switch", "Recall for Research agent"));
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
		expect(byRole("status").textContent).toBe("The switch changed.");
		await click(byRole("switch", "Capture for client-importer"));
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
		await open("Machines", undefined, server);
		await click(byRole("switch", "Capture for Research agent"));
		expect(byRole("alert").textContent).toBe("The grant is no longer live.");
	});

	it("asks before it revokes a client and says that vault grants stop too", async () => {
		const { server } = await open("Machines");
		await click(byRole("button", "Revoke client Research agent"));
		const dialog = byRole("dialog", "Revoke Research agent?");
		expect(dialog.textContent).toContain(
			"Revoke Research agent. Every grant of this client stops, its vault grants included.",
		);
		await click(byRole("button", "Confirm: revoke client", dialog));
		expect(server.changes[0]?.body).toEqual({
			action: {
				action: "revoke_client",
				grant_id: "memory-grant-1",
				expected_owner_revision: 7,
			},
			confirm_zero: false,
		});
		expect(byRole("status").textContent).toBe("The client is revoked.");
	});
});

describe("memory semantic recall", () => {
	it("shows the budget, who set it and its use", async () => {
		await open("Semantic recall");
		expect(panel().textContent).toContain(
			"The budget is a safety cap. Past the cap, recall uses text only.",
		);
		expect(panel().textContent).toContain(
			"Budget set by the owner: 200 recalls per day, 4000 per month.",
		);
		expect(panel().textContent).toContain(
			"Semantic use: 12 recalls today, 340 this month, 5 held in reserve.",
		);
		expect(
			(byRole("textbox", "Recalls per UTC day") as HTMLInputElement).value,
		).toBe("200");
		expect(
			(byRole("textbox", "Recalls per UTC month") as HTMLInputElement).value,
		).toBe("4000");
	});

	it("says when the budget is the default, when recall is off and when use is not counted", async () => {
		await open("Semantic recall", (view) => {
			view.budget_source = "default";
			view.state.budget = { daily_recalls: 0, monthly_recalls: 100 };
			view.issues.budget_use = null;
		});
		expect(panel().textContent).toContain(
			"Default budget: 0 recalls per day, 100 per month. Semantic recall is off.",
		);
		expect(panel().textContent).toContain("Semantic use: not counted yet.");
	});

	it("saves a new budget", async () => {
		const { server } = await open("Semantic recall");
		await type(byRole("textbox", "Recalls per UTC day"), "50");
		await type(byRole("textbox", "Recalls per UTC month"), "900");
		await click(byRole("button", "Save budget"));
		expect(server.changes[0]?.body).toEqual({
			action: {
				action: "set_semantic_budget",
				budget: { daily_recalls: 50, monthly_recalls: 900 },
				expected_owner_revision: 7,
			},
			confirm_zero: false,
		});
		expect(byRole("status").textContent).toBe("The budget is saved.");
	});

	it("sends the confirmation of a zero budget only when the owner checks it", async () => {
		const { server } = await open("Semantic recall");
		await type(byRole("textbox", "Recalls per UTC day"), "0");
		await click(byRole("checkbox", "Confirm a zero budget"));
		await click(byRole("button", "Save budget"));
		expect(server.changes[0]?.body).toMatchObject({
			action: { budget: { daily_recalls: 0, monthly_recalls: 4000 } },
			confirm_zero: true,
		});
	});

	it.each([
		[
			"invalid_budget",
			"Write whole numbers from 0 through 1000000. The daily budget cannot exceed the monthly budget.",
		],
		[
			"confirm_zero_required",
			"Confirm the zero budget. Zero stops semantic recall and indexing.",
		],
	])(
		"keeps the form and says why the server refused with %s",
		async (code, text) => {
			const server = fakeServer();
			server.onChange("/memory/actions", () => refused(code, 400));
			await open("Semantic recall", undefined, server);
			await type(byRole("textbox", "Recalls per UTC day"), "0");
			await click(byRole("button", "Save budget"));
			expect(byRole("alert").textContent).toBe(text);
			expect(
				(byRole("textbox", "Recalls per UTC day") as HTMLInputElement).value,
			).toBe("0");
		},
	);
});

describe("memory health", () => {
	it("lists each open issue with its sentence and first-seen time", async () => {
		await open("Health");
		const part = byRole("heading", "Issues").closest("section") as HTMLElement;
		expect(part.textContent).toContain(
			"The server closes an issue when a later check or capture passes.",
		);
		expect(
			Array.from(byRole("list", undefined, part).children, (item) =>
				textOf(item),
			),
		).toEqual([
			"Replacements stopped for github.com/example/alpha: the project archive is full. First seen 2026-01-15 10:00 UTC",
			"A memory note does not parse: Agents/Memory/general/broken.md. First seen 2026-01-15 11:00 UTC",
		]);
	});

	it("lists each open conflict and marks one as resolved", async () => {
		const { server } = await open("Health");
		const part = byRole("heading", "Conflicts").closest(
			"section",
		) as HTMLElement;
		expect(part.textContent).toContain(
			"A conflict note holds a replacement that arrived after its target changed. Both versions stay in the vault. Compare them in Obsidian, then mark the conflict as resolved.",
		);
		expect(part.textContent).toContain(
			"github.com/example/alpha, opened 2026-01-15 11:30 UTC",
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
		expect(byRole("status").textContent).toBe("The conflict is resolved.");
	});

	it("says when the conflict is no longer open", async () => {
		const server = fakeServer();
		server.onChange("/memory/actions", () => refused("conflict_gone", 404));
		await open("Health", undefined, server);
		await click(byRole("button", /^Mark /));
		expect(byRole("alert").textContent).toBe("The conflict is no longer open.");
	});

	it("lists the quarantine files and says when more exist", async () => {
		await open("Health");
		const part = byRole("heading", "Quarantine").closest(
			"section",
		) as HTMLElement;
		expect(part.textContent).toContain("Recall never reads these files.");
		expect(part.textContent).toContain("Agents/Memory/quarantine/old.md");
		expect(part.textContent).toContain("More files exist.");
	});

	it("says when no issue, conflict or quarantine file exists", async () => {
		await open("Health", (view) => {
			view.issues.issues = [];
			view.conflicts = [];
			view.quarantine = { paths: [], more: false };
		});
		expect(panel().textContent).toContain("No open memory issues.");
		expect(panel().textContent).toContain("No open conflicts.");
		expect(panel().textContent).toContain("No files in quarantine.");
		expect(panel().textContent).not.toContain("More files exist.");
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
			"Capture stopped for github.com/example/alpha: the vault database is full.",
		],
		[
			"vault_files",
			"Capture stopped for github.com/example/alpha: the vault is at its file limit.",
		],
		[
			"pilot_files",
			"Capture stopped for github.com/example/alpha: the memory folder is at its file limit.",
		],
		[
			"active_entries",
			"Capture stopped for github.com/example/alpha: the project is at its active entry limit.",
		],
		[
			"archive",
			"Replacements stopped for github.com/example/alpha: the project archive is full.",
		],
		[
			"conflicts",
			"Replacements stopped for github.com/example/alpha: the project has too many open conflicts. Resolve a conflict first. It clears after the next replacement passes.",
		],
		[
			"reconcile",
			"Capture stopped for github.com/example/alpha: the database has no room for a repair pass.",
		],
		[
			"new_limit",
			"Capture stopped for github.com/example/alpha at the limit new_limit.",
		],
		[
			"limit",
			"Capture stopped for github.com/example/alpha at the limit limit.",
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
			"Capture stopped for unknown-project: the vault database is full.",
		);
	});

	it.each([
		["oversized", "A memory note is too large to read: note.md."],
		["invalid", "A memory note does not parse: note.md."],
		[
			"mismatch",
			"A memory note has authority fields that differ from the ledger, so recall skips it: note.md.",
		],
		[
			"misnamed",
			"A memory note has a file name that does not match its memory ID: note.md.",
		],
		[
			"duplicate",
			"A memory note repeats another current fact, so recall skips it: note.md.",
		],
		[
			"unbound",
			"A file in a memory folder is not bound to a memory record: note.md.",
		],
		[
			"inactive",
			"A file is at the path of a retired, superseded or withdrawn memory record: note.md.",
		],
		[
			"index_debt",
			"A memory record waits for semantic indexing, so recall finds it by text only: note.md.",
		],
		["projection_error", "Memory could not process a change to note.md."],
		[
			"configuration",
			"The server is not configured for semantic memory (note.md).",
		],
		[
			"issue_overflow",
			"More issues are open than the server records. Fix the listed issues first.",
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

/** Each confirmation of the memory screen: its tab, its opener, its confirm button and its action. */
const CONFIRMATIONS = [
	[
		"Projects",
		"Withdraw github.com/example/alpha",
		"Confirm: withdraw",
		"withdraw_alias",
	],
	[
		"Projects",
		"Delete: github.com/example/beta",
		"Confirm: delete",
		"delete_project",
	],
	[
		"Machines",
		"Revoke client Research agent",
		"Confirm: revoke client",
		"revoke_client",
	],
] as const;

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
			await click(byRole("button", opener));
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
				"The memory state changed. Review it and try again.",
			);
			expect(textOf(dialog)).toContain(
				"The memory state changed after this confirmation opened, so the console sent nothing new.",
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
			await click(byRole("button", opener));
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
			await click(byRole("button", opener));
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
		await click(byRole("tab", "Machines"));
		await click(byRole("button", "Revoke client Research agent"));
		expect(byRole("button", "Confirm: revoke client")).toBeTruthy();
		// A rename of a client does not move the owner revision.
		const renamed = memory();
		const grant = renamed.state.grants[0];
		if (!grant) throw new Error("The fixture has a grant");
		grant.client_name = "Another machine";
		server.onRead("/memory", renamed);
		await poll();
		const dialog = byRole("dialog");
		expect(textOf(dialog)).toContain("Research agent");
		expect(allByRole("button", "Confirm: revoke client")).toHaveLength(0);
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
		await click(byRole("tab", "Machines"));
		await click(byRole("button", "Revoke client Research agent"));
		const confirm = byRole("button", "Confirm: revoke client");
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
		await click(byRole("button", "Withdraw github.com/example/alpha"));
		expect(textOf(byRole("dialog"))).toContain(
			"Withdraw github.com/example/alpha from github.com/example/alpha.",
		);
		server.onRead("/memory", movedState());
		await poll();
		await click(
			allByRole("button", "Close", byRole("dialog"))[0] as HTMLElement,
		);
		// The new dialog names the project that the alias belongs to now.
		await click(byRole("button", "Withdraw github.com/example/alpha"));
		expect(textOf(byRole("dialog"))).toContain(
			"Withdraw github.com/example/alpha from github.com/example/beta.",
		);
		await click(byRole("button", "Confirm: withdraw"));
		expect(sentRevisions(server)).toEqual([9]);
	});

	it("ends the confirmation when the server says that the target left", async () => {
		const server = fakeServer();
		server.onChange("/memory/actions", () => refused("alias_gone", 404));
		await open("Projects", undefined, server);
		await click(byRole("button", "Withdraw github.com/example/alpha"));
		await click(byRole("button", "Confirm: withdraw"));
		expect(allByRole("button", "Confirm: withdraw")).toHaveLength(0);
		expect(textOf(byRole("dialog"))).toContain(
			"The alias is no longer active.",
		);
	});

	it("keeps the confirm button for a refusal that does not change the facts", async () => {
		const server = fakeServer();
		server.onChange("/memory/actions", () => refused("project_in_use", 409));
		await open("Projects", undefined, server);
		await click(byRole("button", "Delete: github.com/example/beta"));
		await click(byRole("button", "Confirm: delete"));
		expect(byRole("button", "Confirm: delete")).toBeTruthy();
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
			const { server } = await open("Semantic recall");
			await type(byRole("textbox", "Recalls per UTC day"), daily);
			await type(byRole("textbox", "Recalls per UTC month"), monthly);
			// An empty field with the zero confirmation was a valid stop request.
			await click(byRole("checkbox", "Confirm a zero budget"));
			await click(byRole("button", "Save budget"));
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
		const { server } = await open("Semantic recall");
		await type(byRole("textbox", "Recalls per UTC day"), "500");
		await type(byRole("textbox", "Recalls per UTC month"), "100");
		await click(byRole("button", "Save budget"));
		expect(server.changes).toEqual([]);
		expect(byRole("alert").textContent).toBe(
			"The daily budget cannot exceed the monthly budget.",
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
		const suspend = byRole("button", "Suspend: github.com/example/alpha");
		suspend.focus();
		await click(suspend);
		expect(blocked(suspend)).toBe(true);
		expect(document.activeElement).toBe(suspend);
		const next = memory();
		next.state.owner_revision = 8;
		const [alpha] = next.state.projects;
		if (alpha) alpha.state = "suspended";
		server.onRead("/memory", next);
		held.open({ owner_revision: 8 });
		await settle();
		// The same control is now the Resume button, and it still has the focus.
		expect(document.activeElement).toBe(
			byRole("button", "Resume: github.com/example/alpha"),
		);
	});

	it("keeps the focus on a switch after it changes", async () => {
		const { server } = await open("Machines");
		const control = byRole("switch", "Capture for Research agent");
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
		await click(byRole("button", "Delete: github.com/example/beta"));
		const confirm = byRole("button", "Confirm: delete");
		confirm.focus();
		await click(confirm);
		expect(byRole("dialog").contains(document.activeElement)).toBe(true);
		expect(document.activeElement).toBe(byRole("button", "Confirm: delete"));
	});
});
