/**
 * Turn-end flush of staged candidates (agent-memory spec, "Candidate channel and schema" and
 * "Wire operations and revision rules"). The flush has one total time budget and never blocks
 * the host past it. It reports acknowledged results only. A queued or uncertain entry is
 * "pending", never "saved".
 * @packageDocumentation
 */
import { performance } from "node:perf_hooks";
import { activeBinding, identityOf } from "@memory-core/binding";
import { withFileLock } from "@memory-core/files";
import { accessToken } from "@memory-core/oauth";
import type { MemoryRuntime } from "@memory-core/runtime";
import { capture, handshake, type ServiceReply } from "@memory-core/service";
import {
	patchSession,
	readSession,
	type SessionContext,
} from "@memory-core/session";
import {
	addUnresolved,
	flushLockPath,
	listStaged,
	type StagedEntry,
	updateStaged,
} from "@memory-core/staging";
import { findBindingById, type RepositoryBinding } from "@memory-core/store";
import {
	MemoryCaptureAnswerSchema,
	type MemoryCaptureRequest,
	MemoryErrorAnswerSchema,
} from "@vaultwire/protocol";

/** Default total budget of one flush, in milliseconds (owner decision 6). */
export const FLUSH_BUDGET_MS = 1_500;

/**
 * Counts of one flush. Only `acknowledged` counts are server results. The user line names
 * uncertain and deferred entries separately.
 */
export interface FlushReport {
	/** Results that the server acknowledged. Each one removed its staged entry. */
	acknowledged: {
		created: number;
		replaced: number;
		duplicate: number;
		retired: number;
		conflict: number;
		failed: number;
	};
	/** Entries that stay staged: `uncertain` may have reached the server, `deferred` did not. */
	pending: { uncertain: number; deferred: number };
	/**
	 * Acknowledged entries that stay staged, because the deadline came between the server
	 * reply and the local delete. They also count in `acknowledged`. The next flush sends
	 * them again with the same key, and the server answers from its receipt.
	 */
	acknowledged_not_deleted: number;
	/** Entries that moved to the owner list, for example after `operation_expired`. */
	unresolved: number;
	/** One line for the user, or `undefined` when there was nothing to report. */
	message?: string;
}

/**
 * Whether a flush left entries that a later flush can send: uncertain, deferred or not yet
 * deleted ones. A host then starts a retry.
 */
export function leftStaged(report: FlushReport): boolean {
	return (
		report.pending.uncertain +
			report.pending.deferred +
			report.acknowledged_not_deleted >
		0
	);
}

/** What the flush does with one entry after its call. */
type Fate =
	| { kind: "acknowledged"; result: keyof FlushReport["acknowledged"] }
	| { kind: "pending"; result: keyof FlushReport["pending"] }
	| { kind: "unresolved" };

/**
 * Build the capture request of one entry, in the shape of `MemoryCaptureRequestSchema` of
 * `@vaultwire/protocol`. The candidate keeps its version 1 fields without `recalled_ids` and
 * `replaces`. The adapter sends its own `recalled_ids`, `turn`, attestation and, for a
 * replacement, the observed predecessor.
 */
export function toCaptureRequest(
	entry: StagedEntry,
	epoch: string,
): MemoryCaptureRequest {
	const {
		recalled_ids: _recalled,
		replaces: _replaces,
		...candidate
	} = entry.candidate;
	const common = {
		session: entry.host_session_id,
		epoch,
		key: entry.key,
		turn: entry.turn_id,
		recalled_ids: entry.recalled_ids,
		candidate,
		attestation: entry.attestation,
	};
	return entry.intent === "replace" && entry.prior
		? { ...common, intent: "replace", prior: entry.prior }
		: { ...common, intent: "create" };
}

/**
 * Map one capture reply to the fate of its entry (spec binding rules):
 * - Delete on `created`, `replaced`, `duplicate`, `retired`, 412 `conflict`, 409 stale epoch,
 *   422 and 400 `invalid_request`, because the same payload never passes again.
 * - Move 409 `operation_expired` to the owner list.
 * - Keep 429, 507 `memory_capacity` and other refusals as deferred: the server wrote nothing.
 * - Keep timeouts, network failures, other 5xx replies,
 *   `idempotency_in_progress`, malformed replies, and an unknown result or error code of a later
 *   Worker as uncertain with the same key.
 */
