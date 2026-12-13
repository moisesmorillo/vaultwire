/**
 * Session key of the Claude Code plugin: `claude-<PID of the nearest Claude Code process>`.
 * Hook processes and the plugin MCP server of one Claude Code process find the same ancestor,
 * so they share one core session state and one staging store. The key does not change after a
 * `/clear`. The core starts a fresh state when the host session ID changes.
 *
 * The key does not come from `CLAUDE_PID`. Claude Code 2.1.346 sets it in hook processes, but
 * not in the plugin MCP server, which inherits the value of an outer session when it has one
 * (probe, 2026-12-13). The process tree is the one source that both processes share.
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

/**
 * Session key of the process `pid`: `claude-<PID>` of its nearest Claude Code ancestor, or
 * `undefined` when the table cannot be read or has no such ancestor. Without a key, memory is
 * off for that process.
 */
export async function hostSessionKey(
	pid: number = process.pid,
	read: ProcessTableReader = readProcessTable,
): Promise<string | undefined> {
	const text = await read();
	if (text === undefined) return undefined;
	const ancestor = claudeAncestor(parseProcessTable(text), pid);
	return ancestor === undefined ? undefined : `claude-${ancestor}`;
}
