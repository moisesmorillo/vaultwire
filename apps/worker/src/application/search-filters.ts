import type { VaultSearchRequest } from "@vaultwire/protocol";
import {
	frontmatterLineCount,
	outlineMarkdown,
	splitMarkdownLines,
} from "@worker/application/markdown-sections";

/** Most FTS candidates that one filtered search confirms before it reports `scan_limited`. */
export const SEARCH_SCAN_CANDIDATE_LIMIT = 1_000;

/** Most UTF-8 bytes of candidate note bodies that one filtered search reads before it stops. */
export const SEARCH_SCAN_BYTE_LIMIT = 8_000_000;

/** Code points kept on each side of the match in a confirmed snippet. */
const SNIPPET_RADIUS = 128;

/** Longest snippet in Unicode code points, as for the FTS snippet. */
const MAX_SNIPPET_CODE_POINTS = 1_024;

/** Options that decide whether one literal match qualifies in a filtered search. */
export type SearchMatchOptions = Readonly<{
	/** Require no letter, digit, or `_` directly before and after the match. */
	wholeWord: boolean;
	/** Part of the note that must hold the whole match. */
	scope: "all" | "body" | "frontmatter";
	/** Add the nearest preceding body ATX heading text, or null, to the confirmation. */
	includeHeading: boolean;
}>;

/**
 * Outcome of the literal confirmation of one FTS candidate.
 * `match` holds a snippet around the first qualifying occurrence and, when the options ask for
 * it, the nearest preceding body heading. `rejected` means that the fold found occurrences and
 * the whole-word or scope rule rejected each of them. `undecided` means that the fold found no
 * occurrence, so this check cannot judge the FTS hit and the caller keeps it.
 */
export type SearchMatch =
	| {
			status: "match";
			/**
			 * Source text around the match, taken only from the requested scope, with `…` where the
			 * window cuts the note.
			 */
			snippet: string;
			/** Nearest preceding body heading text, present only when the options ask for it. */
			heading?: string | null;
	  }
	| { status: "rejected" }
	| { status: "undecided" };

/**
 * Return true when a search request asks for any filter.
 * Absent options and their default values (`whole_word: false`, `scope: "all"`,
 * `include_heading: false`) keep the unfiltered search and its exact result shape.
 */
export function isFilteredSearch(request: VaultSearchRequest): boolean {
	return (
		request.prefix !== undefined ||
		request.whole_word === true ||
		(request.scope !== undefined && request.scope !== "all") ||
		request.include_heading === true
	);
}

/**
 * Code points that the SQLite trigram tokenizer folds differently from NFD plus lowercase.
 * The table was measured against `remove_diacritics 1` and `case_sensitive 0`. The keys are
 * already lowercase or have no case. U+0345 is a combining mark, so it maps before mark removal.
 * U+1E9B decomposes to U+017F, which then maps to `s`.
 */
const SUPPLEMENTARY_FOLDS: ReadonlyMap<string, string> = new Map([
	["ς", "σ"], // final sigma
	["µ", "μ"], // micro sign
	["ſ", "s"], // long s
	["ẛ", "s"], // long s with dot above
	["ϐ", "β"], // beta symbol
	["ϵ", "ε"], // lunate epsilon symbol
	["ϑ", "θ"], // theta symbol
	["ϰ", "κ"], // kappa symbol
	["ϖ", "π"], // pi symbol
	["ϱ", "ρ"], // rho symbol
	["ϕ", "φ"], // phi symbol
	["ͅ", "ι"], // combining ypogegrammeni
	["ι", "ι"], // prosgegrammeni
]);

/** Matches the first code point outside ASCII. */
const NON_ASCII = /[^\p{ASCII}]/u;

/** Folds of non-ASCII code points, computed once per isolate. The key set is bounded by Unicode. */
const nonAsciiFolds = new Map<string, string>();

/**
 * Fold one code point for literal comparison: lowercase and remove diacritics.
 * ASCII lowercases. Other code points take NFD, lose combining marks, lowercase, and then pass
 * through `SUPPLEMENTARY_FOLDS`. The result can be empty or hold more than one UTF-16 unit.
 */
