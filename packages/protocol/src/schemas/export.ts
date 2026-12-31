import { EpochSchema } from "@protocol/schemas/etag";
import { PathSchema } from "@protocol/schemas/path";
import { z } from "zod";

/** Maximum current files in one packed baseline manifest. */
export const MAX_EXPORT_FILE_COUNT = 10_000;

/**
 * Accept one millisecond-precise UTC timestamp as the archive idempotency identity. A text that
 * is not a date gives a parse failure: the canonical check runs also after the format check
 * fails, so it must not throw for a date that has no ISO text.
 */
const UtcTimestampSchema = z
	.string()
	.datetime({ precision: 3 })
	.refine((value) => {
		const date = new Date(value);
		return !Number.isNaN(date.getTime()) && date.toISOString() === value;
	});

/** Canonical manifest stored in `manifest.json` with exact current-file revisions. */
export const ExportManifestSchema = z
	.object({
		epoch: EpochSchema,
		head_seq: z.number().int().nonnegative().safe(),
		created_at: UtcTimestampSchema,
		files: z
			.array(
				z
					.object({
						path: PathSchema,
						rev: z.number().int().positive().safe(),
						hash: z.string().regex(/^[0-9a-f]{64}$/),
						size: z.number().int().nonnegative().safe(),
					})
					.strict(),
			)
			.max(MAX_EXPORT_FILE_COUNT),
	})
	.strict()
	.superRefine((manifest, context) => {
		let totalBytes = 0;
		let previousPath: string | undefined;
		for (const file of manifest.files) {
			if (
				previousPath !== undefined &&
				compareUnicodeCodePoints(file.path, previousPath) <= 0
			)
				context.addIssue({
					code: "custom",
					message: "Export paths must be unique and sorted",
					path: ["files"],
				});
			previousPath = file.path;
			totalBytes += file.size;
			if (!Number.isSafeInteger(totalBytes)) {
				context.addIssue({
					code: "custom",
					message: "Export source byte count exceeds the safe integer range",
					path: ["files"],
				});
				return;
			}
		}
	});

/** Compare NFC vault paths in the same Unicode code-point order as SQLite UTF-8 binary keys. */
function compareUnicodeCodePoints(left: string, right: string): number {
	const leftPoints = Array.from(
		left,
		(character) => character.codePointAt(0) ?? 0,
	);
	const rightPoints = Array.from(
		right,
		(character) => character.codePointAt(0) ?? 0,
	);
	for (
		let index = 0;
		index < Math.min(leftPoints.length, rightPoints.length);
		index += 1
	) {
		const difference = (leftPoints[index] ?? 0) - (rightPoints[index] ?? 0);
		if (difference !== 0) return difference;
	}
	return leftPoints.length - rightPoints.length;
}

/** Start or resume one export under the exact timestamp idempotency identity. */
export const OwnerExportRequestSchema = z
	.object({ created_at: UtcTimestampSchema })
	.strict();

/**
 * Canonical failure kinds stored and returned by the owner export operation. Each kind is a fixed
 * code: it holds no stored content, no path and no text of the fault. `export_capture_failed` is
 * a capture that ended with a fault that has no other kind. `export_stalled` is an active export
 * that the service ended because it made no progress for its time bound.
 * `export_no_database_space` is a capture that the service refused before its first copy, because
 * the copy would grow the database past the capture budget.
 */
export const ExportFailureSchema = z
	.object({
		kind: z.enum([
			"export_storage_unavailable",
			"export_limit_exceeded",
			"export_source_unavailable",
			"export_capture_failed",
			"export_stalled",
			"export_no_database_space",
		]),
	})
	.strict();

/**
 * The failure kinds that each console release before OAB-127.10 accepts. Such a console refuses a
 * whole body that holds another kind. So an owner API member that those consoles read carries
 * only these kinds, and a new member carries the exact kind.
 */
