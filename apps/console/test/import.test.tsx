import { EPOCH, importView, PROJECT_A } from "@console/test-fixtures/data";
import {
	allByRole,
	blocked,
	byRole,
	choose,
	click,
	mainText,
	mount,
	settle,
	textOf,
} from "@console/test-fixtures/mount";
import {
	type FakeServer,
	failed,
	fakeServer,
	gate,
	refused,
} from "@console/test-fixtures/server";
import type { OwnerApiMemoryImport } from "@vaultwire/protocol";
import { afterEach, describe, expect, it } from "vitest";

afterEach(() => {
	document.body.innerHTML = "";
	document.documentElement.lang = "";
});

/** URL of the import screen of the first project. */
const PATH = `/owner/memory/import?project=${PROJECT_A}`;

/** Binding digest that the fake preview gives. */
const BINDING = "9".repeat(64);

/** Effect that the fake preview gives for each destination. */
const EFFECTS = {
	project: "published_project",
	general: "published_general",
	discard: "discarded",
} as const;

/** A fake server whose preview answers with the selected items and their effects. */
function previewServer(): FakeServer {
	const server = fakeServer();
	server.onChange("/memory/import/preview", (body) => {
		const sent = (
			body as { items: { id: string; destination: keyof typeof EFFECTS }[] }
		).items;
		const view = importView();
		return {
			...view,
			more: 0,
			binding: BINDING,
			items: sent.map((choice) => ({
				...(view.items.find((item) => item.id === choice.id) ?? view.items[0]),
				choice: {
					destination: choice.destination,
					effect: EFFECTS[choice.destination],
				},
			})),
		};
	});
	server.onChange("/memory/import/publish", {
		counts: {
			published_project: 1,
			published_general: 0,
			duplicate: 0,
			retired: 0,
			discarded: 0,
		},
	});
	return server;
}

/** Mount the import screen, with an optional change of the list. */
async function open(
	server: FakeServer = previewServer(),
	change?: (view: OwnerApiMemoryImport) => void,
) {
	if (change) {
		const view = importView();
		change(view);
		server.onRead("/memory/import", view);
	}
	return mount(PATH, { server });
}

/** Select the items at these positions and open the preview. */
async function preview(...positions: number[]): Promise<void> {
	const boxes = allByRole("checkbox");
	for (const position of positions) await click(boxes[position] as HTMLElement);
	await click(byRole("button", "Preview import"));
}

/** Texts of the listed items. */
function items(): string[] {
	return Array.from(document.querySelectorAll(".vw-records > li"), (item) =>
		textOf(item),
	);
}

