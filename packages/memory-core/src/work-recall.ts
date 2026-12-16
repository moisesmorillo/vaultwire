/**
 * Recall during work (agent-memory spec, "Recall when needed"). When a shell command fails with
 * a new signature, the matching memory enters the context without a decision of the model. A
 * wrong memory is worse than none, so a local precision rule checks each result
 * ({@link matchesFailure}).
 * @packageDocumentation
 */
import { performance } from "node:perf_hooks";
import { activeBinding, sessionIdentity } from "@memory-core/binding";
import {
	candidateTexts,
	failureCandidates,
	failureSignature,
	matchesFailure,
} from "@memory-core/failure-signature";
import { trackPendingWork } from "@memory-core/flush";
import { formatReference } from "@memory-core/format";
import { grantToken } from "@memory-core/oauth";
import { joinQuery } from "@memory-core/query-terms";
import {
	claimDeliberate,
	type RecallOutcome,
	refusalStop,
	rememberRecalled,
	type StopReason,
	stopLine,
} from "@memory-core/recall";
import type { MemoryRuntime } from "@memory-core/runtime";
import { recall } from "@memory-core/service";
import { supportsWorkRecall } from "@memory-core/service-features";
import {
	currentSession,
	type SessionContext,
	type SessionState,
	textFingerprint,
	updateSession,
} from "@memory-core/session";
import { TRACKED_TEXT_TIMEOUT_MS } from "@memory-core/tracked-text";
import {
	claimTerms,
	claimWorkRecall,
	newTerms,
	releaseTerms,
	reserveSnippets,
} from "@memory-core/work-state";
import type { MemorySnippet } from "@vaultwire/protocol";

/** Longest wait of a failed command for its recall, in milliseconds. */
export const WORK_RECALL_DEADLINE_MS = 1_000;

/** Most snippets that the failures of one turn inject. */
const MAX_WORK_SNIPPETS = 3;

/** One failed shell command of the session. */
export interface FailedCommand extends SessionContext {
	/** Command text. It decides whether the output can name a failed test, and it stays local. */
	command: string;
	/** Command output. Only the terms of its {@link failureSignature} leave the machine. */
	output: string;
	/** Time of the host event on the runtime's monotonic clock. */
	startedAt: number;
	/**
	 * Whether the command failed, for a host whose event does not say it. It runs only for a new
	 * signature, because the read can take time. Absent: the command failed.
	 */
	failed?: () => Promise<boolean>;
	/** Command that a line about a lost grant names. Defaults to the core command. */
	enrollCommand?: string;
}

/** Result of the work before the deadline check. */
interface FailureWork {
	/**
	 * Memory of the failure, the index of the turn that can receive it, and the new terms that the
	 * recall covered.
	 */
	found?: { turn: number; snippets: MemorySnippet[]; terms: string[] };
	/** Why the service gave nothing, when the user must know it. */
	stop?: StopReason;
}

/**
 * Recall the memory that belongs to one failed command, within
 * {@link WORK_RECALL_DEADLINE_MS} of `startedAt`. Returns `{}` when there is nothing to give.
 *
 * - No request without a new signature term. A term of an answered prompt or of an earlier
 *   failure of the session is not new.
 * - The request uses the work allowance of two per turn when the Worker has one
 *   ({@link supportsWorkRecall}), and otherwise one of the two deliberate recalls of the turn.
 * - A snippet enters only when it passes {@link matchesFailure} and the session does not have it.
 * - A request without an answer before the deadline makes the terms new again. The same applies
 *   when the session state cannot take the snippets before the deadline.
 *
 * It opens no turn and it starts no session state. It never throws.
 */
export async function workRecall(
	runtime: MemoryRuntime,
	command: FailedCommand,
): Promise<Pick<RecallOutcome, "context" | "warning">> {
	const clock = runtime.monotonic ?? (() => performance.now());
	const left = command.startedAt + WORK_RECALL_DEADLINE_MS - clock();
	if (left <= 0) return {};
	const signal = AbortSignal.timeout(Math.ceil(left));
	const work = recallFailure(runtime, command, left, signal).catch(
		(): FailureWork => ({}),
	);
	trackPendingWork(work);
	const expired = new Promise<Record<string, never>>((resolve) => {
		signal.addEventListener("abort", () => resolve({}), { once: true });
	});
	const winner: FailureWork = await Promise.race([work, expired]);
	const context = winner.found
		? await deliver(runtime, command, winner.found, signal)
		: undefined;
	const warning = await stopLine(
		runtime,
		command,
		winner.stop,
		command.enrollCommand,
	);
	return { ...(context ? { context } : {}), ...(warning ? { warning } : {}) };
}

/**
 * Record the snippets of `found` in the session and return their reference block. It runs only
 * for a result before the deadline, so a late snippet never counts as seen. It leaves out a
 * snippet that the session got in the meantime, and each one over {@link MAX_WORK_SNIPPETS}.
 *
 * Each lock wait stops when `signal` aborts. Then, and after any other failure, it returns
 * `undefined` and makes the terms new again in the background. It never throws.
 */
