/** One original line and its exact terminator from a Markdown source string. */
export type MarkdownSourceLine = Readonly<{
	/** Line text without its terminator. */
	text: string;
	/** Exact terminator: `\r\n`, `\n`, `\r`, or empty for the last line. */
	ending: string;
	/** Offset of the first line character in UTF-16 code units. */
	start: number;
}>;

/** A parsed ATX heading outside any fenced code block. */
export type MarkdownHeading = Readonly<{
	/** Number of `#` markers, from 1 to 6. */
	level: number;
	/** Trimmed heading text without the closing `#` sequence. */
	text: string;
}>;

/** Line structure of one Markdown source, with one heading entry per line. */
export type MarkdownOutline = Readonly<{
	/** Every source line in order. Joining text and endings gives the source back exactly. */
	lines: readonly MarkdownSourceLine[];
	/** The heading on each line, or undefined for other lines and fenced code. */
	headings: readonly (MarkdownHeading | undefined)[];
	/** True for each line that opens, belongs to, or closes a fenced code block. */
	fenced: readonly boolean[];
}>;

/**
 * Split Markdown into lines and keep each exact terminator and UTF-16 start offset.
 * An empty source has no lines. A source that ends with a terminator has no empty last line.
 */
export function splitMarkdownLines(content: string): MarkdownSourceLine[] {
	const lines: MarkdownSourceLine[] = [];
	let offset = 0;
	while (offset < content.length) {
		const match = /([^\r\n]*)(\r\n|\n|\r|$)/y;
		match.lastIndex = offset;
		const found = match.exec(content);
		if (!found) break;
		lines.push({ text: found[1] ?? "", ending: found[2] ?? "", start: offset });
		offset = match.lastIndex;
		if (found[2] === "") break;
	}
	return lines;
}

/** Options of one Markdown outline scan. */
export type MarkdownOutlineOptions = Readonly<{
	/**
	 * Start the scan after a leading YAML frontmatter block. Frontmatter lines then hold no
	 * heading and no fence. The default (false) scans every line. Callers that locate
	 * note body content, such as `append_under_heading`, pass true.
	 */
	skipFrontmatter?: boolean;
}>;

/**
 * Scan lines for ATX headings outside backtick or tilde fenced code.
 * A fence closes on a line with the same marker, at least the same length, and no info text.
 * An unclosed fence runs to the end of the source. Setext headings are not headings here.
 */
export function outlineMarkdown(
	content: string,
	options: MarkdownOutlineOptions = {},
): MarkdownOutline {
	const lines = splitMarkdownLines(content);
	const headings: (MarkdownHeading | undefined)[] = [];
	const fenced: boolean[] = [];
	const bodyStart = options.skipFrontmatter ? frontmatterLineCount(lines) : 0;
	let fence: { marker: "`" | "~"; length: number } | undefined;
	for (const [index, line] of lines.entries()) {
		if (index < bodyStart) {
			headings.push(undefined);
			fenced.push(false);
			continue;
		}
		const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.text);
		if (fence !== undefined) {
			if (
				fenceMatch &&
				fenceMatch[1]?.[0] === fence.marker &&
				(fenceMatch[1]?.length ?? 0) >= fence.length &&
				/^\s*$/.test(fenceMatch[2] ?? "")
			)
				fence = undefined;
			headings.push(undefined);
			fenced.push(true);
			continue;
		}
		if (fenceMatch) {
			const marker = fenceMatch[1]?.[0];
			if (marker === "`" || marker === "~")
				fence = { marker, length: fenceMatch[1]?.length ?? 3 };
			headings.push(undefined);
			fenced.push(true);
			continue;
		}
		fenced.push(false);
		const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/.exec(line.text);
		if (!match) {
			headings.push(undefined);
			continue;
		}
		const value = (match[2] ?? "").replace(/[ \t]+#+[ \t]*$/, "").trim();
		headings.push({ level: match[1]?.length ?? 1, text: value });
	}
	return { lines, headings, fenced };
}

/**
 * Return the line indexes of every heading that matches the request, in source order.
 * The trimmed request must equal the heading text exactly. When no heading matches and the request
 * starts with one to six `#` and whitespace, the lookup retries once without that prefix.
 * An empty result means no heading matches.
 */
