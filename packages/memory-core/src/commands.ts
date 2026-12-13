/**
 * Classifier of observed test runs, shared by every host wrapper. A host passes the raw fields
 * of its post-tool event. An outcome is evidence only when the command finished and the exit
 * status of the whole command is the exit status of the command that the model ran.
 * @packageDocumentation
 */
import { findMemoryTextHazard } from "@vaultwire/protocol";

/** Longest command that a run can cite, in UTF-8 bytes. */
export const MAX_TEST_COMMAND_BYTES = 256;

/** One finished or unfinished shell run, as the host saw it. */
export interface TestRun {
	/** Command text as the model gave it. */
	command: string;
	/** `pass` for exit 0, `fail` for another exit status. */
	outcome: "pass" | "fail";
	/** True when the host returned before the command ended, for example a background job. */
	background?: boolean;
	/** True when the user or the host stopped the command. */
	interrupted?: boolean;
}

/** Why a run is no evidence. */
export type TestRunRefusal =
	| "empty"
	| "too_long"
	| "unsafe_text"
	| "background"
	| "interrupted"
	| "masked_exit_status";

/**
 * Reason why `run` is no evidence, or `null` when the adapter can record it. It refuses an
 * empty command, a command over {@link MAX_TEST_COMMAND_BYTES} or one that fails the text safety
 * check (no candidate could cite it), a background or interrupted run (no known outcome), and a
 * command whose exit status can differ from the status of the command that the model ran
 * ({@link exitStatusCanBeMasked}).
 */
export function classifyTestRun(run: TestRun): TestRunRefusal | null {
	if (run.command === "") return "empty";
	if (new TextEncoder().encode(run.command).byteLength > MAX_TEST_COMMAND_BYTES)
		return "too_long";
	if (findMemoryTextHazard(run.command) !== null) return "unsafe_text";
	if (run.background === true) return "background";
	if (run.interrupted === true) return "interrupted";
	if (exitStatusCanBeMasked(run.command)) return "masked_exit_status";
	return null;
}

/** One shell word: its text without quotes, and whether any part of it was quoted. */
interface Word {
	/** Text with quotes and escapes removed. */
	text: string;
	/** True when a quote or an escape was part of the word. */
	quoted: boolean;
}

/** Words of one simple command and the separator that follows it, if any. */
interface Segment {
	/** Words of the simple command. */
	words: Word[];
	/** Separator after the command: `&&`, `;` or `|`. Absent for the last command. */
	separator?: "&&" | ";" | "|";
}

/**
 * Programs that run other shell text, or change how the shell reports a status, as the first
 * word of a simple command: `sh -c '... ; true'` hides a status as well as `;` does.
 */
const WRAPPER_PROGRAMS: ReadonlySet<string> = new Set([
	"sh",
	"bash",
	"zsh",
	"dash",
	"eval",
	"trap",
	"exec",
	"setsid",
	"xargs",
]);

/** Pattern of a variable assignment word, such as `FOO=1`. */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * Split `command` into simple commands, or return `null` when the text holds a construct that
 * can hide or replace an exit status. Outside single quotes it refuses `$(`, `$'`, a backquote,
 * `<(` and `>(`. Outside quotes it also refuses parentheses, a line break, `||`, `|&` and a
 * background `&`. `&&`, `;` and `|` become separators. `2>&1`, `&>` and `>&` stay in a word.
 */