describe("memory import screen", () => {
	it("reads the staged items of the project in the URL", async () => {
		const { server } = await open();
		expect(server.reads).toContain(`/memory/import?project=${PROJECT_A}`);
		expect(byRole("heading", "Import").tagName).toBe("H1");
		expect(mainText()).toContain("github.com/example/alpha");
		expect(mainText()).toContain("4 more imported items.");
	});

	it("shows each item with its text, origin, hint, client and expiry", async () => {
		await open();
		expect(items()).toEqual([
			"When a commit message is written Use Conventional Commits. Convention · From: notes.md · The agent suggests: Project · Client: client-importer · Expires: 2026-01-16 12:00 Destination Project General memory Discard",
			"When a language is selected Write the repository in English. Decision · From: notes.md · The agent suggests: General memory · Client: client-importer · Expires: 2026-01-16 12:00 Destination Project General memory Discard",
		]);
	});

	it("selects the destination of each item from the hint of the agent", async () => {
		await open();
		expect(
			allByRole("combobox").map(
				(select) => (select as HTMLSelectElement).value,
			),
		).toEqual(["project", "general"]);
		expect(
			byRole("combobox", "Destination of: When a language is selected"),
		).toBeTruthy();
	});

	it("shows staged text as text, never as markup", async () => {
		await open(previewServer(), (view) => {
			const first = view.items[0];
			if (!first) return;
			first.condition = "<img src=x onerror=alert(1)>";
			first.learning = "<script>alert(2)</script>";
			first.origin = "<a href='https://example.test'>origin</a>";
		});
		const item = document.querySelector(".vw-records > li") as HTMLElement;
		expect(item.querySelector("img,script,a")).toBe(null);
		expect(item.textContent).toContain("<img src=x onerror=alert(1)>");
	});

	it("says when no item is staged, and hides the count of more items at zero", async () => {
		await open(previewServer(), (view) => {
			view.items = [];
			view.more = 0;
		});
		expect(mainText()).toContain("No imported items.");
		expect(mainText()).not.toContain("more pending");
		expect(allByRole("button", "Preview import")).toHaveLength(0);
	});

	it("counts the selection and needs one item for a preview", async () => {
		await open();
		const button = byRole("button", "Preview import") as HTMLButtonElement;
		expect(blocked(button)).toBe(true);
		expect(mainText()).toContain("0 items selected");
		await click(allByRole("checkbox")[0] as HTMLElement);
		expect(mainText()).toContain("1 item selected");
		expect(blocked(button)).toBe(false);
	});

	it("previews the selection with the destination that the owner selected", async () => {
		const { server } = await open();
		await choose(allByRole("combobox")[0] as HTMLElement, "discard");
		await preview(0, 1);
		expect(server.changes).toEqual([
			{
				path: "/memory/import/preview",
				body: {
					project: PROJECT_A,
					epoch: EPOCH,
					items: [
						{ id: "d".repeat(32), destination: "discard" },
						{ id: "f".repeat(32), destination: "general" },
					],
				},
			},
		]);
		const heading = byRole("heading", "Preview import");
		expect(heading.tagName).toBe("H1");
		// The preview replaces the list, so its heading takes the focus.
		expect(document.activeElement).toBe(heading);
		expect(items()).toEqual([
			"When a commit message is written Use Conventional Commits. Convention · From: notes.md · The agent suggests: Project · Client: client-importer · Expires: 2026-01-16 12:00 Discard : The item is deleted. It does not become a memory.",
			"When a language is selected Write the repository in English. Decision · From: notes.md · The agent suggests: General memory · Client: client-importer · Expires: 2026-01-16 12:00 General memory : The item becomes a general memory, for all projects.",
		]);
	});

	it.each([
		["published_project", "The item becomes a memory of the project."],
		[
			"published_general",
			"The item becomes a general memory, for all projects.",
		],
		["discarded", "The item is deleted. It does not become a memory."],
		[
			"duplicate",
			"Already a memory. The item is not published again. It only leaves this list.",
		],
		[
			"retired",
			"This memory was in use before and is not now. The item is not published. It only leaves this list.",
		],
	])("says the effect %s of a previewed item", async (effect, text) => {
		const server = previewServer();
		server.onChange("/memory/import/preview", {
			...importView(),
			binding: BINDING,
			items: [
				{
					...importView().items[0],
					choice: { destination: "project", effect },
				},
			],
		});
		await open(server);
		await preview(0);
		expect(items()[0]).toContain(`Project : ${text}`);
	});

	it("publishes the preview with its binding and says the five counts", async () => {
		const { server } = await open();
		await preview(0);
		expect(allByRole("checkbox")).toHaveLength(0);
		const reads = server.reads.length;
		await click(byRole("button", "Confirm import"));
		expect(server.changes[1]).toEqual({
			path: "/memory/import/publish",
			body: {
				project: PROJECT_A,
				epoch: EPOCH,
				items: [{ id: "d".repeat(32), destination: "project" }],
				binding: BINDING,
			},
		});
		expect(allByRole("status").map((status) => status.textContent)).toContain(
			"Published 1 to the project and 0 to general memory. 0 were already memories, 0 were no longer in use and 0 were discarded.",
		);
		expect(byRole("heading", "Import")).toBeTruthy();
		expect(server.reads.slice(reads)).toEqual([
			`/memory/import?project=${PROJECT_A}`,
		]);
	});

	it("needs a separate approval for general memory and sends it", async () => {
		const { server } = await open();
		await preview(1);
		const approval = byRole(
			"checkbox",
			"I approve the publication to general memory. Agents with permission to read memories find these memories in each project.",
		) as HTMLInputElement;
		expect(approval.required).toBe(true);
		expect(approval.checked).toBe(false);
		await click(approval);
		await click(byRole("button", "Confirm import"));
		expect(server.changes[1]?.body).toMatchObject({
			binding: BINDING,
			confirm_general: true,
		});
	});

	it("returns to the selection without a change", async () => {
		const { server } = await open();
		await preview(0);
		await click(byRole("button", "Change the selection"));
		expect(byRole("heading", "Import")).toBeTruthy();
		expect(server.changes).toHaveLength(1);
		expect(mainText()).toContain("1 item selected");
	});

	it.each([
		[
			"import_invalid",
			400,
			{},
			"Select 1 to 25 items. To publish to general memory, also select its approval.",
		],
		[
			"import_suspended",
			409,
			{},
			"The project is suspended. Nothing changed. Resume the project in Memory, then try again.",
		],
		[
			"import_changed",
			412,
			{},
			"The selection changed, expired or was already processed. Examine the current list.",
		],
		[
			"import_capacity",
			507,
			{ limit: "active_entries" },
			"The import stopped: the project is at its limit of memories. Nothing changed. Delete memories that you do not need, or select fewer items.",
		],
	])(
		"returns to the current list and says why the publication was refused with %s",
		async (code, status, extra, text) => {
			const server = previewServer();
			server.onChange("/memory/import/publish", () =>
				refused(code, status, extra),
			);
			await open(server);
			await preview(0);
			const reads = server.reads.length;
			await click(byRole("button", "Confirm import"));
			expect(byRole("alert").textContent).toBe(text);
			expect(byRole("heading", "Import")).toBeTruthy();
			expect(server.reads.length).toBe(reads + 1);
		},
	);

	it("does not say that nothing changed after a refused state of a publication", async () => {
		const server = previewServer();
		// The publication ran. The browser sent it again, and the server refused the used state.
		server.onChange("/memory/import/publish", () =>
			refused("import_form_used", 403),
		);
		await open(server);
		await preview(0);
		await click(byRole("button", "Confirm import"));
		expect(server.changes.map((change) => change.path)).toEqual([
			"/memory/import/preview",
			"/memory/import/publish",
		]);
		expect(byRole("alert").textContent).toContain(
			"The change is possibly complete.",
		);
	});

	it("says why the preview was refused and reads the list again", async () => {
		const server = previewServer();
		server.onChange("/memory/import/preview", () =>
			refused("import_changed", 412),
		);
		await open(server);
		await click(allByRole("checkbox")[0] as HTMLElement);
		const reads = server.reads.length;
		await click(byRole("button", "Preview import"));
		expect(byRole("alert").textContent).toContain("The selection changed");
		expect(byRole("heading", "Import")).toBeTruthy();
		expect(server.reads.length).toBe(reads + 1);
	});

	it("keeps the preview and says that the result is unknown when no answer arrived", async () => {
		const server = previewServer();
		server.onChange("/memory/import/publish", () =>
			failed({ kind: "offline" }),
		);
		await open(server);
		await preview(0);
		const reads = server.reads.length;
		await click(byRole("button", "Confirm import"));
		const alert = byRole("alert").textContent;
		expect(alert).toContain(
			"The console did not get the result of this change. The change is possibly complete.",
		);
		expect(alert).not.toContain("Nothing changed");
		expect(byRole("heading", "Preview import")).toBeTruthy();
		// The list behind the preview is newer than the change.
		expect(server.reads.length).toBe(reads + 1);
	});

	it("shows a running publication and sends one request for two clicks", async () => {
		const server = previewServer();
		const held = gate();
		server.onChange("/memory/import/publish", held.answer);
		await open(server);
		await preview(0);
		const button = byRole("button", "Confirm import") as HTMLButtonElement;
		await click(button);
		expect(blocked(button)).toBe(true);
		expect(button.textContent).toBe("Working…");
		await click(button);
		expect(
			server.changes.filter(
				(change) => change.path === "/memory/import/publish",
			),
		).toHaveLength(1);
		held.open({
			counts: {
				published_project: 1,
				published_general: 0,
				duplicate: 0,
				retired: 0,
				discarded: 0,
			},
		});
		await settle();
		expect(byRole("heading", "Import")).toBeTruthy();
	});

	it("limits a selection to 25 items", async () => {
		await open(previewServer(), (view) => {
			const first = view.items[0];
			if (!first) return;
			view.items = Array.from({ length: 26 }, (_, index) => ({
				...first,
				id: index.toString(16).padStart(32, "0"),
			}));
		});
		for (const box of allByRole("checkbox")) await click(box);
		expect(mainText()).toContain("26 items selected");
		expect(blocked(byRole("button", "Preview import"))).toBe(true);
	});

	it("ends the preview when a poll shows that a previewed item left, and publishes nothing", async () => {
		const server = previewServer();
		const { poll } = await mount(PATH, { server, pollInterval: 40 });
		await preview(0, 1);
		expect(byRole("button", "Confirm import")).toBeTruthy();
		// Another tab published or discarded the first item.
		const next = importView();
		next.items.shift();
		server.onRead("/memory/import", next);
		await poll();
		expect(allByRole("button", "Confirm import")).toHaveLength(0);
		expect(mainText()).toContain(
			"The items changed after this preview opened. Go back to the list, examine it, then select again.",
		);
		expect(
			server.changes.filter(
				(change) => change.path === "/memory/import/publish",
			),
		).toEqual([]);
	});

	it("keeps the preview while a poll brings the same items", async () => {
		const server = previewServer();
		const { poll } = await mount(PATH, { server, pollInterval: 40 });
		await preview(0);
		await poll();
		expect(byRole("button", "Confirm import")).toBeTruthy();
	});

	it.each([
		["at the first read", false],
		["at a later read", true],
	])(
		"says that the project is suspended %s, with a link to Memory",
		async (_name, later) => {
			const server = previewServer();
			const refuse = () =>
				server.onRead("/memory/import", () => refused("import_suspended", 409));
			if (!later) refuse();
			const { poll } = await mount(PATH, { server, pollInterval: 40 });
			if (later) {
				refuse();
				await poll();
			}
			const alert = byRole("alert");
			expect(textOf(alert)).toContain("The project is suspended");
			expect(textOf(alert)).toContain(
				"The project is suspended. Nothing changed. Resume the project in Memory, then try again.",
			);
			// A suspended project is a state of the service, not a load failure.
			expect(textOf(alert)).not.toContain("did not load");
			expect(mainText()).not.toContain("Showing data from");
			expect(
				byRole("link", "Open Memory to resume the project").getAttribute(
					"href",
				),
			).toBe("/owner/memory");
			// The old list gives no action on a suspended project.
			expect(allByRole("checkbox")).toHaveLength(0);
			expect(allByRole("button", "Preview import")).toHaveLength(0);
		},
	);

	it("shows each text in Spanish", async () => {
		document.documentElement.lang = "es";
		await open();
		expect(byRole("heading", "Importación")).toBeTruthy();
	});
});
