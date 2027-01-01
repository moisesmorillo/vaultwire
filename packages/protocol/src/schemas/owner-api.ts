/**
 * Contracts of the owner console API `/owner/api/v1/*`. The browser application of the owner
 * console reads and changes the service only through these bodies. Every route is behind
 * Cloudflare Access and the canonical service origin. Every change also needs the same origin
 * and one CSRF state from `POST /owner/api/v1/csrf`, sent in the {@link OWNER_API_CSRF_HEADER}
 * header. A state works one time, for ten minutes, in the browser that requested it.
 * @packageDocumentation
 */
import {
	ClientGenerationSchema,
	ClientPageCursorSchema,
	ListClientGrantsResultSchema,
	OwnerClientSchema,
} from "@protocol/schemas/auth";
import {
	BlobGcCleanupSchema,
	BlobGcPreviewSchema,
	BlobGcReportConfirmationSchema,
	BlobGcStatusSchema,
	StorageUsageSchema,
} from "@protocol/schemas/blob-gc";
import { EpochSchema } from "@protocol/schemas/etag";
import {
	ExportFailureSchema,
	ExportOperationResultSchema,
	ExportSnapshotsSchema,
	LEGACY_EXPORT_FAILURE_KINDS,
	ownerExportRunSchema,
} from "@protocol/schemas/export";
import { MemoryProjectIdSchema } from "@protocol/schemas/memory";
import {
	MEMORY_IMPORT_SELECTION_MAX,
	MEMORY_RECORD_SELECTION_MAX,
	MemoryOwnerActionSchema,
	MemoryOwnerIssuesSchema,
	MemoryOwnerRevisionSchema,
	MemoryOwnerStateSchema,
	MemoryRecordRefSchema,
} from "@protocol/schemas/memory-owner";
import { OwnerPreferencesSchema } from "@protocol/schemas/owner-preferences";
import { z } from "zod";

/** Path prefix of every owner console API route. */
export const OWNER_API_PREFIX = "/owner/api/v1";

/** Request header that carries the one-use CSRF state of a change. */
export const OWNER_API_CSRF_HEADER = "x-vaultwire-csrf";

/**
 * Stable code of each API error. The application selects its translated text by the code. The
 * English `message` of the body is the text of the retired server pages.
 * - `unauthorized` 401, `forbidden` 403, `not_found` 404, `unavailable` 503.
 * - `invalid_form` 400: the body, the CSRF header or the browser cookie is absent or malformed.
 * - `csrf_rejected` 403: the CSRF state is unknown, used or older than ten minutes.
 * - Clients: `invalid_client_name` 400, `client_not_found` 404, `client_removal_blocked` 409,
 *   `oauth_cleanup_unavailable` 503.
 * - Cleanup: `blob_gc_report_changed` 409: the stored report of the automatic cleanup is not
 *   the one that the owner confirmed, or it cannot be confirmed. Nothing changed.
 * - Memory actions: `invalid_action` 400, `invalid_budget` 400, `confirm_zero_required` 400,
 *   `alias_gone`, `project_gone`, `grant_gone`, `conflict_gone` and `memory_state_unavailable`
 *   404, `project_in_use` 409, `stale_revision` 412.
 * - Preferences: `stale_revision` 412 with the current `preferences`.
 * - Records: `invalid_selection` 400, `form_used` 403, `project_suspended` 409,
 *   `records_changed` 412.
 * - Import: `import_invalid` 400, `import_form_used` 403, `import_suspended` 409,
 *   `import_changed` 412, `import_capacity` 507 with the `limit` name.
 */
export const OwnerApiErrorCodeSchema = z.enum([
	"unauthorized",
	"forbidden",
	"not_found",
	"unavailable",
	"invalid_form",
	"csrf_rejected",
	"invalid_client_name",
	"client_not_found",
	"client_removal_blocked",
	"client_changed",
	"blob_gc_report_changed",
	"oauth_cleanup_unavailable",
	"invalid_action",
	"invalid_budget",
	"confirm_zero_required",
	"alias_gone",
	"project_gone",
	"grant_gone",
	"conflict_gone",
	"memory_state_unavailable",
	"project_in_use",
	"stale_revision",
	"invalid_selection",
	"form_used",
	"project_suspended",
	"records_changed",
	"import_invalid",
	"import_form_used",
	"import_suspended",
	"import_changed",
	"import_capacity",
]);