function splitCommand(command: string): Segment[] | null {
	const segments: Segment[] = [];
	let words: Word[] = [];
	let text = "";
	let quoted = false;
	let open = false;
	let quote: "'" | '"' | null = null;
	/** End the current word, if one is open. */
	const endWord = () => {
		if (open) words.push({ text, quoted });
		text = "";
		quoted = false;
		open = false;
	};
	/** End the current simple command with `separator`. */
	const endSegment = (separator: Segment["separator"]) => {
		endWord();
		segments.push({ words, separator });
		words = [];
	};
	for (let index = 0; index < command.length; index += 1) {
		const char = command[index] ?? "";
		const next = command[index + 1];
		if (quote === "'") {
			if (char === "'") quote = null;
			else text += char;
			continue;
		}
		if (char === "`" || (char === "$" && next === "(")) return null;
		if (quote === '"') {
			if (char === '"') quote = null;
			else if (char === "\\") {
				text += next ?? "";
				index += 1;
			} else text += char;
			continue;
		}
		if (char === "$" && next === "'") return null;
		if ((char === "<" || char === ">") && next === "(") return null;
		switch (char) {
			case "\\":
				text += next ?? "";
				quoted = true;
				open = true;
				index += 1;
				continue;
			case "'":
			case '"':
				quote = char;
				quoted = true;
				open = true;
				continue;
			case " ":
			case "\t":
				endWord();
				continue;
			case "\n":
			case "(":
			case ")":
				return null;
			case ";":
				endSegment(";");
				continue;
			case "|":
				if (next === "|" || next === "&") return null;
				endSegment("|");
				continue;
			case "&": {
				if (next === "&") {
					endSegment("&&");
					index += 1;
					continue;
				}
				const previous = command[index - 1];
				if (previous !== ">" && previous !== "<" && next !== ">") return null;
				break;
			}
		}
		text += char;
		open = true;
	}
	if (quote !== null) return null;
	endSegment(undefined);
	return segments;
}

/** Base name of a program word, so `/bin/bash` counts as `bash`. */
function programName(word: string): string {
	return word.slice(word.lastIndexOf("/") + 1);
}

/**
 * True when a simple command runs a wrapper program, or `env -S`: after leading assignments,
 * and through `env` with its options and assignments.
 */
function runsWrapper(words: readonly Word[]): boolean {
	let index = 0;
	while (index < words.length && ASSIGNMENT.test(words[index]?.text ?? ""))
		index += 1;
	const first = words[index]?.text;
	if (first === undefined) return false;
	if (WRAPPER_PROGRAMS.has(programName(first))) return true;
	if (programName(first) !== "env") return false;
	for (const word of words.slice(index + 1)) {
		if (word.text.startsWith("-S") || word.text.startsWith("--split-string"))
			return true;
		if (word.text.startsWith("-") || ASSIGNMENT.test(word.text)) continue;
		return WRAPPER_PROGRAMS.has(programName(word.text));
	}
	return false;
}

/**
 * True when the first simple command is `set` with `pipefail` turned on, as in
 * `set -o pipefail` or `set -euo pipefail`.
 */
function setsPipefail(segment: Segment | undefined): boolean {
	const words = segment?.words.map((word) => word.text) ?? [];
	if (words[0] !== "set") return false;
	return words.some(
		(word, index) =>
			word === "pipefail" && /^-[A-Za-z]*o$/.test(words[index - 1] ?? ""),
	);
}

/**
 * True when the exit status of `command` can differ from the status of the command that the
 * model ran, so an observed outcome is no evidence. It never runs the command. It refuses:
 *
 * - `$(`, a backquote, `$'`, `<(` and `>(` outside single quotes, and parentheses, a line
 *   break, `||`, `|&` and a background `&` outside quotes;
 * - an unquoted `!` word, which inverts a status;
 * - a simple command whose program, after assignments and through `env`, is `sh`, `bash`,
 *   `zsh`, `dash`, `eval`, `trap`, `exec`, `setsid` or `xargs`, and `env -S`;
 * - `;` and `|`, except one form: a first command `set -o pipefail` (or `set -euo pipefail`),
 *   then `;` or `&&`, then pipelines joined by `&&`. Pipefail makes a pipeline fail when any
 *   part fails.
 *
 * It keeps `&&`, assignments, `cd … &&` prefixes and the redirections `2>&1`, `&>` and `>&`.
 */
export function exitStatusCanBeMasked(command: string): boolean {
	const segments = splitCommand(command);
	if (segments === null) return true;
	for (const segment of segments)
		if (
			segment.words.some((word) => word.text === "!" && !word.quoted) ||
			runsWrapper(segment.words)
		)
			return true;
	const separators = segments.flatMap((segment) =>
		segment.separator === undefined ? [] : [segment.separator],
	);
	if (setsPipefail(segments[0]) && separators[0] !== "|")
		return separators.slice(1).some((separator) => separator === ";");
	return separators.some((separator) => separator !== "&&");
}