export function fateOf(reply: ServiceReply): Fate {
	if (reply.kind !== "reply") return { kind: "pending", result: "uncertain" };
	if (reply.status === 200) {
		const outcome = MemoryCaptureAnswerSchema.safeParse(reply.body);
		return outcome.success
			? { kind: "acknowledged", result: outcome.data.result }
			: { kind: "pending", result: "uncertain" };
	}
	const error = MemoryErrorAnswerSchema.safeParse(reply.body);
	const code = error.success ? error.data.error : undefined;
	if (reply.status === 412 && code === "conflict")
		return { kind: "acknowledged", result: "conflict" };
	if (reply.status === 409 && code === "epoch_mismatch")
		return { kind: "acknowledged", result: "failed" };
	if (reply.status === 409 && code === "operation_expired")
		return { kind: "unresolved" };
	if (reply.status === 422) return { kind: "acknowledged", result: "failed" };
	if (reply.status === 400 && code === "invalid_request")
		return { kind: "acknowledged", result: "failed" };
	if (reply.status === 507 && code === "memory_capacity")
		return { kind: "pending", result: "deferred" };
	if (
		reply.status >= 400 &&
		reply.status < 500 &&
		reply.status !== 409 &&
		code !== undefined
	)
		return { kind: "pending", result: "deferred" };
	return { kind: "pending", result: "uncertain" };
}

/** One user line from the counts of a report, or `undefined` for no counts. */
export function reportMessage(
	report: Omit<FlushReport, "message">,
): string | undefined {
	const parts: string[] = [];
	for (const name of ["created", "replaced", "duplicate", "retired"] as const)
		if (report.acknowledged[name] > 0)
			parts.push(`${report.acknowledged[name]} ${name}`);
	const { conflict, failed } = report.acknowledged;
	if (conflict > 0)
		parts.push(`${conflict} ${conflict === 1 ? "conflict" : "conflicts"}`);
	if (failed > 0) parts.push(`${failed} failed`);
	const { uncertain, deferred } = report.pending;
	if (uncertain > 0) parts.push(`${uncertain} uncertain`);
	if (deferred > 0) parts.push(`${deferred} deferred`);
	if (report.acknowledged_not_deleted > 0)
		parts.push(
			`${report.acknowledged_not_deleted} acknowledged but still staged`,
		);
	if (report.unresolved > 0)
		parts.push(`${report.unresolved} need owner review`);
	return parts.length > 0
		? `Vaultwire memory: ${parts.join(", ")}.`
		: undefined;
}

/**
 * Replace one staged entry in place, matched by its staging ID. When `signal` aborts, the lock
 * wait stops with an error and the entry stays as it is.
 */
async function replaceEntry(
	runtime: MemoryRuntime,
	entry: StagedEntry,
	next: StagedEntry | null,
	signal: AbortSignal,
): Promise<void> {
	await updateStaged(
		runtime,
		entry.session_key,
		(entries) => ({
			entries: entries.flatMap((item) =>
				item.staging_id !== entry.staging_id ? [item] : next ? [next] : [],
			),
			result: undefined,
		}),
		signal,
	);
}

/**
 * Core work that is still running in this process: flush bodies, and the body and the notice
 * write of an automatic recall. A call returns at its deadline, and its body can then still
 * finish one local write. {@link settlePendingFlush} waits for it.
 */
const pendingFlushes = new Set<Promise<unknown>>();

/**
 * Add `work` to the pending core work until it settles, so {@link settlePendingFlush} waits for
 * it. A failure of `work` is ignored here. The caller still sees it.
 */
export function trackPendingWork(work: Promise<unknown>): void {
	pendingFlushes.add(work);
	work
		.catch(() => {})
		.finally(() => {
			pendingFlushes.delete(work);
		});
}

/**
 * Wait until the pending core work of this process settles, or until `maxMs` pass: every
 * flush, and the local state writes of an automatic recall. Returns
 * `true` when none is left, `false` at the time limit. After the deadline, every lock wait of
 * a flush stops, so the rest is at most one local write. A host wrapper calls it after it
 * gives the flush report to the host and before its process ends. It never throws.
 *
 * @param maxMs - Longest wait in milliseconds.
 */
export async function settlePendingFlush(maxMs: number): Promise<boolean> {
	if (pendingFlushes.size === 0) return true;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const limit = new Promise<false>((resolve) => {
		timer = setTimeout(() => resolve(false), Math.max(0, maxMs));
	});
	try {
		return await Promise.race([
			Promise.allSettled([...pendingFlushes]).then(() => true),
			limit,
		]);
	} finally {
		clearTimeout(timer);
	}
}

/** Counts of one flush while it runs, so the deadline can report a consistent snapshot. */
interface FlushProgress {
	/** Counts of the entries that have a final fate in this flush. */
	report: Omit<FlushReport, "message">;
	/** Entries in the staging file at the start. */
	total: number;
	/** Entries that have a final fate in this flush. */
	done: number;
	/**
	 * State of the current entry after its handshake: `sending` while the capture request is
	 * on the wire, then its fate from the reply until the local store has it. `null` between
	 * entries.
	 */
	current: { kind: "sending" } | Fate | null;
}