export function matchingHeadingLines(
	outline: MarkdownOutline,
	heading: string,
): number[] {
	const requested = heading.trim();
	if (!requested) return [];
	const exact = headingLines(outline, requested);
	if (exact.length > 0) return exact;
	const stripped = requested.replace(/^#{1,6}\s+/, "");
	if (stripped === requested || !stripped) return [];
	return headingLines(outline, stripped);
}

/** Return the line indexes of the headings whose text equals `text` exactly. */
function headingLines(outline: MarkdownOutline, text: string): number[] {
	return outline.headings.flatMap((item, index) =>
		item?.text === text ? [index] : [],
	);
}

/**
 * Return the UTF-16 end offset of the section that starts at heading line `first`.
 * With subheadings, the section ends before the next heading of the same or a higher level.
 * Without subheadings, it ends before the next heading of any level. Otherwise it ends at the source end.
 */
export function sectionEndOffset(
	outline: MarkdownOutline,
	first: number,
	includeSubheadings: boolean,
	contentLength: number,
): number {
	const level = outline.headings[first]?.level ?? 1;
	for (let index = first + 1; index < outline.headings.length; index += 1) {
		const item = outline.headings[index];
		if (item && (!includeSubheadings || item.level <= level))
			return outline.lines[index]?.start ?? contentLength;
	}
	return contentLength;
}

/** One located heading section, or the reason no single section matches. */
export type MarkdownSectionResult =
	| {
			ok: true;
			/** Text of the matched heading as the source writes it, without `#` markers. */
			heading: string;
			/** UTF-16 offset of the heading line. */
			offset: number;
			/** UTF-16 length from the heading line to the section end. */
			length: number;
	  }
	| {
			ok: false;
			failure:
				| { kind: "heading_not_found" }
				| { kind: "heading_not_unique"; match_count: number };
	  };

/**
 * Locate one body heading section with the `append_under_heading` matching rule.
 * The outline starts after YAML frontmatter, so frontmatter lines never match or open a fence.
 * More than one matching heading is `heading_not_unique` with the count, because a read must
 * name one section. The range starts at the heading line and uses UTF-16 code units.
 */
export function findMarkdownSection(
	content: string,
	heading: string,
	includeSubheadings: boolean,
): MarkdownSectionResult {
	const outline = outlineMarkdown(content, { skipFrontmatter: true });
	const matches = matchingHeadingLines(outline, heading);
	const [first] = matches;
	if (first === undefined)
		return { ok: false, failure: { kind: "heading_not_found" } };
	if (matches.length > 1)
		return {
			ok: false,
			failure: { kind: "heading_not_unique", match_count: matches.length },
		};
	const offset = outline.lines[first]?.start ?? 0;
	const end = sectionEndOffset(
		outline,
		first,
		includeSubheadings,
		content.length,
	);
	return {
		ok: true,
		heading: outline.headings[first]?.text ?? heading.trim(),
		offset,
		length: end - offset,
	};
}

/**
 * Count the lines of a leading YAML frontmatter block, or return 0 when the note has none.
 * The block opens with `---` on the first line and closes with the next `---` or `...` line.
 * An unclosed block is not frontmatter.
 */
export function frontmatterLineCount(
	lines: readonly { readonly text: string }[],
): number {
	if (lines[0]?.text.trimEnd() !== "---") return 0;
	const close = lines.findIndex(
		(line, index) =>
			index > 0 &&
			(line.text.trimEnd() === "---" || line.text.trimEnd() === "..."),
	);
	return close < 0 ? 0 : close + 1;
}

/**
 * UTF-16 code units of the note prefix that may hold a frontmatter block for a body-only read.
 * A longer frontmatter makes `exclude_frontmatter` fail with `frontmatter_too_large`.
 * `query_notes` reads frontmatter through its own 65,540-character window (`note-query.ts`) and
 * also reports `frontmatter_too_large`. The two windows differ on purpose: change them together
 * only with a contract change.
 */
export const FRONTMATTER_PREFIX_UNITS = 65_536;

/**
 * Units after the prefix that a reader passes too, so a CRLF whose CR is the last prefix unit
 * stays one terminator.
 */
export const FRONTMATTER_LOOKAHEAD_UNITS = 2;

/**
 * Find the UTF-16 offset where the note body starts, from a bounded note prefix.
 *
 * `prefix` is the first `FRONTMATTER_PREFIX_UNITS + FRONTMATTER_LOOKAHEAD_UNITS` units of the
 * note, or the whole note when it is shorter. `complete` is true when the note ends inside
 * `prefix`. A note of at most `FRONTMATTER_PREFIX_UNITS` units uses the full-note rule of
 * {@link frontmatterLineCount}, so an unclosed block is no frontmatter. In a longer note a line
 * counts only when its terminator starts before unit `FRONTMATTER_PREFIX_UNITS`, so a line that
 * the window cuts is never a false opening or closing line.
 *
 * Returns 0 when the note has no frontmatter, the offset after the closing line terminator
 * otherwise, and null when the note continues past the prefix with an opening line but without
 * a counted closing line (`frontmatter_too_large`). A surrogate pair cut at the window edge only
 * changes the last line text, which can then match no delimiter.
 */
export function frontmatterBodyOffset(
	prefix: string,
	complete: boolean,
): number | null {
	const lines = splitMarkdownLines(prefix);
	if (complete && prefix.length <= FRONTMATTER_PREFIX_UNITS) {
		const count = frontmatterLineCount(lines);
		return count === 0 ? 0 : (lines[count]?.start ?? prefix.length);
	}
	/** True when the line terminator exists and starts inside the prefix. */
	const counted = (line: MarkdownSourceLine) =>
		line.ending !== "" &&
		line.start + line.text.length < FRONTMATTER_PREFIX_UNITS;
	const [first] = lines;
	if (first === undefined || first.text.trimEnd() !== "---") return 0;
	if (!counted(first)) return null;
	const close = lines.find(
		(line, index) =>
			index > 0 &&
			counted(line) &&
			(line.text.trimEnd() === "---" || line.text.trimEnd() === "..."),
	);
	return close === undefined
		? null
		: close.start + close.text.length + close.ending.length;
}

/** UTF-16 window of one body-only read in full-note coordinates. */
export type BodyReadWindow = Readonly<{
	/** First selected unit, from `bodyOffset` to the note length. */
	start: number;
	/** End of the selection, exclusive, from `start` to the note length. */
	end: number;
	/** True when body text exists before `start` or after `end`. */
	truncated: boolean;
}>;

/**
 * Select the body window `[max(offset, bodyOffset), offset + length)` cut to the note length.
 * An absent `length` reads to the note end. A window before the body or past the note end is
 * empty. A full body read with no `offset` is not truncated.
 */
export function bodyReadWindow(
	noteLength: number,
	bodyOffset: number,
	offset: number,
	length: number | undefined,
): BodyReadWindow {
	const start = Math.min(Math.max(offset, bodyOffset), noteLength);
	const end = Math.max(
		start,
		Math.min(length === undefined ? noteLength : offset + length, noteLength),
	);
	return { start, end, truncated: start > bodyOffset || end < noteLength };
}
