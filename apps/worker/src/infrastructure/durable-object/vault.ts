import { DurableObject } from "cloudflare:workers";
import type {
	AdmissionCompletion,
	AdmissionFinishResult,
	AdmissionResult,
	AdmissionRoute,
	AuthorizationContext,
	BlobAuthorizationResult,
	BlobGcCleanup,
	BlobGcPreview,
	BlobGcReportConfirmation,
	BlobGcStatus,
	ClientKind,
	CurrentEpochOperation,
	CurrentEpochResult,
	ExportListPage,
	ExportOperationResult,
	FileFailure,
	GuideReadOptions,
	HistoryRequest,
	HistoryUpperResponse,
	IdempotencyKey,
	MemoryBindingChoices,
	MemoryEnrollmentResult,
	MemoryOwnerAction,
	MemoryOwnerIssues,
	MemoryOwnerState,
	MetadataBatchRequest,
	MetadataBatchResponse,
	NoteQueryRequest,
	NoteQueryResponse,
	OperationDescriptor,
	OperationIntent,
	OwnerActivityDetail,
	OwnerActivityPage,
	RenameReservation,
	TextMutationBeginResult,
	TextMutationIntent,
	TextMutationResult,
	TextReadRequest,
	TextReadResult,
	TransferGrantIssueResult,
	TransferGrantLookupResult,
	VaultReadResponse,
	VaultSearchRequest,
	VaultSearchResponse,
} from "@vaultwire/protocol";
import {
	BeginClientConsentRequestSchema,
	ClientGenerationSchema,
	FeedPreparationObservationSchema,
	GuideReadOptionsSchema,
	GuideTokensInputSchema,
	ListClientGrantsRequestSchema,
	ListClientGrantsResultSchema,
	ListClientsRequestSchema,
	ListClientsResultSchema,
	MeasurementHistoryResponseSchema,
	MeasurementResponseSchema,
	MemoryAuthorizationContextSchema,
	MemoryCaptureRequestSchema,
	MemoryEnrollmentRequestSchema,
	MemoryHandshakeRequestSchema,
	type MemoryImportCountAnswer,
	type MemoryImportSelection,
	type MemoryImportStageOutcome,
	MemoryImportStageRequestSchema,
	MemoryOwnerActionSchema,
	MemoryRecallRequestSchema,
	MemoryRecallToolInputSchema,
	MemoryRemoteSchema,
	normalizeGitRemote,
	OwnerCsrfConsumeRequestSchema,
	OwnerMeasurementHistoryRequestSchema,
	OwnerMeasurementsRequestSchema,
	type OwnerPreferences,
	OwnerPreferencesReadRequestSchema,
	OwnerPreferencesSchema,
	OwnerPreferencesWriteRequestSchema,
	type OwnerPreferencesWriteResult,
	OwnerPreferencesWriteResultSchema,
	RegisterClientGrantRequestSchema,
	RegisterMemoryGrantRequestSchema,
	RenameClientRequestSchema,
	RequestObservationSchema,
	RevokeClientRequestSchema,
	type StorageUsage,
	StorageUsageSchema,
	TransferGrantIssueRequestSchema,
} from "@vaultwire/protocol";
import { AdmissionDenied } from "@worker/application/admission";
import { BlobGcService } from "@worker/application/blob-gc";
import { BLOB_GC_HELD_RETRY_SECONDS } from "@worker/application/blob-gc-guard";
import { PackedExportService } from "@worker/application/export";
import { FileOperationDenied } from "@worker/application/files";
import {
	type FolderGuideConfig,
	type GuideReadSelection,
	type GuideWriteGate,
	guideRecordKey,
	parseFolderGuideConfig,
} from "@worker/application/folder-guides";
import {
	deliverGuideToken,
	GuideTokenKeyCache,
	verifyGuideTokens,
} from "@worker/application/guide-tokens";
import type { ImmutableFileCommand } from "@worker/application/history";
import {
	createMeasurementHistory,
	type MeasurementHistoryGateway,
} from "@worker/application/measurement-history";
import {
	createMeasurementGateway,
	type MeasurementGateway,
} from "@worker/application/measurements";
import type {
	MemoryHandshakeOutcome,
	MemoryRecallReply,
	MemoryReply,
} from "@worker/application/memory";
import { memoryUuidV7 } from "@worker/application/memory-capture";
import { MemoryInFlight } from "@worker/application/memory-in-flight";
import { MemoryIndexSchedule } from "@worker/application/memory-index-schedule";
import {
	type ImportOutcome,
	type MemoryAdminView,
	type MemoryClientRevocation,
	type MemoryDeletion,
	type MemoryDeletionOutcome,
	type MemoryOwnerActionOutcome,
	type MemoryRecordsView,
	parseMemoryDeletion,
} from "@worker/application/memory-owner";
import type { MemorySemanticPorts } from "@worker/application/memory-semantic";
import {
	readOwnerActivityDetail,
	readOwnerActivityPage,
} from "@worker/application/owner-activity";
import {
	createOwnerPreferences,
	type OwnerPreferencesGateway,
} from "@worker/application/owner-preferences";
import type { Env } from "@worker/env";
import { isMemoryEnabled } from "@worker/infrastructure/auth/oauth";
import { cloudflareMemorySemantic } from "@worker/infrastructure/cloudflare/memory-semantic";
import { R2BlobGcStore } from "@worker/infrastructure/r2/blob-gc";
import { R2BlobStore } from "@worker/infrastructure/r2/blobs";
import { R2PackedArchiveStore } from "@worker/infrastructure/r2/packed-export";
import { SqliteAdmissionAuthority } from "@worker/infrastructure/sqlite/admission";
import { SqliteBlobGcStore } from "@worker/infrastructure/sqlite/blob-gc";
import { SQLITE_CAPACITY_LIMITS } from "@worker/infrastructure/sqlite/capacity";
import { SqliteClientRegistry } from "@worker/infrastructure/sqlite/clients";
import { SqliteMeasurementHistoryStore } from "@worker/infrastructure/sqlite/measurement-history";
import { SqliteMeasurementsStore } from "@worker/infrastructure/sqlite/measurements";
import { SqliteMemoryAuthority } from "@worker/infrastructure/sqlite/memory";
import { SqliteMemoryCapture } from "@worker/infrastructure/sqlite/memory-capture";
import { SqliteMemoryImport } from "@worker/infrastructure/sqlite/memory-import";
import { SqliteMemoryImportOwner } from "@worker/infrastructure/sqlite/memory-import-owner";
import { SqliteMemoryIndexer } from "@worker/infrastructure/sqlite/memory-indexer";
import { SqliteMemoryOwner } from "@worker/infrastructure/sqlite/memory-owner";
import { MemoryProjection } from "@worker/infrastructure/sqlite/memory-projection";
import { SqliteMemoryRecall } from "@worker/infrastructure/sqlite/memory-recall";
import { SqliteMemoryRecords } from "@worker/infrastructure/sqlite/memory-records";
import { SqliteMutationCoordinator } from "@worker/infrastructure/sqlite/mutations";
import { SqliteNoteQueryStore } from "@worker/infrastructure/sqlite/note-query";
import { SqliteOwnerActivity } from "@worker/infrastructure/sqlite/owner-activity";
import { SqliteOwnerPreferencesStore } from "@worker/infrastructure/sqlite/owner-preferences";
import { SqlitePackedExportStore } from "@worker/infrastructure/sqlite/packed-exports";
import { SqliteReadStore } from "@worker/infrastructure/sqlite/reads";
import { SqliteRetentionStore } from "@worker/infrastructure/sqlite/retention";
import {
	generateEpoch,
	initializeVaultStorage,
} from "@worker/infrastructure/sqlite/schema";
import { SqliteSearchStore } from "@worker/infrastructure/sqlite/search";
import { SqliteStorageUse } from "@worker/infrastructure/sqlite/storage-use";
import { SqliteTextStore } from "@worker/infrastructure/sqlite/text-files";
import { SqliteTransferGrants } from "@worker/infrastructure/sqlite/transfer-grants";

/** Return structured native policy failures and propagate uncertain storage faults. */
function nativeReadFailure(error: unknown): {
	ok: false;
	failure: FileFailure;
} {
	if (error instanceof AdmissionDenied || error instanceof FileOperationDenied)
		return { ok: false, failure: error.failure };
	throw error;
}

/** Fixed log text of a refused blob cleanup. It holds no stored data. */
const BLOB_GC_REFUSED_LOG =
	"blob cleanup refused: this is not the configured vault object";
/** Longest age in milliseconds of the kept storage use before a read measures again. */
const STORAGE_USE_MAX_AGE_MS = 600_000;
/** Delay between bounded maintenance batches after an alarm finds more work. */
const RETENTION_CONTINUATION_MS = 60_000;
/**
 * Shortest time between two retention scans when the last one left no work, in milliseconds. The
 * scan reads the whole history and blocks the vault, so frequent index alarms must not repeat it.
 */
const RETENTION_IDLE_MS = 60_000;
/** Delay before the next bounded packed-export alarm step. */
const EXPORT_CONTINUATION_MS = 1_000;
/** UTC hour for the next full retention cycle after a batch completes. */
const RETENTION_NIGHTLY_HOUR_UTC = 3;

/** Return the next 03:00 UTC maintenance deadline, never the current instant. */
function nextRetentionNightly(now: number): number {
	const next = new Date(now);
	next.setUTCHours(RETENTION_NIGHTLY_HOUR_UTC, 0, 0, 0);
	if (next.getTime() <= now) next.setUTCDate(next.getUTCDate() + 1);
	return next.getTime();
}

/**
 * Build the memory projection of one Vault from its deployment variables. It is active only when
 * `MEMORY_ENABLED` is exactly `"true"`, the same rule as the memory OAuth resource. Otherwise
 * ordinary writes under the memory root write no memory row, issue or outbox entry. The vector
 * environment is `SERVICE_ORIGIN`. When it is unset or empty, the projection gets `undefined` and
 * writes only one `configuration` issue. `onVectorWork` runs each time the projection opens an
 * outbox row (see `MemoryProjectionPorts`).
 */
export function createVaultMemoryProjection(
	env: Pick<Env, "MEMORY_ENABLED" | "SERVICE_ORIGIN">,
	onVectorWork?: () => void,
): MemoryProjection {
	return new MemoryProjection({
		enabled: isMemoryEnabled(env),
		environment: env.SERVICE_ORIGIN || undefined,
		now: Date.now,
		newIssueId: () => crypto.randomUUID(),
		onVectorWork,
	});
}

/**
 * Parse `MCP_FOLDER_GUIDE_NAME` once for one Vault instance. An invalid value writes one
 * content-free `guide_config_invalid` line to `console.error` and never logs the value itself.
 */