/**
 * Error body of every API route, except the blob collection failure, which keeps its
 * `BlobGcOperationFailureSchema` body with status 503. `limit` is present only for
 * `import_capacity`. `preferences` is present only for the `stale_revision` answer of
 * `POST /preferences`: the current stored value, which the refused change did not alter.
 */
export const OwnerApiErrorSchema = z
	.object({
		code: OwnerApiErrorCodeSchema,
		message: z.string().min(1).max(512),
		limit: z.string().min(1).max(64).optional(),
		preferences: OwnerPreferencesSchema.optional(),
	})
	.strict();

/**
 * Body of `GET /session`: the service facts of the sidebar and the features of the deployment.
 * `host` is `null` when the service origin does not parse. It holds no identity and no secret.
 */
export const OwnerApiSessionSchema = z
	.object({
		service: z
			.object({
				host: z.string().min(1).max(255).nullable(),
				worker_version: z.string().min(1).max(64),
			})
			.strict(),
		memory_enabled: z.boolean(),
	})
	.strict();

/** Body of `POST /csrf`: one new CSRF state. It replaces each earlier state of the browser. */
export const OwnerApiCsrfSchema = z.object({ csrf: z.uuid() }).strict();

/** Body of `POST /clients/:clientId/rename`. The server stores the trimmed name. */
export const OwnerApiRenameRequestSchema = z
	.object({ name: z.string().trim().min(1).max(80) })
	.strict();

/**
 * Body of a change without parameters: export start and blob collection. The
 * object must be empty, so a request with a condition that the route does not know is refused.
 */
export const OwnerApiEmptyRequestSchema = z.object({}).strict();

/**
 * Body of `POST /blob-gc`. It has one member at most.
 *
 * - Without a member, the request starts a cleanup when none is active, and else runs the next
 *   step.
 * - `continue: true` only runs the next step of an active cleanup and never starts one: when
 *   the cleanup that the owner saw is over, nothing changes.
 * - `confirm` starts a cleanup as the empty body does, and carries the count and the size of
 *   the unused files that the owner read and confirmed. The service removes more files than
 *   its safety limit only when the files that the run selects have exactly these numbers.
 * - `accept_database: true` starts nothing. It tells the service that the owner accepts the
 *   current database after the service found it older than the one of an earlier cleanup.
 * - `confirm_report` starts nothing. It carries the time and the totals of the report of the
 *   automatic cleanup that the owner read and confirmed. The service stores the confirmation
 *   only when its stored report has exactly these values. Then the automatic cleanup can
 *   remove files.
 */
export const OwnerApiBlobGcRequestSchema = z.union([
	z.object({}).strict(),
	z.object({ continue: z.literal(true) }).strict(),
	z.object({ confirm: BlobGcPreviewSchema }).strict(),
	z.object({ accept_database: z.literal(true) }).strict(),
	z.object({ confirm_report: BlobGcReportConfirmationSchema }).strict(),
]);

/**
 * Body of `POST /clients/:clientId/revoke` and `POST /clients/:clientId/remove`. `generation` is
 * the client generation that the owner read. The server makes the change only while the client
 * still has that generation, in the transaction of the change. Another generation gets
 * `412 client_changed` and changes nothing.
 */
export const OwnerApiClientChangeRequestSchema = z
	.object({ generation: ClientGenerationSchema })
	.strict();

/**
 * The error codes with a 5xx status that a change route gives before it changes data. Each
 * other 5xx answer of a change does not say if the change ran: its result is unknown.
 * `oauth_cleanup_unavailable` comes before the revocation. `import_capacity` comes from the
 * transaction of a publication that changed nothing.
 */
export const OWNER_API_REFUSALS_BEFORE_EFFECT_5XX = [
	"oauth_cleanup_unavailable",
	"import_capacity",
] as const satisfies readonly z.infer<typeof OwnerApiErrorCodeSchema>[];

/** Body of each successful change that has no other result. */
export const OwnerApiDoneSchema = z.object({ ok: z.literal(true) }).strict();

/**
 * Body of `GET /clients/:clientId/grants`: one grant page and the client that owns it.
 * `client` is `null` when the listing does not have the client. That is not an error.
 */
export const OwnerApiClientGrantsSchema =
	ListClientGrantsResultSchema.safeExtend({
		client: OwnerClientSchema.nullable(),
	}).strict();

/**
 * Query of the two paged client reads. `cursor` is a `next_cursor` of an earlier answer: `v1:`
 * and a page offset. Each other text is refused, so a bad cursor is a request error and not a
 * storage failure.
 */
