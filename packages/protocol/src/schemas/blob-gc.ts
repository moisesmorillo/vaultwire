import { z } from "zod";

/**
 * The safety limits of a cleanup run. The service enforces them and the console shows them.
 * - `maxCount`: a run that selects more unused files removes nothing.
 * - `shareFloor` and `shareDivisor`: a run that selects more than `shareFloor` files, and more
 *   than one part in `shareDivisor` of the listed files, removes nothing.
 * - `nightCap`: the most files that one automatic run removes. The next night removes more.
 * - `reportMarginFloor`, `reportMarginDivisor` and `reportNightFloor`: the most files that an
 *   automatic run can select under the report that the owner confirmed
 *   ({@link blobGcReportCeiling}). A run that selects more removes nothing.
 * Only a run of the owner with the exact confirmed numbers passes the first two limits.
 */
export const BLOB_GC_LIMITS = {
	maxCount: 500,
	shareDivisor: 5,
	shareFloor: 25,
	nightCap: 200,
	reportMarginFloor: 25,
	reportMarginDivisor: 10,
	reportNightFloor: 50,
} as const;

/**
 * Give the most files that an automatic run can select while the owner confirmed a report of
 * `count` files. It is the larger of two numbers:
 * - `count` plus a margin: one part in `reportMarginDivisor` of `count`, and
 *   `reportMarginFloor` at least.
 * - `reportNightFloor`, so a small report does not stop each later normal night.
 *
 * A run that selects more removes nothing and stores a new report, which needs a new
 * confirmation. The other limits of {@link BLOB_GC_LIMITS} apply first and are not changed.
 */
export function blobGcReportCeiling(count: number): number {
	const margin = Math.max(
		BLOB_GC_LIMITS.reportMarginFloor,
		Math.floor(count / BLOB_GC_LIMITS.reportMarginDivisor),
	);
	return Math.max(count + margin, BLOB_GC_LIMITS.reportNightFloor);
}

/**
 * What names the report that the owner confirms for the automatic cleanup: the time of the
 * report and its totals, as the console showed them when the owner opened the question. The
 * service accepts the confirmation only when the stored report has exactly these values.
 */
export const BlobGcReportConfirmationSchema = z
	.object({
		at: z.number().int().nonnegative().safe(),
		count: z.number().int().nonnegative().safe(),
		bytes: z.number().int().nonnegative().safe(),
	})
	.strict();

/** Canonical count and byte total for objects that current references do not protect. */
export const BlobGcPreviewSchema = z
	.object({
		count: z.number().int().nonnegative().safe(),
		bytes: z.number().int().nonnegative().safe(),
	})
	.strict();

/** Typed retryable rejection when a hash is under garbage-collection authority. */
export const BlobGcFailureSchema = z
	.object({
		kind: z.literal("blob_gc_in_progress"),
		retry_after_seconds: z.number().int().min(1).max(300),
	})
	.strict();

/** Typed retryable failure returned when owner inventory or execution fails. */
export const BlobGcOperationFailureSchema = z
	.object({
		kind: z.literal("blob_gc_unavailable"),
		retry_after_seconds: z.number().int().min(1).max(300),
	})
	.strict();

/** Durable phase and mark totals with a typed delete state and visible failure. */
export const BlobGcStatusSchema = z
	.object({
		phase: z.enum(["idle", "marking", "deleting"]),
		marked_count: z.number().int().nonnegative().safe(),
		marked_bytes: z.number().int().nonnegative().safe(),
		delete_state: z.enum(["idle", "active", "unknown"]),
		failure: z.enum(["blob_gc_unavailable"]).nullable(),
	})
	.strict();

/** Unix time in milliseconds of one cleanup event. */
const CleanupTimeSchema = z.number().int().nonnegative().safe();
/** Count of files or of bytes that a cleanup removed. */
const CleanupAmountSchema = z.number().int().nonnegative().safe();

