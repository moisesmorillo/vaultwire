/**
 * Project directory of one Codex session, for the plugin MCP server. Codex starts the server in
 * the plugin directory and gives it no session directory, and the core session state holds no
 * directory. So the `UserPromptSubmit` hook records the session `cwd` under the session key,
 * and the server reads it for the same host session only.
 *
 * File: `<state>/codex/projects/<session key>.json`, mode `0600`, in a `0700` folder. A write
 * goes to a temporary file first and then replaces the file, so a reader never sees half a file.
 * @packageDocumentation
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { MemoryRuntime } from "@vaultwire/memory-core";
import { z } from "zod";

/** Session keys that can name a file: the core session key alphabet. */
const KEY_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** File content: the host session ID that wrote it, and its project directory. */
const RecordSchema = z
	.object({ host_session_id: z.string().min(1), cwd: z.string().min(1) })
	.strict();

/** Folder of the project directory records. */
function folder(runtime: MemoryRuntime): string {
	return join(runtime.directories.state, "codex", "projects");
}

/**
 * Record `cwd` as the project directory of `hostSessionId` under `sessionKey`. Throws for a key
 * outside the session key alphabet or for a failed write.
 */
export async function writeProjectDirectory(
	runtime: MemoryRuntime,
	sessionKey: string,
	hostSessionId: string,
	cwd: string,
): Promise<void> {
	if (!KEY_PATTERN.test(sessionKey)) throw new Error("Bad session key.");
	const directory = folder(runtime);
	await mkdir(directory, { recursive: true, mode: 0o700 });
	const target = join(directory, `${sessionKey}.json`);
	const temporary = join(directory, `.${sessionKey}.${randomUUID()}.tmp`);
	try {
		await writeFile(
			temporary,
			JSON.stringify({ host_session_id: hostSessionId, cwd }),
			{ flag: "wx", mode: 0o600 },
		);
		await rename(temporary, target);
	} finally {
		await rm(temporary, { force: true });
	}
}

/**
 * Project directory that a hook of `hostSessionId` recorded under `sessionKey`, or `undefined`
 * when there is no record, the record is malformed, or another host session wrote it.
 */
export async function readProjectDirectory(
	runtime: MemoryRuntime,
	sessionKey: string,
	hostSessionId: string,
): Promise<string | undefined> {
	if (!KEY_PATTERN.test(sessionKey)) return undefined;
	try {
		const record = RecordSchema.parse(
			JSON.parse(
				await readFile(join(folder(runtime), `${sessionKey}.json`), "utf8"),
			),
		);
		return record.host_session_id === hostSessionId ? record.cwd : undefined;
	} catch {
		return undefined;
	}
}
