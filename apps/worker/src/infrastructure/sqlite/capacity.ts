import type {
	CapacityAttentionCode,
	OperationDescriptor,
} from "@vaultwire/protocol";
import { FileOperationDenied } from "@worker/application/files";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import {
	blobRefs,
	files,
	meta,
} from "@worker/infrastructure/sqlite/schema-model";
import { eq, sql } from "drizzle-orm";

/**
 * Byte limit of one SQLite Durable Object on Workers Paid, as Cloudflare lists it. SQLite
 * refuses each write at this size, also a delete. No code path may plan to reach it.
 */
export const PLATFORM_DATABASE_LIMIT_BYTES = 10_000_000_000;

/**
 * Largest database size, in bytes of `sql.databaseSize`, that an export capture may reach: 9.5 GB.
 * A capture copies each live text whose revision was pruned into the database before the archive
 * exists, so it can add more than 1 GB in one transaction. Without this budget that copy can
 * reach the platform limit, fail with a full database, and fail again at each scheduled run.
 *
 * The room between the 9 GB limit and this budget belongs to the capture. The 0.5 GB between
 * this budget and the platform limit belongs to the small writes that continue above the limit:
 * a delete (feed row, tombstone revision, receipt), a read ticket, and retention bookkeeping.
 * The download of a complete export reads its archive from the bucket.
 */
export const EXPORT_CAPTURE_DATABASE_BUDGET_BYTES = 9_500_000_000;

/**
 * Fixed product limits. Test policies may use smaller values through construction.
 * - `databaseLimitBytes`: 9 GB of native `sql.databaseSize`. Cloudflare stops one SQLite Durable
 *   Object at 10 GB on Workers Paid. The limit refuses new content only. A delete, a read and
 *   an export download stay possible above it, and an export capture has its own budget
 *   ({@link EXPORT_CAPTURE_DATABASE_BUDGET_BYTES}).
 * - `databaseAlertBytes`: 7 GB. The summary reports `storage_high` from this value.
 * - `liveFileLimit`: live files in the vault.
 * - `historyPressureLimitBytes`: 4.5 GB of logical history payload, half of the database limit.
 *   Past it, retention prunes revisions between the 7-day floor and the 30-day age. The value is
 *   a share of the database, not a work budget: each retention batch has a fixed row count.
 * - `blobAlertBytes`: referenced R2 blob bytes that raise `blob_storage_high`.
 */
export const SQLITE_CAPACITY_LIMITS = Object.freeze({
	databaseAlertBytes: 7_000_000_000,
	databaseLimitBytes: 9_000_000_000,
	liveFileLimit: 10_000,
	historyPressureLimitBytes: 4_500_000_000,
	blobAlertBytes: 4_000_000_000,
});

/** Named capacity thresholds used by native owners and isolated policy tests. */
export type SqliteCapacityLimits = Readonly<{
	databaseAlertBytes: number;
	databaseLimitBytes: number;
	liveFileLimit: number;
	historyPressureLimitBytes: number;
	blobAlertBytes: number;
}>;

/** Canonical database row fields used by logical history payload accounting. */
type RevisionPayloadRow = Readonly<{
	path: string;
	rev: number;
	hash: string;
	size: number;
	kind: string;
	content: string | null;
	blobHash: string | null;
	deleted: number;
	origin: string;
	at: number;
}>;

/** Canonical immutable feed row fields used by logical payload accounting. */
type ChangePayloadRow = Readonly<{
	seq: number;
	op: string;
	path: string;
	rev: number;
	hash: string;
	fromPath?: string | null;
	fromRev?: number | null;
	origin: string;
	at: number;
}>;

/** Canonical receipt fields used by logical history payload accounting. */
type ReceiptPayloadRow = Readonly<{
	clientId: string;
	key: string;
	fingerprint: string;
	status: number;
	body: string;
	at: number;
}>;

/** Construct the SQLite capacity policy and optional lower test thresholds. */
export class SqliteCapacityPolicy {
	constructor(
		private readonly storage: DurableObjectStorage,
		private readonly limits: SqliteCapacityLimits = SQLITE_CAPACITY_LIMITS,
	) {}

