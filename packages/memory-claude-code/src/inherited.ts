/**
 * Inherited records of Claude Code host sessions, for the plugin MCP server. The first
 * `UserPromptSubmit` hook of a host session under a session key reads the transcript
 * (`transcriptRecall`). It records the fingerprints of the recall blocks of earlier turns, or
 * the cause that stops `memory_propose`. The core state of a resumed
 * session starts empty, so this record keeps the injected-fact check of those turns.
 *
 * File: `<state>/claude-code/inherited/<session key>.json`, mode `0600`, in a `0700` folder.
 * A write goes to a temporary file first and then replaces the file. So a reader never sees
 * half a file. The record of a newer host session under the same key replaces the older one.
 * @packageDocumentation
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { INHERIT_CAUSES } from "@memory-claude-code/transcript";
import { isSessionKey, type MemoryRuntime } from "@vaultwire/memory-core";
import { z } from "zod";

/**
 * Record of one host session. `cause` is `null` when the hook read the transcript, and
 * `fingerprints` then holds the core fingerprint of each condition and learning of its
 * reference blocks. With a cause, `fingerprints` is empty.
 */
const InheritedRecordSchema = z
	.object({
		version: z.literal(1),
		host_session_id: z.string(),
		cause: z.enum(INHERIT_CAUSES).nullable(),
		fingerprints: z.array(z.string().regex(/^[0-9a-f]{64}$/)),
	})
	.strict();

/** Inherited record of one host session. */
export type InheritedRecord = z.infer<typeof InheritedRecordSchema>;

/** Folder of the inherited records in the state directory of `runtime`. */
export function inheritedDirectory(runtime: MemoryRuntime): string {
	return join(runtime.directories.state, "claude-code", "inherited");
}

/** Path of the record of `sessionKey`. Throws for a key that the core check refuses. */
function recordPath(runtime: MemoryRuntime, sessionKey: string): string {
	if (!isSessionKey(sessionKey)) throw new Error("Invalid session key.");
	return join(inheritedDirectory(runtime), `${sessionKey}.json`);
}

/** Store `record` under `sessionKey`. Throws for a bad key, a bad record or a failed write. */
export async function writeInheritedRecord(
	runtime: MemoryRuntime,
	sessionKey: string,
	record: InheritedRecord,
): Promise<void> {
	const target = recordPath(runtime, sessionKey);
	const directory = inheritedDirectory(runtime);
	await mkdir(directory, { recursive: true, mode: 0o700 });
	const temporary = join(directory, `.${sessionKey}.${randomUUID()}.tmp`);
	try {
		await writeFile(
			temporary,
			JSON.stringify(InheritedRecordSchema.parse(record)),
			{ flag: "wx", mode: 0o600 },
		);
		await rename(temporary, target);
	} finally {
		await rm(temporary, { force: true });
	}
}

/**
 * Record that a hook of `hostSessionId` stored under `sessionKey`. It gives `undefined` for no
 * record, a bad record, a bad key, or a record of another host session. It never throws.
 */
export async function readInheritedRecord(
	runtime: MemoryRuntime,
	sessionKey: string,
	hostSessionId: string,
): Promise<InheritedRecord | undefined> {
	try {
		const record = InheritedRecordSchema.parse(
			JSON.parse(await readFile(recordPath(runtime, sessionKey), "utf8")),
		);
		return record.host_session_id === hostSessionId ? record : undefined;
	} catch {
		return undefined;
	}
}
