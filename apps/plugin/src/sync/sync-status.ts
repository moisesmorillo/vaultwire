import type { DeviceAttention } from "@plugin/sync/attention";
import {
	getAttentionKey,
	isInformationalAttention,
} from "@plugin/sync/attention";
import type { DeviceJournalFailureStage } from "@plugin/sync/device-journal";
import type { DeleteResponseDiagnostic } from "@plugin/sync/remote-text";
import {
	type CoexistenceConfirmation,
	type DeviceState,
	FileHttpErrorSchema,
	type VaultReadResult,
} from "@vaultwire/protocol";

/** Confirmed feed boundary; null means no validated observation exists. */
export interface RemoteHeadObservation {
	epoch: string;
	head_seq: number;
}

/** Safe network or HTTP metadata shown for one failed sync cycle. */
export interface SyncFailureDiagnostic {
	/** Bounded transport class without status numbers or error messages. */
	transportClass: "4xx" | "5xx" | "network" | "other";
	/** Canonical protocol code, or null when no validated code exists. */
	code: FileHttpFailureCode | null;
	/** Canonical decimal delay in seconds, or null when unavailable. */
	retryAfterSeconds: string | null;
}

/** Canonical HTTP failure codes derived from the protocol schema. */
type FileHttpFailureCode = ReturnType<typeof FileHttpErrorSchema.parse>;

/** Inputs that distinguish durable authority from lifecycle and presentation state. */
export interface SyncStatusInput {
	/** Validated journal snapshot that carries local revision and operation authority. */
	state: DeviceState;
	/** Current authorization state, separate from synchronization health. */
	session: "disconnected" | "connecting" | "connected" | "reconnect";
	/** Last successfully validated remote feed head, or null when none exists. */
	head: RemoteHeadObservation | null;
	/** True only when local journal state passes its persistence and payload checks. */
	persisted: boolean;
	/** Fixed non-secret stage for the current blocking journal failure, if any. */
	storageFailureStage?: DeviceJournalFailureStage | null;
	/** Safe metadata from the latest DELETE response, or null before one. */
	deleteResponseDiagnostic?: DeleteResponseDiagnostic | null;
	/** True while a serialized cycle or event owns synchronization work. */
	active: boolean;
	/** Safe recent cycle failure; it blocks settled until a later complete cycle. */
	failure?: SyncFailureDiagnostic | null;
	/** UTC time of the most recent failed cycle in this plugin session. */
	lastFailureAt?: string | null;
	/** UTC time of the most recent complete successful cycle in this plugin session. */
	lastSuccessAt?: string | null;
	/** True when the user paused effects while queued local intent remains durable. */
	paused: boolean;
	/** True only after a validated revocation response fenced the current session. */
	revoked: boolean;
	/** Current saved owner setting, which defaults to false for old settings documents. */
	coexistenceEnabled?: boolean;
}

/**
 * Server use and limits of one validated vault summary. The server owns each limit, and a later
 * server can report other values, so no consumer may assume a fixed one.
 */
export interface SyncCapacity {
	/** Bytes of the server database, which holds the notes and their history. */
	used: number;
	/** Largest database size in bytes that the server accepts. Always positive. */
	limit: number;
	/** Bytes of the attachments that a file or a kept revision references. It has no limit here. */
	attachmentBytes: number;
	/** Largest count of live files that the server accepts. Always positive. */
	fileLimit: number;
}

/** Plain-language vault state and safe path-specific attention for the status view. */
export interface SyncStatusProjection {
	/** Projected user state after applying authorization, persistence, and work precedence. */
	state:
		| "disconnected"
		| "syncing"
		| "settled"
		| "pending"
		| "attention"
		| "revoked"
		| "paused"
		| "backup failed";
	/** Durable per-path reasons with stable journal identity for safe actions. */
	attention: Array<
		Pick<DeviceAttention, "path" | "reason"> & {
			key: string;
			informational: boolean;
			action: "open";
		}
	>;
	/** Durable destructive events awaiting an owner decision. */
	coexistenceConfirmations: Array<
		CoexistenceConfirmation & { unavailable: boolean; stale: boolean }
	>;
	/** Paths protected by current iCloud placeholder metadata. */
	unavailablePaths: string[];
	/** True while the saved owner setting requires the coexistence risk notice. */
	coexistenceEnabled: boolean;
	/** Paths with unresolved persisted operations, unique in journal order. */
	pendingPaths: string[];
	/** Capacity facts of the latest validated server summary, or unknown before one. */
	capacity: "unknown" | SyncCapacity;
	/** True when journal persistence or payload integrity cannot be verified. */
	storageFailure: boolean;
	/** Fixed non-secret journal failure stage, or null when no stage is recorded. */
	storageFailureStage: DeviceJournalFailureStage | null;
	/** Safe metadata from the latest DELETE response, or null before one. */
	deleteResponseDiagnostic: DeleteResponseDiagnostic | null;
	/** Safe latest synchronization failure; it cannot establish settled state. */
	failure: SyncFailureDiagnostic | null;
	/** UTC time of the latest failed cycle in this plugin session. */
	lastFailureAt: string | null;
	/** UTC time of the latest complete successful cycle in this plugin session. */
	lastSuccessAt: string | null;
	/** Live-file and tombstone counts from the latest validated server summary. */
	counts: { live: number; deleted: number } | null;
	/** Capacity warning codes from the latest validated server summary. */
	capacityWarnings: string[];
}

