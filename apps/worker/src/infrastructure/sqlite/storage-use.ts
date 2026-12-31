import { exportArchiveRemovedBefore } from "@worker/application/export-retention";
import {
	packedExports,
	vaultSchema,
} from "@worker/infrastructure/sqlite/schema-model";
import { and, eq, gt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

/** Reads the parts of the storage use that no other store gives. It changes no row. */
export class SqliteStorageUse {
	private readonly db;

	/** Bind the reader to the native SQLite store of the vault. */
	constructor(storage: DurableObjectStorage) {
		this.db = drizzle(storage, { schema: vaultSchema });
	}

	/**
	 * Count the complete exports whose archive the storage still keeps at `now`, and sum their
	 * bytes. The rule is `exportArchiveRemovedBefore`: an export counts while it ended after
	 * that time. An export without an end time uses its start time. The read scans the export
	 * rows, so the caller does not do it on each poll.
	 */
	retainedBackups(now: number): { count: number; bytes: number } {
		const endedAt = sql<number>`COALESCE(${packedExports.finishedAt}, ${packedExports.startedAt})`;
		const row = this.db
			.select({
				count: sql<number>`COUNT(*)`,
				bytes: sql<number>`COALESCE(SUM(${packedExports.size}), 0)`,
			})
			.from(packedExports)
			.where(
				and(
					eq(packedExports.status, "complete"),
					gt(endedAt, exportArchiveRemovedBefore(now)),
				),
			)
			.all()[0];
		return { count: row?.count ?? 0, bytes: row?.bytes ?? 0 };
	}
}
