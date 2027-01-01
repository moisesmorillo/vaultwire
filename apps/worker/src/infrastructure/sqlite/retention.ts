import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import {
	changeLogicalPayloadBytes,
	readCounter,
	receiptLogicalPayloadBytes,
	revisionLogicalPayloadBytes,
	SQLITE_CAPACITY_LIMITS,
	subtractLogicalPayload,
} from "@worker/infrastructure/sqlite/capacity";
import { recordPrunedChange } from "@worker/infrastructure/sqlite/change-identity";
import {
	changes,
	exportPins,
	memoryCaptureSessions,
	memoryImportItems,
	memoryIssues,
	memoryRecallSessions,
	memoryRecallWindow,
	memoryReceipts,
	memorySemanticUse,
	meta,
	receipts,
	revisions,
	vaultSchema,
} from "@worker/infrastructure/sqlite/schema-model";
import type { Logger } from "drizzle-orm";
import { and, asc, eq, like, lt, lte, notExists, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

/** Milliseconds in one policy day for UTC retention comparisons. */
const DAY_MS = 24 * 60 * 60 * 1000;
/** Composite-key batch size keeps per-identity operations far below SQLite's bind cap. */
const BATCH_SIZE = 49;
/** Feed rows use one sequence binding, so the native batch limit stays at 64 identities. */
const FEED_BATCH_SIZE = 64;
/** Durable category order gives each alarm one bounded type of deletion work. */
const RETENTION_CATEGORIES = [
	"changes",
	"receipts",
	"ordinary_revisions",
	"pressure_revisions",
] as const;
/** Closed meta cursor values used to resume category work after interruption. */
type RetentionCategory = (typeof RETENTION_CATEGORIES)[number];
/** Internal pressure threshold, lowerable only by native tests. */
type RetentionLimits = Readonly<{ historyPressureLimitBytes: number }>;
/** Selected durable identity for one revision payload. */
type RevisionIdentity = Readonly<{ path: string; rev: number }>;

/** Applies one bounded retention batch to one vault's SQLite history. */
export class SqliteRetentionStore {
	private readonly db;
	private readonly historyPressureLimitBytes: number;

	/** Bind native vault storage, an internal test threshold, and optional SQL observation. */
	constructor(
		storage: DurableObjectStorage,
		limits: RetentionLimits = {
			historyPressureLimitBytes:
				SQLITE_CAPACITY_LIMITS.historyPressureLimitBytes,
		},
		logger?: Logger,
	) {
		if (
			!Number.isSafeInteger(limits.historyPressureLimitBytes) ||
			limits.historyPressureLimitBytes < 0
		)
			throw new Error("Invalid retention pressure limit");
		this.historyPressureLimitBytes = limits.historyPressureLimitBytes;
		this.db = drizzle(storage, { schema: vaultSchema, logger });
	}

	/** Delete one category batch transactionally and report remaining work and pressure reduction. */
	runBatch(now: number): { more: boolean; historyReduced: boolean } {
		if (!Number.isSafeInteger(now) || now < 0)
			throw new Error("Invalid retention time");
		return this.db.transaction((tx) => {
			validateRetentionMetadata(tx);
			const category = readRetentionCategory(tx);
			for (const candidate of orderedCategories(category)) {
				const deleted = this.deleteCategory(tx, candidate, now);
				if (deleted !== null) {
					const more = hasEligibleRows(
						tx,
						candidate,
						now,
						this.historyPressureLimitBytes,
					);
					const nextCategory = more ? candidate : nextAfter(candidate);
					writeRetentionCategory(tx, nextCategory);
					return {
						more:
							more ||
							orderedCategories(nextCategory).some((next) =>
								hasEligibleRows(tx, next, now, this.historyPressureLimitBytes),
							),
						historyReduced: candidate === "pressure_revisions" && deleted > 0,
					};
				}
			}
			writeRetentionCategory(tx, "changes");
			return { more: false, historyReduced: false };
		});
	}

	/** Delete the selected rows and update counters and the durable feed boundary atomically. */
	private deleteCategory(
		tx: VaultTransaction,
		category: RetentionCategory,
		now: number,
	): number | null {
		const cutoff30 = now - 30 * DAY_MS;
		if (category === "changes") {
			const selected = tx
				.select()
				.from(changes)
				.where(lt(changes.at, cutoff30))
				.orderBy(asc(changes.seq))
				.limit(FEED_BATCH_SIZE)
				.all();
			if (selected.length === 0) return null;
			let bytes = 0;
			for (const row of selected) {
				tx.delete(changes).where(eq(changes.seq, row.seq)).run();
				bytes += changeLogicalPayloadBytes({
					seq: row.seq,
					op: row.op,
					path: row.path,
					rev: row.rev,
					hash: row.hash,
					fromPath: row.fromPath,
					fromRev: row.fromRev,
					origin: row.origin,
					at: row.at,
				});
			}
			subtractLogicalPayload(tx, "changes", bytes);
			// The rows are in sequence order. The cleanup guard compares with the last one.
			const last = selected.at(-1);
			if (last !== undefined) recordPrunedChange(tx, last);
			const boundary = Math.max(...selected.map(({ seq }) => seq)) + 1;
			writeMaxCounter(tx, "retention_pruned_feed_seq", boundary);
			return selected.length;
		}
		if (category === "receipts") {
			const selected = tx
				.select()
				.from(receipts)
				.where(lt(receipts.at, cutoff30))
				.orderBy(asc(receipts.at), asc(receipts.clientId), asc(receipts.key))
				.limit(BATCH_SIZE)
				.all();
			const memory = this.deleteMemoryReceipts(
				tx,
				cutoff30,
				BATCH_SIZE - selected.length,
			);
			const issues = this.deleteResolvedMemoryIssues(
				tx,
				cutoff30,
				BATCH_SIZE - selected.length - memory,
			);
			const sessions = deleteCaptureSessionRows(
				tx,
				cutoff30,
				BATCH_SIZE - selected.length - memory - issues,
			);
			const recalls = deleteRecallRows(
				tx,
				cutoff30,
				BATCH_SIZE - selected.length - memory - issues - sessions,
			);
			const uses = deleteSemanticUseRows(
				tx,
				now,
				BATCH_SIZE - selected.length - memory - issues - sessions - recalls,
			);
			const used =
				selected.length + memory + issues + sessions + recalls + uses;
			const imports = deleteExpiredImports(tx, now, BATCH_SIZE - used);
			if (used + imports === 0) return null;
			let bytes = 0;
			for (const row of selected) {
				tx.delete(receipts)
					.where(
						and(eq(receipts.clientId, row.clientId), eq(receipts.key, row.key)),
					)
					.run();
				bytes += receiptLogicalPayloadBytes({
					clientId: row.clientId,
					key: row.key,
					fingerprint: row.fingerprint,
					status: row.status,
					body: row.body,
					at: row.at,
				});
			}
			subtractLogicalPayload(tx, "receipts", bytes);
			return used + imports;
		}
		const pressure = category === "pressure_revisions";
		const ageCutoff = pressure ? now - 7 * DAY_MS : cutoff30;
		const pinned = notExists(
			tx
				.select({ one: sql`1` })
				.from(exportPins)
				.where(
					and(
						eq(exportPins.path, revisions.path),
						eq(exportPins.rev, revisions.rev),
					),
				),
		);
		const olderThanOrdinary = pressure
			? sql`1 = 1`
			: lt(revisions.at, cutoff30);
		const overPressure = pressure
			? sql`CAST((SELECT value FROM meta WHERE key = 'history_pressure_bytes') AS INTEGER) > ${this.historyPressureLimitBytes}`
			: sql`1 = 1`;
		const selected: RevisionIdentity[] = tx
			.select({ path: revisions.path, rev: revisions.rev })
			.from(revisions)
			.where(
				and(
					lt(revisions.at, ageCutoff),
					olderThanOrdinary,
					pinned,
					overPressure,
				),
			)
			.orderBy(asc(revisions.at), asc(revisions.path), asc(revisions.rev))
			.limit(BATCH_SIZE)
			.all();
		if (selected.length === 0) return null;
		let deleted = 0;
		for (const identity of selected) {
			const row = tx
				.select()
				.from(revisions)
				.where(
					and(
						eq(revisions.path, identity.path),
						eq(revisions.rev, identity.rev),
					),
				)
				.limit(1)
				.all()[0];
			if (!row) continue;
			const rowBytes = revisionLogicalPayloadBytes({
				path: row.path,
				rev: row.rev,
				hash: row.hash,
				size: row.size,
				kind: row.kind,
				content: row.content,
				blobHash: row.blobHash,
				deleted: row.deleted,
				origin: row.origin,
				at: row.at,
			});
			tx.delete(revisions)
				.where(and(eq(revisions.path, row.path), eq(revisions.rev, row.rev)))
				.run();
			subtractLogicalPayload(tx, "revisions", rowBytes);
			deleted += 1;
			if (
				pressure &&
				readCounter(tx, "history_pressure_bytes") <=
					this.historyPressureLimitBytes
			)
				break;
		}
		if (pressure)
			tx.update(meta)
				.set({ value: "1" })
				.where(eq(meta.key, "history_reduced"))
				.run();
		return deleted;
	}

	/**
	 * Delete at most `limit` memory issues that the owner or the projection resolved more than 30
	 * days ago. They share the `receipts` step budget after both receipt tables. The read uses the
	 * `(state, created_at)` index: an issue has its creation time before its resolution
	 * time. Open issues stay. Returns the count of deleted rows.
	 */
	private deleteResolvedMemoryIssues(
		tx: VaultTransaction,
		cutoff: number,
		limit: number,
	): number {
		if (limit <= 0) return 0;
		const selected = tx
			.select({ issueId: memoryIssues.issueId })
			.from(memoryIssues)
			.where(resolvedIssueBefore(cutoff))
			.orderBy(asc(memoryIssues.createdAt), asc(memoryIssues.issueId))
			.limit(limit)
			.all();
		for (const row of selected)
			tx.delete(memoryIssues)
				.where(eq(memoryIssues.issueId, row.issueId))
				.run();
		return selected.length;
	}

	/**
	 * Delete at most `limit` memory capture receipts older than the 30-day cutoff, oldest first by
	 * the `memory_receipts_at` index. They run inside the `receipts` category step, so the stored
	 * category cursor keeps the values that older Workers accept. Memory receipts have no logical
	 * history byte counter, so no counter changes. Returns the count of deleted rows.
	 */
	private deleteMemoryReceipts(
		tx: VaultTransaction,
		cutoff: number,
		limit: number,
	): number {
		if (limit <= 0) return 0;
		const selected = tx
			.select({ clientId: memoryReceipts.clientId, key: memoryReceipts.key })
			.from(memoryReceipts)
			.where(lt(memoryReceipts.at, cutoff))
			.orderBy(
				asc(memoryReceipts.at),
				asc(memoryReceipts.clientId),
				asc(memoryReceipts.key),
			)
			.limit(limit)
			.all();
		for (const row of selected)
			tx.delete(memoryReceipts)
				.where(
					and(
						eq(memoryReceipts.clientId, row.clientId),
						eq(memoryReceipts.key, row.key),
					),
				)
				.run();
		return selected.length;
	}
}

/** Use the remaining receipt batch slots for expired imports. They have no history byte charge. */
function deleteExpiredImports(
	tx: VaultTransaction,
	now: number,
	limit: number,
): number {
	if (limit <= 0) return 0;
	const expired = tx
		.select({ id: memoryImportItems.itemId })
		.from(memoryImportItems)
		.where(lte(memoryImportItems.expiresAt, now))
		.orderBy(asc(memoryImportItems.expiresAt), asc(memoryImportItems.itemId))
		.limit(limit)
		.all();
	for (const row of expired)
		tx.delete(memoryImportItems)
			.where(eq(memoryImportItems.itemId, row.id))
			.run();
	return expired.length;
}

/**
 * Delete at most `limit` capture session counts not updated since the 30-day cutoff, oldest
 * first by the `memory_capture_sessions_updated` index. A session older than its receipts has
 * nothing left to replay, so its count no longer guards anything. Returns the count of deleted
 * rows.
 */
function deleteCaptureSessionRows(
	tx: VaultTransaction,
	cutoff: number,
	limit: number,
): number {
	if (limit <= 0) return 0;
	const selected = tx
		.select({
			grantId: memoryCaptureSessions.grantId,
			sessionId: memoryCaptureSessions.sessionId,
		})
		.from(memoryCaptureSessions)
		.where(lt(memoryCaptureSessions.updatedAt, cutoff))
		.orderBy(
			asc(memoryCaptureSessions.updatedAt),
			asc(memoryCaptureSessions.grantId),
			asc(memoryCaptureSessions.sessionId),
		)
		.limit(limit)
		.all();
	for (const row of selected)
		tx.delete(memoryCaptureSessions)
			.where(
				and(
					eq(memoryCaptureSessions.grantId, row.grantId),
					eq(memoryCaptureSessions.sessionId, row.sessionId),
				),
			)
			.run();
	return selected.length;
}

/**
 * Delete at most `limit` recall rows older than the 30-day cutoff: session counts by the
 * `memory_recall_sessions_updated` index first, then window rows. A recall session that saw no
 * recall for 30 days is over, and a window row guards only its first 60 seconds. Returns the
 * count of deleted rows.
 */
function deleteRecallRows(
	tx: VaultTransaction,
	cutoff: number,
	limit: number,
): number {
	if (limit <= 0) return 0;
	const sessions = tx
		.select({
			grantId: memoryRecallSessions.grantId,
			sessionId: memoryRecallSessions.sessionId,
		})
		.from(memoryRecallSessions)
		.where(lt(memoryRecallSessions.updatedAt, cutoff))
		.orderBy(
			asc(memoryRecallSessions.updatedAt),
			asc(memoryRecallSessions.grantId),
			asc(memoryRecallSessions.sessionId),
		)
		.limit(limit)
		.all();
	for (const row of sessions)
		tx.delete(memoryRecallSessions)
			.where(
				and(
					eq(memoryRecallSessions.grantId, row.grantId),
					eq(memoryRecallSessions.sessionId, row.sessionId),
				),
			)
			.run();
	const room = limit - sessions.length;
	if (room <= 0) return sessions.length;
	const windowRows = tx
		.select({ id: memoryRecallWindow.id })
		.from(memoryRecallWindow)
		.where(lt(memoryRecallWindow.at, cutoff))
		.orderBy(asc(memoryRecallWindow.id))
		.limit(room)
		.all();
	for (const row of windowRows)
		tx.delete(memoryRecallWindow)
			.where(eq(memoryRecallWindow.id, row.id))
			.run();
	return sessions.length + windowRows.length;
}

/**
 * Delete at most `limit` semantic use rows: day rows last updated more than 40 days before
 * `now`, and month rows last updated more than 400 days before `now`. Returns the count.
 */
function deleteSemanticUseRows(
	tx: VaultTransaction,
	now: number,
	limit: number,
): number {
	if (limit <= 0) return 0;
	const rows = tx
		.select({ period: memorySemanticUse.period })
		.from(memorySemanticUse)
		.where(
			or(
				and(
					like(memorySemanticUse.period, "day:%"),
					lt(memorySemanticUse.updatedAt, now - 40 * DAY_MS),
				),
				and(
					like(memorySemanticUse.period, "month:%"),
					lt(memorySemanticUse.updatedAt, now - 400 * DAY_MS),
				),
			),
		)
		.orderBy(asc(memorySemanticUse.updatedAt), asc(memorySemanticUse.period))
		.limit(limit)
		.all();
	for (const row of rows)
		tx.delete(memorySemanticUse)
			.where(eq(memorySemanticUse.period, row.period))
			.run();
	return rows.length;
}

/** SQL condition: a `resolved` memory issue created and resolved before `cutoff`. */
function resolvedIssueBefore(cutoff: number) {
	return and(
		eq(memoryIssues.state, "resolved"),
		lt(memoryIssues.createdAt, cutoff),
		lt(memoryIssues.resolvedAt, cutoff),
	);
}

/** Order categories from the durable cursor, then wrap to find work left by interruption. */
function orderedCategories(current: RetentionCategory): RetentionCategory[] {
	const start = RETENTION_CATEGORIES.indexOf(current);
	return RETENTION_CATEGORIES.map(
		(_, offset) =>
			RETENTION_CATEGORIES[(start + offset) % RETENTION_CATEGORIES.length],
	);
}

/** Return the category after the completed category, wrapping to the first category. */
function nextAfter(category: RetentionCategory): RetentionCategory {
	const index = RETENTION_CATEGORIES.indexOf(category);
	return RETENTION_CATEGORIES[(index + 1) % RETENTION_CATEGORIES.length];
}

/** Check whether a category still contains eligible rows without materializing its history. */
function hasEligibleRows(
	tx: VaultTransaction,
	category: RetentionCategory,
	now: number,
	pressureLimit: number,
): boolean {
	const cutoff30 = now - 30 * DAY_MS;
	if (category === "changes")
		return (
			tx
				.select({ seq: changes.seq })
				.from(changes)
				.where(lt(changes.at, cutoff30))
				.limit(1)
				.all().length > 0
		);
	if (category === "receipts")
		return (
			tx
				.select({ key: receipts.key })
				.from(receipts)
				.where(lt(receipts.at, cutoff30))
				.limit(1)
				.all().length > 0 ||
			tx
				.select({ key: memoryReceipts.key })
				.from(memoryReceipts)
				.where(lt(memoryReceipts.at, cutoff30))
				.limit(1)
				.all().length > 0 ||
			tx
				.select({ issueId: memoryIssues.issueId })
				.from(memoryIssues)
				.where(resolvedIssueBefore(cutoff30))
				.limit(1)
				.all().length > 0 ||
			tx
				.select({ id: memoryImportItems.itemId })
				.from(memoryImportItems)
				.where(lte(memoryImportItems.expiresAt, now))
				.limit(1)
				.all().length > 0
		);
	const pressure = category === "pressure_revisions";
	const conditions = [
		lt(revisions.at, pressure ? now - 7 * DAY_MS : cutoff30),
		notExists(
			tx
				.select({ one: sql`1` })
				.from(exportPins)
				.where(
					and(
						eq(exportPins.path, revisions.path),
						eq(exportPins.rev, revisions.rev),
					),
				),
		),
	];
	if (pressure)
		conditions.push(
			sql`CAST((SELECT value FROM meta WHERE key = 'history_pressure_bytes') AS INTEGER) > ${pressureLimit}`,
		);
	return (
		tx
			.select({ path: revisions.path })
			.from(revisions)
			.where(and(...conditions))
			.limit(1)
			.all().length > 0
	);
}

/** Validate counters and feed state before any destructive retention effect. */
function validateRetentionMetadata(tx: VaultTransaction): void {
	const revisionsBytes = readCounter(tx, "history_revisions_bytes");
	const receiptsBytes = readCounter(tx, "history_receipts_bytes");
	const changesBytes = readCounter(tx, "history_changes_bytes");
	const totalBytes = readCounter(tx, "history_pressure_bytes");
	const historyReduced = readCounter(tx, "history_reduced");
	readCounter(tx, "retention_pruned_feed_seq");
	if (
		revisionsBytes + receiptsBytes + changesBytes !== totalBytes ||
		!Number.isSafeInteger(totalBytes) ||
		(historyReduced !== 0 && historyReduced !== 1)
	)
		throw new Error("Invalid logical history metadata");
}

/** Validate persisted category progress and fail closed on malformed native metadata. */
function readRetentionCategory(tx: VaultTransaction): RetentionCategory {
	const value = tx
		.select({ value: meta.value })
		.from(meta)
		.where(eq(meta.key, "retention_category"))
		.all()[0]?.value;
	if (value === undefined || !isRetentionCategory(value))
		throw new Error("Invalid retention category progress");
	return value;
}

/** Check the closed persisted category spelling without accepting unknown future values. */
function isRetentionCategory(value: string): value is RetentionCategory {
	return RETENTION_CATEGORIES.some((category) => category === value);
}

/** Persist the next category cursor inside the same transaction as its deletions. */
function writeRetentionCategory(
	tx: VaultTransaction,
	category: RetentionCategory,
): void {
	tx.update(meta)
		.set({ value: category })
		.where(eq(meta.key, "retention_category"))
		.run();
}

/** Raise the persisted feed boundary without allowing repeated alarms to lower it. */
function writeMaxCounter(
	tx: VaultTransaction,
	key: string,
	next: number,
): void {
	if (!Number.isSafeInteger(next) || next < 0)
		throw new Error("Invalid pruned feed boundary");
	const current = readCounter(tx, key);
	const boundary = Math.max(current, next);
	if (!Number.isSafeInteger(boundary))
		throw new Error("Unsafe pruned feed boundary");
	tx.update(meta)
		.set({ value: String(boundary) })
		.where(eq(meta.key, key))
		.run();
}
