/**
 * One-time notices. When memory stops in a session, the user sees one short line and not the
 * same line at each prompt. An empty marker file records a notice. Its name is a hash of the
 * notice kind and the host session ID, so the folder holds no readable ID.
 * @packageDocumentation
 */
import { createHash } from "node:crypto";
import { readdir, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ensurePrivateDirectory } from "@memory-core/files";
import type { MemoryRuntime } from "@memory-core/runtime";

/** Age after which a marker goes, in milliseconds: 30 days. */
const MARKER_TTL_MS = 30 * 24 * 60 * 60_000;

/**
 * What stopped: `recall_limit` for a refused recall allowance, `server_missing` for a memory
 * server that does not answer, and `late_start` for a first prompt that came before the server.
 */
export type NoticeKind = "recall_limit" | "server_missing" | "late_start";

/** Remove the markers of `directory` that are older than {@link MARKER_TTL_MS}. */
async function pruneMarkers(
	runtime: MemoryRuntime,
	directory: string,
): Promise<void> {
	for (const name of await readdir(directory)) {
		const path = join(directory, name);
		const info = await stat(path).catch(() => undefined);
		if (info && runtime.now() - info.mtimeMs > MARKER_TTL_MS)
			await unlink(path).catch(() => {});
	}
}

/** Path of the marker of one notice. */
function markerPath(
	runtime: MemoryRuntime,
	kind: NoticeKind,
	hostSessionId: string,
): string {
	const name = createHash("sha256")
		.update(`${kind}\n${hostSessionId}`, "utf8")
		.digest("hex")
		.slice(0, 32);
	return join(runtime.directories.state, "notices", name);
}

/** Whether the notice `kind` was shown in the host session. */
export async function noticeShown(
	runtime: MemoryRuntime,
	kind: NoticeKind,
	hostSessionId: string,
): Promise<boolean> {
	return stat(markerPath(runtime, kind, hostSessionId)).then(
		() => true,
		() => false,
	);
}

/**
 * Claim the notice `kind` of one host session. Returns `true` for the first caller only: the
 * marker is an exclusive create, so two processes cannot both show it. A failed write gives
 * `false`, because a notice at each prompt is worse than no notice. It also removes old markers.
 */
export async function claimNotice(
	runtime: MemoryRuntime,
	kind: NoticeKind,
	hostSessionId: string,
): Promise<boolean> {
	const path = markerPath(runtime, kind, hostSessionId);
	try {
		const directory = join(runtime.directories.state, "notices");
		await ensurePrivateDirectory(directory);
		await writeFile(path, "", { flag: "wx", mode: 0o600 });
		await pruneMarkers(runtime, directory);
		return true;
	} catch {
		return false;
	}
}
