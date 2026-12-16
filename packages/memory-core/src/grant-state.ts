/**
 * What one process learned about its grant tokens: the service refused a token for good, or it
 * did not accept an access token that looks valid. So a long-lived process does not send a
 * refused token at each event, and the user gets one line. The state holds digests of tokens, only in
 * memory. A new enrollment has new tokens, so it starts without any of this.
 * @packageDocumentation
 */
import { createHash } from "node:crypto";
import type { MemoryRuntime } from "@memory-core/runtime";

/** Digests of the access tokens that one runtime saw fail. */
interface GrantState {
	/**
	 * Tokens of a grant that the owner revoked, or whose refresh the service refused. The value is
	 * the end of the refusal in epoch milliseconds, or infinity.
	 */
	refused: Map<string, number>;
	/** Tokens that the service did not accept. A refresh can still give a good one. */
	stale: Set<string>;
}

/** State of each runtime of this process. */
const states = new WeakMap<MemoryRuntime, GrantState>();

/** State of `runtime`, created when it is absent. */
function stateOf(runtime: MemoryRuntime): GrantState {
	const state = states.get(runtime) ?? { refused: new Map(), stale: new Set() };
	states.set(runtime, state);
	return state;
}

/** SHA-256 of one access token, so the process keeps no token here. */
function digest(accessToken: string): string {
	return createHash("sha256").update(accessToken, "utf8").digest("hex");
}

/**
 * Record that the service refused the grant of `accessToken`. Without `forMs`, the refusal is
 * final and only a new enrollment helps. With it, the process can ask again after that time, in
 * milliseconds.
 */
export function refuseGrant(
	runtime: MemoryRuntime,
	accessToken: string,
	forMs: number = Number.POSITIVE_INFINITY,
): void {
	stateOf(runtime).refused.set(digest(accessToken), runtime.now() + forMs);
}

/** Whether a refusal of the grant of `accessToken` still holds in this process. */
export function grantRefused(
	runtime: MemoryRuntime,
	accessToken: string,
): boolean {
	const until = stateOf(runtime).refused.get(digest(accessToken));
	return until !== undefined && runtime.now() < until;
}

/** Whether the service did not accept `accessToken`, so it needs a refresh before its time. */
export function tokenStale(
	runtime: MemoryRuntime,
	accessToken: string,
): boolean {
	return stateOf(runtime).stale.has(digest(accessToken));
}

/**
 * Record a `401` reply to a request with `accessToken`. The error `revoked` ends the grant. Any
 * other `401`, for example after a clock error, marks the token for a refresh. That refresh
 * then tells whether the grant still exists.
 */
export function noteUnauthorized(
	runtime: MemoryRuntime,
	accessToken: string,
	error: string | undefined,
): void {
	if (error === "revoked") refuseGrant(runtime, accessToken);
	else stateOf(runtime).stale.add(digest(accessToken));
}
