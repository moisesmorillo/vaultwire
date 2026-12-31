import { APP_CSS } from "@console/app.css";
import { EPOCH, PROJECT_A, records } from "@console/test-fixtures/data";
import {
	allByRole,
	blocked,
	byRole,
	cellText,
	click,
	mainText,
	mount,
	press,
	rowOf,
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
import type { OwnerApiMemoryRecords } from "@vaultwire/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	document.body.innerHTML = "";
	document.documentElement.lang = "";
});

/** URL of the records of the first project. */
const PATH = `/owner/memory/records?scope=${PROJECT_A}`;

/** Mount the records screen, with an optional change of the list. */
async function open(
	change?: (view: OwnerApiMemoryRecords) => void,
	server: FakeServer = fakeServer(),
) {
	if (change) {
		const view = records();
		change(view);
		server.onRead("/memory/records", view);
	}
	return mount(PATH, { server });
}

/** A fake server whose preview answers with the selected records. */
function previewServer(): FakeServer {
	const server = fakeServer();
	server.onChange("/memory/records/preview", (body) => {
		const ids = (body as { items: { memory_id: string }[] }).items.map(
			(item) => item.memory_id,
		);
		const view = records();
		return {
			...view,
			records: view.records.filter((record) => ids.includes(record.memory_id)),
		};
	});
	server.onChange("/memory/records/delete", (body) => ({
		deleted: (body as { items: unknown[] }).items.length,
	}));
	return server;
}

/** Memory id of the first record of the fixture. */
const FIRST = "1".repeat(32);

/** Open the detail of one record with a click on its row, and give the detail window. */
async function detail(id: string): Promise<HTMLElement> {
	await click(rowOf(id).lastElementChild as HTMLElement);
	return byRole("dialog");
}

/** Select the records at these positions and open the preview. */
async function preview(...positions: number[]): Promise<HTMLElement> {
	const boxes = allByRole("checkbox");
	for (const position of positions) await click(boxes[position] as HTMLElement);
	await click(byRole("button", "Preview the deletion"));
	return byRole("dialog");
}

