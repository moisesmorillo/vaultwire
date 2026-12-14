/**
 * Automatic recall before the first model response of a user turn, and deliberate recall for
 * the memory tool (agent-memory spec, "Recall when needed"). Automatic recall has one 700 ms
 * deadline measured from hook start. At the deadline it aborts the request, discards any late
 * result and returns no context. The local turn start and the enroll notice are not network
 * work, so the deadline does not drop them.
 * @packageDocumentation
 */
import { performance } from "node:perf_hooks";
import {
	type ActiveBinding,
	activeBinding,
	sessionIdentity,
} from "@memory-core/binding";
import { trackPendingWork } from "@memory-core/flush";
import { formatReference } from "@memory-core/format";
import { wireTurnId } from "@memory-core/ids";
import { accessToken } from "@memory-core/oauth";
import { DEFAULT_ENROLL_COMMAND } from "@memory-core/program";
import { extractQueryTerms } from "@memory-core/query-terms";
import type { MemoryRuntime } from "@memory-core/runtime";
import { recall } from "@memory-core/service";
import {
	MAX_DELIBERATE_PER_TURN,
	MAX_RECALLED_FINGERPRINTS,
	MAX_RECALLED_PER_TURN,
	type RecalledSnippet,
	type SessionContext,
	type SessionState,
	textFingerprint,
	updateSession,
} from "@memory-core/session";
import type { RepositoryBinding } from "@memory-core/store";
import type { MemorySnippet } from "@vaultwire/protocol";

/** End-to-end deadline of automatic recall, from hook start, in milliseconds. */
export const RECALL_DEADLINE_MS = 700;

/** Time kept for the adapter and the transport return, in milliseconds. */
export const RECALL_RETURN_RESERVE_MS = 150;

/** Timeout of one deliberate recall, in milliseconds. */
export const DELIBERATE_TIMEOUT_MS = 3_000;

/** Notice for a session in a repository without enrollment, with the host's enroll command. */
function enrollNotice(command: string): string {
	return `Vaultwire memory is not enabled for this repository. To enable it, run \`${command}\` in this checkout.`;
}

/** Input of one automatic recall: the session, the host turn ID and the user prompt. */
export interface RecallTurn extends SessionContext {
	/**
	 * Host turn ID, for example the Claude Code `prompt_id`. The session stores its wire form
	 * (`wireTurnId`), so any host ID works.
	 */
	turnId: string;
	/** Prompt text. The adapter keeps only filtered terms and never stores the prompt. */
	prompt: string;
	/**
	 * Hook start on the runtime's monotonic clock (`runtime.monotonic`, else
	 * `performance.now`). Required, because a long-lived process has no safe default: its
	 * process start can be long past, and the deadline would then be over at once.
	 */
	startedAt: number;
	/**
	 * Command that the enroll notice tells the user to run. A host builds it with
	 * `enrollCommand`. Defaults to {@link DEFAULT_ENROLL_COMMAND}.
	 */
	enrollCommand?: string;
}

/** Output of one automatic recall. Both fields are absent when the hook injects nothing. */
export interface RecallOutcome {
	/** Delimited reference block for the model. */
	context?: string;
	/** One-time notice for the user, for example how to enroll. */
	notice?: string;
}

/** Merge `snippets` into the recalled list of the turn, without duplicates, at most nine. */
function mergeRecalled(
	current: readonly RecalledSnippet[],
	snippets: readonly MemorySnippet[],
): RecalledSnippet[] {
	const merged = [...current];
	for (const snippet of snippets) {
		if (merged.some((item) => item.memory_id === snippet.memory_id)) continue;
		if (merged.length >= MAX_RECALLED_PER_TURN) break;
		merged.push({
			memory_id: snippet.memory_id,
			etag: snippet.etag,
			condition: snippet.condition,
			conclusion: snippet.conclusion,
		});
	}
	return merged;
}

/**
 * Keep `snippets` in `state`: merge them into the recalled list of the turn, and add the
 * fingerprints of their conditions and conclusions to the session list, newest last.
 */
function rememberRecalled(
	state: SessionState,
	snippets: readonly MemorySnippet[],
): SessionState {
	const fingerprints = [...state.recalled_fingerprints];
	for (const snippet of snippets)
		for (const text of [snippet.condition, snippet.conclusion]) {
			const fingerprint = textFingerprint(text);
			if (!fingerprints.includes(fingerprint)) fingerprints.push(fingerprint);
		}
	return {
		...state,
		recalled: mergeRecalled(state.recalled, snippets),
		recalled_fingerprints: fingerprints.slice(-MAX_RECALLED_FINGERPRINTS),
	};
}

