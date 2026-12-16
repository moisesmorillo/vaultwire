/**
 * Pending test runs of one Codex thread. A long test command can end after its `PostToolUse`
 * hook, so the rollout has no exit code yet. The hook then stores the run here, and the next
 * `PostToolUse` or `Stop` hook of the thread reads the exit code again. A run holds the tool use
 * ID, the command text and the rollout path, never output.
 *
 * File: `<state>/codex/pending/<session key>.json`, mode `0600`, in a `0700` folder.
 * @packageDocumentation
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isSessionKey, type MemoryRuntime } from "@vaultwire/memory-core";
import { z } from "zod";

/** Most pending runs per thread. A longer list keeps the newest runs. */
export const MAX_PENDING_RUNS = 16;

/** One pending run. */
const PendingRunSchema = z
	.object({
		/** `tool_use_id` of the shell call. */
		tool_use_id: z.string().min(1),
		/** Command text as the model gave it. */
		command: z.string().min(1),
		/** Rollout file of the thread. */
		transcript_path: z.string().min(1),
		/** Thread of the subagent that ran the command. Absent for the user thread. */
		thread_id: z.string().min(1).optional(),
	})
	.strict();

/** One pending run: tool use ID, command text, rollout path and the thread of a subagent. */
export type PendingRun = z.infer<typeof PendingRunSchema>;

/** Path of the pending file of `sessionKey`. Throws for a key that the core check refuses. */
function pendingPath(runtime: MemoryRuntime, sessionKey: string): string {
	if (!isSessionKey(sessionKey)) throw new Error("Invalid session key.");
	return join(
		runtime.directories.state,
		"codex",
		"pending",
		`${sessionKey}.json`,
	);
}

/** Pending runs of `sessionKey`. No file, a bad file or a bad key give an empty list. */
export async function readPendingRuns(
	runtime: MemoryRuntime,
	sessionKey: string,
): Promise<PendingRun[]> {
	try {
		return z
			.array(PendingRunSchema)
			.parse(
				JSON.parse(await readFile(pendingPath(runtime, sessionKey), "utf8")),
			);
	} catch {
		return [];
	}
}

/**
 * Replace the pending runs of `sessionKey` with the newest {@link MAX_PENDING_RUNS} of `runs`.
 * An empty list removes the file. Throws for a bad key or a failed write.
 */
export async function writePendingRuns(
	runtime: MemoryRuntime,
	sessionKey: string,
	runs: readonly PendingRun[],
): Promise<void> {
	const target = pendingPath(runtime, sessionKey);
	if (runs.length === 0) {
		await rm(target, { force: true });
		return;
	}
	const directory = join(runtime.directories.state, "codex", "pending");
	await mkdir(directory, { recursive: true, mode: 0o700 });
	const temporary = join(directory, `.${sessionKey}.${randomUUID()}.tmp`);
	try {
		await writeFile(temporary, JSON.stringify(runs.slice(-MAX_PENDING_RUNS)), {
			flag: "wx",
			mode: 0o600,
		});
		await rename(temporary, target);
	} finally {
		await rm(temporary, { force: true });
	}
}