export const OwnerApiPageQuerySchema = z
	.object({
		cursor: ClientPageCursorSchema.regex(/^v1:(0|[1-9]\d{0,8})$/).optional(),
	})
	.strict();

/** Page sizes that the owner can select for a list of the console. */
export const OWNER_PAGE_SIZES = [50, 100] as const;

/** Page size of a console list when the URL names none. */
export const OWNER_DEFAULT_PAGE_SIZE = 50;

/**
 * Query of a read with a page size: `GET /clients` and `GET /exports`. `cursor` has the form of
 * {@link OwnerApiPageQuerySchema}. `limit` is one of {@link OWNER_PAGE_SIZES} in decimal digits,
 * and the parsed value is a number. Without `limit`, each route answers as before the page size
 * existed: the client list in pages of 32, and the export list whole.
 */
export const OwnerApiListQuerySchema = z
	.object({
		cursor: ClientPageCursorSchema.regex(/^v1:(0|[1-9]\d{0,8})$/).optional(),
		limit: z
			.enum(OWNER_PAGE_SIZES.map(String) as [string, ...string[]])
			.transform(Number)
			.optional(),
	})
	.strict();

/** The exact failure kinds, and `unknown` for a stored value that is not a kind. */
const ExportReasonSchema = z.union([
	ExportFailureSchema.shape.kind,
	z.literal("unknown"),
]);

/**
 * A failure kind as a console reads it. A kind that this console does not know becomes
 * `unknown`, so a newer service can add a kind and the console still shows the list.
 */
const ExportReasonAnswerSchema = z
	.string()
	.max(64)
	.transform((value) => {
		const known = ExportFailureSchema.shape.kind.safeParse(value);
		return known.success ? known.data : ("unknown" as const);
	});

/**
 * Schedule of the automatic exports. `intervalHours` is the count of hours between two starts.
 * A start is at each UTC hour that this count divides, with minute 0: 00:00, 03:00 and so on
 * to 21:00. The count must divide 24, so that each UTC day has the same hours. The service
 * starts the exports from this value, and the console names it in its texts.
 */
export const EXPORT_SCHEDULE = { intervalHours: 3 } as const;

/** The failure kinds of a member that a console before OAB-127.10 reads, and `unknown`. */
const LegacyExportKindSchema = z.enum([
	...LEGACY_EXPORT_FAILURE_KINDS,
	"unknown",
]);

/**
 * Build the schemas of the export bodies around one schema of a failure kind. The service uses
 * the exact kinds. The console uses the tolerant kinds. Each other member is the same.
 */
function exportBodySchemas<
	Reason extends z.ZodType<z.infer<typeof ExportReasonSchema>, string>,
>(
	reason: Reason,
	legacy: z.ZodType<z.infer<typeof ExportReasonSchema>, string>,
) {
	const run = ownerExportRunSchema(
		z.object({ kind: reason }).strict().nullable(),
	);
	const attention = z
		.object({
			stale: z.boolean(),
			stale_after_hours: z.number().int().positive(),
			last_failed: z
				.object({
					created_at: z.iso.datetime(),
					failed_at: z.iso.datetime(),
					kind: reason,
				})
				.strict()
				.nullable(),
		})
		.strict();
	const exports = z
		.object({
			next_run: z.iso.datetime(),
			snapshots: ExportSnapshotsSchema,
			runs: z.array(run).optional(),
			next_cursor: ClientPageCursorSchema.nullable().optional(),
			previous_cursor: ClientPageCursorSchema.nullable().optional(),
			completed: z
				.object({
					count: z.number().int().nonnegative().safe(),
					bytes: z.number().int().nonnegative().safe(),
					latest_created_at: z.iso.datetime().nullable(),
				})
				.strict()
				.optional(),
			retained: z
				.object({
					count: z.number().int().nonnegative().safe(),
					bytes: z.number().int().nonnegative().safe(),
				})
				.strict()
				.optional(),
			attention: attention.optional(),
			failed: z.array(
				z
					.object({
						created_at: z.iso.datetime(),
						kind: legacy,
						reason: reason.optional(),
					})
					.strict(),
			),
		})
		.strict();
	const started = z
		.object({
			epoch: ExportOperationResultSchema.shape.epoch,
			created_at: ExportOperationResultSchema.shape.created_at,
			status: ExportOperationResultSchema.shape.status,
			size: ExportOperationResultSchema.shape.size,
			failure: z
				.object({ kind: legacy, reason: reason.optional() })
				.strict()
				.nullable(),
		})
		.strict();
	return { run, attention, exports, started };
}