export function createFolderGuideConfig(
	env: Pick<Env, "MCP_FOLDER_GUIDE_NAME">,
): FolderGuideConfig {
	const config = parseFolderGuideConfig(env.MCP_FOLDER_GUIDE_NAME);
	if (config.kind === "invalid")
		console.error(JSON.stringify({ event: "guide_config_invalid" }));
	return config;
}

/** SQLite-backed authority and alarm owner for one isolated vault id. */
export class Vault extends DurableObject<Env> {
	/** Blocks request dispatch until fresh native alarm scheduling completes. */
	private readonly initialization: Promise<void>;
	private readonly admissionAuthority: SqliteAdmissionAuthority;
	private readonly clientRegistry: SqliteClientRegistry;
	/** Memory enrollment, project binding and handshake authority (schema 11). */
	private readonly memoryAuthority: SqliteMemoryAuthority;
	/** Owner revision, semantic budget and grant kill switches (schema 12). */
	private readonly memoryOwner: SqliteMemoryOwner;
	/** Current memory records for the owner record pages, and their deletion. */
	private readonly memoryRecords: SqliteMemoryRecords;
	/** Memory capture: one transaction per capture, with the shared memory projection. */
	private readonly memoryCaptureStore: SqliteMemoryCapture;
	/** Unpublished project items share the capture slot, not its receipts. */
	private readonly memoryImportStore: SqliteMemoryImport;
	/** Only the Access owner can read or consume staged items. */
	private readonly importOwner: SqliteMemoryImportOwner;
	/** Literal recall over the registry, with the recall counts. */
	private readonly memoryRecallStore: SqliteMemoryRecall;
	/**
	 * Workers AI and Vectorize ports of the semantic memory path, or `null` when a binding is
	 * missing. Then recall is literal-only and the indexer does nothing.
	 */
	private readonly memorySemantic: MemorySemanticPorts | null;
	/** Outbox indexer of the semantic memory index. The alarm runs one batch per run. */
	private readonly memoryIndexer: SqliteMemoryIndexer;
	/** Alarm times of the indexer: the short wait, the spacing and the wait after a failure. */
	private readonly memoryIndexSchedule = new MemoryIndexSchedule();
	/** True while an indexer alarm request of {@link noteMemoryIndexWork} is not done. */
	private memoryIndexAlarmPending = false;
	/**
	 * Random ID of this Vault instance. The external-call ledger tags each call with it, so a new
	 * instance can tell the calls of an older instance, which never settle.
	 */
	private readonly instanceId = crypto.randomUUID();
	private readonly mutationCoordinator: SqliteMutationCoordinator;
	private readonly textStore: SqliteTextStore;
	private readonly measurementStore: SqliteMeasurementsStore;
	private readonly measurementGateway: MeasurementGateway;
	/** Hourly measurement history: one row for each UTC hour, kept for 30 days. */
	private readonly measurementHistory: MeasurementHistoryGateway;
	/** Read-only feed and revision storage of the owner activity read. */
	private readonly ownerActivity: SqliteOwnerActivity;
	private readonly ownerPreferences: OwnerPreferencesGateway;
	private readonly readStore: SqliteReadStore;
	private readonly searchStore: SqliteSearchStore;
	/** Runs structured frontmatter queries over the authoritative `files` table. */
	private readonly noteQueryStore: SqliteNoteQueryStore;
	/** Applies one bounded SQLite retention batch for each native alarm. */
	private readonly retentionStore: SqliteRetentionStore;
	/**
	 * Unix milliseconds of the last retention batch when it left no work, else `null`. It lives in
	 * instance memory, so a new instance scans at its first alarm.
	 */
	private retentionIdleSince: number | null = null;
	/** Captures pinned export cuts and advances bounded ZIP output through native alarms. */
	private readonly packedExportService: PackedExportService;
	/** Marks unreachable blobs before bounded R2 deletion and publication-fence changes. */
	private readonly blobGcService: BlobGcService;
	/** Cleanup facts, automatic plan and retry state of the blob collection, in SQLite. */
	private readonly blobGcStore: SqliteBlobGcStore;
	/** Reader of the backups that the storage still keeps. */
	private readonly storageUseStore: SqliteStorageUse;
	/** The last measurement of the storage use, or `null` before the first one. */
	private storageUseCache: StorageUsage | null = null;
	/** Signed one-use attachment transfer grants (schema 14), keyed by token hash. */
	private readonly transferGrants: SqliteTransferGrants;
	/** Folder-guide configuration, parsed once from `MCP_FOLDER_GUIDE_NAME` at construction. */
	private readonly folderGuides: FolderGuideConfig;
	/** Imported guide token key of this instance, cached by its stored text value. */
	private readonly guideTokenKeys = new GuideTokenKeyCache();

