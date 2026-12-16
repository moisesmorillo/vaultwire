/**
 * Automatic recall before the first model response of a user turn, and deliberate recall for
 * the memory tool (agent-memory spec, "Recall when needed"). Automatic recall has one 1,500 ms
 * deadline measured from hook start. At the deadline it aborts the request, discards any late
 * result and returns no context.
 * @packageDocumentation
 */
import { performance } from "node:perf_hooks";
import { activeBinding, sessionIdentity } from "@memory-core/binding";
import { trackPendingWork } from "@memory-core/flush";
import { formatReference } from "@memory-core/format";
import { grantRefused } from "@memory-core/grant-state";
import { wireTurnId } from "@memory-core/ids";
import { claimNotice, type NoticeKind } from "@memory-core/notices";
import { accessToken, grantToken } from "@memory-core/oauth";
import { DEFAULT_ENROLL_COMMAND } from "@memory-core/program";
import {
	extractPromptTerms,
	extractQueryTerms,
} from "@memory-core/query-terms";
import type { MemoryRuntime } from "@memory-core/runtime";
import { recall } from "@memory-core/service";
import {
	currentSession,
	hostSessionOf,
	MAX_DELIBERATE_PER_TURN,
	MAX_RECALLED_FINGERPRINTS,
	MAX_RECALLED_PER_TURN,
	type RecalledSnippet,
	type SessionContext,
	SessionNotFoundError,
	type SessionState,
	textFingerprint,
	updateSession,
} from "@memory-core/session";
import { lastTurn, storeTurn } from "@memory-core/turn-count";
import { claimTerms } from "@memory-core/work-state";
import type { MemorySnippet } from "@vaultwire/protocol";

/**
 * End-to-end deadline of automatic recall, from hook start, in milliseconds (owner decision,
 * 2026-12-15). It holds the local reads, the connection setup and the server time.
 */
export const RECALL_DEADLINE_MS = 1_500;

/**
 * Largest `budget_ms` that the adapter sends, the maximum of `MemoryRecallRequestSchema`. The
 * server refuses a larger value, so this limit stays apart from {@link RECALL_DEADLINE_MS}.
 */
export const MAX_RECALL_BUDGET_MS = 700;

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

/** Why memory gave nothing, for the notices that {@link automaticRecall} can give. */
export type StopReason = Extract<
	NoticeKind,
	"recall_limit" | "grant_refused" | "project_changed" | "remote_changed"
>;

/**
 * User line for each reason, with the enroll command of the host. The service gives one error for
 * four limits (turn, turn order, minute and session), so the text of `recall_limit` is true for
 * each of them.
 */
const STOP_LINES: Record<StopReason, (enroll: string) => string> = {
	recall_limit: () =>
		"Vaultwire memory reached one of its recall limits and gave no memory this time. Later prompts can get memory again. If they do not, start a new session.",
	grant_refused: (enroll) =>
		`Vaultwire memory is off: this repository no longer has access to the vault. To turn memory on, run \`${enroll}\` in this checkout.`,
	project_changed: () =>
		"Vaultwire memory is off in this session, because the session moved to another repository or to a new enrollment. Start a new session to use memory here.",
	remote_changed: (enroll) =>
		`Vaultwire memory is off: the origin remote of this repository changed after the enrollment. To turn memory on, run \`${enroll}\` in this checkout.`,
};

/**
 * Reason for a user line after a call with `token` that gave nothing, or `undefined` for a
 * failure that can pass. `result` is the refused recall, when there was one.
 */
export function refusalStop(
	runtime: MemoryRuntime,
	token: string,
	result?: Extract<Awaited<ReturnType<typeof recall>>, { ok: false }>,
): StopReason | undefined {
	if (result?.error?.error === "capped") return "recall_limit";
	return grantRefused(runtime, token) ? "grant_refused" : undefined;
}

/**
 * User line for `stop`, one time per host session, or `undefined`. Call it only after the
 * deadline check, so a late line stays for the next event.
 */
export async function stopLine(
	runtime: MemoryRuntime,
	context: SessionContext,
	stop: StopReason | undefined,
	enrollCommand: string = DEFAULT_ENROLL_COMMAND,
): Promise<string | undefined> {
	return stop && (await claimNotice(runtime, stop, context.hostSessionId))
		? STOP_LINES[stop](enrollCommand)
		: undefined;
}

/** Output of one automatic recall. Each field is absent when there is nothing to give. */
export interface RecallOutcome {
	/** Delimited reference block for the model. */
	context?: string;
	/** One-time notice for the user, for example how to enroll. */
	notice?: string;
	/** One-time line for the user only: memory stopped, and why. */
	warning?: string;
}

/** Outcome of the work before the deadline check, with the reason for a user line. */
interface RecallWork extends RecallOutcome {
	/** Why this prompt got no memory, when the user must know it. */
	stop?: StopReason;
}