/**
 * Start the turn and run one automatic recall. Opens a new turn in the session state, checks
 * the binding and the session identity, filters the prompt to terms, and recalls with the
 * remaining budget minus the return reserve. Returns `{}` on every failure, timeout, or empty
 * result. The first call in an unbound repository returns a notice once per session.
 *
 * The deadline covers only the network phase: the handshake, the token and the recall. The
 * turn start is local (a git read and one session write, each with its own timeout), so it
 * runs to its end even after the deadline. A slow host start therefore never drops the enroll
 * notice (OAB-106). It only drops the recalled context: after the deadline no network call
 * starts.
 */
export async function automaticRecall(
	runtime: MemoryRuntime,
	turn: RecallTurn,
): Promise<RecallOutcome> {
	const clock = runtime.monotonic ?? (() => performance.now());
	const deadline = turn.startedAt + RECALL_DEADLINE_MS;
	/** Milliseconds left until the hook deadline. Negative after it. */
	const remaining = () => deadline - clock();
	const opened = await openTurn(runtime, turn).catch(() => undefined);
	if (opened === undefined) return {};
	if (opened.notice !== undefined) {
		trackPendingWork(markNoticeShown(runtime, turn));
		return { notice: opened.notice };
	}
	if (!opened.active.ok || opened.state.stopped !== null) return {};
	const binding = opened.active.binding;
	if (remaining() <= 0) return {};
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const expired = new Promise<RecallOutcome>((resolve) => {
		/**
		 * Wake at the time left on the runtime clock. The deadline belongs to that clock, not to
		 * the timer: a wake while time is left re-arms for the rest, and only a wake at or past
		 * the deadline aborts the work and resolves with no context.
		 */
		const arm = () => {
			const left = remaining();
			if (left > 0) {
				timer = setTimeout(arm, Math.max(1, Math.ceil(left)));
				return;
			}
			controller.abort();
			resolve({});
		};
		timer = setTimeout(arm, Math.max(0, remaining()));
	});
	const work = recallWithin(
		runtime,
		turn,
		binding,
		opened.state,
		remaining,
		controller.signal,
	).catch((): RecallOutcome => ({}));
	trackPendingWork(work);
	try {
		return await Promise.race([work, expired]);
	} finally {
		clearTimeout(timer);
		controller.abort();
	}
}

/**
 * Record that the enroll notice reached the host. A failed write is ignored: the notice then
 * shows once more.
 */
async function markNoticeShown(
	runtime: MemoryRuntime,
	context: SessionContext,
): Promise<void> {
	await updateSession(runtime, context, (current) => ({
		...current,
		notice_shown: true,
	}));
}

/** Result of the local turn start: the binding check, the new session state and any notice. */
interface OpenedTurn {
	/** Binding of the checkout, or why memory stays off. */
	active: ActiveBinding;
	/** Session state after the turn start. */
	state: SessionState;
	/** Enroll notice to show once, for an unbound repository. */
	notice: string | undefined;
}

/**
 * Open a new turn in the session state of `turn` and decide the enroll notice. It is local
 * work only, bounded by the git and file lock timeouts, so no recall deadline applies to it.
 * A session that moved to another binding stops.
 */
async function openTurn(
	runtime: MemoryRuntime,
	turn: RecallTurn,
): Promise<OpenedTurn> {
	const active = await activeBinding(runtime, turn.cwd);
	let notice: string | undefined;
	const state = await updateSession(runtime, turn, (current) => {
		const next = {
			...current,
			turn: {
				index: (current.turn?.index ?? 0) + 1,
				id: wireTurnId(turn.turnId),
			},
			deliberate: 0,
			recalled: [],
		};
		const bindingId = active.ok ? active.binding.binding_id : null;
		if (current.binding_id !== null && current.binding_id !== bindingId)
			return { ...next, stopped: "project_changed" as const };
		if (!active.ok && active.reason === "unbound" && !current.notice_shown)
			notice = enrollNotice(turn.enrollCommand ?? DEFAULT_ENROLL_COMMAND);
		return { ...next, binding_id: bindingId };
	});
	return { active, state, notice };
}

