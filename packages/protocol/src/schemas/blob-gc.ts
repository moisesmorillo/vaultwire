import { z } from "zod";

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
