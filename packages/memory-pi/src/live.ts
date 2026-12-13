/**
 * Liveness files of Pi sessions. A Pi session runtime writes the file of its session key at
 * session start and removes it at session shutdown, so another runtime does not flush the
 * entries of a session that is still open. The files follow the rules of the core private
 * files: a user-only folder, user-only regular files, a write to a temporary file and one
 * rename, and an `lstat` check before each read.
 * @packageDocumentation
 */
import { randomBytes } from "node:crypto";
import {
	chmod,
	lstat,
	mkdir,
	readFile,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { MemoryRuntime } from "@vaultwire/memory-core";

/** Most bytes of one liveness file. A larger file is not a liveness record. */
const MAX_RECORD_BYTES = 512;

/** Shape of a Pi session key: `pi-` plus 32 hex digits. */
const PI_KEY = /^pi-[0-9a-f]{32}$/;

/** Owner of one liveness file: the process and the session runtime in it. */
export interface LiveOwner {
	/** Process ID. */
	pid: number;
	/** Random token of one session runtime, new at each extension load. */
	token: string;
}

/** One liveness record, with the change time of its file. */
export interface LiveRecord extends LiveOwner {
	/** Session key that the record names. It always equals the file name key. */
	key: string;
	/** Change time of the file, in Unix milliseconds. */
	writtenAt: number;
}

/** Folder of the liveness files, under the memory state directory. */
function liveFolder(runtime: MemoryRuntime): string {
	return join(runtime.directories.state, "pi-live");
}

/** Path of the liveness file of one session key. Throws for a key outside the Pi key shape. */
function livePath(runtime: MemoryRuntime, key: string): string {
	if (!PI_KEY.test(key)) throw new Error("Invalid Pi session key.");
	return join(liveFolder(runtime), `${key}.pid`);
}

/** Whether `mode` gives no access to the group or to others. */
function userOnly(mode: number): boolean {
	return (mode & 0o077) === 0;
}

/** Whether a file of user `uid` belongs to this user. Without `getuid`, every file does. */
function ownUser(uid: number): boolean {
	return process.getuid === undefined || uid === process.getuid();
}

/**
 * Make the liveness folder with mode `0700`, or check the folder that exists. Throws for a
 * symbolic link, a path that is not a folder, or a folder of another user.
 */
async function ensureFolder(runtime: MemoryRuntime): Promise<string> {
	const folder = liveFolder(runtime);
	await mkdir(folder, { recursive: true, mode: 0o700 });
	const info = await lstat(folder);
	if (!info.isDirectory() || info.isSymbolicLink())
		throw new Error("The liveness folder is not a plain folder.");
	if (!ownUser(info.uid))
		throw new Error("The liveness folder belongs to another user.");
	if (!userOnly(info.mode)) await chmod(folder, 0o700);
	return folder;
}

/**
 * Write the liveness record of `key` for `owner`. It writes a new `0600` temporary file with an
 * exclusive create, then renames it over the record in one step, so a reader never sees a part
 * of a record.
 */
export async function markLive(
	runtime: MemoryRuntime,
	key: string,
	owner: LiveOwner,
): Promise<void> {
	const path = livePath(runtime, key);
	const folder = await ensureFolder(runtime);
	const temporary = join(
		folder,
		`.${key}.${randomBytes(8).toString("hex")}.tmp`,
	);
	await writeFile(
		temporary,
		`${JSON.stringify({ version: 1, key, pid: owner.pid, token: owner.token })}\n`,
		{ flag: "wx", mode: 0o600 },
	);
	try {
		await rename(temporary, path);
	} catch (error) {
		await rm(temporary, { force: true });
		throw error;
	}
}

/**
 * Read the liveness record of `key`, or `undefined` when there is none. A file that is not a
 * user-only regular file of this user, is larger than {@link MAX_RECORD_BYTES}, does not parse,
 * or names another key, is no record.
 */
export async function readLive(
	runtime: MemoryRuntime,
	key: string,
): Promise<LiveRecord | undefined> {
	const path = livePath(runtime, key);
	const info = await lstat(path).catch(() => undefined);
	if (
		!info?.isFile() ||
		!userOnly(info.mode) ||
		info.size > MAX_RECORD_BYTES ||
		!ownUser(info.uid)
	)
		return undefined;
	try {
		const record = JSON.parse(await readFile(path, "utf8")) as {
			version?: unknown;
			key?: unknown;
			pid?: unknown;
			token?: unknown;
		};
		if (
			record.version !== 1 ||
			record.key !== key ||
			typeof record.pid !== "number" ||
			!Number.isInteger(record.pid) ||
			record.pid <= 0 ||
			typeof record.token !== "string" ||
			record.token === ""
		)
			return undefined;
		return {
			key,
			pid: record.pid,
			token: record.token,
			writtenAt: info.mtimeMs,
		};
	} catch {
		return undefined;
	}
}

/**
 * Remove the liveness file of `key` only when its record names `owner`, both the process and
 * the session runtime. A record of another runtime stays.
 */
export async function clearLive(
	runtime: MemoryRuntime,
	key: string,
	owner: LiveOwner,
): Promise<void> {
	const record = await readLive(runtime, key);
	if (record?.pid === owner.pid && record.token === owner.token)
		await rm(livePath(runtime, key), { force: true });
}

/**
 * Remove the liveness file of `key` whatever it holds, for a record whose process is gone or
 * that expired. A missing file is not an error.
 */
export async function removeLive(
	runtime: MemoryRuntime,
	key: string,
): Promise<void> {
	await rm(livePath(runtime, key), { force: true });
}

/**
 * Whether process `pid` exists, with signal 0, which sends nothing. `EPERM` means that the
 * process exists under another user.
 */
export function processAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as { code?: unknown }).code === "EPERM";
	}
}