/**
 * Network phase of {@link automaticRecall} for an open turn of an active binding. It checks
 * `signal` before each state write.
 */
async function recallWithin(
	runtime: MemoryRuntime,
	turn: RecallTurn,
	binding: RepositoryBinding,
	state: SessionState,
	remaining: () => number,
	signal: AbortSignal,
): Promise<RecallOutcome> {
	const query = extractQueryTerms(turn.prompt);
	if (query === null) return {};
	const identity = await sessionIdentity(
		runtime,
		turn,
		binding,
		remaining() - RECALL_RETURN_RESERVE_MS,
		signal,
	);
	if (identity === null || signal.aborted) return {};
	const token = await accessToken(runtime, binding, signal);
	const budget = Math.floor(remaining() - RECALL_RETURN_RESERVE_MS);
	if (token === null || budget <= 0 || signal.aborted) return {};
	const result = await recall(runtime, {
		origin: binding.origin,
		token,
		timeoutMs: budget + RECALL_RETURN_RESERVE_MS / 2,
		signal,
		request: {
			query,
			session: turn.hostSessionId,
			turn: state.turn?.index ?? 1,
			budget_ms: Math.min(RECALL_DEADLINE_MS, budget),
		},
	});
	if (!result.ok || signal.aborted) return {};
	const snippets = result.value.snippets;
	if (snippets.length === 0) return {};
	await updateSession(runtime, turn, (current) =>
		rememberRecalled(current, snippets),
	);
	if (signal.aborted) return {};
	const context = formatReference(snippets);
	return context ? { context } : {};
}

/** Result of one deliberate recall for the model-facing tool. */
export type DeliberateOutcome =
	| { status: "ok"; text: string }
	| {
			status: "refused";
			reason:
				| "memory_unavailable"
				| "no_turn"
				| "turn_limit"
				| "no_terms"
				| "unavailable";
	  };

/**
 * Run one deliberate recall for the memory tool. Allows two per turn, filters `query` with the
 * same local rules, and keeps the recalled IDs for `memory_propose`. The token never reaches
 * the model. Returns a reference block or a short "no match" text.
 *
 * `options.timeoutMs` (default 3,000) bounds the whole call: the handshake, the token refresh
 * wait and the recall stop at the same deadline, and the call then refuses with `unavailable`.
 */
export async function deliberateRecall(
	runtime: MemoryRuntime,
	context: SessionContext,
	query: string,
	options: { timeoutMs?: number } = {},
): Promise<DeliberateOutcome> {
	const terms = extractQueryTerms(query);
	if (terms === null) return { status: "refused", reason: "no_terms" };
	const active = await activeBinding(runtime, context.cwd);
	if (!active.ok) return { status: "refused", reason: "memory_unavailable" };
	let refusal: DeliberateOutcome | undefined;
	const state = await updateSession(runtime, context, (current) => {
		if (
			current.stopped !== null ||
			current.binding_id !== active.binding.binding_id
		) {
			refusal = { status: "refused", reason: "memory_unavailable" };
			return current;
		}
		if (current.turn === null) {
			refusal = { status: "refused", reason: "no_turn" };
			return current;
		}
		if (current.deliberate >= MAX_DELIBERATE_PER_TURN) {
			refusal = { status: "refused", reason: "turn_limit" };
			return current;
		}
		return { ...current, deliberate: current.deliberate + 1 };
	});
	if (refusal) return refusal;
	const timeoutMs = options.timeoutMs ?? DELIBERATE_TIMEOUT_MS;
	const signal = AbortSignal.timeout(timeoutMs);
	const identity = await sessionIdentity(
		runtime,
		context,
		active.binding,
		timeoutMs,
		signal,
	);
	const token =
		identity && !signal.aborted
			? await accessToken(runtime, active.binding, signal)
			: null;
	if (token === null || signal.aborted)
		return { status: "refused", reason: "unavailable" };
	const result = await recall(runtime, {
		origin: active.binding.origin,
		token,
		timeoutMs,
		signal,
		request: {
			query: terms,
			session: context.hostSessionId,
			turn: state.turn?.index ?? 1,
		},
	});
	if (!result.ok || signal.aborted)
		return { status: "refused", reason: "unavailable" };
	await updateSession(runtime, context, (current) =>
		rememberRecalled(current, result.value.snippets),
	);
	return {
		status: "ok",
		text: formatReference(result.value.snippets) ?? "No matching memory.",
	};
}