export const LEGACY_EXPORT_FAILURE_KINDS = [
	"export_storage_unavailable",
	"export_limit_exceeded",
	"export_source_unavailable",
] as const;

/** Current export state returned to an owner while alarm batches continue. */
export const ExportOperationResultSchema = z
	.object({
		epoch: EpochSchema,
		created_at: UtcTimestampSchema,
		status: z.enum(["queued", "uploading", "complete", "failed"]),
		size: z.number().int().positive().safe().nullable(),
		failure: ExportFailureSchema.nullable(),
	})
	.strict()
	.superRefine((result, context) => {
		if ((result.status === "complete") !== (result.size !== null))
			context.addIssue({
				code: "custom",
				message: "Only complete exports carry a final size",
				path: ["size"],
			});
		if ((result.status === "failed") !== (result.failure !== null))
			context.addIssue({
				code: "custom",
				message: "Failed exports carry a typed failure",
				path: ["failure"],
			});
	});

/** One completed snapshot with an Access-protected owner download route. */
export const ExportSnapshotSchema = z
	.object({
		epoch: EpochSchema,
		created_at: UtcTimestampSchema,
		size: z.number().int().positive().safe(),
		download_url: z.string().min(1),
	})
	.strict();

/** Canonical completed-snapshot listing returned to the owner console. */
export const ExportSnapshotsSchema = z.array(ExportSnapshotSchema);

/** Largest count of export runs in one list page. */
export const EXPORT_LIST_PAGE_MAX = 100;

/**
 * Request of one page of export runs, newest first. `offset` is the count of newer runs that
 * the page skips. `limit` is the largest count of runs in the page.
 */
export const ExportListPageRequestSchema = z
	.object({
		offset: z.number().int().nonnegative().max(999_999_999),
		limit: z.number().int().min(1).max(EXPORT_LIST_PAGE_MAX),
	})
	.strict();

/**
 * State of one export run for the owner. `in_progress` is a queued or uploading export.
 * `removed` is a complete export whose archive the bucket rule deleted, so it has no download.
 */
export const ExportRunStateSchema = z.enum([
	"in_progress",
	"complete",
	"failed",
	"removed",
]);

/**
 * Work of a run in progress, from its stored cursor. The counts are source files and source
 * bytes of the snapshot, without the manifest and the ZIP records.
 */
export const ExportRunProgressSchema = z
	.object({
		files_done: z.number().int().nonnegative().safe(),
		files_total: z.number().int().nonnegative().safe(),
		bytes_done: z.number().int().nonnegative().safe(),
		bytes_total: z.number().int().nonnegative().safe(),
	})
	.strict();

/** Members of one export run, without the rules between them. */
const exportRunShape = {
	epoch: EpochSchema,
	created_at: UtcTimestampSchema,
	state: ExportRunStateSchema,
	started_at: UtcTimestampSchema,
	finished_at: UtcTimestampSchema.nullable(),
	size: z.number().int().positive().safe().nullable(),
	files: z.number().int().nonnegative().safe().nullable(),
	progress: ExportRunProgressSchema.nullable(),
	failure: ExportFailureSchema.nullable(),
};

/** The members of a run that the rules of its state read. */
interface ExportRunFacts {
	state: z.infer<typeof ExportRunStateSchema>;
	finished_at: string | null;
	size: number | null;
	progress: unknown;
	failure: unknown;
}

/** Refuse a run with a member whose presence does not fit its state. */
function refineExportRun(run: ExportRunFacts, context: z.RefinementCtx): void {
	/** Refuse a member whose presence does not fit the state of the run. */
	const expect = (fits: boolean, member: string, message: string) => {
		if (!fits) context.addIssue({ code: "custom", message, path: [member] });
	};
	expect(
		(run.state === "in_progress") === (run.progress !== null),
		"progress",
		"Only a run in progress carries progress",
	);
	expect(
		(run.state === "failed") === (run.failure !== null),
		"failure",
		"Failed runs carry a typed failure",
	);
	expect(
		(run.state === "complete" || run.state === "removed") ===
			(run.size !== null),
		"size",
		"Only complete runs carry a final size",
	);
	expect(
		(run.state === "in_progress") === (run.finished_at === null),
		"finished_at",
		"Only a run in progress has no finish time",
	);
}

