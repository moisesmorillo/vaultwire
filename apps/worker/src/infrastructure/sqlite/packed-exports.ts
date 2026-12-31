import type {
	ExportFailure,
	ExportListPage,
	ExportListPageRequest,
	ExportOperationResult,
	ExportRun,
} from "@vaultwire/protocol";
import {
	ExportFailureSchema,
	ExportListPageSchema,
	ExportManifestSchema,
	ExportOperationResultSchema,
} from "@vaultwire/protocol";
import type { BlobContentStore, BlobEvidence } from "@worker/application/blobs";
import type {
	PackedExportFile,
	PackedExportPart,
	PackedExportRepository,
	PackedExportWork,
	StalledExport,
} from "@worker/application/export";
import {
	assertPackedArchiveFits,
	EXPORT_PART_BYTES,
	MAX_EXPORT_FILE_COUNT,
	MAX_EXPORT_MANIFEST_BYTES,
	PackedExportLimitFailure,
	PackedExportSourceFailure,
	PackedExportStorageFailure,
} from "@worker/application/export";
import {
	exportArchiveRemovedBefore,
	isExportArchiveRetained,
} from "@worker/application/export-retention";
import { ZIP32_SOURCE_RANGE_BYTES } from "@worker/application/export-zip";
import { FileOperationDenied } from "@worker/application/files";
import { EXPORT_CAPTURE_DATABASE_BUDGET_BYTES } from "@worker/infrastructure/sqlite/capacity";
import {
	exportPins,
	files,
	meta,
	PACKED_EXPORT_CHUNK_DATA_BYTES,
	PACKED_EXPORT_CHUNK_ROW_OVERHEAD_BYTES,
	packedExportChunks,
	packedExportFiles,
	packedExports,
	revisions,
	SQLITE_BOUND_PARAMETER_LIMIT,
	SQLITE_ROW_BYTE_LIMIT,
	vaultSchema,
} from "@worker/infrastructure/sqlite/schema-model";
import type { Logger } from "drizzle-orm";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
	type DrizzleSqliteDODatabase,
	drizzle,
} from "drizzle-orm/durable-sqlite";

/** Rows in one insert statement stay below SQLite's native parameter limit. */
const SNAPSHOT_FILE_ROW_PARAMETERS = 7;
/** SQL bindings used by each pinned-revision row in one insert statement. */
const SNAPSHOT_PIN_ROW_PARAMETERS = 3;
/** SQL bindings used by each bounded export chunk row in one insert statement. */
const SNAPSHOT_CHUNK_ROW_PARAMETERS = 4;
/** Maximum file rows per insert under SQLite's native parameter ceiling. */
const SNAPSHOT_FILE_INSERT_BATCH = Math.floor(
	SQLITE_BOUND_PARAMETER_LIMIT / SNAPSHOT_FILE_ROW_PARAMETERS,
);
/** Maximum pin rows per insert under SQLite's native parameter ceiling. */
const SNAPSHOT_PIN_INSERT_BATCH = Math.floor(
	SQLITE_BOUND_PARAMETER_LIMIT / SNAPSHOT_PIN_ROW_PARAMETERS,
);
/** Maximum chunk rows per insert under SQLite's native parameter ceiling. */
const SNAPSHOT_CHUNK_INSERT_BATCH = Math.floor(
	SQLITE_BOUND_PARAMETER_LIMIT / SNAPSHOT_CHUNK_ROW_PARAMETERS,
);
/** Metadata key of the last progress of the active export: JSON with its `id` and the time `at`. */
const EXPORT_PROGRESS_META_KEY = "export_progress";
/** Metadata key of the time of the last start that failed and left no export row. */
const EXPORT_ATTEMPT_FAILED_META_KEY = "export_attempt_failed_at";
/**
 * Metadata key that is present after no finished export row holds a whole ZIP cursor. From
 * that moment each completion and each failure writes the small form, so no scan is necessary.
 */
const EXPORT_CURSORS_COMPACT_META_KEY = "export_cursors_compact";
/**
 * SQL for the last progress time of a `packed_exports` row: the stored progress time when it
 * belongs to the row, and the start time of the row in each other case.
 */
const PROGRESS_AT_SQL = `COALESCE((SELECT CAST(json_extract(value, '$.at') AS INTEGER) FROM meta
	WHERE key = '${EXPORT_PROGRESS_META_KEY}' AND json_valid(value)
		AND json_extract(value, '$.id') = packed_exports.id), started_at)`;
/** Start of the text that a complete row holds in `zip_state` after its cursor: its file count. */
const STORED_FILE_COUNT_PREFIX = '{"files":';
/** Bytes of one SQLite page. A stored row can leave almost one page unused. */
const SQLITE_PAGE_BYTES = 4096;
/**
 * Upper bound of the database bytes of one export outside its captured chunks: the ZIP cursor
 * and the part list of 10,000 files, and the pending remainder of one multipart part.
 */
const CAPTURE_STATE_ALLOWANCE_BYTES = 16 * 1024 * 1024;
/**
 * Upper bound of the database bytes of one captured file outside its path: the file row with
 * its hash, the pin row, the two primary keys, the two secondary indexes, each with the export
 * identity, and unused room in their pages.
 */
const CAPTURE_FILE_ALLOWANCE_BYTES = 1024;
/** How many times the capture stores the path of one file: two rows and four index entries, with room. */
const CAPTURE_PATH_COPIES = 8;

/** Limits of one packed export store. Only tests pass other values than the defaults. */
export type PackedExportLimits = Readonly<{
	/**
	 * Largest `sql.databaseSize`, in bytes, that a capture may reach. A capture whose upper
	 * bound passes it copies nothing and stores a failed row with `export_no_database_space`.
	 */
	captureDatabaseBudgetBytes: number;
}>;

/**
 * Give an upper bound of the bytes that one capture adds to the database, from its file list
 * and its manifest size alone. It reads no row. The parts are: the manifest and each live text
 * without a revision, which the capture copies into chunk rows, with unused page room and
 * overflow page links for each chunk row; the rows and index entries of each file; and a fixed
 * allowance for the cursor and the pending part of the upload steps.
 */
export function packedExportCaptureBytes(
	captured: readonly Pick<PackedExportFile, "path" | "size" | "sourceType">[],
	manifestSize: number,
): number {
	const encoder = new TextEncoder();
	/** Bytes of one chunk row with `size` payload bytes. */
	const chunkRow = (size: number) =>
		size + Math.ceil(size / 512) + 2 * SQLITE_PAGE_BYTES;
	let bytes =
		CAPTURE_STATE_ALLOWANCE_BYTES +
		Math.ceil(manifestSize / PACKED_EXPORT_CHUNK_DATA_BYTES) *
			chunkRow(PACKED_EXPORT_CHUNK_DATA_BYTES);
	for (const file of captured) {
		bytes +=
			CAPTURE_FILE_ALLOWANCE_BYTES +
			CAPTURE_PATH_COPIES * encoder.encode(file.path).byteLength;
		if (file.sourceType === "snapshot_text") bytes += chunkRow(file.size);
	}
	return bytes;
}

/** Native transaction shape for this vault's typed relational tables. */
type PackedExportTransaction = Parameters<
	Parameters<DrizzleSqliteDODatabase<typeof vaultSchema>["transaction"]>[0]
>[0];

/** Captures, pins, resumes, and lists current-file ZIP exports in Durable SQLite. */
export class SqlitePackedExportStore implements PackedExportRepository {
	private readonly db;

