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
	readFile,
	rename,
	stat,
	unlink,
} from "node:fs/promises";
import { dirname } from "node:path";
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

/** Options of {@link withFileLock}, in milliseconds. */
export interface FileLockOptions {
	/** Longest wait for the lock before {@link MemoryStoreError}. Default 2,000. */
	timeoutMs?: number;
	/** Age after which a left-over lock file counts as stale and is removed. Default 10,000. */
	staleMs?: number;
}

/**
 * Run `action` while this process holds the lock file `lockPath`. The lock is an exclusive
 * create, so it works across the hook processes and the stdio server of one host. A lock file
 * older than `staleMs` belongs to a crashed process and is removed. After `timeoutMs` the call
 * fails with {@link MemoryStoreError} and does not run `action`. The lock file is removed
 * after `action` settles, also when it throws.
 */
export async function withFileLock<T>(
	lockPath: string,
	action: () => Promise<T>,
	options: FileLockOptions = {},
): Promise<T> {
	const timeoutMs = options.timeoutMs ?? 2_000;
	const staleMs = options.staleMs ?? 10_000;
	await ensurePrivateDirectory(dirname(lockPath));
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		try {
			const handle = await open(lockPath, "wx", 0o600);
			await handle.close();
			break;
		} catch (error) {
			if (errorCode(error) !== "EEXIST") throw error;
			const info = await stat(lockPath).catch(() => undefined);
			if (info && Date.now() - info.mtimeMs > staleMs) {
				await removeFile(lockPath);
				continue;
			}
			if (Date.now() >= deadline)
				throw new MemoryStoreError(`Store is locked: ${lockPath}`);
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
	}
	try {
		return await action();
	} finally {
		await removeFile(lockPath);
	}
}
