/**
 * Memory authority decisions that do not depend on storage or transport. They hold the
 * handshake check order and the stable display folder rule (agent-memory spec, "Authority
 * and record identity"). Infrastructure gathers the snapshot. Transport maps results to HTTP.
 * @packageDocumentation
 */
import {
	type MemoryAuthorizationContext,
	type MemoryCaptureOutcome,
	type MemoryCaptureRequest,
	type MemoryError,
	type MemoryErrorCode,
	type MemoryHandshakeRequest,
	type MemoryHandshakeResult,
	type MemoryImportCountAnswer,
	type MemoryImportStageOutcome,
	type MemoryImportStageRequest,
	type MemoryRecallRequest,
	type MemoryRecallResult,
	type MemoryRole,
	type MemoryScope,
	normalizeGitRemote,
} from "@vaultwire/protocol";

/** Most memory projects under the memory root (agent-memory spec, "Resource and release gates"). */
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
	if (normalized.remote.key !== grant.remoteKey || !hasPinnedAlias(grant))
		return { ok: false, code: "binding_mismatch" };
	return { ok: true, projectId: grant.projectId };
}

/**
 * Whether the pinned alias of a grant still binds its project: the alias is `active`, names the
 * enrolled project, and has the withdrawal generation that the enrollment saw.
 */
function hasPinnedAlias(grant: MemoryGrantSnapshot): boolean {
	return (
		grant.aliasState === "active" &&
		grant.aliasProjectId === grant.projectId &&
		grant.aliasGeneration !== null &&
		grant.aliasGeneration === grant.enrollmentAliasGeneration
	);
}

/** Capture authority decision: the bound project, or one refusal code without detail. */
export type MemoryCaptureAuthority =
	| { ok: true; projectId: string }
	| {
			ok: false;
			code: Extract<
				MemoryErrorCode,
				| "revoked"
				| "unbound"
				| "forbidden_scope"
				| "grant_disabled"
				| "binding_mismatch"
			>;
	  };

/**
 * Decide the authority of one capture. The capture request carries no remote, so the pinned
 * alias of the enrollment decides the binding. Order:
 * 1. A revoked grant gets `revoked`. A grant without enrollment gets `unbound`.
 * 2. A token without `memory:capture`, or an enrollment role other than `adapter`, gets
 *    `forbidden_scope`.
 * 3. A grant whose capture the owner turned off gets `grant_disabled`.
 * 4. A project that is absent or not `active` gets `unbound`.
 * 5. A pinned alias that is withdrawn, moved or of another generation gets `binding_mismatch`.
 */
export function decideMemoryCaptureAuthority(input: {
	revoked: boolean;
	grant: MemoryGrantSnapshot | null;
	tokenScopes: readonly MemoryScope[];
	captureEnabled: boolean;
}): MemoryCaptureAuthority {
	const { grant } = input;
	if (input.revoked) return { ok: false, code: "revoked" };
	if (grant === null) return { ok: false, code: "unbound" };
	if (!input.tokenScopes.includes("memory:capture") || grant.role !== "adapter")
		return { ok: false, code: "forbidden_scope" };
	if (!input.captureEnabled) return { ok: false, code: "grant_disabled" };
	if (grant.projectId === null || grant.projectState !== "active")
		return { ok: false, code: "unbound" };
	if (!hasPinnedAlias(grant)) return { ok: false, code: "binding_mismatch" };
	return { ok: true, projectId: grant.projectId };
}

/** Recall authority decision: the bound project, or one refusal code without detail. */
export type MemoryRecallAuthority = MemoryCaptureAuthority;

/**
 * Decide the authority of one recall. The recall request carries no remote, so the pinned
 * alias of the enrollment decides the binding, as for capture. Order:
 * 1. A revoked grant gets `revoked`. A grant without enrollment gets `unbound`.
 * 2. A token without `memory:recall`, or an importer enrollment, gets `forbidden_scope`.
 * 3. A grant whose recall the owner turned off gets `grant_disabled`.
 * 4. A project that is absent or not `active` gets `unbound`.
 * 5. A pinned alias that is withdrawn, moved or of another generation gets `binding_mismatch`.
 */
export function decideMemoryRecallAuthority(input: {
	revoked: boolean;
	grant: MemoryGrantSnapshot | null;
	tokenScopes: readonly MemoryScope[];
	recallEnabled: boolean;
}): MemoryRecallAuthority {
	const { grant } = input;
	if (input.revoked) return { ok: false, code: "revoked" };
	if (grant === null) return { ok: false, code: "unbound" };
	if (!input.tokenScopes.includes("memory:recall") || grant.role === "importer")
		return { ok: false, code: "forbidden_scope" };
	if (!input.recallEnabled) return { ok: false, code: "grant_disabled" };
	if (grant.projectId === null || grant.projectState !== "active")
		return { ok: false, code: "unbound" };
	if (!hasPinnedAlias(grant)) return { ok: false, code: "binding_mismatch" };
	return { ok: true, projectId: grant.projectId };
}