	/** Bind the single-vault database and checksum-verified immutable blob reader. */
	constructor(
		private readonly storage: DurableObjectStorage,
		private readonly blobs: BlobContentStore,
		logger?: Logger,
		private readonly limits: PackedExportLimits = {
			captureDatabaseBudgetBytes: EXPORT_CAPTURE_DATABASE_BUDGET_BYTES,
		},
	) {
		this.db = drizzle(storage, { schema: vaultSchema, logger });
	}

	/** Capture one timestamp-keyed snapshot, or return its existing durable row. */
	async capture(createdAt: string, now: number): Promise<PackedExportWork> {
		const work = await this.captureExclusive(createdAt, now, false);
		if (!work)
			throw new Error("Packed export reservation was unexpectedly skipped");
		return work;
	}

	/** Capture only when no queued or uploading export owns this vault. */
	captureWhenIdle(
		createdAt: string,
		now: number,
	): Promise<PackedExportWork | null> {
		return this.captureExclusive(createdAt, now, true);
	}

	/** Capture one snapshot atomically or skip when another active export owns the vault. */
	private async captureExclusive(
		createdAt: string,
		now: number,
		skipWhenBusy: boolean,
	): Promise<PackedExportWork | null> {
		if (!Number.isSafeInteger(now) || now < 0)
			throw new Error("Invalid packed export start time");
		return this.db.transaction((tx) => {
			const epoch = readMeta(tx, "epoch");
			const headSeq = readMetaCounter(tx, "head_seq");
			const id = `${epoch}:${createdAt}`;
			const existing = tx
				.select()
				.from(packedExports)
				.where(
					and(
						eq(packedExports.epoch, epoch),
						eq(packedExports.createdAt, createdAt),
					),
				)
				.all()[0];
			if (existing) return loadWork(tx, existing);
			const active = tx
				.select()
				.from(packedExports)
				.where(inArray(packedExports.status, ["queued", "uploading"]))
				.orderBy(asc(packedExports.startedAt))
				.limit(1)
				.all()[0];
			if (active) return skipWhenBusy ? null : loadWork(tx, active);

			const captured = tx
				.select({
					path: files.path,
					rev: files.rev,
					hash: files.hash,
					size: files.size,
					kind: files.kind,
					deleted: files.deleted,
					fileBlobHash: files.blobHash,
					fileContentPresent: sql<number>`CASE WHEN ${files.content} IS NULL THEN 0 ELSE 1 END`,
					fileContentBytes: sql<number>`length(CAST(${files.content} AS BLOB))`,
					revisionPath: revisions.path,
					revision: revisions.rev,
					revisionHash: revisions.hash,
					revisionSize: revisions.size,
					revisionKind: revisions.kind,
					revisionBlobHash: revisions.blobHash,
					revisionContentPresent: sql<number>`CASE WHEN ${revisions.content} IS NULL THEN 0 ELSE 1 END`,
					revisionContentBytes: sql<number>`length(CAST(${revisions.content} AS BLOB))`,
					revisionDeleted: revisions.deleted,
				})
				.from(files)
				.leftJoin(
					revisions,
					and(eq(revisions.path, files.path), eq(revisions.rev, files.rev)),
				)
				.where(eq(files.deleted, 0))
				.orderBy(asc(files.path))
				.limit(MAX_EXPORT_FILE_COUNT + 1)
				.all();
			if (captured.length > MAX_EXPORT_FILE_COUNT)
				throw new PackedExportSourceFailure();

			const snapshot: PackedExportFile[] = captured.map((row, ordinal) => {
				if (!row.path || row.deleted !== 0)
					throw new PackedExportSourceFailure();
				const hasRevision = row.revisionPath !== null;
				if (
					hasRevision &&
					(row.path !== row.revisionPath ||
						row.rev !== row.revision ||
						row.hash !== row.revisionHash ||
						row.size !== row.revisionSize ||
						row.kind !== row.revisionKind ||
						row.revisionDeleted !== 0)
				)
					throw new PackedExportSourceFailure();
				if (row.kind === "text") {
					if (
						row.fileContentPresent !== 1 ||
						row.fileContentBytes !== row.size ||
						row.fileBlobHash !== null ||
						(hasRevision &&
							(row.revisionContentPresent !== 1 ||
								row.revisionContentBytes !== row.size ||
								row.revisionBlobHash !== null))
					)
						throw new PackedExportSourceFailure();
				} else if (row.kind === "blob") {
					if (
						row.fileContentPresent !== 0 ||
						row.fileBlobHash !== row.hash ||
						(hasRevision &&
							(row.revisionContentPresent !== 0 ||
								row.revisionBlobHash !== row.hash))
					)
						throw new PackedExportSourceFailure();
				} else {
					throw new PackedExportSourceFailure();
				}
				const sourceType: PackedExportFile["sourceType"] =
					row.kind === "text"
						? hasRevision
							? "revision_text"
							: "snapshot_text"
						: hasRevision
							? "revision_blob"
							: "snapshot_blob";
				return {
					ordinal,
					path: row.path,
					rev: row.rev,
					hash: row.hash,
					size: row.size,
					sourceType,
				};
			});
			if (snapshot.length !== readMetaCounter(tx, "live_file_count"))
				throw new PackedExportSourceFailure();

			const manifest = ExportManifestSchema.parse({
				epoch,
				head_seq: headSeq,
				created_at: createdAt,
				files: snapshot.map(({ path, rev, hash, size }) => ({
					path,
					rev,
					hash,
					size,
				})),
			});
			const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
			if (manifestBytes.byteLength > MAX_EXPORT_MANIFEST_BYTES)
				throw new PackedExportLimitFailure();
			const objectKey = `backups/${epoch}/${createdAt}.zip`;
			// Both refusals come before the first copy. An archive that cannot fit its limit
			// needs no copy. A copy that passes the budget could fill the database: SQLite then
			// rolls the capture back, and each scheduled run repeats it without a record.
			const refusal = this.captureRefusal(snapshot, manifestBytes.byteLength);
			if (refusal) {
				// The failed row is the only write: no manifest, file, pin or chunk.
				tx.insert(packedExports)
					.values([
						{
							id,
							epoch,
							createdAt,
							headSeq,
							status: "failed",
							objectKey,
							startedAt: now,
							finishedAt: now,
							size: null,
							uploadId: null,
							zipState: "",
							manifestSize: manifestBytes.byteLength,
							completedParts: "[]",
							error: refusal.kind,
						},
					])
					.run();
				return loadWork(
					tx,
					tx
						.select()
						.from(packedExports)
						.where(eq(packedExports.id, id))
						.all()[0],
				);
			}
			tx.insert(packedExports)
				.values([
					{
						id,
						epoch,
						createdAt,
						headSeq,
						status: "queued",
						objectKey,
						startedAt: now,
						finishedAt: null,
						size: null,
						uploadId: null,
						zipState: "",
						manifestSize: manifestBytes.byteLength,
						completedParts: "[]",
						error: null,
					},
				])
				.run();
			insertExportChunks(tx, splitExportChunks(id, "manifest", manifestBytes));
			for (
				let offset = 0;
				offset < snapshot.length;
				offset += SNAPSHOT_FILE_INSERT_BATCH
			) {
				const batch = snapshot.slice(
					offset,
					offset + SNAPSHOT_FILE_INSERT_BATCH,
				);
				tx.insert(packedExportFiles)
					.values(
						batch.map((file) => ({
							exportId: id,
							ordinal: file.ordinal,
							path: file.path,
							rev: file.rev,
							hash: file.hash,
							size: file.size,
							sourceType: file.sourceType,
						})),
					)
					.run();
			}
			for (
				let offset = 0;
				offset < snapshot.length;
				offset += SNAPSHOT_PIN_INSERT_BATCH
			) {
				const batch = snapshot.slice(
					offset,
					offset + SNAPSHOT_PIN_INSERT_BATCH,
				);
				tx.insert(exportPins)
					.values(
						batch.map((file) => ({
							exportId: id,
							path: file.path,
							rev: file.rev,
						})),
					)
					.run();
			}
			insertFrozenTextSources(tx, id, snapshot);

			return loadWork(
				tx,
				tx
					.select()
					.from(packedExports)
					.where(eq(packedExports.id, id))
					.all()[0],
			);
		});
	}