/**
 * Report of `progress` at this moment. The current entry counts by its state:
 * - on the wire: uncertain, because it can reach the server;
 * - acknowledged by the server: acknowledged, and also acknowledged but not deleted;
 * - `operation_expired`: unresolved, and the next flush finds it again.
 * Every other entry that the flush did not finish counts as deferred.
 */
function snapshot(progress: FlushProgress): FlushReport {
	const report: Omit<FlushReport, "message"> = {
		acknowledged: { ...progress.report.acknowledged },
		pending: { ...progress.report.pending },
		acknowledged_not_deleted: progress.report.acknowledged_not_deleted,
		unresolved: progress.report.unresolved,
	};
	const open = progress.total - progress.done;
	const current = open > 0 ? progress.current : null;
	if (current?.kind === "sending") report.pending.uncertain += 1;
	else if (current?.kind === "acknowledged") {
		report.acknowledged[current.result] += 1;
		report.acknowledged_not_deleted += 1;
	} else if (current?.kind === "unresolved") report.unresolved += 1;
	else if (current?.kind === "pending") report.pending[current.result] += 1;
	report.pending.deferred += Math.max(0, open - (current ? 1 : 0));
	return { ...report, message: reportMessage(report) };
}

/**
 * Send the staged entries of the session key of `context`, oldest first, inside `budgetMs`.
 *
 * - The budget is hard. At the deadline the flush aborts every wait (token refresh lock,
 *   refresh, handshake, capture and local store locks) and returns a snapshot at once. A local
 *   write that already started can still finish: {@link settlePendingFlush} waits for it. The entry on the wire
 *   counts as uncertain and keeps its key. The other open entries count as deferred.
 * - Each entry uses the grant of its own binding, never the binding of the current directory.
 * - An entry whose binding is gone, for example after a re-enroll, moves to the owner list as
 *   `binding_removed`, because no grant can send it.
 * - With `currentBindingOnly`, the flush sends and counts only the entries of the binding that
 *   is active in `context.cwd`. It leaves the other entries as they are. Without an active
 *   binding it sends nothing.
 * - One process at a time sends the entries of a session key, under a lock file. A second flush
 *   waits inside its budget and then reads the entries again, so it never sends one that the
 *   first flush finished.
 * - Before the first send, the entry gets its epoch and is written back, so the key, payload and
 *   preconditions stay fixed across retries. The epoch comes from the session identity, or from
 *   a handshake, which then also fixes the identity for the next prompt.
 * - The function never throws for a network, server or local store failure.
 */
export async function flushStaged(
	runtime: MemoryRuntime,
	context: SessionContext,
	options: { budgetMs?: number; currentBindingOnly?: boolean } = {},
): Promise<FlushReport> {
	const budgetMs = options.budgetMs ?? FLUSH_BUDGET_MS;
	const progress: FlushProgress = {
		report: {
			acknowledged: {
				created: 0,
				replaced: 0,
				duplicate: 0,
				retired: 0,
				conflict: 0,
				failed: 0,
			},
			pending: { uncertain: 0, deferred: 0 },
			acknowledged_not_deleted: 0,
			unresolved: 0,
		},
		total: 0,
		done: 0,
		current: null,
	};
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const expired = new Promise<FlushReport>((resolve) => {
		timer = setTimeout(() => {
			controller.abort();
			resolve(snapshot(progress));
		}, budgetMs);
	});
	const work = flushWithin(
		runtime,
		context,
		budgetMs,
		progress,
		controller.signal,
		options.currentBindingOnly === true,
	);
	trackPendingWork(work);
	try {
		return await Promise.race([
			work.then(
				() => snapshot(progress),
				() => snapshot(progress),
			),
			expired,
		]);
	} finally {
		clearTimeout(timer);
		controller.abort();
	}
}

/**
 * Epoch of the stored session identity for `entry`, or `null` when the host session of the
 * entry has no identity for the same binding and grant.
 */
async function readyEpoch(
	runtime: MemoryRuntime,
	entry: StagedEntry,
	binding: RepositoryBinding,
): Promise<string | null> {
	const state = await readSession(runtime, entry.session_key);
	return state?.host_session_id === entry.host_session_id &&
		state.identity?.binding_id === binding.binding_id &&
		state.identity.client_id === binding.client_id
		? state.identity.epoch
		: null;
}

