import {
	type EditChange,
	type EditChanges,
	EditChangesSchema,
	MAX_EDIT_CHANGE_REGIONS_PER_EDIT,
	MAX_EDIT_CHANGES_BYTES,
} from "@vaultwire/protocol";
import { EditEvidenceTracker } from "@worker/application/edit-evidence";
import { applyReplacements, setTask } from "@worker/application/note-edits";
import {
	appendTextUnderHeadingAt,
	appendUnderHeadingWithChanges,
} from "@worker/application/text-files";
import { describe, expect, it } from "vitest";

/**
 * Return the change evidence of a successful transform, or fail the test.
 * It also checks the evidence against the canonical bounded schema.
 */
function changesOf(
	result: { ok: true; changes?: EditChanges } | { ok: false },
): EditChanges {
	if (!result.ok || result.changes === undefined)
		throw new Error(`Expected change evidence: ${JSON.stringify(result)}`);
	return EditChangesSchema.parse(result.changes);
}

/** Assert that each untruncated region text equals its final-note range and its context. */
function expectExactRegions(content: string, change: EditChange) {
	for (const region of change.regions) {
		expect(content.slice(region.offset, region.offset + region.length)).toBe(
			region.text,
		);
		expect(content.slice(0, region.offset).endsWith(region.before)).toBe(true);
		expect(
			content.slice(region.offset + region.length).startsWith(region.after),
		).toBe(true);
	}
}

describe("replace_in_note change evidence", () => {
	it("reports final coordinates after a growing replace_all", () => {
		const result = applyReplacements("a-a-a", [
			{ old_string: "a", new_string: "xyz", replace_all: true },
		]);
		const [change] = changesOf(result);
		expect(result).toMatchObject({ content: "xyz-xyz-xyz" });
		expect(change).toEqual({
			edit_index: 0,
			match_count: 3,
			regions: [
				{ offset: 0, length: 3, text: "xyz", before: "", after: "-xyz-xyz" },
				{ offset: 4, length: 3, text: "xyz", before: "xyz-", after: "-xyz" },
				{ offset: 8, length: 3, text: "xyz", before: "xyz-xyz-", after: "" },
			],
		});
	});

	it("reports final coordinates after a shrinking replace_all", () => {
		const result = applyReplacements("abc abc abc", [
			{ old_string: "abc", new_string: "z", replace_all: true },
		]);
		const content = result.ok ? result.content : "";
		const [change] = changesOf(result);
		expect(change?.regions.map((region) => region.offset)).toEqual([0, 2, 4]);
		if (change) expectExactRegions(content, change);
	});

	it("keeps 16 regions for one edit, counts every match, and marks the entry truncated", () => {
		const result = applyReplacements("x,".repeat(20), [
			{ old_string: "x", new_string: "y", replace_all: true },
		]);
		const [change] = changesOf(result);
		expect(change?.match_count).toBe(20);
		expect(change?.regions).toHaveLength(MAX_EDIT_CHANGE_REGIONS_PER_EDIT);
		expect(change?.truncated).toBe(true);
	});

	it("keeps 64 regions for one operation across five edits", () => {
		const content = ["A", "B", "C", "D", "E"]
			.map((token) => `${token} `.repeat(16))
			.join("");
		const result = applyReplacements(
			content,
			["A", "B", "C", "D", "E"].map((token) => ({
				old_string: token,
				new_string: token.toLowerCase(),
				replace_all: true,
			})),
		);
		const changes = changesOf(result);
		expect(changes.map((change) => change.regions.length)).toEqual([
			16, 16, 16, 16, 0,
		]);
		expect(changes.slice(0, 4).every((change) => !change.truncated)).toBe(true);
		expect(changes[4]).toEqual({
			edit_index: 4,
			match_count: 16,
			regions: [],
			truncated: true,
		});
	});

	it("cuts a region at 512 code points on a code-point boundary", () => {
		const result = applyReplacements(`${"😀".repeat(100)}X tail`, [
			{ old_string: "X", new_string: "😀".repeat(600) },
		]);
		const [change] = changesOf(result);
		const [region] = change?.regions ?? [];
		expect(change?.truncated).toBe(true);
		expect(region?.length).toBe(1_200);
		expect(region?.before).toBe("😀".repeat(64));
		expect(region?.after).toBe(" tail");
		expect(region?.text).toBe("😀".repeat(512 - 64 - 5));
	});

	it("keeps the serialized evidence under 16 KiB with escape-heavy text", () => {
		const heavy = "\u0001".repeat(400);
		const result = applyReplacements("q ".repeat(16), [
			{ old_string: "q", new_string: heavy, replace_all: true },
		]);
		const changes = changesOf(result);
		expect(
			new TextEncoder().encode(JSON.stringify(changes)).byteLength,
		).toBeLessThanOrEqual(MAX_EDIT_CHANGES_BYTES);
		expect(changes[0]?.regions.length).toBeGreaterThan(0);
		expect(changes[0]?.regions.length).toBeLessThan(16);
		expect(changes[0]?.truncated).toBe(true);
	});

	it("supersedes an earlier entry whose text a later edit changes", () => {
		const result = applyReplacements("one two", [
			{ old_string: "one", new_string: "uno" },
			{ old_string: "uno two", new_string: "done" },
		]);
		expect(changesOf(result)).toEqual([
			{ edit_index: 0, match_count: 1, regions: [], superseded: true },
			{
				edit_index: 1,
				match_count: 1,
				regions: [
					{ offset: 0, length: 4, text: "done", before: "", after: "" },
				],
			},
		]);
	});

	it("shifts an earlier region for an unrelated later edit without superseding it", () => {
		const result = applyReplacements("one two three", [
			{ old_string: "three", new_string: "THREE!" },
			{ old_string: "one", new_string: "1" },
		]);
		const content = result.ok ? result.content : "";
		const changes = changesOf(result);
		expect(content).toBe("1 two THREE!");
		expect(changes[0]).toMatchObject({
			regions: [{ offset: 6, length: 6, text: "THREE!" }],
		});
		expect(changes[0]?.superseded).toBeUndefined();
		for (const change of changes) expectExactRegions(content, change);
	});

	it("reports a deletion as a zero-length region with its context", () => {
		const result = applyReplacements("keep DROP keep", [
			{ old_string: "DROP ", new_string: "" },
		]);
		expect(changesOf(result)).toEqual([
			{
				edit_index: 0,
				match_count: 1,
				regions: [
					{ offset: 5, length: 0, text: "", before: "keep ", after: "keep" },
				],
			},
		]);
	});

	it("collapses consecutive deletions at one final point into one region", () => {
		const result = applyReplacements("axxxb", [
			{ old_string: "x", new_string: "", replace_all: true },
		]);
		expect(changesOf(result)).toEqual([
			{
				edit_index: 0,
				match_count: 3,
				regions: [{ offset: 1, length: 0, text: "", before: "a", after: "b" }],
			},
		]);
	});

	it("supersedes a deletion point that a later match covers", () => {
		const result = applyReplacements("a-b", [
			{ old_string: "-", new_string: "" },
			{ old_string: "ab", new_string: "AB" },
		]);
		expect(changesOf(result)[0]).toEqual({
			edit_index: 0,
			match_count: 1,
			regions: [],
			superseded: true,
		});
	});

	it("bounds a one-million-match deletion to 16 regions and marks it truncated", () => {
		const result = applyReplacements("x-".repeat(1_000_000).slice(0, 999_999), [
			{ old_string: "x", new_string: "", replace_all: true },
		]);
		expect(result).toMatchObject({ ok: true, content: "-".repeat(499_999) });
		const [change] = changesOf(result);
		expect(change?.match_count).toBe(500_000);
		expect(change?.regions).toHaveLength(16);
		expect(change?.truncated).toBe(true);
	});

	it("reports one region for one million adjacent deletions", () => {
		const result = applyReplacements("x".repeat(1_000_000), [
			{ old_string: "x", new_string: "", replace_all: true },
		]);
		expect(result).toMatchObject({ ok: true, content: "" });
		expect(changesOf(result)).toEqual([
			{
				edit_index: 0,
				match_count: 1_000_000,
				regions: [{ offset: 0, length: 0, text: "", before: "", after: "" }],
			},
		]);
	});

	it("never tracks more than 16 regions for one edit, whatever the match count", () => {
		const tracker = new EditEvidenceTracker();
		tracker.startEdit(1, 0);
		for (let offset = 0; offset < 2_000_000; offset += 2)
			tracker.recordMatch(offset);
		tracker.finishEdit();
		expect(tracker.peakTrackedRegions).toBe(16);
	});
});

