/**
 * Exit code of one Codex shell command, from the session rollout file. Codex 0.175.0 sends
 * `PostToolUse` for a command that passed and for one that failed. The hook input holds no
 * exit code. The rollout `item_completed` line of the command holds it. The rollout format is
 * not a documented Codex interface, so every check fails closed.
 *
 * Limits: the file must be a regular file inside the real `<CODEX_HOME>/sessions` after all
 * symlinks resolve. The reader reads only the last {@link ROLLOUT_TAIL_BYTES} bytes, and it
 * parses only lines that hold the tool use ID. Only the integer `exit_code` leaves this
 * module. This module logs, stores and returns no other rollout content.
 * @packageDocumentation
 */
import { open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";

/** Bytes read from the end of the rollout file: 256 KiB. */
export const ROLLOUT_TAIL_BYTES = 256 * 1024;

/** Input of {@link readCommandExitCode}. */
export interface ExitCodeQuery {
	/** Codex home directory. The default is `$CODEX_HOME`, else `~/.codex`. */
	codexHome?: string;
	/** `transcript_path` of the `PostToolUse` input. */
	transcriptPath: string;
	/** `tool_use_id` of the `PostToolUse` input. */
	toolUseId: string;
}

/** Codex home from the environment, else `~/.codex`. */
function defaultCodexHome(): string {
	return process.env.CODEX_HOME || join(homedir(), ".codex");
}

/** Last {@link ROLLOUT_TAIL_BYTES} bytes of the regular file at `path`, or `undefined`. */
async function readTail(path: string): Promise<string | undefined> {
	const handle = await open(path, "r");
	try {
		const stat = await handle.stat();
		if (!stat.isFile()) return undefined;
		const start = Math.max(0, stat.size - ROLLOUT_TAIL_BYTES);
		const buffer = Buffer.alloc(stat.size - start);
		const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
		const text = buffer.subarray(0, bytesRead).toString("utf8");
		// A tail that starts inside a line drops that partial line.
		return start > 0 ? text.slice(text.indexOf("\n") + 1) : text;
	} finally {
		await handle.close();
	}
}

/**
 * Exit code in one parsed rollout line, when the line is the `item_completed` event of the
 * command execution with this ID. `null` means that the line is not about this command.
 * `undefined` means that the line is about this command but has no integer exit code.
 */
function exitCodeOf(
	line: unknown,
	toolUseId: string,
): number | null | undefined {
	if (typeof line !== "object" || line === null) return null;
	const payload = (line as { payload?: unknown }).payload;
	if (typeof payload !== "object" || payload === null) return null;
	const { type, item } = payload as { type?: unknown; item?: unknown };
	if (type !== "item_completed" || typeof item !== "object" || item === null)
		return null;
	const fields = item as { type?: unknown; id?: unknown; exit_code?: unknown };
	if (fields.type !== "CommandExecution" || fields.id !== toolUseId)
		return null;
	return Number.isInteger(fields.exit_code)
		? (fields.exit_code as number)
		: undefined;
}

/**
 * Read the exit code of one shell command from the Codex rollout file.
 *
 * @returns The integer exit code, or `undefined` on any mismatch. A mismatch is a path
 *   outside the sessions directory, a file that is not a regular file, or no matching line.
 *   A matching line with bad JSON or two matching lines that disagree are also mismatches.
 *   It never throws.
 */
export async function readCommandExitCode(
	query: ExitCodeQuery,
): Promise<number | undefined> {
	try {
		const sessions = await realpath(
			join(query.codexHome ?? defaultCodexHome(), "sessions"),
		);
		const file = await realpath(query.transcriptPath);
		if (!file.startsWith(sessions + sep)) return undefined;
		const tail = await readTail(file);
		if (tail === undefined) return undefined;
		let found: number | undefined;
		for (const line of tail.split("\n")) {
			if (!line.includes(query.toolUseId)) continue;
			const code = exitCodeOf(JSON.parse(line), query.toolUseId);
			if (code === null) continue;
			if (code === undefined) return undefined;
			if (found !== undefined && found !== code) return undefined;
			found = code;
		}
		return found;
	} catch {
		return undefined;
	}
}