/** The export bodies as the service sends them, with the exact failure kinds. */
const exactExportBodies = exportBodySchemas(
	ExportReasonSchema,
	LegacyExportKindSchema,
);
/** The export bodies as a console reads them, with a tolerant failure kind. */
const answerExportBodies = exportBodySchemas(
	ExportReasonAnswerSchema,
	ExportReasonAnswerSchema,
);

/**
 * One export run of `GET /exports`: the run of the Vault with its download. `download_url` is
 * the Access-protected path of the archive of a `complete` run, and `null` in each other state.
 */
export const OwnerApiExportRunSchema = exactExportBodies.run;

/**
 * What needs the attention of the owner in the exports. `stale` is true when a slot of
 * {@link EXPORT_SCHEDULE} started more than one hour ago, and the newest complete export is not
 * newer than the slot before it. Without a complete export, the creation time of the Vault takes
 * its place. `stale_after_hours` is the time from an export that started at its slot to that
 * state: one interval and the margin of one hour, so 4 hours. An export that the owner started
 * between two slots can keep the state quiet for up to one interval more.
 * `last_failed` is the run that ended
 * last, when it failed, and `null` when it is complete or no run ended. `failed_at` is the time
 * when the service recorded the failure. When a start failed and the service could not store a
 * run for it, `last_failed` is that start with the kind `unknown`.
 */
export const OwnerApiExportAttentionSchema = exactExportBodies.attention;

/**
 * Body of `GET /exports`. `next_run` is the next start of {@link EXPORT_SCHEDULE} after the
 * read. `snapshots` are the completed
 * exports, newest first. `failed` holds the failed exports. Without a `limit`, an export that
 * still runs is in neither list.
 *
 * A request with a `limit` gets one page of `runs` and six more members. `runs` holds the runs
 * of the page in each state, newest first: in progress, complete, failed, and complete with a
 * removed archive. `snapshots` then holds only the runs of the page that have a download, and
 * `failed` only the failed runs of the page.
 * `next_cursor` and `previous_cursor` are the cursors of the older and of the newer page of
 * runs, or `null` when the list ends there. `completed` covers each completed export, not only
 * the page: their `count`, the sum of their sizes in `bytes`, and the identity time of the
 * newest one. `retained` covers only the completed exports whose archive remains in the bucket.
 * `attention` says if the exports need the owner. A request without a `limit` gets each
 * completed export and none of the six members.
 *
 * Compatibility: each console release before OAB-127.10 refuses the whole body when
 * `failed[].kind` is not one of {@link LEGACY_EXPORT_FAILURE_KINDS} or `unknown`. It removes a
 * member that it does not know. So `failed[].kind` holds only those values, a newer kind is
 * `unknown` there, and the new member `failed[].reason` holds the exact kind.
 */
export const OwnerApiExportsSchema = exactExportBodies.exports;

/**
 * Body of `POST /exports`: the state of the started export. A console release before OAB-127.10
 * accepts only {@link LEGACY_EXPORT_FAILURE_KINDS} in `failure.kind`. So a newer kind is
 * `export_storage_unavailable` there, and the new member `failure.reason` holds the exact kind.
 */
export const OwnerApiExportStartedSchema = exactExportBodies.started;

/**
 * `GET /exports` as a console reads it. A failure kind that the console does not know is
 * `unknown`. Each other member has the check of {@link OwnerApiExportsSchema}.
 */
export const OwnerApiExportsAnswerSchema = answerExportBodies.exports;

/** `POST /exports` as a console reads it, with the tolerant failure kind. */
export const OwnerApiExportStartedAnswerSchema = answerExportBodies.started;

/**
 * Body of `GET /blob-gc`: the dry-run inventory and the durable state of the collection.
 * `preview` is `null` when the service could not list the files now: the state and the facts
 * come without it, so the owner keeps the recovery actions.
 * `cleanup` and `usage` are present when the service can give them: the facts of the active
 * and of the last cleanup, and what uses the storage.
 */
export const OwnerApiBlobGcSchema = z
	.object({
		preview: BlobGcPreviewSchema.nullable(),
		status: BlobGcStatusSchema,
		cleanup: BlobGcCleanupSchema.optional(),
		usage: StorageUsageSchema.optional(),
	})
	.strict();

