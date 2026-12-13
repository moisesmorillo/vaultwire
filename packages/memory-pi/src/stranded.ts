/**
 * Find the Pi session keys whose staged entries an ended session left behind, so they do not
 * stay in the store after `/new`, `/resume`, `/fork`, an exit or an ephemeral session.
 * @packageDocumentation
 */
import { open } from "node:fs/promises";
import { sessionKeyOf } from "@memory-pi/context";
import { readLive, removeLive } from "@memory-pi/live";
import type { MemoryRuntime } from "@vaultwire/memory-core";

/**
 * A key whose core session state changed within this many milliseconds can belong to a live
 * Pi process without a liveness file, so the scan skips it. The session that this process just
 * left is the only exception.
 */
export const QUIET_SESSION_MS = 5 * 60_000;

/**
 * A liveness record expires when its file and the core state of its key are both older than
 * this many milliseconds: 24 hours. An expired record counts as ended, also when its process ID
 * now names an unrelated process.
 */
export const LIVE_EXPIRY_MS = 24 * 60 * 60_000;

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
 * counts too. Keys of other hosts (no `pi-` prefix) and the current key never count.
 *
 * - A liveness record whose file and core state are both older than {@link LIVE_EXPIRY_MS}
 *   expires: the scan removes it, and the key counts as ended.
 * - A liveness record whose process is gone: the scan removes it.
 * - A liveness record whose process exists: the key stays with that runtime, also when the
 *   process is this one. Only a runtime that removed its own record ended its session.
 * - Without a liveness record, a key whose core state changed within {@link QUIET_SESSION_MS}
 *   can belong to a live runtime, so the scan skips it. The key of `previousSessionFile`,
 *   which this process just left, is the only exception.
 *
 * The scan stops when `expired` returns `true`.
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
		const at = (await scan.writtenAt(key)) ?? 0;
		const record = await readLive(scan.runtime, key);
		if (record) {
			const stale =
				scan.now - record.writtenAt >= LIVE_EXPIRY_MS &&
				scan.now - at >= LIVE_EXPIRY_MS;
			if (!stale && scan.isAlive(record.pid)) continue;
			await removeLive(scan.runtime, key).catch(() => {});
		}
		if (key !== previousKey && scan.now - at < QUIET_SESSION_MS) continue;
		found.push({ key, at });
	}
	return found.sort((a, b) => a.at - b.at).map((item) => item.key);
}
