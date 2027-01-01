import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import { meta } from "@worker/infrastructure/sqlite/schema-model";
import { and, eq, gte, lt, sql } from "drizzle-orm";

/**
 * Prefix of the optional `meta` rows that hold a content hash for all time. One row has the key
 * `blob_gc_held:<sha256>` and, as its value, the Unix time in milliseconds of the hold.
 *
 * The bucket has no conditional delete, and a delete by key removes each later object of the
 * same key. So when the result of a delete request is not known, a late arrival of that request
 * could remove a new upload of the same content. The service therefore never accepts that
 * content again: a held hash refuses each publication, and no code removes a row. The rows need
 * no schema version, and an earlier Worker ignores them.
 */
export const BLOB_GC_HELD_PREFIX = "blob_gc_held:";

/** The first key after each key of {@link BLOB_GC_HELD_PREFIX}: `;` follows `:`. */
const BLOB_GC_HELD_END = "blob_gc_held;";

/** Seconds that a refused publication of a held content waits before its next try. */
export const BLOB_GC_HELD_RETRY_SECONDS = 300;

/** Tell if the service holds `hash`, in the caller's transaction. */
export function isBlobHeld(tx: VaultTransaction, hash: string): boolean {
	return (
		tx
			.select({ key: meta.key })
			.from(meta)
			.where(eq(meta.key, `${BLOB_GC_HELD_PREFIX}${hash}`))
			.all().length > 0
	);
}

/** Hold each hash of `hashes` from `now` on, in the caller's transaction. A held hash stays. */
export function holdBlobs(
	tx: VaultTransaction,
	hashes: readonly string[],
	now: number,
): void {
	for (const hash of hashes)
		tx.insert(meta)
			.values({ key: `${BLOB_GC_HELD_PREFIX}${hash}`, value: String(now) })
			.onConflictDoNothing()
			.run();
}

/** Count the held hashes, in the caller's transaction. */
export function countHeldBlobs(tx: VaultTransaction): number {
	return (
		tx
			.select({ count: sql<number>`count(*)` })
			.from(meta)
			.where(
				and(gte(meta.key, BLOB_GC_HELD_PREFIX), lt(meta.key, BLOB_GC_HELD_END)),
			)
			.all()[0]?.count ?? 0
	);
}