	/** Reject new content before publication when native allocation or live files reached a limit. */
	assertCanPublish(tx: VaultTransaction, operation: OperationDescriptor): void {
		if (operation.op !== "delete") {
			const liveFiles = tx
				.select({ count: sql<number>`count(*)` })
				.from(files)
				.where(eq(files.deleted, 0))
				.all()[0]?.count;
			if ((liveFiles ?? 0) >= this.limits.liveFileLimit)
				throw new FileOperationDenied({ kind: "capacity_exceeded" });
			if (this.storage.sql.databaseSize >= this.limits.databaseLimitBytes)
				throw new FileOperationDenied({ kind: "capacity_exceeded" });
		}
	}

	/** Whether the memory projection may start: the database is below its byte limit. */
	hasMemoryRoom(): boolean {
		return this.storage.sql.databaseSize < this.limits.databaseLimitBytes;
	}

	/** Whether memory rows written in a savepoint keep the database at or below its byte limit. */
	keepsMemoryRows(): boolean {
		return this.storage.sql.databaseSize <= this.limits.databaseLimitBytes;
	}

	/** Reject non-delete publication and roll back all writes when native allocation crosses the limit. */
	assertPublishedSize(
		_tx: VaultTransaction,
		operation: OperationDescriptor,
	): void {
		if (
			operation.op !== "delete" &&
			this.storage.sql.databaseSize > this.limits.databaseLimitBytes
		)
			throw new FileOperationDenied({ kind: "capacity_exceeded" });
	}
}

/** Count UTF-8 bytes for a JSON array that carries every complete row column in schema order. */
export function logicalPayloadBytes(
	values: readonly (string | number | null)[],
): number {
	const encoded = JSON.stringify(values);
	if (encoded === undefined)
		throw new Error("Logical row payload is not encodable");
	return new TextEncoder().encode(encoded).byteLength;
}

/** Count the complete revision row in fixed column order, including null payload references. */
export function revisionLogicalPayloadBytes(row: RevisionPayloadRow): number {
	return logicalPayloadBytes([
		row.path,
		row.rev,
		row.hash,
		row.size,
		row.kind,
		row.content,
		row.blobHash,
		row.deleted,
		row.origin,
		row.at,
	]);
}

/** Count the complete receipt row in fixed column order. */
export function receiptLogicalPayloadBytes(row: ReceiptPayloadRow): number {
	return logicalPayloadBytes([
		row.clientId,
		row.key,
		row.fingerprint,
		row.status,
		row.body,
		row.at,
	]);
}

/** Count the complete change row in fixed column order, preserving null rename fields. */
export function changeLogicalPayloadBytes(row: ChangePayloadRow): number {
	return logicalPayloadBytes([
		row.seq,
		row.op,
		row.path,
		row.rev,
		row.hash,
		row.fromPath ?? null,
		row.fromRev ?? null,
		row.origin,
		row.at,
	]);
}

/** Add one publication row to its category and total metadata counters in the same transaction. */
export function addLogicalPayload(
	tx: VaultTransaction,
	category: "revisions" | "receipts" | "changes",
	bytes: number,
): void {
	if (!Number.isSafeInteger(bytes) || bytes < 0)
		throw new Error("Invalid logical payload byte count");
	const key = `history_${category}_bytes`;
	const current = readCounter(tx, key);
	const total = readCounter(tx, "history_pressure_bytes");
	if (
		!Number.isSafeInteger(current + bytes) ||
		!Number.isSafeInteger(total + bytes)
	)
		throw new Error("Unsafe logical payload byte count");
	tx.update(meta)
		.set({ value: String(current + bytes) })
		.where(eq(meta.key, key))
		.run();
	tx.update(meta)
		.set({ value: String(total + bytes) })
		.where(eq(meta.key, "history_pressure_bytes"))
		.run();
}

