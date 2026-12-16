/**
 * Session key of the Claude Code plugin: `claude-<PID of the nearest Claude Code process>`.
 * Hook processes and the plugin MCP server of one Claude Code process find the same ancestor,
 * so they share one core session state and one staging store. The key does not change after a
 * `/clear`. The core starts a fresh state when the host session ID changes.
 *
 * Claude Code 2.1.346 sets `CLAUDE_PID` in hook processes, but not in the plugin MCP server,
 * which inherits the value of an outer session when it has one (probe, 2026-12-13). So a hook
 * uses `CLAUDE_PID` when that PID is one of its ancestors, else the nearest process named
 * `claude`. The MCP server takes the nearest ancestor, up to the nearest process named
 * `claude`, that has a current session state file, which a hook wrote.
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

/** One process row: parent PID, executable base name and start time. */
export interface ProcessRow {
	/** Parent process ID. */
	ppid: number;
	/** Base name of the executable path, which can hold spaces. */
	name: string;
	/**
	 * Start time in epoch milliseconds, from the elapsed time column, to the second. Absent
	 * when the table text has no elapsed time column.
	 */
	startedAt?: number;
}

/** Process table by PID. */
export type ProcessTable = ReadonlyMap<number, ProcessRow>;

/** Reader of the process table text, or `undefined` when it cannot read it. */
export type ProcessTableReader = () => Promise<string | undefined>;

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
 * Parse the output of `ps -A -o pid=,ppid=,etime=,comm=`. The elapsed time column is optional,
 * so the text of `ps -A -o pid=,ppid=,comm=` also parses. The command is the rest of the line,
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
			["-A", "-o", "pid=,ppid=,etime=,comm="],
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
			 * table has no Claude Code process above this process. `session_file`: the MCP
			 * server found no ancestor with a current session state file.
			 */
			reason: "process_table" | "claude_process" | "session_file";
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

/** Last write time of the session state of one key in epoch milliseconds, or `undefined`. */
export type SessionFileTime = (key: string) => Promise<number | undefined>;

/** Slack for the start time of a process, which `ps` gives to the second. */
const START_TIME_SLACK_MS = 1_000;

/**
 * Session key of the plugin MCP server, which gets no `CLAUDE_PID` of its own and ignores the
 * inherited one. It walks up from `pid` to the nearest process named `claude`, that process
 * included, and takes the nearest ancestor `<PID>` whose state file `claude-<PID>` a hook
 * wrote after that process started. It walks past every ancestor only when no `claude` process
 * is above `pid`. Without such a file it gives `session_file`, so the caller never keeps a key
 * that has no state. Reads the process table at most twice.
 *
 * @param now - Time of the read in epoch milliseconds, for the start times.
 */
export async function serverSessionKey(
	pid: number,
	read: ProcessTableReader,
	fileTime: SessionFileTime,
	now: number = Date.now(),
): Promise<SessionKeyResult> {
	const text = (await read()) ?? (await read());
	if (text === undefined) return { ok: false, reason: "process_table" };
	const table = parseProcessTable(text, now);
	let current = table.get(pid)?.ppid;
	for (let step = 0; step < MAX_DEPTH && current !== undefined; step += 1) {
		if (current <= 1) break;
		const row = table.get(current);
		const key = `claude-${current}`;
		const written = await fileTime(key).catch(() => undefined);
		if (
			written !== undefined &&
			(row?.startedAt === undefined ||
				written >= row.startedAt - START_TIME_SLACK_MS)
		)
			return { ok: true, key };
		if (row === undefined || row.name === CLAUDE_PROCESS_NAME) break;
		current = row.ppid;
	}
	return { ok: false, reason: "session_file" };
}

/** Sources of {@link createServerKeys}. */
export interface ServerKeySources {
	/** PID of the memory server. */
	pid: number;
	/** Reads the process table. */
	read: ProcessTableReader;
	/** Time of the marker that the `SessionStart` hook wrote for a key. */
	markedAt: SessionFileTime;
	/** Time of the session state of a key. */
	writtenAt: SessionFileTime;
}

/** Session keys of one memory server. */
export interface ServerKeys {
	/** Key that a hook proved with a marker or a state file, for the tools. */
	proved: () => Promise<string | undefined>;
	/** The proved key, else the key of the nearest process named `claude`, for one event. */
	forEvent: () => Promise<string | undefined>;
}

/**
 * Create the session key lookup of one memory server.
 *
 * Only a marker makes a key certain, because the hook gets the PID of its host from Claude Code.
 * The lookup keeps such a key and reads the process table no more. A state file can come from
 * an event that used the nearest process name, and that process can be an outer session. So the
 * lookup uses that key and does not keep it. A marker of a nearer process then wins. The
 * inherited `CLAUDE_PID` can also name an outer session, so the lookup never reads it.
 */
export function createServerKeys(sources: ServerKeySources): ServerKeys {
	const { pid, read, markedAt, writtenAt } = sources;
	let certain: string | undefined;
	/** Find the key in one read of the process table, with the name fallback for an event. */
	const find = async (byName: boolean): Promise<string | undefined> => {
		if (certain !== undefined) return certain;
		const text = (await read()) ?? (await read());
		/** The text of the one read. */
		const table = async () => text;
		const marked = await serverSessionKey(pid, table, markedAt);
		if (marked.ok) {
			certain = marked.key;
			return certain;
		}
		const stored = await serverSessionKey(pid, table, writtenAt);
		if (stored.ok) return stored.key;
		if (!byName) return undefined;
		const nearest = await hookSessionKey(pid, {}, table);
		return nearest.ok ? nearest.key : undefined;
	};
	return { proved: () => find(false), forEvent: () => find(true) };
}
