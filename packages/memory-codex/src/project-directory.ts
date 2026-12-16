/**
 * Project records of Codex threads, for the plugin MCP server. Codex starts the server in the
 * plugin directory, and it gives the server no thread. The core session state holds no
 * directory. So each `UserPromptSubmit` hook records its thread under the thread session key:
 * the host session ID, the project directory, and whether the thread inherited earlier turns.
 *
 * File: `<state>/codex/projects/<session key>.json`, mode `0600`, in a `0700` folder. A write
 * goes to a temporary file first and then replaces the file. So a reader never sees half a file.
 * @packageDocumentation
 */
import { randomUUID } from "node:crypto";
import {
	mkdir,
	readdir,
	readFile,
	rename,
	rm,
	stat,
	utimes,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { INHERIT_CAUSES } from "@memory-codex/rollout";
import { isSessionKey, type MemoryRuntime } from "@vaultwire/memory-core";
import { z } from "zod";

/** Most record files that one prune run checks, so a hook stays fast. */
export const MAX_PRUNED_RECORDS = 16;

/** Record of one thread. */
const RecordSchema = z
	.object({
		/** Host session ID of the thread that wrote the record. */
		host_session_id: z.string().min(1),
		/** Project directory of the thread. */
		cwd: z.string().min(1),
		/**
		 * Why the thread held turns before this process saw it, or `null` for a thread that the
		 * hooks saw from its first turn. See {@link INHERIT_CAUSES}.
		 */
		inherited: z.enum(INHERIT_CAUSES).nullable(),
		/**
		 * True from the `UserPromptSubmit` hook of a turn to its `Stop` hook. The MCP server
		 * counts only open records, because only a thread in a turn can call a tool.
		 */
		open: z.boolean(),
	})
	.strict();

/** Record of one thread: host session ID, project directory, inherited cause and open flag. */
export type ProjectRecord = z.infer<typeof RecordSchema>;

/** Record file names: a thread key of a Codex PID, then `.json`. */
const RECORD_NAME = /^codex-(\d{1,10})-[A-Za-z0-9_-]+\.json$/;

/** Folder of the project records. */
function folder(runtime: MemoryRuntime): string {
	return join(runtime.directories.state, "codex", "projects");
}

/** Path of the record of `sessionKey`. Throws for a key that the core check refuses. */
function recordPath(runtime: MemoryRuntime, sessionKey: string): string {
	if (!isSessionKey(sessionKey)) throw new Error("Invalid session key.");
	return join(folder(runtime), `${sessionKey}.json`);
}

/** Store `record` under `sessionKey`. Throws for a bad key or a failed write. */
export async function writeProjectRecord(
	runtime: MemoryRuntime,
	sessionKey: string,
	record: ProjectRecord,
): Promise<void> {
	const target = recordPath(runtime, sessionKey);
	const directory = folder(runtime);
	await mkdir(directory, { recursive: true, mode: 0o700 });
	const temporary = join(directory, `.${sessionKey}.${randomUUID()}.tmp`);
	try {
		await writeFile(temporary, JSON.stringify(RecordSchema.parse(record)), {
			flag: "wx",
			mode: 0o600,
		});
		await rename(temporary, target);
	} finally {
		await rm(temporary, { force: true });
	}
}

/**
 * Record that a hook of `hostSessionId` stored under `sessionKey`. It gives `undefined` for no
 * record, a bad record, a bad key, or a record of another host session.
 */
export async function readProjectRecord(
	runtime: MemoryRuntime,
	sessionKey: string,
	hostSessionId: string,
): Promise<ProjectRecord | undefined> {
	try {
		const record = RecordSchema.parse(
			JSON.parse(await readFile(recordPath(runtime, sessionKey), "utf8")),
		);
		return record.host_session_id === hostSessionId ? record : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Mark the turn of the thread as ended: write the record of `sessionKey` again with
 * `open: false`. It does nothing when no record of `hostSessionId` exists. Throws for a failed
 * write.
 */
export async function closeProjectRecord(
	runtime: MemoryRuntime,
	sessionKey: string,
	hostSessionId: string,
): Promise<void> {
	const record = await readProjectRecord(runtime, sessionKey, hostSessionId);
	if (record !== undefined)
		await writeProjectRecord(runtime, sessionKey, { ...record, open: false });
}

/** One listed record: its session key, its last write time and its open flag. */
export interface ListedRecord {
	/** Thread session key. */
	key: string;
	/** File modification time in epoch milliseconds. */
	writtenAt: number;
	/** Open flag of the record. A record that does not parse counts as closed. */
	open: boolean;
}

/** Records of every thread of the Codex process `codexPid`. A failed read lists nothing. */
export async function listProcessRecords(
	runtime: MemoryRuntime,
	codexPid: number,
): Promise<ListedRecord[]> {
	const directory = folder(runtime);
	const prefix = `codex-${codexPid}-`;
	const names = await readdir(directory).catch(() => [] as string[]);
	const listed: ListedRecord[] = [];
	for (const name of names) {
		if (!name.startsWith(prefix) || !RECORD_NAME.test(name)) continue;
		const path = join(directory, name);
		const info = await stat(path).catch(() => undefined);
		if (!info?.isFile()) continue;
		const parsed = RecordSchema.safeParse(
			await readFile(path, "utf8")
				.then((text) => JSON.parse(text) as unknown)
				.catch(() => undefined),
		);
		listed.push({
			key: name.slice(0, -".json".length),
			writtenAt: info.mtimeMs,
			open: parsed.success && parsed.data.open,
		});
	}
	return listed;
}

/**
 * Give the record of `sessionKey` the current time and keep its text. The memory server of a
 * subagent counts only records that are newer than itself, so it then finds the thread of the
 * parent. A missing record stays missing. It never throws.
 */
export async function touchProjectRecord(
	runtime: MemoryRuntime,
	sessionKey: string,
): Promise<void> {
	const now = new Date();
	await utimes(recordPath(runtime, sessionKey), now, now).catch(() => {});
}

/** True when a process with `pid` exists. A permission error means that it exists. */
export function processAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** Name of the file that keeps where the next prune starts. Records never start with a dot. */
const PRUNE_CURSOR = ".prune-cursor";

/**
 * Remove the thread files of stopped Codex processes in `directory`. It checks at most
 * {@link MAX_PRUNED_RECORDS} files per run, in name order, from a cursor that the last run
 * stored. So each run goes on where the last one stopped, and every file gets a check over
 * time. Other files stay. A failure stops nothing.
 */
async function pruneFolder(
	directory: string,
	alive: (pid: number) => boolean,
): Promise<void> {
	const records = (await readdir(directory).catch(() => [] as string[]))
		.filter((name) => RECORD_NAME.test(name))
		.sort();
	if (records.length === 0) return;
	const cursorPath = join(directory, PRUNE_CURSOR);
	const stored = Number(await readFile(cursorPath, "utf8").catch(() => "0"));
	const start = Number.isSafeInteger(stored) && stored >= 0 ? stored : 0;
	const count = Math.min(MAX_PRUNED_RECORDS, records.length);
	let kept = 0;
	for (let offset = 0; offset < count; offset += 1) {
		const name = records[(start + offset) % records.length] ?? "";
		const pid = Number(RECORD_NAME.exec(name)?.[1]);
		if (alive(pid)) kept += 1;
		else await rm(join(directory, name), { force: true }).catch(() => {});
	}
	const remaining = records.length - (count - kept);
	const next = remaining === 0 ? 0 : (start + kept) % remaining;
	await writeFile(cursorPath, String(next), { mode: 0o600 }).catch(() => {});
}

/**
 * Remove the project records and the pending runs of Codex processes that stopped, at most
 * {@link MAX_PRUNED_RECORDS} files of each kind per run.
 *
 * @param alive - Liveness check of a PID. The default is {@link processAlive}.
 */
export async function pruneDeadThreads(
	runtime: MemoryRuntime,
	alive: (pid: number) => boolean = processAlive,
): Promise<void> {
	await pruneFolder(folder(runtime), alive);
	await pruneFolder(join(runtime.directories.state, "codex", "pending"), alive);
}
