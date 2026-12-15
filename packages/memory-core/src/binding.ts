/**
 * Binding checks that run before every network call: resolve the checkout again, find its
 * binding, refuse a changed remote, and fix the session identity with one handshake.
 * @packageDocumentation
 */

import { resolveRepository } from "@memory-core/repository";
import type { MemoryRuntime } from "@memory-core/runtime";
import { handshake } from "@memory-core/service";
import {
	currentSession,
	type SessionContext,
	type SessionIdentity,
	updateSession,
} from "@memory-core/session";
import {
	ensureConfig,
	findBinding,
	type RepositoryBinding,
} from "@memory-core/store";

/**
 * Binding of the checkout at `cwd`, or why memory stays off: a repository refusal reason,
 * `unbound` (no enrollment for this repository), or `remote_changed` (the `origin` URL is not
 * the pinned one).
 */
export type ActiveBinding =
	| { ok: true; binding: RepositoryBinding }
	| {
			ok: false;
			reason:
				| "not_a_repository"
				| "no_origin"
				| "ambiguous_remote"
				| "remote_refused"
				| "unbound"
				| "remote_changed";
	  };

/** Resolve the checkout at `cwd` and return its binding, or a refusal. */
export async function activeBinding(
	runtime: MemoryRuntime,
	cwd: string,
): Promise<ActiveBinding> {
	const resolution = await resolveRepository(cwd);
	if (!resolution.ok) return resolution;
	const binding = await findBinding(runtime, resolution.commonDir);
	if (!binding) return { ok: false, reason: "unbound" };
	if (
		binding.raw_remote !== resolution.rawRemote ||
		binding.remote_key !== resolution.remote.key
	)
		return { ok: false, reason: "remote_changed" };
	return { ok: true, binding };
}

/**
 * Build the session identity of `binding` from a successful handshake result. It creates the
 * local configuration when none exists, because the identity names the installation.
 */
export async function identityOf(
	runtime: MemoryRuntime,
	binding: RepositoryBinding,
	result: Readonly<{ project_id: string; epoch: string; scope_label: string }>,
): Promise<SessionIdentity> {
	const config = await ensureConfig(runtime);
	return {
		origin: binding.origin,
		installation_id: config.installation_id,
		binding_id: binding.binding_id,
		project_id: result.project_id,
		client_id: binding.client_id,
		epoch: result.epoch,
		scope_label: result.scope_label,
	};
}

/**
 * Return the identity of the session of `context`, and run one handshake to fix it when the
 * session has none. `token` is the access token of `binding`, or `null` when none is usable.
 * Returns `null` when the session has no identity and `token` is `null`, the handshake fails or
 * times out, or the session belongs to another binding, also when a prompt fixed that binding
 * during the handshake. A handshake result never replaces a fixed
 * identity, so a session keeps one project for its whole life.
 */
export async function sessionIdentity(
	runtime: MemoryRuntime,
	context: SessionContext,
	binding: RepositoryBinding,
	token: string | null,
	timeoutMs: number,
	signal?: AbortSignal,
): Promise<SessionIdentity | null> {
	const state = await currentSession(runtime, context);
	if (state?.stopped) return null;
	if (state?.identity)
		return state.identity.binding_id === binding.binding_id
			? state.identity
			: null;
	if (token === null || signal?.aborted) return null;
	const result = await handshake(runtime, {
		origin: binding.origin,
		token,
		timeoutMs,
		remote: binding.raw_remote,
		session: context.hostSessionId,
		signal,
	});
	if (!result.ok || signal?.aborted) return null;
	const identity = await identityOf(runtime, binding, result.value);
	const updated = await updateSession(runtime, context, (current) =>
		current.identity ||
		current.stopped ||
		(current.binding_id !== null && current.binding_id !== binding.binding_id)
			? current
			: { ...current, identity },
	);
	return updated.identity?.binding_id === binding.binding_id
		? updated.identity
		: null;
}