	/**
	 * Say why a capture of `snapshot` with a manifest of `manifestSize` bytes must not copy, or
	 * `null` when it may. It reads only `sql.databaseSize`. The archive limit decides first: an
	 * archive that cannot fit {@link MAX_EXPORT_ARCHIVE_BYTES} fails with that reason also when
	 * the database has no room. Another fault of the size check passes unchanged.
	 */
	private captureRefusal(
		snapshot: readonly PackedExportFile[],
		manifestSize: number,
	): ExportFailure | null {
		try {
			assertPackedArchiveFits(manifestSize, snapshot);
		} catch (error) {
			if (error instanceof PackedExportLimitFailure)
				return { kind: "export_limit_exceeded" };
			throw error;
		}
		return this.storage.sql.databaseSize +
			packedExportCaptureBytes(snapshot, manifestSize) >
			this.limits.captureDatabaseBudgetBytes
			? { kind: "export_no_database_space" }
			: null;
	}

	/** Check for active work without loading manifests or file snapshot rows. */
	async hasActive(): Promise<boolean> {
		return (
			this.db
				.select({ id: packedExports.id })
				.from(packedExports)
				.where(inArray(packedExports.status, ["queued", "uploading"]))
				.limit(1)
				.all()[0] !== undefined
		);
	}

	/** Load the oldest active export and verify stored protocol and checkpoint shapes. */
	async nextActive(): Promise<PackedExportWork | null> {
		return this.db.transaction((tx) => {
			const row = tx
				.select()
				.from(packedExports)
				.where(inArray(packedExports.status, ["queued", "uploading"]))
				.orderBy(asc(packedExports.startedAt), asc(packedExports.id))
				.limit(1)
				.all()[0];
			return row ? loadWork(tx, row) : null;
		});
	}

	/** Read one exact bounded range from the serialized manifest chunks. */
	async readManifestRange(
		exportId: string,
		offset: number,
		length: number,
	): Promise<Uint8Array> {
		const row = this.db
			.select({ manifestSize: packedExports.manifestSize })
			.from(packedExports)
			.where(
				and(
					eq(packedExports.id, exportId),
					inArray(packedExports.status, ["queued", "uploading"]),
				),
			)
			.all()[0];
		if (!row) throw new PackedExportSourceFailure();
		return readExportChunkRange(
			this.storage,
			exportId,
			"manifest",
			0,
			offset,
			length,
			row.manifestSize,
		);
	}

	/** Read one exact pinned or transaction-frozen UTF-8/blob byte range. */
	async readSourceRange(
		exportId: string,
		ordinal: number,
		offset: number,
		length: number,
	): Promise<Uint8Array> {
		validateSourceRange(ordinal, offset, length);
		const row = this.db
			.select({
				path: packedExportFiles.path,
				rev: packedExportFiles.rev,
				hash: packedExportFiles.hash,
				size: packedExportFiles.size,
				sourceType: packedExportFiles.sourceType,
			})
			.from(packedExportFiles)
			.where(
				and(
					eq(packedExportFiles.exportId, exportId),
					eq(packedExportFiles.ordinal, ordinal),
				),
			)
			.all()[0];
		if (!row || offset + length > row.size)
			throw new PackedExportSourceFailure();
		const pin = this.db
			.select({ path: exportPins.path })
			.from(exportPins)
			.where(
				and(
					eq(exportPins.exportId, exportId),
					eq(exportPins.path, row.path),
					eq(exportPins.rev, row.rev),
				),
			)
			.all()[0];
		if (!pin) throw new PackedExportSourceFailure();

		if (row.sourceType === "snapshot_text")
			return readExportChunkRange(
				this.storage,
				exportId,
				"source",
				ordinal,
				offset,
				length,
				row.size,
			);
		if (row.sourceType === "revision_text") {
			const revision = this.db
				.select({
					hash: revisions.hash,
					size: revisions.size,
					kind: revisions.kind,
					blobHash: revisions.blobHash,
					deleted: revisions.deleted,
					contentPresent: sql<number>`CASE WHEN ${revisions.content} IS NULL THEN 0 ELSE 1 END`,
				})
				.from(revisions)
				.where(and(eq(revisions.path, row.path), eq(revisions.rev, row.rev)))
				.all()[0];
			if (
				!revision ||
				revision.hash !== row.hash ||
				revision.size !== row.size ||
				revision.kind !== "text" ||
				revision.deleted !== 0 ||
				revision.blobHash !== null ||
				revision.contentPresent !== 1
			)
				throw new PackedExportSourceFailure();
			const range = this.storage.sql
				.exec<{ bytes: ArrayBuffer | null }>(
					"SELECT substr(CAST(content AS BLOB), ? + 1, ?) AS bytes FROM revisions WHERE path = ? AND rev = ?",
					offset,
					length,
					row.path,
					row.rev,
				)
				.toArray()[0]?.bytes;
			if (!range || range.byteLength !== length)
				throw new PackedExportSourceFailure();
			return new Uint8Array(range);
		}
		if (row.sourceType === "revision_blob") {
			const revision = this.db
				.select({
					hash: revisions.hash,
					size: revisions.size,
					kind: revisions.kind,
					blobHash: revisions.blobHash,
					deleted: revisions.deleted,
					contentPresent: sql<number>`CASE WHEN ${revisions.content} IS NULL THEN 0 ELSE 1 END`,
				})
				.from(revisions)
				.where(and(eq(revisions.path, row.path), eq(revisions.rev, row.rev)))
				.all()[0];
			if (
				!revision ||
				revision.hash !== row.hash ||
				revision.size !== row.size ||
				revision.kind !== "blob" ||
				revision.deleted !== 0 ||
				revision.blobHash !== row.hash ||
				revision.contentPresent !== 0
			)
				throw new PackedExportSourceFailure();
			return this.readBlobRange(row.hash, row.size, offset, length);
		}
		if (row.sourceType === "snapshot_blob")
			return this.readBlobRange(row.hash, row.size, offset, length);
		throw new PackedExportSourceFailure();
	}

	/** Read one exact bounded R2 range after checking the immutable hash and size. */
	private async readBlobRange(
		hash: string,
		size: number,
		offset: number,
		length: number,
	): Promise<Uint8Array> {
		let evidence: BlobEvidence | undefined;
		try {
			evidence = await this.blobs.head(hash);
		} catch {
			throw new PackedExportStorageFailure();
		}
		if (!evidence || evidence.hash !== hash || evidence.size !== size)
			throw new PackedExportSourceFailure();
		try {
			const source = await this.blobs.read(hash, size, {
				start: offset,
				end: offset + length - 1,
			});
			const reader = source.getReader();
			const chunks: Uint8Array[] = [];
			let total = 0;
			try {
				while (total < length) {
					const { done, value } = await reader.read().catch(() => {
						throw new PackedExportStorageFailure();
					});
					if (done || !value || value.byteLength > length - total)
						throw new PackedExportSourceFailure();
					chunks.push(value);
					total += value.byteLength;
				}
			} finally {
				await reader.cancel().catch(() => undefined);
				reader.releaseLock();
			}
			if (total !== length) throw new PackedExportSourceFailure();
			return concatenate(chunks, total);
		} catch (error) {
			if (
				error instanceof PackedExportStorageFailure ||
				(error instanceof FileOperationDenied &&
					error.failure.kind === "blob_storage_unavailable")
			)
				throw new PackedExportStorageFailure();
			throw new PackedExportSourceFailure();
		}
	}