/**
 * Wait for the flush lock of the session key, and then send its entries with
 * {@link sendStaged}. Without an entry it takes no lock. While it waits, the entries count as
 * deferred, except with `currentBindingOnly`, where they can belong to another repository.
 */
async function flushWithin(
	runtime: MemoryRuntime,
	context: SessionContext,
	budgetMs: number,
	progress: FlushProgress,
	signal: AbortSignal,
	currentBindingOnly: boolean,
): Promise<void> {
	const clock = runtime.monotonic ?? (() => performance.now());
	const deadline = clock() + budgetMs;
	const waiting = await listStaged(runtime, context.sessionKey);
	if (waiting.length === 0) return;
	if (!currentBindingOnly) progress.total = waiting.length;
	await withFileLock(
		flushLockPath(runtime, context.sessionKey),
		() =>
			sendStaged(
				runtime,
				context,
				deadline,
				progress,
				signal,
				currentBindingOnly,
			),
		{ signal, timeoutMs: budgetMs },
	);
}

/**
 * Send the staged entries under the flush lock. It records each final fate in `progress`.
 * `deadline` is a time on the runtime's monotonic clock.
 */
async function sendStaged(
	runtime: MemoryRuntime,
	context: SessionContext,
	deadline: number,
	progress: FlushProgress,
	signal: AbortSignal,
	currentBindingOnly: boolean,
): Promise<void> {
	const clock = runtime.monotonic ?? (() => performance.now());
	const { report } = progress;
	const current = currentBindingOnly
		? await activeBinding(runtime, context.cwd)
		: undefined;
	const currentId = current?.ok ? current.binding.binding_id : null;
	const staged = await listStaged(runtime, context.sessionKey);
	progress.total = staged.length;
	for (const item of staged) {
		if (signal.aborted) return;
		const binding = await findBindingById(runtime, item.binding_id);
		if (signal.aborted) return;
		if (!binding) {
			await addUnresolved(
				runtime,
				[{ entry: item, reason: "binding_removed", at: runtime.now() }],
				signal,
			);
			await replaceEntry(runtime, item, null, signal);
			report.unresolved += 1;
			progress.done += 1;
			continue;
		}
		if (currentBindingOnly && item.binding_id !== currentId) {
			progress.total -= 1;
			continue;
		}
		const token = await accessToken(runtime, binding, signal);
		if (signal.aborted) return;
		if (token === null) {
			report.pending.deferred += 1;
			progress.done += 1;
			continue;
		}
		let entry = item;
		if (entry.epoch === null)
			entry = { ...entry, epoch: await readyEpoch(runtime, entry, binding) };
		if (entry.epoch === null) {
			const shake = await handshake(runtime, {
				origin: binding.origin,
				token,
				timeoutMs: Math.floor(deadline - clock()),
				remote: binding.raw_remote,
				session: entry.host_session_id,
				signal,
			});
			if (signal.aborted) return;
			if (!shake.ok) {
				report.pending.deferred += 1;
				progress.done += 1;
				continue;
			}
			entry = { ...entry, epoch: shake.value.epoch };
			const identity = await identityOf(runtime, binding, shake.value);
			await patchSession(
				runtime,
				entry.session_key,
				entry.host_session_id,
				(current) =>
					current.identity === null &&
					current.stopped === null &&
					current.binding_id === binding.binding_id
						? { ...current, identity }
						: current,
				signal,
			);
		}
		entry = { ...entry, attempts: entry.attempts + 1 };
		await replaceEntry(runtime, item, entry, signal);
		if (signal.aborted) return;
		progress.current = { kind: "sending" };
		const reply = await capture(runtime, {
			origin: binding.origin,
			token,
			timeoutMs: Math.max(1, Math.floor(deadline - clock())),
			signal,
			request: toCaptureRequest(entry, entry.epoch ?? ""),
		});
		const fate = fateOf(reply);
		progress.current = fate;
		if (fate.kind === "acknowledged") {
			await replaceEntry(runtime, entry, null, signal);
			if (reply.kind === "reply" && reply.status === 409)
				await patchSession(
					runtime,
					entry.session_key,
					entry.host_session_id,
					(current) =>
						current.identity?.binding_id === entry.binding_id
							? { ...current, identity: null }
							: current,
					signal,
				);
			report.acknowledged[fate.result] += 1;
		} else if (fate.kind === "unresolved") {
			await addUnresolved(
				runtime,
				[{ entry, reason: "operation_expired", at: runtime.now() }],
				signal,
			);
			await replaceEntry(runtime, entry, null, signal);
			report.unresolved += 1;
		} else report.pending[fate.result] += 1;
		progress.current = null;
		progress.done += 1;
	}
}
