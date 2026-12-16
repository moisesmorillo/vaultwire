/**
 * Reads of the Codex session rollout file, an undocumented Codex format. Every check fails
 * closed.
 *
 * - {@link readCommandExitCode} gives the exit code of one shell command. Codex 0.175.0 sends
 *   `PostToolUse` for a command that passed and for one that failed, without the exit code.
 * - {@link rolloutInheritance} tells whether the session holds turns that this process did not
 *   see: a fork, or a resume in a new Codex process.
 *
 * Limits: after all symlinks resolve, the file must be a regular file inside the real
 * `<CODEX_HOME>/sessions`, and its name must end in `-<session ID>.jsonl`. The reader opens it
 * without following a symlink and without a wait, and checks that the open file is the checked
 * file. It reads at most {@link ROLLOUT_SCAN_BYTES} bytes and parses only candidate lines. Only
 * an integer exit code or a yes or no answer leaves this module.
 * @packageDocumentation
 */
import { constants } from "node:fs";
import { type FileHandle, lstat, open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, sep } from "node:path";

/** Most bytes that one scan reads: 4 MiB. */
export const ROLLOUT_SCAN_BYTES = 4 * 1024 * 1024;

/** Bytes of one read. */
const CHUNK_BYTES = 64 * 1024;

/** Most bytes of the first line (`session_meta`). */
const META_BYTES = 256 * 1024;

/** Line feed byte. */
const LINE_FEED = 0x0a;

/** Session IDs that can end a file name: URL-safe characters, 8 to 128. */
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

/** Location of one rollout file. */
export interface RolloutLocation {
	/** Codex home directory. The default is `$CODEX_HOME`, else `~/.codex`. */
	codexHome?: string;
	/** `transcript_path` of the hook input. Absent for an ephemeral session. */
	transcriptPath: string | undefined;
	/** Thread that owns the file: the `session_id` of the hook input, or the thread of a subagent. */
	sessionId: string;
}

/** Codex home from the environment, else `~/.codex`. */
function defaultCodexHome(): string {
	return process.env.CODEX_HOME || join(homedir(), ".codex");
}

/** One open rollout file and its size in bytes. */
interface OpenRollout {
	/** Read-only handle. The caller closes it. */
	handle: FileHandle;
	/** Size at open time. */
	size: number;
}

/**
 * Open the rollout file at `location` with every limit of this module, or give `undefined`.
 * It never throws.
 */
async function openRollout(
	location: RolloutLocation,
): Promise<OpenRollout | undefined> {
	const { transcriptPath, sessionId } = location;
	if (transcriptPath === undefined || !SESSION_ID_PATTERN.test(sessionId))
		return undefined;
	try {
		const sessions = await realpath(
			join(location.codexHome ?? defaultCodexHome(), "sessions"),
		);
		const file = await realpath(transcriptPath);
		if (!file.startsWith(sessions + sep)) return undefined;
		if (!basename(file).endsWith(`-${sessionId}.jsonl`)) return undefined;
		const checked = await lstat(file);
		if (!checked.isFile()) return undefined;
		const handle = await open(
			file,
			constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
		);
		const opened = await handle.stat();
		if (
			!opened.isFile() ||
			opened.dev !== checked.dev ||
			opened.ino !== checked.ino
		) {
			await handle.close();
			return undefined;
		}
		return { handle, size: opened.size };
	} catch {
		return undefined;
	}
}

/** Bytes `[start, end)` of `handle`. */
async function readRange(
	handle: FileHandle,
	start: number,
	end: number,
): Promise<Buffer> {
	const buffer = Buffer.alloc(end - start);
	const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
	return buffer.subarray(0, bytesRead);
}

/**
 * Complete lines of the last {@link ROLLOUT_SCAN_BYTES} bytes, last line first. The bytes after
 * the last line feed of the file are a partial line, and they never come out. A line that
 * starts before the scanned bytes never comes out either.
 */
async function* linesBackward(file: OpenRollout): AsyncGenerator<Buffer> {
	const floor = Math.max(0, file.size - ROLLOUT_SCAN_BYTES);
	let end = file.size;
	// Bytes of the line that the later window started with: its end, without the line feed.
	let carry: Buffer = Buffer.alloc(0);
	// True until the scan passes the last line feed of the file.
	let inPartialTail = true;
	while (end > floor) {
		const start = Math.max(floor, end - CHUNK_BYTES);
		const block = Buffer.concat([
			await readRange(file.handle, start, end),
			carry,
		]);
		const pieces: Buffer[] = [];
		let from = 0;
		for (let index = block.indexOf(LINE_FEED); index >= 0; ) {
			pieces.push(block.subarray(from, index));
			from = index + 1;
			index = block.indexOf(LINE_FEED, from);
		}
		const after = block.subarray(from);
		if (pieces.length === 0) {
			// No line feed: the window is inside one line.
			carry = inPartialTail ? Buffer.alloc(0) : block;
		} else {
			const lines = pieces.slice(1);
			if (!inPartialTail) lines.push(after);
			inPartialTail = false;
			const head = pieces[0] ?? Buffer.alloc(0);
			if (start === 0) lines.unshift(head);
			else carry = head;
			for (let index = lines.length - 1; index >= 0; index -= 1) {
				const line = lines[index];
				if (line !== undefined && line.length > 0) yield line;
			}
		}
		end = start;
	}
}