async function deliver(
	runtime: MemoryRuntime,
	command: FailedCommand,
	found: NonNullable<FailureWork["found"]>,
	signal: AbortSignal,
): Promise<string | undefined> {
	const context: SessionContext = { ...sessionOf(command), attach: true };
	let snippets: MemorySnippet[] = [];
	/** Take the snippets that the session can still get, and add them to its state. */
	const record = async (current: SessionState) => {
		const unseen = found.snippets.filter(
			(snippet) =>
				!current.recalled_fingerprints.includes(
					textFingerprint(snippet.conclusion),
				),
		);
		const given = await reserveSnippets(
			runtime,
			context,
			found.turn,
			unseen.length,
			MAX_WORK_SNIPPETS,
			signal,
		);
		snippets = unseen.slice(0, given);
		return rememberRecalled(current, snippets);
	};
	try {
		await updateSession(runtime, context, record, signal);
	} catch {
		trackPendingWork(
			releaseTerms(runtime, context, found.terms).catch(() => {}),
		);
		return undefined;
	}
	return formatReference(snippets);
}

/**
 * Use one work recall of the open turn. Returns the index of the turn, or `undefined` when memory
 * is off, no turn is open, or the turn has no work recall left.
 */
async function claimWorkTurn(
	runtime: MemoryRuntime,
	context: SessionContext,
	bindingId: string,
): Promise<number | undefined> {
	const state = await currentSession(runtime, context);
	if (!state?.turn || state.stopped !== null || state.binding_id !== bindingId)
		return undefined;
	const { index } = state.turn;
	return (await claimWorkRecall(runtime, context, index)) ? index : undefined;
}

/**
 * Use one deliberate recall of the open turn, for a Worker without a work allowance. Returns the
 * index of the turn, or `undefined` for a refusal.
 */
async function claimSharedTurn(
	runtime: MemoryRuntime,
	context: SessionContext,
	bindingId: string,
): Promise<number | undefined> {
	const claim = await claimDeliberate(runtime, context, bindingId);
	return claim.ok ? claim.turn : undefined;
}

/** Session fields of `command`, without its output and its command text. */
function sessionOf(command: FailedCommand): SessionContext {
	const { sessionKey, hostSessionId, cwd } = command;
	return { sessionKey, hostSessionId, cwd };
}

/**
 * Body of {@link workRecall}. The output filter starts Git only for a possible new term of a
 * failed command. Every end without an answer before the deadline gives the terms back.
 */
async function recallFailure(
	runtime: MemoryRuntime,
	command: FailedCommand,
	timeoutMs: number,
	signal: AbortSignal,
): Promise<FailureWork> {
	const context: SessionContext = { ...sessionOf(command), attach: true };
	const candidates = failureCandidates(
		command.output,
		command.cwd,
		command.command,
	);
	const possible = candidateTexts(candidates);
	if ((await newTerms(runtime, context, possible)).length === 0) return {};
	const active = await activeBinding(runtime, context.cwd);
	if (!active.ok) return {};
	if (command.failed && !(await command.failed())) return {};
	const signature = await failureSignature(
		candidates,
		command.cwd,
		Math.min(TRACKED_TEXT_TIMEOUT_MS, Math.ceil(timeoutMs)),
	);
	if (signature.length === 0 || signal.aborted) return {};
	const terms = signature.map((term) => term.text);
	const fresh = await claimTerms(runtime, context, terms);
	if (fresh.length === 0) return {};
	/** Give the terms back, so a later failure can try again. */
	const giveBack = async (stop?: StopReason): Promise<FailureWork> => {
		await releaseTerms(runtime, context, fresh);
		return { stop };
	};
	try {
		const own = supportsWorkRecall(runtime, active.binding.origin);
		const turn = own
			? await claimWorkTurn(runtime, context, active.binding.binding_id)
			: await claimSharedTurn(runtime, context, active.binding.binding_id);
		if (turn === undefined) return giveBack();
		const grant = await grantToken(runtime, active.binding, signal);
		if (!grant.ok)
			return giveBack(grant.reason === "refused" ? "grant_refused" : undefined);
		const { token } = grant;
		const identity = await sessionIdentity(
			runtime,
			context,
			active.binding,
			token,
			timeoutMs,
			signal,
		);
		const query = joinQuery(terms);
		if (identity === null || query === null)
			return giveBack(refusalStop(runtime, token));
		const result = await recall(runtime, {
			origin: active.binding.origin,
			token,
			timeoutMs,
			signal,
			request: {
				query,
				session: context.hostSessionId,
				turn,
				...(own ? { kind: "work" as const } : {}),
			},
		});
		if (!result.ok) return giveBack(refusalStop(runtime, token, result));
		const snippets = result.value.snippets.filter((snippet) =>
			matchesFailure(
				`${snippet.condition}\n${snippet.conclusion}`,
				signature,
				new Set(fresh),
			),
		);
		// No wait may follow this check, because the caller drops a result after the deadline.
		if (signal.aborted) return giveBack();
		return snippets.length === 0
			? {}
			: { found: { turn, snippets, terms: fresh } };
	} catch {
		return giveBack();
	}
}
