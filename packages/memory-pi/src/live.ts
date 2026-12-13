/**
 * Liveness files of Pi sessions. A Pi process writes the file of its session key at session
 * start and removes it at session shutdown, so another process does not flush the entries of
 * a session that is still open.
 * @packageDocumentation
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { MemoryRuntime } from "@vaultwire/memory-core";

/** Folder of the liveness files, under the memory state directory. */
function liveFolder(runtime: MemoryRuntime): string {
	return join(runtime.directories.state, "pi-live");
}

/** Path of the liveness file of one session key. The key shape is `pi-` plus 32 hex digits. */
function livePath(runtime: MemoryRuntime, key: string): string {
	if (!/^pi-[0-9a-f]{32}$/.test(key))
		throw new Error("Invalid Pi session key.");
	return join(liveFolder(runtime), `${key}.pid`);
}

/**
 * Write the liveness file of `key` with process ID `pid`. The folder is user-only (`0700`) and
 * the file `0600`. A later write replaces it.
 */
export async function markLive(
	runtime: MemoryRuntime,
	key: string,
	pid: number,
): Promise<void> {
	await mkdir(liveFolder(runtime), { recursive: true, mode: 0o700 });
	await writeFile(livePath(runtime, key), `${pid}\n`, { mode: 0o600 });
}

/** Remove the liveness file of `key`. A missing file is not an error. */
export async function clearLive(
	runtime: MemoryRuntime,
	key: string,
): Promise<void> {
	await rm(livePath(runtime, key), { force: true });
}

/**
 * Process ID in the liveness file of `key`, or `undefined` when the file is missing or does not
 * hold a positive integer.
 */
export async function livePid(
	runtime: MemoryRuntime,
	key: string,
): Promise<number | undefined> {
	const text = await readFile(livePath(runtime, key), "utf8").catch(() => "");
	const pid = Number(text.trim());
	return Number.isInteger(pid) && pid > 0 ? pid : undefined;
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
