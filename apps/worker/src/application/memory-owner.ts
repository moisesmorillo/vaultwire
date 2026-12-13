/**
 * Owner memory administration through the owner console resource (OAB-76.6). The Vault checks
 * the owner subject and the observed owner revision. Transport maps outcomes to HTTP.
 * @packageDocumentation
 */
import type {
	MemoryOwnerAction,
	MemoryOwnerIssues,
	MemoryOwnerState,
} from "@vaultwire/protocol";

/**
 * Durable revocation that one `revoke_client` action committed in the Vault: the revoked OAuth
 * client and the grant IDs (at most one cleanup batch) that wait for provider cleanup.
 */
export interface MemoryClientRevocation {
	/** OAuth client that the Vault revoked. */
	clientId: string;
	/** Grants of that client that still need provider cleanup, in one bounded batch. */
	grants: string[];
}

/**
 * Outcome of one owner action in the Vault. `revocation` is present for `revoke_client` only.
 * The Vault already committed that revocation with the new owner revision.
 */
export type MemoryOwnerActionOutcome =
	| {
			ok: true;
			ownerRevision: number;
			revocation?: MemoryClientRevocation;
	  }
	| { ok: false; code: "stale_revision"; ownerRevision: number }
	| { ok: false; code: "not_found" | "in_use" };

/** Owner memory operations that the owner console can call on the selected Vault. */
export interface MemoryOwnerGateway {
	/** Owner state with its owner revision. `null` when the subject is not the owner. */
	readMemoryOwnerState(ownerSubject: string): Promise<MemoryOwnerState | null>;
	/**
	 * Open memory issues and the semantic budget use. `null` when the subject is not the owner.
	 * It carries no owner revision, because an issue is not an owner change.
	 */
	readMemoryOwnerIssues(
		ownerSubject: string,
	): Promise<MemoryOwnerIssues | null>;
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
 * Apply one owner action. For `revoke_client`, the Vault revokes the client and moves the owner
 * revision in one transaction. `cleanupRevokedGrants` then runs the provider cleanup of the
 * returned grants. The durable revocation is the authority, so a cleanup failure does not
 * change the outcome: the grants keep `cleanup_pending`, and the owner clients page can run
 * the cleanup again. This function never reports a failure after the revision moved.
 */
export async function applyMemoryOwnerAction(
	gateway: MemoryOwnerGateway,
	cleanupRevokedGrants: (revocation: MemoryClientRevocation) => Promise<void>,
	ownerSubject: string,
	action: MemoryOwnerAction,
): Promise<MemoryOwnerActionOutcome> {
	const outcome = await gateway.applyMemoryOwnerAction(ownerSubject, action);
	if (!outcome.ok || outcome.revocation === undefined) return outcome;
	try {
		await cleanupRevokedGrants(outcome.revocation);
	} catch {
		console.warn("owner console provider cleanup incomplete");
	}
	return { ok: true, ownerRevision: outcome.ownerRevision };
}
