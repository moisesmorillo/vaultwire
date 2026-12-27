/**
 * Owner memory administration through the owner web page and the owner console resource. The Vault checks
 * the owner subject and the observed owner revision. Transport maps outcomes to HTTP.
 * @packageDocumentation
 */
import {
	EpochSchema,
	MEMORY_RECORD_SELECTION_MAX,
	type MemoryImportSelection,
	type MemoryOwnerAction,
	type MemoryOwnerIssues,
	type MemoryOwnerState,
	MemoryProjectIdSchema,
	type MemoryRecordRef,
	MemoryRecordRefSchema,
} from "@vaultwire/protocol";
import { MEMORY_GENERAL_SCOPE } from "@worker/application/memory-notes";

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

/** One open memory conflict: the note of a refused replacement that waits for the owner. */
export interface MemoryOpenConflict {
	/** Conflict record ID, the target of `resolve_conflict`. */
	conflictId: string;
	/** Project that owns the conflict. */
	projectId: string;
	/** Vault path of the conflict note at creation, unescaped. */
	path: string;
	/** Creation time in Unix milliseconds. */
	createdAt: number;
}

/**
 * Everything that the owner memory page shows, read in one transaction, so each form of the page
 * names the owner revision of the facts next to it. The `/console` bodies are strict and released
 * plugins reject a new field, so the page-only facts stay here.
 */
export interface MemoryAdminView {
	/** Owner state with its owner revision. */
	state: MemoryOwnerState;
	/** Unexpired staging counts by project. No staged text reaches this view. */
	imports: Record<string, number>;
	/** Open issues and the semantic budget use. */
	issues: MemoryOwnerIssues;
	/** `default` while the owner never set a semantic budget. */
	budgetSource: "default" | "owner";
	/** Open conflicts of every project, newest first, at most {@link MEMORY_ADMIN_LIST_MAX}. */
	conflicts: MemoryOpenConflict[];
	/** Live files under the quarantine folder in path order. `more` is `true` past the limit. */
	quarantine: {
		/** At most {@link MEMORY_ADMIN_LIST_MAX} vault paths, unescaped. */
		paths: string[];
		/** Whether the folder holds more files than `paths`. */
		more: boolean;
	};
}

/** Counts only. The redirect never carries text from a staged row. */
export type ImportCounts = {
	published_project: number;
	published_general: number;
	duplicate: number;
	retired: number;
	discarded: number;
};

/** One staged fact. The preview adds the chosen destination and its effect at read time. */
export type ImportEntry = {
	id: string;
	kind: string;
	condition: string;
	learning: string;
	origin: string;
	client: string;
	hint: string;
	expiresAt: number;
	choice?: {
		destination: MemoryImportSelection["items"][number]["destination"];
		effect: keyof ImportCounts;
	};
};

/** One project page. A preview carries the digest of the exact selection. */
export type ImportView = {
	project: string;
	label: string;
	epoch: string;
	items: ImportEntry[];
	more: number;
	binding?: string;
};

/** Only successful reads carry text. A refusal never commits part of a batch. */
export type ImportOutcome =
	| { view: ImportView }
	| { counts: ImportCounts }
	| { code: "not_found" | "invalid" | "changed" | "suspended" | "unavailable" }
	| { code: "capacity"; limit: string };

/** One current memory record of the owner record page, unescaped. */
export interface MemoryRecordEntry {
	/** Memory ID, a UUIDv7. */
	memoryId: string;
	/** Ledger revision. A new head revision always changes it, so it names the shown text. */
	ledgerRev: number;
	/** Record kind. */
	kind: string;
	/** When the fact applies. */
	condition: string;
	/** What the agent learned. */
	learning: string;
	/** Time of the first capture in Unix milliseconds. */
	learnedAt: number;
	/** Name of the client that wrote the live revision, or its client ID without a name. */
	writer: string;
}

/** Current records of one scope, read in one transaction. */
export interface MemoryRecordsView {
	/** Project ID or `general`. */
	scope: string;
	/** Project folder or the label of general memory, unescaped. */
	label: string;
	/** Whether the owner suspended the project. */
	suspended: boolean;
	/** Vault epoch of the read. */
	epoch: string;
	/** `false` while a reconcile is open. A record can then be absent from `records`. */
	complete: boolean;
	/** Number of records that recall skips. Open issues name them. */
	suppressed: number;
	/** Current records, newest first. */
	records: MemoryRecordEntry[];
}

/** Records of one scope that the owner selected, each at its observed ledger revision. */
export interface MemoryDeletion {
	/** Project ID or `general`. */
	scope: string;
	/** Vault epoch of the page that the owner saw. */
	epoch: string;
	/** From 1 through {@link MEMORY_RECORD_SELECTION_MAX} different records. */
	items: MemoryRecordRef[];
}

/**
 * Outcome of one deletion. `changed`: the epoch or at least one record is not as the owner saw it,
 * or is already deleted. `suspended`: the project is suspended, and its records do not change.
 * Every refusal deletes nothing.
 */
export type MemoryDeletionOutcome =
	| { ok: true; deleted: number }
	| { ok: false; code: "not_found" | "suspended" | "changed" };

/**
 * Validate one untrusted selection with the protocol schemas. `null` for an unknown field form,
 * an empty or too large selection, and a record that occurs two times.
 */
export function parseMemoryDeletion(input: {
	scope: unknown;
	epoch: unknown;
	items: unknown;
}): MemoryDeletion | null {
	const general = input.scope === MEMORY_GENERAL_SCOPE;
	const project = MemoryProjectIdSchema.safeParse(input.scope);
	const epoch = EpochSchema.safeParse(input.epoch);
	const items = MemoryRecordRefSchema.array()
		.min(1)
		.max(MEMORY_RECORD_SELECTION_MAX)
		.safeParse(input.items);
	if (!(general || project.success) || !epoch.success || !items.success)
		return null;
	const ids = new Set(items.data.map((item) => item.memory_id));
	if (ids.size !== items.data.length) return null;
	return {
		scope: project.success ? project.data : MEMORY_GENERAL_SCOPE,
		epoch: epoch.data,
		items: items.data,
	};
}

/**
 * Most conflicts and most quarantine paths of one admin view. It holds every open conflict of the
 * memory root: 32 for each of two projects.
 */
export const MEMORY_ADMIN_LIST_MAX = 64;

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