function foldCodePoint(character: string): string {
	if (character.length === 1 && character.charCodeAt(0) < 0x80)
		return character.toLowerCase();
	const cached = nonAsciiFolds.get(character);
	if (cached !== undefined) return cached;
	const direct = SUPPLEMENTARY_FOLDS.get(character);
	let folded = direct;
	if (folded === undefined) {
		folded = "";
		for (const unit of character
			.normalize("NFD")
			.replace(/\p{M}/gu, "")
			.toLowerCase())
			folded += SUPPLEMENTARY_FOLDS.get(unit) ?? unit;
	}
	nonAsciiFolds.set(character, folded);
	return folded;
}

/**
 * Fold text for literal comparison. ASCII-only text takes one `toLowerCase` call.
 * The fold approximates the trigram tokenizer. It is not proven equal to it, so a candidate
 * without a folded occurrence stays undecided instead of rejected.
 */
function foldText(source: string): string {
	if (!NON_ASCII.test(source)) return source.toLowerCase();
	let text = "";
	for (const character of source) text += foldCodePoint(character);
	return text;
}

/**
 * Map each folded UTF-16 offset to the UTF-16 offset of its source code point.
 * The array has one extra entry, the source length. The caller builds it only after a raw
 * folded match, because most candidates never need it.
 */
function foldSources(source: string): readonly number[] {
	if (!NON_ASCII.test(source))
		return Array.from({ length: source.length + 1 }, (_, index) => index);
	const sources: number[] = [];
	let offset = 0;
	for (const character of source) {
		const folded = foldCodePoint(character);
		for (let unit = 0; unit < folded.length; unit += 1) sources.push(offset);
		offset += character.length;
	}
	sources.push(source.length);
	return sources;
}

/** Return true when the code point is a letter, a digit, or `_`. */
function isWordCharacter(character: string | undefined): boolean {
	return character !== undefined && /[\p{L}\p{N}_]/u.test(character);
}

/** Return the whole code point that ends just before a UTF-16 offset, or undefined at the start. */
function codePointBefore(text: string, offset: number): string | undefined {
	if (offset <= 0) return undefined;
	const low = text.charCodeAt(offset - 1);
	const start =
		offset >= 2 &&
		low >= 0xdc00 &&
		low <= 0xdfff &&
		text.charCodeAt(offset - 2) >= 0xd800 &&
		text.charCodeAt(offset - 2) <= 0xdbff
			? offset - 2
			: offset - 1;
	return text.slice(start, offset);
}

/** Return the whole code point that starts at a UTF-16 offset, or undefined at the end. */
function codePointAt(text: string, offset: number): string | undefined {
	const code = text.codePointAt(offset);
	return code === undefined ? undefined : String.fromCodePoint(code);
}

/** UTF-16 end offset of the leading YAML frontmatter block, or 0 when the note has none. */
function frontmatterEnd(content: string): number {
	const lines = splitMarkdownLines(content);
	const count = frontmatterLineCount(lines);
	const last = lines[count - 1];
	return count === 0 || last === undefined
		? 0
		: last.start + last.text.length + last.ending.length;
}

/**
 * Cut a window of whole code points around a source range and mark cut edges with `…`.
 * The window takes text only from the region `[regionStart, regionEnd)`, so a scoped match never
 * shows text from outside its scope. A `…` marks each edge where the window cuts the note,
 * including an edge at the region bound. All offsets are UTF-16 offsets into `content`, and the
 * match range must lie in the region. The result holds at most 1,024 code points.
 */
function snippetAround(
	content: string,
	start: number,
	end: number,
	regionStart: number,
	regionEnd: number,
): string {
	const before = Array.from(
		content.slice(Math.max(regionStart, start - SNIPPET_RADIUS * 2), start),
	);
	const after = Array.from(
		content.slice(end, Math.min(regionEnd, end + SNIPPET_RADIUS * 2)),
	);
	const head = before.slice(-SNIPPET_RADIUS).join("");
	const tail = after.slice(0, SNIPPET_RADIUS).join("");
	const window = `${start - head.length > 0 ? "…" : ""}${head}${content.slice(start, end)}${tail}${end + tail.length < content.length ? "…" : ""}`;
	const points = Array.from(window);
	return points.length <= MAX_SNIPPET_CODE_POINTS
		? window
		: `${points.slice(0, MAX_SNIPPET_CODE_POINTS - 1).join("")}…`;
}

