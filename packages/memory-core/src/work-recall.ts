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
import {
	currentSession,
	type SessionContext,
	textFingerprint,
	updateSession,
} from "@memory-core/session";
import {
	claimTerms,
	newTerms,
	releaseTerms,
	reserveSnippets,
} from "@memory-core/work-state";

/** Longest wait of a failed command for its recall, in milliseconds. */
export const WORK_RECALL_DEADLINE_MS = 1_000;

/** Most snippets that the failures of one turn inject. */
const MAX_WORK_SNIPPETS = 3;

/** One failed shell command of the session. */
export interface FailedCommand extends SessionContext {
	/** Command output. Only its filtered signature terms leave the machine. */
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
	/** Reference block for the model. */
	context?: string;
	/** Why the service gave nothing, when the user must know it. */
	stop?: StopReason;
}

/**
 * Recall the memory that belongs to one failed command, within
 * {@link WORK_RECALL_DEADLINE_MS} of `startedAt`. Returns `{}` when there is nothing to give.
 *
 * - No request without a new signature term. A term of an answered prompt or of an earlier
 *   failure of the session is not new.
 * - The request uses one of the two deliberate recalls of the turn.
 * - A snippet enters only when it passes {@link matchesFailure} and the session does not have it.
 * - A request without an answer makes the terms new again.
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
	const { stop, ...outcome } = winner;
	const warning = await stopLine(runtime, command, stop, command.enrollCommand);
	return warning ? { ...outcome, warning } : outcome;
}

/** Body of {@link workRecall}. It checks `signal` before it gives a snippet. */
async function recallFailure(
	runtime: MemoryRuntime,
	command: FailedCommand,
	timeoutMs: number,
	signal: AbortSignal,
): Promise<FailureWork> {
	const context: SessionContext = {
		sessionKey: command.sessionKey,
		hostSessionId: command.hostSessionId,
		cwd: command.cwd,
		attach: true,
	};
	const signature = failureSignature(command.output, command.cwd);
	const terms = signature.map((term) => term.text);
	if ((await newTerms(runtime, context, terms)).length === 0) return {};
	const active = await activeBinding(runtime, context.cwd);
	if (!active.ok) return {};
	if (command.failed && !(await command.failed())) return {};
	const fresh = await claimTerms(runtime, context, terms);
	if (fresh.length === 0) return {};
	/** Give the terms back, so a later failure can try again. */
	const giveBack = async (stop?: StopReason): Promise<FailureWork> => {
		await releaseTerms(runtime, context, fresh);
		return { stop };
	};
	try {
		const claim = await claimDeliberate(
			runtime,
			context,
			active.binding.binding_id,
		);
		if (!claim.ok) return giveBack();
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
			request: { query, session: context.hostSessionId, turn: claim.turn },
		});
		if (!result.ok) return giveBack(refusalStop(runtime, token, result));
		if (signal.aborted) return giveBack();
		const known = new Set(
			(await currentSession(runtime, context))?.recalled_fingerprints,
		);
		const matches = result.value.snippets.filter(
			(snippet) =>
				!known.has(textFingerprint(snippet.conclusion)) &&
				matchesFailure(
					`${snippet.condition}\n${snippet.conclusion}`,
					signature,
					new Set(fresh),
				),
		);
		if (matches.length === 0 || signal.aborted) return {};
		const given = await reserveSnippets(
			runtime,
			context,
			claim.turn,
			matches.length,
			MAX_WORK_SNIPPETS,
		);
		const snippets = matches.slice(0, given);
		if (snippets.length === 0) return {};
		await updateSession(runtime, context, (current) =>
			rememberRecalled(current, snippets),
		);
		return { context: formatReference(snippets) };
	} catch {
		return giveBack();
	}
}