/** Most conflicts and quarantine paths in one memory body. */
const MEMORY_LIST_MAX = 64;

/**
 * Body of `GET /memory`, read in one transaction: the owner state with its revision, the count
 * of staged import items by project, the open issues with the budget use, the open conflicts
 * and the quarantine paths. Each stored string is unescaped text.
 */
export const OwnerApiMemorySchema = z
	.object({
		state: MemoryOwnerStateSchema,
		imports: z.record(
			MemoryProjectIdSchema,
			z.number().int().positive().safe(),
		),
		issues: MemoryOwnerIssuesSchema,
		/** `default` while the owner never set a semantic budget. */
		budget_source: z.enum(["default", "owner"]),
		conflicts: z
			.array(
				z
					.object({
						conflict_id: z.string().min(1),
						project_id: z.string().min(1),
						path: z.string(),
						/** Creation time in Unix milliseconds. */
						created_at: z.number().int().nonnegative().safe(),
					})
					.strict(),
			)
			.max(MEMORY_LIST_MAX),
		quarantine: z
			.object({
				paths: z.array(z.string()).max(MEMORY_LIST_MAX),
				/** Whether the folder holds more files than `paths`. */
				more: z.boolean(),
			})
			.strict(),
	})
	.strict();

/** One owner action with the zero budget confirmation, after the check of its body. */
const MemoryActionRequestBodySchema = z
	.object({
		action: MemoryOwnerActionSchema,
		confirm_zero: z.boolean().default(false),
	})
	.strict();

/**
 * Tell if a raw request body states both values of a semantic budget, or is not a budget
 * action. The budget schema gives 0 to an absent value, and 0 turns semantic work off, so the
 * owner must state both.
 */
function statesBothBudgetValues(raw: unknown): boolean {
	const action = (raw as { action?: unknown } | null)?.action as
		| { action?: unknown; budget?: unknown }
		| null
		| undefined;
	if (action?.action !== "set_semantic_budget") return true;
	const budget = action.budget as Record<string, unknown> | null | undefined;
	return ["daily_recalls", "monthly_recalls"].every(
		(name) => typeof budget?.[name] === "number",
	);
}

/**
 * Body of `POST /memory/actions`: one owner action at the owner revision that the screen showed.
 * `confirm_zero` approves a budget that turns semantic recall off.
 */
export const OwnerApiMemoryActionRequestSchema = z
	.unknown()
	.refine(statesBothBudgetValues, {
		message: "State the daily and the monthly budget",
	})
	.pipe(MemoryActionRequestBodySchema);

/** Scope of memory records: a project ID or general memory. */
const RecordScopeSchema = z.union([
	MemoryProjectIdSchema,
	z.literal("general"),
]);

/**
 * Body of `GET /memory/records?scope=` and of a deletion preview: the current records of one
 * scope, newest first, as unescaped text. `complete` is `false` while the server checks the notes
 * again. `suppressed` counts the records that recall skips.
 */
export const OwnerApiMemoryRecordsSchema = z
	.object({
		scope: z.string().min(1),
		label: z.string(),
		suspended: z.boolean(),
		epoch: EpochSchema,
		complete: z.boolean(),
		suppressed: z.number().int().nonnegative().safe(),
		records: z.array(
			z
				.object({
					memory_id: z.string().min(1),
					ledger_rev: z.number().int().nonnegative().safe(),
					kind: z.string(),
					condition: z.string(),
					learning: z.string(),
					/** Time of the first capture in Unix milliseconds. */
					learned_at: z.number().int().nonnegative().safe(),
					writer: z.string(),
				})
				.strict(),
		),
	})
	.strict();

/**
 * Body of `POST /memory/records/preview` and `POST /memory/records/delete`: from 1 through 64
 * different records of one scope, each at the ledger revision that the owner saw.
 */
export const OwnerApiRecordSelectionSchema = z
	.object({
		scope: RecordScopeSchema,
		epoch: EpochSchema,
		items: z
			.array(MemoryRecordRefSchema)
			.min(1)
			.max(MEMORY_RECORD_SELECTION_MAX)
			.refine(
				(items) =>
					new Set(items.map((item) => item.memory_id)).size === items.length,
			),
	})
	.strict();

/** Result of a deletion: the number of deleted records. */
export const OwnerApiRecordsDeletedSchema = z
	.object({
		deleted: z.number().int().positive().max(MEMORY_RECORD_SELECTION_MAX),
	})
	.strict();

