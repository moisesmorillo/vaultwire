/**
 * Detached send of staged entries, for the plugin hosts. The turn end starts one process that
 * outlives the hook and the host, sends the entries and ends by itself. So the user does not
 * wait for the network at the turn end. The entries of stopped sessions go the same way.
 *
 * The process gets only a request kind and a session key as arguments, and the host environment.
 * It has no standard streams. So no token and no candidate text reaches a process list, an
 * environment or a log. Each entry keeps the key that it got when it was staged, and one
 * process at a time sends the entries of a session key, so two processes never send one entry
 * under two keys. The final counts go to a local report that the next hook shows.
 * @packageDocumentation
 */
import { type SpawnOptions, spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { processRuns } from "@memory-core/files";
import { flushStaged, settlePendingFlush } from "@memory-core/flush";
import { settlePendingRefresh } from "@memory-core/oauth";
import { recordRetryReport, takeRetryReport } from "@memory-core/retry-report";
import type { MemoryRuntime } from "@memory-core/runtime";
import { defaultRuntime } from "@memory-core/runtime";
import {
	hostOfKey,
	isSessionKey,
	sessionWrittenAt,
} from "@memory-core/session";
import {
	flushLockPath,
	listStaged,
	stagedSessionKeys,
} from "@memory-core/staging";

/** Total flush budget of one retry process, in milliseconds. */
export const RETRY_BUDGET_MS = 10_000;

/** Longest life of one retry process, in milliseconds: the budget and the settle waits. */
export const RETRY_PROCESS_LIMIT_MS = 30_000;

/** Longest wait of a retry process for each kind of core work, in milliseconds. */
const SETTLE_MS = 10_000;

/**
 * A staged key of a live host PID counts as stranded when its core state is older than this
 * many milliseconds: 24 hours. The PID then most likely names another process.
 */
export const STRANDED_EXPIRY_MS = 24 * 60 * 60_000;

/**
 * What a retry process sends. `sessionKey` is the key of the session that starts it.
 *
 * - `session`: the entries of `sessionKey`.
 * - `stranded`: the entries of stopped sessions of the same host for the repository of the
 *   working directory, never the entries of `sessionKey`.
 */
export interface RetryRequest {
	/** Which entries the process sends. */
	kind: "session" | "stranded";
	/** Session key of the host session that starts the process. */
	sessionKey: string;
}

/** The part of a child process that {@link startRetryProcess} uses. */
export interface StartedProcess {
	/** Listen for the event of a process that could not start. */
	on: (event: "error", listener: () => void) => unknown;
	/** Let this process end before the child ends. */
	unref: () => void;
}

/** Start one program without a shell, as `spawn` of Node does. */
export type ProcessStarter = (
	command: string,
	args: readonly string[],
	options: SpawnOptions,
) => StartedProcess;

/**
 * Start `program` (a bundle that calls {@link runRetryProcess}) as a detached process in `cwd`
 * and return at once. The process leads its own process group and has no standard streams, so
 * it survives the end of the hook. It never throws: without the process, the entries stay
 * staged for the next flush.
 */
export function startRetryProcess(
	program: string,
	request: RetryRequest,
	cwd: string,
	start: ProcessStarter = spawn,
): void {
	try {
		const child = start(
			process.execPath,
			[program, request.kind, request.sessionKey],
			{ cwd, detached: true, stdio: "ignore" },
		);
		child.on("error", () => {});
		child.unref();
	} catch {
		// The entries stay staged.
	}
}

/** Time in which a started sender must take its lock, in milliseconds. */
const SENDER_START_MS = 10_000;

/** What one resident process remembers about the sends of one session key. */
interface SendMemory {
	/** Time of the last hand-off to a sender. */
	handedOff?: number;
	/** Number of waiting entries that the user saw last. */
	named?: number;
}

/** Send memory by session key, for each runtime of this process. */
const sendMemories = new WeakMap<MemoryRuntime, Map<string, SendMemory>>();

/** Send memory of `sessionKey`, created when it is absent. */
function sendMemory(runtime: MemoryRuntime, sessionKey: string): SendMemory {
	const keys = sendMemories.get(runtime) ?? new Map<string, SendMemory>();
	sendMemories.set(runtime, keys);
	const memory = keys.get(sessionKey) ?? {};
	keys.set(sessionKey, memory);
	return memory;
}

/**
 * Give the staged entries of `sessionKey` to a background process through `start`, and return at
 * once. It does nothing without an entry. Returns whether it started a process.
 *
 * No entry can be lost: `memory_propose` answers only after the entry is on disk, and only an
 * acknowledged result deletes it. A process that never starts leaves the entry for the next turn
 * end or the next session start.
 */
export async function handOffStaged(
	runtime: MemoryRuntime,
	sessionKey: string,
	start: (request: RetryRequest) => void,
): Promise<boolean> {
	if ((await listStaged(runtime, sessionKey)).length === 0) return false;
	sendMemory(runtime, sessionKey).handedOff = runtime.now();
	start({ kind: "session", sessionKey });
	return true;
}

/**
 * One user line about the background sends of `sessionKey`, or `undefined`: the final counts
 * ({@link takeRetryReport}) and the entries that still wait. A host calls it when a prompt
 * starts, so a waiting entry comes from an earlier turn. While a sender holds the flush lock,
 * its entries are not named, because their result comes at the next prompt. The same is true
 * for a sender that this process started less than {@link SENDER_START_MS} ago. A resident
 * process names the waiting entries again only when their number changes. It never throws.
 */
export async function takeSendReport(
	runtime: MemoryRuntime,
	sessionKey: string,
	alive: Liveness = processRuns,
): Promise<string | undefined> {
	const lines = [await takeRetryReport(runtime, sessionKey, alive)];
	try {
		const { length } = await listStaged(runtime, sessionKey);
		const sending = await stat(flushLockPath(runtime, sessionKey)).then(
			() => true,
			() => false,
		);
		const memory = sendMemory(runtime, sessionKey);
		const starting =
			memory.handedOff !== undefined &&
			runtime.now() - memory.handedOff < SENDER_START_MS;
		if (length === 0) memory.named = undefined;
		else if (memory.named !== length && !sending && !starting) {
			memory.named = length;
			lines.push(
				`Vaultwire memory: ${length} ${length === 1 ? "entry waits" : "entries wait"} on this machine. The next turn end sends ${length === 1 ? "it" : "them"} again.`,
			);
		}
	} catch {
		// An unreadable staging file gives no line here. The status command names it.
	}
	const text = lines.filter((line) => line !== undefined).join(" ");
	return text === "" ? undefined : text;
}

/** Parse the arguments of a retry process, or `undefined` for any other text. */
function parseRequest(args: readonly string[]): RetryRequest | undefined {
	const [kind, sessionKey = "", ...rest] = args;
	if (kind !== "session" && kind !== "stranded") return undefined;
	return rest.length === 0 && isSessionKey(sessionKey)
		? { kind, sessionKey }
		: undefined;
}

/** Liveness check of a host PID. */
type Liveness = (pid: number) => boolean;

/**
 * Keys with staged entries whose session of the same host as `currentKey` ended. A key is
 * stranded when its host PID is gone, or when its core state is older than
 * {@link STRANDED_EXPIRY_MS}. The current key never counts. When `expired` returns `true`, the
 * scan stops with the keys that it found.
 */
async function strandedKeys(
	runtime: MemoryRuntime,
	currentKey: string,
	alive: Liveness,
	expired: () => boolean = () => false,
): Promise<string[]> {
	const prefix = hostOfKey(currentKey)?.prefix;
	if (prefix === undefined) return [];
	const found: string[] = [];
	for (const key of await stagedSessionKeys(runtime, { prefix, expired })) {
		const pid = hostOfKey(key)?.pid;
		if (pid === undefined || key === currentKey) continue;
		if (alive(pid)) {
			const writtenAt = await sessionWrittenAt(runtime, key);
			if (
				writtenAt === undefined ||
				runtime.now() - writtenAt < STRANDED_EXPIRY_MS
			)
				continue;
		}
		found.push(key);
	}
	return found;
}

/**
 * Whether a stopped session of the host of `currentKey` left staged entries. A host calls it
 * before it starts a `stranded` retry, so most session starts start no process. The entries can
 * belong to another repository. The retry process checks that.
 */
export async function hasStrandedEntries(
	runtime: MemoryRuntime,
	currentKey: string,
	alive: Liveness = processRuns,
): Promise<boolean> {
	return (await strandedKeys(runtime, currentKey, alive)).length > 0;
}

/** Side effects and limits of one retry process. Tests replace them. */
export interface RetryProcessOptions {
	/** Working directory, which selects the repository of a `stranded` retry. */
	cwd?: string;
	/** Runtime factory. The default is the real user stores. */
	runtime?: () => Promise<MemoryRuntime>;
	/** Liveness check of a host PID. */
	alive?: Liveness;
	/** Total flush budget. The default is {@link RETRY_BUDGET_MS}. */
	budgetMs?: number;
	/** Longest life. The default is {@link RETRY_PROCESS_LIMIT_MS}. */
	limitMs?: number;
}

/**
 * Body of a retry process: send the entries that `args` name, one time each, and wait for
 * pending local writes and a token refresh. It returns at the process limit also when work is
 * still open. The caller then ends the process. Invalid arguments do nothing. It never throws
 * and writes no output. `takeRetryReport` gives its final counts to a later hook.
 */
export async function runRetryProcess(
	args: readonly string[],
	options: RetryProcessOptions = {},
): Promise<void> {
	const request = parseRequest(args);
	if (request === undefined) return;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const limit = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, options.limitMs ?? RETRY_PROCESS_LIMIT_MS);
	});
	try {
		await Promise.race([sendRequest(request, options).catch(() => {}), limit]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Send the entries of `request` within one flush budget, store the counts for the next hook of
 * the session that started the process, then settle the core work.
 */
async function sendRequest(
	request: RetryRequest,
	options: RetryProcessOptions,
): Promise<void> {
	const runtime = await (options.runtime ?? defaultRuntime)();
	const cwd = options.cwd ?? process.cwd();
	const deadline = performance.now() + (options.budgetMs ?? RETRY_BUDGET_MS);
	/** True when the flush budget is over. */
	const expired = () => performance.now() >= deadline;
	const stranded = request.kind === "stranded";
	const keys = stranded
		? await strandedKeys(
				runtime,
				request.sessionKey,
				options.alive ?? processRuns,
				expired,
			)
		: [request.sessionKey];
	for (const key of keys) {
		if (expired()) break;
		const report = await flushStaged(
			runtime,
			{ sessionKey: key, hostSessionId: key, cwd },
			{
				budgetMs: Math.max(1, Math.floor(deadline - performance.now())),
				currentBindingOnly: stranded,
			},
		);
		// A failed report write must not skip the next key or the settle waits.
		await recordRetryReport(runtime, request.sessionKey, report).catch(
			() => {},
		);
	}
	await settlePendingFlush(SETTLE_MS);
	await settlePendingRefresh(SETTLE_MS);
}
