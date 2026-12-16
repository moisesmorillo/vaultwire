/**
 * What one process learned about its grant tokens: the service refused a token for good, or it
 * did not accept an access token that looks valid. So a long-lived process does not send a
 * refused token again, and the user gets one line. The state holds digests of tokens, only in
 * memory. A new enrollment has new tokens, so it starts without any of this.
 * @packageDocumentation
 */
import { createHash } from "node:crypto";
import type { MemoryRuntime } from "@memory-core/runtime";

/** Digests of the access tokens that one runtime saw fail. */
interface GrantState {
	/** Tokens of a grant that the owner revoked, or whose refresh the service refused. */
	refused: Set<string>;
	/** Tokens that the service did not accept. A refresh can still give a good one. */
	stale: Set<string>;
}

/** State of each runtime of this process. */
const states = new WeakMap<MemoryRuntime, GrantState>();

/** State of `runtime`, created when it is absent. */
function stateOf(runtime: MemoryRuntime): GrantState {
	const state = states.get(runtime) ?? { refused: new Set(), stale: new Set() };
	states.set(runtime, state);
	return state;
}

/** SHA-256 of one access token, so the process keeps no token here. */
function digest(accessToken: string): string {
	return createHash("sha256").update(accessToken, "utf8").digest("hex");
}

/** Record that the grant of `accessToken` is gone. Only a new enrollment helps. */
export function refuseGrant(runtime: MemoryRuntime, accessToken: string): void {
	stateOf(runtime).refused.add(digest(accessToken));
}

/** Whether the service refused the grant of `accessToken` for good in this process. */
export function grantRefused(
	runtime: MemoryRuntime,
	accessToken: string,
): boolean {
	return stateOf(runtime).refused.has(digest(accessToken));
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
