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
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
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
		/** True when the thread held turns before this process saw it: a fork or a resume. */
		inherited: z.boolean(),
	})
	.strict();

/** Record of one thread: host session ID, project directory and the inherited flag. */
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

/** One listed record: its session key and its last write time in epoch milliseconds. */
export interface ListedRecord {
	/** Thread session key. */
	key: string;
	/** File modification time. */
	writtenAt: number;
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
		const info = await stat(join(directory, name)).catch(() => undefined);
		if (info?.isFile())
			listed.push({
				key: name.slice(0, -".json".length),
				writtenAt: info.mtimeMs,
			});
	}
	return listed;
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
 * Remove records whose Codex process is gone. It checks at most {@link MAX_PRUNED_RECORDS}
 * record files per run, in name order, from a cursor that the last run stored. So each run
 * goes on where the last one stopped, and every record gets a check over time. Files that are
 * not records stay. A failure stops nothing.
 *
 * @param alive - Liveness check of a PID. The default is {@link processAlive}.
 */
export async function pruneProjectRecords(
	runtime: MemoryRuntime,
	alive: (pid: number) => boolean = processAlive,
): Promise<void> {
	const directory = folder(runtime);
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