	/**
	 * Save the exact next cursor and R2 part receipts if no alarm already advanced it. A saved
	 * checkpoint is progress: the same transaction stores `now` as the last progress time.
	 */
	async checkpoint(
		exportId: string,
		observedZipState: string,
		checkpoint: {
			zipState: string;
			pendingPart: Uint8Array;
			completedParts: readonly PackedExportPart[];
		},
		now: number,
	): Promise<boolean> {
		if (checkpoint.pendingPart.byteLength >= EXPORT_PART_BYTES)
			throw new PackedExportLimitFailure();
		const partsJson = JSON.stringify(checkpoint.completedParts);
		return this.db.transaction((tx) => {
			const changed = tx
				.update(packedExports)
				.set({
					status: "uploading",
					zipState: checkpoint.zipState,
					completedParts: partsJson,
				})
				.where(
					and(
						eq(packedExports.id, exportId),
						eq(packedExports.zipState, observedZipState),
						inArray(packedExports.status, ["queued", "uploading"]),
					),
				)
				.returning({ id: packedExports.id })
				.all();
			if (changed.length !== 1) return false;
			tx.delete(packedExportChunks)
				.where(
					and(
						eq(packedExportChunks.exportId, exportId),
						eq(packedExportChunks.kind, "pending"),
					),
				)
				.run();
			insertExportChunks(
				tx,
				splitExportChunks(exportId, "pending", checkpoint.pendingPart),
			);
			noteProgress(tx, exportId, now);
			return true;
		});
	}

	/**
	 * Persist one R2 multipart id only while the export row has no upload owner. An attached
	 * upload is progress: the same transaction stores `now` as the last progress time.
	 */
	async attachUpload(
		exportId: string,
		observedZipState: string,
		uploadId: string,
		now: number,
	): Promise<boolean> {
		return this.db.transaction((tx) => {
			const rows = tx
				.update(packedExports)
				.set({ uploadId, status: "uploading" })
				.where(
					and(
						eq(packedExports.id, exportId),
						eq(packedExports.zipState, observedZipState),
						eq(packedExports.status, "queued"),
						isNull(packedExports.uploadId),
					),
				)
				.returning({ id: packedExports.id })
				.all();
			if (rows.length !== 1) return false;
			noteProgress(tx, exportId, now);
			return true;
		});
	}

	/**
	 * Publish completion and release all source pins in the same transaction. Nothing reads the
	 * ZIP cursor or the part list of a complete row: the download and a later start read the row
	 * and its size. So the row keeps only its file count, as {@link storedFileCount} writes it,
	 * and the database does not grow by one cursor for each export.
	 */
	async complete(
		exportId: string,
		observedZipState: string,
		size: number,
	): Promise<boolean> {
		if (!Number.isSafeInteger(size) || size < 1)
			throw new Error("Invalid packed export size");
		return this.db.transaction((tx) => {
			const files =
				tx
					.select({ count: sql<number>`COUNT(*)` })
					.from(packedExportFiles)
					.where(eq(packedExportFiles.exportId, exportId))
					.all()[0]?.count ?? 0;
			const rows = tx
				.update(packedExports)
				.set({
					status: "complete",
					finishedAt: Date.now(),
					size,
					error: null,
					zipState: storedFileCount(files),
					completedParts: "[]",
				})
				.where(
					and(
						eq(packedExports.id, exportId),
						eq(packedExports.zipState, observedZipState),
						eq(packedExports.status, "uploading"),
					),
				)
				.returning({ id: packedExports.id })
				.all();
			if (rows.length !== 1) return false;
			releaseSources(tx, exportId);
			return true;
		});
	}

	/**
	 * Persist failure and release pins after the caller settles all source work. A failed row
	 * keeps no cursor and no part list, because nothing reads them.
	 */
	async fail(
		exportId: string,
		observedZipState: string,
		failure: ExportFailure,
	): Promise<void> {
		const parsedFailure = ExportFailureSchema.parse(failure);
		this.db.transaction((tx) => {
			const rows = tx
				.update(packedExports)
				.set({
					status: "failed",
					finishedAt: Date.now(),
					size: null,
					error: parsedFailure.kind,
					zipState: "",
					completedParts: "[]",
				})
				.where(
					and(
						eq(packedExports.id, exportId),
						eq(packedExports.zipState, observedZipState),
						inArray(packedExports.status, ["queued", "uploading"]),
					),
				)
				.returning({ id: packedExports.id })
				.all();
			if (rows.length !== 1) return;
			releaseSources(tx, exportId);
		});
	}

	/** List durable export outcomes in newest-first order without exposing object keys. */
	async listResults(): Promise<readonly ExportOperationResult[]> {
		return this.db
			.select({
				epoch: packedExports.epoch,
				created_at: packedExports.createdAt,
				status: packedExports.status,
				size: packedExports.size,
				error: packedExports.error,
			})
			.from(packedExports)
			.where(inArray(packedExports.status, ["complete", "failed"]))
			.orderBy(desc(packedExports.startedAt))
			.all()
			.map(({ epoch, created_at, status, size, error }) =>
				ExportOperationResultSchema.parse({
					epoch,
					created_at,
					status,
					size,
					failure: error ? ExportFailureSchema.parse({ kind: error }) : null,
				}),
			);
	}

	/**
	 * Keep the failure of a capture that rolled back as one failed row. The row has the identity
	 * `createdAt`, the start and finish time `now`, the fixed reason of `failure`, and no
	 * manifest, file, pin or chunk. A row with that identity stays as it is and is the answer.
	 *
	 * This write must work when the capture cannot. So it is one statement in its own
	 * transaction, it shares no code with the capture, and it reads one stored value only: the
	 * epoch, which is part of the identity of the row. It reads no counter. The row has the head
	 * sequence 0, because a failed row has no snapshot. `null` when the Vault has no epoch.
	 */
	async recordCaptureFailure(
		createdAt: string,
		now: number,
		failure: ExportFailure,
	): Promise<ExportOperationResult | null> {
		const kind = ExportFailureSchema.parse(failure).kind;
		return this.storage.transactionSync(() => {
			this.storage.sql.exec(
				`INSERT OR IGNORE INTO packed_exports (id, epoch, created_at, head_seq, status, object_key,
					started_at, finished_at, size, upload_id, zip_state, manifest_size, completed_parts, error)
				SELECT value || ':' || ?1, value, ?1, 0, 'failed', 'backups/' || value || '/' || ?1 || '.zip',
					?2, ?2, NULL, NULL, '', 0, '[]', ?3
				FROM meta WHERE key = 'epoch'`,
				createdAt,
				now,
				kind,
			);
			const row = this.storage.sql
				.exec<{
					epoch: string;
					status: string;
					size: number | null;
					error: string | null;
				}>(
					`SELECT epoch, status, size, error FROM packed_exports
					WHERE created_at = ? AND epoch = (SELECT value FROM meta WHERE key = 'epoch')`,
					createdAt,
				)
				.toArray()[0];
			if (!row) return null;
			return ExportOperationResultSchema.parse({
				epoch: row.epoch,
				created_at: createdAt,
				status: row.status,
				size: row.size,
				failure: row.error ? { kind: row.error } : null,
			});
		});
	}

