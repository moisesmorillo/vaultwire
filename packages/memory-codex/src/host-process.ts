/**
 * Codex process lookup and session keys of the Codex plugin.
 *
 * One Codex process can run many threads at once, for example the app server or a session with
 * subagents. So the key holds the thread too: `codex-<PID>-<hash>`, where the hash is the first
 * 16 hex digits of the SHA-256 of the session ID. Codex 0.175.0 sets no process ID variable for its children (probe with
 * `codex exec`, 2026-12-13). A hook command runs below the `codex` process, at times with a
 * shell between them. So the lookup walks up the parents to the nearest process named `codex`.
 * It reads one `ps` row per step, only for the ancestors.
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { basename } from "node:path";

/** Name of the Codex executable in the process table. */
const CODEX_PROCESS_NAME = "codex";

/** Most parent steps that the walk takes, against a broken table. */
const MAX_DEPTH = 32;

/** Longest wait for one `ps` row, in milliseconds. */
const ROW_TIMEOUT_MS = 300;

/** One process row: parent PID, executable base name and start time. */
export interface ProcessRow {
	/** Parent process ID. */
	ppid: number;
	/** Base name of the executable path, which can hold spaces. */
	name: string;
	/** Start time in epoch milliseconds, to the second. Absent without an elapsed time. */
	startedAt?: number;
}

/** Reader of the row of one PID, or `undefined` when the process is gone or `ps` fails. */
export type ProcessRowReader = (pid: number) => Promise<ProcessRow | undefined>;

/** The Codex process above a process: its PID and its start time when known. */
export interface CodexProcess {
	/** Codex process ID. */
	pid: number;
	/** Start time in epoch milliseconds, to the second. */
	startedAt?: number;
}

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
 * Parse the output of `ps -o ppid=,etime=,comm= -p <pid>`, or give `undefined` for text that
 * is not one row.
 *
 * @param now - Time of the read in epoch milliseconds, for the start time.
 */
export function parseProcessRow(
	text: string,
	now: number = Date.now(),
): ProcessRow | undefined {
	const match = /^\s*(\d+)\s+((?:\d+-)?(?:\d+:)?\d+:\d+)\s+(.+?)\s*$/.exec(
		text.trim(),
	);
	if (!match?.[1] || !match[2] || !match[3]) return undefined;
	const elapsed = elapsedMs(match[2]);
	return {
		ppid: Number(match[1]),
		name: basename(match[3]),
		...(elapsed === undefined ? {} : { startedAt: now - elapsed }),
	};
}

/** Read the row of `pid` with `ps`, or `undefined` on any failure or after the timeout. */
export function readProcessRow(pid: number): Promise<ProcessRow | undefined> {
	return new Promise((resolve) => {
		execFile(
			"ps",
			["-o", "ppid=,etime=,comm=", "-p", String(pid)],
			{ timeout: ROW_TIMEOUT_MS },
			(error, stdout) =>
				resolve(error ? undefined : parseProcessRow(stdout, Date.now())),
		);
	});
}

/**
 * The nearest ancestor of `pid` whose executable is `codex`, or `undefined`. The process itself
 * never counts. The walk stops at PID 1, at a failed read, on a cycle or after
 * {@link MAX_DEPTH} steps.
 */
export async function findCodexProcess(
	pid: number,
	read: ProcessRowReader = readProcessRow,
): Promise<CodexProcess | undefined> {
	const seen = new Set<number>();
	let current = (await read(pid))?.ppid;
	for (let step = 0; step < MAX_DEPTH && current !== undefined; step += 1) {
		if (current <= 1 || seen.has(current)) return undefined;
		seen.add(current);
		const row = await read(current);
		if (row === undefined) return undefined;
		if (row.name === CODEX_PROCESS_NAME)
			return row.startedAt === undefined
				? { pid: current }
				: { pid: current, startedAt: row.startedAt };
		current = row.ppid;
	}
	return undefined;
}

/** Session key of one Codex thread: the Codex PID and a hash of the session ID. */
export function threadSessionKey(codexPid: number, sessionId: string): string {
	const hash = createHash("sha256")
		.update(sessionId, "utf8")
		.digest("hex")
		.slice(0, 16);
	return `codex-${codexPid}-${hash}`;
}

/** Key prefix of every thread of one Codex process. */
export function processKeyPrefix(codexPid: number): string {
	return `codex-${codexPid}-`;
}
