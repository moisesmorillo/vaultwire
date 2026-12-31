import type {
	ClientKind,
	ListClientGrantsResult,
	ListClientsResult,
} from "@vaultwire/protocol";

/** Application capability for one selected vault's durable owner registry. */
export interface ClientRegistryGateway {
	/**
	 * Persist consent generation and opaque identity before the provider issues a code.
	 * The derived name and kind replace the stored ones; a `null` kind clears it.
	 */
	beginClientConsent(
		ownerSubject: string,
		clientId: string,
		name: string,
		kind: ClientKind | null,
	): Promise<{ generation: number; consent_id: string }>;
	/** Accept only callback grants whose owner and consent generation remain current. */
	registerClientGrant(input: {
		owner_subject: string;
		client_id: string;
		grant_id: string;
		generation: number;
		consent_id: string;
	}): Promise<boolean>;
	/**
	 * Delete an owner client only after durable revocation and complete provider cleanup. With
	 * `expectedGeneration`, delete it only while it has that generation, in the same transaction.
	 */
	removeClient(
		ownerSubject: string,
		clientId: string,
		expectedGeneration?: number,
	): Promise<boolean>;
	/** Read the current generation of one client of the owner. `null` when no such client. */
	readClientGeneration(
		ownerSubject: string,
		clientId: string,
	): Promise<number | null>;
	/** Delete registrations older than 24 hours with no grants or current consent. */
	sweepStaleClients(ownerSubject: string): Promise<void>;
	/**
	 * Read a finite client page from the selected vault. `limit` is the largest count of
	 * clients. Without it the page has the fixed size of the registry.
	 */
	listClients(
		ownerSubject: string,
		cursor?: string,
		limit?: number,
	): Promise<ListClientsResult>;
	/** Read a finite grant page without exposing provider tokens. */
	listClientGrants(
		ownerSubject: string,
		clientId: string,
		cursor?: string,
	): Promise<ListClientGrantsResult>;
	/** Rename only a client owned by the verified Access subject. */
	renameClient(
		ownerSubject: string,
		clientId: string,
		name: string,
	): Promise<boolean>;
	/**
	 * Commit generation closure and durable grant denial before provider cleanup. With
	 * `expectedGeneration`, a client with another generation gives `null` and does not change.
	 */
	revokeClient(
		ownerSubject: string,
		clientId: string,
		expectedGeneration?: number,
	): Promise<{
		generation: number;
		cleanup_pending: boolean;
		grants: string[];
	} | null>;
	/** Clear the pending flag only after provider cleanup succeeds. */
	markGrantCleanupComplete(clientId: string, grantId: string): Promise<void>;
	/** Store one expiring browser and owner binding for a form action. */
	storeOwnerCsrf(input: {
		owner_subject: string;
		browser_id: string;
		state: string;
		expires_at: number;
	}): Promise<void>;
	/** Consume the matching owner form state once within its expiration. */
	consumeOwnerCsrf(input: {
		owner_subject: string;
		browser_id: string;
		state: string;
		now: number;
	}): Promise<boolean>;
}

/** Count provider KV calls and registry RPCs only; an Access-key fetch is outside this budget. */
export interface OwnerCleanupExternalCallBudget {
	/** External KV and registry RPC calls still allowed during one owner request. */
	remainingCalls: number;
}

/** Provider cleanup step that spends external KV calls from the owner request budget. */
export interface ProviderGrantCleanup {
	/** Minimum counted external calls needed to start one cleanup step, not counting durable completion. */
	minimumStepCalls: number;
	/**
	 * Run one bounded cleanup pass for a grant and return true only after full removal.
	 *
	 * The step spends calls from `budget`. It returns false when the budget ends first,
	 * and a later owner revoke runs a new pass. It may throw on a storage error.
	 */
	cleanupStep(
		grantId: string,
		ownerSubject: string,
		budget: OwnerCleanupExternalCallBudget,
	): Promise<boolean>;
}

/**
 * Persist an owner-authorized consent fence before the provider issues authorization code.
 * The registry stores the derived name and kind with the fence.
 */
export async function beginClientConsent(
	registry: ClientRegistryGateway,
	ownerSubject: string,
	clientId: string,
	name: string,
	kind: ClientKind | null,
): Promise<{ generation: number; consent_id: string }> {
	return registry.beginClientConsent(ownerSubject, clientId, name, kind);
}

/** Persist one browser-bound state through the selected vault registry. */
export async function storeOwnerCsrf(
	registry: ClientRegistryGateway,
	input: {
		owner_subject: string;
		browser_id: string;
		state: string;
		expires_at: number;
	},
): Promise<void> {
	return registry.storeOwnerCsrf(input);
}

/** Consume a browser-bound owner state at most once. */
export async function consumeOwnerCsrf(
	registry: ClientRegistryGateway,
	input: {
		owner_subject: string;
		browser_id: string;
		state: string;
		now: number;
	},
): Promise<boolean> {
	return registry.consumeOwnerCsrf(input);
}

/**
 * Remove a revoked client without deleting vault content or durable grant denials. With
 * `expectedGeneration`, the removal runs only while the client has that generation.
 */
export async function removeClient(
	registry: ClientRegistryGateway,
	ownerSubject: string,
	clientId: string,
	expectedGeneration?: number,
): Promise<boolean> {
	return registry.removeClient(ownerSubject, clientId, expectedGeneration);
}

/**
 * Tell if a client exists with a generation that is not `observed`. A conditional change that
 * did not run uses this to say why. The answer names the reason only: the condition itself is
 * in the transaction of the change.
 */
