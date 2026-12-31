/**
 * Age at which the lifecycle rule of the backup bucket deletes an archive, in milliseconds:
 * 15 days. The rule is fixed in the bucket configuration, so the age decides and no read of
 * the bucket is necessary.
 */
export const EXPORT_ARCHIVE_RETENTION_MS = 15 * 24 * 60 * 60 * 1000;

/**
 * Give the limit time for `now`, in Unix milliseconds: the storage removed the archive of each
 * export that ended at this time or before it.
 */
export function exportArchiveRemovedBefore(now: number): number {
	return now - EXPORT_ARCHIVE_RETENTION_MS;
}

/**
 * Tell if the storage still keeps the archive of a complete export that ended at `endedAt`.
 * Each count of the backups that the owner can download uses this one rule. Both times are in
 * Unix milliseconds. An export that ended exactly {@link EXPORT_ARCHIVE_RETENTION_MS} before
 * `now` is removed.
 */
export function isExportArchiveRetained(endedAt: number, now: number): boolean {
	return endedAt > exportArchiveRemovedBefore(now);
}
