import { DIFF_ROW_LIMIT } from "@console/diff";
import {
	activityDetail,
	activityEntry,
	activityPage,
	clients,
} from "@console/test-fixtures/data";
import {
	allByRole,
	byRole,
	choose,
	click,
	mainText,
	mount,
	nameOf,
	settle,
	textOf,
	type,
} from "@console/test-fixtures/mount";
import {
	failed,
	fakeServer,
	gate,
	refused,
} from "@console/test-fixtures/server";
import type { OwnerActivityDiff } from "@vaultwire/protocol";
import { afterEach, describe, expect, it } from "vitest";

afterEach(() => {
	document.body.innerHTML = "";
	document.documentElement.lang = "";
});

/** Text of each row of the change list. */
function rows(): string[] {
	return allByRole("row").map(textOf);
}

/** The reads of the change list that the application sent, without the other reads. */
function pageReads(reads: readonly string[]): string[] {
	return reads.filter((read) => /^\/activity(\?|$)/.test(read));
}

/** The reads of change details that the application sent. */
function detailReads(reads: readonly string[]): string[] {
	return reads.filter((read) => /^\/activity\/\d+$/.test(read));
}

/** Text of each line of the diff that shows now. */
function diffLines(within: ParentNode = document): string[] {
	return Array.from(byRole("list", "Changed lines", within).children, textOf);
}

/** Current path and query of the page. */
function url(): string {
	return location.pathname + location.search;
}