	/**
	 * Store `now` as the time of a start that failed and left no export row. It is one write of
	 * one metadata value and reads nothing, so it works when the export tables do not.
	 */
	async noteFailedAttempt(now: number): Promise<void> {
		this.storage.sql.exec(
			"INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
			EXPORT_ATTEMPT_FAILED_META_KEY,
			String(now),
		);
	}

	/**
	 * Give each queued or uploading export that made no progress since `progressBefore`. The
	 * progress time is the time of its last saved checkpoint or attached upload, and its start
	 * time before the first one. It reads only the row and one metadata value.
	 */
	async listStalled(progressBefore: number): Promise<readonly StalledExport[]> {
		return this.storage.sql
			.exec<{ id: string; objectKey: string; uploadId: string | null }>(
				`SELECT id, object_key AS objectKey, upload_id AS uploadId FROM packed_exports
				WHERE status IN ('queued', 'uploading') AND ${PROGRESS_AT_SQL} < ?
				ORDER BY started_at, id`,
				progressBefore,
			)
			.toArray();
	}

	/**
	 * End each active export that made no progress since `progressBefore` as failed with the
	 * reason `export_stalled` and the finish time `now`, and delete its pins, file rows,
	 * chunks, cursor and part list. It reads only the row, so an export with a broken manifest, cursor or part list
	 * also ends.
	 */
	async failStalled(
		progressBefore: number,
		now: number,
	): Promise<readonly StalledExport[]> {
		return this.storage.transactionSync(() => {
			const ended = this.storage.sql
				.exec<{ id: string; objectKey: string; uploadId: string | null }>(
					`UPDATE packed_exports SET status = 'failed', finished_at = ?, size = NULL, error = 'export_stalled',
						zip_state = '', completed_parts = '[]'
					WHERE status IN ('queued', 'uploading') AND ${PROGRESS_AT_SQL} < ?
					RETURNING id, object_key AS objectKey, upload_id AS uploadId`,
					now,
					progressBefore,
				)
				.toArray();
			for (const { id } of ended)
				for (const table of [
					"export_pins",
					"packed_export_files",
					"packed_export_chunks",
				])
					this.storage.sql.exec(`DELETE FROM ${table} WHERE export_id = ?`, id);
			return ended;
		});
	}

	/**
	 * Delete at most `limit` failed export rows that ended at or before `finishedBefore`, oldest
	 * first, and give their count. A failed row has no archive and no source row, so nothing else
	 * goes with it. It deletes no complete row: no code deletes one, and the bucket rule removes
	 * only its archive.
	 */
	async pruneFailed(finishedBefore: number, limit: number): Promise<number> {
		return this.storage.sql.exec(
			`DELETE FROM packed_exports WHERE id IN (
				SELECT id FROM packed_exports
				WHERE status = 'failed' AND COALESCE(finished_at, started_at) <= ?
				ORDER BY COALESCE(finished_at, started_at), id LIMIT ?)`,
			finishedBefore,
			limit,
		).rowsWritten;
	}

	/**
	 * Replace the ZIP cursor and the part list of at most `limit` finished rows that still hold
	 * them, and give the count of changed rows. A complete row then holds its file count, from
	 * the directory of its cursor, and a failed row holds nothing. Rows of a release before
	 * OAB-127.10 hold a whole cursor for ever. This step is bounded, so no statement rewrites
	 * each old row at one time. It changes no other column. A step that changes less than
	 * `limit` rows found each old row and records that in the metadata. Each later call reads
	 * only that metadata value and scans no row.
	 */
	async compactFinished(limit: number): Promise<number> {
		return this.storage.transactionSync(() => {
			const done = this.storage.sql
				.exec(
					"SELECT 1 FROM meta WHERE key = ?",
					EXPORT_CURSORS_COMPACT_META_KEY,
				)
				.toArray();
			if (done.length > 0) return 0;
			const changed = this.compactFinishedRows(limit);
			if (changed < limit)
				this.storage.sql.exec(
					"INSERT OR IGNORE INTO meta (key, value) VALUES (?, '1')",
					EXPORT_CURSORS_COMPACT_META_KEY,
				);
			return changed;
		});
	}

	/** Do the bounded update of {@link compactFinished} and give the count of changed rows. */
	private compactFinishedRows(limit: number): number {
		return this.storage.sql.exec(
			`UPDATE packed_exports SET completed_parts = '[]', zip_state = CASE
					WHEN status = 'complete' AND json_valid(zip_state)
						AND json_type(zip_state, '$.directory') = 'array'
					THEN json_object('files', max(json_array_length(zip_state, '$.directory') - 1, 0))
					ELSE '' END
			WHERE id IN (
				SELECT id FROM packed_exports
				WHERE status IN ('complete', 'failed') AND zip_state != ''
					AND substr(zip_state, 1, ${STORED_FILE_COUNT_PREFIX.length}) != '${STORED_FILE_COUNT_PREFIX}'
				LIMIT ?)`,
			limit,
		).rowsWritten;
	}