/**
 * Facts of the cleanup of unused attachment files, apart from the durable state of
 * {@link BlobGcStatusSchema}. Each time is in Unix milliseconds.
 *
 * - `run` is `null` while no cleanup runs. During a run, `freed_count` and `freed_bytes` are the
 *   files that this run removed so far.
 * - `last` is the last cleanup that ended, or `null` when the service recorded none. An
 *   automatic run that removed nothing does not replace it.
 * - `automatic.enabled` tells if the deployment lets the service start a cleanup each night.
 *   `automatic.next_at` is the time of the next automatic start, or `null` when none is planned.
 * - `retry` is `null` while the last step of a run did not fail. After a failure, `failures` is
 *   the count of failed steps in sequence, and `next_at` is the time of the next try of the
 *   service. `next_at` is `null` when the service stopped its tries at the limit. Then only a
 *   request of the owner tries again.
 * - `stopped` is `null` except while the delete state is `unknown`. `continue_at` is the time
 *   from which a request of the owner continues the cleanup, or `null` when the service does
 *   not know when the state started.
 * - `automatic.confirmed` tells if the deployment also confirms that no other vault keeps files
 *   in the same storage. Without it, the service starts no cleanup by itself.
 * - `report` is the result of the last automatic run that only counted. That run removes
 *   nothing: `count` and `bytes` are the files that it would remove, of `listed` files in the
 *   storage. `null` before the first such run and while the switch is off. An automatic run
 *   only counts until the owner confirms the stored report, and again when it selects more
 *   files than the confirmed report and its margin.
 * - `report_state` tells what the stored `report` lets the automatic cleanup do. `none`: no
 *   report. `refused`: a safety rule refused the run of the report (see `refusal`), so the
 *   owner cannot confirm it, and the next run reports again. `waiting`: the owner can confirm
 *   it, and no automatic run removes a file before that. `confirmed`: the owner confirmed
 *   exactly this report in the current activation, and an automatic run can remove files. When
 *   the service cannot read the guard now, a report that can be confirmed shows as `waiting`.
 * - `refusal` is `null` unless the last run ended before a removal because a safety rule
 *   refused it. `count` is the count of files that the run selected, of `listed` files in the
 *   storage. `too_many`: more than the service removes without the exact numbers that the owner
 *   confirmed. `few_files`: the vault has no file, or almost none, and the storage has files.
 *   `database_restored`: the database does not continue the history that an earlier cleanup
 *   saw, and each run is refused until the owner accepts the database. `guard_invalid`: the
 *   guard of the cleanup in the storage does not decode, and each run and each upload of an
 *   attachment is refused until the owner accepts the database.
 * - `held` lists the file contents that the service refuses as an upload, because a removal
 *   request for them has an unknown result. `release_at` is the earliest time at which the
 *   refusal of a content ends: 24 hours after its last removal request or unknown result. The
 *   list has at most 200 entries, in the order of `release_at`. `held_count` is the count of
 *   all of them, or `null` when the service cannot read the guard now. `held_all_until` is the
 *   time until which the service refuses each attachment upload, after the owner replaced a
 *   guard that did not decode, or `null`.
 * - The refusal kind `holds_full` says that the held contents are at the limit of the service.
 *   No cleanup runs until some of them end. Its `count` is the count of the held contents.
 */
