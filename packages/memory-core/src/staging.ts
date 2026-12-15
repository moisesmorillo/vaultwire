/**
 * Local staging store of `memory_propose` (agent-memory spec, "Candidate channel and schema").
 * One `0600` file per session key holds the staged entries. Each entry carries the operation
 * key and every precondition before its first send, so a retry after an uncertain result sends
 * the same request. Unresolved entries move to one owner list.
 * @packageDocumentation
 */
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
	readPrivateJson,
	withFileLock,
	writePrivateJson,
} from "@memory-core/files";
import type { MemoryRuntime } from "@memory-core/runtime";
import { MemoryCandidateSchema } from "@vaultwire/protocol";
import { z } from "zod";

/** Most entries that one session can stage, the capture limit per session. */
export const MAX_STAGED_PER_SESSION = 32;

/** Adapter attestation of one evidence item: which turn it observed the evidence in. */
const AttestationSchema = z
	.object({
		type: z.enum(["test", "commit", "user_statement"]),
		observed_turn: z.string(),
	})
	.strict();

/** One staged candidate with every field that the adapter adds. */
const StagedEntrySchema = z
	.object({
		staging_id: z.string(),
		session_key: z.string(),
		host_session_id: z.string(),
		binding_id: z.string(),
		client_id: z.string(),
		created_at: z.number().int(),
		turn_id: z.string(),
		key: z.string(),
		intent: z.enum(["create", "replace"]),
		prior: z
			.object({ memory_id: z.string(), etag: z.string() })
			.strict()
			.optional(),
		recalled_ids: z.array(z.string()),
		candidate: MemoryCandidateSchema,
		attestation: z.array(AttestationSchema),
		epoch: z.string().nullable(),
		attempts: z.number().int().nonnegative(),
	})
	.strict();

/** One staged entry. */
export type StagedEntry = z.infer<typeof StagedEntrySchema>;

/** One unresolved entry: the staged entry and why the adapter could not finish it. */
const UnresolvedSchema = z
	.object({
		entry: StagedEntrySchema,
		reason: z.enum(["operation_expired", "binding_removed"]),
		at: z.number().int(),
	})
	.strict();

/** One entry that needs the owner. */
export type UnresolvedEntry = z.infer<typeof UnresolvedSchema>;

/**
 * Staging file of one session key. `staged_totals` counts, per host session, every candidate
 * that the session ever staged, also the ones that a flush already sent. It lives in the same
 * file as the entries, so one locked write adds an entry and uses its slot together.
 */
const StagingFileSchema = z
	.object({
		version: z.literal(1),
		entries: z.array(StagedEntrySchema),
		staged_totals: z
			.record(z.string(), z.number().int().nonnegative())
			.default({}),
	})
	.strict();

/** Owner list of unresolved entries. */
const UnresolvedFileSchema = z
	.object({ version: z.literal(1), items: z.array(UnresolvedSchema) })
	.strict();

/** Directory of the staging files. */
function stagingDirectory(runtime: MemoryRuntime): string {
	return join(runtime.directories.state, "staging");
}

/** Path of the staging file of one session key. */
function stagingPath(runtime: MemoryRuntime, sessionKey: string): string {
	if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionKey))
		throw new Error("Invalid session key.");
	return join(stagingDirectory(runtime), `${sessionKey}.json`);
}

/**
 * Lock file of the flush of one session key. One process at a time sends the entries of a key.
 * The name never counts as a staging file. Throws for an invalid key.
 */
export function flushLockPath(
	runtime: MemoryRuntime,
	sessionKey: string,
): string {
	return stagingPath(runtime, sessionKey).replace(/\.json$/, ".flush.lock");
}

/** Path of the unresolved list. */
function unresolvedPath(runtime: MemoryRuntime): string {
	return join(runtime.directories.state, "unresolved.json");
}

/** Read the staged entries of one session key. */
export async function listStaged(
	runtime: MemoryRuntime,
	sessionKey: string,
): Promise<StagedEntry[]> {
	return (
		(await readPrivateJson(stagingPath(runtime, sessionKey), StagingFileSchema))
			?.entries ?? []
	);
}

/** Read the owner list of unresolved entries. */
export async function listUnresolved(
	runtime: MemoryRuntime,
): Promise<UnresolvedEntry[]> {
	return (
		(await readPrivateJson(unresolvedPath(runtime), UnresolvedFileSchema))
			?.items ?? []
	);
}

/**
 * Change the staged entries of one session key under its lock. `change` receives the entries
 * and returns the new list and a result. The file is replaced in one step, and the staging
 * counts stay as they are. When `signal` aborts, the lock wait stops with an error and nothing
 * is written.
 */