/**
 * Exit code in one parsed rollout line, when the line is the `item_completed` event of the
 * command execution with this ID. `null` means that the line is about another item.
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
 * Read the exit code of one shell command from the rollout of its session.
 *
 * @returns The integer exit code, or `undefined` on any mismatch. Mismatches are a file that
 *   fails a limit of this module, and no matching complete line in the scanned bytes. A
 *   matching line with bad JSON, or two matching lines that disagree, also give `undefined`.
 *   It never throws.
 */
export async function readCommandExitCode(
	query: RolloutLocation & { toolUseId: string },
): Promise<number | undefined> {
	if (query.toolUseId === "") return undefined;
	const file = await openRollout(query);
	if (file === undefined) return undefined;
	const needle = Buffer.from(query.toolUseId, "utf8");
	try {
		let found: number | undefined;
		for await (const line of linesBackward(file)) {
			if (!line.includes(needle)) continue;
			const code = exitCodeOf(
				JSON.parse(line.toString("utf8")),
				query.toolUseId,
			);
			if (code === null) continue;
			if (code === undefined) return undefined;
			if (found !== undefined && found !== code) return undefined;
			found = code;
		}
		return found;
	} catch {
		return undefined;
	} finally {
		await file.handle.close();
	}
}

/** Turn ID of a parsed `task_started` line, or `undefined`. */
function startedTurn(line: unknown): string | undefined {
	const payload = (line as { payload?: Record<string, unknown> } | null)
		?.payload;
	if (payload?.type !== "task_started") return undefined;
	const attribution = payload.turn_attribution as
		| { turn_id?: unknown }
		| undefined;
	const turn = attribution?.turn_id ?? payload.turn_id;
	return typeof turn === "string" ? turn : undefined;
}

/** Marker that every candidate `task_started` line holds. */
const TASK_STARTED = Buffer.from('"task_started"', "utf8");

/**
 * Why a thread holds turns that the hooks of this process did not see:
 *
 * - `forked`: the `session_meta` line names a fork parent.
 * - `earlier_turns`: a `task_started` line names another turn. This is a resume in a new Codex
 *   process, or a thread whose first hook did not run, for example because the plugin got its
 *   hook trust in the middle of the session.
 * - `no_rollout`: the hook input has no rollout, as in an ephemeral session.
 * - `unverified`: the rollout fails a limit, does not parse, or names another session.
 */
export const INHERIT_CAUSES = [
	"forked",
	"earlier_turns",
	"no_rollout",
	"unverified",
] as const;

/** One cause of {@link INHERIT_CAUSES}. */
export type InheritCause = (typeof INHERIT_CAUSES)[number];

/**
 * Cause of inheritance of the thread of `query`, or `undefined` for a thread whose rollout
 * holds only the current turn. A first line over 256 KiB or a file larger than the scan limit
 * gives `unverified`. It never throws.
 */
export async function rolloutInheritance(
	query: RolloutLocation & { turnId: string },
): Promise<InheritCause | undefined> {
	if (query.transcriptPath === undefined) return "no_rollout";
	const file = await openRollout(query);
	if (file === undefined) return "unverified";
	try {
		if (file.size > ROLLOUT_SCAN_BYTES) return "unverified";
		const head = await readRange(
			file.handle,
			0,
			Math.min(file.size, META_BYTES),
		);
		const metaEnd = head.indexOf(LINE_FEED);
		if (metaEnd < 0) return "unverified";
		const meta = JSON.parse(head.subarray(0, metaEnd).toString("utf8")) as {
			type?: unknown;
			payload?: { id?: unknown; forked_from_id?: unknown };
		};
		if (meta.type !== "session_meta" || meta.payload?.id !== query.sessionId)
			return "unverified";
		if (
			meta.payload.forked_from_id !== undefined &&
			meta.payload.forked_from_id !== null
		)
			return "forked";
		const rest = await readRange(file.handle, metaEnd + 1, file.size);
		let from = 0;
		for (let index = rest.indexOf(LINE_FEED); index >= 0; ) {
			const line = rest.subarray(from, index);
			from = index + 1;
			index = rest.indexOf(LINE_FEED, from);
			if (!line.includes(TASK_STARTED)) continue;
			const turn = startedTurn(JSON.parse(line.toString("utf8")));
			if (turn !== undefined && turn !== query.turnId) return "earlier_turns";
		}
		return undefined;
	} catch {
		return "unverified";
	} finally {
		await file.handle.close();
	}
}
