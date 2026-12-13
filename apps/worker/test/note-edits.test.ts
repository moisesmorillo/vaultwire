import {
	applyNoteEdit,
	applyReplacements,
	setTask,
} from "@worker/application/note-edits";
import { describe, expect, it } from "vitest";

describe("applyReplacements", () => {
	it("replaces one exact unique match and keeps CRLF bytes", () => {
		expect(
			applyReplacements("# T\r\n- [ ] a\r\n- [ ] b\r\n", [
				{ old_string: "- [ ] b", new_string: "- [x] b" },
			]),
		).toEqual({
			ok: true,
			changes: [
				{
					edit_index: 0,
					match_count: 1,
					regions: [
						{
							offset: 14,
							length: 7,
							text: "- [x] b",
							before: "# T\r\n- [ ] a\r\n",
							after: "\r\n",
						},
					],
				},
			],
			content: "# T\r\n- [ ] a\r\n- [x] b\r\n",
		});
	});

	it("reports the index of a missing match", () => {
		expect(
			applyReplacements("alpha beta", [
				{ old_string: "alpha", new_string: "ALPHA" },
				{ old_string: "gamma", new_string: "GAMMA" },
			]),
		).toEqual({
			ok: false,
			failure: { kind: "match_not_found", edit_index: 1 },
		});
	});

	it("refuses multiple matches without replace_all and replaces all with it", () => {
		expect(
			applyReplacements("x-x-x", [{ old_string: "x", new_string: "y" }]),
		).toEqual({
			ok: false,
			failure: { kind: "match_not_unique", edit_index: 0, match_count: 3 },
		});
		expect(
			applyReplacements("x-x-x", [
				{ old_string: "x", new_string: "y", replace_all: true },
			]),
		).toEqual({ ok: true, changes: expect.any(Array), content: "y-y-y" });
	});

	it("applies an ordered list on the evolving text", () => {
		expect(
			applyReplacements("one two", [
				{ old_string: "one", new_string: "three" },
				{ old_string: "three two", new_string: "done" },
			]),
		).toEqual({ ok: true, changes: expect.any(Array), content: "done" });
	});

	it("matches exact code units without Unicode or case normalization", () => {
		const composed = "café";
		expect(
			applyReplacements(composed, [{ old_string: "café", new_string: "x" }]),
		).toMatchObject({ ok: false, failure: { kind: "match_not_found" } });
		expect(
			applyReplacements("Word", [{ old_string: "word", new_string: "x" }]),
		).toMatchObject({ ok: false });
	});

	it("does not interpret replacement patterns", () => {
		expect(
			applyReplacements("a", [{ old_string: "a", new_string: "$&$&$'" }]),
		).toEqual({ ok: true, changes: expect.any(Array), content: "$&$&$'" });
		expect(
			applyReplacements("a a", [
				{ old_string: "a", new_string: "$1", replace_all: true },
			]),
		).toEqual({ ok: true, changes: expect.any(Array), content: "$1 $1" });
	});
});

