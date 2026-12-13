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
 * command whose exit status another command can mask ({@link exitStatusCanBeMasked}).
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

/**
 * True when a shell operator outside quotes can hide the exit status of a command: a pipe
 * (`|`, `|&`), a list (`;`, `||`, a line break) or a background job (`&`). `&&` keeps the
 * failure of each part, and the redirections `2>&1`, `&>` and `>&` start no job. The check
 * also refuses operators inside parentheses and command substitution, because a subshell
 * hides a status in the same way. It never runs the command.
 */
export function exitStatusCanBeMasked(command: string): boolean {
	let quote: "'" | '"' | null = null;
	for (let index = 0; index < command.length; index += 1) {
		const char = command[index];
		if (quote !== null) {
			if (char === quote) quote = null;
			else if (char === "\\" && quote === '"') index += 1;
			continue;
		}
		if (char === "\\") {
			index += 1;
			continue;
		}
		if (char === "'" || char === '"') {
			quote = char;
			continue;
		}
		if (char === ";" || char === "\n" || char === "|") return true;
		if (char === "&") {
			const previous = command[index - 1];
			const next = command[index + 1];
			if (next === "&") {
				index += 1;
				continue;
			}
			if (previous === ">" || previous === "<" || next === ">") continue;
			return true;
		}
	}
	return false;
}
