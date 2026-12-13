/**
 * Find the session keys of earlier Pi sessions of the same working directory, so their staged
 * entries do not stay in the store after `/new`, `/resume`, `/fork` or an exit.
 * @packageDocumentation
 */
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { sessionKeyOf } from "@memory-pi/context";
import type { PiContext } from "@memory-pi/pi-api";

/** Most other session files that one scan reads, the newest ones. */
export const MAX_SCANNED_SESSIONS = 64;

/**
 * A session file that changed within this many milliseconds can belong to a live Pi process,
 * so the scan skips it. The session before a replacement in this process is always included.
 */
export const QUIET_SESSION_MS = 5 * 60_000;

/** Bytes of a session file that the scan reads to find its header line. */
const HEADER_BYTES = 4096;

/**
 * Read the session ID from the header line of one session file, or `undefined` when the first
 * line is not a session header. The scan reads no other entry.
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
 * Session keys of earlier sessions of this working directory, oldest first, without the current
 * session. It includes `previousSessionFile`, the session that this process just left, and
 * the {@link MAX_SCANNED_SESSIONS} newest other session files that did not change in the last
 * {@link QUIET_SESSION_MS}. A read failure skips that file. A missing folder gives no key.
 *
 * @param now - Wall clock in Unix milliseconds.
 */
export async function strandedSessionKeys(
	ctx: PiContext,
	previousSessionFile: string | undefined,
	now: number,
): Promise<string[]> {
	const current = ctx.sessionManager.getSessionFile();
	const files: { path: string; mtime: number }[] = [];
	try {
		const folder = ctx.sessionManager.getSessionDir();
		for (const name of await readdir(folder)) {
			if (!name.endsWith(".jsonl")) continue;
			const path = join(folder, name);
			if (path === current || path === previousSessionFile) continue;
			const info = await stat(path).catch(() => undefined);
			if (info && now - info.mtimeMs >= QUIET_SESSION_MS)
				files.push({ path, mtime: info.mtimeMs });
		}
	} catch {
		// No session folder: only the previous session can hold entries.
	}
	files.sort((a, b) => a.mtime - b.mtime);
	const paths = files.slice(-MAX_SCANNED_SESSIONS).map((file) => file.path);
	if (previousSessionFile && previousSessionFile !== current)
		paths.push(previousSessionFile);
	const currentKey = sessionKeyOf(ctx.sessionManager.getSessionId());
	const keys: string[] = [];
	for (const path of paths) {
		const id = await sessionIdOf(path).catch(() => undefined);
		if (id === undefined) continue;
		const key = sessionKeyOf(id);
		if (key !== currentKey && !keys.includes(key)) keys.push(key);
	}
	return keys;
}
