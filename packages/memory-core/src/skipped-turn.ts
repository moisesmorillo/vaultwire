/**
 * Proof that the memory server took a prompt event and opened no turn for it. Codex sends the
 * prompt of a subagent or of a review with the session ID of its parent. Only the server sees
 * the thread of such a prompt. The check in a separate hook process sees no turn, so without
 * this proof it blames a server that works.
 *
 * File: an empty marker in `<state>/skipped`. Its name is a hash of the host session ID and the
 * turn ID, so the folder holds no readable ID. A marker goes away after 30 days.
 * @packageDocumentation
 */
import { createHash } from "node:crypto";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ensurePrivateDirectory, pruneOldFiles } from "@memory-core/files";
import type { MemoryRuntime } from "@memory-core/runtime";

/** Folder of the markers in the state directory of `runtime`. */
function skippedDirectory(runtime: MemoryRuntime): string {
	return join(runtime.directories.state, "skipped");
}

/** Path of the marker of one host turn. */
function markerPath(
	runtime: MemoryRuntime,
	hostSessionId: string,
	turnId: string,
): string {
	const name = createHash("sha256")
		.update(`${hostSessionId}\n${turnId}`, "utf8")
		.digest("hex")
		.slice(0, 32);
	return join(skippedDirectory(runtime), name);
}

/**
 * Record that the server took the prompt `turnId` of the host session and opened no turn. It
 * also removes the old markers. It never throws: without a marker, the check can show a line
 * that is not true, and nothing else changes.
 */
export async function noteSkippedTurn(
	runtime: MemoryRuntime,
	hostSessionId: string,
	turnId: string,
): Promise<void> {
	try {
		await ensurePrivateDirectory(skippedDirectory(runtime));
		const path = markerPath(runtime, hostSessionId, turnId);
		await writeFile(path, "", { mode: 0o600 });
		await pruneOldFiles(skippedDirectory(runtime), runtime.now());
	} catch {
		// The prompt itself goes on.
	}
}

/** Whether the server recorded the prompt `turnId` of the host session as skipped. */
export async function turnSkipped(
	runtime: MemoryRuntime,
	hostSessionId: string,
	turnId: string,
): Promise<boolean> {
	return stat(markerPath(runtime, hostSessionId, turnId)).then(
		() => true,
		() => false,
	);
}
