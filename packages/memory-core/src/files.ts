/**
 * Private local files of the memory adapter: directories with mode `0700`, files with mode
 * `0600`, whole-file replacement, and a cross-process lock. Every store of the adapter uses
 * these helpers, so no store writes a file that another user can read.
 * @packageDocumentation
 */
import { randomBytes } from "node:crypto";
import {
	chmod,
	lstat,
	mkdir,
	open,
	readdir,
	readFile,
	rename,
	stat,
	unlink,
	utimes,
} from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import type { z } from "zod";

/**
 * A local store is unusable: a corrupt or wrong-shaped file, a symbolic link where a private
 * file or directory must be, or a lock that stays held. The message names the failure class
 * and the path, never the file content.
 */
export class MemoryStoreError extends Error {
	/** Make one store error with a content-free message. */
	constructor(message: string) {
		super(message);
		this.name = "MemoryStoreError";
	}
}

/** Error code of a Node file system error, or `undefined`. */
function errorCode(error: unknown): string | undefined {
	return typeof error === "object" && error !== null && "code" in error
		? String((error as { code: unknown }).code)
		: undefined;
}

/**
 * Create `path` and its missing parents with mode `0700`, and set `0700` on an existing
 * directory. Refuses a symbolic link or a file at `path` with {@link MemoryStoreError}.
 */
export async function ensurePrivateDirectory(path: string): Promise<void> {
	await mkdir(path, { recursive: true, mode: 0o700 });
	const info = await lstat(path);
	if (info.isSymbolicLink() || !info.isDirectory())
		throw new MemoryStoreError(`Not a private directory: ${path}`);
	if ((info.mode & 0o777) !== 0o700) await chmod(path, 0o700);
}

/**
 * Read one JSON file and parse it with `schema`. Returns `undefined` when the file is absent.
 * Throws {@link MemoryStoreError} for a symbolic link, invalid JSON or a wrong shape, so a
 * caller never overwrites data that it could not read.
 */
export async function readPrivateJson<T>(
	path: string,
	schema: z.ZodType<T>,
): Promise<T | undefined> {
	let text: string;
	try {
		const info = await lstat(path);
		if (info.isSymbolicLink() || !info.isFile())
			throw new MemoryStoreError(`Not a private file: ${path}`);
		text = await readFile(path, "utf8");
	} catch (error) {
		if (errorCode(error) === "ENOENT") return undefined;
		throw error;
	}
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw new MemoryStoreError(`Corrupt store file: ${path}`);
	}
	const parsed = schema.safeParse(value);
	if (!parsed.success)
		throw new MemoryStoreError(`Unexpected store file shape: ${path}`);
	return parsed.data;
}

/**
 * Replace `path` with `content` in one step. Writes a new `0600` temporary file with an
 * exclusive create, flushes it to disk, and renames it over the target. A reader sees the old
 * or the new file, never a part. Creates the parent directory with {@link ensurePrivateDirectory}.
 */
export async function writePrivateFile(
	path: string,
	content: string,
): Promise<void> {
	await ensurePrivateDirectory(dirname(path));
	const temporary = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
	const handle = await open(temporary, "wx", 0o600);
	try {
		await handle.writeFile(content, "utf8");
		await handle.sync();
	} finally {
		await handle.close();
	}
	try {
		await rename(temporary, path);
	} catch (error) {
		await unlink(temporary).catch(() => {});
		throw error;
	}
}

/** Serialize `value` as JSON and replace `path` with it through {@link writePrivateFile}. */
export async function writePrivateJson(
	path: string,
	value: unknown,
): Promise<void> {
	await writePrivateFile(path, `${JSON.stringify(value, null, "\t")}\n`);
}

/** Delete `path`. Returns whether a file existed. Other failures propagate. */
export async function removeFile(path: string): Promise<boolean> {
	try {
		await unlink(path);
		return true;
	} catch (error) {
		if (errorCode(error) === "ENOENT") return false;
		throw error;
	}
}

/** Age after which {@link pruneOldFiles} removes a file, in milliseconds: 30 days. */
const OLD_FILE_MS = 30 * 24 * 60 * 60_000;

/** Remove the files of `directory` that did not change for 30 days before `now`. */
export async function pruneOldFiles(
	directory: string,
	now: number,
): Promise<void> {
	for (const name of await readdir(directory)) {
		const path = join(directory, name);
		const info = await stat(path).catch(() => undefined);
		if (info && now - info.mtimeMs > OLD_FILE_MS)
			await unlink(path).catch(() => {});
	}
}

/** Options of {@link withFileLock}. Times are in milliseconds. */
export interface FileLockOptions {
	/** Longest wait for the lock before {@link MemoryStoreError}. Default 2,000. */
	timeoutMs?: number;
	/**
	 * Age after which a lock file without a heartbeat counts as stale. Default 10,000. A holder
	 * refreshes the file time at a third of this age, so a live holder never looks stale.
	 */
	staleMs?: number;
	/** Stops the wait with {@link MemoryStoreError} when it aborts, for example a hook deadline. */
	signal?: AbortSignal;
}