describe("setTask", () => {
	const note = [
		"---",
		"title: Tasks",
		"- [ ] Ship release",
		"---",
		"# Today",
		"- [ ] Ship release",
		"- [ ] Ship release notes ^notes-1",
		"* [x] Write report ✅ 2026-12-01",
		"```",
		"- [ ] Ship release",
		"```",
		"  1. [ ] Numbered task",
		"2) [X] Other numbered",
		"> - [ ] Quoted task",
		"",
	].join("\n");

	it("selects the exact description outside frontmatter and fenced code", () => {
		const result = setTask(note, { text: "Ship release" }, true, "2026-12-12");
		expect(result).toEqual({
			ok: true,
			changes: expect.any(Array),
			content: note.replace(
				"# Today\n- [ ] Ship release\n",
				"# Today\n- [x] Ship release ✅ 2026-12-12\n",
			),
		});
	});

	it("does not select a task whose text only contains the selector", () => {
		expect(
			setTask(
				"- [ ] Ship release notes\n",
				{ text: "Ship release" },
				true,
				"2026-12-12",
			),
		).toEqual({ ok: false, failure: { kind: "task_not_found" } });
	});

	it("matches the selector case-sensitively after trimming", () => {
		expect(setTask(note, { text: "ship release" }, true, "2026-12-12")).toEqual(
			{ ok: false, failure: { kind: "task_not_found" } },
		);
		expect(
			setTask("- [ ]   Padded  \n", { text: "Padded" }, true, "2026-12-12"),
		).toEqual({
			ok: true,
			changes: expect.any(Array),
			content: "- [x]   Padded ✅ 2026-12-12  \n",
		});
	});

	it("inserts the done date before a trailing block id", () => {
		expect(setTask(note, { block_id: "notes-1" }, true, "2026-12-12")).toEqual({
			ok: true,
			changes: expect.any(Array),
			content: note.replace(
				"- [ ] Ship release notes ^notes-1",
				"- [x] Ship release notes ✅ 2026-12-12 ^notes-1",
			),
		});
	});

	it("undoes a done task and removes its done date", () => {
		expect(
			setTask(note, { text: "Write report" }, false, "2026-12-12"),
		).toEqual({
			ok: true,
			changes: expect.any(Array),
			content: note.replace(
				"* [x] Write report ✅ 2026-12-01",
				"* [ ] Write report",
			),
		});
		const done = setTask(note, { block_id: "notes-1" }, true, "2026-12-12");
		if (!done.ok) throw new Error("expected toggle");
		expect(
			setTask(done.content, { block_id: "notes-1" }, false, "2026-12-13"),
		).toEqual({ ok: true, changes: expect.any(Array), content: note });
	});

	it("finds a body task when frontmatter holds a fence opener", () => {
		const fenced =
			"---\n# Tasks\nnote: |\n  ```\n---\n# Tasks\n- [ ] ship it\n";
		expect(setTask(fenced, { text: "ship it" }, true, "2026-12-12")).toEqual({
			ok: true,
			changes: expect.any(Array),
			content: fenced.replace("- [ ] ship it", "- [x] ship it ✅ 2026-12-12"),
		});
	});

	it("removes a done date that is not last on undo", () => {
		const line = "- [x] Do X ✅ 2026-01-01 📅 2026-01-05\n";
		expect(
			setTask(line, { text: "Do X 📅 2026-01-05" }, false, "2026-12-12"),
		).toEqual({
			ok: true,
			changes: expect.any(Array),
			content: "- [ ] Do X 📅 2026-01-05\n",
		});
		expect(
			setTask(
				"- [x] ✅ 2026-01-01 Do X ^a-1\n",
				{ block_id: "a-1" },
				false,
				"2026-12-12",
			),
		).toEqual({
			ok: true,
			changes: expect.any(Array),
			content: "- [ ] Do X ^a-1\n",
		});
	});

	it("replaces a stale done date instead of adding a second one", () => {
		expect(
			setTask(
				"- [ ] Do X ✅ 2026-01-01 📅 2026-01-05 ^a-1\n",
				{ text: "Do X 📅 2026-01-05" },
				true,
				"2026-12-12",
			),
		).toEqual({
			ok: true,
			changes: expect.any(Array),
			content: "- [x] Do X ✅ 2026-12-12 📅 2026-01-05 ^a-1\n",
		});
		expect(
			setTask(
				"- [ ] Do X ✅ 2026-01-01 ✅ 2026-01-02\n",
				{ text: "Do X" },
				true,
				"2026-12-12",
			),
		).toEqual({
			ok: true,
			changes: expect.any(Array),
			content: "- [x] Do X ✅ 2026-12-12\n",
		});
	});

	it("matches the text selector with a done date anywhere removed", () => {
		expect(
			setTask(
				"- [x] Pay ✅ 2026-01-01 rent\n",
				{ text: "Pay rent" },
				false,
				"2026-12-12",
			),
		).toEqual({
			ok: true,
			changes: expect.any(Array),
			content: "- [ ] Pay rent\n",
		});
	});

	it("reports an unchanged task without content", () => {
		expect(
			setTask(note, { text: "Other numbered" }, true, "2026-12-12"),
		).toEqual({ ok: false, failure: { kind: "task_unchanged" } });
	});

	it("supports numbered and quoted task items", () => {
		expect(
			setTask(note, { text: "Numbered task" }, true, "2026-12-12"),
		).toMatchObject({ ok: true });
		expect(setTask(note, { text: "Quoted task" }, true, "2026-12-12")).toEqual({
			ok: true,
			changes: expect.any(Array),
			content: note.replace(
				"> - [ ] Quoted task",
				"> - [x] Quoted task ✅ 2026-12-12",
			),
		});
	});

	it("refuses an ambiguous selector with its match count", () => {
		expect(
			setTask(
				"- [ ] Same\n- [x] Same ✅ 2026-01-01\n",
				{ text: "Same" },
				true,
				"2026-12-12",
			),
		).toEqual({
			ok: false,
			failure: { kind: "task_not_unique", match_count: 2 },
		});
	});

	it("ignores lines that are not task items", () => {
		expect(
			setTask(
				"Ship release\n- Ship release\n-[ ] Ship release\n",
				{ text: "Ship release" },
				true,
				"2026-12-12",
			),
		).toEqual({ ok: false, failure: { kind: "task_not_found" } });
	});
});

describe("applyNoteEdit", () => {
	it("dispatches each edit kind to its pure transform", () => {
		expect(
			applyNoteEdit(
				"- [ ] a",
				{ kind: "set_task", selector: { text: "a" }, done: true },
				"2026-12-12",
			),
		).toEqual({
			ok: true,
			changes: expect.any(Array),
			content: "- [x] a ✅ 2026-12-12",
		});
		expect(
			applyNoteEdit(
				"- [ ] a",
				{
					kind: "set_task",
					selector: { text: "a" },
					done: true,
					date: "2026-01-02",
				},
				"2026-12-12",
			),
		).toEqual({
			ok: true,
			changes: expect.any(Array),
			content: "- [x] a ✅ 2026-01-02",
		});
		expect(
			applyNoteEdit(
				"abc",
				{
					kind: "replace",
					replacements: [{ old_string: "b", new_string: "B" }],
				},
				"2026-12-12",
			),
		).toEqual({ ok: true, changes: expect.any(Array), content: "aBc" });
	});
});
