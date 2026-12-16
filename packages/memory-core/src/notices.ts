/**
 * One-time notices. When memory stops in a session, the user sees one short line and not the
 * same line at each prompt. An empty marker file records a notice. Its name is a hash of the
 * notice kind and the host session ID, so the folder holds no readable ID.
 * @packageDocumentation
 */
import { createHash } from "node:crypto";
import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ensurePrivateDirectory, pruneOldFiles } from "@memory-core/files";
import type { MemoryRuntime } from "@memory-core/runtime";

/**
 * What stopped:
 *
 * - `recall_limit`: the service refused a recall at one of its limits.
 * - `grant_refused`: the owner revoked the grant, or the service refused its refresh.
 * - `project_changed`: the session moved to another repository or to a new enrollment.
 * - `remote_changed`: the `origin` URL is not the enrolled one.
 * - `server_missing`: the memory server does not answer.
 * - `late_start`: a first prompt came before the memory server was ready.
 */
export type NoticeKind =
	| "recall_limit"
	| "grant_refused"
	| "project_changed"
	| "remote_changed"
	| "server_missing"
	| "late_start";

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
 * `false`, because a notice at each prompt is worse than no notice. It also removes the markers
 * that are older than 30 days. Call it only when the line can still reach the user.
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
		await pruneOldFiles(directory, runtime.now());
		return true;
	} catch {
		return false;
	}
}
