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
	| "masked_exit_status"
	| "not_a_test_runner";

/**
 * Reason why `run` is no evidence, or `null` when the adapter can record it. It refuses an
 * empty command, a command over {@link MAX_TEST_COMMAND_BYTES} or one that fails the text safety
 * check (no candidate could cite it), a background or interrupted run (no known outcome), a
 * command whose exit status can differ from the status of the command that the model ran
 * ({@link exitStatusCanBeMasked}), and a command that is not a known test runner
 * ({@link runsTestRunner}).
 */
export function classifyTestRun(run: TestRun): TestRunRefusal | null {
	if (run.command === "") return "empty";
	if (new TextEncoder().encode(run.command).byteLength > MAX_TEST_COMMAND_BYTES)
		return "too_long";
	if (findMemoryTextHazard(run.command) !== null) return "unsafe_text";
	if (run.background === true) return "background";
	if (run.interrupted === true) return "interrupted";
	if (exitStatusCanBeMasked(run.command)) return "masked_exit_status";
	if (!runsTestRunner(run.command)) return "not_a_test_runner";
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
 * Known test runners: the leading words that a test command starts with, after assignments.
 * `bundle exec` must be followed by another runner.
 */
const TEST_RUNNERS: readonly (readonly string[])[] = [
	["bun"],
	["bunx"],
	["npm"],
	["npx"],
	["pnpm"],
	["yarn"],
	["node", "--test"],
	["deno", "test"],
	["vitest"],
	["jest"],
	["pytest"],
	["python", "-m", "pytest"],
	["python3", "-m", "pytest"],
	["go", "test"],
	["cargo", "test"],
	["make"],
	["gradle"],
	["./gradlew"],
	["mvn"],
	["dotnet", "test"],
	["rspec"],
	["bundle", "exec"],
	["mix", "test"],
	["swift", "test"],
	["ctest"],
];

/** JavaScript runners that can evaluate inline code with an option. */
const SCRIPT_RUNNERS: ReadonlySet<string> = new Set([
	"bun",
	"bunx",
	"npm",
	"npx",
	"pnpm",
	"yarn",
	"node",
	"deno",
]);

/** Options of {@link SCRIPT_RUNNERS} that run inline code or shell text. */
const INLINE_CODE_OPTIONS =
	/^(-e|-c|-p|--eval|--call|--print|--shell-mode)(=.*)?$/;

/** Shell programs that no runner argument may name, as in `bunx sh -c '…'`. */
const SHELL_PROGRAMS: ReadonlySet<string> = new Set([
	"sh",
	"bash",
	"zsh",
	"dash",
	"ksh",
	"mksh",
	"fish",
	"csh",
	"tcsh",
	"busybox",
]);

/** Programs that may follow a test runner in a pipeline after a pipefail command. */
const PIPE_SINKS: ReadonlySet<string> = new Set(["tail", "tee", "cat"]);

/**
 * Words of a simple command from its program on: leading assignments removed, and `env` with
 * only assignments after it removed. `env` with an option gives `null`, so `env -S` and
 * `env -i` never count as a runner.
 */
function programWords(words: readonly Word[]): string[] | null {
	let texts = words.map((word) => word.text);
	while (texts[0] !== undefined && ASSIGNMENT.test(texts[0]))
		texts = texts.slice(1);
	if (texts[0] !== "env") return texts;
	texts = texts.slice(1);
	while (texts[0] !== undefined && ASSIGNMENT.test(texts[0]))
		texts = texts.slice(1);
	return texts[0]?.startsWith("-") ? null : texts;
}

/**
 * Runner name of a program word: the word itself without a slash (and `./gradlew`), or the
 * base name of a path whose folder ends in `node_modules/.bin`. Any other path, and any path
 * with a `..` part, gives `undefined`.
 */
function runnerName(word: string): string | undefined {
	if (!word.includes("/") || word === "./gradlew") return word;
	const parts = word.split("/");
	if (parts.includes("..")) return undefined;
	const name = parts[parts.length - 1];
	return parts.length >= 3 &&
		parts[parts.length - 3] === "node_modules" &&
		parts[parts.length - 2] === ".bin" &&
		name !== undefined &&
		!name.includes("/")
		? name
		: undefined;
}

/** Text in a quoted word that a runner could pass to a shell: `;`, `|`, `&`, a line break, `$(`, a backquote. */
const SHELL_TEXT = /[;|&\n`]|\$\(/;

/** `make` options that ignore failed recipes: `-i`, a short flag group with `i`, `--ignore-errors`. */
const MAKE_IGNORE_OPTIONS = /^(-[A-Za-z0-9]*i[A-Za-z0-9]*|--ignore-errors)$/;

/** `go test` options that run the test binary or the tools through another program. */
const GO_EXEC_OPTIONS = /^--?(exec|toolexec)(=.*)?$/;

/** Assignments that change how `make` runs recipes. Refused before any runner. */
const MAKE_ASSIGNMENT = /^(SHELL|MAKEFLAGS|GNUMAKEFLAGS|MFLAGS)=/;

/** True when `words` (from the program on) start with a known test runner. */
function isTestRunner(words: readonly string[]): boolean {
	const name = words[0] === undefined ? undefined : runnerName(words[0]);
	if (name === undefined) return false;
	const named = [name, ...words.slice(1)];
	const runner = TEST_RUNNERS.find((prefix) =>
		prefix.every((word, index) => named[index] === word),
	);
	if (runner === undefined) return false;
	const rest = named.slice(runner.length);
	if (runner[0] === "bundle") return isTestRunner(rest);
	if (rest.some((word) => SHELL_PROGRAMS.has(programName(word)))) return false;
	if (
		runner[0] === "make" &&
		rest.some(
			(word) => MAKE_IGNORE_OPTIONS.test(word) || MAKE_ASSIGNMENT.test(word),
		)
	)
		return false;
	if (runner[0] === "go" && rest.some((word) => GO_EXEC_OPTIONS.test(word)))
		return false;
	return !(
		SCRIPT_RUNNERS.has(runner[0] ?? "") &&
		rest.some((word) => INLINE_CODE_OPTIONS.test(word))
	);
}

/**
 * True when a simple command can run other shell text through its words: a quoted word that
 * holds {@link SHELL_TEXT}, or an assignment from {@link MAKE_ASSIGNMENT}. Unquoted words
 * cannot hold these, because the tokenizer refuses or splits them, except the redirections.
 */
function holdsShellText(words: readonly Word[]): boolean {
	return words.some(
		(word) =>
			(word.quoted && SHELL_TEXT.test(word.text)) ||
			MAKE_ASSIGNMENT.test(word.text),
	);
}

/** Program name of a simple command, after assignments and `env`, or `undefined`. */
function firstProgram(segment: Segment): string | undefined {
	const words = programWords(segment.words);
	return words?.[0] === undefined ? undefined : programName(words[0]);
}

/** The accepted forms of the pipefail command, word for word. */
const PIPEFAIL_FORMS: readonly (readonly string[])[] = [
	["set", "-o", "pipefail"],
	["set", "-euo", "pipefail"],
	["set", "-o", "errexit", "-o", "pipefail"],
];

/** True for exactly one of {@link PIPEFAIL_FORMS}. */
function isPipefail(segment: Segment): boolean {
	const words = segment.words.map((word) => word.text);
	return PIPEFAIL_FORMS.some(
		(form) =>
			form.length === words.length &&
			form.every((word, index) => words[index] === word),
	);
}

/** True for exactly `cd <dir>`. */
function isChangeDirectory(segment: Segment): boolean {
	return segment.words.length === 2 && segment.words[0]?.text === "cd";
}

/** Pipelines of a split command: groups of simple commands joined by `|`, in order. */
function pipelines(segments: readonly Segment[]): Segment[][] {
	const groups: Segment[][] = [[]];
	for (const segment of segments) {
		groups[groups.length - 1]?.push(segment);
		if (segment.separator === "&&" || segment.separator === ";")
			groups.push([]);
	}
	return groups.filter((group) => group.length > 0);
}

/**
 * True when the exit status of `command` can differ from the status of the command that the
 * model ran, so an observed outcome is no evidence. It never runs the command. It refuses:
 *
 * - `$(`, a backquote, `$'`, `<(` and `>(` outside single quotes, and parentheses, a line
 *   break, `||`, `|&` and a background `&` outside quotes;
 * - an unquoted `!` word, which inverts a status;
 * - `;` anywhere;
 * - a pipeline, except after `set -o pipefail &&`, `set -euo pipefail &&` or
 *   `set -o errexit -o pipefail &&` (exactly these), when each stage after the first is
 *   `tail`, `tee` or `cat`. Pipefail then makes the pipeline fail when any stage
 *   fails, and these stages read all their input. `head` or `grep -q` can stop early.
 *
 * It keeps `&&`, assignments and the redirections `2>&1`, `&>` and `>&`.
 */
export function exitStatusCanBeMasked(command: string): boolean {
	const segments = splitCommand(command);
	if (segments === null) return true;
	if (
		segments.some(
			(segment) =>
				segment.separator === ";" ||
				segment.words.some((word) => word.text === "!" && !word.quoted),
		)
	)
		return true;
	let pipefail = false;
	for (const pipeline of pipelines(segments)) {
		if (pipeline.length === 1) {
			if (pipeline[0] && isPipefail(pipeline[0])) pipefail = true;
			continue;
		}
		if (!pipefail) return true;
		const sinks = pipeline.slice(1).map(firstProgram);
		if (!sinks.every((name) => name !== undefined && PIPE_SINKS.has(name)))
			return true;
	}
	return false;
}

/**
 * True when every pipeline of `command` runs a known test runner: after one optional leading
 * `cd <dir> &&` and one optional pipefail command, the first stage of each pipeline must
 * start with a runner from {@link TEST_RUNNERS}, after assignments and `env` with assignments.
 * A runner path counts only in a `node_modules/.bin` folder ({@link runnerName}). Runner
 * arguments may not name a shell or hold shell text ({@link holdsShellText}). JavaScript
 * runners may not take an inline-code option such as `-e` or `-c`. `make` may not ignore
 * errors or change its shell, and `go test` may not run through `-exec` or `-toolexec`. A
 * command without a runner gives false.
 */
export function runsTestRunner(command: string): boolean {
	const segments = splitCommand(command);
	if (segments === null) return false;
	let groups = pipelines(segments);
	const first = groups[0]?.[0];
	if (groups[0]?.length === 1 && first && isChangeDirectory(first))
		groups = groups.slice(1);
	const pipefail = groups[0]?.[0];
	if (groups[0]?.length === 1 && pipefail && isPipefail(pipefail))
		groups = groups.slice(1);
	return (
		groups.length > 0 &&
		groups.every((group) => {
			const segment = group[0];
			if (segment === undefined || holdsShellText(segment.words)) return false;
			const words = programWords(segment.words);
			return words !== null && isTestRunner(words);
		})
	);
}