describe("activity screen", () => {
	it("has its place in the navigation after the overview, and its own document title", async () => {
		await mount("/owner");
		const links = allByRole("link", undefined, byRole("navigation")).map(
			nameOf,
		);
		expect(links.slice(0, 3)).toEqual(["Overview", "Activity", "Clients"]);
		await click(byRole("link", "Activity", byRole("navigation")));
		expect(url()).toBe("/owner/activity");
		expect(byRole("heading", "Activity").tagName).toBe("H1");
		expect(document.title).toBe("Activity · Vaultwire · Owner console");
		expect(
			byRole("link", "Activity", byRole("navigation")).getAttribute(
				"aria-current",
			),
		).toBe("page");
	});

	it("reads one page of 25 changes and lists them newest first with the client of each", async () => {
		const { server } = await mount("/owner/activity");
		expect(pageReads(server.reads)).toEqual(["/activity?limit=25"]);
		expect(detailReads(server.reads)).toEqual([]);
		expect(rows()).toEqual([
			"Projects/plan.md Written Studio laptop 2026-01-15 11:58 UTC",
			"Projects/roadmap.md Earlier path: Drafts/roadmap.md Renamed Research agent with a long descriptive name 2026-01-15 11:00 UTC",
			"Agents/Memory/general/old-rule.md Deleted Owner console 2026-01-15 10:00 UTC",
			"Archive/diagram.png Written client-gone 2026-01-14 12:00 UTC",
		]);
	});

	it("keeps the order of the server, which is the feed order", async () => {
		const server = fakeServer();
		// The times are not in order. The sequence is the order of the feed.
		server.onRead(
			"/activity",
			activityPage({
				entries: [
					activityEntry({ seq: 9, at: 1_000, path: "Notes/third.md" }),
					activityEntry({ seq: 8, at: 3_000, path: "Notes/second.md" }),
					activityEntry({ seq: 7, at: 2_000, path: "Notes/first.md" }),
				],
			}),
		);
		await mount("/owner/activity", { server });
		expect(allByRole("link", /^Notes\//).map(nameOf)).toEqual([
			"Notes/third.md",
			"Notes/second.md",
			"Notes/first.md",
		]);
	});

	it("gives each row one link that opens the detail of that change", async () => {
		await mount("/owner/activity");
		expect(
			allByRole("row").map((row) =>
				allByRole("link", undefined, row).map((link) => [
					nameOf(link),
					link.getAttribute("href"),
				]),
			),
		).toEqual([
			[["Projects/plan.md", "/owner/activity?seq=40"]],
			[["Projects/roadmap.md", "/owner/activity?seq=39"]],
			[["Agents/Memory/general/old-rule.md", "/owner/activity?seq=38"]],
			[["Archive/diagram.png", "/owner/activity?seq=37"]],
		]);
	});

	it("opens the detail beside the list with the facts and the changed lines", async () => {
		const { server } = await mount("/owner/activity");
		expect(mainText()).toContain("Select a change to see its detail.");
		await click(byRole("link", "Projects/plan.md"));
		expect(url()).toBe("/owner/activity?seq=40");
		expect(detailReads(server.reads)).toEqual(["/activity/40"]);
		const detail = byRole("complementary", "Projects/plan.md");
		expect(allByRole("dialog")).toHaveLength(0);
		expect(
			Array.from(
				detail.querySelectorAll("dt"),
				(term) =>
					`${textOf(term)} ${textOf(term.nextElementSibling as Element)}`,
			),
		).toEqual([
			"Change Written",
			"Client Studio laptop",
			"Client ID client-laptop",
			"Time 2026-01-15 11:58 UTC",
			"Revision 3",
			"Size 2 kB",
			"Content Text",
			"Sequence 40",
		]);
		expect(textOf(detail)).toContain("Added lines: 2. Removed lines: 1.");
		expect(textOf(detail)).toContain(
			"A line with + is new. A line with − was removed.",
		);
		expect(diffLines(detail)).toEqual([
			"1 1 # Plan",
			"2 2",
			"3 − Removed Ship the first part.",
			"3 + Added Ship the first part this week.",
			"4 4 Keep the list short.",
			"5 + Added Ask for a review.",
		]);
		expect(
			byRole("link", "Projects/plan.md").getAttribute("aria-current"),
		).toBe("true");
	});

	it("marks an added and a removed line with a sign and a spoken word, not by color alone", async () => {
		await mount("/owner/activity?seq=40");
		const lines = Array.from(byRole("list", "Changed lines").children);
		const marks = lines.map((line) => [
			line.querySelector("[aria-hidden=true].vw-diff-sign")?.textContent ?? "",
			line.querySelector(".vw-sr")?.textContent ?? "",
		]);
		expect(marks).toEqual([
			["", ""],
			["", ""],
			["−", "Removed"],
			["+", "Added"],
			["", ""],
			["+", "Added"],
		]);
	});

	it("shows the earlier path and the client facts of a rename, and no client ID for the owner console", async () => {
		await mount("/owner/activity?seq=39");
		const rename = byRole("complementary", "Projects/roadmap.md");
		expect(textOf(rename)).toContain("Earlier path Drafts/roadmap.md");
		expect(textOf(rename)).toContain("Client ID client-agent");
		expect(textOf(rename)).toContain(
			"This change moved the note to a new path. The text did not change.",
		);
		await click(byRole("link", "Agents/Memory/general/old-rule.md"));
		const removal = byRole(
			"complementary",
			"Agents/Memory/general/old-rule.md",
		);
		expect(textOf(removal)).toContain("Client Owner console");
		expect(textOf(removal)).not.toContain("Client ID");
		expect(diffLines(removal)).toEqual(["1 − Removed Old rule of the agents."]);
	});

	it.each<[OwnerActivityDiff, string, number]>([
		[
			{ state: "created", after: "First line\n" },
			"This change created the note. Each line is new.",
			1,
		],
		[
			{ state: "deleted", before: "Last line\n" },
			"This change deleted the note. These lines were its last text.",
			1,
		],
		[
			{ state: "renamed_only" },
			"This change moved the note to a new path. The text did not change.",
			0,
		],
		[
			{ state: "binary" },
			"This is a binary file. The console shows no text for it.",
			0,
		],
		[
			{ state: "too_large" },
			"A text of this change has more than 256 KiB. The console does not show it.",
			0,
		],
		[
			{ state: "predecessor_pruned" },
			"The history no longer keeps the text before this change, so the console cannot compare.",
			0,
		],
		[
			{ state: "revision_pruned" },
			"The history no longer keeps the text of this change.",
			0,
		],
		[
			{ state: "already_absent" },
			"This change deleted a path that had no content. No text changed.",
			0,
		],
		[
			{ state: "text", before: "a\nb\n", after: "a\nb" },
			"Each line is equal. Only the end of the last line changed.",
			0,
		],
		[
			{ state: "text", before: "a\n", after: "a\n" },
			"The two texts are equal.",
			0,
		],
		[{ state: "created", after: "" }, "The text is empty.", 0],
	])("says what the state %j means", async (diff, text, lists) => {
		const server = fakeServer();
		server.onRead("/activity/40", activityDetail(40, diff));
		await mount("/owner/activity?seq=40", { server });
		const detail = byRole("complementary", "Projects/plan.md");
		expect(textOf(detail)).toContain(text);
		expect(allByRole("list", "Changed lines", detail)).toHaveLength(lists);
	});

	it("says that a note has too many different lines, and shows no line of it", async () => {
		const server = fakeServer();
		/** A text of numbered lines. */
		const text = (count: number, word: string) =>
			Array.from({ length: count }, (_, index) => `${word} ${index}\n`).join(
				"",
			);
		server.onRead(
			"/activity/40",
			activityDetail(40, {
				state: "text",
				before: text(2_001, "old"),
				after: text(2_000, "new"),
			}),
		);
		await mount("/owner/activity?seq=40", { server });
		const detail = byRole("complementary", "Projects/plan.md");
		expect(textOf(detail)).toContain(
			"The note changed. It has too many different lines to compare here: 2001 lines before and 2000 lines after.",
		);
		expect(allByRole("list", "Changed lines", detail)).toHaveLength(0);
	});

	it("shows no more lines than the row limit and says how many do not show", async () => {
		const server = fakeServer();
		server.onRead(
			"/activity/40",
			activityDetail(40, {
				state: "created",
				after: "line\n".repeat(DIFF_ROW_LIMIT + 30),
			}),
		);
		await mount("/owner/activity?seq=40", { server });
		expect(byRole("list", "Changed lines").children).toHaveLength(
			DIFF_ROW_LIMIT,
		);
		expect(mainText()).toContain(
			"The view shows the first 2000 lines. 30 more lines do not show.",
		);
	});

	it("names the lines without change between two changed parts", async () => {
		const server = fakeServer();
		const before = Array.from({ length: 30 }, (_, i) => `line ${i + 1}\n`);
		const after = [...before];
		after[9] = "line ten\n";
		after[24] = "line twenty-five\n";
		server.onRead(
			"/activity/40",
			activityDetail(40, {
				state: "text",
				before: before.join(""),
				after: after.join(""),
			}),
		);
		await mount("/owner/activity?seq=40", { server });
		const lines = diffLines();
		expect(lines[0]).toBe("6 lines without change");
		expect(lines).toContain("8 lines without change");
		expect(lines.at(-1)).toBe("2 lines without change");
		expect(lines).toContain("10 − Removed line 10");
		expect(lines).toContain("10 + Added line ten");
	});

	it("writes a path and a note line as text, so markup in them does not run", async () => {
		const server = fakeServer();
		const path = "Notes/<img src=x onerror=alert(1)>.md";
		const line = "<script>alert(1)</script><b>bold</b>";
		server.onRead(
			"/activity",
			activityPage({ entries: [activityEntry({ path, from_path: path })] }),
		);
		server.onRead("/activity/40", {
			entry: activityEntry({ path, from_path: path }),
			diff: { state: "created", after: `${line}\n` },
		});
		await mount("/owner/activity?seq=40", { server });
		const main = document.getElementById("vw-main") as HTMLElement;
		expect(main.querySelector("img, script, b:not(.vw-crumb b)")).toBeNull();
		expect(nameOf(byRole("link", path))).toBe(path);
		expect(diffLines()).toEqual([`1 + Added ${line}`]);
	});

	it("shows a path with a hidden or direction character without it, and marks the path", async () => {
		const server = fakeServer();
		// The override makes `Photos/gpj.exe` read as `Photos/exe.jpg` when a page shows it.
		const spoof = "Photos/\u202Egpj.exe";
		server.onRead(
			"/activity",
			activityPage({
				entries: [
					activityEntry({ seq: 12, path: spoof }),
					activityEntry({ seq: 11, path: "Notes/pl\u200Ban.md" }),
					activityEntry({ seq: 10, path: "Notes/plan.md" }),
					activityEntry({ seq: 9, path: "\u200B" }),
				],
			}),
		);
		server.onRead("/activity/12", {
			entry: activityEntry({ seq: 12, path: spoof }),
			diff: { state: "created", after: "safe \u202Eedoc\u2069 text\r\n" },
		});
		await mount("/owner/activity?seq=12", { server });
		expect(document.body.textContent).not.toMatch(
			/[\u202A-\u202E\u2066-\u2069\u200B]/,
		);
		expect(rows().map((row) => row.replace(/ Written.*$/, ""))).toEqual([
			"Photos/gpj.exe Hidden characters removed",
			"Notes/plan.md Hidden characters removed",
			"Notes/plan.md",
			"Path without visible characters Hidden characters removed",
		]);
		const detail = byRole("complementary", "Photos/gpj.exe");
		expect(textOf(detail)).toContain("Hidden characters removed");
		expect(diffLines(detail)).toEqual([
			"1 + Added safe ⟨U+202E⟩edoc⟨U+2069⟩ text⟨U+000D⟩",
		]);
	});

	it("reads the detail one time and does not read it again at the interval", async () => {
		const { server, poll } = await mount("/owner/activity?seq=40", {
			pollInterval: 20,
		});
		await poll();
		await poll();
		expect(pageReads(server.reads).length).toBeGreaterThanOrEqual(3);
		expect(detailReads(server.reads)).toEqual(["/activity/40"]);
		await click(byRole("link", "Projects/roadmap.md"));
		await poll();
		expect(detailReads(server.reads)).toEqual(["/activity/40", "/activity/39"]);
		expect(url()).toBe("/owner/activity?seq=39");
	});

	it("does not move the list at a poll while a detail is open, and offers the new changes", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/activity?seq=40", {
			server,
			pollInterval: 20,
		});
		const before = rows();
		server.onRead(
			"/activity",
			activityPage({
				entries: [
					activityEntry({ seq: 41, path: "Inbox/new-note.md" }),
					...activityPage().entries,
				],
			}),
		);
		await poll();
		expect(rows()).toEqual(before);
		const notice = byRole(
			"status",
			/^New changes arrived\. The list stays as you read it\./,
		);
		await click(byRole("button", "Show the new changes", notice));
		expect(rows()).toHaveLength(5);
		expect(rows()[0]).toContain("Inbox/new-note.md");
		expect(allByRole("button", "Show the new changes")).toHaveLength(0);
		// The detail stays open and the application did not read it again.
		expect(byRole("complementary", "Projects/plan.md")).toBeTruthy();
		expect(detailReads(server.reads)).toEqual(["/activity/40"]);
	});

	it("shows a new change at the next poll while no detail is open", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/activity", {
			server,
			pollInterval: 20,
		});
		server.onRead(
			"/activity",
			activityPage({
				entries: [
					activityEntry({ seq: 41, path: "Inbox/new-note.md" }),
					...activityPage().entries,
				],
			}),
		);
		await poll();
		expect(rows()[0]).toContain("Inbox/new-note.md");
		expect(allByRole("button", "Show the new changes")).toHaveLength(0);
	});

	it("shows the list of the current data again after the detail closes", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/activity?seq=40", {
			server,
			pollInterval: 20,
		});
		server.onRead(
			"/activity",
			activityPage({
				entries: [activityEntry({ seq: 41, path: "Inbox/new-note.md" })],
			}),
		);
		await poll();
		expect(rows()).toHaveLength(4);
		await click(
			byRole("button", "Close", byRole("complementary", "Projects/plan.md")),
		);
		expect(url()).toBe("/owner/activity");
		expect(rows()).toHaveLength(1);
	});

	it("opens the detail as a dialog on a narrow window and returns the focus to the row", async () => {
		await mount("/owner/activity", { width: 834 });
		await click(byRole("link", "Projects/roadmap.md"));
		const dialog = byRole("dialog", "Projects/roadmap.md");
		expect(allByRole("complementary")).toHaveLength(0);
		expect(textOf(dialog)).toContain(
			"This change moved the note to a new path. The text did not change.",
		);
		expect(allByRole("status", undefined, dialog)).toHaveLength(1);
		await click(byRole("button", "Close", dialog));
		expect(allByRole("dialog")).toHaveLength(0);
		expect(document.activeElement).toBe(byRole("link", "Projects/roadmap.md"));
		expect(url()).toBe("/owner/activity");
	});

	it("closes the dialog with Escape and keeps the filters of the URL", async () => {
		await mount("/owner/activity?folder=Projects&seq=40", { width: 390 });
		const dialog = byRole("dialog", "Projects/plan.md");
		// The browser sends this event for the Escape key.
		dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
		await settle();
		expect(allByRole("dialog")).toHaveLength(0);
		expect(url()).toBe("/owner/activity?folder=Projects");
		expect(document.activeElement).toBe(byRole("link", "Projects/plan.md"));
	});

	it("returns the focus to the row when the detail beside the list closes", async () => {
		await mount("/owner/activity");
		await click(byRole("link", "Archive/diagram.png"));
		await click(
			byRole("button", "Close", byRole("complementary", "Archive/diagram.png")),
		);
		expect(allByRole("complementary")).toHaveLength(0);
		expect(document.activeElement).toBe(byRole("link", "Archive/diagram.png"));
	});

	it("sends the filters to the server and keeps them in the URL", async () => {
		const { server } = await mount("/owner/activity");
		expect(
			Array.from(
				byRole("combobox", "Client").querySelectorAll("option"),
				(option) => [option.value, option.textContent],
			),
		).toEqual([
			["", "All clients"],
			["owner-console", "Owner console"],
			["client-laptop", "Studio laptop"],
			["client-tablet", "Reading tablet"],
			["client-phone", "client-phone"],
			["client-agent", "Research agent with a long descriptive name"],
			["client-app", "Notes app"],
			["client-gone", "client-gone"],
		]);
		await choose(byRole("combobox", "Client"), "client-agent");
		await type(byRole("textbox", "Folder"), "Projects/Año 1");
		await type(byRole("textbox", "Path contains"), "road&map");
		await click(byRole("button", "Apply filters"));
		expect(url()).toBe(
			"/owner/activity?client=client-agent&folder=Projects%2FA%C3%B1o+1&q=road%26map",
		);
		expect(pageReads(server.reads).at(-1)).toBe(
			"/activity?limit=25&client=client-agent&path_prefix=Projects%2FA%C3%B1o+1&query=road%26map",
		);
		await click(byRole("link", "Clear filters"));
		expect(url()).toBe("/owner/activity");
		expect(pageReads(server.reads).at(-1)).toBe("/activity?limit=25");
		expect((byRole("textbox", "Folder") as HTMLInputElement).value).toBe("");
	});

	it("shows the filters of the URL in the controls, also for a client that no list names", async () => {
		const { server } = await mount(
			"/owner/activity?client=client-old&folder=Drafts&q=road",
		);
		expect(pageReads(server.reads)).toEqual([
			"/activity?limit=25&client=client-old&path_prefix=Drafts&query=road",
		]);
		expect((byRole("combobox", "Client") as HTMLSelectElement).value).toBe(
			"client-old",
		);
		expect((byRole("textbox", "Folder") as HTMLInputElement).value).toBe(
			"Drafts",
		);
		expect((byRole("textbox", "Path contains") as HTMLInputElement).value).toBe(
			"road",
		);
		expect(byRole("link", "Clear filters")).toBeTruthy();
	});

	it("drops the range and the open change when the filters change, and keeps them out of an empty filter", async () => {
		await mount("/owner/activity?before=30&seq=40&q=plan");
		await type(byRole("textbox", "Path contains"), "  ");
		await click(byRole("button", "Apply filters"));
		expect(url()).toBe("/owner/activity");
	});

	it("still offers the clients of the page when the client list does not load", async () => {
		const server = fakeServer();
		server.onRead("/clients", refused("unavailable", 503));
		await mount("/owner/activity", { server });
		expect(
			Array.from(
				byRole("combobox", "Client").querySelectorAll("option"),
				(option) => option.value,
			),
		).toEqual([
			"",
			"owner-console",
			"client-laptop",
			"client-agent",
			"client-gone",
		]);
		expect(rows()).toHaveLength(4);
	});

	it("opens the older changes with the cursor of the server, and returns to the newest", async () => {
		const server = fakeServer();
		server.onRead("/activity", activityPage({ next_before: 37 }));
		server.onRead(
			"/activity?limit=25&before=37",
			activityPage({
				entries: [activityEntry({ seq: 36, path: "Archive/older.md" })],
			}),
		);
		await mount("/owner/activity", { server });
		expect(allByRole("link", "Newest changes")).toHaveLength(0);
		await click(byRole("link", "Older changes"));
		expect(url()).toBe("/owner/activity?before=37");
		expect(rows()).toHaveLength(1);
		expect(rows()[0]).toContain("Archive/older.md");
		expect(allByRole("link", "Older changes")).toHaveLength(0);
		await click(byRole("link", "Newest changes"));
		expect(url()).toBe("/owner/activity");
		expect(rows()).toHaveLength(4);
	});

	it("says that a range has no match while older changes exist, and reads the next range only on request", async () => {
		const server = fakeServer();
		server.onRead("/activity", activityPage({ entries: [], next_before: 900 }));
		server.onRead(
			"/activity?limit=25&before=900&query=plan",
			activityPage({ entries: [], next_before: 400 }),
		);
		const { poll } = await mount("/owner/activity?q=plan", {
			server,
			pollInterval: 20,
		});
		expect(mainText()).toContain(
			"No change matches in this range. Older changes exist.",
		);
		expect(allByRole("row")).toHaveLength(0);
		await poll();
		await poll();
		// A poll reads the same range again. It never follows the cursor.
		expect(new Set(pageReads(server.reads))).toEqual(
			new Set(["/activity?limit=25&query=plan"]),
		);
		await click(byRole("link", "Search older changes"));
		expect(url()).toBe("/owner/activity?q=plan&before=900");
		expect(pageReads(server.reads).at(-1)).toBe(
			"/activity?limit=25&before=900&query=plan",
		);
		expect(byRole("link", "Search older changes").getAttribute("href")).toBe(
			"/owner/activity?q=plan&before=400",
		);
	});

	it("says that a short page of a filter is one range, and offers the older changes", async () => {
		const server = fakeServer();
		server.onRead("/activity", activityPage({ next_before: 20 }));
		await mount("/owner/activity?q=md", { server });
		expect(mainText()).toContain(
			"The server examined one range of the history. Older changes can match.",
		);
		expect(byRole("link", "Older changes").getAttribute("href")).toBe(
			"/owner/activity?q=md&before=20",
		);
	});

	it("says when the history is empty, when no change matches, and where retention ends", async () => {
		const server = fakeServer();
		server.onRead("/activity", activityPage({ entries: [] }));
		await mount("/owner/activity", { server });
		expect(mainText()).toContain("The history has no change.");
		await mount("/owner/activity?folder=Nowhere", { server });
		expect(mainText()).toContain("No change matches these filters.");
		expect(mainText()).not.toContain("The history has no change.");
		server.onRead("/activity", activityPage({ floor_reached: true }));
		await mount("/owner/activity", { server });
		expect(mainText()).toContain(
			"This is the oldest change that the history keeps. Older changes are no longer kept.",
		);
	});

	it("says that a change left the history, and offers a retry for a detail that did not load", async () => {
		const server = fakeServer();
		server.onRead("/activity/40", refused("not_found", 404));
		await mount("/owner/activity?seq=40", { server });
		const gone = byRole("complementary", "Projects/plan.md");
		expect(textOf(gone)).toContain(
			"This change is not in the history. The history keeps a change for about 30 days.",
		);
		expect(allByRole("button", "Try again", gone)).toHaveLength(0);
		// The list still shows, because the detail has its own read.
		expect(rows()).toHaveLength(4);

		server.onRead("/activity/39", failed({ kind: "offline" }));
		await click(byRole("link", "Projects/roadmap.md"));
		const offline = byRole("complementary", "Projects/roadmap.md");
		expect(textOf(byRole("alert", undefined, offline))).toContain(
			"The detail did not load.",
		);
		server.onRead("/activity/39", activityDetail(39));
		await click(byRole("button", "Try again", offline));
		expect(detailReads(server.reads)).toEqual([
			"/activity/40",
			"/activity/39",
			"/activity/39",
		]);
		expect(textOf(byRole("complementary", "Projects/roadmap.md"))).toContain(
			"The text did not change.",
		);
	});

	it("drops the answer of a detail that the owner left", async () => {
		const server = fakeServer();
		const slow = gate();
		server.onRead("/activity/40", slow.answer);
		await mount("/owner/activity?seq=40", { server });
		await click(byRole("link", "Projects/roadmap.md"));
		slow.open(activityDetail(40));
		await settle();
		const detail = byRole("complementary", "Projects/roadmap.md");
		expect(textOf(detail)).toContain("The text did not change.");
		expect(textOf(detail)).not.toContain("Ship the first part");
	});

	it("names a detail by its change number when no data gives its path", async () => {
		const server = fakeServer();
		server.onRead("/activity/7", refused("not_found", 404));
		await mount("/owner/activity?seq=7", { server });
		expect(byRole("complementary", "Change 7")).toBeTruthy();
	});

	it("shows the version state when an answer does not match the contract", async () => {
		const server = fakeServer();
		server.onRead("/activity", failed({ kind: "mismatch", status: 200 }));
		await mount("/owner/activity", { server });
		expect(mainText()).toContain(
			"The console and the server have different versions",
		);
		expect(byRole("button", "Reload the page")).toBeTruthy();
	});

	it("shows every text of the screen in Spanish", async () => {
		document.documentElement.lang = "es";
		await mount("/owner/activity?seq=40");
		expect(document.title).toBe(
			"Actividad · Vaultwire · Consola del propietario",
		);
		expect(rows()[0]).toBe(
			"Projects/plan.md Escritura Studio laptop 2026-01-15 11:58 UTC",
		);
		expect(rows()[2]).toContain("Eliminación Consola del propietario");
		const detail = byRole("complementary", "Projects/plan.md");
		expect(textOf(detail)).toContain(
			"Líneas añadidas: 2. Líneas eliminadas: 1.",
		);
		expect(
			Array.from(byRole("list", "Líneas cambiadas", detail).children, textOf),
		).toContain("3 − Eliminada Ship the first part.");
		expect(byRole("button", "Aplicar filtros")).toBeTruthy();
	});
});

