/**
 * Reports of detached retries. A retry process has no standard streams, so it stores its final
 * counts in one local file, and the next hook of the host shows them one time. The file holds
 * session keys, counts and times only, never a token or candidate text.
 *
 * Each change runs under a lock file and replaces the whole file. So a hook that reads while a
 * retry writes loses no count and shows none twice.
 * @packageDocumentation
 */
import { join } from "node:path";
import {
	MemoryStoreError,
	processRuns,
	readPrivateJson,
	withFileLock,
	writePrivateJson,
} from "@memory-core/files";
import { type FlushReport, reportMessage } from "@memory-core/flush";
import type { MemoryRuntime } from "@memory-core/runtime";
import { hostOfKey } from "@memory-core/session";
import { z } from "zod";

/** Most session keys in the store. A new key then drops the key with the oldest report. */
export const MAX_RETRY_REPORTS = 32;

/** Longest lock wait of a hook in milliseconds, short against the recall deadline. */
const TAKE_LOCK_MS = 200;

/** One count of entries. */
const CountSchema = z.number().int().nonnegative();

/** Final counts of the retries that one session started, and the time of the last one. */
const StoredReportSchema = z
	.object({
		acknowledged: z
			.object({
				created: CountSchema,
				replaced: CountSchema,
				duplicate: CountSchema,
				retired: CountSchema,
				conflict: CountSchema,
				failed: CountSchema,
			})
			.strict(),
		unresolved: CountSchema,
		at: z.number().int(),
	})
	.strict();

/** Final counts of the retries of one session key. */
type StoredReport = z.infer<typeof StoredReportSchema>;

/** Store file: one report per session key. */
const ReportFileSchema = z
	.object({
		version: z.literal(1),
		reports: z.record(z.string(), StoredReportSchema),
	})
	.strict();

/** Path of the report store. */
function reportPath(runtime: MemoryRuntime): string {
	return join(runtime.directories.state, "retry-reports.json");
}

/**
 * Read the stored reports. A missing or unreadable store gives none: the counts are only a
 * notice, so the next write replaces a corrupt file.
 */
async function readReports(
	runtime: MemoryRuntime,
): Promise<[string, StoredReport][]> {
	try {
		const file = await readPrivateJson(reportPath(runtime), ReportFileSchema);
		return Object.entries(file?.reports ?? {});
	} catch (error) {
		if (error instanceof MemoryStoreError) return [];
		throw error;
	}
}

/** Replace the stored reports with `reports`. The caller holds the store lock. */
async function writeReports(
	runtime: MemoryRuntime,
	reports: [string, StoredReport][],
): Promise<void> {
	await writePrivateJson(reportPath(runtime), {
		version: 1,
		reports: Object.fromEntries(reports),
	});
}

/** Sum of two reports, with the time of `next`. */
function addReports(
	previous: StoredReport | undefined,
	next: StoredReport,
): StoredReport {
	if (previous === undefined) return next;
	const before = previous.acknowledged;
	const after = next.acknowledged;
	return {
		acknowledged: {
			created: before.created + after.created,
			replaced: before.replaced + after.replaced,
			duplicate: before.duplicate + after.duplicate,
			retired: before.retired + after.retired,
			conflict: before.conflict + after.conflict,
			failed: before.failed + after.failed,
		},
		unresolved: previous.unresolved + next.unresolved,
		at: next.at,
	};
}

/**
 * Add the final counts of one retry flush to the stored report of `sessionKey`, the session that
 * started the retry. It keeps no pending count, because a later flush reports the entries that
 * stay staged. Without a final count it writes nothing. A store failure propagates.
 */
export async function recordRetryReport(
	runtime: MemoryRuntime,
	sessionKey: string,
	report: FlushReport,
): Promise<void> {
	const final =
		report.unresolved +
		Object.values(report.acknowledged).reduce((sum, count) => sum + count, 0);
	if (final === 0) return;
	const next: StoredReport = {
		acknowledged: { ...report.acknowledged },
		unresolved: report.unresolved,
		at: runtime.now(),
	};
	await withFileLock(`${reportPath(runtime)}.lock`, async () => {
		const stored = await readReports(runtime);
		const previous = stored.find(([key]) => key === sessionKey)?.[1];
		const others = stored
			.filter(([key]) => key !== sessionKey)
			.sort(([, left], [, right]) => right.at - left.at)
			.slice(0, MAX_RETRY_REPORTS - 1);
		await writeReports(runtime, [
			...others,
			[sessionKey, addReports(previous, next)],
		]);
	});
}

/**
 * Remove the retry reports that the session of `sessionKey` must show, and return them as one
 * user line, or `undefined` for none. These are its own report and the reports of stopped
 * sessions of the same host, which have no later hook. A live session keeps its own report.
 *
 * A hook calls it one time per prompt or turn end. It never throws. When the store stays locked
 * for {@link TAKE_LOCK_MS}, it returns `undefined` and the reports wait for the next hook.
 */
export async function takeRetryReport(
	runtime: MemoryRuntime,
	sessionKey: string,
	alive: (pid: number) => boolean = processRuns,
): Promise<string | undefined> {
	const prefix = hostOfKey(sessionKey)?.prefix;
	/** Whether the session of `sessionKey` shows the report of `key`. */
	const shows = (key: string): boolean => {
		if (key === sessionKey) return true;
		const host = hostOfKey(key);
		return host !== undefined && host.prefix === prefix && !alive(host.pid);
	};
	try {
		// Most hooks find no report and take no lock.
		if (!(await readReports(runtime)).some(([key]) => shows(key)))
			return undefined;
		const taken = await withFileLock(
			`${reportPath(runtime)}.lock`,
			async () => {
				const stored = await readReports(runtime);
				const mine = stored.filter(([key]) => shows(key));
				if (mine.length > 0)
					await writeReports(
						runtime,
						stored.filter(([key]) => !shows(key)),
					);
				return mine;
			},
			{ timeoutMs: TAKE_LOCK_MS },
		);
		const total = taken.reduce<StoredReport | undefined>(
			(sum, [, report]) => addReports(sum, report),
			undefined,
		);
		return total === undefined
			? undefined
			: reportMessage(
					{
						acknowledged: total.acknowledged,
						pending: { uncertain: 0, deferred: 0 },
						acknowledged_not_deleted: 0,
						unresolved: total.unresolved,
					},
					"Vaultwire memory, background retry",
				);
	} catch {
		return undefined;
	}
}
