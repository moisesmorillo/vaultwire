/**
 * Session preparation before the first prompt. A host calls it when a session starts, so the
 * first automatic recall finds a usable token and a fixed identity, and sends one request only.
 * @packageDocumentation
 */
import { performance } from "node:perf_hooks";
import { activeBinding, sessionIdentity } from "@memory-core/binding";
import { trackPendingWork } from "@memory-core/flush";
import { accessToken } from "@memory-core/oauth";
import type { MemoryRuntime } from "@memory-core/runtime";
import { currentSession, type SessionContext } from "@memory-core/session";

/** Default budget of one preparation, in milliseconds (owner decision, 2026-12-15). */
export const PREPARE_BUDGET_MS = 1_500;

/**
 * Result of one preparation: `ready` when the session has its identity, `unbound` when memory
 * is off for the checkout, and `unavailable` for a failure, a timeout or a session that belongs
 * to another repository.
 */
export type PrepareResult = "ready" | "unbound" | "unavailable";

/**
 * Refresh the grant token when it expires soon, and run the session handshake when the session
 * has no identity. It starts no turn, and it does not fix the project of the session: the first
 * prompt does that, and drops a prepared identity of another repository. In a checkout without
 * enrollment it writes nothing.
 *
 * The call returns within `budgetMs` and never throws. Local work that started can finish after
 * it: `settlePendingFlush` and `settlePendingRefresh` wait for it.
 */
export async function prepareSession(
	runtime: MemoryRuntime,
	context: SessionContext,
	options: { budgetMs?: number } = {},
): Promise<PrepareResult> {
	const budgetMs = Math.max(0, options.budgetMs ?? PREPARE_BUDGET_MS);
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const expired = new Promise<PrepareResult>((resolve) => {
		timer = setTimeout(() => {
			controller.abort();
			resolve("unavailable");
		}, budgetMs);
	});
	const work = prepareWithin(
		runtime,
		context,
		budgetMs,
		controller.signal,
	).catch((): PrepareResult => "unavailable");
	trackPendingWork(work);
	try {
		return await Promise.race([work, expired]);
	} finally {
		clearTimeout(timer);
		controller.abort();
	}
}

/** Body of {@link prepareSession}. It stores nothing after `signal` aborts. */
async function prepareWithin(
	runtime: MemoryRuntime,
	context: SessionContext,
	budgetMs: number,
	signal: AbortSignal,
): Promise<PrepareResult> {
	const deadline = performance.now() + budgetMs;
	const active = await activeBinding(runtime, context.cwd);
	if (!active.ok) return "unbound";
	const { binding } = active;
	const [state, token] = await Promise.all([
		currentSession(runtime, context),
		accessToken(runtime, binding, signal),
	]);
	const fixed = state?.binding_id ?? null;
	if ((fixed !== null && fixed !== binding.binding_id) || signal.aborted)
		return "unavailable";
	const identity = await sessionIdentity(
		runtime,
		context,
		binding,
		token,
		Math.max(1, Math.floor(deadline - performance.now())),
		signal,
	);
	return identity === null ? "unavailable" : "ready";
}
