/**
 * Marker of a Claude Code process. The `SessionStart` hook gets the PID of its host from Claude
 * Code, and the memory server does not. So the hook writes an empty file with the session key as
 * its name, and the server looks for that file before its first event. The file holds no data.
 * @packageDocumentation
 */
import { mkdir, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { MemoryRuntime } from "@vaultwire/memory-core";

/** Folder of the host markers in the state directory of `runtime`. */
export function hostMarkerDirectory(runtime: MemoryRuntime): string {
	return join(runtime.directories.state, "claude-code", "hosts");
}

/** Write the marker of `key`, or give an old marker the current time. It never throws. */
export async function markHost(
	runtime: MemoryRuntime,
	key: string,
): Promise<void> {
	const path = join(hostMarkerDirectory(runtime), key);
	try {
		await mkdir(hostMarkerDirectory(runtime), { recursive: true, mode: 0o700 });
		await writeFile(path, "", { mode: 0o600 });
		const now = new Date();
		await utimes(path, now, now);
	} catch {
		// The server then finds the host by its process name or by the session state.
	}
}

/** Time of the marker of `key` in epoch milliseconds, or `undefined` without a marker. */
export async function hostMarkedAt(
	runtime: MemoryRuntime,
	key: string,
): Promise<number | undefined> {
	return stat(join(hostMarkerDirectory(runtime), key)).then(
		(info) => info.mtimeMs,
		() => undefined,
	);
}