export async function updateStaged<T>(
	runtime: MemoryRuntime,
	sessionKey: string,
	change: (entries: StagedEntry[]) => { entries: StagedEntry[]; result: T },
	signal?: AbortSignal,
): Promise<T> {
	const path = stagingPath(runtime, sessionKey);
	return withFileLock(
		`${path}.lock`,
		async () => {
			const current = await readPrivateJson(path, StagingFileSchema);
			const { entries, result } = change(current?.entries ?? []);
			await writePrivateJson(path, {
				version: 1,
				entries,
				staged_totals: current?.staged_totals ?? {},
			});
			return result;
		},
		{ signal },
	);
}

/**
 * Add `entry` and count it toward the limit of its host session in one locked write. Returns
 * `full`, and writes nothing, when the host session already staged `limit` candidates. The
 * counts keep only the host sessions with entries and the session of `entry`, so the file
 * stays small. A failed read or write throws, and then the entry uses no slot.
 */
export async function stageEntry(
	runtime: MemoryRuntime,
	entry: StagedEntry,
	limit: number,
): Promise<"staged" | "full"> {
	const path = stagingPath(runtime, entry.session_key);
	return withFileLock(`${path}.lock`, async () => {
		const current = await readPrivateJson(path, StagingFileSchema);
		const entries = current?.entries ?? [];
		const totals = current?.staged_totals ?? {};
		const used = totals[entry.host_session_id] ?? 0;
		if (used >= limit) return "full";
		const kept = new Set([
			entry.host_session_id,
			...entries.map((item) => item.host_session_id),
		]);
		const staged_totals = Object.fromEntries(
			Object.entries(totals).filter(([host]) => kept.has(host)),
		);
		staged_totals[entry.host_session_id] = used + 1;
		await writePrivateJson(path, {
			version: 1,
			entries: [...entries, entry],
			staged_totals,
		});
		return "staged";
	});
}

/**
 * Add `items` to the owner list of unresolved entries. When `signal` aborts, the lock wait
 * stops with an error and nothing is written.
 */
export async function addUnresolved(
	runtime: MemoryRuntime,
	items: UnresolvedEntry[],
	signal?: AbortSignal,
): Promise<void> {
	if (items.length === 0) return;
	const path = unresolvedPath(runtime);
	await withFileLock(
		`${path}.lock`,
		async () => {
			const current =
				(await readPrivateJson(path, UnresolvedFileSchema))?.items ?? [];
			await writePrivateJson(path, {
				version: 1,
				items: [...current, ...items],
			});
		},
		{ signal },
	);
}

/** List the session keys that have a staging file. */
export async function stagingKeys(runtime: MemoryRuntime): Promise<string[]> {
	try {
		return (await readdir(stagingDirectory(runtime)))
			.filter((name) => name.endsWith(".json"))
			.map((name) => name.slice(0, -".json".length));
	} catch {
		return [];
	}
}

/**
 * Session keys whose staging file holds at least one entry, sorted. A host uses it to find
 * entries that an ended session left staged, also for a session without a host session file.
 *
 * - `prefix` keeps only keys that start with it. The filter runs on file names, before any
 *   file is read.
 * - `expired` runs before each file read. When it returns `true`, the call stops and returns
 *   the keys that it found so far.
 *
 * A file that does not parse counts as empty. A missing staging folder gives no key.
 */
export async function stagedSessionKeys(
	runtime: MemoryRuntime,
	options: { prefix?: string; expired?: () => boolean } = {},
): Promise<string[]> {
	const names = (await stagingKeys(runtime))
		.filter((key) => key.startsWith(options.prefix ?? ""))
		.sort();
	const keys: string[] = [];
	for (const key of names) {
		if (options.expired?.()) break;
		const entries = await listStaged(runtime, key).catch(() => []);
		if (entries.length > 0) keys.push(key);
	}
	return keys;
}

/**
 * Remove every staged entry of `bindingId`, in every session file. Returns the count. A
 * disconnect calls it, because an entry cannot send after its grant is gone.
 */
export async function removeStagedForBinding(
	runtime: MemoryRuntime,
	bindingId: string,
): Promise<number> {
	let removed = 0;
	for (const sessionKey of await stagingKeys(runtime))
		removed += await updateStaged(runtime, sessionKey, (entries) => {
			const kept = entries.filter((entry) => entry.binding_id !== bindingId);
			return { entries: kept, result: entries.length - kept.length };
		});
	return removed;
}
