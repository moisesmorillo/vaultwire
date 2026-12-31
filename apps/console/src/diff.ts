/**
 * Line diff of two note texts. It runs in the browser on texts that the server gave whole. Its
 * cost has a fixed bound, and its result has a fixed largest size, so a hostile or large note
 * cannot stop the page.
 * @packageDocumentation
 */

/**
 * Largest product of the two changed line counts that the diff compares, after the equal start
 * and the equal end are removed. The comparison table has one 16-bit cell for each pair, so the
 * limit is about 8 MB of memory and a short time on a phone.
 */
export const DIFF_CELL_LIMIT = 4_000_000;

/** Lines without change that show before and after each changed part. */
export const DIFF_CONTEXT = 3;

/** Most lines that one diff gives to the screen. The result counts the lines after that. */
export const DIFF_ROW_LIMIT = 2_000;

/** One line of a diff. */
export interface DiffLine {
	/** `same` for a context line, `add` for a line of the new text only, `remove` for the old. */
	readonly kind: "same" | "add" | "remove";
	/** Text of the line, without its line end. It is note text: show it as a text node. */
	readonly text: string;
	/** Line number in the old text, from 1. `null` for an added line. */
	readonly before: number | null;
	/** Line number in the new text, from 1. `null` for a removed line. */
	readonly after: number | null;
}

/** One changed part of a diff with its context lines. */
export interface DiffHunk {
	/** Lines without change between the hunk before this one, or the text start, and this hunk. */
	readonly skipped: number;
	/** Lines of the hunk, in text order. */
	readonly lines: readonly DiffLine[];
}

/**
 * Change of the line feed at the end of a text: `added` when only the new text ends with one,
 * `removed` when only the old text ends with one, else `same`. It is `same` when one text is
 * empty, because an empty text has no last line.
 */
export type FinalLineFeed = "same" | "added" | "removed";

/** Result of a line diff. */
export type LineDiff =
	| {
			readonly kind: "lines";
			/** Changed parts in text order. Together they hold at most {@link DIFF_ROW_LIMIT} lines. */
			readonly hunks: readonly DiffHunk[];
			/** Count of all added lines, also of those that the row limit removed. */
			readonly added: number;
			/** Count of all removed lines, also of those that the row limit removed. */
			readonly removed: number;
			/** Lines of hunks that the row limit removed from the result. */
			readonly cut: number;
			/** Lines without change after the last hunk. Not exact when `cut` is not 0. */
			readonly tail: number;
			/** Change of the line feed at the end of the text. */
			readonly ending: FinalLineFeed;
	  }
	/** The two texts are equal. */
	| { readonly kind: "identical" }
	/** Each line is equal. The texts differ only in the line feed at the end of the text. */
	| {
			readonly kind: "same_lines";
			readonly ending: Exclude<FinalLineFeed, "same">;
	  }
	/** The changed parts are past {@link DIFF_CELL_LIMIT}. The counts are the full line counts. */
	| {
			readonly kind: "too_many";
			readonly before: number;
			readonly after: number;
	  };

/**
 * Split a text into lines at each line feed. A line feed at the end of the text starts no empty
 * last line, so the lines do not say if the text ends with one: {@link finalLineFeed} does. A
 * carriage return stays in its line, so a change of line-end style is a change.
 */
export function splitLines(text: string): string[] {
	if (text === "") return [];
	const lines = text.split("\n");
	if (lines.at(-1) === "") lines.pop();
	return lines;
}

/** Compare the line feed at the end of two texts. See {@link FinalLineFeed}. */
function finalLineFeed(before: string, after: string): FinalLineFeed {
	if (before === "" || after === "") return "same";
	const had = before.endsWith("\n");
	const has = after.endsWith("\n");
	if (had === has) return "same";
	return has ? "added" : "removed";
}

/** One step of the changed middle part: a kept line, a removed line or an added line. */
type Step = readonly [kind: DiffLine["kind"], before: number, after: number];

/**
 * Compare the middle parts `a[from..from+n)` and `b[from..from+m)` with a longest common
 * subsequence table. The caller checked that `n * m` is at most {@link DIFF_CELL_LIMIT}. The
 * steps hold 0-based line indexes. A removed line comes before an added line.
 */