export const BlobGcCleanupSchema = z
	.object({
		run: z
			.object({
				freed_count: CleanupAmountSchema,
				freed_bytes: CleanupAmountSchema,
			})
			.strict()
			.nullable(),
		last: z
			.object({
				finished_at: CleanupTimeSchema,
				freed_count: CleanupAmountSchema,
				freed_bytes: CleanupAmountSchema,
			})
			.strict()
			.nullable(),
		automatic: z
			.object({
				enabled: z.boolean(),
				confirmed: z.boolean(),
				next_at: CleanupTimeSchema.nullable(),
			})
			.strict(),
		retry: z
			.object({
				failures: z.number().int().positive().safe(),
				next_at: CleanupTimeSchema.nullable(),
			})
			.strict()
			.nullable(),
		stopped: z
			.object({ continue_at: CleanupTimeSchema.nullable() })
			.strict()
			.nullable(),
		report: z
			.object({
				at: CleanupTimeSchema,
				count: CleanupAmountSchema,
				bytes: CleanupAmountSchema,
				listed: CleanupAmountSchema,
			})
			.strict()
			.nullable(),
		refusal: z
			.object({
				kind: z.enum([
					"too_many",
					"few_files",
					"database_restored",
					"guard_invalid",
					"holds_full",
				]),
				at: CleanupTimeSchema,
				count: CleanupAmountSchema,
				listed: CleanupAmountSchema,
			})
			.strict()
			.nullable(),
		held: z
			.array(
				z
					.object({
						hash: z.string().regex(/^[0-9a-f]{64}$/),
						release_at: CleanupTimeSchema,
					})
					.strict(),
			)
			.max(200),
		held_count: CleanupAmountSchema.nullable(),
		held_all_until: CleanupTimeSchema.nullable(),
		report_state: z.enum(["none", "refused", "waiting", "confirmed"]),
	})
	.strict();

/**
 * The part of {@link BlobGcCleanupSchema} that a run records: the active run and the last
 * cleanup that ended. The other parts come from the control state of the service.
 */
export const BlobGcCleanupTotalsSchema = BlobGcCleanupSchema.pick({
	run: true,
	last: true,
}).strict();

/**
 * What uses the storage of the vault, in bytes. A `null` size means that the service could not
 * measure it now. The server owns each limit, so a client must not pin a value.
 *
 * - `database` is the whole SQLite database of the vault: the notes, their history and each
 *   other record of the service. `limit_bytes` is the size at which the service refuses new
 *   content.
 * - `attachments` is the sum of the attachment files that a current file or a kept version uses.
 *   It has no limit. `warning_bytes` is the size at which the service reports high use.
 * - `backups` covers each completed backup whose archive the storage still keeps: the storage
 *   removes an archive 15 days after the backup ended. `null` when the service could not read
 *   them.
 * - `measured_at` is the Unix time in milliseconds of the measurement. The service does not
 *   measure on each read, so the values can be some minutes old.
 */
export const StorageUsageSchema = z
	.object({
		database: z
			.object({
				bytes: CleanupAmountSchema.nullable(),
				limit_bytes: z.number().int().positive().safe(),
			})
			.strict(),
		attachments: z
			.object({
				bytes: CleanupAmountSchema.nullable(),
				warning_bytes: z.number().int().positive().safe(),
			})
			.strict(),
		backups: z
			.object({ count: CleanupAmountSchema, bytes: CleanupAmountSchema })
			.strict()
			.nullable(),
		measured_at: CleanupTimeSchema,
	})
	.strict();

/** Validated owner-facing dry-run or durable-mark measurement. */
export type BlobGcPreview = z.infer<typeof BlobGcPreviewSchema>;
/** The report that the owner confirms for the automatic cleanup. */
export type BlobGcReportConfirmation = z.infer<
	typeof BlobGcReportConfirmationSchema
>;
/** Validated transient publication refusal during garbage collection. */
export type BlobGcFailure = z.infer<typeof BlobGcFailureSchema>;
/** Validated retry response for owner preview or execution failures. */
export type BlobGcOperationFailure = z.infer<
	typeof BlobGcOperationFailureSchema
>;
/** Validated durable collection phase and mark measurement. */
export type BlobGcStatus = z.infer<typeof BlobGcStatusSchema>;
/** Validated run totals of the active and of the last cleanup. */
export type BlobGcCleanupTotals = z.infer<typeof BlobGcCleanupTotalsSchema>;
/** Validated facts of the active, the last and the automatic cleanup, and of its retries. */
export type BlobGcCleanup = z.infer<typeof BlobGcCleanupSchema>;
/** Validated storage use with the limits of the server. */
export type StorageUsage = z.infer<typeof StorageUsageSchema>;
