/**
 * The identity text of a change row, and the record of the last change row that retention
 * removed. The blob cleanup guard compares the history of the database by these identities.
 * @packageDocumentation
 */
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import { type changes, meta } from "@worker/infrastructure/sqlite/schema-model";
import { eq } from "drizzle-orm";

/**
 * The optional `meta` row that holds the identity text of the last change row that retention
 * removed. It needs no schema version: an absent row and a row that does not decode read as
 * no record.
 */
const PRUNED_CHANGE_KEY = "blob_gc_pruned_change_v1";

/**
 * Give the identity text of a change row: each column as one JSON array, with the sequence
 * first. Two databases give the same text only for the same change.
 */
export function changeIdentityText(row: typeof changes.$inferSelect): string {
	return JSON.stringify([
		row.seq,
		row.op,
		row.path,
		row.rev,
		row.hash,
		row.fromPath,
		row.fromRev,
		row.origin,
		row.at,
	]);
}

/**
 * Record `row` as the last change row that retention removed, in the transaction that removes
 * it. So the guard can still compare the history at that sequence.
 */
export function recordPrunedChange(
	tx: VaultTransaction,
	row: typeof changes.$inferSelect,
): void {
	const value = changeIdentityText(row);
	tx.insert(meta)
		.values({ key: PRUNED_CHANGE_KEY, value })
		.onConflictDoUpdate({ target: meta.key, set: { value } })
		.run();
}

/**
 * Give the identity text of the change row at `seq` when it is the last one that retention
 * removed. `null` for each other sequence, and when the record is absent or does not decode.
 */
export function prunedChangeText(
	tx: VaultTransaction,
	seq: number,
): string | null {
	const value = tx
		.select({ value: meta.value })
		.from(meta)
		.where(eq(meta.key, PRUNED_CHANGE_KEY))
		.all()[0]?.value;
	if (value === undefined) return null;
	try {
		const parsed: unknown = JSON.parse(value);
		return Array.isArray(parsed) && parsed[0] === seq ? value : null;
	} catch {
		return null;
	}
}
