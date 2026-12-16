/**
 * Local record of recall during work for one host session: the failure terms that a recall
 * already covered, and the snippets that the turn received. It is a file of its own, because the
 * session state has a strict version 1 that released adapters read. It holds hashes and counts
 * only, never output text.
 * @packageDocumentation
 */
import { createHash } from "node:crypto";
import { readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
	ensurePrivateDirectory,
	readPrivateJson,
	withFileLock,
	writePrivateJson,
} from "@memory-core/files";
import type { MemoryRuntime } from "@memory-core/runtime";
import { isSessionKey, type SessionContext } from "@memory-core/session";
import { MEMORY_RECALL_WORK_PER_TURN } from "@vaultwire/protocol";
import { z } from "zod";

/** Most term hashes that one session keeps. The oldest one goes first. */
const MAX_SEEN_TERMS = 256;

/** Age after which the record of an ended session goes, in milliseconds: 30 days. */
const RECORD_TTL_MS = 30 * 24 * 60 * 60_000;

/** Stored record of one host session. */
const WorkStateSchema = z
	.object({
		version: z.literal(1),
		host_session_id: z.string(),
		/** Index of the turn that `snippets` and `requests` count. */
		turn: z.number().int().nonnegative(),
		/** Snippets that the failures of that turn injected. */
		snippets: z.number().int().nonnegative(),
		/** Work recalls of that turn from their own allowance. */
		requests: z.number().int().nonnegative().default(0),
		/** Hashes of the covered terms, newest last. */
		seen: z.array(z.string()).max(MAX_SEEN_TERMS),
	})
	.strict();

/** Record of one host session. */
type WorkState = z.infer<typeof WorkStateSchema>;

/** Folder of the records. */
function workDirectory(runtime: MemoryRuntime): string {
	return join(runtime.directories.state, "work");
}

/** Path of the record of one session key. Throws for a key that could leave the folder. */
function workPath(runtime: MemoryRuntime, sessionKey: string): string {
	if (!isSessionKey(sessionKey)) throw new Error("Invalid session key.");
	return join(workDirectory(runtime), `${sessionKey}.json`);
}

/** Short hash of one term, without its case. */
function termHash(term: string): string {
	return createHash("sha256")
		.update(term.toLowerCase(), "utf8")
		.digest("hex")
		.slice(0, 32);
}

/** Remove the records that no session changed for {@link RECORD_TTL_MS}. */
async function pruneRecords(runtime: MemoryRuntime): Promise<void> {
	const directory = workDirectory(runtime);
	for (const name of await readdir(directory)) {
		const path = join(directory, name);
		const info = await stat(path).catch(() => undefined);
		if (info && runtime.now() - info.mtimeMs > RECORD_TTL_MS)
			await unlink(path).catch(() => {});
	}
}

/** Stored record of the session of `context`, or an empty one. */
async function readWork(
	runtime: MemoryRuntime,
	context: SessionContext,
): Promise<{ state: WorkState; stored: boolean }> {
	const state = await readPrivateJson(
		workPath(runtime, context.sessionKey),
		WorkStateSchema,
	);
	return state?.host_session_id === context.hostSessionId
		? { state, stored: true }
		: {
				state: {
					version: 1,
					host_session_id: context.hostSessionId,
					turn: 0,
					snippets: 0,
					requests: 0,
					seen: [],
				},
				stored: false,
			};
}

/**
 * Change the record of the session of `context` under its lock. When `signal` aborts, the wait for
 * the lock stops with an error and nothing changes.
 */
async function changeWork<T>(
	runtime: MemoryRuntime,
	context: SessionContext,
	change: (state: WorkState) => T,
	signal?: AbortSignal,
): Promise<T> {
	const path = workPath(runtime, context.sessionKey);
	await ensurePrivateDirectory(workDirectory(runtime));
	/** Read, change and write the record. It runs under the lock. */
	const update = async () => {
		const { state, stored } = await readWork(runtime, context);
		const result = change(state);
		state.seen = state.seen.slice(-MAX_SEEN_TERMS);
		await writePrivateJson(path, WorkStateSchema.parse(state));
		if (!stored) await pruneRecords(runtime);
		return result;
	};
	return withFileLock(`${path}.lock`, update, { signal });
}

/** Terms of `terms` that no recall of the session covered yet. It writes nothing. */
export async function newTerms(
	runtime: MemoryRuntime,
	context: SessionContext,
	terms: readonly string[],
): Promise<string[]> {
	const seen = new Set((await readWork(runtime, context)).state.seen);
	return terms.filter((term) => !seen.has(termHash(term)));
}

/**
 * Record `terms` as covered and return the ones that were new. Two callers at the same time
 * never get the same term.
 */
export async function claimTerms(
	runtime: MemoryRuntime,
	context: SessionContext,
	terms: readonly string[],
): Promise<string[]> {
	return changeWork(runtime, context, (state) => {
		const fresh = terms.filter((term) => !state.seen.includes(termHash(term)));
		state.seen.push(...new Set(fresh.map(termHash)));
		return fresh;
	});
}

/** Make `terms` new again after a recall that gave no answer. */
export async function releaseTerms(
	runtime: MemoryRuntime,
	context: SessionContext,
	terms: readonly string[],
): Promise<void> {
	const hashes = new Set(terms.map(termHash));
	await changeWork(runtime, context, (state) => {
		state.seen = state.seen.filter((hash) => !hashes.has(hash));
	});
}

/** Start the counts of `state` again when `turn` is another turn. */
function startTurn(state: WorkState, turn: number): void {
	if (state.turn === turn) return;
	state.turn = turn;
	state.snippets = 0;
	state.requests = 0;
}

/**
 * Use one work recall of the turn `turn`, at most {@link MEMORY_RECALL_WORK_PER_TURN} for each
 * turn. Returns whether the turn had one left.
 */
export async function claimWorkRecall(
	runtime: MemoryRuntime,
	context: SessionContext,
	turn: number,
): Promise<boolean> {
	return changeWork(runtime, context, (state) => {
		startTurn(state, turn);
		if (state.requests >= MEMORY_RECALL_WORK_PER_TURN) return false;
		state.requests += 1;
		return true;
	});
}

/**
 * Reserve up to `wanted` snippets of the turn `turn`, at most `limit` for the whole turn. Returns
 * the number that the caller can inject. When `signal` aborts, the wait for the lock stops with an
 * error and nothing is reserved.
 */
export async function reserveSnippets(
	runtime: MemoryRuntime,
	context: SessionContext,
	turn: number,
	wanted: number,
	limit: number,
	signal?: AbortSignal,
): Promise<number> {
	/** Count the snippets that this call gets. */
	const reserve = (state: WorkState) => {
		startTurn(state, turn);
		const given = Math.max(0, Math.min(wanted, limit - state.snippets));
		state.snippets += given;
		return given;
	};
	return changeWork(runtime, context, reserve, signal);
}
