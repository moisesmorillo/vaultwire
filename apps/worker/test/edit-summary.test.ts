import type { EditChange, EditChanges } from "@vaultwire/protocol";
import {
	EditEvidenceTracker,
	singleRegionChanges,
} from "@worker/application/edit-evidence";
import { editSummary } from "@worker/transport/edit-summary";
import { describe, expect, it } from "vitest";

/** Build one entry with empty region text, because the summary must use only the ranges. */
function entry(
	matchCount: number,
	ranges: readonly (readonly [offset: number, length: number])[],
	flags: Pick<EditChange, "truncated" | "superseded"> = {},
): EditChange {
	return {
		edit_index: 0,
		match_count: matchCount,
		regions: ranges.map(([offset, length]) => ({
			offset,
			length,
			text: "",
			before: "",
			after: "",
		})),
		...flags,
	};
}

describe("partial edit text summary", () => {
	it("gives the match count and the full range when only a long region text is cut", () => {
		const appended = `SECRET ${"x".repeat(968)}`;
		const changes = singleRegionChanges(`# Log\n${appended}`, 6, 975);
		expect(changes[0]?.truncated).toBe(true);
		const summary = editSummary(changes);
		expect(summary).toContain(
			"edit 0: match_count 1, 1 region: offset 6 length 975 (only the region text is cut, no new read needed)",
		);
		expect(summary).not.toContain("SECRET");
	});

	it("lists each edit and each region in order without a note for complete evidence", () => {
		const lines = editSummary([
			entry(2, [
				[10, 5],
				[30, 5],
			]),
			{ ...entry(1, [[50, 0]]), edit_index: 1 },
		]).split("\n");
		expect(lines.slice(1)).toEqual([
			"edit 0: match_count 2, 2 regions: offset 10 length 5, offset 30 length 5",
			"edit 1: match_count 1, 1 region: offset 50 length 0",
		]);
	});

	it("asks for a new read when an entry lost a region or is superseded", () => {
		expect(editSummary([entry(3, [[10, 5]], { truncated: true })])).toContain(
			"edit 0: match_count 3, 1 region: offset 10 length 5 (some regions are not listed, read the note to verify)",
		);
		expect(editSummary([entry(1, [], { superseded: true })])).toContain(
			"edit 0: match_count 1, 0 regions (superseded by a later edit, read the note to verify)",
		);
	});

	it("does not ask for a new read when adjacent deletions share one region", () => {
		const summary = editSummary([entry(2, [[10, 0]])]);
		expect(summary).toContain("match_count 2, 1 region: offset 10 length 0");
		expect(summary).not.toContain("read the note");
	});

	it("stays under 8 KiB for 50 edits that keep the most regions", () => {
		const tracker = new EditEvidenceTracker();
		const size = 900_000;
		for (let edit = 0; edit < 50; edit += 1) {
			tracker.startEdit(1, 1);
			for (let match = 0; match < 20; match += 1)
				tracker.recordMatch(size - 2_000 + edit * 40 + match * 2);
			tracker.finishEdit();
		}
		const changes: EditChanges = tracker.finalize("x".repeat(size));
		expect(changes.flatMap((change) => change.regions).length).toBeGreaterThan(
			16,
		);
		expect(
			new TextEncoder().encode(editSummary(changes)).byteLength,
		).toBeLessThan(8_192);
	});
});
