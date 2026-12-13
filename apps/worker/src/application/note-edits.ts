import type { FileFailure, NoteEdit } from "@vaultwire/protocol";
import { outlineMarkdown } from "@worker/application/markdown-sections";

/** One exact replacement as the pure transform reads it. */
type Replacement = Readonly<{
	/** Non-empty text to find with exact UTF-16 code-unit equality. */
	old_string: string;
	/** Literal replacement text. `$` sequences have no special meaning. */
	new_string: string;
	/** Replace every non-overlapping match instead of requiring exactly one. */
	replace_all?: boolean;
}>;

/** Task selector as the pure transform reads it. */
type TaskSelector = Readonly<{ text: string }> | Readonly<{ block_id: string }>;

/**
 * Result of one pure edit transform. A failure carries no content, so the caller publishes nothing.
 * Only edit-specific failure kinds appear here.
 */
export type NoteEditResult =
	| { ok: true; content: string }
	| {
			ok: false;
			failure: Extract<
				FileFailure,
				{
					kind:
						| "match_not_found"
						| "match_not_unique"
						| "task_not_found"
						| "task_not_unique"
						| "task_unchanged";
				}
			>;
	  };

/**
 * Apply one validated edit to the current note text.
 * `today` is the UTC `YYYY-MM-DD` date that a `set_task` edit uses when it has no `date`.
 */
export function applyNoteEdit(
	content: string,
	edit: NoteEdit,
	today: string,
): NoteEditResult {
	if (edit.kind === "replace")
		return applyReplacements(content, edit.replacements);
	return setTask(content, edit.selector, edit.done, edit.date ?? today);
}

/**
 * Apply ordered exact replacements to the evolving text, all or nothing.
 * Matching uses UTF-16 code units with no case, line-ending, or Unicode normalization.
 * An item without `replace_all` fails unless its text occurs exactly once at that step.
 * The first failing item returns its zero-based index and no content.
 */
export function applyReplacements(
	content: string,
	replacements: readonly Replacement[],
): NoteEditResult {
	let current = content;
	for (const [index, item] of replacements.entries()) {
		const count = countOccurrences(current, item.old_string);
		if (count === 0)
			return {
				ok: false,
				failure: { kind: "match_not_found", edit_index: index },
			};
		if (count > 1 && item.replace_all !== true)
			return {
				ok: false,
				failure: {
					kind: "match_not_unique",
					edit_index: index,
					match_count: count,
				},
			};
		current = current.split(item.old_string).join(item.new_string);
	}
	return { ok: true, content: current };
}

/** Count non-overlapping occurrences of a non-empty needle, scanning left to right. */
function countOccurrences(haystack: string, needle: string): number {
	let count = 0;
	for (
		let at = haystack.indexOf(needle);
		at >= 0;
		at = haystack.indexOf(needle, at + needle.length)
	)
		count += 1;
	return count;
}

/**
 * Task list item pattern. It allows indentation and blockquote markers before the list marker.
 * The marker is a bullet (`-`, `*`, `+`) or an ordered marker (`1.` or `1)`).
 * Whitespace, a `[ ]`, `[x]` or `[X]` checkbox, and the description follow.
 */
const TASK_LINE =
	/^((?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])(\](?:[ \t]+|$))(.*)$/;

/** Trailing block id with its leading whitespace and any trailing whitespace. */
const TRAILING_BLOCK_ID = /[ \t]+\^([A-Za-z0-9-]+)[ \t]*$/;

/** Trailing Tasks-plugin done-date token with its leading whitespace. */
const TRAILING_DONE_DATE = /[ \t]*✅[ \t]*\d{4}-\d{2}-\d{2}$/;

/** One parsed task line in the source. */
type ParsedTask = Readonly<{
	/** Line index in the outline. */
	line: number;
	/** Text up to and including `[`. */
	head: string;
	/** True when the checkbox holds `x` or `X`. */
	done: boolean;
	/** Text from `]` through the whitespace after it. */
	close: string;
	/** Description without the done-date token, block id, or their trailing whitespace. */
	core: string;
	/** Whitespace that ended the description before the block id or line end. */
	gap: string;
	/** The block id suffix with its whitespace, or empty. */
	blockSuffix: string;
	/** Block id without `^`, or undefined. */
	blockId: string | undefined;
}>;

/**
 * Set one task's checkbox and its Tasks-plugin done date.
 * The scan skips tasks in YAML frontmatter and fenced code.
 * A text selector must equal the trimmed description. The description excludes the marker,
 * the checkbox, a trailing done date, and a trailing block id.
 * `done: true` writes `[x]` and puts ` ✅ <date>` before a trailing block id. `done: false` writes
 * `[ ]` and removes the done date. A task already in the requested state returns `task_unchanged`.
 */
export function setTask(
	content: string,
	selector: TaskSelector,
	done: boolean,
	date: string,
): NoteEditResult {
	const outline = outlineMarkdown(content);
	const frontmatterEnd = frontmatterLineCount(outline.lines);
	const matches = outline.lines.flatMap((line, index) => {
		if (index < frontmatterEnd || outline.fenced[index]) return [];
		const task = parseTask(line.text, index);
		if (task === undefined) return [];
		const selected =
			"text" in selector
				? task.core.trim() === selector.text.trim()
				: task.blockId === selector.block_id;
		return selected ? [task] : [];
	});
	if (matches.length === 0)
		return { ok: false, failure: { kind: "task_not_found" } };
	if (matches.length > 1)
		return {
			ok: false,
			failure: { kind: "task_not_unique", match_count: matches.length },
		};
	const [task] = matches;
	if (task === undefined)
		return { ok: false, failure: { kind: "task_not_found" } };
	if (task.done === done)
		return { ok: false, failure: { kind: "task_unchanged" } };
	const line = outline.lines[task.line];
	if (line === undefined)
		return { ok: false, failure: { kind: "task_not_found" } };
	const description = done ? `${task.core} ✅ ${date}` : task.core;
	const text = `${task.head}${done ? "x" : " "}${task.close}${description}${task.gap}${task.blockSuffix}`;
	return {
		ok: true,
		content: `${content.slice(0, line.start)}${text}${content.slice(line.start + line.text.length)}`,
	};
}

/** Parse one line as a task item, or return undefined for any other line. */
function parseTask(text: string, line: number): ParsedTask | undefined {
	const match = TASK_LINE.exec(text);
	if (!match) return undefined;
	const rest = match[4] ?? "";
	const block = TRAILING_BLOCK_ID.exec(rest);
	const beforeBlock = block ? rest.slice(0, block.index) : rest;
	const trimmed = beforeBlock.replace(/[ \t]+$/, "");
	const gap = beforeBlock.slice(trimmed.length);
	return {
		line,
		head: match[1] ?? "",
		done: match[2] !== " ",
		close: match[3] ?? "",
		core: trimmed.replace(TRAILING_DONE_DATE, ""),
		gap,
		blockSuffix: block ? rest.slice(block.index) : "",
		blockId: block?.[1],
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