describe("set_task and append_under_heading change evidence", () => {
	it("returns the final task line in a CRLF note with frontmatter", () => {
		const content = "---\r\ntitle: t\r\n---\r\n- [ ] Task one\r\n- [ ] Two\r\n";
		const result = setTask(content, { text: "Task one" }, true, "2026-01-31");
		const final = result.ok ? result.content : "";
		expect(changesOf(result)).toEqual([
			{
				edit_index: 0,
				match_count: 1,
				regions: [
					{
						offset: 20,
						length: 27,
						text: "- [x] Task one ✅ 2026-01-31",
						before: "---\r\ntitle: t\r\n---\r\n",
						after: "\r\n- [ ] Two\r\n",
					},
				],
			},
		]);
		expect(final.slice(20, 20 + 27)).toBe("- [x] Task one ✅ 2026-01-31");
	});

	it("returns the insertion offset of text appended inside a section", () => {
		const appended = appendTextUnderHeadingAt("# H\na\n# I\nb", "H", "new");
		expect(appended).toEqual({ content: "# H\na\nnew\n# I\nb", offset: 6 });
	});

	it("returns the appended text as the region of its change evidence", () => {
		expect(appendUnderHeadingWithChanges("# H\na\n# I\nb", "H", "new")).toEqual(
			{
				content: "# H\na\nnew\n# I\nb",
				changes: [
					{
						edit_index: 0,
						match_count: 1,
						regions: [
							{
								offset: 6,
								length: 3,
								text: "new",
								before: "# H\na\n",
								after: "\n# I\nb",
							},
						],
					},
				],
			},
		);
		expect(
			appendUnderHeadingWithChanges("# H\n", "Absent", "x"),
		).toBeUndefined();
	});

	it("returns the insertion offset of text appended at the end of the note", () => {
		const appended = appendTextUnderHeadingAt("# H\nbody", "H", "new");
		expect(appended).toEqual({ content: "# H\nbody\nnew", offset: 9 });
	});
});