export async function clientMovedFrom(
	registry: ClientRegistryGateway,
	ownerSubject: string,
	clientId: string,
	observed: number,
): Promise<boolean> {
	const current = await registry.readClientGeneration(ownerSubject, clientId);
	return current !== null && current !== observed;
}

/**
 * Sweep stale registrations before reading a bounded owner page. `limit` is the page size that
 * the owner selected. Without it the page has the fixed size of the registry.
 */
export async function listClients(
	registry: ClientRegistryGateway,
	ownerSubject: string,
	cursor?: string,
	limit?: number,
): Promise<ListClientsResult> {
	await registry.sweepStaleClients(ownerSubject);
	return registry.listClients(ownerSubject, cursor, limit);
}

/** List one finite page of known grants without exposing provider token data. */
export async function listClientGrants(
	registry: ClientRegistryGateway,
	ownerSubject: string,
	clientId: string,
	cursor?: string,
): Promise<ListClientGrantsResult> {
	return registry.listClientGrants(ownerSubject, clientId, cursor);
}

/** Change the display name for a client owned by the verified subject. */
export async function renameClient(
	registry: ClientRegistryGateway,
	ownerSubject: string,
	clientId: string,
	name: string,
): Promise<boolean> {
	return registry.renameClient(ownerSubject, clientId, name);
}

/**
 * Commit atomic denial first, then spend the remaining external-call budget on provider cleanup.
 *
 * Each pending grant gets at most one provider pass. A grant that does not finish keeps
 * `cleanup_pending` true and logs one `console.warn` with a sanitized reason only.
 * Throws when the budget cannot cover the durable denial RPC. With `expectedGeneration`, a
 * client with another generation gives `null`, as an absent client does, and nothing changes.
 */
export async function revokeClient(
	registry: ClientRegistryGateway,
	provider: ProviderGrantCleanup,
	ownerSubject: string,
	clientId: string,
	budget: OwnerCleanupExternalCallBudget,
	expectedGeneration?: number,
): Promise<{ generation: number; cleanup_pending: boolean } | null> {
	if (budget.remainingCalls < 1)
		throw new Error("Owner cleanup external-call budget is empty");
	budget.remainingCalls -= 1;
	const durable = await registry.revokeClient(
		ownerSubject,
		clientId,
		expectedGeneration,
	);
	if (!durable) return null;
	const incomplete = await cleanupRevokedGrants(
		registry,
		provider,
		ownerSubject,
		clientId,
		durable.grants,
		budget,
	);
	return {
		generation: durable.generation,
		cleanup_pending: durable.cleanup_pending || incomplete,
	};
}

/**
 * Run one provider cleanup pass for each grant of a client that the Vault already revoked.
 * Each grant that does not finish keeps `cleanup_pending` and logs one `console.warn` with a
 * sanitized reason only. Returns `true` when any grant did not finish. Never throws, because
 * each pass turns an error into a reason.
 */
export async function cleanupRevokedGrants(
	registry: ClientRegistryGateway,
	provider: ProviderGrantCleanup,
	ownerSubject: string,
	clientId: string,
	grants: readonly string[],
	budget: OwnerCleanupExternalCallBudget,
): Promise<boolean> {
	let incomplete = false;
	for (const grantId of grants) {
		const reason = await cleanupGrant(
			registry,
			provider,
			ownerSubject,
			clientId,
			grantId,
			budget,
		);
		if (reason === null) continue;
		incomplete = true;
		console.warn("provider grant cleanup incomplete", { reason });
	}
	return incomplete;
}

/**
 * Sanitized class of one unfinished grant cleanup, safe to log.
 *
 * `exception:<Error.name>` names only the thrown error class. `budget_exhausted` means the
 * request budget ended before or during the pass. `no_progress` means the step returned
 * incomplete without spending a call. No value holds a message, key, grant ID, owner
 * subject or client ID.
 */
type GrantCleanupIncompleteReason =
	| `exception:${string}`
	| "budget_exhausted"
	| "no_progress";

/**
 * Run one provider cleanup pass for a grant and record durable completion.
 *
 * One call stays reserved during the pass for `markGrantCleanupComplete`. Returns
 * `null` after the registry records completion, otherwise the sanitized reason. Never
 * throws: a provider or registry error becomes an `exception:` reason.
 */
async function cleanupGrant(
	registry: ClientRegistryGateway,
	provider: ProviderGrantCleanup,
	ownerSubject: string,
	clientId: string,
	grantId: string,
	budget: OwnerCleanupExternalCallBudget,
): Promise<GrantCleanupIncompleteReason | null> {
	if (budget.remainingCalls < provider.minimumStepCalls + 1)
		return "budget_exhausted";
	try {
		const callsBeforeStep = budget.remainingCalls;
		budget.remainingCalls -= 1;
		let complete: boolean;
		try {
			complete = await provider.cleanupStep(grantId, ownerSubject, budget);
		} finally {
			budget.remainingCalls += 1;
		}
		if (!complete)
			return budget.remainingCalls >= callsBeforeStep
				? "no_progress"
				: "budget_exhausted";
		if (budget.remainingCalls < 1) return "budget_exhausted";
		budget.remainingCalls -= 1;
		await registry.markGrantCleanupComplete(clientId, grantId);
		return null;
	} catch (error) {
		return `exception:${errorClassName(error)}`;
	}
}

/** Return a thrown value's class name when it is a plain identifier, otherwise `unknown`. */
function errorClassName(error: unknown): string {
	if (
		error instanceof Error &&
		/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(error.name)
	)
		return error.name;
	return "unknown";
}