	/**
	 * Give one page of the runs in each state, newest first, with the totals of each completed
	 * outcome. One transaction reads each part, so the page and the totals describe the same
	 * rows. It exposes no object key and changes no row. A failed run is in its page only, so
	 * the answer has a bound. It parses the ZIP cursor of an active run only. A finished run gives
	 * its stored file count, and `null` while it still holds the whole cursor of an older release.
	 * The unique id is the second sort key, so exports with one start time keep one order on
	 * each page and in the lookup of the newest one.
	 *
	 * A complete export that ended `EXPORT_ARCHIVE_RETENTION_MS` or more before `now` has
	 * the state `removed`. The age decides, not a read of the bucket: the lifecycle rule is fixed,
	 * and a check of each object would cost one R2 request for each row of each list read and of
	 * each total.
	 */
	async listResultPage(
		request: ExportListPageRequest,
		now: number,
	): Promise<ExportListPage> {
		// The totals in SQL and the state of each row use the one retention rule.
		const removedAt = exportArchiveRemovedBefore(now);
		/** Finish time of a row, or its start time for a row without one. */
		const endedAt = sql<number>`COALESCE(${packedExports.finishedAt}, ${packedExports.startedAt})`;
		return this.db.transaction((tx) => {
			const columns = {
				epoch: packedExports.epoch,
				created_at: packedExports.createdAt,
				status: packedExports.status,
				size: packedExports.size,
				error: packedExports.error,
			};
			const page = tx
				.select({
					...columns,
					id: packedExports.id,
					startedAt: packedExports.startedAt,
					finishedAt: packedExports.finishedAt,
					// The prefix test reads the start of the text only. It parses no cursor.
					files: sql<
						number | null
					>`CASE WHEN ${packedExports.status} = 'complete' AND substr(${packedExports.zipState}, 1, ${STORED_FILE_COUNT_PREFIX.length}) = ${STORED_FILE_COUNT_PREFIX} THEN json_extract(${packedExports.zipState}, '$.files') END`,
				})
				.from(packedExports)
				.orderBy(desc(packedExports.startedAt), desc(packedExports.id))
				.limit(request.limit)
				.offset(request.offset)
				.all();
			/** Three facts of the stored ZIP cursor of one active row. `null` for a row without a cursor. */
			const cursorOf = (id: string) =>
				tx
					.select({
						phase: sql<
							string | null
						>`CASE WHEN json_valid(${packedExports.zipState}) THEN json_extract(${packedExports.zipState}, '$.phase') END`,
						memberIndex: sql<
							number | null
						>`CASE WHEN json_valid(${packedExports.zipState}) THEN json_extract(${packedExports.zipState}, '$.memberIndex') END`,
						memberOffset: sql<
							number | null
						>`CASE WHEN json_valid(${packedExports.zipState}) THEN json_extract(${packedExports.zipState}, '$.memberOffset') END`,
					})
					.from(packedExports)
					.where(eq(packedExports.id, id))
					.all()[0];
			const totals = tx
				.select({
					total: sql<number>`COUNT(*)`,
					count: sql<number>`COALESCE(SUM(${packedExports.status} = 'complete'), 0)`,
					bytes: sql<number>`COALESCE(SUM(CASE WHEN ${packedExports.status} = 'complete' THEN ${packedExports.size} END), 0)`,
					retainedCount: sql<number>`COALESCE(SUM(${packedExports.status} = 'complete' AND ${endedAt} > ${removedAt}), 0)`,
					retainedBytes: sql<number>`COALESCE(SUM(CASE WHEN ${packedExports.status} = 'complete' AND ${endedAt} > ${removedAt} THEN ${packedExports.size} END), 0)`,
					oldestStartedAt: sql<number | null>`MIN(${packedExports.startedAt})`,
				})
				.from(packedExports)
				.all()[0];
			const latest = tx
				.select({ created_at: packedExports.createdAt })
				.from(packedExports)
				.where(eq(packedExports.status, "complete"))
				.orderBy(desc(packedExports.startedAt), desc(packedExports.id))
				.limit(1)
				.all()[0];
			// The last run that ended: the end time decides, so a run that stalled for hours is
			// newer than a run that started after it and ended before it.
			const lastTerminal = tx
				.select({ ...columns, endedAt })
				.from(packedExports)
				.where(inArray(packedExports.status, ["complete", "failed"]))
				.orderBy(
					desc(endedAt),
					desc(packedExports.startedAt),
					desc(packedExports.id),
				)
				.limit(1)
				.all()[0];
			/** Contract form of one stored run, with its state for the owner. */
			const runOf = (row: (typeof page)[number]) => {
				const active = row.status === "queued" || row.status === "uploading";
				const cursor = active ? cursorOf(row.id) : undefined;
				const progress = active
					? readProgress(
							tx,
							row.id,
							cursor?.phase ?? null,
							cursor?.memberIndex ?? null,
							cursor?.memberOffset ?? null,
						)
					: null;
				const complete = row.status === "complete";
				return {
					epoch: row.epoch,
					created_at: row.created_at,
					state: active
						? "in_progress"
						: !complete
							? "failed"
							: isExportArchiveRetained(row.finishedAt ?? row.startedAt, now)
								? "complete"
								: "removed",
					started_at: new Date(row.startedAt).toISOString(),
					finished_at:
						row.finishedAt === null
							? null
							: new Date(row.finishedAt).toISOString(),
					size: complete ? row.size : null,
					files: progress
						? progress.files_total
						: typeof row.files === "number" &&
								Number.isSafeInteger(row.files) &&
								row.files >= 0
							? row.files
							: null,
					progress,
					failure:
						row.status === "failed" && row.error ? { kind: row.error } : null,
				};
			};
			return ExportListPageSchema.parse({
				runs: page.map(runOf),
				total: totals?.total ?? 0,
				count: totals?.count ?? 0,
				bytes: totals?.bytes ?? 0,
				retained_count: totals?.retainedCount ?? 0,
				retained_bytes: totals?.retainedBytes ?? 0,
				latest_created_at: latest?.created_at ?? null,
				last_terminal: lastTerminal
					? {
							epoch: lastTerminal.epoch,
							created_at: lastTerminal.created_at,
							status: lastTerminal.status,
							size: lastTerminal.size,
							failure: lastTerminal.error ? { kind: lastTerminal.error } : null,
						}
					: null,
				last_terminal_ended_at: timeText(lastTerminal?.endedAt),
				oldest_started_at: timeText(totals?.oldestStartedAt),
				vault_created_at: timeText(readMetaTime(tx, "created_at")),
				failed_attempt_at: timeText(
					readMetaTime(tx, EXPORT_ATTEMPT_FAILED_META_KEY),
				),
			});
		});
	}

	/** List completed outcomes for storage-level callers that need only downloadable rows. */
	async listCompleted(): Promise<readonly ExportOperationResult[]> {
		return (await this.listResults()).filter(
			(result) => result.status === "complete",
		);
	}

	/** Return the R2 key and final size only for one completed export row. */
	async getCompletedArchive(
		exportId: string,
	): Promise<{ key: string; size: number } | null> {
		const row = this.db
			.select({ key: packedExports.objectKey, size: packedExports.size })
			.from(packedExports)
			.where(
				and(
					eq(packedExports.id, exportId),
					eq(packedExports.status, "complete"),
				),
			)
			.all()[0];
		if (
			!row ||
			!Number.isSafeInteger(row.size) ||
			row.size === null ||
			row.size < 1
		)
			return null;
		return { key: row.key, size: row.size };
	}
}

/** Give the text that a complete row holds in `zip_state`: the count of files in its snapshot. */
function storedFileCount(files: number): string {
	return `${STORED_FILE_COUNT_PREFIX}${files}}`;
}

/** Delete the pins, the file rows and the chunks of one export, so retention can free its sources. */
function releaseSources(tx: PackedExportTransaction, exportId: string): void {
	tx.delete(exportPins).where(eq(exportPins.exportId, exportId)).run();
	tx.delete(packedExportFiles)
		.where(eq(packedExportFiles.exportId, exportId))
		.run();
	tx.delete(packedExportChunks)
		.where(eq(packedExportChunks.exportId, exportId))
		.run();
}

/**
 * Store `now` as the last progress time of one export. One metadata value holds the id and the
 * time: only one export is active at a time, so one value is enough and no table changes.
 */