describe("latest changes of the overview", () => {
	/** The section of the latest changes. */
	const section = () =>
		byRole("heading", "Latest changes").closest("section") as HTMLElement;

	it("reads five changes in its own read and links each one to its detail", async () => {
		const server = fakeServer();
		server.onRead("/activity", activityPage({ next_before: 30 }));
		await mount("/owner", { server });
		expect(pageReads(server.reads)).toEqual(["/activity?limit=5"]);
		const list = byRole("list", "Latest changes", section());
		expect(Array.from(list.children, textOf)).toEqual([
			"Projects/plan.md Written · Studio laptop · 2026-01-15 11:58 UTC",
			"Projects/roadmap.md Renamed · Research agent with a long descriptive name · 2026-01-15 11:00 UTC",
			"Agents/Memory/general/old-rule.md Deleted · Owner console · 2026-01-15 10:00 UTC",
			"Archive/diagram.png Written · client-gone · 2026-01-14 12:00 UTC",
		]);
		expect(
			allByRole("link", undefined, list).map((link) =>
				link.getAttribute("href"),
			),
		).toEqual([
			"/owner/activity?seq=40",
			"/owner/activity?seq=39",
			"/owner/activity?seq=38",
			"/owner/activity?seq=37",
		]);
		expect(byRole("link", "All activity", section()).getAttribute("href")).toBe(
			"/owner/activity",
		);
	});

	it("shows no more than five changes", async () => {
		const server = fakeServer();
		server.onRead(
			"/activity",
			activityPage({
				entries: Array.from({ length: 8 }, (_, index) =>
					activityEntry({ seq: 80 - index, path: `Notes/n${index}.md` }),
				),
			}),
		);
		await mount("/owner", { server });
		expect(byRole("list", "Latest changes").children).toHaveLength(5);
	});

	it("hides only its own part when its read fails", async () => {
		const server = fakeServer();
		server.onRead("/activity", refused("unavailable", 503));
		await mount("/owner", { server });
		expect(textOf(section())).toContain("This part did not load.");
		expect(byRole("heading", "Devices")).toBeTruthy();
		expect(mainText()).toContain("Requests today");
		expect(server.reads).toContain(clients() ? "/clients" : "");
	});

	it("says when the history is empty and marks a path with hidden characters", async () => {
		const server = fakeServer();
		server.onRead("/activity", activityPage({ entries: [] }));
		await mount("/owner", { server });
		expect(textOf(section())).toContain("The history has no change.");
		server.onRead(
			"/activity",
			activityPage({
				entries: [activityEntry({ path: "Photos/\u202Egpj.exe" })],
			}),
		);
		await mount("/owner", { server });
		expect(textOf(byRole("list", "Latest changes"))).toContain(
			"Photos/gpj.exe Hidden characters removed",
		);
		expect(document.body.textContent).not.toContain("\u202E");
	});
});
