/**
 * Memory authority decisions that do not depend on storage or transport. They hold the
 * handshake check order and the stable display folder rule (agent-memory spec, "Authority
 * and record identity"). Infrastructure gathers the snapshot. Transport maps results to HTTP.
 * @packageDocumentation
 */
import {
	type MemoryAuthorizationContext,
	type MemoryErrorCode,
	type MemoryHandshakeRequest,
	type MemoryHandshakeResult,
	type MemoryRole,
	type MemoryScope,
	normalizeGitRemote,
} from "@vaultwire/protocol";

/** Most memory projects that the pilot admits (agent-memory spec, "Resource and release gates"). */
export const MEMORY_PILOT_MAX_PROJECTS = 2;

/**
 * Durable authority of one memory grant, read in one storage snapshot. Every field that the
 * grant does not have is `null`: a missing project, a missing alias, or an importer.
 */
export interface MemoryGrantSnapshot {
	/** Role from the consent-time enrollment. */
	role: MemoryRole;
	/** Bound project, `null` for an importer. */
	projectId: string | null;
	/** Pinned normalized remote key, `null` for an importer. */
	remoteKey: string | null;
	/** Current state of the bound project, `null` when the project row is absent. */
	projectState: "active" | "suspended" | null;
	/** State of the alias row of the pinned remote, `null` when the row is absent. */
	aliasState: "active" | "withdrawn" | null;
	/** Project that the alias of the pinned remote names now. */
	aliasProjectId: string | null;
	/** Withdrawal generation of the alias now, `null` when the row is absent. */
	aliasGeneration: number | null;
	/** Alias withdrawal generation that the enrollment saw, `null` for an importer. */
	enrollmentAliasGeneration: number | null;
}

/** Handshake decision: the bound project, or one refusal code without detail. */
export type MemoryHandshakeDecision =
	| { ok: true; projectId: string }
	| {
			ok: false;
			code: Extract<
				MemoryErrorCode,
				| "revoked"
				| "unbound"
				| "forbidden_scope"
				| "remote_invalid"
				| "binding_mismatch"
			>;
	  };

/**
 * Decide one handshake. Authority checks run before the function reads the presented remote.
 * So an unbound or revoked caller learns nothing about remotes or projects. Order:
 * 1. A revoked grant gets `revoked`.
 * 2. A grant without enrollment gets `unbound`.
 * 3. A token without `memory:recall`, or an importer, gets `forbidden_scope`.
 * 4. A project that is absent or not `active` gets `unbound`.
 * 5. A remote that does not normalize gets `remote_invalid`.
 * 6. A remote other than the pinned remote gets `binding_mismatch`. So does a pinned alias
 *    that is withdrawn, names another project, or has a withdrawal generation other than the
 *    one the enrollment saw. Another alias of the same project also fails: a changed remote
 *    fails closed until a new enrollment.
 */
export function decideMemoryHandshake(input: {
	revoked: boolean;
	grant: MemoryGrantSnapshot | null;
	tokenScopes: readonly MemoryScope[];
	remote: string;
}): MemoryHandshakeDecision {
	const { grant } = input;
	if (input.revoked) return { ok: false, code: "revoked" };
	if (grant === null) return { ok: false, code: "unbound" };
	if (!input.tokenScopes.includes("memory:recall") || grant.role === "importer")
		return { ok: false, code: "forbidden_scope" };
	if (grant.projectId === null || grant.projectState !== "active")
		return { ok: false, code: "unbound" };
	const normalized = normalizeGitRemote(input.remote);
	if (!normalized.ok) return { ok: false, code: "remote_invalid" };
	if (
		normalized.remote.key !== grant.remoteKey ||
		grant.aliasState !== "active" ||
		grant.aliasProjectId !== grant.projectId ||
		grant.aliasGeneration === null ||
		grant.aliasGeneration !== grant.enrollmentAliasGeneration
	)
		return { ok: false, code: "binding_mismatch" };
	return { ok: true, projectId: grant.projectId };
}

/**
 * Choose the stable display folder of a new project. The first choice is the original
 * `<host>/<org>/<repo>`. On a collision, the choice is the repository label plus `-` and the
 * full opaque project ID. If that label also exists, the result is `null` and enrollment
 * fails. A folder is never given to another project.
 *
 * @param display - Original-case display label of the normalized remote.
 * @param projectId - Opaque ID of the new project.
 * @param isTaken - Whether a project already uses a display folder.
 */
export function memoryDisplayPath(
	display: string,
	projectId: string,
	isTaken: (path: string) => boolean,
): string | null {
	if (!isTaken(display)) return display;
	const suffixed = `${display}-${projectId}`;
	return isTaken(suffixed) ? null : suffixed;
}

/**
 * Outcome of one handshake through the Vault: the result or one refusal code. `grant_disabled`
 * means the owner turned recall off for the grant.
 */
export type MemoryHandshakeOutcome =
	| { ok: true; result: MemoryHandshakeResult }
	| {
			ok: false;
			code:
				| Extract<MemoryHandshakeDecision, { ok: false }>["code"]
				| "grant_disabled";
	  };

/** Memory operations that the transport can call on the selected Vault. */
export interface MemoryVaultGateway {
	/**
	 * Check grant, enrollment, project and pinned remote in one storage snapshot and return the
	 * current epoch and bound project. Records the grant's last use only on success.
	 */
	memoryHandshake(
		context: MemoryAuthorizationContext,
		request: MemoryHandshakeRequest,
	): Promise<MemoryHandshakeOutcome>;
	/** Whether the Vault holds a revocation for the grant. It decides before any scope check. */
	memoryGrantRevoked(context: MemoryAuthorizationContext): Promise<boolean>;
	/**
	 * Capture kill-switch check: `true` only when the grant is not revoked and the owner did not
	 * turn its capture off. The capture path calls it before it admits a capture, and refuses with
	 * `403 grant_disabled` on `false`. It checks no scope, project or binding.
	 */
	memoryCaptureEnabled(context: MemoryAuthorizationContext): Promise<boolean>;
}