function noteProgress(
	tx: PackedExportTransaction,
	exportId: string,
	now: number,
): void {
	tx.run(
		sql`INSERT INTO meta (key, value) VALUES (${EXPORT_PROGRESS_META_KEY}, ${JSON.stringify({ id: exportId, at: now })}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
	);
}

/** Read one metadata value as a time in milliseconds. `null` when it is absent or not a time. */
function readMetaTime(tx: PackedExportTransaction, key: string): number | null {
	const value = tx.select().from(meta).where(eq(meta.key, key)).all()[0]?.value;
	if (typeof value !== "string" || !/^\d{1,16}$/.test(value)) return null;
	return Number(value);
}

/** UTC text of a time in milliseconds. `null` for a value that is not a valid time. */
function timeText(time: number | null | undefined): string | null {
	if (typeof time !== "number" || !Number.isSafeInteger(time)) return null;
	const date = new Date(time);
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Give the work of one active export from its file rows and from three facts of its stored ZIP
 * cursor. `memberIndex` is the ZIP member that the cursor writes: member 0 is the manifest, and
 * member `n` is the file with the ordinal `n - 1`. `memberOffset` is the count of bytes that the
 * cursor read from that member. It counts only in the phases `data` and `descriptor`. In the
 * phase `local` the cursor points at the next member and still holds the offset of the member
 * before it, so that offset is not work of the next member. With this rule the bytes done never
 * go backward from one cursor to the next, and never above the total.
 * A row without a cursor has done nothing. A value that is not a count gives no work done, and
 * never an error: the list must show a broken run.
 */
function readProgress(
	tx: PackedExportTransaction,
	exportId: string,
	phase: string | null,
	memberIndex: number | null,
	memberOffset: number | null,
): NonNullable<ExportRun["progress"]> {
	/** A stored cursor fact as a count, or 0 for another value. */
	const countOf = (value: number | null) =>
		typeof value === "number" && Number.isSafeInteger(value) && value >= 0
			? value
			: 0;
	const fileOrdinal = countOf(memberIndex) - 1;
	const totals = tx
		.select({
			files: sql<number>`COUNT(*)`,
			bytes: sql<number>`COALESCE(SUM(${packedExportFiles.size}), 0)`,
			done: sql<number>`COALESCE(SUM(CASE WHEN ${packedExportFiles.ordinal} < ${fileOrdinal} THEN ${packedExportFiles.size} END), 0)`,
			current: sql<number>`COALESCE(SUM(CASE WHEN ${packedExportFiles.ordinal} = ${fileOrdinal} THEN ${packedExportFiles.size} END), 0)`,
		})
		.from(packedExportFiles)
		.where(eq(packedExportFiles.exportId, exportId))
		.all()[0];
	const files = totals?.files ?? 0;
	const bytes = totals?.bytes ?? 0;
	const reads = phase === "data" || phase === "descriptor";
	const inFile = reads
		? Math.min(countOf(memberOffset), totals?.current ?? 0)
		: 0;
	return {
		files_done: Math.min(Math.max(fileOrdinal, 0), files),
		files_total: files,
		bytes_done: Math.min((totals?.done ?? 0) + inFile, bytes),
		bytes_total: bytes,
	};
}

/** One independently bounded SQLite payload row owned by a packed export. */
interface ExportChunkRow {
	exportId: string;
	kind: "manifest" | "pending";
	ordinal: number;
	data: Uint8Array;
}

/** Validate a source index and one ZIP-sized byte range before querying SQLite. */
function validateSourceRange(
	ordinal: number,
	offset: number,
	length: number,
): void {
	if (
		!Number.isSafeInteger(ordinal) ||
		ordinal < 0 ||
		!Number.isSafeInteger(offset) ||
		offset < 0 ||
		!Number.isSafeInteger(length) ||
		length < 1 ||
		length > ZIP32_SOURCE_RANGE_BYTES
	)
		throw new PackedExportSourceFailure();
}

/** Return bounded bytes from a manifest or captured-text chunk without selecting its full BLOB. */
function readExportChunkRange(
	storage: DurableObjectStorage,
	exportId: string,
	kind: "manifest" | "source",
	ownerOrdinal: number,
	offset: number,
	length: number,
	totalSize: number,
): Uint8Array {
	validateSourceRange(ownerOrdinal, offset, length);
	if (
		!Number.isSafeInteger(totalSize) ||
		totalSize < 0 ||
		offset + length > totalSize
	)
		throw new PackedExportSourceFailure();
	const result = new Uint8Array(length);
	let copied = 0;
	while (copied < length) {
		const cursor = offset + copied;
		const chunkOrdinal = Math.floor(cursor / PACKED_EXPORT_CHUNK_DATA_BYTES);
		const chunkBase =
			kind === "source" ? 0 : chunkOrdinal * PACKED_EXPORT_CHUNK_DATA_BYTES;
		const rowOrdinal = kind === "source" ? ownerOrdinal : chunkOrdinal;
		const inChunkOffset = cursor - chunkBase;
		const count = Math.min(
			length - copied,
			PACKED_EXPORT_CHUNK_DATA_BYTES - inChunkOffset,
		);
		const expectedChunkBytes =
			kind === "source"
				? totalSize
				: Math.min(PACKED_EXPORT_CHUNK_DATA_BYTES, totalSize - chunkBase);
		const row = storage.sql
			.exec<{ bytes: ArrayBuffer | null; dataBytes: number }>(
				"SELECT substr(data, ? + 1, ?) AS bytes, length(data) AS dataBytes FROM packed_export_chunks WHERE export_id = ? AND kind = ? AND ordinal = ?",
				inChunkOffset,
				count,
				exportId,
				kind,
				rowOrdinal,
			)
			.toArray()[0];
		if (!row || row.dataBytes !== expectedChunkBytes || !row.bytes)
			throw new PackedExportSourceFailure();
		const rangeBytes = new Uint8Array(row.bytes);
		if (rangeBytes.byteLength !== count) throw new PackedExportSourceFailure();
		result.set(rangeBytes, copied);
		copied += count;
	}
	return result;
}

/** Split one encoded member or multipart remainder into row-safe chunks. */
function splitExportChunks(
	exportId: string,
	kind: "manifest" | "pending",
	bytes: Uint8Array,
): ExportChunkRow[] {
	const rows: ExportChunkRow[] = [];
	for (
		let offset = 0, ordinal = 0;
		offset < bytes.byteLength;
		offset += PACKED_EXPORT_CHUNK_DATA_BYTES, ordinal += 1
	) {
		const data = bytes.slice(
			offset,
			Math.min(offset + PACKED_EXPORT_CHUNK_DATA_BYTES, bytes.byteLength),
		);
		assertExportChunkRowSize(exportId, kind, ordinal, data.byteLength);
		rows.push({ exportId, kind, ordinal, data });
	}
	return rows;
}

/** Insert chunk rows in statements that stay under SQLite's bound-parameter limit. */
function insertExportChunks(
	tx: PackedExportTransaction,
	rows: readonly ExportChunkRow[],
): void {
	for (
		let offset = 0;
		offset < rows.length;
		offset += SNAPSHOT_CHUNK_INSERT_BATCH
	) {
		const batch = rows.slice(offset, offset + SNAPSHOT_CHUNK_INSERT_BATCH);
		tx.insert(packedExportChunks)
			.values(
				batch.map(({ exportId, kind, ordinal, data }) => ({
					exportId,
					kind,
					ordinal,
					data,
				})),
			)
			.run();
	}
}

/**
 * Copy only pruned current text payloads into their immutable export snapshot rows.
 *
 * Each file gets its own statement. A compound `SELECT` is not safe here: SQLite in a Durable
 * Object refuses more than a few `UNION ALL` terms, and that limit is not the bound-parameter limit.
 * A refusal rolls the capture back, so no export of the vault can start.
 */
function insertFrozenTextSources(
	tx: PackedExportTransaction,
	exportId: string,
	filesSnapshot: readonly PackedExportFile[],
): void {
	for (const file of filesSnapshot) {
		if (file.sourceType !== "snapshot_text") continue;
		assertExportChunkRowSize(exportId, "source", file.ordinal, file.size);
		tx.run(
			sql`INSERT INTO packed_export_chunks (export_id, kind, ordinal, data) SELECT ${exportId}, 'source', ${file.ordinal}, CAST(content AS BLOB) FROM files WHERE path = ${file.path} AND deleted = 0 AND content IS NOT NULL`,
		);
	}
}

/** Include encoded keys, scalar fields, and conservative SQLite record overhead in row bounds. */
function assertExportChunkRowSize(
	exportId: string,
	kind: string,
	ordinal: number,
	dataBytes: number,
): void {
	const encoder = new TextEncoder();
	const rowBytes =
		encoder.encode(exportId).byteLength +
		encoder.encode(kind).byteLength +
		encoder.encode(String(ordinal)).byteLength +
		dataBytes +
		PACKED_EXPORT_CHUNK_ROW_OVERHEAD_BYTES;
	if (
		!Number.isSafeInteger(dataBytes) ||
		dataBytes < 0 ||
		dataBytes > PACKED_EXPORT_CHUNK_DATA_BYTES ||
		rowBytes > SQLITE_ROW_BYTE_LIMIT
	)
		throw new PackedExportLimitFailure();
}

/** Validate contiguous manifest or pending chunks and their estimated complete row sizes. */
function validateChunkLengths(
	exportId: string,
	kind: "manifest" | "pending",
	rows: readonly { ordinal: number; dataBytes: number }[],
	totalBytes: number,
): void {
	const expectedCount = Math.ceil(totalBytes / PACKED_EXPORT_CHUNK_DATA_BYTES);
	if (
		!Number.isSafeInteger(totalBytes) ||
		totalBytes < 0 ||
		rows.length !== expectedCount
	)
		throw new Error(`Invalid packed export ${kind} chunk count`);
	for (const [index, row] of rows.entries()) {
		const expectedBytes = Math.min(
			PACKED_EXPORT_CHUNK_DATA_BYTES,
			totalBytes - index * PACKED_EXPORT_CHUNK_DATA_BYTES,
		);
		if (row.ordinal !== index || row.dataBytes !== expectedBytes)
			throw new Error(`Invalid packed export ${kind} chunk sequence`);
		assertExportChunkRowSize(exportId, kind, row.ordinal, row.dataBytes);
	}
}

/** Verify that each frozen-text source chunk matches its captured file row. */
function validateFrozenSourceChunks(
	tx: PackedExportTransaction,
	exportId: string,
	filesSnapshot: readonly PackedExportFile[],
): void {
	const actual = tx
		.select({
			ordinal: packedExportChunks.ordinal,
			dataBytes: sql<number>`length(${packedExportChunks.data})`,
		})
		.from(packedExportChunks)
		.where(
			and(
				eq(packedExportChunks.exportId, exportId),
				eq(packedExportChunks.kind, "source"),
			),
		)
		.orderBy(asc(packedExportChunks.ordinal))
		.all();
	const expected = filesSnapshot
		.filter((file) => file.sourceType === "snapshot_text")
		.map(({ ordinal, size }) => ({ ordinal, dataBytes: size }));
	if (actual.length !== expected.length)
		throw new Error(
			"Packed export frozen text sources differ from its snapshot",
		);
	for (const [index, row] of actual.entries()) {
		const file = expected[index];
		if (
			!file ||
			row.ordinal !== file.ordinal ||
			row.dataBytes !== file.dataBytes
		)
			throw new Error(
				"Packed export frozen text source size differs from its snapshot",
			);
		assertExportChunkRowSize(exportId, "source", row.ordinal, row.dataBytes);
	}
}

/** Parse one persisted source choice without accepting a future storage spelling. */
function parseSourceType(value: string): PackedExportFile["sourceType"] {
	if (
		value === "revision_text" ||
		value === "revision_blob" ||
		value === "snapshot_text" ||
		value === "snapshot_blob"
	)
		return value;
	throw new Error("Invalid packed export source type");
}

/** Load and validate one persisted export row with bounded manifest and remainder chunks. */
function loadWork(
	tx: PackedExportTransaction,
	row: typeof packedExports.$inferSelect | undefined,
): PackedExportWork {
	if (!row) throw new Error("Packed export row disappeared");
	const active = row.status === "queued" || row.status === "uploading";
	const filesSnapshot = tx
		.select()
		.from(packedExportFiles)
		.where(eq(packedExportFiles.exportId, row.id))
		.orderBy(asc(packedExportFiles.ordinal))
		.all()
		.map(({ exportId: _exportId, ...file }) => ({
			...file,
			sourceType: parseSourceType(file.sourceType),
		}));
	const manifestChunks = tx
		.select({
			ordinal: packedExportChunks.ordinal,
			dataBytes: sql<number>`length(${packedExportChunks.data})`,
		})
		.from(packedExportChunks)
		.where(
			and(
				eq(packedExportChunks.exportId, row.id),
				eq(packedExportChunks.kind, "manifest"),
			),
		)
		.orderBy(asc(packedExportChunks.ordinal))
		.all();
	const pendingChunks = tx
		.select({
			ordinal: packedExportChunks.ordinal,
			data: packedExportChunks.data,
		})
		.from(packedExportChunks)
		.where(
			and(
				eq(packedExportChunks.exportId, row.id),
				eq(packedExportChunks.kind, "pending"),
			),
		)
		.orderBy(asc(packedExportChunks.ordinal))
		.all();
	const allChunkKinds = tx
		.select({ kind: packedExportChunks.kind })
		.from(packedExportChunks)
		.where(eq(packedExportChunks.exportId, row.id))
		.all();
	let pendingPart: Uint8Array = new Uint8Array();
	if (active) {
		validateChunkLengths(row.id, "manifest", manifestChunks, row.manifestSize);
		const pendingRows = pendingChunks.map(({ ordinal, data }) => ({
			ordinal,
			dataBytes: data.byteLength,
		}));
		const pendingSize = pendingRows.reduce(
			(total, item) => total + item.dataBytes,
			0,
		);
		validateChunkLengths(row.id, "pending", pendingRows, pendingSize);
		if (pendingSize >= EXPORT_PART_BYTES)
			throw new Error("Packed export remainder exceeds its multipart bound");
		pendingPart = concatenate(
			pendingChunks.map(({ data }) => Uint8Array.from(data)),
			pendingSize,
		);
		if (
			filesSnapshot.length > MAX_EXPORT_FILE_COUNT ||
			filesSnapshot.some((file, index) => file.ordinal !== index)
		)
			throw new Error("Packed export snapshot ordinals are invalid");
		validateFrozenSourceChunks(tx, row.id, filesSnapshot);
	} else if (
		filesSnapshot.length !== 0 ||
		manifestChunks.length !== 0 ||
		pendingChunks.length !== 0 ||
		allChunkKinds.length !== 0
	) {
		throw new Error("Terminal packed export retains source data");
	}
	const parts = parseParts(row.completedParts);
	const failure = row.error
		? ExportFailureSchema.parse({ kind: row.error })
		: null;
	const operation = ExportOperationResultSchema.parse({
		epoch: row.epoch,
		created_at: row.createdAt,
		status: row.status,
		size: row.size,
		failure,
	});
	return {
		...operation,
		id: row.id,
		objectKey: row.objectKey,
		startedAt: row.startedAt,
		uploadId: row.uploadId,
		manifestSize: row.manifestSize,
		files: filesSnapshot,
		zipState: row.zipState,
		pendingPart,
		completedParts: parts,
	};
}

/** Parse exact R2 multipart receipts from persisted JSON without accepting unknown fields. */
function parseParts(value: string): PackedExportPart[] {
	const parsed: unknown = JSON.parse(value);
	if (!Array.isArray(parsed))
		throw new Error("Invalid packed export part list");
	const parts: PackedExportPart[] = [];
	for (const [index, part] of parsed.entries()) {
		if (
			typeof part !== "object" ||
			part === null ||
			!("partNumber" in part) ||
			!("etag" in part) ||
			part.partNumber !== index + 1 ||
			typeof part.etag !== "string" ||
			part.etag.length === 0 ||
			Object.keys(part).length !== 2
		)
			throw new Error("Invalid packed export part receipt");
		parts.push({ partNumber: part.partNumber, etag: part.etag });
	}
	return parts;
}

/** Read a required string from SQLite vault metadata. */
function readMeta(tx: PackedExportTransaction, key: string): string {
	const row = tx.select().from(meta).where(eq(meta.key, key)).all()[0];
	if (!row || typeof row.value !== "string")
		throw new Error(`Missing vault metadata: ${key}`);
	return row.value;
}

/** Read one canonical nonnegative integer counter from SQLite metadata. */
function readMetaCounter(tx: PackedExportTransaction, key: string): number {
	const value = Number(readMeta(tx, key));
	if (!Number.isSafeInteger(value) || value < 0)
		throw new Error(`Invalid vault metadata counter: ${key}`);
	return value;
}

/** Concatenate one bounded R2 range response after exact byte-count checks. */
function concatenate(chunks: Uint8Array[], size: number): Uint8Array {
	const result = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		result.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return result;
}
