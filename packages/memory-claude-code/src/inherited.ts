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
import {
	INHERIT_CAUSES,
	transcriptRecall,
} from "@memory-claude-code/transcript";
import { isSessionKey, type MemoryRuntime } from "@vaultwire/memory-core";
import { z } from "zod";

/**
 * Record of one host session, in one of three states:
 *
 * - Read: `cause` and `pending` are `null`, and `fingerprints` holds the core fingerprint of
 *   each condition and learning of the reference blocks of the transcript.
 * - Pending: `pending` is the transcript path to read again, because the file did not exist
 *   yet or the read could not finish. `cause` is `null` and `fingerprints` is empty.
 * - Refused: `cause` names why `memory_propose` stays off. `fingerprints` is empty.
 *
 * `wait_for_stop` is true only for the pending record that the `SessionStart` hook of a fork
 * writes. During the first turn of a fork, the transcript exists but does not hold the blocks
 * of the parent yet, and at the `Stop` hook it does (probe, 2026-12-13). So only the `Stop`
 * hook reads that record, and `memory_propose` refuses until then.
 */
const InheritedRecordSchema = z
	.object({
		version: z.literal(1),
		host_session_id: z.string(),
		cause: z.enum(INHERIT_CAUSES).nullable(),
		fingerprints: z.array(z.string().regex(/^[0-9a-f]{64}$/)),
		pending: z.string().nullable(),
		wait_for_stop: z.boolean(),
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

/** Host session and transcript of one {@link refreshInherited} call. */
export interface InheritedSource {
	/** Local session key of the record. */
	sessionKey: string;
	/** Host session ID, which also names the transcript file. */
	hostSessionId: string;
	/** `transcript_path` of the hook input, or the `pending` path of the record. */
	transcriptPath: string | undefined;
	/** Claude Code config directory. The default is `$CLAUDE_CONFIG_DIR`, else `~/.claude`. */
	configDir?: string;
}

/**
 * Read the transcript of `source` ({@link transcriptRecall}) and store the record of the
 * result. `missing` and `retry` store a pending record with the transcript path, so a later
 * hook or `memory_propose` reads it again. The read gets its own deadline from its start.
 * Returns the stored record. Throws for a failed write.
 *
 * @param now - Monotonic clock of the read deadline.
 */
export async function refreshInherited(
	runtime: MemoryRuntime,
	source: InheritedSource,
	now: () => number,
): Promise<InheritedRecord> {
	const result = await transcriptRecall(
		{
			configDir: source.configDir,
			transcriptPath: source.transcriptPath,
			sessionId: source.hostSessionId,
		},
		{ now },
	);
	const base = {
		version: 1 as const,
		host_session_id: source.hostSessionId,
		wait_for_stop: false,
	};
	const record: InheritedRecord =
		result.status === "read"
			? {
					...base,
					cause: null,
					fingerprints: result.fingerprints,
					pending: null,
				}
			: result.status === "refused"
				? { ...base, cause: result.cause, fingerprints: [], pending: null }
				: {
						...base,
						cause: null,
						fingerprints: [],
						pending: source.transcriptPath ?? null,
					};
	await writeInheritedRecord(runtime, source.sessionKey, record);
	return record;
}

/**
 * Store the record of a fork at its `SessionStart` hook: pending on `transcriptPath`, with
 * `wait_for_stop`. A fork without `transcript_path` gets the cause `no_transcript`. Throws for
 * a failed write.
 */
export async function startForkRecord(
	runtime: MemoryRuntime,
	sessionKey: string,
	hostSessionId: string,
	transcriptPath: string | undefined,
): Promise<void> {
	await writeInheritedRecord(runtime, sessionKey, {
		version: 1,
		host_session_id: hostSessionId,
		cause: transcriptPath === undefined ? "no_transcript" : null,
		fingerprints: [],
		pending: transcriptPath ?? null,
		wait_for_stop: transcriptPath !== undefined,
	});
}
