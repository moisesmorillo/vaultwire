/**
 * Session key of the Codex plugin: `codex-<PID of the nearest Codex process>`. The hook
 * processes and the plugin MCP server of one Codex process find the same ancestor, so they
 * share one core session state and one staging store.
 *
 * Codex 0.175.0 sets no process ID variable for its children (probe, 2026-12-13). The parent of
 * a hook command and of the MCP server is the `codex` process, or a shell between them. So both
 * walk the process table up to the nearest process named `codex`. The MCP server also checks
 * that a hook wrote the state of that key after the process started, against PID reuse.
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { basename } from "node:path";

/** Name of the Codex executable in the process table. */
const CODEX_PROCESS_NAME = "codex";

/** Most parent steps that the walk takes, against a broken table. */
const MAX_DEPTH = 64;

/** Longest wait for the process table, in milliseconds. It counts against the hook budget. */
const PROCESS_TABLE_TIMEOUT_MS = 500;

/** Slack for the start time of a process, which `ps` gives to the second. */
const START_TIME_SLACK_MS = 1_000;

/** One process row: parent PID, executable base name and start time. */
export interface ProcessRow {
	/** Parent process ID. */
	ppid: number;
	/** Base name of the executable path, which can hold spaces. */
	name: string;
	/** Start time in epoch milliseconds, to the second. Absent without an elapsed time column. */
	startedAt?: number;
}

/** Process table by PID. */
export type ProcessTable = ReadonlyMap<number, ProcessRow>;

/** Reader of the process table text, or `undefined` when it cannot read it. */
export type ProcessTableReader = () => Promise<string | undefined>;

/** Session key, or why the process has none. Without a key, memory is off. */
export type SessionKeyResult =
	| { ok: true; key: string }
	| {
			ok: false;
			/**
			 * `process_table`: `ps` failed twice. `codex_process`: no Codex process is above
			 * this process. `session_file`: the MCP server found no state that a hook of this
			 * Codex process wrote.
			 */
			reason: "process_table" | "codex_process" | "session_file";
	  };

/** Milliseconds in the elapsed time `[[dd-]hh:]mm:ss` of `ps`, or `undefined`. */
function elapsedMs(text: string): number | undefined {
	const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text);
	if (!match) return undefined;
	const [, days, hours, minutes, seconds] = match;
	return (
		((Number(days ?? 0) * 24 + Number(hours ?? 0)) * 60 + Number(minutes)) *
			60_000 +
		Number(seconds) * 1_000
	);
}

/**
 * Parse the output of `ps -A -o pid=,ppid=,etime=,comm=`. The command is the rest of the line,
 * so a path with spaces stays whole. Lines that are not a row are skipped.
 *
 * @param now - Time of the read in epoch milliseconds, for the start times.
 */
export function parseProcessTable(
	text: string,
	now: number = Date.now(),
): Map<number, ProcessRow> {
	const table = new Map<number, ProcessRow>();
	for (const line of text.split("\n")) {
		const match =
			/^\s*(\d+)\s+(\d+)\s+(?:((?:\d+-)?(?:\d+:)?\d+:\d+)\s+)?(.+?)\s*$/.exec(
				line,
			);
		if (!match?.[1] || !match[2] || !match[4]) continue;
		const elapsed = match[3] === undefined ? undefined : elapsedMs(match[3]);
		table.set(Number(match[1]), {
			ppid: Number(match[2]),
			name: basename(match[4]),
			...(elapsed === undefined ? {} : { startedAt: now - elapsed }),
		});
	}
	return table;
}

/**
 * PID of the nearest ancestor of `pid` whose executable is `codex`, or `undefined`. The process
 * itself never counts. The walk stops at PID 1, at an unknown PID, on a cycle or after
 * {@link MAX_DEPTH} steps.
 */
export function codexAncestor(
	table: ProcessTable,
	pid: number,
): number | undefined {
	let current = table.get(pid)?.ppid;
	for (let step = 0; step < MAX_DEPTH && current !== undefined; step += 1) {
		if (current <= 1) return undefined;
		const row = table.get(current);
		if (row === undefined) return undefined;
		if (row.name === CODEX_PROCESS_NAME) return current;
		current = row.ppid;
	}
	return undefined;
}

/** Read the process table with `ps`, or `undefined` on any failure or after the timeout. */
export function readProcessTable(): Promise<string | undefined> {
	return new Promise((resolve) => {
		execFile(
			"ps",
			["-A", "-o", "pid=,ppid=,etime=,comm="],
			{ timeout: PROCESS_TABLE_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
			(error, stdout) => resolve(error ? undefined : stdout),
		);
	});
}

/** Read the process table, and read it once more after a failure. */
async function readTwice(
	read: ProcessTableReader,
	now: number,
): Promise<ProcessTable | undefined> {
	const text = (await read()) ?? (await read());
	return text === undefined ? undefined : parseProcessTable(text, now);
}

/** Session key of a hook process: the key of the nearest Codex process above `pid`. */
export async function hookSessionKey(
	pid: number = process.pid,
	read: ProcessTableReader = readProcessTable,
): Promise<SessionKeyResult> {
	const table = await readTwice(read, Date.now());
	if (table === undefined) return { ok: false, reason: "process_table" };
	const ancestor = codexAncestor(table, pid);
	return ancestor === undefined
		? { ok: false, reason: "codex_process" }
		: { ok: true, key: `codex-${ancestor}` };
}

/** Last write time of the session state of one key in epoch milliseconds, or `undefined`. */
export type SessionFileTime = (key: string) => Promise<number | undefined>;

/**
 * Session key of the plugin MCP server. It takes the key of the nearest Codex process above
 * `pid` only when a hook wrote the state of that key after that process started. An older
 * state belongs to an earlier process with the same PID, so it gives `session_file`.
 *
 * @param now - Time of the read in epoch milliseconds, for the start times.
 */
export async function serverSessionKey(
	pid: number,
	read: ProcessTableReader,
	fileTime: SessionFileTime,
	now: number = Date.now(),
): Promise<SessionKeyResult> {
	const table = await readTwice(read, now);
	if (table === undefined) return { ok: false, reason: "process_table" };
	const ancestor = codexAncestor(table, pid);
	if (ancestor === undefined) return { ok: false, reason: "codex_process" };
	const key = `codex-${ancestor}`;
	const written = await fileTime(key).catch(() => undefined);
	const startedAt = table.get(ancestor)?.startedAt;
	if (
		written !== undefined &&
		(startedAt === undefined || written >= startedAt - START_TIME_SLACK_MS)
	)
		return { ok: true, key };
	return { ok: false, reason: "session_file" };
}