/** Projects state from verified journal data and a validated feed observation only. */
export function projectSyncStatus(
	input: SyncStatusInput,
	remoteSummary: VaultReadResult | null = null,
): SyncStatusProjection {
	const { state } = input;
	let status: SyncStatusProjection["state"];
	if (input.revoked) status = "revoked";
	else if (input.paused) status = "paused";
	else if (input.session !== "connected") status = "disconnected";
	else if (!input.persisted || state.attention.length > 0) status = "attention";
	else if (input.active) status = "syncing";
	else if (input.failure) status = "pending";
	else if (
		state.pending_ops.length === 0 &&
		state.pending_apply.length === 0 &&
		state.coexistence_confirmations.length === 0 &&
		state.reconciliation === null &&
		input.head !== null &&
		input.head.epoch === state.epoch &&
		state.cursor === input.head.head_seq
	)
		status = "settled";
	else if (
		state.pending_ops.length > 0 ||
		state.pending_apply.length > 0 ||
		state.coexistence_confirmations.length > 0 ||
		input.head !== null
	)
		status = "pending";
	else status = "pending";
	return {
		state: status,
		attention: state.attention.map((item) => ({
			key: getAttentionKey(item),
			path: item.path,
			reason: item.reason,
			informational: isInformationalAttention(item),
			action: "open",
		})),
		coexistenceConfirmations: state.coexistence_confirmations.map((item) => ({
			...item,
			unavailable: state.unavailable_paths.includes(item.path),
			stale:
				item.stale_reason !== undefined ||
				state.stale_base_paths.includes(item.path) ||
				item.observed_base === null ||
				item.observed_epoch !== state.epoch ||
				!sameObservedBase(state.base[item.path], item.observed_base),
		})),
		coexistenceEnabled: input.coexistenceEnabled ?? false,
		unavailablePaths: [...state.unavailable_paths],
		pendingPaths: [
			...new Set(state.pending_ops.map((operation) => operation.path)),
		],
		capacity: remoteSummary
			? {
					used: remoteSummary.capacity.database_bytes,
					limit: remoteSummary.capacity.database_limit_bytes,
					attachmentBytes: remoteSummary.capacity.referenced_blob_bytes,
					fileLimit: remoteSummary.capacity.live_file_limit,
				}
			: "unknown",
		storageFailure: !input.persisted,
		storageFailureStage: input.storageFailureStage ?? null,
		deleteResponseDiagnostic: input.deleteResponseDiagnostic ?? null,
		failure: sanitizeFailure(input.failure ?? null),
		lastFailureAt: input.lastFailureAt ?? null,
		lastSuccessAt: input.lastSuccessAt ?? null,
		counts: remoteSummary ? remoteSummary.counts : null,
		capacityWarnings: remoteSummary ? [...remoteSummary.attention] : [],
	};
}

/** Drops invalid diagnostic fields rather than exposing unchecked error metadata. */
function sanitizeFailure(
	failure: SyncFailureDiagnostic | null,
): SyncFailureDiagnostic | null {
	if (!failure) return null;
	const transportClass =
		failure.transportClass === "4xx" ||
		failure.transportClass === "5xx" ||
		failure.transportClass === "network"
			? failure.transportClass
			: "other";
	const parsedCode = FileHttpErrorSchema.safeParse(failure.code);
	const retryAfterSeconds =
		typeof failure.retryAfterSeconds === "string" &&
		/^(?:[1-9]|[1-9][0-9]|[12][0-9]{2}|300)$/.test(failure.retryAfterSeconds)
			? failure.retryAfterSeconds
			: null;
	return {
		transportClass,
		code: parsedCode.success ? parsedCode.data : null,
		retryAfterSeconds,
	};
}

/** Checks that the saved observation still names the current base revision. */
function sameObservedBase(
	current: DeviceState["base"][string] | undefined,
	observed: CoexistenceConfirmation["observed_base"],
): boolean {
	if (!current || !observed) return current === observed;
	return (
		current.deleted === observed.deleted &&
		current.rev === observed.rev &&
		(current.deleted || (!observed.deleted && current.hash === observed.hash))
	);
}
