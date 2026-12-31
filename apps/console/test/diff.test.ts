import {
	DIFF_CELL_LIMIT,
	DIFF_CONTEXT,
	DIFF_ROW_LIMIT,
	type LineDiff,
	lineDiff,
	splitLines,
} from "@console/diff";
import { describe, expect, it } from "vitest";

/** Give the shown lines of a diff as `<sign><before>:<after> <text>`, with a gap mark per hunk. */
function shown(diff: LineDiff): string[] {
	if (diff.kind !== "lines") throw new Error(`The diff is ${diff.kind}`);
	return diff.hunks.flatMap((hunk) => [
		`@ ${hunk.skipped}`,
		...hunk.lines.map(
			(line) =>
				`${{ same: " ", add: "+", remove: "-" }[line.kind]}${line.before ?? ""}:${line.after ?? ""} ${line.text}`,
		),
	]);
}

/** Make a text of numbered lines `<prefix><n>`, each with a line end. */
function numbered(count: number, prefix = "line "): string {
	return Array.from(
		{ length: count },
		(_, index) => `${prefix}${index + 1}\n`,
	).join("");
}

describe("line diff", () => {
	it("splits a text at its line ends and keeps no empty last line", () => {
		expect(splitLines("")).toEqual([]);
		expect(splitLines("a")).toEqual(["a"]);
		expect(splitLines("a\n")).toEqual(["a"]);
		expect(splitLines("a\n\nb")).toEqual(["a", "", "b"]);
		expect(splitLines("\n")).toEqual([""]);
		expect(splitLines("a\r\nb")).toEqual(["a\r", "b"]);
	});

	it("marks a removed line with its old number and an added line with its new number", () => {
		const diff = lineDiff("one\ntwo\nthree\n", "one\n2\nthree\nfour\n");
		expect(shown(diff)).toEqual([
			"@ 0",
			" 1:1 one",
			"-2: two",
			"+:2 2",
			" 3:3 three",
			"+:4 four",
		]);
		expect(diff).toMatchObject({ added: 2, removed: 1, cut: 0, tail: 0 });
	});

	it("shows only the changed lines with the context lines around them", () => {
		expect(DIFF_CONTEXT).toBe(3);
		const before = numbered(30);
		const after = before
			.replace("line 10\n", "line ten\n")
			.replace("line 25\n", "");
		const diff = lineDiff(before, after);
		expect(shown(diff)).toEqual([
			"@ 6",
			" 7:7 line 7",
			" 8:8 line 8",
			" 9:9 line 9",
			"-10: line 10",
			"+:10 line ten",
			" 11:11 line 11",
			" 12:12 line 12",
			" 13:13 line 13",
			"@ 8",
			" 22:22 line 22",
			" 23:23 line 23",
			" 24:24 line 24",
			"-25: line 25",
			" 26:25 line 26",
			" 27:26 line 27",
			" 28:27 line 28",
		]);
		expect(diff).toMatchObject({ added: 1, removed: 2, tail: 2 });
	});

	it("joins two changes whose context lines touch", () => {
		const before = numbered(12);
		const after = before
			.replace("line 3\n", "line three\n")
			.replace("line 9\n", "line nine\n");
		const diff = lineDiff(before, after);
		if (diff.kind !== "lines") throw new Error(diff.kind);
		expect(diff.hunks).toHaveLength(1);
		expect(diff.hunks[0]?.lines).toHaveLength(14);
	});

	it("finds the smallest change in the middle of equal lines", () => {
		const diff = lineDiff("a\nb\nc\nb\nd\n", "a\nb\nd\n");
		expect(diff).toMatchObject({ added: 0, removed: 2 });
	});

	it("shows a new text as added lines and a removed text as removed lines", () => {
		expect(shown(lineDiff("", "a\nb\n"))).toEqual(["@ 0", "+:1 a", "+:2 b"]);
		expect(shown(lineDiff("a\nb", ""))).toEqual(["@ 0", "-1: a", "-2: b"]);
	});

	it("says when two texts are equal, and when only the end of the last line is different", () => {
		expect(lineDiff("a\nb\n", "a\nb\n")).toEqual({ kind: "identical" });
		expect(lineDiff("a\nb\n", "a\nb")).toEqual({
			kind: "same_lines",
			ending: "removed",
		});
		expect(lineDiff("a\nb", "a\nb\n")).toEqual({
			kind: "same_lines",
			ending: "added",
		});
	});

	it("keeps a change of the final line feed when other lines changed too", () => {
		const kept = lineDiff("a\nb\n", "x\nb\n");
		const removed = lineDiff("a\nb\n", "x\nb");
		const added = lineDiff("a\nb", "x\nb\n");
		expect(kept).toMatchObject({ kind: "lines", ending: "same" });
		expect(removed).toMatchObject({ kind: "lines", ending: "removed" });
		expect(added).toMatchObject({ kind: "lines", ending: "added" });
		expect(removed).not.toEqual(kept);
		expect(lineDiff("a\nb", "x\nb")).toMatchObject({ ending: "same" });
		// A new text and a removed text have no other side to compare the end with.
		expect(lineDiff("", "a\nb")).toMatchObject({ ending: "same" });
		expect(lineDiff("a\nb\n", "")).toMatchObject({ ending: "same" });
		// A carriage return stays a part of its line.
		expect(lineDiff("a\r\nb\n", "a\nb\n")).toMatchObject({
			kind: "lines",
			ending: "same",
			added: 1,
			removed: 1,
		});
	});

	it("does not compare when the changed parts have too many lines", () => {
		// 2,001 × 2,000 different lines are 4,002,000 cells, which is more than the limit.
		const before = `same start\n${numbered(2_001, "old ")}same end\n`;
		const after = `same start\n${numbered(2_000, "new ")}same end\n`;
		expect(2_001 * 2_000).toBeGreaterThan(DIFF_CELL_LIMIT);
		expect(lineDiff(before, after)).toEqual({
			kind: "too_many",
			before: 2_003,
			after: 2_002,
		});
		// One line less is at the limit, so the comparison runs.
		const allowed = lineDiff(
			`same start\n${numbered(2_000, "old ")}same end\n`,
			after,
		);
		expect(allowed).toMatchObject({
			kind: "lines",
			added: 2_000,
			removed: 2_000,
		});
	});

	it("compares a long text that has a small change, because equal ends cost nothing", () => {
		const before = numbered(100_000);
		const after = before.replace("line 50000\n", "line fifty thousand\n");
		const started = performance.now();
		const diff = lineDiff(before, after);
		expect(performance.now() - started).toBeLessThan(2_000);
		expect(diff).toMatchObject({ kind: "lines", added: 1, removed: 1 });
		expect(shown(diff)).toHaveLength(9);
	});

	it("gives no more lines than the row limit and counts the rest", () => {
		const diff = lineDiff("", numbered(DIFF_ROW_LIMIT + 500));
		if (diff.kind !== "lines") throw new Error(diff.kind);
		expect(diff.hunks.flatMap((hunk) => hunk.lines)).toHaveLength(
			DIFF_ROW_LIMIT,
		);
		expect(diff.cut).toBe(500);
		expect(diff.added).toBe(DIFF_ROW_LIMIT + 500);
	});
});
