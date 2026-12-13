/**
 * Owner memory administration through the owner console resource (OAB-76.6). The Vault checks
 * the owner subject and the observed owner revision. Transport maps outcomes to HTTP.
 * @packageDocumentation
 */
import type { MemoryOwnerAction, MemoryOwnerState } from "@vaultwire/protocol";

/**
 * Outcome of one owner action in the Vault. `revokeClientId` names the OAuth client whose
 * revocation the caller must finish outside the Vault, for `revoke_grant` only.
 */
export type MemoryOwnerActionOutcome =
	| { ok: true; ownerRevision: number; revokeClientId?: string }
	| { ok: false; code: "stale_revision"; ownerRevision: number }
	| { ok: false; code: "not_found" | "in_use" };

/** Owner memory operations that the owner console can call on the selected Vault. */
export interface MemoryOwnerGateway {
	/** Owner state with its owner revision. `null` when the subject is not the owner. */
	readMemoryOwnerState(ownerSubject: string): Promise<MemoryOwnerState | null>;
	/**
	 * Apply one owner action at its expected owner revision in one transaction. A stale
	 * revision, an absent target or a busy project changes nothing.
	 */
	applyMemoryOwnerAction(
		ownerSubject: string,
		action: MemoryOwnerAction,
	): Promise<MemoryOwnerActionOutcome>;
}

/**
 * Apply one owner action and, for `revoke_grant`, finish the client revocation. The Vault
 * first records the new owner revision. `revokeClient` then revokes the OAuth client that holds
 * the grant, as the owner clients page does: Vault revocation first, then provider cleanup. So
 * the action revokes every grant of that client. A `false` from `revokeClient` maps to
 * `not_found`, because the client disappeared between the two steps.
 */
export async function applyMemoryOwnerAction(
	gateway: MemoryOwnerGateway,
	revokeClient: (clientId: string) => Promise<boolean>,
	ownerSubject: string,
	action: MemoryOwnerAction,
): Promise<MemoryOwnerActionOutcome> {
	const outcome = await gateway.applyMemoryOwnerAction(ownerSubject, action);
	if (!outcome.ok || outcome.revokeClientId === undefined) return outcome;
	if (!(await revokeClient(outcome.revokeClientId)))
		return { ok: false, code: "not_found" };
	return { ok: true, ownerRevision: outcome.ownerRevision };
}