/** HTTP status and fixed safe message of each memory refusal. Messages carry no detail. */
export const MEMORY_FAILURES: Readonly<
	Record<MemoryErrorCode, { status: number; message: string }>
> = {
	revoked: { status: 401, message: "The grant is revoked." },
	not_implemented: {
		status: 501,
		message: "This memory operation is not available yet.",
	},
	unbound: { status: 403, message: "No active memory binding." },
	binding_mismatch: {
		status: 403,
		message: "The repository does not match the binding.",
	},
	remote_invalid: { status: 422, message: "The remote is not supported." },
	forbidden_scope: {
		status: 403,
		message: "The grant does not allow this operation.",
	},
	grant_disabled: {
		status: 403,
		message: "The owner turned this memory operation off for the grant.",
	},
	invalid_request: { status: 400, message: "Invalid request." },
	invalid_candidate: {
		status: 422,
		message: "The candidate does not pass the memory checks.",
	},
	epoch_mismatch: {
		status: 409,
		message: "The vault epoch changed. Refresh the context.",
	},
	operation_expired: {
		status: 409,
		message: "The operation key is outside its window.",
	},
	idempotency_mismatch: {
		status: 422,
		message: "The operation key belongs to another request.",
	},
	idempotency_in_progress: {
		status: 409,
		message: "The operation is in progress.",
	},
	capped: { status: 429, message: "The memory limit is reached." },
	conflict_capacity: {
		status: 429,
		message: "The project has no free conflict slot.",
	},
	admission_limited: {
		status: 429,
		message: "No memory admission slot is free.",
	},
	memory_capacity: {
		status: 507,
		message: "The memory capacity is reached.",
	},
	memory_disabled: { status: 404, message: "Memory is not enabled." },
	memory_unavailable: {
		status: 503,
		message: "Memory is out of step with the vault. Try again later.",
	},
};

/**
 * One memory reply: the HTTP status and the JSON body. A capture stores it as its receipt and
 * returns it again on replay.
 */
export type MemoryReply<Outcome = MemoryCaptureOutcome> = {
	status: number;
	body: Outcome | MemoryError;
};

/**
 * One recall reply: the HTTP status and the JSON body, a recall result or a refusal. A recall
 * stores no receipt, so a retry is a new recall.
 */
export type MemoryRecallReply = {
	status: number;
	body: MemoryRecallResult | MemoryError;
};

/**
 * The reply of one refusal: its fixed status and message, and `retry_after` in seconds when the
 * caller can retry after a known time.
 */
export function memoryFailureReply(
	code: MemoryErrorCode,
	retryAfter?: number,
): { status: number; body: MemoryError } {
	const failure = MEMORY_FAILURES[code];
	return {
		status: failure.status,
		body: {
			error: code,
			message: failure.message,
			...(retryAfter === undefined ? {} : { retry_after: retryAfter }),
		},
	};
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
	/**
	 * Run one capture in one Vault transaction: authority, receipt replay, key window, epoch,
	 * content checks, admission and the transition table. Returns the reply to send. Throws when
	 * the write fails, for example a projection error, after the transaction rolled back.
	 */
	memoryCapture(
		context: MemoryAuthorizationContext,
		request: MemoryCaptureRequest,
	): Promise<MemoryReply>;
	/** Count unexpired items under the same project authority as staging. */
	memoryImportCount(
		context: MemoryAuthorizationContext,
	): Promise<MemoryReply<MemoryImportCountAnswer>>;
	/** Stage a project fact for owner review without a capture receipt or note. */
	memoryImportStage(
		context: MemoryAuthorizationContext,
		request: MemoryImportStageRequest,
	): Promise<MemoryReply<MemoryImportStageOutcome>>;
	/**
	 * Run one recall of `POST /memory/v1/recall` in one Vault transaction: authority, the owner
	 * recall switch, the memory flag, admission and counts, then the literal search. A request
	 * with `budget_ms` counts as automatic, one without it as deliberate.
	 */
	memoryRecall(
		context: MemoryAuthorizationContext,
		request: MemoryRecallRequest,
	): Promise<MemoryRecallReply>;
	/**
	 * Run one `memory_recall` call of the memory MCP endpoint. It counts as deliberate in the
	 * session of the grant and the current UTC hour, without per-turn limits.
	 */
	memoryRecallForMcp(
		context: MemoryAuthorizationContext,
		query: string,
	): Promise<MemoryRecallReply>;
}