function middleSteps(
	a: readonly string[],
	b: readonly string[],
	from: number,
	n: number,
	m: number,
): Step[] {
	const steps: Step[] = [];
	if (n === 0 || m === 0) {
		for (let i = 0; i < n; i += 1) steps.push(["remove", from + i, from]);
		for (let j = 0; j < m; j += 1) steps.push(["add", from + n, from + j]);
		return steps;
	}
	// The smaller count is at most 2,000 at the limit, so a common length fits 16 bits.
	const width = m + 1;
	const table = new Uint16Array((n + 1) * width);
	for (let i = n - 1; i >= 0; i -= 1) {
		const line = a[from + i];
		for (let j = m - 1; j >= 0; j -= 1) {
			const cell = i * width + j;
			if (line === b[from + j])
				table[cell] = (table[cell + width + 1] as number) + 1;
			else {
				const down = table[cell + width] as number;
				const right = table[cell + 1] as number;
				table[cell] = down >= right ? down : right;
			}
		}
	}
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (a[from + i] === b[from + j]) {
			steps.push(["same", from + i, from + j]);
			i += 1;
			j += 1;
		} else if (
			(table[(i + 1) * width + j] as number) >=
			(table[i * width + j + 1] as number)
		) {
			steps.push(["remove", from + i, from + j]);
			i += 1;
		} else {
			steps.push(["add", from + i, from + j]);
			j += 1;
		}
	}
	for (; i < n; i += 1) steps.push(["remove", from + i, from + j]);
	for (; j < m; j += 1) steps.push(["add", from + i, from + j]);
	return steps;
}

/**
 * Compare two texts line by line. The equal start and the equal end cost one pass. The middle
 * part costs the product of its two line counts, and past {@link DIFF_CELL_LIMIT} the result is
 * `too_many` without a comparison. The hunks hold {@link DIFF_CONTEXT} context lines and at most
 * {@link DIFF_ROW_LIMIT} lines in all. The result also says if the change added or removed the
 * line feed at the end of the text, which no line shows.
 */
export function lineDiff(before: string, after: string): LineDiff {
	if (before === after) return { kind: "identical" };
	const a = splitLines(before);
	const b = splitLines(after);
	const shorter = Math.min(a.length, b.length);
	let start = 0;
	while (start < shorter && a[start] === b[start]) start += 1;
	let end = 0;
	while (
		end < shorter - start &&
		a[a.length - 1 - end] === b[b.length - 1 - end]
	)
		end += 1;
	const n = a.length - start - end;
	const m = b.length - start - end;
	const ending = finalLineFeed(before, after);
	// Equal lines of two different texts differ in the final line feed only. One text can be
	// empty and the other one line feed.
	if (n === 0 && m === 0)
		return {
			kind: "same_lines",
			ending:
				ending !== "same"
					? ending
					: after.length > before.length
						? "added"
						: "removed",
		};
	if (n * m > DIFF_CELL_LIMIT)
		return { kind: "too_many", before: a.length, after: b.length };
	const steps = middleSteps(a, b, start, n, m);
	// Positions count the lines of the whole comparison: the equal start, the steps, the equal end.
	const total = start + steps.length + end;
	/** Give the line at one position of the whole comparison. */
	const lineAt = (position: number): DiffLine => {
		if (position < start)
			return {
				kind: "same",
				text: a[position] as string,
				before: position + 1,
				after: position + 1,
			};
		const step = steps[position - start];
		if (step) {
			const [kind, i, j] = step;
			return {
				kind,
				text: (kind === "add" ? b[j] : a[i]) as string,
				before: kind === "add" ? null : i + 1,
				after: kind === "remove" ? null : j + 1,
			};
		}
		const offset = position - start - steps.length;
		return {
			kind: "same",
			text: a[start + n + offset] as string,
			before: start + n + offset + 1,
			after: start + m + offset + 1,
		};
	};
	// Each range is one hunk: a run of changes with its context. Two runs whose context lines
	// touch or overlap are one hunk.
	const ranges: [from: number, to: number][] = [];
	let added = 0;
	let removed = 0;
	for (let index = 0; index < steps.length; index += 1) {
		const kind = (steps[index] as Step)[0];
		if (kind === "same") continue;
		if (kind === "add") added += 1;
		else removed += 1;
		const position = start + index;
		const from = Math.max(position - DIFF_CONTEXT, 0);
		const to = Math.min(position + DIFF_CONTEXT + 1, total);
		const last = ranges.at(-1);
		if (last && from <= last[1]) last[1] = to;
		else ranges.push([from, to]);
	}
	const hunks: DiffHunk[] = [];
	let rows = 0;
	let cut = 0;
	let shownTo = 0;
	for (const [from, to] of ranges) {
		const room = DIFF_ROW_LIMIT - rows;
		if (room <= 0) {
			cut += to - from;
			continue;
		}
		const stop = Math.min(to, from + room);
		const lines: DiffLine[] = [];
		for (let position = from; position < stop; position += 1)
			lines.push(lineAt(position));
		hunks.push({ skipped: from - shownTo, lines });
		rows += lines.length;
		cut += to - stop;
		shownTo = stop;
	}
	return {
		kind: "lines",
		hunks,
		added,
		removed,
		cut,
		tail: total - (ranges.at(-1)?.[1] ?? total),
		ending,
	};
}