	/**
	 * The constructor creates fresh storage or validates existing storage synchronously in one transaction.
	 * It throws on incompatible state without repair or identity replacement.
	 *
	 * It then wires shared admission, mutation coordination, and inline text operations. It parses
	 * the folder-guide configuration once and logs an invalid one (see {@link createFolderGuideConfig}).
	 */
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		this.folderGuides = createFolderGuideConfig(env);
		initializeVaultStorage(
			ctx.storage,
			() =>
				generateEpoch((bytes) => {
					bytes.set(crypto.getRandomValues(new Uint8Array(16)));
					return bytes;
				}),
			Date.now,
		);
		this.clientRegistry = new SqliteClientRegistry(ctx.storage, Date.now);
		this.memoryAuthority = new SqliteMemoryAuthority(
			ctx.storage,
			Date.now,
			() =>
				Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
					byte.toString(16).padStart(2, "0"),
				).join(""),
		);
		this.memoryOwner = new SqliteMemoryOwner(ctx.storage, Date.now);
		this.measurementStore = new SqliteMeasurementsStore(ctx.storage);
		this.measurementGateway = createMeasurementGateway(this.measurementStore);
		this.measurementHistory = createMeasurementHistory(
			new SqliteMeasurementHistoryStore(ctx.storage),
		);
		this.ownerActivity = new SqliteOwnerActivity(ctx.storage);
		this.ownerPreferences = createOwnerPreferences(
			new SqliteOwnerPreferencesStore(ctx.storage),
		);
		this.admissionAuthority = new SqliteAdmissionAuthority(ctx.storage, {
			now: Date.now,
			newTicketId: () =>
				Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
					byte.toString(16).padStart(2, "0"),
				).join(""),
			// An invalid configuration counts as on, so a legacy admission without a route fails
			// closed instead of passing a gate that it never met.
			guidesEnabled: () => this.folderGuides.kind !== "off",
		});
		const memoryProjection = createVaultMemoryProjection(env, () =>
			this.noteMemoryIndexWork(),
		);
		this.mutationCoordinator = new SqliteMutationCoordinator(
			ctx.storage,
			this.admissionAuthority,
			{
				now: Date.now,
				memory: memoryProjection,
			},
		);
		this.memoryRecords = new SqliteMemoryRecords(
			ctx.storage,
			memoryProjection,
			Date.now,
		);
		const memoryInFlight = new MemoryInFlight();
		this.memorySemantic = cloudflareMemorySemantic(env);
		this.memoryIndexer = new SqliteMemoryIndexer(ctx.storage, {
			projection: memoryProjection,
			semantic: this.memorySemantic,
			now: Date.now,
			instanceId: this.instanceId,
		});
		this.memoryRecallStore = new SqliteMemoryRecall(ctx.storage, {
			projection: memoryProjection,
			now: Date.now,
			inFlight: memoryInFlight,
			semantic: this.memorySemantic,
			instanceId: this.instanceId,
		});
		const capturePorts = {
			projection: memoryProjection,
			now: Date.now,
			inFlight: memoryInFlight,
			newMemoryId: () =>
				memoryUuidV7(Date.now(), (bytes) => {
					bytes.set(crypto.getRandomValues(new Uint8Array(bytes.length)));
					return bytes;
				}),
		};
		this.memoryCaptureStore = new SqliteMemoryCapture(
			ctx.storage,
			capturePorts,
		);
		this.importOwner = new SqliteMemoryImportOwner(
			ctx.storage,
			this.memoryCaptureStore,
			Date.now,
		);
		this.memoryImportStore = new SqliteMemoryImport(ctx.storage, {
			...capturePorts,
			isRevoked: (grant) => this.memoryAuthority.isRevoked(grant),
			captureEnabled: (grant) =>
				this.memoryOwner.controls(grant).capture_enabled,
		});
		this.readStore = new SqliteReadStore(ctx.storage, this.admissionAuthority, {
			now: Date.now,
		});
		this.searchStore = new SqliteSearchStore(
			ctx.storage,
			this.admissionAuthority,
		);
		this.noteQueryStore = new SqliteNoteQueryStore(
			ctx.storage,
			this.admissionAuthority,
		);
		this.retentionStore = new SqliteRetentionStore(ctx.storage);
		this.transferGrants = new SqliteTransferGrants(
			ctx.storage,
			this.admissionAuthority,
			Date.now,
		);
		this.packedExportService = new PackedExportService(
			new SqlitePackedExportStore(ctx.storage, new R2BlobStore(env.R2_BUCKET)),
			new R2PackedArchiveStore(env.BACKUP_BUCKET),
		);
		const blobGcRepository = new SqliteBlobGcStore(ctx.storage);
		blobGcRepository.markInterruptedDeleteUnknown();
		this.blobGcStore = blobGcRepository;
		this.storageUseStore = new SqliteStorageUse(ctx.storage);
		this.blobGcService = new BlobGcService(
			blobGcRepository,
			new R2BlobGcStore(env.R2_BUCKET),
		);
		this.initialization = ctx.blockConcurrencyWhile(async () => {
			const alarm = await ctx.storage.getAlarm();
			const exportPending = await this.packedExportService.hasPending();
			if (this.isConfiguredVault()) await this.resetObsoleteCleanup(true);
			const gcStatus = await this.blobGcService.status();
			// An object that is not the configured one never continues a run.
			const gcPending =
				this.isConfiguredVault() &&
				gcStatus.phase !== "idle" &&
				gcStatus.delete_state === "idle";
			const memoryPending = this.mutationCoordinator.memoryReconcilePending();
			const workPending =
				exportPending ||
				gcPending ||
				memoryPending ||
				this.memoryIndexer.hasFillWork();
			if (alarm === null || workPending)
				await ctx.storage.setAlarm(
					workPending ? Date.now() + 1 : nextRetentionNightly(Date.now()),
				);
		});
		this.textStore = new SqliteTextStore(
			ctx.storage,
			this.mutationCoordinator,
			{
				now: Date.now,
				blobStore: new R2BlobStore(env.R2_BUCKET),
				admissions: this.admissionAuthority,
				blobHolds: this.blobGcService.holds,
			},
		);
	}

	/**
	 * Run one retention ({@link runRetentionBatch}), export, blob-GC, memory reconcile and memory
	 * index batch, then schedule continuation or the next nightly cycle. The blob-GC step
	 * ({@link continueBlobGc}) runs only in the configured Vault object. It starts the automatic
	 * cleanup only while the deployment enables it, and it waits longer after each failed step.
	 * The memory index batch
	 * runs last, so it never delays the other work. Its next time ({@link MemoryIndexSchedule}) can bring the alarm earlier: at
	 * least one second from now, or 60 seconds after a failed call. An event that runs while a
	 * batch waits, such as a capture, can request its own alarm. The schedule never delays that
	 * request, also after a failed batch.
	 */
	async alarm(): Promise<void> {
		await this.initialization;
		const now = Date.now();
		try {
			const retentionMore = this.runRetentionBatch(now);
			const exportsPending = await this.packedExportService.runBatch(now);
			const gcNext = await this.continueBlobGc(now);
			const memoryMore = this.mutationCoordinator.reconcileMemoryBatch();
			const indexDue = await this.runMemoryIndexBatch();
			const other = exportsPending
				? now + EXPORT_CONTINUATION_MS
				: retentionMore || memoryMore
					? now + RETENTION_CONTINUATION_MS
					: nextRetentionNightly(now);
			const next = gcNext === null ? other : Math.min(other, gcNext);
			await this.scheduleAlarmBy(
				indexDue === null ? next : Math.min(next, indexDue),
			);
		} catch (error) {
			await this.scheduleAlarmBy(now + RETENTION_CONTINUATION_MS);
			throw error;
		}
	}

	/**
	 * Run one retention batch and return whether work remains. Within {@link RETENTION_IDLE_MS} of
	 * a batch that left no work it runs nothing and returns `false`, except when a nightly time
	 * passed since that batch. So index alarms do not repeat the scan, and no nightly run is lost.
	 * The batch also deletes one bounded batch of measurement hours older than 30 days.
	 */
	private runRetentionBatch(now: number): boolean {
		const idle = this.retentionIdleSince;
		if (
			idle !== null &&
			now < idle + RETENTION_IDLE_MS &&
			now < nextRetentionNightly(idle)
		)
			return false;
		const historyMore = this.retentionStore.runBatch(now).more;
		// Both batches always run: a retention backlog must not delay the prune of the hours.
		const hoursMore = this.pruneMeasurementHours(now);
		const more = historyMore || hoursMore;
		this.retentionIdleSince = more ? null : now;
		return more;
	}

	/**
	 * Delete one bounded batch of measurement hours older than 30 days, and give `true` when
	 * older hours remain. A failure logs a fixed text and gives `false`, so it never stops the
	 * other work of the alarm. The next retention batch tries again.
	 */
	private pruneMeasurementHours(now: number): boolean {
		try {
			return this.measurementHistory.prune(now);
		} catch {
			console.warn("measurement history prune failed");
			return false;
		}
	}

	/** Start one Access-authorized idempotent export and request its first alarm step. */
	async startPackedExport(
		ownerSubject: string,
		createdAt: string,
	): Promise<ExportOperationResult | null> {
		if (!this.isConfiguredOwner(ownerSubject)) return null;
		await this.initialization;
		const result = await this.packedExportService.start(createdAt, Date.now());
		if (!result) return null;
		if (result.status === "queued" || result.status === "uploading")
			await this.ctx.storage.setAlarm(Date.now() + 1);
		return result;
	}

	/** Start one scheduled export only when no queued or uploading export owns the vault. */
	async startScheduledPackedExport(
		createdAt: string,
	): Promise<ExportOperationResult | null> {
		await this.initialization;
		const result = await this.packedExportService.start(
			createdAt,
			Date.now(),
			true,
		);
		if (result?.status === "queued" || result?.status === "uploading")
			await this.ctx.storage.setAlarm(Date.now() + 1);
		return result;
	}

	/** List completed archives for the verified owner without exposing bucket keys. */
	async listPackedExports(
		ownerSubject: string,
	): Promise<ExportOperationResult[] | null> {
		if (!this.isConfiguredOwner(ownerSubject)) return null;
		await this.initialization;
		return [...(await this.packedExportService.list())];
	}

	/**
	 * Give one page of export runs in each state with the totals of each
	 * completed archive, without exposing bucket keys. The time of the read decides which
	 * archives the bucket rule removed. `input` is an `ExportListPageRequest`,
	 * and an invalid one throws. Gives `null` to a subject that is not the configured owner.
	 * The read changes no row.
	 */
	async listPackedExportPage(
		ownerSubject: string,
		input: unknown,
	): Promise<ExportListPage | null> {
		if (!this.isConfiguredOwner(ownerSubject)) return null;
		await this.initialization;
		return this.packedExportService.listPage(input, Date.now());
	}

	/** Stream one completed owner archive only when its export status and size match. */
	async getPackedExportDownload(
		ownerSubject: string,
		epoch: string,
		createdAt: string,
	): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null> {
		if (!this.isConfiguredOwner(ownerSubject)) return null;
		await this.initialization;
		return this.packedExportService.getDownload(`${epoch}:${createdAt}`);
	}

	/**
	 * Tell if this object is the Vault object of the configured name. Each Vault object of the
	 * namespace uses one blob bucket without a prefix for each object, and an object knows only
	 * its own references. So only the configured object may list, mark or delete blobs: another
	 * object, such as one from before a rename, would remove blobs that the configured one needs.
	 * Without a configured name, no object is the configured one.
	 */
	private isConfiguredVault(): boolean {
		const name = this.env.VAULT_OBJECT_NAME;
		if (!name) return false;
		return this.ctx.id.equals(this.env.VAULTS.idFromName(name));
	}

	/**
	 * Tell if this object may run blob cleanup ({@link isConfiguredVault}). A refusal logs a
	 * fixed text. The caller then reads no inventory, writes no mark and deletes nothing.
	 */
	private blobGcAllowed(): boolean {
		if (this.isConfiguredVault()) return true;
		console.warn(BLOB_GC_REFUSED_LOG);
		return false;
	}

	/**
	 * Tell if the deployment has the switch of the automatic cleanup on: the Worker variable
	 * `BLOB_GC_AUTOMATIC` equals `"on"`. The switch
	 * alone starts nothing ({@link automaticBlobGcAllowed}).
	 */
	private automaticBlobGcEnabled(): boolean {
		return this.env.BLOB_GC_AUTOMATIC === "on";
	}

	/**
	 * Tell if the deployment confirms that no other vault and no earlier `Vault` object keeps
	 * files in the blob bucket: `BLOB_GC_SHARED_BUCKET_CONFIRMED` equals `"yes"`. This object
	 * knows only its own references, so it cannot check that itself.
	 */
	private sharedBucketConfirmed(): boolean {
		return this.env.BLOB_GC_SHARED_BUCKET_CONFIRMED === "yes";
	}

	/**
	 * Keep the plan across enabled restarts. Otherwise discard it before the bucket write.
	 * Even if that write fails, the next plan gets a different id. At `startup` it changes only
	 * the database: a bucket request that hangs there would block the vault.
	 */
	private async resetObsoleteCleanup(startup = false): Promise<void> {
		if (this.automaticBlobGcAllowed()) return;
		await this.blobGcStore.stopAutomatic(!this.sharedBucketConfirmed());
		if (!startup)
			await this.blobGcService.clearReportConfirmation().catch(() => undefined);
	}

	/** Tell if the service may start a cleanup by itself: the switch and the confirmation. */
	private automaticBlobGcAllowed(): boolean {
		return this.automaticBlobGcEnabled() && this.sharedBucketConfirmed();
	}

	/**
	 * Do the blob-GC work of one alarm, and give the time at which this work needs the next
	 * alarm, or `null` when it needs none.
	 *
	 * An object that is not the configured one does nothing and gives `null`. It logs the
	 * refusal only when it holds a run, so an idle object stays quiet. In the configured object:
	 *
	 * 1. The two settings are read first. Without the confirmation of the bucket
	 *    ({@link sharedBucketConfirmed}), no cleanup runs: the planned time is removed, each
	 *    active run ends before its next step with no more removal, also a run of the owner,
	 *    and no batch runs. With the confirmation and the switch, the automatic cleanup starts
	 *    when its planned time came. That run only reports, except when the owner confirmed
	 *    exactly the stored report ({@link confirmBlobGcReport}). When the switch goes off, the
	 *    report and its confirmation leave. With the confirmation and no switch, the planned time is
	 *    removed and an automatic run ends, and a run of the owner goes on. With the
	 *    confirmation and while no run is active, the guard in the bucket follows the database
	 *    (`BlobGcService.observeDatabase`). Without the confirmation, the alarm does not
	 *    advance the guard position.
	 * 2. A run with an open or unknown delete state gets no batch.
	 * 3. After a failed step, the batch waits for the retry time of the store. At the retry
	 *    limit the alarm stops its tries: the result is `null`.
	 * 4. One bounded batch runs. A run with more work asks for the continuation interval, or
	 *    for its retry time after a failure.
	 */
	private async continueBlobGc(now: number): Promise<number | null> {
		if (!this.isConfiguredVault()) {
			if ((await this.blobGcService.status()).phase !== "idle")
				console.warn(BLOB_GC_REFUSED_LOG);
			return null;
		}
		const confirmed = this.sharedBucketConfirmed();
		await this.resetObsoleteCleanup();
		if (this.automaticBlobGcAllowed()) {
			// The run removes files only for the report that the owner confirmed. When the bucket
			// cannot give the guard, this alarm starts no run: a later alarm tries again.
			const report = await this.blobGcService
				.confirmedReport()
				.catch(() => undefined);
			if (report !== undefined)
				await this.blobGcStore.startAutomatic(
					now,
					nextRetentionNightly(now),
					report,
				);
		}
		const before = await this.blobGcService.status();
		// Without the confirmation the alarm cannot advance a run or the guard position.
		if (!confirmed) return null;
		if (before.phase === "idle") await this.blobGcService.observeDatabase();
		if (before.phase === "idle" || before.delete_state !== "idle") return null;
		const waiting = await this.blobGcStore.retry();
		if (waiting !== null && (waiting.next_at === null || now < waiting.next_at))
			return waiting.next_at;
		const status = await this.blobGcService.collectBatch();
		if (status.phase === "idle" || status.delete_state !== "idle") return null;
		const retry = await this.blobGcStore.retry();
		return retry === null ? now + RETENTION_CONTINUATION_MS : retry.next_at;
	}

	/**
	 * Preview reclaimable blobs without creating or changing durable collection marks. `null`
	 * for another subject and in an object that is not the configured one.
	 */
	async previewBlobGc(ownerSubject: string): Promise<BlobGcPreview | null> {
		if (!this.isConfiguredOwner(ownerSubject)) return null;
		await this.initialization;
		if (!this.blobGcAllowed()) return null;
		return this.blobGcService.preview();
	}

	/**
	 * Return the verified owner's current durable collection phase and mark totals. `null` for
	 * another subject and in an object that is not the configured one.
	 */
	async readBlobGcStatus(ownerSubject: string): Promise<BlobGcStatus | null> {
		if (!this.isConfiguredOwner(ownerSubject)) return null;
		await this.initialization;
		if (!this.blobGcAllowed()) return null;
		return this.blobGcService.status();
	}

	/**
	 * Start or continue one explicitly confirmed collection batch and request its next alarm. An
	 * earlier pending alarm, such as one for the memory index, stays. After a failed step the
	 * alarm request uses the retry time of the store, and at the retry limit it asks for none.
	 * When the delete state is `unknown` for at least the wait of the store, this request
	 * releases the claim, and the batch sends the delete of the same marked hashes again.
	 * `null` for another subject
	 * and in an object that is not the configured one, which starts and continues nothing.
	 *
	 * With `continueOnly`, the request never starts a run: it advances an active run by one
	 * batch, and when no run is active it changes nothing and gives the idle status. So a
	 * request for the next step of a run that ended in the meantime removes nothing.
	 *
	 * `confirm` holds the count and the bytes of the unused files that the owner confirmed. A
	 * run that selects more than the safety limit removes files only with the exact numbers.
	 *
	 * Without the confirmation of the bucket ({@link sharedBucketConfirmed}), the request starts
	 * and continues nothing, releases no claim, and gives the current status. The cleanup facts
	 * tell the owner why.
	 */
	async collectBlobGcBatch(
		ownerSubject: string,
		continueOnly = false,
		confirm?: BlobGcPreview,
	): Promise<BlobGcStatus | null> {
		if (!this.isConfiguredOwner(ownerSubject)) return null;
		await this.initialization;
		if (!this.blobGcAllowed()) return null;
		if (!this.sharedBucketConfirmed()) return this.blobGcService.status();
		// Only this request of the owner releases the claim of an unknown delete state.
		await this.blobGcStore.releaseUnknownClaim(Date.now());
		await this.resetObsoleteCleanup();
		const status = continueOnly
			? await this.blobGcService.collectBatch()
			: await this.blobGcService.startBatch(confirm);
		if (status.phase !== "idle" && status.delete_state === "idle") {
			const retry = await this.blobGcStore.retry();
			if (retry === null)
				await this.requestAlarmWithin(RETENTION_CONTINUATION_MS);
			else if (retry.next_at !== null)
				await this.requestAlarmWithin(
					Math.max(RETENTION_CONTINUATION_MS, retry.next_at - Date.now()),
				);
		}
		return status;
	}

	/**
	 * Accept the current database for the cleanup on a request of the owner, after the guard in
	 * the bucket refused it or did not decode. It moves the guard to the current database,
	 * clears its latch and starts no run. `null` for another subject and in an object that is
	 * not the configured one.
	 */
	async acceptBlobGcDatabase(
		ownerSubject: string,
	): Promise<BlobGcStatus | null> {
		if (!this.isConfiguredOwner(ownerSubject)) return null;
		await this.initialization;
		if (!this.blobGcAllowed()) return null;
		return this.blobGcService.acceptDatabase();
	}

	/**
	 * Store that the owner confirmed the report of the automatic cleanup. `observed` holds the
	 * time and the totals of the report as the console showed them. The confirmation is stored,
	 * in the guard outside the database, only while the deployment lets the automatic cleanup
	 * run and the eligible report of this plan matches. Else `blob_gc_report_changed` tells the owner to
	 * read the newer report. This request starts no run.
	 * `null` for another subject and in an object that is not the configured one.
	 */
	async confirmBlobGcReport(
		ownerSubject: string,
		observed: BlobGcReportConfirmation,
	): Promise<BlobGcStatus | "blob_gc_report_changed" | null> {
		if (!this.isConfiguredOwner(ownerSubject)) return null;
		await this.initialization;
		if (!this.blobGcAllowed()) return null;
		if (!this.automaticBlobGcAllowed()) return "blob_gc_report_changed";
		const report = this.blobGcStore.reportKey();
		if (
			report === null ||
			report.at !== observed.at ||
			report.count !== observed.count ||
			report.bytes !== observed.bytes
		)
			return "blob_gc_report_changed";
		return this.blobGcService.confirmReport(report);
	}

	/**
	 * Give the verified owner the cleanup facts and what uses the storage. Gives `null` to
	 * another subject. The read changes no row.
	 *
	 * The refusal of a database and the held contents come from the guard in the bucket, which
	 * this instance reads one time. When the bucket cannot give the guard, the held count is
	 * `null`.
	 *
	 * The storage use is a kept measurement ({@link storageUse}), so it can be some minutes old.
	 */
	async readStorageFacts(
		ownerSubject: string,
	): Promise<{ cleanup: BlobGcCleanup; usage: StorageUsage } | null> {
		if (!this.isConfiguredOwner(ownerSubject)) return null;
		await this.initialization;
		const guard = await this.blobGcService.guardFacts();
		const cleanup = await this.blobGcStore.cleanup(
			this.automaticBlobGcEnabled(),
			this.sharedBucketConfirmed(),
			guard?.confirmedReport,
		);
		const now = Date.now();
		/**
		 * The refusal that the guard gives, which a restore of the database cannot remove.
		 * `count` is the count of held contents for the refusal of full holds, and else 0.
		 */
		const refused = (
			kind: "guard_invalid" | "database_restored" | "holds_full",
			at: number,
			count = 0,
		) => ({ kind, at, count, listed: 0 });
		return {
			cleanup: {
				...cleanup,
				refusal:
					guard === null
						? cleanup.refusal
						: guard.invalid
							? refused("guard_invalid", now)
							: guard.latchedAt !== null
								? refused("database_restored", guard.latchedAt)
								: guard.full
									? refused("holds_full", now, guard.heldCount ?? 0)
									: cleanup.refusal,
				held: guard?.held ?? [],
				held_count: guard?.heldCount ?? null,
				held_all_until: guard?.holdAllUntil ?? null,
			},
			usage: this.storageUse(now),
		};
	}

	/**
	 * Give what uses the storage, measured at most one time in {@link STORAGE_USE_MAX_AGE_MS}.
	 * A measurement scans the references of each file and revision and the export rows, so a
	 * poll of the console inside that time gets the kept value and reads no row for it. The
	 * value lives in the memory of this object: a new instance measures one time again.
	 * `measured_at` tells the reader how old the value is.
	 *
	 * The database size and the attachment size are `null` when the measurement read does not
	 * know them. The limits are the capacity limits of this service. The backups are the
	 * complete exports whose archive the storage still keeps, or `null` when that read fails.
	 */
	private storageUse(now: number): StorageUsage {
		const kept = this.storageUseCache;
		if (
			kept !== null &&
			now >= kept.measured_at &&
			now - kept.measured_at < STORAGE_USE_MAX_AGE_MS
		)
			return kept;
		const storage = this.measurementStore.readStorage();
		/** The observed value, or `null` for an unknown one. */
		const observed = (value: (typeof storage)["database_bytes"]) =>
			value.status === "observed" ? value.value : null;
		let backups: StorageUsage["backups"] = null;
		try {
			backups = this.storageUseStore.retainedBackups(now);
		} catch {
			console.warn("storage use could not read the backups");
		}
		this.storageUseCache = StorageUsageSchema.parse({
			database: {
				bytes: observed(storage.database_bytes),
				limit_bytes: SQLITE_CAPACITY_LIMITS.databaseLimitBytes,
			},
			attachments: {
				bytes: observed(storage.referenced_blob_bytes),
				warning_bytes: SQLITE_CAPACITY_LIMITS.blobAlertBytes,
			},
			backups,
			measured_at: now,
		});
		return this.storageUseCache;
	}

	/** Match the verified Access subject to the one configured owner identity. */
	private isConfiguredOwner(ownerSubject: string): boolean {
		return Boolean(
			this.env.OWNER_SUBJECT && ownerSubject === this.env.OWNER_SUBJECT,
		);
	}

	/**
	 * Persist a pending owner consent fence for the supplied client and store its derived
	 * name and kind. An unknown kind value fails validation before any write.
	 */
	beginClientConsent(
		ownerSubject: string,
		clientId: string,
		name: string,
		kind: ClientKind | null,
	) {
		const request = BeginClientConsentRequestSchema.parse({
			owner_subject: ownerSubject,
			client_id: clientId,
			kind,
		});
		return this.clientRegistry.beginClientConsent(
			request.owner_subject,
			request.client_id,
			name,
			request.kind,
		);
	}

	/** Register a provider grant only while its consent generation remains current. */
	registerClientGrant(input: unknown): boolean {
		const request = RegisterClientGrantRequestSchema.parse(input);
		return this.clientRegistry.registerClientGrant(request);
	}

	/** Check that the selected Vault retains one provider grant record. */
	hasRegisteredGrant(clientId: string, grantId: string): boolean {
		return this.clientRegistry.hasRegisteredGrant(clientId, grantId);
	}

	/**
	 * Owner console grant check: `true` only when `grantId` is the current owner grant of
	 * `clientId`, its record exists and the Vault holds no revocation for it. Provider KV is not
	 * consulted, so a revoked client fails here at once.
	 */
	hasCurrentOwnerGrant(clientId: string, grantId: string): boolean {
		return this.memoryOwner.isCurrentOwnerGrant(clientId, grantId);
	}

	/**
	 * Persist a pending owner console consent fence at the current client generation. A stored
	 * client keeps its name and kind, so an owner login does not rename the plugin device. The
	 * derived `name` and `kind` apply only when the client has no row yet.
	 */
	beginOwnerClientConsent(
		ownerSubject: string,
		clientId: string,
		name: string,
		kind: ClientKind | null,
	) {
		const request = BeginClientConsentRequestSchema.parse({
			owner_subject: ownerSubject,
			client_id: clientId,
			kind,
		});
		return this.clientRegistry.beginClientConsent(
			request.owner_subject,
			request.client_id,
			name,
			request.kind,
			true,
		);
	}

	/**
	 * Return the consent-page binding choices for one raw remote. `null` when the caller is not
	 * the configured owner or the remote does not normalize.
	 */
	memoryBindingChoices(
		ownerSubject: string,
		remote: string,
	): MemoryBindingChoices | null {
		const parsed = MemoryRemoteSchema.safeParse(remote);
		if (!this.isConfiguredOwner(ownerSubject) || !parsed.success) return null;
		const normalized = normalizeGitRemote(parsed.data);
		return normalized.ok
			? this.memoryAuthority.bindingChoices(normalized.remote.key)
			: null;
	}

	/**
	 * Write one owner-approved memory enrollment at consent. Refuses a caller that is not the
	 * owner. An accepted enrollment can create a project or activate an alias again, so it adds
	 * 1 to the owner revision in the same transaction. An enrollment that leaves memory reconcile
	 * work requests an alarm at once.
	 */
	async enrollMemoryClient(input: unknown): Promise<MemoryEnrollmentResult> {
		const request = MemoryEnrollmentRequestSchema.parse(input);
		if (!this.isConfiguredOwner(request.owner_subject))
			return { ok: false, reason: "forbidden" };
		const result = this.ctx.storage.transactionSync(() => {
			const enrolled = this.memoryAuthority.enroll(request);
			this.bumpOwnerRevisionIf(enrolled.ok);
			return enrolled;
		});
		if (result.ok && this.mutationCoordinator.memoryReconcilePending())
			await this.ctx.storage.setAlarm(Date.now() + 1);
		return result;
	}

	/**
	 * Record a memory grant at token exchange: the client grant and its link to the memory
	 * enrollment, in one transaction. It checks the enrollment before any write, so a refused
	 * link leaves no client grant. Returns `false` when either record refuses the grant. A new
	 * live grant shows in the owner state, so the first exchange adds 1 to the owner revision.
	 * A refresh finds the grant already linked and leaves the revision as it is.
	 *
	 * @param clientInput - The client grant request of {@link registerClientGrant}.
	 * @param role - Issuance-matrix role of the granted memory scopes.
	 */
	registerMemoryClientGrant(clientInput: unknown, role: unknown): boolean {
		const client = RegisterClientGrantRequestSchema.parse(clientInput);
		const memory = RegisterMemoryGrantRequestSchema.parse({
			client_id: client.client_id,
			grant_id: client.grant_id,
			consent_id: client.consent_id,
			role,
		});
		return this.ctx.storage.transactionSync(() => {
			if (
				!this.memoryAuthority.canRegisterGrant(memory) ||
				!this.clientRegistry.registerClientGrant(client)
			)
				return false;
			const registration = this.memoryAuthority.registerGrant(memory);
			this.bumpOwnerRevisionIf(registration === "inserted");
			return registration !== false;
		});
	}

	/**
	 * Record an owner console grant at token exchange, in one transaction: the client grant, then
	 * the replacement of the previous owner grant of the same client. So each client keeps at most
	 * one owner grant record. Returns `false` and keeps the previous owner grant when the client
	 * grant is refused.
	 *
	 * @param clientInput - The client grant request of {@link registerClientGrant}.
	 */
	registerOwnerClientGrant(clientInput: unknown): boolean {
		const client = RegisterClientGrantRequestSchema.parse(clientInput);
		return this.ctx.storage.transactionSync(() => {
			if (!this.clientRegistry.registerClientGrant(client)) return false;
			this.memoryOwner.replaceOwnerGrant(client.client_id, client.grant_id);
			return true;
		});
	}

	/**
	 * Whether the Vault holds a revocation for the grant. The revocation row is the authority,
	 * because provider token revocation in KV propagates later.
	 */
	memoryGrantRevoked(context: unknown): boolean {
		return this.memoryAuthority.isRevoked(
			MemoryAuthorizationContextSchema.parse(context).grant_id,
		);
	}

	/**
	 * Check memory authority and the pinned remote, then return the epoch and bound project. A
	 * grant that is not revoked but has recall turned off by the owner gets `grant_disabled`
	 * before any other check, and its last use does not change.
	 */
	memoryHandshake(context: unknown, request: unknown): MemoryHandshakeOutcome {
		const identity = MemoryAuthorizationContextSchema.parse(context);
		const parsed = MemoryHandshakeRequestSchema.parse(request);
		if (
			!this.memoryAuthority.isRevoked(identity.grant_id) &&
			!this.memoryOwner.controls(identity.grant_id).recall_enabled
		)
			return { ok: false, code: "grant_disabled" };
		return this.memoryAuthority.handshake(identity, parsed);
	}

	/**
	 * Capture kill-switch check for the capture path: `true` only when the grant is not revoked
	 * and the owner did not turn its capture off. It does not check scope, project or binding.
	 * The capture path still runs its own authority checks.
	 */
	memoryCaptureEnabled(context: unknown): boolean {
		const { grant_id } = MemoryAuthorizationContextSchema.parse(context);
		return (
			!this.memoryAuthority.isRevoked(grant_id) &&
			this.memoryOwner.controls(grant_id).capture_enabled
		);
	}

	/**
	 * Run one memory capture in one transaction and return its reply (see
	 * `SqliteMemoryCapture.capture`). The owner capture switch of the grant is read in the same
	 * synchronous call. Throws after a full rollback when the write or its projection fails.
	 * A `503 memory_unavailable` reply also requests a reconcile alarm within 60 seconds.
	 */
	async memoryCapture(
		context: unknown,
		request: unknown,
	): Promise<MemoryReply> {
		const identity = MemoryAuthorizationContextSchema.parse(context);
		const parsed = MemoryCaptureRequestSchema.parse(request);
		const reply = this.memoryCaptureStore.capture(
			identity,
			parsed,
			this.memoryOwner.controls(identity.grant_id).capture_enabled,
		);
		if (this.memoryCaptureStore.takeReconcileRequest())
			await this.requestMemoryReconcileAlarm();
		return reply;
	}

	/** Validate the grant context before the read-only project count. */
	memoryImportCount(context: unknown): MemoryReply<MemoryImportCountAnswer> {
		return this.memoryImportStore.count(
			MemoryAuthorizationContextSchema.parse(context),
		);
	}

	/** Validate the RPC inputs and stage one item without publication or an index alarm. */
	memoryImportStage(
		context: unknown,
		request: unknown,
	): MemoryReply<MemoryImportStageOutcome> {
		return this.memoryImportStore.stage(
			MemoryAuthorizationContextSchema.parse(context),
			MemoryImportStageRequestSchema.parse(request),
		);
	}

	/**
	 * Run one hybrid recall of `POST /memory/v1/recall` (see `SqliteMemoryRecall.recall`). The
	 * owner recall switch of the grant is read when the call starts.
	 */
	memoryRecall(context: unknown, request: unknown): Promise<MemoryRecallReply> {
		const identity = MemoryAuthorizationContextSchema.parse(context);
		const parsed = MemoryRecallRequestSchema.parse(request);
		return this.memoryRecallStore.recall(
			identity,
			parsed,
			this.memoryOwner.controls(identity.grant_id).recall_enabled,
		);
	}

	/**
	 * Run one hybrid `memory_recall` call of the memory MCP endpoint (see
	 * `SqliteMemoryRecall.recallForMcp`).
	 */
	memoryRecallForMcp(
		context: unknown,
		query: unknown,
	): Promise<MemoryRecallReply> {
		const identity = MemoryAuthorizationContextSchema.parse(context);
		const parsed = MemoryRecallToolInputSchema.parse({ query });
		return this.memoryRecallStore.recallForMcp(
			identity,
			parsed.query,
			this.memoryOwner.controls(identity.grant_id).recall_enabled,
		);
	}

	/** Owner state: binding overview, live grants, budget and owner revision. `null` for another caller. */
	readMemoryOwnerState(ownerSubject: string): MemoryOwnerState | null {
		if (!this.isConfiguredOwner(ownerSubject)) return null;
		return this.ctx.storage.transactionSync(() => ({
			...this.memoryAuthority.overview(),
			owner_revision: this.memoryOwner.revision(),
			grants: this.memoryOwner.grants(),
			budget: this.memoryOwner.budget(),
		}));
	}

	/**
	 * Open memory issues, newest first, and the semantic budget use of the current UTC day and
	 * month with the recovery reserve. `null` for another caller.
	 */
	readMemoryOwnerIssues(ownerSubject: string): MemoryOwnerIssues | null {
		if (!this.isConfiguredOwner(ownerSubject)) return null;
		return this.ctx.storage.transactionSync(() => ({
			issues: this.memoryOwner.openIssues(),
			budget_use: this.memoryRecallStore.semanticBudgetUse(),
		}));
	}

	/**
	 * Everything that the owner memory page shows, in one transaction: the owner state and issues,
	 * the origin of the budget, the open conflicts and the quarantine files. `null` for another
	 * caller.
	 */
	readMemoryAdminView(ownerSubject: string): MemoryAdminView | null {
		return this.ctx.storage.transactionSync(() => {
			const state = this.readMemoryOwnerState(ownerSubject);
			const issues = this.readMemoryOwnerIssues(ownerSubject);
			if (state === null || issues === null) return null;
			return {
				state,
				issues,
				budgetSource: this.memoryOwner.budgetSource(),
				conflicts: this.memoryOwner.openConflicts(),
				quarantine: this.memoryOwner.quarantineFiles(),
				imports: this.importOwner.counts(),
			};
		});
	}

	/** Recheck owner authority before a list, preview or atomic confirmation. A read never consumes an item. */
	ownerMemoryImport(
		ownerSubject: string,
		input: string | MemoryImportSelection,
		publish: boolean,
	): ImportOutcome {
		if (!this.isConfiguredOwner(ownerSubject)) return { code: "not_found" };
		return this.importOwner.run(input, publish);
	}

	/**
	 * Current memory records of one scope, a project ID or `general`, newest first. `null` for an
	 * unknown scope and for another caller.
	 */
	readMemoryRecords(
		ownerSubject: string,
		scope: string,
	): MemoryRecordsView | null {
		return this.isConfiguredOwner(ownerSubject)
			? this.memoryRecords.read(scope)
			: null;
	}

	/**
	 * Delete from 1 through 64 selected memory records of one scope, all or none, each at the ledger
	 * revision that the owner saw. Another caller gets `not_found`. The owner revision does not
	 * change, because it does not cover records. Throws on an invalid selection, and after a full
	 * rollback when the deletion fails.
	 */
	deleteMemoryRecords(
		ownerSubject: string,
		input: MemoryDeletion,
	): MemoryDeletionOutcome {
		if (!this.isConfiguredOwner(ownerSubject))
			return { ok: false, code: "not_found" };
		const request = parseMemoryDeletion(input);
		if (request === null) throw new Error("Invalid memory deletion");
		return this.memoryRecords.delete(request);
	}

	/**
	 * Apply one owner action in one transaction: check the observed owner revision, change the
	 * target, and add 1 to the revision. Another caller, an absent target, a busy project and a
	 * stale revision change nothing. For `revoke_client` it revokes the OAuth client that holds
	 * the grant (generation fence and grant denials) in the same transaction as the new
	 * revision, and returns the grants that wait for provider cleanup. The caller runs that
	 * cleanup. The durable revocation already decides, so a failed cleanup changes no outcome.
	 * A project deletion also removes the kill switches of the deleted grants. After a committed
	 * resume or deletion that leaves reconcile work, it requests an alarm within 60 seconds.
	 */
	async applyMemoryOwnerAction(
		ownerSubject: string,
		input: unknown,
	): Promise<MemoryOwnerActionOutcome> {
		const action = MemoryOwnerActionSchema.parse(input);
		if (!this.isConfiguredOwner(ownerSubject))
			return { ok: false, code: "not_found" };
		const outcome = this.applyMemoryOwnerActionSync(ownerSubject, action);
		if (
			outcome.ok &&
			((action.action === "set_project_state" && action.state === "active") ||
				action.action === "delete_project")
		)
			await this.requestMemoryReconcileAlarm();
		return outcome;
	}

	/** The transaction of {@link applyMemoryOwnerAction}, after the owner check. */
	private applyMemoryOwnerActionSync(
		ownerSubject: string,
		action: MemoryOwnerAction,
	): MemoryOwnerActionOutcome {
		return this.ctx.storage.transactionSync((): MemoryOwnerActionOutcome => {
			const current = this.memoryOwner.revision();
			if (current !== action.expected_owner_revision)
				return { ok: false, code: "stale_revision", ownerRevision: current };
			let revocation: MemoryClientRevocation | undefined;
			switch (action.action) {
				case "withdraw_alias":
					if (!this.memoryAuthority.withdrawAlias(action.remote_key))
						return { ok: false, code: "not_found" };
					break;
				case "set_project_state":
					if (
						!this.memoryAuthority.setProjectState(
							action.project_id,
							action.state,
						)
					)
						return { ok: false, code: "not_found" };
					break;
				case "delete_project": {
					const deletion = this.memoryAuthority.deleteProject(
						action.project_id,
					);
					if (deletion === "absent") return { ok: false, code: "not_found" };
					if (deletion === "in_use") return { ok: false, code: "in_use" };
					this.memoryOwner.pruneDetachedRows();
					break;
				}
				case "revoke_client": {
					const clientId = this.memoryOwner.liveGrantClient(action.grant_id);
					if (clientId === null) return { ok: false, code: "not_found" };
					const revoked = this.clientRegistry.revokeClient(
						ownerSubject,
						clientId,
					);
					if (revoked === null) return { ok: false, code: "not_found" };
					revocation = { clientId, grants: revoked.grants };
					break;
				}
				case "set_grant_controls":
					if (
						!this.memoryOwner.setControls(action.grant_id, {
							capture_enabled: action.capture_enabled,
							recall_enabled: action.recall_enabled,
						})
					)
						return { ok: false, code: "not_found" };
					break;
				case "set_semantic_budget":
					this.memoryOwner.setBudget(action.budget);
					break;
				case "resolve_conflict":
					if (!this.memoryOwner.resolveConflict(action.conflict_id))
						return { ok: false, code: "not_found" };
					break;
			}
			const ownerRevision = this.memoryOwner.bump();
			return revocation === undefined
				? { ok: true, ownerRevision }
				: { ok: true, ownerRevision, revocation };
		});
	}

	/**
	 * Request a memory reconcile alarm when reconcile has work: `min(pending alarm, now + 60 s)`,
	 * so an earlier alarm never moves later. It runs after a commit, so it never throws. A read or
	 * alarm failure is logged, and the next write or alarm requests the reconcile again.
	 */
	private async requestMemoryReconcileAlarm(): Promise<void> {
		try {
			if (!this.mutationCoordinator.memoryReconcilePending()) return;
			await this.requestAlarmWithin(RETENTION_CONTINUATION_MS);
		} catch {
			console.warn("memory reconcile alarm request failed");
		}
	}

	/**
	 * Called by the memory projection each time it opens an outbox row: a capture, a synced edit,
	 * delete or move, or an epoch retirement. When the semantic ports exist, it requests an alarm
	 * after the current transaction, at most one request at a time. The alarm comes after about one
	 * second, at least five seconds after the last batch started, and never inside the 60-second
	 * wait after a failed call. A failed request is logged. The nightly alarm still runs the indexer.
	 */
	private noteMemoryIndexWork(): void {
		if (!this.memorySemantic || this.memoryIndexAlarmPending) return;
		this.memoryIndexAlarmPending = true;
		queueMicrotask(() => {
			this.scheduleAlarmBy(this.memoryIndexSchedule.requestAt(Date.now()))
				.catch(() => console.warn("memory index alarm request failed"))
				.finally(() => {
					this.memoryIndexAlarmPending = false;
				});
		});
	}

	/**
	 * Run one indexer batch from the alarm and return the next alarm time of the indexer, or `null`
	 * without due work. Inside the wait after a failed call it runs nothing and returns the end of
	 * the wait. A thrown error is logged and starts that wait too.
	 */
	private async runMemoryIndexBatch(): Promise<number | null> {
		const wait = this.memoryIndexSchedule.start(Date.now());
		if (wait !== null) return wait;
		const batch = await this.memoryIndexer.runBatch().catch(() => {
			console.warn("memory index batch failed");
			return { dueAt: null, trouble: true };
		});
		return this.memoryIndexSchedule.finish(Date.now(), batch);
	}

	/** Set the alarm to `min(pending alarm, now + delayMs)`. */
	private requestAlarmWithin(delayMs: number): Promise<void> {
		return this.scheduleAlarmBy(Date.now() + delayMs);
	}

	/**
	 * Set the alarm to `min(pending alarm, target)`, in Unix milliseconds. While the alarm
	 * handler runs, the pending alarm is only one that another event requested in that time.
	 */
	private async scheduleAlarmBy(target: number): Promise<void> {
		const pending = await this.ctx.storage.getAlarm();
		if (pending === null || pending > target)
			await this.ctx.storage.setAlarm(target);
	}

	/**
	 * Add 1 to the owner revision when an owner-visible change applied, inside the caller's
	 * transaction: a memory enrollment or grant, or a client revocation or removal. An owner
	 * memory action adds its own revision in `applyMemoryOwnerAction`. So the owner console sees every such change. Returns `changed`.
	 */
	private bumpOwnerRevisionIf(changed: boolean): boolean {
		if (changed) this.memoryOwner.bump();
		return changed;
	}

	/**
	 * Return a bounded page of clients for the configured owner. `limit` is the largest count
	 * of clients, and it adds the cursor of the page before to the answer. Throws on a request
	 * outside the contract.
	 */
	listClients(ownerSubject: string, cursor?: string, limit?: number) {
		const request = ListClientsRequestSchema.parse({
			owner_subject: ownerSubject,
			cursor,
			limit,
		});
		return ListClientsResultSchema.parse(
			this.clientRegistry.listClients(
				request.owner_subject,
				request.cursor,
				request.limit,
			),
		);
	}

	/** List one bounded grant page for an owner-selected client. */
	listClientGrants(ownerSubject: string, clientId: string, cursor?: string) {
		const request = ListClientGrantsRequestSchema.parse({
			owner_subject: ownerSubject,
			client_id: clientId,
			cursor,
		});
		return ListClientGrantsResultSchema.parse(
			this.clientRegistry.listClientGrants(
				request.owner_subject,
				request.client_id,
				request.cursor,
			),
		);
	}

	/**
	 * Remove revoked registry records while preserving grant denials and vault history. In the
	 * same transaction, a removal deletes the kill switches and the owner grant record of the
	 * removed grants. It adds 1 to the owner revision only when the client held a memory grant
	 * or an owner grant, so a vault-only client leaves the revision as it is. With
	 * `expectedGeneration`, the transaction removes nothing unless the client has that generation.
	 */
	removeClient(
		ownerSubject: string,
		clientId: string,
		expectedGeneration?: number,
	): boolean {
		const request = RevokeClientRequestSchema.parse({
			owner_subject: ownerSubject,
			client_id: clientId,
		});
		const expected = ClientGenerationSchema.nullable().parse(
			expectedGeneration ?? null,
		);
		return this.ctx.storage.transactionSync(() => {
			const memoryClient = this.memoryOwner.holdsMemoryGrant(request.client_id);
			if (
				!this.clientRegistry.removeClient(
					request.owner_subject,
					request.client_id,
					expected,
				)
			)
				return false;
			this.bumpOwnerRevisionIf(memoryClient);
			this.memoryOwner.pruneDetachedRows();
			return true;
		});
	}

	/** Give the current generation of one client of the owner. `null` when no such client. */
	readClientGeneration(ownerSubject: string, clientId: string): number | null {
		const request = RevokeClientRequestSchema.parse({
			owner_subject: ownerSubject,
			client_id: clientId,
		});
		return this.clientRegistry.readClientGeneration(
			request.owner_subject,
			request.client_id,
		);
	}

	/** Sweep stale owner registrations without deleting accepted grants or current consent. */
	sweepStaleClients(ownerSubject: string): void {
		const request = ListClientsRequestSchema.parse({
			owner_subject: ownerSubject,
		});
		this.clientRegistry.sweepStaleClients(request.owner_subject);
	}

	/** Rename one client owned by the verified subject. */
	renameClient(ownerSubject: string, clientId: string, name: string): boolean {
		const request = RenameClientRequestSchema.parse({
			owner_subject: ownerSubject,
			client_id: clientId,
			name,
		});
		return this.clientRegistry.renameClient(
			request.owner_subject,
			request.client_id,
			request.name,
		);
	}

	/**
	 * Close the current generation and insert all grant denials in one transaction. When the
	 * client holds a memory grant or an owner grant, it adds 1 to the owner revision in the same
	 * transaction. A vault-only client leaves the revision as it is. With `expectedGeneration`,
	 * the transaction changes nothing and gives `null` unless the client has that generation.
	 */
	revokeClient(
		ownerSubject: string,
		clientId: string,
		expectedGeneration?: number,
	) {
		const request = RevokeClientRequestSchema.parse({
			owner_subject: ownerSubject,
			client_id: clientId,
		});
		const expected = ClientGenerationSchema.nullable().parse(
			expectedGeneration ?? null,
		);
		return this.ctx.storage.transactionSync(() => {
			const memoryClient = this.memoryOwner.holdsMemoryGrant(request.client_id);
			const revoked = this.clientRegistry.revokeClient(
				request.owner_subject,
				request.client_id,
				expected,
			);
			this.bumpOwnerRevisionIf(revoked !== null && memoryClient);
			return revoked;
		});
	}

	/** Confirm one grant cleanup after the provider removes it. */
	markGrantCleanupComplete(clientId: string, grantId: string): void {
		this.clientRegistry.markGrantCleanupComplete(clientId, grantId);
	}

	/** Persist a short-lived browser-bound owner form state. */
	storeOwnerCsrf(input: unknown): void {
		this.clientRegistry.storeOwnerCsrf(input);
	}

	/** Consume one owner form state once for its bound browser and subject. */
	consumeOwnerCsrf(input: unknown): boolean {
		return this.clientRegistry.consumeOwnerCsrf(
			OwnerCsrfConsumeRequestSchema.parse(input),
		);
	}

	/** Persist one provider-verified resource-router request observation. */
	async recordMeasurementRequest(input: unknown): Promise<void> {
		await this.initialization;
		const observation = RequestObservationSchema.parse(input);
		this.recordMeasurementHour(() =>
			this.measurementHistory.recordRequest(observation),
		);
		this.measurementGateway.recordRequest(observation);
	}

	/** Persist one successful feed response-preparation sample in milliseconds. */
	async recordFeedPreparation(input: unknown): Promise<void> {
		await this.initialization;
		const observation = FeedPreparationObservationSchema.parse(input);
		this.recordMeasurementHour(() =>
			this.measurementHistory.recordFeedPreparation(observation),
		);
		this.measurementGateway.recordFeedPreparation(observation);
	}

	/**
	 * Run one write of the hourly history. The history is secondary: a failure drops that
	 * observation from its hour and logs a fixed text, and the daily aggregate still records it.
	 */
	private recordMeasurementHour(write: () => void): void {
		try {
			write();
		} catch {
			console.warn("measurement history write failed");
		}
	}

	/**
	 * Read a range of measurement hours. It checks the configured owner first, and another
	 * subject gets `null` before any read. `input` is an
	 * {@link OwnerMeasurementHistoryRequestSchema} value.
	 *
	 * @throws If `input` is not valid, for example a range longer than 720 hours, or longer than
	 * 168 hours with clients.
	 */
	async readMeasurementHistory(input: unknown) {
		const request = OwnerMeasurementHistoryRequestSchema.parse(input);
		if (
			!this.env.OWNER_SUBJECT ||
			request.owner_subject !== this.env.OWNER_SUBJECT
		)
			return null;
		await this.initialization;
		return MeasurementHistoryResponseSchema.parse(
			this.measurementHistory.read({
				from: request.from,
				to: request.to,
				include_clients: request.include_clients,
			}),
		);
	}

	/**
	 * Read the owner preferences. It checks the configured owner first, and another subject gets
	 * `null` before any read. `input` is an {@link OwnerPreferencesReadRequestSchema} value. A
	 * Vault without a saved value gives the defaults at revision 0. A stored value that does not
	 * decode gives the defaults at the stored revision. The read writes nothing.
	 *
	 * @throws If `input` is not valid.
	 */
	async readOwnerPreferences(input: unknown): Promise<OwnerPreferences | null> {
		const request = OwnerPreferencesReadRequestSchema.parse(input);
		if (
			!this.env.OWNER_SUBJECT ||
			request.owner_subject !== this.env.OWNER_SUBJECT
		)
			return null;
		await this.initialization;
		return OwnerPreferencesSchema.parse(this.ownerPreferences.read());
	}

	/**
	 * Apply one change of the owner preferences. It checks the configured owner first, and
	 * another subject gets `null` before any read or write. `input` is an
	 * {@link OwnerPreferencesWriteRequestSchema} value. The change runs only while the stored
	 * revision is `input.revision`, in one SQLite transaction. A stale revision gives the current
	 * value and an unknown time zone gives `invalid_time_zone`, and both store nothing.
	 *
	 * @throws If `input` is not valid, for example an absent member, or if the stored revision
	 * counter is unreadable. Nothing is stored then.
	 */
	async writeOwnerPreferences(
		input: unknown,
	): Promise<OwnerPreferencesWriteResult | null> {
		const { owner_subject, ...change } =
			OwnerPreferencesWriteRequestSchema.parse(input);
		if (!this.env.OWNER_SUBJECT || owner_subject !== this.env.OWNER_SUBJECT)
			return null;
		await this.initialization;
		return OwnerPreferencesWriteResultSchema.parse(
			this.ownerPreferences.write(change),
		);
	}

	/** Check the configured owner before reading aggregate or physical storage observations. */
	async readMeasurements(input: unknown) {
		const request = OwnerMeasurementsRequestSchema.parse(input);
		if (
			!this.env.OWNER_SUBJECT ||
			request.owner_subject !== this.env.OWNER_SUBJECT
		)
			return null;
		await this.initialization;
		return MeasurementResponseSchema.parse(
			this.measurementGateway.read(this.measurementStore.readStorage()),
		);
	}

	/**
	 * Read one newest-first page of vault changes for the owner console. It checks the configured
	 * owner first, and another caller gets `null`, also for an invalid request. `input` is an
	 * `OwnerActivityPageRequest`, and an invalid one from the owner throws. The read changes no
	 * row. The result holds note paths, so the caller must not log it.
	 */
	async readOwnerActivity(
		ownerSubject: string,
		input: unknown,
	): Promise<OwnerActivityPage | null> {
		if (!this.isConfiguredOwner(ownerSubject)) return null;
		await this.initialization;
		return readOwnerActivityPage(this.ownerActivity, input);
	}

	/**
	 * Read one vault change with the texts that its diff needs, for the owner console. It checks
	 * the configured owner first. Another caller gets `null`, and so does a sequence that the feed
	 * does not hold. `input` is an `OwnerActivityDetailRequest`, and an invalid one from the owner
	 * throws. The read changes no row. The result holds note text, so the caller must not log it.
	 */
	async readOwnerActivityDetail(
		ownerSubject: string,
		input: unknown,
	): Promise<OwnerActivityDetail | null> {
		if (!this.isConfiguredOwner(ownerSubject)) return null;
		await this.initialization;
		return readOwnerActivityDetail(this.ownerActivity, input);
	}

	/** Read current epoch metadata after current revocation and operation scope checks. */
	getCurrentEpoch(
		context: AuthorizationContext,
		operation: CurrentEpochOperation,
	): Promise<CurrentEpochResult> {
		return this.admissionAuthority.getCurrentEpoch(context, operation);
	}

	/**
	 * Start a keyed or unkeyed text mutation admission stored with `route`, the authenticated
	 * Worker route of the caller.
	 */
	beginMutation(
		context: AuthorizationContext,
		descriptor: OperationDescriptor,
		route: AdmissionRoute,
		key?: IdempotencyKey,
	): Promise<TextMutationBeginResult> {
		return this.textStore.beginMutation(context, descriptor, route, key);
	}

	/** Reserve source capacity on `route` before a rename body reveals its destination. */
	beginRenameSource(
		context: AuthorizationContext,
		reservation: RenameReservation,
		route: AdmissionRoute,
		key?: IdempotencyKey,
	): Promise<TextMutationBeginResult> {
		return this.textStore.beginRenameSource(context, reservation, route, key);
	}

	/**
	 * Publish validated inline text through the atomic SQLite coordinator, under the ticket on
	 * `route`. `guideTokens` are the MCP `guide_tokens` of the call; see {@link Vault.guideWriteGate}.
	 */
	async commitText(
		context: AuthorizationContext,
		intent: TextMutationIntent,
		ticketId: string,
		content: string | undefined,
		route: AdmissionRoute,
		key?: IdempotencyKey,
		guideTokens?: readonly string[],
	): Promise<TextMutationResult> {
		const gate = await this.guideWriteGate(context, route, guideTokens);
		if (!gate.ok) return gate;
		return this.withMemoryRepair(
			this.textStore.commitText(
				context,
				intent,
				ticketId,
				content,
				route,
				key,
				gate.gate,
			),
		);
	}

	/**
	 * Prepare the MCP write gate of one RPC before its transactions: a commit, a blob
	 * authorization (the preflight before storage), or an upload grant issue. There is no gate on
	 * the `rest` route or while the feature is off, so `guideTokens` are ignored there. An invalid
	 * configuration gives an `invalid` gate. Otherwise the Vault reads or creates the token key in a
	 * short transaction (a bad stored key also gives an `invalid` gate), then verifies each token
	 * for the caller grant with Web Crypto. More than 8 tokens, or a token longer than 1,024
	 * characters, fails with `invalid_request` (before any replay). The gate itself runs later,
	 * inside the transactions, after any receipt replay.
	 */
	private async guideWriteGate(
		context: AuthorizationContext,
		route: AdmissionRoute,
		guideTokens: readonly string[] | undefined,
	): Promise<
		| { ok: true; gate?: GuideWriteGate }
		| { ok: false; failure: { kind: "invalid_request" } }
	> {
		if (route !== "mcp" || this.folderGuides.kind === "off")
			return { ok: true };
		const tokens = GuideTokensInputSchema.safeParse(guideTokens ?? []);
		if (!tokens.success)
			return { ok: false, failure: { kind: "invalid_request" } };
		if (this.folderGuides.kind === "invalid")
			return { ok: true, gate: { kind: "invalid", source: "tokens" } };
		const keyText = this.textStore.guideTokenKey();
		if (keyText === undefined)
			return { ok: true, gate: { kind: "invalid", source: "tokens" } };
		const verified =
			tokens.data.length === 0
				? new Set<string>()
				: await verifyGuideTokens(
						await this.guideTokenKeys.key(keyText),
						tokens.data,
						context.grant_id,
					);
		return {
			ok: true,
			gate: {
				kind: "on",
				source: "tokens",
				config: this.folderGuides,
				verified,
			},
		};
	}

	/**
	 * Prepare the write gate of one signed upload `PUT` from the stored grant, never from request
	 * input. `tokenHash` is the stored key of the URL token, which the Worker derived from the
	 * capability URL. There is no gate while the feature is off. An invalid configuration or a bad
	 * stored token key gives an `invalid` gate. Otherwise the verified set is the records that the
	 * grant stored at issue (see `SqliteTransferGrants.guideRecords`), so the upload publishes only
	 * while the live chain still matches the chain that the caller proved at issue.
	 */
	private uploadGrantGate(
		context: AuthorizationContext,
		tokenHash: string,
	): GuideWriteGate | undefined {
		if (this.folderGuides.kind === "off") return undefined;
		if (
			this.folderGuides.kind === "invalid" ||
			this.textStore.guideTokenKey() === undefined
		)
			return { kind: "invalid", source: "upload_grant" };
		return {
			kind: "on",
			source: "upload_grant",
			config: this.folderGuides,
			verified: new Set(
				this.transferGrants
					.guideRecords(tokenHash, context.client_id)
					.map(guideRecordKey),
			),
		};
	}

	/**
	 * Prepare the write gate of one blob upload RPC. On the `rest` route with `uploadGrant` (the
	 * token hash of a signed upload), the gate comes from the stored grant (see
	 * {@link Vault.uploadGrantGate}). Otherwise it is the token gate of `guideTokens` (see
	 * {@link Vault.guideWriteGate}), which only the `mcp` route gets.
	 */
	private async blobGuideGate(
		context: AuthorizationContext,
		route: AdmissionRoute,
		guideTokens: readonly string[] | undefined,
		uploadGrant: string | undefined,
	): Promise<
		| { ok: true; gate?: GuideWriteGate }
		| { ok: false; failure: { kind: "invalid_request" } }
	> {
		if (route === "rest" && uploadGrant !== undefined) {
			const gate = this.uploadGrantGate(context, uploadGrant);
			return gate === undefined ? { ok: true } : { ok: true, gate };
		}
		return this.guideWriteGate(context, route, guideTokens);
	}

	/**
	 * Wait for one committed write, then request a memory repair alarm when its projection
	 * threw. The alarm is `min(pending alarm, now + 60 s)`, so an earlier alarm never moves later.
	 */
	private async withMemoryRepair<T>(work: Promise<T>): Promise<T> {
		const result = await work;
		if (this.mutationCoordinator.takeMemoryRepairRequest())
			await this.requestAlarmWithin(RETENTION_CONTINUATION_MS);
		return result;
	}

	/**
	 * Commit a native rename, append, edit, or restore command through the SQLite history owner,
	 * under the ticket on `route`, with the MCP write gate of `guideTokens`
	 * (see {@link Vault.guideWriteGate}).
	 */
	async commitFileCommand(
		context: AuthorizationContext,
		intent: OperationIntent,
		ticketId: string,
		command: ImmutableFileCommand,
		route: AdmissionRoute,
		key?: IdempotencyKey,
		guideTokens?: readonly string[],
	): Promise<TextMutationResult> {
		const gate = await this.guideWriteGate(context, route, guideTokens);
		if (!gate.ok) return gate;
		return this.withMemoryRepair(
			this.textStore.commitFileCommand(
				context,
				intent,
				ticketId,
				command,
				route,
				key,
				gate.gate,
			),
		);
	}

	/** Return aggregate metadata or a canonical known policy failure across Durable Object RPC. */
	async readVault(
		context: AuthorizationContext,
		admissionId: string,
	): Promise<VaultReadResponse> {
		try {
			return {
				ok: true,
				body: await this.readStore.readVault(context, admissionId),
			};
		} catch (error) {
			return nativeReadFailure(error);
		}
	}

	/** Capture a path's history ceiling or return a canonical known policy failure. */
	async readHistoryUpper(
		context: AuthorizationContext,
		admissionId: string,
		path: string,
	): Promise<HistoryUpperResponse> {
		try {
			return {
				ok: true,
				body: await this.readStore.readHistoryUpper(context, admissionId, path),
			};
		} catch (error) {
			return nativeReadFailure(error);
		}
	}

	/** Read one bounded metadata batch or return its canonical known policy failure. */
	async readBatch(
		context: AuthorizationContext,
		request: MetadataBatchRequest,
		admissionId: string,
	): Promise<MetadataBatchResponse> {
		try {
			return {
				ok: true,
				body: await this.readStore.readBatch(context, request, admissionId),
			};
		} catch (error) {
			return nativeReadFailure(error);
		}
	}

	/**
	 * Run literal Markdown search for one query or a query list and return canonical policy
	 * failures across RPC.
	 */
	async search(
		context: AuthorizationContext,
		request: VaultSearchRequest,
		admissionId: string,
	): Promise<VaultSearchResponse> {
		try {
			return {
				ok: true,
				body: await this.searchStore.search(context, request, admissionId),
			};
		} catch (error) {
			return nativeReadFailure(error);
		}
	}

	/**
	 * Run one structured query page under the body-free read ticket. Return cursor and policy
	 * failures as canonical failures across RPC.
	 */
	async queryNotes(
		context: AuthorizationContext,
		request: NoteQueryRequest,
		admissionId: string,
	): Promise<NoteQueryResponse> {
		try {
			return await this.noteQueryStore.query(context, request, admissionId);
		} catch (error) {
			return nativeReadFailure(error);
		}
	}

	/** Read retained content-free revision metadata after native policy checks. */
	readHistory(context: AuthorizationContext, request: HistoryRequest) {
		return this.textStore.readHistory(context, request);
	}

	/**
	 * Authorize declared bytes on `route` or replay a matching current-policy receipt in one
	 * authority call. After the replay and the ticket check, the write gate of the upload runs
	 * before any bytes reach storage: the MCP gate of `guideTokens`, or on `rest` the stored gate
	 * of the signed upload grant `uploadGrant` (see {@link Vault.blobGuideGate}).
	 *
	 * A new upload of a content that the cleanup guard holds gets `blob_gc_in_progress` here,
	 * so the client sends no bytes for a refusal. The check reads the guard state in memory. It
	 * makes one bucket read in the life of this instance, and `blob_storage_unavailable` when
	 * that read fails.
	 */
	async authorizeBlob(
		context: AuthorizationContext,
		intent: TextMutationIntent,
		admissionId: string,
		route: AdmissionRoute,
		key?: IdempotencyKey,
		guideTokens?: readonly string[],
		uploadGrant?: string,
	): Promise<BlobAuthorizationResult> {
		const gate = await this.blobGuideGate(
			context,
			route,
			guideTokens,
			uploadGrant,
		);
		if (!gate.ok) return gate;
		const authorized = await this.mutationCoordinator.authorizeBlob(
			context,
			intent,
			admissionId,
			route,
			key,
			gate.gate,
		);
		// A receipt replay and a refusal go back as they are. A new upload of a content that the
		// cleanup guard holds is refused here, before the client sends its bytes.
		if (
			!authorized.ok ||
			"response" in authorized ||
			intent.op !== "put" ||
			!("payload_hash" in intent) ||
			typeof intent.payload_hash !== "string"
		)
			return authorized;
		const holds = this.blobGcService.holds;
		try {
			// The guard state is in memory after the first read of this instance.
			await holds.ready();
		} catch {
			return {
				ok: false,
				failure: { kind: "blob_storage_unavailable", retry_after_seconds: 1 },
			};
		}
		return holds.held(intent.payload_hash)
			? {
					ok: false,
					failure: {
						kind: "blob_gc_in_progress",
						retry_after_seconds: BLOB_GC_HELD_RETRY_SECONDS,
					},
				}
			: authorized;
	}

	/**
	 * Verify storage evidence and atomically publish a blob reference, under the ticket on
	 * `route`, with the write gate of `guideTokens` or of the signed upload grant `uploadGrant`
	 * (see {@link Vault.blobGuideGate}).
	 */
	async commitBlob(
		context: AuthorizationContext,
		intent: TextMutationIntent,
		ticketId: string,
		route: AdmissionRoute,
		key?: IdempotencyKey,
		guideTokens?: readonly string[],
		uploadGrant?: string,
	): Promise<TextMutationResult> {
		const gate = await this.blobGuideGate(
			context,
			route,
			guideTokens,
			uploadGrant,
		);
		if (!gate.ok) return gate;
		return this.withMemoryRepair(
			this.textStore.commitBlob(
				context,
				intent,
				ticketId,
				route,
				key,
				gate.gate,
			),
		);
	}

	/**
	 * Select blob metadata under current policy and the optional response ticket. Public HTTP reads
	 * always supply that ticket. `route` is the caller's authenticated Worker route. On `mcp` with
	 * the folder-guide feature on and `guide` options, the result also carries the guide chain of
	 * the path. It never carries a guide token.
	 */
	readBlobMetadata(
		context: AuthorizationContext,
		request: TextReadRequest,
		route: AdmissionRoute,
		admissionId?: string,
		guide?: GuideReadOptions,
	) {
		return this.textStore.readBlobMetadata(
			context,
			request,
			admissionId,
			this.guideSelection(route, guide),
		);
	}

	/**
	 * Select inline text under current policy and the optional response ticket. Public HTTP reads
	 * always supply that ticket. `route` is the caller's authenticated Worker route. On `mcp` with
	 * the folder-guide feature on and `guide` options, the result also carries the guide chain of
	 * the path and, for a full read of a usable guide with `guide.token`, a `guide_token`. The
	 * token signs the delivery record that the read transaction selected, for the caller grant,
	 * after that transaction commits.
	 */
	async readText(
		context: AuthorizationContext,
		request: TextReadRequest,
		route: AdmissionRoute,
		admissionId?: string,
		guide?: GuideReadOptions,
	): Promise<TextReadResult> {
		const result = await this.textStore.readText(
			context,
			request,
			admissionId,
			this.guideSelection(route, guide),
		);
		return deliverGuideToken(result, context.grant_id, this.guideTokenKeys);
	}

	/**
	 * Guide work for one content read: none unless the route is `mcp`, the configuration is `on`,
	 * and the caller sent valid guide options. The REST route never gets guide fields, and an
	 * invalid configuration omits them.
	 */
	private guideSelection(
		route: AdmissionRoute,
		guide: GuideReadOptions | undefined,
	): GuideReadSelection | undefined {
		if (
			route !== "mcp" ||
			guide === undefined ||
			this.folderGuides.kind !== "on"
		)
			return undefined;
		const options = GuideReadOptionsSchema.safeParse(guide);
		if (!options.success) return undefined;
		return {
			config: this.folderGuides,
			token: options.data.token,
			...(options.data.etag === undefined ? {} : { etag: options.data.etag }),
		};
	}

	/** Close an owned admission after a known or uncertain operation outcome. */
	finishAdmission(
		context: AuthorizationContext,
		ticketId: string,
		completion: AdmissionCompletion,
	): AdmissionFinishResult {
		return this.admissionAuthority.finish(context, ticketId, completion);
	}

	/** Bind a complete rename command to its source-only capacity lease, which must carry `route`. */
	authorizeRenameSource(
		context: AuthorizationContext,
		intent: OperationIntent,
		admissionId: string,
		route: AdmissionRoute,
		key?: string,
	): Promise<AdmissionResult> {
		return this.admissionAuthority.authorizeRenameSource(
			context,
			intent,
			admissionId,
			route,
			key,
		);
	}

	/**
	 * Store one signed transfer grant for the issuing context under its token hash. Returns the
	 * expiry, or the policy, write gate, precondition, or per-client cap refusal. See
	 * `SqliteTransferGrants.issue`. An upload grant on `route` gets the write gate of
	 * `guideTokens` (see {@link Vault.guideWriteGate}), so only the `mcp` route with the feature
	 * on meets it. A download grant gets no gate.
	 */
	async issueTransferGrant(
		context: AuthorizationContext,
		request: unknown,
		route: AdmissionRoute,
		guideTokens?: readonly string[],
	): Promise<TransferGrantIssueResult> {
		if (
			TransferGrantIssueRequestSchema.safeParse(request).data?.kind !== "upload"
		)
			return this.transferGrants.issue(context, request);
		const gate = await this.guideWriteGate(context, route, guideTokens);
		if (!gate.ok) return gate;
		return this.transferGrants.issue(context, request, gate.gate);
	}

	/**
	 * Find one live grant by token hash with its issuing context, after the revocation and route
	 * scope checks. Every unusable token returns the same `not_found`. No row changes.
	 */
	findTransferGrant(
		tokenHash: string,
		kind: string,
	): TransferGrantLookupResult {
		return this.transferGrants.find(tokenHash, kind);
	}

	/**
	 * Mark one unexpired grant used: a download once, an upload with its receipt ETag. Returns
	 * whether this call holds the use.
	 */
	markTransferGrantUsed(
		tokenHash: string,
		kind: string,
		etag?: string,
	): boolean {
		return this.transferGrants.markUsed(tokenHash, kind, etag);
	}

	/**
	 * Authorize a complete bounded intent on `route`, optionally binding a prior reservation that
	 * must carry the same route. A direct admission, including every read admission, stores it.
	 */
	authorize(
		context: AuthorizationContext,
		intent: OperationIntent,
		route: AdmissionRoute,
		admissionId?: string,
	): Promise<AdmissionResult> {
		return this.admissionAuthority.authorize(
			context,
			intent,
			route,
			admissionId,
		);
	}
}
