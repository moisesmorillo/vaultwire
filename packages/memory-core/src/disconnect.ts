/**
 * Explicit disconnect (agent-memory spec, "Host packages"). It removes the local grant, the
 * binding and the staged entries of one repository. It asks the server to revoke the grant and
 * reports the local and remote outcomes separately. The hooks then find no binding and do
 * nothing. Removing the host package stays a host command.
 * @packageDocumentation
 */
import { join } from "node:path";
import {
	readPrivateJson,
	withFileLock,
	writePrivateJson,
} from "@memory-core/files";
import { MEMORY_PATHS, revokeGrant } from "@memory-core/oauth";
import { resolveRepository } from "@memory-core/repository";
import type { MemoryRuntime } from "@memory-core/runtime";
import { postMemory } from "@memory-core/service";
import { removeStagedForBinding } from "@memory-core/staging";
import {
	deleteTokens,
	findBinding,
	type RepositoryBinding,
	readTokens,
	removeBinding,
} from "@memory-core/store";
import { z } from "zod";

/** Outcome of one disconnect. */
export interface DisconnectReport {
	/** `local_disconnected` when a binding existed and is now gone, else `not_bound`. */
	local: "local_disconnected" | "not_bound";
	/**
	 * `remote_revoked` when a handshake with the old token fails with `401` after the
	 * revocation request. `remote_revocation_pending` otherwise: the owner can find the grant
	 * reference in the console. `not_attempted` when no binding existed.
	 */
	remote: "remote_revoked" | "remote_revocation_pending" | "not_attempted";
	/** Staged entries that the disconnect removed. */
	removed_candidates: number;
}

/** One non-secret reference to a grant that the server may still hold. */
const PendingRevocationSchema = z
	.object({
		client_id: z.string(),
		binding_id: z.string(),
		origin: z.string(),
		scope_label: z.string(),
		at: z.number().int(),
	})
	.strict();

/** File of pending revocation references. */
const PendingFileSchema = z
	.object({ version: z.literal(1), items: z.array(PendingRevocationSchema) })
	.strict();

/** Add one pending revocation reference. It holds the client ID and no token. */
async function recordPending(
	runtime: MemoryRuntime,
	binding: RepositoryBinding,
): Promise<void> {
	const path = join(runtime.directories.state, "pending-revocations.json");
	await withFileLock(`${path}.lock`, async () => {
		const items = (await readPrivateJson(path, PendingFileSchema))?.items ?? [];
		items.push({
			client_id: binding.client_id,
			binding_id: binding.binding_id,
			origin: binding.origin,
			scope_label: binding.scope_label,
			at: runtime.now(),
		});
		await writePrivateJson(path, { version: 1, items });
	});
}

/**
 * Disconnect the repository of `cwd`. Steps: revoke the refresh token (RFC 7009), confirm with
 * one handshake that must fail with `401`, then delete the tokens, the binding and the staged
 * entries. The local steps run whatever the remote outcome is.
 * `options.timeoutMs` is the budget of each remote call, default 3,000 ms.
 */
export async function disconnect(
	runtime: MemoryRuntime,
	options: { cwd: string; timeoutMs?: number },
): Promise<DisconnectReport> {
	const timeoutMs = options.timeoutMs ?? 3_000;
	const resolution = await resolveRepository(options.cwd);
	const binding = resolution.ok
		? await findBinding(runtime, resolution.commonDir)
		: undefined;
	if (!binding)
		return {
			local: "not_bound",
			remote: "not_attempted",
			removed_candidates: 0,
		};
	const tokens = await readTokens(runtime, binding.binding_id);
	let remote: DisconnectReport["remote"] = "remote_revocation_pending";
	if (tokens) {
		await revokeGrant(
			runtime,
			binding.origin,
			tokens,
			AbortSignal.timeout(timeoutMs),
		);
		const check = await postMemory(runtime, {
			origin: binding.origin,
			path: MEMORY_PATHS.handshake,
			token: tokens.access_token,
			body: {
				remote: binding.raw_remote,
				session: `disconnect-${binding.binding_id.slice(0, 8)}`,
			},
			timeoutMs,
		});
		if (check.kind === "reply" && check.status === 401)
			remote = "remote_revoked";
	}
	await deleteTokens(runtime, binding.binding_id);
	await removeBinding(runtime, binding.binding_id);
	const removed = await removeStagedForBinding(runtime, binding.binding_id);
	if (remote === "remote_revocation_pending")
		await recordPending(runtime, binding);
	return { local: "local_disconnected", remote, removed_candidates: removed };
}