describe("memory records screen", () => {
	it("reads the records of the scope in the URL", async () => {
		const { server } = await open();
		expect(server.reads).toContain(`/memory/records?scope=${PROJECT_A}`);
		expect(byRole("heading", "Memories").tagName).toBe("H1");
		expect(mainText()).toContain(
			"github.com/example/alpha: 3 memories, newest first.",
		);
		expect(mainText()).toContain("This text is what an agent reads.");
		await click(
			byRole(
				"link",
				"Memory",
				document.getElementById("vw-main") as HTMLElement,
			),
		);
		expect(location.pathname).toBe("/owner/memory");
	});

	it("shows each record with its condition, learning, kind, time and writer", async () => {
		await open();
		expect(
			Array.from(document.querySelectorAll("thead th"), (cell) => textOf(cell)),
		).toEqual(["Memory", "Kind", "Learned", "Last saved by"]);
		expect(
			allByRole("row").map((row) =>
				Array.from(row.children, (cell) => cellText(cell)),
			),
		).toEqual([
			[
				"When the task is one Do the one thing, because it works.",
				"Decision",
				"2026-01-15 12:00",
				"client-agent",
			],
			[
				"When the task is two Do the two thing, because it works.",
				"Decision",
				"2026-01-15 11:00",
				"client-agent",
			],
			[
				"When the task is three Do the three thing, because it works.",
				"Decision",
				"2026-01-15 10:00",
				"client-agent",
			],
		]);
		// Each cell names its column for assistive technology, also on a phone.
		expect(textOf(rowOf(FIRST))).toContain("Last saved by: client-agent");
		// Each row has one real link to its detail and one named selection control.
		expect(byRole("link", undefined, rowOf(FIRST)).getAttribute("href")).toBe(
			`${PATH}&record=${FIRST}`,
		);
		expect(
			byRole("checkbox", "Select: When the task is one", rowOf(FIRST)),
		).toBeTruthy();
	});

	it("shows stored text as text, never as markup or as a link", async () => {
		await open((view) => {
			const first = view.records[0];
			if (!first) return;
			first.condition = '<img src=x onerror="alert(1)"> https://example.test';
			first.learning = "<b>bold</b> <script>alert(2)</script>";
			first.writer = "<i>writer</i>";
		});
		for (const item of [rowOf(FIRST), await detail(FIRST)]) {
			expect(item.querySelector("img,script,i,b,bdi *")).toBe(null);
			// The only link is the link of the row to its detail.
			expect(
				Array.from(item.querySelectorAll("a"), (link) =>
					link.getAttribute("href"),
				).filter((href) => href !== `${PATH}&record=${FIRST}`),
			).toEqual([]);
			expect(item.textContent).toContain('<img src=x onerror="alert(1)">');
			expect(item.textContent).toContain(
				"<b>bold</b> <script>alert(2)</script>",
			);
			expect(item.textContent).toContain("<i>writer</i>");
			// Text of an agent cannot change the direction of the text around it.
			expect(item.querySelectorAll("bdi").length).toBeGreaterThanOrEqual(3);
		}
	});

	it("counts one memory in the singular and says when the list is empty", async () => {
		await open((view) => {
			view.records = view.records.slice(0, 1);
		});
		expect(mainText()).toContain(
			"github.com/example/alpha: 1 memory, newest first.",
		);
		await open((view) => {
			view.records = [];
		});
		expect(mainText()).toContain("No memories.");
		expect(allByRole("button", "Preview the deletion")).toHaveLength(0);
	});

	it("says that a suspended project gives no memories and offers no selection", async () => {
		await open((view) => {
			view.suspended = true;
		});
		expect(allByRole("status").map((status) => status.textContent)).toContain(
			"This project is suspended, so agents get none of these memories. Resume the project to delete memories.",
		);
		expect(allByRole("checkbox")).toHaveLength(0);
		expect(allByRole("button", "Preview the deletion")).toHaveLength(0);
		expect(allByRole("row")).toHaveLength(3);
		// The detail of a record still opens, and it offers no selection.
		const dialog = await detail(FIRST);
		expect(dialog.textContent).toContain("Do the one thing, because it works.");
		expect(allByRole("button", "Select for deletion")).toHaveLength(0);
	});

	it("says when the list is not complete and when recall skips records", async () => {
		await open((view) => {
			view.complete = false;
			view.suppressed = 2;
		});
		const notices = allByRole("status").map((status) => status.textContent);
		expect(notices).toContain(
			"The list is not complete. The service checks the notes again by itself. Open the page later.",
		);
		expect(notices).toContain(
			"Agents do not get 2 more memories. The problems on the Memory page say why.",
		);
		await open((view) => {
			view.suppressed = 1;
		});
		expect(mainText()).toContain(
			"Agents do not get 1 more memory. The problems on the Memory page say why.",
		);
	});

	it("says the selection limit only when the list is longer than the limit", async () => {
		await open();
		expect(mainText()).not.toContain("Select at most 64 memories at a time.");
		await open((view) => {
			const first = view.records[0];
			if (!first) return;
			view.records = Array.from({ length: 66 }, (_, index) => ({
				...first,
				memory_id: index.toString(16).padStart(32, "0"),
			}));
		});
		expect(mainText()).toContain("Select at most 64 memories at a time.");
		const boxes = allByRole("checkbox");
		for (const box of boxes.slice(0, 65)) await click(box);
		expect(mainText()).toContain("65 memories selected");
		expect(blocked(byRole("button", "Preview the deletion"))).toBe(true);
		await click(boxes[0] as HTMLElement);
		expect(blocked(byRole("button", "Preview the deletion"))).toBe(false);
	});

	it("counts the selection and needs one record for a preview", async () => {
		await open();
		const button = byRole(
			"button",
			"Preview the deletion",
		) as HTMLButtonElement;
		expect(blocked(button)).toBe(true);
		expect(mainText()).toContain("0 memories selected");
		await click(allByRole("checkbox")[0] as HTMLElement);
		expect(mainText()).toContain("1 memory selected");
		expect(blocked(button)).toBe(false);
	});

	it("previews the selection with the exact revisions and says what a deletion does", async () => {
		const server = previewServer();
		await open(undefined, server);
		const dialog = await preview(0, 2);
		expect(server.changes).toEqual([
			{
				path: "/memory/records/preview",
				body: {
					scope: PROJECT_A,
					epoch: EPOCH,
					items: [
						{ memory_id: "1".repeat(32), ledger_rev: 3 },
						{ memory_id: "3".repeat(32), ledger_rev: 5 },
					],
				},
			},
		]);
		expect(byRole("heading", "Delete 2 memories?", dialog)).toBeTruthy();
		expect(byRole("heading", "Selected memories", dialog)).toBeTruthy();
		expect(dialog.querySelectorAll(".vw-records > li")).toHaveLength(2);
		expect(byRole("heading", "What happens", dialog)).toBeTruthy();
		for (const effect of [
			"Agents stop getting these memories at once. A session that already got one keeps it until that session ends.",
			"The notes leave the vault and your synced devices.",
			"The history keeps the old text for about 30 days. You can restore a note in that time. A restored note is text only: agents do not get it again.",
			"The same fact with the same words is not saved again. An agent can save it with other words.",
		])
			expect(dialog.textContent).toContain(effect);
		expect(
			byRole(
				"button",
				"Delete 2 memories from github.com/example/alpha",
				dialog,
			),
		).toBeTruthy();
	});

	it("deletes what the preview showed, says the count and clears the selection", async () => {
		const server = previewServer();
		await open(undefined, server);
		const dialog = await preview(1);
		expect(byRole("heading", "Delete 1 memory?", dialog)).toBeTruthy();
		const reads = server.reads.length;
		await click(
			byRole("button", "Delete 1 memory from github.com/example/alpha", dialog),
		);
		expect(server.changes[1]).toEqual({
			path: "/memory/records/delete",
			body: {
				scope: PROJECT_A,
				epoch: EPOCH,
				items: [{ memory_id: "2".repeat(32), ledger_rev: 4 }],
			},
		});
		expect(allByRole("dialog")).toHaveLength(0);
		expect(allByRole("status").map((status) => status.textContent)).toContain(
			"Deleted 1 memory.",
		);
		expect(server.reads.slice(reads)).toEqual([
			`/memory/records?scope=${PROJECT_A}`,
		]);
		expect(mainText()).toContain("0 memories selected");
	});

	it("deletes nothing when the owner cancels the preview, and keeps the selection", async () => {
		const server = previewServer();
		await open(undefined, server);
		const dialog = await preview(0);
		await click(byRole("button", "Cancel", dialog));
		expect(allByRole("dialog")).toHaveLength(0);
		expect(server.changes).toHaveLength(1);
		expect(mainText()).toContain("1 memory selected");
	});

	it.each([
		["invalid_selection", 400, "Select from 1 through 64 memories."],
		[
			"project_suspended",
			409,
			"The project is suspended, so nothing was deleted. Resume the project to delete memories.",
		],
		[
			"records_changed",
			412,
			"Some of these memories changed or are already deleted. The list shows the current memories.",
		],
	])(
		"returns to the current list and says why the deletion was refused with %s",
		async (code, status, text) => {
			const server = previewServer();
			server.onChange("/memory/records/delete", () => refused(code, status));
			await open(undefined, server);
			const dialog = await preview(0);
			const reads = server.reads.length;
			await click(byRole("button", /^Delete 1 memory/, dialog));
			expect(allByRole("dialog")).toHaveLength(0);
			expect(byRole("alert").textContent).toBe(text);
			expect(server.reads.slice(reads)).toEqual([
				`/memory/records?scope=${PROJECT_A}`,
			]);
		},
	);

	it("does not say that it deleted nothing after a refused state of a deletion", async () => {
		const server = previewServer();
		// The deletion ran. The browser sent it again, and the server refused the used state.
		server.onChange("/memory/records/delete", () => refused("form_used", 403));
		await open(undefined, server);
		const dialog = await preview(0);
		await click(byRole("button", /^Delete 1 memory/, dialog));
		expect(
			server.changes.filter(
				(change) => change.path === "/memory/records/delete",
			),
		).toHaveLength(1);
		const alert = byRole("alert", undefined, byRole("dialog")).textContent;
		expect(alert).toContain("The change is possibly complete.");
		expect(alert).not.toContain("deleted nothing");
	});

	it("does not say that it deleted nothing after a deletion that the browser sent again", async () => {
		const server = previewServer();
		// The deletion ran and its connection dropped. The browser sent it again. The server
		// then finds no record of the selection and answers `records_changed`.
		server.onChange("/memory/records/delete", () =>
			refused("records_changed", 412),
		);
		await open(undefined, server);
		const dialog = await preview(0);
		await click(byRole("button", /^Delete 1 memory/, dialog));
		const alert = byRole("alert").textContent ?? "";
		expect(alert).toContain("already deleted");
		expect(alert).not.toMatch(/deleted nothing|nothing changed/i);
	});

	it("says why the preview was refused and reads the list again", async () => {
		const server = fakeServer();
		server.onChange("/memory/records/preview", () =>
			refused("records_changed", 412),
		);
		await open(undefined, server);
		await click(allByRole("checkbox")[0] as HTMLElement);
		const reads = server.reads.length;
		await click(byRole("button", "Preview the deletion"));
		expect(allByRole("dialog")).toHaveLength(0);
		expect(byRole("alert").textContent).toContain(
			"Some of these memories changed or are already deleted.",
		);
		expect(server.reads.length).toBe(reads + 1);
	});

	it("keeps the preview and says that the result is unknown when no answer arrived", async () => {
		const server = previewServer();
		server.onChange("/memory/records/delete", () =>
			failed({ kind: "offline" }),
		);
		await open(undefined, server);
		const dialog = await preview(0);
		await click(byRole("button", /^Delete 1 memory/, dialog));
		const alert = byRole("alert", undefined, byRole("dialog")).textContent;
		expect(alert).toContain(
			"The console did not get the result of this change. The change is possibly complete.",
		);
		expect(alert).not.toContain("Nothing changed");
	});

	it("shows a running deletion and sends one request for two clicks", async () => {
		const server = previewServer();
		const held = gate();
		server.onChange("/memory/records/delete", held.answer);
		await open(undefined, server);
		const dialog = await preview(0);
		const button = byRole(
			"button",
			/^Delete 1 memory/,
			dialog,
		) as HTMLButtonElement;
		await click(button);
		expect(blocked(button)).toBe(true);
		expect(button.textContent).toBe("Working…");
		await click(button);
		expect(
			server.changes.filter(
				(change) => change.path === "/memory/records/delete",
			),
		).toHaveLength(1);
		held.open({ deleted: 1 });
		await settle();
		expect(allByRole("dialog")).toHaveLength(0);
	});

	it("drops a selected record that a newer list no longer has", async () => {
		const server = previewServer();
		const { poll } = await mount(PATH, { server, pollInterval: 40 });
		await click(allByRole("checkbox")[0] as HTMLElement);
		await click(allByRole("checkbox")[1] as HTMLElement);
		const next = records();
		next.records = next.records.slice(1);
		server.onRead("/memory/records", next);
		await poll();
		expect(mainText()).toContain("1 memory selected");
		expect(
			allByRole("checkbox").map((box) => (box as HTMLInputElement).checked),
		).toEqual([true, false]);
	});

	it("ends the preview when a poll shows a new revision of a previewed record, and deletes nothing", async () => {
		const server = previewServer();
		const { poll } = await mount(PATH, { server, pollInterval: 40 });
		const dialog = await preview(0, 1);
		expect(byRole("button", /^Delete 2 memories/, dialog)).toBeTruthy();
		// Another place replaces the first record. The preview shows the old text.
		const next = records();
		const [first] = next.records;
		if (first) first.ledger_rev += 1;
		server.onRead("/memory/records", next);
		await poll();
		expect(allByRole("button", /^Delete 2 memories/)).toHaveLength(0);
		expect(textOf(byRole("dialog"))).toContain(
			"One or more of these memories changed after this preview opened.",
		);
		expect(
			server.changes.filter(
				(change) => change.path === "/memory/records/delete",
			),
		).toEqual([]);
	});

	it.each([
		[
			"a previewed record left the list",
			(view: OwnerApiMemoryRecords) => view.records.shift(),
		],
		[
			"the vault has a new epoch",
			(view: OwnerApiMemoryRecords) => {
				view.epoch = "c".repeat(32);
			},
		],
		[
			"the project is suspended",
			(view: OwnerApiMemoryRecords) => {
				view.suspended = true;
			},
		],
	])("ends the preview when %s", async (_name, change) => {
		const server = previewServer();
		const { poll } = await mount(PATH, { server, pollInterval: 40 });
		await preview(0);
		const next = records();
		change(next);
		server.onRead("/memory/records", next);
		await poll();
		expect(allByRole("button", /^Delete 1 memory/)).toHaveLength(0);
		expect(allByRole("button", "Close", byRole("dialog"))).toHaveLength(2);
	});

	it("keeps the preview while a poll brings the same revisions", async () => {
		const server = previewServer();
		const { poll } = await mount(PATH, { server, pollInterval: 40 });
		const dialog = await preview(0);
		await poll();
		await click(byRole("button", /^Delete 1 memory/, dialog));
		expect(server.changes.at(-1)).toEqual({
			path: "/memory/records/delete",
			body: {
				scope: PROJECT_A,
				epoch: EPOCH,
				items: [{ memory_id: "1".repeat(32), ledger_rev: 3 }],
			},
		});
	});

	it("shows each text in Spanish", async () => {
		document.documentElement.lang = "es";
		await open();
		expect(byRole("heading", "Recuerdos")).toBeTruthy();
	});
});