/** Content of one lock file: the holder's process, host and random owner token. */
interface LockOwner {
	/** Process ID of the holder. */
	pid: number;
	/** Host name of the holder. A process check works only on the same host. */
	host: string;
	/** Random token of this hold. Only the holder with this token deletes the file. */
	token: string;
}

/** Age after which a left-over break file counts as abandoned, in milliseconds. */
const BREAK_STALE_MS = 1_000;

/** Read and parse one lock file. Returns `undefined` when it is absent or not a lock owner. */
async function readOwner(lockPath: string): Promise<LockOwner | undefined> {
	try {
		const value: unknown = JSON.parse(await readFile(lockPath, "utf8"));
		if (
			typeof value === "object" &&
			value !== null &&
			typeof (value as LockOwner).pid === "number" &&
			typeof (value as LockOwner).host === "string" &&
			typeof (value as LockOwner).token === "string"
		)
			return value as LockOwner;
	} catch {
		// An absent, partly written or foreign file has no owner.
	}
	return undefined;
}

/**
 * Whether process `pid` runs on this host. `EPERM` means that it runs under another user, so
 * it counts as running.
 */
export function processRuns(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return errorCode(error) === "EPERM";
	}
}

/**
 * Whether the lock at `lockPath` is stale: its holder process on this host does not run, or
 * the file had no heartbeat for `staleMs`. A file without a readable owner, for example one
 * that its holder is still writing, is stale by age only.
 */
async function isStale(
	lockPath: string,
	owner: LockOwner | undefined,
	staleMs: number,
): Promise<boolean> {
	if (owner && owner.host === hostname() && !processRuns(owner.pid))
		return true;
	const info = await stat(lockPath).catch(() => undefined);
	return info !== undefined && Date.now() - info.mtimeMs > staleMs;
}

/**
 * Delete the stale lock at `lockPath` under the break file `<lockPath>.break`. Inside the
 * break file, it reads the lock again and deletes it only when the same stale owner still
 * holds it. So two waiters never delete a lock that a third process took in between.
 * Returns without a change when another waiter holds the break file.
 */
async function breakStaleLock(
	lockPath: string,
	staleMs: number,
): Promise<void> {
	const breakPath = `${lockPath}.break`;
	try {
		await (await open(breakPath, "wx", 0o600)).close();
	} catch (error) {
		if (errorCode(error) !== "EEXIST") throw error;
		const info = await stat(breakPath).catch(() => undefined);
		if (info && Date.now() - info.mtimeMs > BREAK_STALE_MS)
			await removeFile(breakPath);
		return;
	}
	try {
		const owner = await readOwner(lockPath);
		if (await isStale(lockPath, owner, staleMs)) {
			const again = await readOwner(lockPath);
			if (again?.token === owner?.token) await removeFile(lockPath);
		}
	} finally {
		await removeFile(breakPath);
	}
}

/**
 * Run `action` while this process holds the lock file `lockPath`.
 *
 * - The lock is an exclusive create, so it works across the hook processes and the stdio
 *   server of one host. The file holds the process ID, the host and a random owner token.
 * - While `action` runs, a heartbeat refreshes the file time at a third of `staleMs`.
 * - A waiter breaks a stale lock at once when its holder process does not run, and otherwise
 *   after `staleMs` without a heartbeat. A killed hook so never blocks the next hooks.
 * - After `timeoutMs`, or when `signal` aborts, the call fails with {@link MemoryStoreError}
 *   and does not run `action`.
 * - After `action` settles, also when it throws, the holder deletes the file only when it
 *   still holds its own token. It never deletes a lock of another holder.
 */
export async function withFileLock<T>(
	lockPath: string,
	action: () => Promise<T>,
	options: FileLockOptions = {},
): Promise<T> {
	const timeoutMs = options.timeoutMs ?? 2_000;
	const staleMs = options.staleMs ?? 10_000;
	await ensurePrivateDirectory(dirname(lockPath));
	const owner: LockOwner = {
		pid: process.pid,
		host: hostname(),
		token: randomBytes(16).toString("hex"),
	};
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		if (options.signal?.aborted)
			throw new MemoryStoreError(`Lock wait stopped: ${lockPath}`);
		try {
			const handle = await open(lockPath, "wx", 0o600);
			try {
				await handle.writeFile(JSON.stringify(owner), "utf8");
			} finally {
				await handle.close();
			}
			break;
		} catch (error) {
			if (errorCode(error) !== "EEXIST") throw error;
			const stale = await isStale(lockPath, await readOwner(lockPath), staleMs);
			if (stale) await breakStaleLock(lockPath, staleMs);
			if (Date.now() >= deadline)
				throw new MemoryStoreError(`Store is locked: ${lockPath}`);
			if (!stale) await new Promise((resolve) => setTimeout(resolve, 5));
		}
	}
	const heartbeat = setInterval(
		() => {
			const now = new Date();
			void readOwner(lockPath).then((current) =>
				current?.token === owner.token
					? utimes(lockPath, now, now).catch(() => {})
					: undefined,
			);
		},
		Math.max(10, Math.floor(staleMs / 3)),
	);
	heartbeat.unref();
	try {
		return await action();
	} finally {
		clearInterval(heartbeat);
		if ((await readOwner(lockPath))?.token === owner.token)
			await removeFile(lockPath);
	}
}
