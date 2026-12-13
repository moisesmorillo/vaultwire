/**
 * Session key of the Claude Code plugin: `claude-<PID of the nearest Claude Code process>`.
 * Hook processes and the plugin MCP server of one Claude Code process find the same ancestor,
 * so they share one core session state and one staging store. The key does not change after a
 * `/clear`. The core starts a fresh state when the host session ID changes.
 *
 * Claude Code 2.1.346 sets `CLAUDE_PID` in hook processes, but not in the plugin MCP server,
 * which inherits the value of an outer session when it has one (probe, 2026-12-13). So a hook
 * uses `CLAUDE_PID` when that PID is one of its ancestors, else the nearest process named
 * `claude`. The MCP server takes the nearest ancestor that has a session state file, which a
 * hook wrote, else the nearest process named `claude`.
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { basename } from "node:path";

/** Name of the Claude Code executable in the process table. */
const CLAUDE_PROCESS_NAME = "claude";

/** Most parent steps that the walk takes, against a broken table. */
const MAX_DEPTH = 64;

/** Longest wait for the process table, in milliseconds. It counts against the hook budget. */
const PROCESS_TABLE_TIMEOUT_MS = 500;

/** One process row: parent PID and executable base name. */
export interface ProcessRow {
	/** Parent process ID. */
	ppid: number;
	/** Base name of the executable path, which can hold spaces. */
	name: string;
}

/** Process table by PID. */
export type ProcessTable = ReadonlyMap<number, ProcessRow>;

/** Reader of the process table text, or `undefined` when it cannot read it. */
export type ProcessTableReader = () => Promise<string | undefined>;

/**
 * Parse the output of `ps -A -o pid=,ppid=,comm=`. The command is the rest of the line, so a
 * path with spaces stays whole. Lines that are not a row are skipped.
 */
export function parseProcessTable(text: string): Map<number, ProcessRow> {
	const table = new Map<number, ProcessRow>();
	for (const line of text.split("\n")) {
		const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
		if (!match?.[1] || !match[2] || !match[3]) continue;
		table.set(Number(match[1]), {
			ppid: Number(match[2]),
			name: basename(match[3]),
		});
	}
	return table;
}

/**
 * PID of the nearest ancestor of `pid` whose executable is `claude`, or `undefined`. The
 * process itself never counts. The walk passes shells and node shims between the host and the
 * process, and stops at PID 1, at an unknown PID or on a cycle.
 */
export function claudeAncestor(
	table: ProcessTable,
	pid: number,
): number | undefined {
	let current = table.get(pid)?.ppid;
	for (let step = 0; step < MAX_DEPTH && current !== undefined; step += 1) {
		if (current <= 1) return undefined;
		const row = table.get(current);
		if (row === undefined) return undefined;
		if (row.name === CLAUDE_PROCESS_NAME) return current;
		current = row.ppid;
	}
	return undefined;
}

/** Read the process table with `ps`, or `undefined` on any failure or after the timeout. */
export function readProcessTable(): Promise<string | undefined> {
	return new Promise((resolve) => {
		execFile(
			"ps",
			["-A", "-o", "pid=,ppid=,comm="],
			{ timeout: PROCESS_TABLE_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
			(error, stdout) => resolve(error ? undefined : stdout),
		);
	});
}

/** Session key, or why the process has none. */
export type SessionKeyResult =
	| { ok: true; key: string }
	| {
			ok: false;
			/**
			 * `process_table`: `ps` failed twice, a passing problem. `claude_process`: the
			 * table has no Claude Code process above this process.
			 */
			reason: "process_table" | "claude_process";
	  };

/** Pattern of one process ID in `CLAUDE_PID`: decimal digits only. */
const PROCESS_ID_PATTERN = /^[0-9]{1,20}$/;

/** Read the process table, and read it once more after a failure. */
async function readTwice(
	read: ProcessTableReader,
): Promise<ProcessTable | undefined> {
	const text = (await read()) ?? (await read());
	return text === undefined ? undefined : parseProcessTable(text);
}

/** True when `ancestor` is a parent, or a parent of a parent, of `pid` in `table`. */
export function isAncestor(
	table: ProcessTable,
	pid: number,
	ancestor: number,
): boolean {
	let current = table.get(pid)?.ppid;
	for (let step = 0; step < MAX_DEPTH && current !== undefined; step += 1) {
		if (current === ancestor) return true;
		if (current <= 1) return false;
		current = table.get(current)?.ppid;
	}
	return false;
}

/** Key of the nearest Claude Code process above `pid`, or the reason why none exists. */
function nearestKey(table: ProcessTable, pid: number): SessionKeyResult {
	const ancestor = claudeAncestor(table, pid);
	return ancestor === undefined
		? { ok: false, reason: "claude_process" }
		: { ok: true, key: `claude-${ancestor}` };
}

/**
 * Session key of a hook process: `claude-<CLAUDE_PID>` when that PID is an ancestor of `pid`,
 * else the key of the nearest process named `claude`. Reads the process table at most twice.
 */
export async function hookSessionKey(
	pid: number = process.pid,
	env: NodeJS.ProcessEnv = process.env,
	read: ProcessTableReader = readProcessTable,
): Promise<SessionKeyResult> {
	const table = await readTwice(read);
	if (table === undefined) return { ok: false, reason: "process_table" };
	const claudePid = env.CLAUDE_PID;
	if (
		claudePid !== undefined &&
		PROCESS_ID_PATTERN.test(claudePid) &&
		isAncestor(table, pid, Number(claudePid))
	)
		return { ok: true, key: `claude-${claudePid}` };
	return nearestKey(table, pid);
}

/** Check whether a session state file exists for one session key. */
export type SessionFileCheck = (key: string) => Promise<boolean>;

/**
 * Session key of the plugin MCP server. It walks up from `pid` and takes the nearest ancestor
 * PID that has a session state file `claude-<PID>`, which a hook of that Claude Code process
 * wrote. Without one, it takes the nearest process named `claude`. It ignores `CLAUDE_PID`,
 * which can come from an outer session. Reads the process table at most twice.
 */
export async function serverSessionKey(
	pid: number,
	read: ProcessTableReader,
	hasSessionFile: SessionFileCheck,
): Promise<SessionKeyResult> {
	const table = await readTwice(read);
	if (table === undefined) return { ok: false, reason: "process_table" };
	let current = table.get(pid)?.ppid;
	for (let step = 0; step < MAX_DEPTH && current !== undefined; step += 1) {
		if (current <= 1) break;
		const key = `claude-${current}`;
		if (await hasSessionFile(key).catch(() => false)) return { ok: true, key };
		current = table.get(current)?.ppid;
	}
	return nearestKey(table, pid);
}