/** Count of import items with one outcome. */
const ImportCountSchema = z
	.number()
	.int()
	.nonnegative()
	.max(MEMORY_IMPORT_SELECTION_MAX);

/** Outcome counts of one import publication. No count carries staged text. */
export const OwnerApiImportCountsSchema = z
	.object({
		published_project: ImportCountSchema,
		published_general: ImportCountSchema,
		duplicate: ImportCountSchema,
		retired: ImportCountSchema,
		discarded: ImportCountSchema,
	})
	.strict();

/**
 * Body of `GET /memory/import?project=` and of an import preview: the oldest staged items of one
 * project as unescaped text. `more` counts the items that wait past this list. A preview adds
 * the `choice` of each selected item and the `binding` digest of the exact selection.
 */
export const OwnerApiMemoryImportSchema = z
	.object({
		project: MemoryProjectIdSchema,
		label: z.string(),
		epoch: EpochSchema,
		items: z.array(
			z
				.object({
					id: z.string().min(1),
					kind: z.string(),
					condition: z.string(),
					learning: z.string(),
					origin: z.string(),
					client: z.string(),
					hint: z.string(),
					/** Expiry time in Unix milliseconds. */
					expires_at: z.number().int().nonnegative().safe(),
					choice: z
						.object({
							destination: z.enum(["project", "general", "discard"]),
							effect: OwnerApiImportCountsSchema.keyof(),
						})
						.strict()
						.optional(),
				})
				.strict(),
		),
		more: z.number().int().nonnegative().safe(),
		binding: z
			.string()
			.regex(/^[0-9a-f]{64}$/)
			.optional(),
	})
	.strict();

/** Result of `POST /memory/import/publish`. */
export const OwnerApiImportResultSchema = z
	.object({ counts: OwnerApiImportCountsSchema })
	.strict();

/** Result of `POST /memory/actions`: the new owner revision. */
export const OwnerApiMemoryActionResultSchema = z
	.object({ owner_revision: MemoryOwnerRevisionSchema })
	.strict();

/** Code of one owner console API error. */
export type OwnerApiErrorCode = z.infer<typeof OwnerApiErrorCodeSchema>;
/** Observed generation of a client revocation or removal. */
export type OwnerApiClientChangeRequest = z.infer<
	typeof OwnerApiClientChangeRequestSchema
>;
/** Error body of an owner console API route. */
export type OwnerApiError = z.infer<typeof OwnerApiErrorSchema>;
/** Service facts and features of the deployment. */
export type OwnerApiSession = z.infer<typeof OwnerApiSessionSchema>;
/** One new CSRF state. */
export type OwnerApiCsrf = z.infer<typeof OwnerApiCsrfSchema>;
/** One grant page and its client. */
export type OwnerApiClientGrants = z.infer<typeof OwnerApiClientGrantsSchema>;
/** Completed and failed exports with the next run. */
export type OwnerApiExports = z.infer<typeof OwnerApiExportsAnswerSchema>;
/** One export run of the owner list with its download. */
export type OwnerApiExportRun = NonNullable<OwnerApiExports["runs"]>[number];
/** What needs the attention of the owner in the exports. */
export type OwnerApiExportAttention = NonNullable<OwnerApiExports["attention"]>;
/** State of a started export, as a console reads it. */
export type OwnerApiExportStarted = z.infer<
	typeof OwnerApiExportStartedAnswerSchema
>;
/** Blob dry run and durable collection state. */
export type OwnerApiBlobGc = z.infer<typeof OwnerApiBlobGcSchema>;
/** Memory administration facts of one transaction. */
export type OwnerApiMemory = z.infer<typeof OwnerApiMemorySchema>;
/** One owner action with the zero budget confirmation, before validation defaults. */
export type OwnerApiMemoryActionRequest = z.input<
	typeof MemoryActionRequestBodySchema
>;
/** Current records of one memory scope. */
export type OwnerApiMemoryRecords = z.infer<typeof OwnerApiMemoryRecordsSchema>;
/** Selected records of one scope at their observed revisions. */
export type OwnerApiRecordSelection = z.infer<
	typeof OwnerApiRecordSelectionSchema
>;
/** Outcome counts of one import publication. */
export type OwnerApiImportCounts = z.infer<typeof OwnerApiImportCountsSchema>;
/** Staged import items of one project, or the preview of a selection. */
export type OwnerApiMemoryImport = z.infer<typeof OwnerApiMemoryImportSchema>;