/**
 * One export run in the owner list. `created_at` is its identity. `started_at` is the time the
 * capture ran, and `finished_at` the time the run became complete or failed, `null` while it
 * runs. `size` is the archive byte count of a complete or removed run. `files` is the count of
 * files in the snapshot, or `null` when the stored state does not have it. `progress` is present
 * only for `in_progress`, and `failure` only for `failed`.
 */
export const ExportRunSchema = z
	.object(exportRunShape)
	.strict()
	.superRefine(refineExportRun);

/**
 * Build the schema of one export run of the owner API: the run with its download and with
 * `failure` as the schema of the caller. The members of the run keep the rules of their state.
 */
export function ownerExportRunSchema<Failure extends z.ZodType>(
	failure: Failure,
) {
	return z
		.object({
			...exportRunShape,
			download_url: z.string().min(1).nullable(),
			failure,
		})
		.strict()
		.superRefine((run, context) =>
			refineExportRun(run as ExportRunFacts, context),
		);
}

/**
 * One page of the export list. `runs` holds the runs of the page in each state, newest first, and
 * `total` counts the runs of each page. A failed run is in `runs` only, so the page stays bounded.
 * `count` and `bytes` cover each completed export, also one whose archive the bucket rule
 * removed. `retained_count` and `retained_bytes` cover only the completed exports whose archive
 * remains. `latest_created_at` is the identity time of the newest completed export, or `null`
 * when none is complete. `last_terminal` is the run that became complete or failed last, and
 * `last_terminal_ended_at` is the time when it did. `oldest_started_at` is the start time of the
 * oldest run. `vault_created_at` is the creation time of the Vault, or `null` when the stored
 * value is not a time. `failed_attempt_at` is the time of the last start whose failure the
 * service could not store as a run, or `null` when no start left that signal.
 */
export const ExportListPageSchema = z
	.object({
		runs: z.array(ExportRunSchema).max(EXPORT_LIST_PAGE_MAX),
		total: z.number().int().nonnegative().safe(),
		count: z.number().int().nonnegative().safe(),
		bytes: z.number().int().nonnegative().safe(),
		retained_count: z.number().int().nonnegative().safe(),
		retained_bytes: z.number().int().nonnegative().safe(),
		latest_created_at: UtcTimestampSchema.nullable(),
		last_terminal: ExportOperationResultSchema.nullable(),
		last_terminal_ended_at: UtcTimestampSchema.nullable(),
		oldest_started_at: UtcTimestampSchema.nullable(),
		vault_created_at: UtcTimestampSchema.nullable(),
		failed_attempt_at: UtcTimestampSchema.nullable(),
	})
	.strict();

/** Validated current-file manifest DTO used by archive restore procedures. */
export type ExportManifest = z.infer<typeof ExportManifestSchema>;
/** Validated asynchronous owner operation state. */
export type ExportOperationResult = z.infer<typeof ExportOperationResultSchema>;
/** Validated persisted or returned export failure. */
export type ExportFailure = z.infer<typeof ExportFailureSchema>;
/** Validated request of one export list page. */
export type ExportListPageRequest = z.infer<typeof ExportListPageRequestSchema>;
/** Validated page of the export list with the totals of each completed export. */
export type ExportListPage = z.infer<typeof ExportListPageSchema>;
/** Validated export run of the owner list. */
export type ExportRun = z.infer<typeof ExportRunSchema>;
/** Validated completed owner snapshot and protected download path. */
export type ExportSnapshot = z.infer<typeof ExportSnapshotSchema>;