describe("memory record list on a phone", () => {
	it("gives the name of a row the full first line when the row has no end cell", () => {
		// Line 1 ends with an empty part of the full width. A name with a basis of zero fits
		// beside that part, gets no room and breaks after each letter. One pixel ends that.
		expect(APP_CSS).toContain(".vw-table--rows .vw-cell-head{flex-basis:1px}");
	});
});

describe("memory record detail", () => {
	it("opens the full record in a window for a click on its row, and the URL names it", async () => {
		await open();
		const dialog = await detail(FIRST);
		expect(location.pathname + location.search).toBe(`${PATH}&record=${FIRST}`);
		expect(dialog.classList.contains("vw-dialog--detail")).toBe(true);
		expect(byRole("heading", "When the task is one", dialog)).toBeTruthy();
		expect(textOf(dialog.querySelector(".vw-record-text") as Element)).toBe(
			"Do the one thing, because it works.",
		);
		const facts = Array.from(dialog.querySelectorAll("dl > *"), (item) =>
			textOf(item),
		);
		expect(facts.filter((_, index) => index % 2 === 0)).toEqual([
			"Kind",
			"Learned",
			"Last saved by",
			"Memory ID",
		]);
		expect(facts[1]).toBe("Decision");
		expect(facts[3]).toContain("2026-01-15 12:00");
		expect(facts[5]).toBe("client-agent");
		expect(facts[7]).toBe(FIRST);
		expect(rowOf(FIRST).classList.contains("is-selected")).toBe(true);
	});

	it("opens with Enter on the row, and not for a click on the selection control", async () => {
		await open();
		await click(allByRole("checkbox")[0] as HTMLElement);
		expect(allByRole("dialog")).toHaveLength(0);
		expect(mainText()).toContain("1 memory selected");
		await press("Enter", rowOf(FIRST));
		expect(byRole("dialog")).toBeTruthy();
	});

	it("closes to the list, and returns the focus to the row", async () => {
		await open();
		const dialog = await detail(FIRST);
		await click(byRole("button", "Close", dialog));
		await settle();
		expect(allByRole("dialog")).toHaveLength(0);
		expect(location.pathname + location.search).toBe(PATH);
		expect(document.activeElement).toBe(rowOf(FIRST));
	});

	it("opens from a URL that names the record, and closes to the list of the scope", async () => {
		await mount(`${PATH}&record=${"2".repeat(32)}`);
		const dialog = byRole("dialog");
		expect(byRole("heading", "When the task is two", dialog)).toBeTruthy();
		await click(byRole("button", "Close", dialog));
		expect(location.pathname + location.search).toBe(PATH);
	});

	it("selects the record for deletion from its detail", async () => {
		await open();
		const dialog = await detail(FIRST);
		await click(byRole("button", "Select for deletion", dialog));
		expect(byRole("button", "Remove from the selection", dialog)).toBeTruthy();
		await click(byRole("button", "Close", dialog));
		await settle();
		expect(mainText()).toContain("1 memory selected");
		expect((allByRole("checkbox")[0] as HTMLInputElement).checked).toBe(true);
	});

	it("shows the current text when a poll brings a new revision of the open record", async () => {
		const server = fakeServer();
		const { poll } = await mount(PATH, { server, pollInterval: 40 });
		const dialog = await detail(FIRST);
		expect(dialog.textContent).toContain("Do the one thing, because it works.");
		const next = records();
		const [first] = next.records;
		if (!first) throw new Error("The fixture has a record");
		first.ledger_rev += 1;
		first.learning = "Do the newer thing.";
		server.onRead("/memory/records", next);
		await poll();
		expect(textOf(byRole("dialog"))).toContain("Do the newer thing.");
		expect(textOf(byRole("dialog"))).not.toContain("Do the one thing");
		expect(server.changes).toEqual([]);
	});

	it("says that the record left when a poll no longer brings it, and offers no selection", async () => {
		const server = fakeServer();
		const { poll } = await mount(PATH, { server, pollInterval: 40 });
		const dialog = await detail(FIRST);
		expect(byRole("button", "Select for deletion", dialog)).toBeTruthy();
		const next = records();
		next.records.shift();
		server.onRead("/memory/records", next);
		await poll();
		const now = byRole("dialog");
		expect(
			byRole(
				"status",
				undefined,
				now.querySelector(".vw-dialog-body") as HTMLElement,
			).textContent,
		).toBe("This memory is no longer in the list. It was deleted or replaced.");
		expect(textOf(now)).not.toContain("Do the one thing");
		expect(allByRole("button", "Select for deletion")).toHaveLength(0);
		expect(server.changes).toEqual([]);
	});

	it("keeps a selection that the owner made in the detail out of a deletion after the record changed", async () => {
		const server = previewServer();
		const { poll } = await mount(PATH, { server, pollInterval: 40 });
		const dialog = await detail(FIRST);
		await click(byRole("button", "Select for deletion", dialog));
		// Another place replaces the record between the selection and the preview.
		const next = records();
		const [first] = next.records;
		if (first) first.ledger_rev += 1;
		server.onRead("/memory/records", next);
		// The preview of the server holds the record as it is now.
		server.onChange("/memory/records/preview", () => ({
			...next,
			records: next.records.slice(0, 1),
		}));
		await poll();
		await click(byRole("button", "Close", byRole("dialog")));
		await settle();
		await click(byRole("button", "Preview the deletion"));
		// The preview asks for the revision that the list shows now, never for the older one.
		expect(server.changes).toHaveLength(1);
		expect(server.changes[0]?.path).toBe("/memory/records/preview");
		expect(server.changes[0]?.body).toMatchObject({
			items: [{ memory_id: FIRST, ledger_rev: 4 }],
		});
		// The selection alone deletes nothing. The owner did not confirm the new revision, so no
		// deletion holds it, and the confirmation shows the record before a deletion.
		const confirmation = byRole("dialog");
		expect(textOf(confirmation)).toContain("When the task is one");
		expect(
			byRole(
				"button",
				"Delete 1 memory from github.com/example/alpha",
				confirmation,
			),
		).toBeTruthy();
		expect(
			server.changes.filter(
				(change) => change.path === "/memory/records/delete",
			),
		).toEqual([]);
		// The record changes again under the open confirmation. The confirmation ends.
		const later = records();
		const [again] = later.records;
		if (again) again.ledger_rev += 2;
		server.onRead("/memory/records", later);
		await poll();
		expect(allByRole("button", /^Delete 1 memory/)).toHaveLength(0);
		expect(server.changes).toHaveLength(1);
	});

	it("says that a record id of a direct URL is not in this project", async () => {
		await mount(`${PATH}&record=${"9".repeat(32)}`);
		const dialog = byRole("dialog");
		expect(
			byRole(
				"status",
				undefined,
				dialog.querySelector(".vw-dialog-body") as HTMLElement,
			).textContent,
		).toBe("This memory is not in this project.");
		expect(textOf(dialog)).not.toContain("deleted or replaced");
	});

	it("says that a record id of a direct URL is not in general memory", async () => {
		await mount(`/owner/memory/records?scope=general&record=${"9".repeat(32)}`);
		expect(textOf(byRole("dialog"))).toContain(
			"This memory is not in general memory.",
		);
	});
});

describe("project id on the memories screen", () => {
	it("shows the id of the project with a copy control", async () => {
		const writeText = vi.fn(async () => {});
		vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
		try {
			await open();
			expect(mainText()).toContain(`Project ID ${PROJECT_A}`);
			await click(byRole("button", "Copy the project ID"));
			expect(writeText.mock.calls).toEqual([[PROJECT_A]]);
			expect(byRole("status").textContent).toBe(
				"The project ID is in the clipboard.",
			);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("says when the browser refuses the copy", async () => {
		vi.stubGlobal("navigator", {
			...navigator,
			clipboard: {
				writeText: async () => {
					throw new Error("refused");
				},
			},
		});
		try {
			await open();
			await click(byRole("button", "Copy the project ID"));
			expect(byRole("status").textContent).toBe(
				"The browser did not allow the copy. Select the ID and copy it.",
			);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("shows no project id for general memory", async () => {
		await mount("/owner/memory/records?scope=general");
		expect(allByRole("button", "Copy the project ID")).toHaveLength(0);
		expect(mainText()).not.toContain("Project ID");
	});
});
