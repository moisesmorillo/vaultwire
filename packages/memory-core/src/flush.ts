/**
 * Turn-end flush of staged candidates (agent-memory spec, "Candidate channel and schema" and
 * "Wire operations and revision rules"). The flush has one total time budget and never blocks
 * the host past it. It reports acknowledged results only. A queued or uncertain entry is
 * "pending", never "saved".
 * @packageDocumentation
 */
import { performance } from "node:perf_hooks";
import { accessToken } from "@memory-core/oauth";
import type { MemoryRuntime } from "@memory-core/runtime";
import { capture, handshake, type ServiceReply } from "@memory-core/service";
import { patchSession, type SessionContext } from "@memory-core/session";
import {
	addUnresolved,
	listStaged,
	type StagedEntry,
	updateStaged,
} from "@memory-core/staging";
import { findBindingById } from "@memory-core/store";
import {
	MemoryCaptureOutcomeSchema,
	type MemoryCaptureRequest,
	MemoryErrorSchema,
} from "@vaultwire/protocol";

/** Default total budget of one flush, in milliseconds (owner decision 6). */
export const FLUSH_BUDGET_MS = 1_500;

/** Counts of one flush. Only `acknowledged` counts are server results. */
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
	/** Entries that moved to the owner list, for example after `operation_expired`. */
	unresolved: number;
	/** One line for the user, or `undefined` when there was nothing to report. */
	message?: string;
}

/** What the flush does with one entry after its call. */
type Fate =
	| { kind: "acknowledged"; result: keyof FlushReport["acknowledged"] }
	| { kind: "pending"; result: keyof FlushReport["pending"] }
	| { kind: "unresolved" };

/**
 * Build the capture request of one entry. The candidate part follows the current
 * `MemoryCaptureRequestSchema` of `@vaultwire/protocol`. `fact` is the candidate `learning`
 * and `evidence` is the serialized evidence list. OAB-76.2 PR B replaces that candidate shape
 * and the adapter changes this mapping with it.
 */
export function toCaptureRequest(
	entry: StagedEntry,
	epoch: string,
): MemoryCaptureRequest {
	const common = {
		session: entry.host_session_id,
		epoch,
		key: entry.key,
		recalled_ids: entry.recalled_ids,
		candidate: {
			kind: entry.candidate.kind,
			condition: entry.candidate.condition,
			fact: entry.candidate.learning,
			evidence: JSON.stringify(entry.candidate.evidence),
			source: entry.candidate.source,
		},
	};
	return entry.intent === "replace" && entry.prior
		? { ...common, intent: "replace", prior: entry.prior }
		: { ...common, intent: "create" };
}

/**
 * Map one capture reply to the fate of its entry (spec binding rules):
 * - Delete on `created`, `replaced`, `duplicate`, `retired`, 412 `conflict`, 409 stale epoch
 *   and 422.
 * - Move 409 `operation_expired` to the owner list.
 * - Keep 429 and other refusals as deferred, and keep timeouts, network failures, 5xx,
 *   `idempotency_in_progress` and malformed replies as uncertain with the same key.
 */
export function fateOf(reply: ServiceReply): Fate {
	if (reply.kind !== "reply") return { kind: "pending", result: "uncertain" };
	if (reply.status === 200) {
		const outcome = MemoryCaptureOutcomeSchema.safeParse(reply.body);
		return outcome.success
			? { kind: "acknowledged", result: outcome.data.result }
			: { kind: "pending", result: "uncertain" };
	}
	const error = MemoryErrorSchema.safeParse(reply.body);
	const code = error.success ? error.data.error : undefined;
	if (reply.status === 412 && code === "conflict")
		return { kind: "acknowledged", result: "conflict" };
	if (reply.status === 409 && code === "epoch_mismatch")
		return { kind: "acknowledged", result: "failed" };
	if (reply.status === 409 && code === "operation_expired")
		return { kind: "unresolved" };
	if (reply.status === 422) return { kind: "acknowledged", result: "failed" };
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
function reportMessage(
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
	const pending = report.pending.uncertain + report.pending.deferred;
	if (pending > 0) parts.push(`${pending} pending`);
	if (report.unresolved > 0)
		parts.push(`${report.unresolved} need owner review`);
	return parts.length > 0
		? `Vaultwire memory: ${parts.join(", ")}.`
		: undefined;
}

/** Replace one staged entry in place, matched by its staging ID. */
async function replaceEntry(
	runtime: MemoryRuntime,
	entry: StagedEntry,
	next: StagedEntry | null,
): Promise<void> {
	await updateStaged(runtime, entry.session_key, (entries) => ({
		entries: entries.flatMap((item) =>
			item.staging_id !== entry.staging_id ? [item] : next ? [next] : [],
		),
		result: undefined,
	}));
}

/**
 * Send the staged entries of the session key of `context`, oldest first, inside `budgetMs`.
 * Each entry uses the grant of its own binding, never the binding of the current directory.
 * Before the first send, the entry gets its epoch from a handshake and is written back, so the
 * key, payload and preconditions stay fixed across retries. An entry that the budget does not
 * reach counts as deferred. The function never throws for a network or server failure.
 */
export async function flushStaged(
	runtime: MemoryRuntime,
	context: SessionContext,
	options: { budgetMs?: number } = {},
): Promise<FlushReport> {
	const clock = runtime.monotonic ?? (() => performance.now());
	const deadline = clock() + (options.budgetMs ?? FLUSH_BUDGET_MS);
	const report: Omit<FlushReport, "message"> = {
		acknowledged: {
			created: 0,
			replaced: 0,
			duplicate: 0,
			retired: 0,
			conflict: 0,
			failed: 0,
		},
		pending: { uncertain: 0, deferred: 0 },
		unresolved: 0,
	};
	for (const staged of await listStaged(runtime, context.sessionKey)) {
		const remaining = Math.floor(deadline - clock());
		const binding = await findBindingById(runtime, staged.binding_id);
		const token =
			binding && remaining > 0 ? await accessToken(runtime, binding) : null;
		if (!binding || token === null || remaining <= 0) {
			report.pending.deferred += 1;
			continue;
		}
		let entry = staged;
		if (entry.epoch === null) {
			const shake = await handshake(runtime, {
				origin: binding.origin,
				token,
				timeoutMs: Math.floor(deadline - clock()),
				remote: binding.raw_remote,
				session: entry.host_session_id,
			});
			if (!shake.ok) {
				report.pending.deferred += 1;
				continue;
			}
			entry = { ...entry, epoch: shake.value.epoch };
		}
		entry = { ...entry, attempts: entry.attempts + 1 };
		await replaceEntry(runtime, staged, entry);
		const reply = await capture(runtime, {
			origin: binding.origin,
			token,
			timeoutMs: Math.max(1, Math.floor(deadline - clock())),
			request: toCaptureRequest(entry, entry.epoch ?? ""),
		});
		const fate = fateOf(reply);
		if (fate.kind === "acknowledged") {
			report.acknowledged[fate.result] += 1;
			await replaceEntry(runtime, entry, null);
			if (reply.kind === "reply" && reply.status === 409)
				await patchSession(
					runtime,
					entry.session_key,
					entry.host_session_id,
					(current) =>
						current.identity?.binding_id === entry.binding_id
							? { ...current, identity: null }
							: current,
				);
		} else if (fate.kind === "unresolved") {
			report.unresolved += 1;
			await addUnresolved(runtime, [
				{ entry, reason: "operation_expired", at: runtime.now() },
			]);
			await replaceEntry(runtime, entry, null);
		} else report.pending[fate.result] += 1;
	}
	return { ...report, message: reportMessage(report) };
}
