/**
 * Find the Pi session keys whose staged entries an ended session left behind, so they do not
 * stay in the store after `/new`, `/resume`, `/fork`, an exit or an ephemeral session.
 * @packageDocumentation
 */
import { open } from "node:fs/promises";
import { sessionKeyOf } from "@memory-pi/context";
import { livePid } from "@memory-pi/live";
import type { MemoryRuntime } from "@vaultwire/memory-core";

/**
 * A key whose core session state changed within this many milliseconds can belong to a live
 * Pi process without a liveness file, so the scan skips it. The session that this process just
 * left is the only exception.
 */
export const QUIET_SESSION_MS = 5 * 60_000;

/** Bytes of a session file that the scan reads to find its header line. */
const HEADER_BYTES = 4096;

/** Inputs of {@link strandedSessionKeys}. */
export interface StrandedScan {
	/** Memory runtime, for the core state and the liveness files. */
	runtime: MemoryRuntime;
	/** Key of the current session. The scan never returns it. */
	currentKey: string;
	/** Session file that this process just left, or `undefined`. */
	previousSessionFile: string | undefined;
	/** Every session key with staged entries, from the core `stagedSessionKeys`. */
	stagedKeys: readonly string[];
	/** Time of the last core state write of one key, from the core `sessionWrittenAt`. */
	writtenAt: (key: string) => Promise<number | undefined>;
	/** Process ID of this process. */
	pid: number;
	/** Whether a process exists. */
	isAlive: (pid: number) => boolean;
	/** Wall clock in Unix milliseconds. */
	now: number;
	/** Whether the flush budget is over. The scan then stops and returns what it has. */
	expired: () => boolean;
}

/**
 * Read the session ID from the header line of one session file, or `undefined` when the first
 * line is not a session header. It reads no other entry.
 */
async function sessionIdOf(path: string): Promise<string | undefined> {
	const handle = await open(path, "r");
	try {
		const buffer = Buffer.alloc(HEADER_BYTES);
		const { bytesRead } = await handle.read(buffer, 0, HEADER_BYTES, 0);
		const line = buffer.subarray(0, bytesRead).toString("utf8").split("\n")[0];
		const header = JSON.parse(line ?? "") as { type?: unknown; id?: unknown };
		return header.type === "session" && typeof header.id === "string"
			? header.id
			: undefined;
	} catch {
		return undefined;
	} finally {
		await handle.close();
	}
}

/**
 * Pi session keys with staged entries that ended sessions left, oldest core state first. The
 * source is the core list of staged keys, so a session without a session file (`--no-session`)
 * counts too. Keys of other hosts (no `pi-` prefix) and the current key never count. The scan
 * skips a key:
 *
 * - whose liveness file names another process that exists, or
 * - whose core state changed within {@link QUIET_SESSION_MS}, except the key of
 *   `previousSessionFile`, which this process just left.
 *
 * A liveness file with this process ID belongs to a session that this process ended. The scan
 * stops when `expired` returns `true`.
 */
export async function strandedSessionKeys(
	scan: StrandedScan,
): Promise<string[]> {
	const previousId = scan.previousSessionFile
		? await sessionIdOf(scan.previousSessionFile).catch(() => undefined)
		: undefined;
	const previousKey = previousId ? sessionKeyOf(previousId) : undefined;
	const found: { key: string; at: number }[] = [];
	for (const key of scan.stagedKeys) {
		if (scan.expired()) break;
		if (!/^pi-[0-9a-f]{32}$/.test(key) || key === scan.currentKey) continue;
		const pid = await livePid(scan.runtime, key);
		if (pid !== undefined && pid !== scan.pid && scan.isAlive(pid)) continue;
		const at = (await scan.writtenAt(key)) ?? 0;
		if (key !== previousKey && scan.now - at < QUIET_SESSION_MS) continue;
		found.push({ key, at });
	}
	return found.sort((a, b) => a.at - b.at).map((item) => item.key);
}