/** Merge `snippets` into the recalled list of the turn, without duplicates, at most
 * {@link MAX_RECALLED_PER_TURN}. */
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
export function rememberRecalled(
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
 * result. The first call in an unbound repository returns a notice once per session. A stop that
 * the user can repair returns one warning per reason and session ({@link STOP_LINES}).
 */
export async function automaticRecall(
	runtime: MemoryRuntime,
	turn: RecallTurn,
): Promise<RecallOutcome> {
	const clock = runtime.monotonic ?? (() => performance.now());
	const deadline = turn.startedAt + RECALL_DEADLINE_MS;
	/** Milliseconds left until the hook deadline. Negative after it. */
	const remaining = () => deadline - clock();
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const expired = new Promise<RecallWork>((resolve) => {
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
	const work = recallWithin(runtime, turn, remaining, controller.signal).catch(
		(): RecallWork => ({}),
	);
	trackPendingWork(work);
	try {
		const winner = await Promise.race([
			work.then((outcome) => ({ outcome, inTime: true })),
			expired.then((outcome) => ({ outcome, inTime: false })),
		]);
		if (winner.inTime && winner.outcome.notice)
			trackPendingWork(markNoticeShown(runtime, turn));
		const { stop, ...outcome } = winner.outcome;
		const warning = await stopLine(runtime, turn, stop, turn.enrollCommand);
		return warning ? { ...outcome, warning } : outcome;
	} finally {
		clearTimeout(timer);
		controller.abort();
	}
}

/**
 * Record that the enroll notice reached the host. It runs only after the notice is returned
 * in time, so a late notice is never marked as shown. A failed write is ignored: the notice
 * then shows once more.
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

/**
 * `state` with the next turn open under the wire form of `turnId`, and empty turn counts. The
 * number is higher than `last`, the last one of the host session in any host process.
 */
function startTurn(
	state: SessionState,
	turnId: string,
	last: number,
): SessionState {
	return {
		...state,
		turn: {
			index: Math.max(state.turn?.index ?? 0, last) + 1,
			id: wireTurnId(turnId),
		},
		deliberate: 0,
		recalled: [],
	};
}

/**
 * Whether the host turn `turnId` is open in the stored state of `context`: `started`,
 * `other_turn` when an earlier or later turn is open, or `no_turn` when the session has none.
 */
export async function turnStarted(
	runtime: MemoryRuntime,
	context: SessionContext,
	turnId: string,
): Promise<"started" | "other_turn" | "no_turn"> {
	const turn = (await currentSession(runtime, context))?.turn ?? null;
	if (turn === null) return "no_turn";
	return turn.id === wireTurnId(turnId) ? "started" : "other_turn";
}

/**
 * Open the first turn of a session whose prompt event never came, for example because the
 * memory server was not ready. A later event of the same turn calls it, so `memory_propose` and
 * `memory_recall` work in that turn. It runs no recall. It never replaces an open turn or the
 * state of another host session, because the event can be a late one of the session before. The
 * next prompt then opens the turn. Returns whether it opened one.
 */
export async function openMissedTurn(
	runtime: MemoryRuntime,
	context: SessionContext,
	turnId: string,
): Promise<boolean> {
	if ((await turnStarted(runtime, context, turnId)) !== "no_turn") return false;
	const active = await activeBinding(runtime, context.cwd);
	if (!active.ok) return false;
	const stored = await hostSessionOf(runtime, context.sessionKey);
	const last = await lastTurn(runtime, context.hostSessionId);
	// With `attach`, the update refuses a state of another host session and changes nothing.
	const attached = { ...context, attach: stored !== undefined };
	let opened = false;
	const state = await updateSession(runtime, attached, (current) => {
		if (current.turn !== null || current.stopped !== null) return current;
		if (
			current.binding_id !== null &&
			current.binding_id !== active.binding.binding_id
		)
			return current;
		opened = true;
		const { identity } = current;
		return {
			...startTurn(current, turnId, last),
			binding_id: active.binding.binding_id,
			// A prepared identity of another repository goes away, as in a normal first turn.
			identity:
				identity?.binding_id === active.binding.binding_id ? identity : null,
		};
	}).catch((error: unknown) => {
		if (error instanceof SessionNotFoundError) return undefined;
		throw error;
	});
	if (opened && state?.turn)
		trackPendingWork(
			storeTurn(runtime, context.hostSessionId, state.turn.index),
		);
	return opened;
}

/** Body of {@link automaticRecall}. It checks `signal` before each state write. */
async function recallWithin(
	runtime: MemoryRuntime,
	turn: RecallTurn,
	remaining: () => number,
	signal: AbortSignal,
): Promise<RecallWork> {
	const [active, last] = await Promise.all([
		activeBinding(runtime, turn.cwd),
		lastTurn(runtime, turn.hostSessionId),
	]);
	const query = extractPromptTerms(turn.prompt);
	// One secret read serves the handshake and the recall. It runs with the state write.
	const reading =
		active.ok && query !== null
			? grantToken(runtime, active.binding, signal)
			: Promise.resolve(null);
	let notice: string | undefined;
	const state = await updateSession(runtime, turn, (current) => {
		const next = startTurn(current, turn.turnId, last);
		// A changed remote is no move to another repository, so the session keeps its binding. It
		// works again when the remote is the enrolled one.
		if (!active.ok && active.reason === "remote_changed") return next;
		const bindingId = active.ok ? active.binding.binding_id : null;
		// A prepared identity fixes no project. Only the first prompt does, so a prepared
		// identity of another repository goes away here.
		if (
			current.binding_id === null &&
			next.identity !== null &&
			next.identity.binding_id !== bindingId
		)
			next.identity = null;
		if (current.binding_id !== null && current.binding_id !== bindingId)
			return { ...next, stopped: "project_changed" as const };
		if (!active.ok && active.reason === "unbound" && !current.notice_shown)
			notice = enrollNotice(turn.enrollCommand ?? DEFAULT_ENROLL_COMMAND);
		return { ...next, binding_id: bindingId };
	});
	if (state.turn)
		trackPendingWork(storeTurn(runtime, turn.hostSessionId, state.turn.index));
	if (state.stopped !== null) return { stop: state.stopped };
	if (!active.ok)
		return active.reason === "remote_changed"
			? { stop: "remote_changed" }
			: notice
				? { notice }
				: {};
	const grant = await reading;
	if (query === null || grant === null || signal.aborted) return {};
	if (!grant.ok)
		return grant.reason === "refused" ? { stop: "grant_refused" } : {};
	const { token } = grant;
	const identity = await sessionIdentity(
		runtime,
		turn,
		active.binding,
		token,
		remaining() - RECALL_RETURN_RESERVE_MS,
		signal,
	);
	const budget = Math.floor(remaining() - RECALL_RETURN_RESERVE_MS);
	if (identity === null) return { stop: refusalStop(runtime, token) };
	if (budget <= 0 || signal.aborted) return {};
	const result = await recall(runtime, {
		origin: active.binding.origin,
		token,
		timeoutMs: budget + RECALL_RETURN_RESERVE_MS / 2,
		signal,
		request: {
			query,
			session: turn.hostSessionId,
			turn: state.turn?.index ?? 1,
			budget_ms: Math.min(MAX_RECALL_BUDGET_MS, budget),
		},
	});
	if (!result.ok) return { stop: refusalStop(runtime, token, result) };
	if (signal.aborted) return {};
	// A failure with a term of this prompt needs no second recall.
	await claimTerms(runtime, turn, query.split(" ")).catch(() => {});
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

/** Why a turn has no deliberate recall left to use. */
type DeliberateRefusal = Extract<
	DeliberateOutcome,
	{ status: "refused" }
>["reason"];

/**
 * Use one of the two deliberate recalls of the open turn, under the lock of the session state.
 * Returns the index of the turn, or the reason of the refusal. Recall during work also uses this
 * count when the Worker has no allowance of its own for it, because such a Worker counts both as
 * deliberate.
 */
export async function claimDeliberate(
	runtime: MemoryRuntime,
	context: SessionContext,
	bindingId: string,
): Promise<
	{ ok: true; turn: number } | { ok: false; reason: DeliberateRefusal }
> {
	let reason: DeliberateRefusal | undefined;
	const state = await updateSession(runtime, context, (current) => {
		if (current.stopped !== null || current.binding_id !== bindingId)
			reason = "memory_unavailable";
		else if (current.turn === null) reason = "no_turn";
		else if (current.deliberate >= MAX_DELIBERATE_PER_TURN)
			reason = "turn_limit";
		return reason === undefined
			? { ...current, deliberate: current.deliberate + 1 }
			: current;
	});
	return reason === undefined
		? { ok: true, turn: state.turn?.index ?? 1 }
		: { ok: false, reason };
}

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
	const claim = await claimDeliberate(
		runtime,
		context,
		active.binding.binding_id,
	);
	if (!claim.ok) return { status: "refused", reason: claim.reason };
	const timeoutMs = options.timeoutMs ?? DELIBERATE_TIMEOUT_MS;
	const signal = AbortSignal.timeout(timeoutMs);
	const token = await accessToken(runtime, active.binding, signal);
	const identity = await sessionIdentity(
		runtime,
		context,
		active.binding,
		token,
		timeoutMs,
		signal,
	);
	if (token === null || identity === null || signal.aborted)
		return { status: "refused", reason: "unavailable" };
	const result = await recall(runtime, {
		origin: active.binding.origin,
		token,
		timeoutMs,
		signal,
		request: {
			query: terms,
			session: context.hostSessionId,
			turn: claim.turn,
		},
	});
	if (!result.ok || signal.aborted)
		return { status: "refused", reason: "unavailable" };
	// The model asked for these terms, so a failure with one of them needs no second recall.
	await claimTerms(runtime, context, terms.split(" ")).catch(() => {});
	await updateSession(runtime, context, (current) =>
		rememberRecalled(current, result.value.snippets),
	);
	return {
		status: "ok",
		text: formatReference(result.value.snippets) ?? "No matching memory.",
	};
}
