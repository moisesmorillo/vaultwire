import { DIFF_ROW_LIMIT } from "@console/diff";
import {
	activityDetail,
	activityEntry,
	activityPage,
	clients,
} from "@console/test-fixtures/data";
import {
	allByRole,
	blocked,
	byRole,
	cellText,
	choose,
	click,
	mainText,
	mount,
	nameOf,
	press,
	rowOf,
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
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.useRealTimers();
	document.body.innerHTML = "";
	document.documentElement.lang = "";
});

/** Text of each row of the change list, as a wide window shows it. */
function rows(): string[] {
	return allByRole("row").map((row) =>
		Array.from(row.children, (cell) => cellText(cell)).join(" "),
	);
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

/** The table of the change list. */
function table(): HTMLTableElement {
	return document.querySelector("table") as HTMLTableElement;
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

	it("reads one page of 50 changes and lists them newest first with the client of each", async () => {
		const { server } = await mount("/owner/activity");
		expect(pageReads(server.reads)).toEqual(["/activity?limit=50"]);
		expect(detailReads(server.reads)).toEqual([]);
		expect(rows()).toEqual([
			"Projects/plan.md Created or edited Studio laptop 2026-01-15 11:58",
			"Projects/roadmap.md Earlier name and folder: Drafts/roadmap.md Moved or renamed Research agent with a long descriptive name 2026-01-15 11:00",
			"Agents/Memory/general/old-rule.md Deleted Owner console 2026-01-15 10:00",
			"Archive/diagram.png Created or edited client-gone 2026-01-14 12:00",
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

	it("opens the detail in a window above the list with the facts and the changed lines", async () => {
		const { server } = await mount("/owner/activity");
		expect(allByRole("dialog")).toHaveLength(0);
		await click(byRole("link", "Projects/plan.md"));
		expect(url()).toBe("/owner/activity?seq=40");
		expect(detailReads(server.reads)).toEqual(["/activity/40"]);
		const detail = byRole("dialog", "Projects/plan.md");
		expect(detail.classList.contains("vw-dialog--detail")).toBe(true);
		// The key facts are one line, then the other facts in a closed disclosure, then the text.
		const key = detail.querySelector(".vw-keyfacts") as HTMLElement;
		expect(textOf(key)).toBe(
			"Created or edited · Studio laptop · 2026-01-15 11:58",
		);
		const change = byRole("heading", "Text change", detail);
		const more = detail.querySelector("details") as HTMLDetailsElement;
		expect(textOf(more.querySelector("summary") as HTMLElement)).toBe(
			"Details",
		);
		expect(more.open).toBe(false);
		/** Tell if `first` comes before `second` in the document. */
		const before = (first: Node, second: Node) =>
			(first.compareDocumentPosition(second) &
				Node.DOCUMENT_POSITION_FOLLOWING) !==
			0;
		expect(before(key, more)).toBe(true);
		expect(before(more, change)).toBe(true);
		expect(key.nextElementSibling).toBe(more);
		expect(
			Array.from(
				more.querySelectorAll("dt"),
				(term) =>
					`${textOf(term)} ${textOf(term.nextElementSibling as Element)}`,
			),
		).toEqual([
			"Client ID client-laptop",
			"Version 3",
			"Size 2 kB",
			"Content Text",
			"Change number 40",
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
		const rename = byRole("dialog", "Projects/roadmap.md");
		expect(textOf(rename)).toContain(
			"Earlier name and folder: Drafts/roadmap.md",
		);
		expect(textOf(rename)).toContain(
			"Moved or renamed · Research agent with a long descriptive name · 2026-01-15 11:00",
		);
		expect(textOf(rename)).toContain("Client ID client-agent");
		expect(textOf(rename)).toContain(
			"This change moved the note or gave it a new name. The text did not change.",
		);
		await click(byRole("link", "Agents/Memory/general/old-rule.md"));
		const removal = byRole("dialog", "Agents/Memory/general/old-rule.md");
		expect(textOf(removal)).toContain("Deleted · Owner console ·");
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
			"This change moved the note or gave it a new name. The text did not change.",
			0,
		],
		[
			{ state: "binary" },
			"The service keeps this version as a file without text lines: an attachment, or a note larger than 1 MB. The console shows no text change for it.",
			0,
		],
		[
			{ state: "too_large" },
			"A text of this change is too large, so the console does not show it.",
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
			"This change deleted a note that had no content. No text changed.",
			0,
		],
		[
			{ state: "text", before: "a\nb\n", after: "a\nb" },
			"Each line is equal. Only the end of the text changed. The new text has no line break at its end. The old text had one.",
			0,
		],
		[
			{ state: "text", before: "a\nb", after: "a\nb\n" },
			"Each line is equal. Only the end of the text changed. The new text ends with a line break. The old text did not.",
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
		const detail = byRole("dialog", "Projects/plan.md");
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
		const detail = byRole("dialog", "Projects/plan.md");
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

	it("shows each hidden or direction character of a path as a code in the name of its link, and marks the path", async () => {
		const server = fakeServer();
		// The override makes `Photos/gpj.exe` read as `Photos/exe.jpg` when a page shows it.
		const spoof = "Photos/\u202Egpj.exe";
		server.onRead(
			"/activity",
			activityPage({
				entries: [
					activityEntry({ seq: 12, path: spoof }),
					activityEntry({ seq: 11, path: "Notes/a\u202Eb.md" }),
					activityEntry({ seq: 10, path: "Notes/a\u200Bb.md" }),
					activityEntry({ seq: 9, path: "Notes/a\u034Fb.md" }),
					activityEntry({ seq: 8, path: "Notes/a\uFE0Fb.md" }),
					activityEntry({ seq: 7, path: "Notes/ab.md" }),
					activityEntry({
						seq: 6,
						op: "rename",
						path: "Notes/c.md",
						from_path: "Notes/\u200B",
					}),
				],
			}),
		);
		server.onRead("/activity/12", {
			entry: activityEntry({ seq: 12, path: spoof }),
			diff: {
				state: "text",
				before: "Keep.\n",
				after: "Keep.\u200B\nsafe \u202Eedoc\u2069 text\r\n",
			},
		});
		await mount("/owner/activity?seq=12", { server });
		expect(document.body.textContent).not.toMatch(
			/[\u202A-\u202E\u2066-\u2069]|\u200B|\u034F|\uFE0F/,
		);
		// Each link has its own name, so two paths never read as one path.
		const names = allByRole("link", undefined, table()).map(nameOf);
		expect(names).toEqual([
			"Photos/⟨U+202E⟩gpj.exe",
			"Notes/a⟨U+202E⟩b.md",
			"Notes/a⟨U+200B⟩b.md",
			"Notes/a⟨U+034F⟩b.md",
			"Notes/a⟨U+FE0F⟩b.md",
			"Notes/ab.md",
			"Notes/c.md",
		]);
		expect(
			rows().map((row) =>
				row.replace(/ (Created or edited|Moved or renamed).*$/, ""),
			),
		).toEqual([
			"Photos/⟨U+202E⟩gpj.exe Hidden characters show as codes",
			"Notes/a⟨U+202E⟩b.md Hidden characters show as codes",
			"Notes/a⟨U+200B⟩b.md Hidden characters show as codes",
			"Notes/a⟨U+034F⟩b.md Hidden characters show as codes",
			"Notes/a⟨U+FE0F⟩b.md Hidden characters show as codes",
			"Notes/ab.md",
			"Notes/c.md Earlier name and folder: Notes/⟨U+200B⟩ Hidden characters show as codes",
		]);
		const detail = byRole("dialog", "Photos/⟨U+202E⟩gpj.exe");
		expect(textOf(detail)).toContain("Hidden characters show as codes");
		// A line that only got a hidden character shows it, so the two lines are not equal.
		expect(diffLines(detail)).toEqual([
			"1 − Removed Keep.",
			"1 + Added Keep.⟨U+200B⟩",
			"2 + Added safe ⟨U+202E⟩edoc⟨U+2069⟩ text⟨U+000D⟩",
		]);
	});

	it("keeps each folder of a path with right-to-left letters in its own run, in the path order", async () => {
		const server = fakeServer();
		const path = "\u05D0/invoice/2026/exe.md";
		server.onRead(
			"/activity",
			activityPage({
				entries: [
					activityEntry({ seq: 12, path }),
					activityEntry({ seq: 11, path: "Notes/plain.md" }),
				],
			}),
		);
		server.onRead("/activity/12", {
			entry: activityEntry({ seq: 12, path }),
			diff: { state: "renamed_only" },
		});
		await mount("/owner/activity?seq=12", { server });
		const [link, plain] = allByRole("link", undefined, table());
		expect(link?.textContent).toBe(path);
		const run = link?.firstElementChild as HTMLElement;
		expect(run.getAttribute("dir")).toBe("ltr");
		// Each run reads from the left, also when its first strong letter is right-to-left.
		expect(
			Array.from(document.querySelectorAll("#vw-main bdi"), (part) =>
				part.getAttribute("dir"),
			).every((direction) => direction === "ltr"),
		).toBe(true);
		expect(Array.from(run.children, (part) => part.tagName)).toEqual([
			"BDI",
			"BDI",
			"BDI",
			"BDI",
		]);
		expect(Array.from(run.children, (part) => part.textContent)).toEqual([
			"\u05D0",
			"invoice",
			"2026",
			"exe.md",
		]);
		// A path without such a letter is one run.
		expect(plain?.querySelectorAll("bdi")).toHaveLength(1);
		const heading = byRole("heading", /invoice/, byRole("dialog"));
		expect(heading.querySelectorAll("bdi")).toHaveLength(4);
	});

	it("warns about a filter that holds a hidden character, and keeps the value as it is", async () => {
		const { server } = await mount(
			"/owner/activity?folder=Notes%2Fa%E2%80%8Bb&q=pl%E2%80%AEan&client=client%CD%8Fold",
		);
		// The server gets the values of the URL without a change.
		expect(pageReads(server.reads)).toEqual([
			"/activity?limit=50&client=client%CD%8Fold&path_prefix=Notes%2Fa%E2%80%8Bb&query=pl%E2%80%AEan",
		]);
		const folder = byRole("textbox", "Folder") as HTMLInputElement;
		const query = byRole(
			"textbox",
			"Name or folder contains",
		) as HTMLInputElement;
		const client = byRole("combobox", "Made by") as HTMLSelectElement;
		expect(folder.value).toBe("Notes/a\u200Bb");
		expect(query.value).toBe("pl\u202Ean");
		expect(client.value).toBe("client\u034Fold");
		expect(client.selectedOptions[0]?.textContent).toBe("client⟨U+034F⟩old");
		/** Text of the element that describes a control. */
		const described = (control: HTMLElement) =>
			textOf(
				document.getElementById(
					control.getAttribute("aria-describedby") ?? "",
				) as HTMLElement,
			);
		expect(described(folder)).toBe(
			"The filter “Folder” holds characters that do not show: Notes/a⟨U+200B⟩b",
		);
		expect(described(query)).toBe(
			"The filter “Name or folder contains” holds characters that do not show: pl⟨U+202E⟩an",
		);
		expect(described(client)).toBe(
			"The filter “Made by” holds characters that do not show: client⟨U+034F⟩old",
		);
		// A plain value has no warning, and a pasted value gets one before the filter applies.
		await type(folder, "Notes");
		expect(folder.hasAttribute("aria-describedby")).toBe(false);
		await type(folder, "No\u200Dtes");
		expect(described(folder)).toContain("No⟨U+200D⟩tes");
		await press("Enter", folder);
		expect(pageReads(server.reads).at(-1)).toContain(
			"path_prefix=No%E2%80%8Dtes",
		);
	});

	it("keeps the filter form when the server refuses or fails the read, so the owner can change the filter", async () => {
		const server = fakeServer();
		server.onRead("/activity", refused("invalid_form", 400));
		await mount("/owner/activity?folder=Bad&q=plan", { server });
		expect(textOf(byRole("alert"))).toBe(
			"The service did not accept these filters. Change a filter.",
		);
		expect((byRole("textbox", "Folder") as HTMLInputElement).value).toBe("Bad");
		expect(allByRole("row")).toHaveLength(0);
		server.onRead("/activity", activityPage());
		await type(byRole("textbox", "Folder"), "Projects");
		await press("Enter", byRole("textbox", "Folder"));
		expect(url()).toBe("/owner/activity?folder=Projects&q=plan");
		expect(allByRole("alert")).toHaveLength(0);
		expect(rows()).toHaveLength(4);

		server.onRead("/activity", refused("unavailable", 503));
		await mount("/owner/activity?folder=Projects", { server });
		expect(mainText()).toContain("The service is not available");
		expect((byRole("textbox", "Folder") as HTMLInputElement).value).toBe(
			"Projects",
		);
		expect(allByRole("button", "Apply filters")).toHaveLength(0);
		expect(byRole("button", "Clear filters")).toBeTruthy();
	});

	it("says that a change added or removed the line feed at the end of the text, also with other changed lines", async () => {
		const server = fakeServer();
		server.onRead(
			"/activity/40",
			activityDetail(40, { state: "text", before: "a\nb\n", after: "x\nb" }),
		);
		server.onRead(
			"/activity/39",
			activityDetail(39, { state: "text", before: "a\nb", after: "x\nb\n" }),
		);
		server.onRead(
			"/activity/38",
			activityDetail(38, { state: "text", before: "a\nb\n", after: "x\nb\n" }),
		);
		await mount("/owner/activity?seq=40", { server });
		expect(textOf(byRole("dialog"))).toContain(
			"The new text has no line break at its end. The old text had one.",
		);
		await click(byRole("link", "Projects/roadmap.md"));
		expect(textOf(byRole("dialog"))).toContain(
			"The new text ends with a line break. The old text did not.",
		);
		await click(byRole("link", "Agents/Memory/general/old-rule.md"));
		expect(diffLines(byRole("dialog"))).toEqual([
			"1 − Removed a",
			"1 + Added x",
			"2 2 b",
		]);
		expect(textOf(byRole("dialog"))).not.toContain("line feed");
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

	it.each([390, 1440])(
		"does not move the list at a poll while a detail is open at %i pixels, and shows the new changes when it closes",
		async (width) => {
			const server = fakeServer();
			const { poll } = await mount("/owner/activity?seq=40", {
				server,
				pollInterval: 20,
				width,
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
			// The page behind a modal window is inert. Its rows stay, so the row of the open
			// change keeps its place for the focus.
			expect(rows()).toEqual(before);
			// The detail stays open and the application did not read it again.
			expect(byRole("dialog", "Projects/plan.md")).toBeTruthy();
			expect(detailReads(server.reads)).toEqual(["/activity/40"]);
			await click(byRole("button", "Close", byRole("dialog")));
			expect(rows()).toHaveLength(5);
			expect(rows()[0]).toContain("Inbox/new-note.md");
			expect(document.activeElement).toBe(rowOf("40"));
		},
	);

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
			byRole("button", "Close", byRole("dialog", "Projects/plan.md")),
		);
		expect(url()).toBe("/owner/activity");
		expect(rows()).toHaveLength(1);
		// The row of the closed detail is not in the new list: the screen title gets the focus.
		expect(document.activeElement).toBe(byRole("heading", "Activity"));
	});

	it("gives the focus to the screen title when a dialog closes and its row left the list", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner/activity?seq=40", {
			server,
			pollInterval: 20,
			width: 390,
		});
		server.onRead(
			"/activity",
			activityPage({
				entries: [activityEntry({ seq: 41, path: "Inbox/new-note.md" })],
			}),
		);
		await poll();
		await click(byRole("button", "Close", byRole("dialog")));
		expect(rows()).toHaveLength(1);
		expect(document.activeElement).toBe(byRole("heading", "Activity"));
	});

	it("closes the detail window with Escape and returns the focus to the row", async () => {
		await mount("/owner/activity");
		await click(byRole("link", "Projects/roadmap.md"));
		const detail = byRole("dialog", "Projects/roadmap.md");
		expect(byRole("heading", "Projects/roadmap.md", detail)).toBeTruthy();
		// The browser sends this event for the Escape key.
		detail.dispatchEvent(new Event("cancel", { cancelable: true }));
		await settle();
		expect(allByRole("dialog")).toHaveLength(0);
		expect(url()).toBe("/owner/activity");
		expect(document.activeElement).toBe(rowOf("39"));
	});

	it("opens the detail window for a direct URL, and does not put the focus on its title", async () => {
		await mount("/owner/activity?seq=40");
		expect(byRole("dialog", "Projects/plan.md")).toBeTruthy();
		expect(document.activeElement?.tagName).not.toBe("H2");
	});

	it("goes back to the list on Close after a second detail, and Back then leaves the screen", async () => {
		await mount("/owner/exports");
		await click(byRole("link", "Activity", byRole("navigation")));
		await click(byRole("link", "Projects/plan.md"));
		expect(url()).toBe("/owner/activity?seq=40");
		const entries = history.length;
		// A second detail replaces the first one: the list stays one step back.
		await click(byRole("link", "Projects/roadmap.md"));
		expect(url()).toBe("/owner/activity?seq=39");
		expect(history.length).toBe(entries);
		await click(
			byRole("button", "Close", byRole("dialog", "Projects/roadmap.md")),
		);
		expect(url()).toBe("/owner/activity");
		expect(allByRole("dialog")).toHaveLength(0);
		history.back();
		await settle();
		expect(url()).toBe("/owner/exports");
	});

	it("closes to the filtered list after a detail link from another screen and a second detail", async () => {
		await mount("/owner");
		const latest = byRole("list", "Latest changes");
		await click(byRole("link", "Projects/plan.md", latest));
		expect(url()).toBe("/owner/activity?seq=40");
		await click(byRole("link", "Projects/roadmap.md"));
		expect(url()).toBe("/owner/activity?seq=39");
		await click(
			byRole("button", "Close", byRole("dialog", "Projects/roadmap.md")),
		);
		// The entry before these details is the other screen, so the close does not go back.
		expect(url()).toBe("/owner/activity");
		expect(byRole("heading", "Activity")).toBeTruthy();
		expect(allByRole("dialog")).toHaveLength(0);
		history.back();
		await settle();
		expect(url()).toBe("/owner");
	});

	it("closes a second detail after a direct URL, with the filters of the URL", async () => {
		await mount("/owner/activity?folder=Projects&seq=40");
		await click(byRole("link", "Projects/roadmap.md"));
		expect(url()).toBe("/owner/activity?folder=Projects&seq=39");
		await click(
			byRole("button", "Close", byRole("dialog", "Projects/roadmap.md")),
		);
		expect(url()).toBe("/owner/activity?folder=Projects");
		expect(allByRole("dialog")).toHaveLength(0);
	});

	it("shows no text of an earlier opening while a detail loads again", async () => {
		const server = fakeServer();
		await mount("/owner/activity", { server });
		await click(byRole("link", "Projects/plan.md"));
		expect(textOf(byRole("dialog"))).toContain("Ship the first part");
		await click(byRole("button", "Close", byRole("dialog")));
		const slow = gate();
		server.onRead("/activity/40", slow.answer);
		await click(byRole("link", "Projects/plan.md"));
		const loading = byRole("dialog", "Projects/plan.md");
		expect(textOf(loading)).not.toContain("Ship the first part");
		expect(allByRole("list", "Changed lines", loading)).toHaveLength(0);
		slow.open(
			activityDetail(40, { state: "created", after: "A new first text.\n" }),
		);
		await settle();
		expect(diffLines(byRole("dialog"))).toEqual([
			"1 + Added A new first text.",
		]);
	});

	it("opens the detail as a dialog on a narrow window and returns the focus to the row", async () => {
		await mount("/owner/activity", { width: 834 });
		await click(byRole("link", "Projects/roadmap.md"));
		const dialog = byRole("dialog", "Projects/roadmap.md");
		expect(document.querySelectorAll("aside.vw-inspector")).toHaveLength(0);
		expect(textOf(dialog)).toContain(
			"This change moved the note or gave it a new name. The text did not change.",
		);
		expect(allByRole("status", undefined, dialog)).toHaveLength(1);
		await click(byRole("button", "Close", dialog));
		expect(allByRole("dialog")).toHaveLength(0);
		expect(document.activeElement).toBe(rowOf("39"));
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
		expect(document.activeElement).toBe(rowOf("40"));
	});

	it("returns the focus to the row when the detail window of a wide screen closes", async () => {
		await mount("/owner/activity");
		await click(byRole("link", "Archive/diagram.png"));
		await click(
			byRole("button", "Close", byRole("dialog", "Archive/diagram.png")),
		);
		expect(allByRole("dialog")).toHaveLength(0);
		expect(document.activeElement).toBe(rowOf("37"));
	});

	it("sends the filters to the server and keeps them in the URL", async () => {
		const { server } = await mount("/owner/activity");
		expect(
			Array.from(
				byRole("combobox", "Made by").querySelectorAll("option"),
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
		await choose(byRole("combobox", "Made by"), "client-agent");
		await type(byRole("textbox", "Folder"), "Projects/Año 1");
		await type(byRole("textbox", "Name or folder contains"), "road&map");
		await press("Enter", byRole("textbox", "Name or folder contains"));
		expect(url()).toBe(
			"/owner/activity?client=client-agent&folder=Projects%2FA%C3%B1o+1&q=road%26map",
		);
		expect(pageReads(server.reads).at(-1)).toBe(
			"/activity?limit=50&client=client-agent&path_prefix=Projects%2FA%C3%B1o+1&query=road%26map",
		);
		await click(byRole("button", "Clear filters"));
		expect(url()).toBe("/owner/activity");
		expect(pageReads(server.reads).at(-1)).toBe("/activity?limit=50");
		expect((byRole("textbox", "Folder") as HTMLInputElement).value).toBe("");
	});

	it("shows the filters of the URL in the controls, also for a client that no list names", async () => {
		const { server } = await mount(
			"/owner/activity?client=client-old&folder=Drafts&q=road",
		);
		expect(pageReads(server.reads)).toEqual([
			"/activity?limit=50&client=client-old&path_prefix=Drafts&query=road",
		]);
		expect((byRole("combobox", "Made by") as HTMLSelectElement).value).toBe(
			"client-old",
		);
		expect((byRole("textbox", "Folder") as HTMLInputElement).value).toBe(
			"Drafts",
		);
		expect(
			(byRole("textbox", "Name or folder contains") as HTMLInputElement).value,
		).toBe("road");
		expect(byRole("button", "Clear filters")).toBeTruthy();
	});

	it("drops the range when the filters change, and keeps an empty filter out of the URL", async () => {
		const { server } = await mount("/owner/activity?before=30&q=plan");
		await type(byRole("textbox", "Name or folder contains"), "");
		await press("Enter", byRole("textbox", "Name or folder contains"));
		expect(url()).toBe("/owner/activity");
		expect(pageReads(server.reads)).toEqual([
			"/activity?limit=50&before=30&query=plan",
			"/activity?limit=50",
		]);
	});

	it("sends a filter as the owner wrote it, with its spaces at the start and the end, and warns about them", async () => {
		const { server } = await mount("/owner/activity");
		const folder = byRole("textbox", "Folder") as HTMLInputElement;
		const query = byRole(
			"textbox",
			"Name or folder contains",
		) as HTMLInputElement;
		await type(folder, " Projects");
		await type(query, "\u00A0plan\uFEFF ");
		await press("Enter", query);
		expect(pageReads(server.reads).at(-1)).toBe(
			"/activity?limit=50&path_prefix=+Projects&query=%C2%A0plan%EF%BB%BF+",
		);
		const after = byRole(
			"textbox",
			"Name or folder contains",
		) as HTMLInputElement;
		expect(after.value).toBe("\u00A0plan\uFEFF ");
		expect(
			textOf(
				document.getElementById(
					after.getAttribute("aria-describedby") ?? "",
				) as HTMLElement,
			),
		).toBe(
			"The filter “Name or folder contains” holds characters that do not show: ⟨U+00A0⟩plan⟨U+FEFF⟩⟨U+0020⟩",
		);
		expect(
			textOf(
				document.getElementById(
					(byRole("textbox", "Folder") as HTMLInputElement).getAttribute(
						"aria-describedby",
					) ?? "",
				) as HTMLElement,
			),
		).toContain("⟨U+0020⟩Projects");
	});

	it("gives two paths that differ by plain spaces two different link names", async () => {
		const server = fakeServer();
		server.onRead(
			"/activity",
			activityPage({
				entries: [
					activityEntry({ seq: 12, path: "Projects/my  plan.md" }),
					activityEntry({ seq: 11, path: "Projects/my plan.md" }),
					activityEntry({ seq: 10, path: "Projects/plan.md " }),
					activityEntry({ seq: 9, path: "Projects/plan.md" }),
					activityEntry({ seq: 8, path: "\u05D0 /b  c.md" }),
				],
			}),
		);
		await mount("/owner/activity", { server });
		expect(
			allByRole("link", undefined, table()).map((link) => link.textContent),
		).toEqual([
			"Projects/my⟨U+0020⟩⟨U+0020⟩plan.md",
			"Projects/my plan.md",
			"Projects/plan.md⟨U+0020⟩",
			"Projects/plan.md",
			"\u05D0⟨U+0020⟩/b⟨U+0020⟩⟨U+0020⟩c.md",
		]);
		expect(rows()[0]).toContain("Hidden characters show as codes");
		expect(rows()[1]).not.toContain("Hidden characters");
	});

	it("still offers the clients of the page when the client list does not load", async () => {
		const server = fakeServer();
		server.onRead("/clients", refused("unavailable", 503));
		await mount("/owner/activity", { server });
		expect(
			Array.from(
				byRole("combobox", "Made by").querySelectorAll("option"),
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
			"/activity?limit=50&before=37",
			activityPage({
				entries: [activityEntry({ seq: 36, path: "Archive/older.md" })],
			}),
		);
		await mount("/owner/activity", { server });
		expect(allByRole("link", "Newest changes")).toHaveLength(0);
		// The list is newest first, so the next page holds the older changes.
		await click(byRole("link", "Next"));
		expect(url()).toBe("/owner/activity?before=37");
		expect(rows()).toHaveLength(1);
		expect(rows()[0]).toContain("Archive/older.md");
		expect(allByRole("link", "Next")).toHaveLength(0);
		expect(byRole("button", "Next").getAttribute("aria-disabled")).toBe("true");
		await click(byRole("link", "Newest changes"));
		expect(url()).toBe("/owner/activity");
		expect(rows()).toHaveLength(4);
	});

	it("says that a range has no match while older changes exist, and reads the next range only on request", async () => {
		const server = fakeServer();
		server.onRead("/activity", activityPage({ entries: [], next_before: 900 }));
		server.onRead(
			"/activity?limit=50&before=900&query=plan",
			activityPage({ entries: [], next_before: 400 }),
		);
		const { poll } = await mount("/owner/activity?q=plan", {
			server,
			pollInterval: 20,
		});
		expect(mainText()).toContain(
			"No change matches in this part of the history. Older changes exist. Select Search older changes.",
		);
		expect(allByRole("row")).toHaveLength(0);
		await poll();
		await poll();
		// A poll reads the same range again. It never follows the cursor.
		expect(new Set(pageReads(server.reads))).toEqual(
			new Set(["/activity?limit=50&query=plan"]),
		);
		await click(byRole("link", "Search older changes"));
		expect(url()).toBe("/owner/activity?q=plan&before=900");
		expect(pageReads(server.reads).at(-1)).toBe(
			"/activity?limit=50&before=900&query=plan",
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
			"The service searched one part of the history. Older changes can match. Select Search older changes.",
		);
		expect(byRole("link", "Next").getAttribute("href")).toBe(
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
		const gone = byRole("dialog", "Projects/plan.md");
		expect(textOf(gone)).toContain(
			"This change is not in the history. The history keeps a change for about 30 days.",
		);
		expect(allByRole("button", "Try again", gone)).toHaveLength(0);
		// The list still shows, because the detail has its own read.
		expect(rows()).toHaveLength(4);

		server.onRead("/activity/39", failed({ kind: "offline" }));
		await click(byRole("link", "Projects/roadmap.md"));
		const offline = byRole("dialog", "Projects/roadmap.md");
		expect(textOf(byRole("alert", undefined, offline))).toContain(
			"The details did not load.",
		);
		server.onRead("/activity/39", activityDetail(39));
		await click(byRole("button", "Try again", offline));
		expect(detailReads(server.reads)).toEqual([
			"/activity/40",
			"/activity/39",
			"/activity/39",
		]);
		expect(textOf(byRole("dialog", "Projects/roadmap.md"))).toContain(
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
		const detail = byRole("dialog", "Projects/roadmap.md");
		expect(textOf(detail)).toContain("The text did not change.");
		expect(textOf(detail)).not.toContain("Ship the first part");
	});

	it("names a detail by its change number when no data gives its path", async () => {
		const server = fakeServer();
		server.onRead("/activity/7", refused("not_found", 404));
		await mount("/owner/activity?seq=7", { server });
		expect(byRole("dialog", "Change 7")).toBeTruthy();
	});

	it("shows the version state when an answer does not match the contract", async () => {
		const server = fakeServer();
		server.onRead("/activity", failed({ kind: "mismatch", status: 200 }));
		await mount("/owner/activity", { server });
		expect(mainText()).toContain(
			"The console and the service have different versions",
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
			"Projects/plan.md Creación o edición Studio laptop 2026-01-15 11:58",
		);
		expect(rows()[2]).toContain("Eliminación Consola del propietario");
		const detail = byRole("dialog", "Projects/plan.md");
		expect(textOf(detail)).toContain(
			"Líneas añadidas: 2. Líneas eliminadas: 1.",
		);
		expect(
			Array.from(byRole("list", "Líneas cambiadas", detail).children, textOf),
		).toContain("3 − Eliminada Ship the first part.");
		expect(byRole("button", "Filtros")).toBeTruthy();
		expect(allByRole("button", "Aplicar filtros")).toHaveLength(0);
	});
});

describe("automatic filters of the activity screen", () => {
	/** The filter form. */
	const form = () => document.querySelector("form.vw-filters") as HTMLElement;
	/** The folder field. */
	const folderField = () => byRole("textbox", "Folder") as HTMLInputElement;
	/** The field of the path text. */
	const queryField = () =>
		byRole("textbox", "Name or folder contains") as HTMLInputElement;
	/** Text of the polite live region of the filters. */
	const said = () => textOf(byRole("status", undefined, form()));

	/** Write a value in a field, as typing does, without a wait of the real clock. */
	async function key(element: HTMLInputElement, value: string): Promise<void> {
		await act(async () => {
			element.value = value;
			element.dispatchEvent(new Event("input", { bubbles: true }));
		});
	}

	/** Let the fake clock run, with the promises and the renders that follow. */
	async function advance(milliseconds: number): Promise<void> {
		await act(async () => {
			await vi.advanceTimersByTimeAsync(milliseconds);
		});
		await act(async () => {
			await vi.advanceTimersByTimeAsync(0);
		});
	}

	it("applies a text filter 300 ms after the last key, and not before", async () => {
		const { server } = await mount("/owner/activity");
		vi.useFakeTimers();
		await key(folderField(), "Pro");
		await advance(200);
		await key(folderField(), "Projects");
		await advance(299);
		// The second key started the wait again.
		expect(url()).toBe("/owner/activity");
		expect(pageReads(server.reads)).toEqual(["/activity?limit=50"]);
		await advance(1);
		expect(url()).toBe("/owner/activity?folder=Projects");
		expect(pageReads(server.reads)).toEqual([
			"/activity?limit=50",
			"/activity?limit=50&path_prefix=Projects",
		]);
		expect(allByRole("button", "Apply filters")).toHaveLength(0);
	});

	it("applies a text filter at once on Enter, and one time only", async () => {
		const { server } = await mount("/owner/activity");
		vi.useFakeTimers();
		await key(queryField(), "plan");
		await act(async () => {
			queryField().dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Enter",
					bubbles: true,
					cancelable: true,
				}),
			);
		});
		await advance(0);
		expect(url()).toBe("/owner/activity?q=plan");
		await advance(1_000);
		expect(pageReads(server.reads)).toEqual([
			"/activity?limit=50",
			"/activity?limit=50&query=plan",
		]);
	});

	it("applies the client at once, with the text that waits", async () => {
		const { server } = await mount("/owner/activity");
		vi.useFakeTimers();
		await key(folderField(), "Projects");
		await act(async () => {
			const client = byRole("combobox", "Made by") as HTMLSelectElement;
			client.value = "client-agent";
			client.dispatchEvent(new Event("change", { bubbles: true }));
		});
		await advance(0);
		expect(url()).toBe("/owner/activity?client=client-agent&folder=Projects");
		await advance(1_000);
		expect(pageReads(server.reads)).toEqual([
			"/activity?limit=50",
			"/activity?limit=50&client=client-agent&path_prefix=Projects",
		]);
	});

	it("replaces the history entry, so Back leaves the screen and a reload keeps the filters", async () => {
		await mount("/owner");
		await click(byRole("link", "Activity", byRole("navigation")));
		const entries = history.length;
		await choose(byRole("combobox", "Made by"), "client-laptop");
		await type(folderField(), "Projects");
		await press("Enter", folderField());
		await type(queryField(), "plan");
		await press("Enter", queryField());
		expect(url()).toBe(
			"/owner/activity?client=client-laptop&folder=Projects&q=plan",
		);
		expect(history.length).toBe(entries);
		history.back();
		await settle();
		expect(url()).toBe("/owner");
		// A reload and a shared link read the filters from the URL.
		const { server } = await mount(
			"/owner/activity?client=client-laptop&folder=Projects&q=plan",
		);
		expect(folderField().value).toBe("Projects");
		expect(pageReads(server.reads)).toEqual([
			"/activity?limit=50&client=client-laptop&path_prefix=Projects&query=plan",
		]);
	});

	it("returns to the first page when a filter changes, and keeps the page size", async () => {
		const { server } = await mount("/owner/activity?q=plan&before=30&size=100");
		await choose(byRole("combobox", "Made by"), "client-agent");
		expect(url()).toBe("/owner/activity?client=client-agent&q=plan&size=100");
		expect(pageReads(server.reads).at(-1)).toBe(
			"/activity?limit=100&client=client-agent&query=plan",
		);
	});

	it("drops the answer of an earlier filter that arrives late", async () => {
		const server = fakeServer();
		const slow = gate();
		const late = activityPage({
			entries: [activityEntry({ seq: 5, path: "Late/old.md" })],
		});
		const current = activityPage({
			entries: [activityEntry({ seq: 6, path: "Current/new.md" })],
		});
		await mount("/owner/activity", { server });
		server.onRead("/activity", (_body: unknown, path: string) =>
			path.includes("query=old") ? slow.answer() : current,
		);
		await type(queryField(), "old");
		await press("Enter", queryField());
		// The read of the first filter is open, and the rows of the first load still show.
		expect(pageReads(server.reads)).toEqual([
			"/activity?limit=50",
			"/activity?limit=50&query=old",
		]);
		expect(rows()).toHaveLength(4);
		await type(queryField(), "new");
		await press("Enter", queryField());
		// Both reads started before the first one ends.
		expect(pageReads(server.reads)).toEqual([
			"/activity?limit=50",
			"/activity?limit=50&query=old",
			"/activity?limit=50&query=new",
		]);
		expect(rows()).toEqual([
			expect.stringContaining("Current/new.md") as unknown as string,
		]);
		slow.open(late);
		await settle();
		expect(url()).toBe("/owner/activity?q=new");
		expect(mainText()).not.toContain("Late/old.md");
		expect(rows()).toHaveLength(1);
	});

	it("blocks the pager and the rows while the rows belong to an earlier filter", async () => {
		const server = fakeServer();
		server.onRead("/activity", activityPage({ next_before: 37 }));
		await mount("/owner/activity?before=90", { server });
		const slow = gate();
		server.onRead("/activity", slow.answer);
		await type(queryField(), "roadmap");
		await press("Enter", queryField());
		expect(rows()).toHaveLength(4);
		// A cursor of the earlier filter must not mix with the new filter.
		expect(allByRole("link", "Next")).toHaveLength(0);
		expect(blocked(byRole("button", "Next"))).toBe(true);
		expect(allByRole("link", "Newest changes")).toHaveLength(0);
		const size = byRole("combobox", "Rows per page") as HTMLSelectElement;
		expect(size.getAttribute("aria-disabled")).toBe("true");
		await choose(size, "100");
		expect(url()).toBe("/owner/activity?q=roadmap");
		expect(size.value).toBe("50");
		// A row of the earlier filter opens no detail, by a click or by Enter.
		expect(allByRole("link", undefined, table())).toHaveLength(0);
		const row = rowOf("40");
		expect(row.getAttribute("aria-disabled")).toBe("true");
		await click(row);
		await press("Enter", row);
		expect(allByRole("dialog")).toHaveLength(0);
		expect(url()).toBe("/owner/activity?q=roadmap");
		expect(detailReads(server.reads)).toEqual([]);
		slow.open(activityPage({ next_before: 37 }));
		await settle();
		expect(byRole("link", "Next").getAttribute("href")).toBe(
			"/owner/activity?q=roadmap&before=37",
		);
		expect(rowOf("40").hasAttribute("aria-disabled")).toBe(false);
		expect(size.hasAttribute("aria-disabled")).toBe(false);
		await click(byRole("link", "Projects/plan.md"));
		expect(byRole("dialog", "Projects/plan.md")).toBeTruthy();
	});

	it("does not return to Activity when the wait of a text filter ends after the owner left", async () => {
		await mount("/owner/activity");
		vi.useFakeTimers();
		await key(folderField(), "Projects");
		await advance(299);
		// No wait here: the timer must lose also before the screen leaves the page.
		byRole("link", "Clients", byRole("navigation")).click();
		vi.advanceTimersByTime(1);
		await advance(1_000);
		expect(url()).toBe("/owner/clients");
		expect(byRole("heading", "Connected clients").tagName).toBe("H1");
	});

	it("does not put a text that waits over the clear action of the empty result", async () => {
		const server = fakeServer();
		server.onRead("/activity", activityPage({ entries: [] }));
		await mount("/owner/activity?q=zzz", { server });
		vi.useFakeTimers();
		await key(queryField(), "zzzz");
		await advance(299);
		const empty = document.querySelector(".vw-empty") as HTMLElement;
		byRole("button", "Clear filters", empty).click();
		vi.advanceTimersByTime(1);
		await advance(1_000);
		expect(url()).toBe("/owner/activity");
		expect(queryField().value).toBe("");
		expect(pageReads(server.reads).at(-1)).toBe("/activity?limit=50");
	});

	it("does not put a text that waits over the place that Back opens", async () => {
		await mount("/owner/exports");
		await click(byRole("link", "Activity", byRole("navigation")));
		vi.useFakeTimers();
		await key(queryField(), "plan");
		await advance(299);
		history.back();
		await advance(1_000);
		expect(url()).toBe("/owner/exports");
	});

	it("keeps a detail open while a text filter waits, and applies the filter when the detail closes", async () => {
		const { server } = await mount("/owner/activity");
		vi.useFakeTimers();
		await key(queryField(), "plan");
		await advance(100);
		await act(async () => {
			byRole("link", "Projects/roadmap.md").click();
		});
		await advance(1_000);
		// The wait ended behind the detail. The detail stays, and the list did not change.
		const detail = byRole("dialog", "Projects/roadmap.md");
		expect(url()).toBe("/owner/activity?seq=39");
		expect(pageReads(server.reads)).toEqual(["/activity?limit=50"]);
		expect(queryField().value).toBe("plan");
		await act(async () => {
			byRole("button", "Close", detail).click();
		});
		await advance(50);
		expect(allByRole("dialog")).toHaveLength(0);
		expect(url()).toBe("/owner/activity?q=plan");
		expect(pageReads(server.reads).at(-1)).toBe(
			"/activity?limit=50&query=plan",
		);
		expect(document.activeElement).toBe(rowOf("39"));
	});

	it("keeps the open detail when the read of another filter fails behind it", async () => {
		const server = fakeServer();
		await mount("/owner/activity?seq=40", { server });
		server.onRead("/activity", refused("unavailable", 503));
		await act(async () => {
			history.pushState(null, "", "/owner/activity?q=other&seq=40");
			dispatchEvent(new PopStateEvent("popstate"));
		});
		await settle();
		const detail = byRole("dialog", "Projects/plan.md");
		expect(textOf(detail)).toContain("Ship the first part");
		// The list behind the detail is the one that showed the detail, and it is not current.
		expect(rows()).toHaveLength(4);
		expect(table().closest("[aria-busy]")?.getAttribute("aria-busy")).toBe(
			"true",
		);
	});

	it("does not search a text that a composition did not commit", async () => {
		const { server } = await mount("/owner/activity");
		vi.useFakeTimers();
		const field = queryField();
		await act(async () => {
			field.dispatchEvent(new Event("compositionstart", { bubbles: true }));
		});
		await key(field, "nih");
		await advance(600);
		expect(url()).toBe("/owner/activity");
		expect(pageReads(server.reads)).toEqual(["/activity?limit=50"]);
		await key(field, "日本");
		await act(async () => {
			field.dispatchEvent(new Event("compositionend", { bubbles: true }));
		});
		await advance(299);
		expect(pageReads(server.reads)).toEqual(["/activity?limit=50"]);
		await advance(1);
		expect(url()).toBe("/owner/activity?q=%E6%97%A5%E6%9C%AC");
		// Some browsers send the last input event after the end of the composition.
		await act(async () => {
			field.dispatchEvent(new Event("compositionstart", { bubbles: true }));
			field.dispatchEvent(new Event("compositionend", { bubbles: true }));
		});
		await key(field, "日本語");
		await advance(300);
		expect(url()).toBe("/owner/activity?q=%E6%97%A5%E6%9C%AC%E8%AA%9E");
	});

	it("shows the busy state with a line and keeps the text of the rows at full contrast", async () => {
		const { APP_CSS } = await import("@console/app.css");
		expect(APP_CSS).not.toMatch(/aria-busy=true\][^{]*\{[^}]*opacity/);
		expect(APP_CSS).toMatch(
			/\.vw-feed\[aria-busy=true\]:before\{[^}]*background:var\(--vw-accent\)/,
		);
	});

	it("keeps the rows while the new filter loads, and never shows them for a filter that failed", async () => {
		const server = fakeServer();
		const slow = gate();
		await mount("/owner/activity", { server });
		server.onRead("/activity", slow.answer);
		await type(folderField(), "Bad");
		await press("Enter", folderField());
		// The rows of the earlier filter stay, marked as not current, until the answer arrives.
		expect(rows()).toHaveLength(4);
		const stale = table().closest("[aria-busy]") as HTMLElement;
		expect(stale.getAttribute("aria-busy")).toBe("true");
		expect(rowOf("40").getAttribute("aria-disabled")).toBe("true");
		slow.open(refused("unavailable", 503));
		await settle();
		expect(allByRole("row")).toHaveLength(0);
		expect(mainText()).toContain("The service is not available");
		expect(folderField().value).toBe("Bad");
	});

	it("keeps the focus in the row count control while the new page size loads", async () => {
		const server = fakeServer();
		const slow = gate();
		await mount("/owner/activity?q=plan&before=30", { server });
		server.onRead("/activity", slow.answer);
		const size = byRole("combobox", "Rows per page");
		size.focus();
		await choose(size, "100");
		expect(url()).toBe("/owner/activity?q=plan&size=100");
		expect(document.activeElement).toBe(size);
		slow.open(activityPage());
		await settle();
		expect(document.activeElement).toBe(byRole("combobox", "Rows per page"));
		expect(table().closest("[aria-busy]")?.getAttribute("aria-busy")).toBe(
			"false",
		);
	});

	it("sends the current filters at each poll", async () => {
		const { server, poll } = await mount("/owner/activity", {
			pollInterval: 20,
		});
		await type(folderField(), "Projects");
		await press("Enter", folderField());
		const before = pageReads(server.reads).length;
		await poll();
		const later = pageReads(server.reads).slice(before);
		expect(later.length).toBeGreaterThan(0);
		expect(new Set(later)).toEqual(
			new Set(["/activity?limit=50&path_prefix=Projects"]),
		);
	});

	it("shows one clear control and the count of active filters only while a filter is active", async () => {
		const { server } = await mount("/owner/activity");
		expect(allByRole("button", "Clear filters")).toHaveLength(0);
		expect(form().querySelector(".vw-filter-count")).toBeNull();
		await choose(byRole("combobox", "Made by"), "client-agent");
		expect(textOf(form().querySelector(".vw-filter-count") as Element)).toBe(
			"1 active",
		);
		// The count follows the controls, also before the wait of a text filter ends.
		await type(folderField(), "Projects");
		expect(textOf(form().querySelector(".vw-filter-count") as Element)).toBe(
			"2 active",
		);
		await press("Enter", folderField());
		expect(allByRole("button", "Clear filters", form())).toHaveLength(1);
		await click(byRole("button", "Clear filters", form()));
		expect(url()).toBe("/owner/activity");
		expect(pageReads(server.reads).at(-1)).toBe("/activity?limit=50");
		expect(folderField().value).toBe("");
		expect((byRole("combobox", "Made by") as HTMLSelectElement).value).toBe("");
		expect(allByRole("button", "Clear filters")).toHaveLength(0);
		expect(form().querySelector(".vw-filter-count")).toBeNull();
		// The control left the page, so the focus goes to a control that stays.
		expect(form().contains(document.activeElement)).toBe(true);
		// Back shows the filters again, in the URL and in the controls.
		history.back();
		await settle();
		expect(url()).toBe("/owner/activity?client=client-agent&folder=Projects");
		expect(folderField().value).toBe("Projects");
	});

	it("clears a text that still waits, and does not apply it later", async () => {
		const { server } = await mount("/owner/activity");
		vi.useFakeTimers();
		await key(folderField(), "Projects");
		await act(async () => {
			byRole("button", "Clear filters", form()).click();
		});
		await advance(1_000);
		expect(folderField().value).toBe("");
		expect(url()).toBe("/owner/activity");
		expect(pageReads(server.reads)).toEqual(["/activity?limit=50"]);
	});

	it("folds the filters of a phone into one control with the active count", async () => {
		await mount("/owner/activity?folder=Projects&q=plan", { width: 390 });
		const toggle = byRole("button", "Filters", form());
		const panel = document.getElementById(
			toggle.getAttribute("aria-controls") ?? "",
		) as HTMLElement;
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(panel.dataset.open).toBe("false");
		expect(panel.contains(folderField())).toBe(true);
		expect(panel.contains(byRole("combobox", "Made by"))).toBe(true);
		// The count is the description of the control, and the clear control is outside the fold.
		expect(
			textOf(
				document.getElementById(
					toggle.getAttribute("aria-describedby") ?? "",
				) as HTMLElement,
			),
		).toBe("2 active");
		expect(panel.contains(byRole("button", "Clear filters", form()))).toBe(
			false,
		);
		await click(toggle);
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		expect(panel.dataset.open).toBe("true");
		// A filter change keeps the fold open.
		await type(folderField(), "Drafts");
		await press("Enter", folderField());
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		await click(toggle);
		expect(panel.dataset.open).toBe("false");
	});

	it("hides the fold of a closed phone control and shows each field on a wide window", async () => {
		const { APP_CSS } = await import("@console/app.css");
		// The rule of the fold and the control that opens it belong to the phone layout only.
		const start = APP_CSS.indexOf("@media (max-width:700px)");
		const wide = APP_CSS.slice(0, start);
		const phone = APP_CSS.slice(start);
		expect(phone).toContain(".vw-filter-panel[data-open=false]{display:none}");
		expect(phone).toContain(".vw-filter-toggle{display:inline-flex}");
		expect(wide).not.toContain("[data-open=false]");
		expect(wide).toContain(".vw-filter-toggle{display:none}");
		expect(wide).toContain(".vw-filter-panel{display:contents}");
	});

	it("says that no change matches the filters and offers to clear them, and not for an empty history", async () => {
		const server = fakeServer();
		server.onRead("/activity", activityPage({ entries: [] }));
		await mount("/owner/activity", { server });
		expect(mainText()).toContain("The history has no change.");
		expect(allByRole("button", "Clear filters")).toHaveLength(0);
		await type(folderField(), "Nowhere");
		await press("Enter", folderField());
		const empty = document.querySelector(".vw-empty") as HTMLElement;
		expect(textOf(empty)).toContain("No change matches these filters.");
		expect(mainText()).not.toContain("The history has no change.");
		await click(byRole("button", "Clear filters", empty));
		expect(url()).toBe("/owner/activity");
		expect(mainText()).toContain("The history has no change.");
	});

	it("says the result count in a polite live region after a filter change, and keeps the focus in the field", async () => {
		const server = fakeServer();
		await mount("/owner/activity", { server });
		const status = byRole("status", undefined, form());
		expect(status.getAttribute("aria-live")).toBe("polite");
		// The first load is not a filter change.
		expect(said()).toBe("");
		const field = queryField();
		field.focus();
		await type(field, "plan");
		await press("Enter", field);
		expect(said()).toBe("4 changes on this page.");
		expect(document.activeElement).toBe(field);
		expect(queryField()).toBe(field);
		server.onRead(
			"/activity",
			activityPage({ entries: [activityEntry({ seq: 3 })] }),
		);
		await type(field, "plans");
		await press("Enter", field);
		expect(said()).toBe("1 change on this page.");
		server.onRead("/activity", activityPage({ entries: [] }));
		await type(field, "none");
		await press("Enter", field);
		expect(said()).toBe("No change matches these filters.");
		expect(document.activeElement).toBe(field);
	});

	it("gives each control a label and the form a name", async () => {
		await mount("/owner/activity");
		expect(form().getAttribute("role")).toBe("search");
		expect(form().getAttribute("aria-label")).toBe("Filters");
		expect(byRole("combobox", "Made by")).toBeTruthy();
		expect(folderField()).toBeTruthy();
		expect(queryField()).toBeTruthy();
	});

	it("shows the filter texts in Spanish", async () => {
		document.documentElement.lang = "es";
		await mount("/owner/activity?folder=Projects&q=plan");
		expect(textOf(form().querySelector(".vw-filter-count") as Element)).toBe(
			"2 activos",
		);
		expect(byRole("button", "Quitar filtros", form())).toBeTruthy();
		await type(
			byRole("textbox", "El nombre o la carpeta contiene") as HTMLInputElement,
			"road",
		);
		await press(
			"Enter",
			byRole("textbox", "El nombre o la carpeta contiene") as HTMLInputElement,
		);
		expect(said()).toBe("4 cambios en esta página.");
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
			"Projects/plan.md Created or edited · Studio laptop · 2026-01-15 11:58",
			"Projects/roadmap.md Moved or renamed · Research agent with a long descriptive name · 2026-01-15 11:00",
			"Agents/Memory/general/old-rule.md Deleted · Owner console · 2026-01-15 10:00",
			"Archive/diagram.png Created or edited · client-gone · 2026-01-14 12:00",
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
		expect(mainText()).toContain("Requests by hour");
		expect(server.reads).toContain(clients() ? "/clients" : "");
	});

	it("shows the other parts while its read does not answer, and then its changes", async () => {
		const server = fakeServer();
		const slow = gate();
		server.onRead("/activity", slow.answer);
		await mount("/owner", { server });
		expect(byRole("heading", "Devices")).toBeTruthy();
		expect(mainText()).toContain("Requests by hour");
		expect(allByRole("list", "Latest changes")).toHaveLength(0);
		expect(textOf(section())).toContain("Loading");
		slow.open(activityPage());
		await settle();
		expect(byRole("list", "Latest changes").children).toHaveLength(4);
	});

	it("keeps the other parts when its answer does not match the contract", async () => {
		const server = fakeServer();
		server.onRead("/activity", failed({ kind: "mismatch", status: 200 }));
		await mount("/owner", { server });
		expect(textOf(section())).toContain("This part did not load.");
		expect(byRole("heading", "Devices")).toBeTruthy();
		expect(mainText()).toContain("Requests by hour");
		expect(allByRole("button", "Reload the page")).toHaveLength(0);
	});

	it("reads its changes again at the interval, in its own read", async () => {
		const server = fakeServer();
		const { poll } = await mount("/owner", { server, pollInterval: 20 });
		server.onRead(
			"/activity",
			activityPage({
				entries: [activityEntry({ seq: 41, path: "Inbox/new-note.md" })],
			}),
		);
		await poll();
		await poll();
		expect(pageReads(server.reads).length).toBeGreaterThanOrEqual(2);
		expect(textOf(byRole("list", "Latest changes"))).toContain(
			"Inbox/new-note.md",
		);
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
			"Photos/⟨U+202E⟩gpj.exe Hidden characters show as codes",
		);
		expect(
			nameOf(byRole("link", undefined, byRole("list", "Latest changes"))),
		).toBe("Photos/⟨U+202E⟩gpj.exe");
		expect(document.body.textContent).not.toContain("\u202E");
	});
});