/**
 * Confirm the first qualifying literal match of `query` in one FTS candidate note.
 * Matching folds case and diacritics. A match qualifies when it passes the whole-word rule and
 * lies entirely in the requested scope. The snippet and heading describe that first match.
 * The snippet holds text only from the requested scope: `body` starts after the leading
 * frontmatter block, `frontmatter` ends after its closing `---` or `...` line, and `all` uses the note.
 * The result is `rejected` only when the fold finds occurrences and each one fails a rule.
 * When the fold finds no occurrence, the result is `undecided`.
 */
export function confirmSearchMatch(
	content: string,
	query: string,
	options: SearchMatchOptions,
): SearchMatch {
	return (
		confirmSearchMatches(content, [query], options)[0] ?? {
			status: "undecided",
		}
	);
}

/**
 * Confirm each query of a list in one FTS candidate note, with one fold of the note.
 * The result holds one outcome per query, in input order, and each outcome equals what
 * `confirmSearchMatch` returns for that query alone. The note, its offset map, and its
 * frontmatter bound are each computed at most once for the whole list.
 */
export function confirmSearchMatches(
	content: string,
	queries: readonly string[],
	options: SearchMatchOptions,
): SearchMatch[] {
	let folded: string | undefined;
	let sources: readonly number[] | undefined;
	let boundary: number | undefined;
	const outcomes: SearchMatch[] = [];
	for (const query of queries) {
		const needle = foldText(query);
		if (needle.length === 0) {
			outcomes.push({ status: "undecided" });
			continue;
		}
		folded ??= foldText(content);
		const at = folded.indexOf(needle);
		if (at < 0) {
			outcomes.push({ status: "undecided" });
			continue;
		}
		sources ??= foldSources(content);
		boundary ??= options.scope === "all" ? 0 : frontmatterEnd(content);
		outcomes.push(
			firstQualifyingMatch(
				content,
				folded,
				sources,
				boundary,
				needle,
				at,
				options,
			),
		);
	}
	return outcomes;
}

/**
 * Walk the folded occurrences of `needle` from offset `at` and return the first one that passes
 * the whole-word and scope rules, as a `match` with its snippet and optional heading. Return
 * `rejected` when every occurrence fails a rule. `folded` and `sources` are the fold and offset
 * map of `content`; `boundary` is the UTF-16 end of its frontmatter, or 0 for scope `all`.
 */
function firstQualifyingMatch(
	content: string,
	folded: string,
	sources: readonly number[],
	boundary: number,
	needle: string,
	at: number,
	options: SearchMatchOptions,
): SearchMatch {
	const regionStart = options.scope === "body" ? boundary : 0;
	const regionEnd = options.scope === "frontmatter" ? boundary : content.length;
	for (; at >= 0; at = folded.indexOf(needle, at + 1)) {
		const end = at + needle.length;
		if (
			options.wholeWord &&
			(isWordCharacter(codePointBefore(folded, at)) ||
				isWordCharacter(codePointAt(folded, end)))
		)
			continue;
		const start = sources[at] ?? 0;
		const stop = sources[end] ?? content.length;
		if (options.scope === "body" && start < boundary) continue;
		if (options.scope === "frontmatter" && stop > boundary) continue;
		const snippet = snippetAround(content, start, stop, regionStart, regionEnd);
		return options.includeHeading
			? { status: "match", snippet, heading: headingBefore(content, start) }
			: { status: "match", snippet };
	}
	return { status: "rejected" };
}

/**
 * Return the text of the last body ATX heading that starts at or before an offset, or null.
 * Frontmatter lines are never headings or fences here.
 */
function headingBefore(content: string, offset: number): string | null {
	const outline = outlineMarkdown(content, { skipFrontmatter: true });
	let heading: string | null = null;
	for (const [index, line] of outline.lines.entries()) {
		if (line.start > offset) break;
		heading = outline.headings[index]?.text ?? heading;
	}
	return heading;
}