/** Read all summary capacity observations from a transaction and native allocation source. */
export function readCapacitySummary(
	tx: VaultTransaction,
	storage: DurableObjectStorage,
): {
	capacity: {
		database_bytes: number;
		database_limit_bytes: number;
		live_file_limit: number;
		history_pressure_bytes: number;
		referenced_blob_bytes: number;
	};
	attention: CapacityAttentionCode[];
} {
	const databaseBytes = storage.sql.databaseSize;
	const historyBytes = readCounter(tx, "history_pressure_bytes");
	const referencedBlobBytes =
		tx
			.select({ bytes: sql<number>`coalesce(sum(${blobRefs.size}), 0)` })
			.from(blobRefs)
			.all()[0]?.bytes ?? 0;
	const liveFiles =
		tx
			.select({ count: sql<number>`count(*)` })
			.from(files)
			.where(eq(files.deleted, 0))
			.all()[0]?.count ?? 0;
	const attention = capacityAttention(
		databaseBytes,
		liveFiles,
		readCounter(tx, "history_reduced") === 1,
		referencedBlobBytes,
	);
	return {
		capacity: {
			database_bytes: databaseBytes,
			database_limit_bytes: SQLITE_CAPACITY_LIMITS.databaseLimitBytes,
			live_file_limit: SQLITE_CAPACITY_LIMITS.liveFileLimit,
			history_pressure_bytes: historyBytes,
			referenced_blob_bytes: referencedBlobBytes,
		},
		attention,
	};
}

/**
 * Return stable attention codes at exact physical, live-file, and referenced-blob thresholds.
 * Each threshold is inclusive. `limits` defaults to the product limits. Tests pass smaller values.
 * The result type is the closed code set of the protocol, so a code that clients do not know
 * cannot leave the server without a protocol change.
 */
export function capacityAttention(
	databaseBytes: number,
	liveFiles: number,
	historyReduced: boolean,
	referencedBlobBytes: number,
	limits: SqliteCapacityLimits = SQLITE_CAPACITY_LIMITS,
): CapacityAttentionCode[] {
	const attention: CapacityAttentionCode[] = [];
	if (databaseBytes >= limits.databaseAlertBytes)
		attention.push("storage_high");
	if (
		databaseBytes >= limits.databaseLimitBytes ||
		liveFiles >= limits.liveFileLimit
	)
		attention.push("capacity_exceeded");
	if (historyReduced) attention.push("history_reduced");
	if (referencedBlobBytes >= limits.blobAlertBytes)
		attention.push("blob_storage_high");
	return attention;
}

/** Subtract deleted history bytes from one category and the aggregate in the same transaction. */
export function subtractLogicalPayload(
	tx: VaultTransaction,
	category: "revisions" | "receipts" | "changes",
	bytes: number,
): void {
	if (!Number.isSafeInteger(bytes) || bytes < 0)
		throw new Error("Invalid logical payload byte decrement");
	const categoryKey = `history_${category}_bytes`;
	const categoryBytes = readCounter(tx, categoryKey);
	const totalBytes = readCounter(tx, "history_pressure_bytes");
	if (categoryBytes < bytes || totalBytes < bytes)
		throw new Error("Logical history counter underflow");
	tx.update(meta)
		.set({ value: String(categoryBytes - bytes) })
		.where(eq(meta.key, categoryKey))
		.run();
	tx.update(meta)
		.set({ value: String(totalBytes - bytes) })
		.where(eq(meta.key, "history_pressure_bytes"))
		.run();
}

/** Read one canonical nonnegative counter from the transaction. */
export function readCounter(tx: VaultTransaction, key: string): number {
	const value = tx
		.select({ value: meta.value })
		.from(meta)
		.where(eq(meta.key, key))
		.all()[0]?.value;
	if (value === undefined || !/^(0|[1-9][0-9]*)$/.test(value))
		throw new Error(`Invalid vault counter: ${key}`);
	const counter = Number(value);
	if (!Number.isSafeInteger(counter))
		throw new Error(`Unsafe vault counter: ${key}`);
	return counter;
}
