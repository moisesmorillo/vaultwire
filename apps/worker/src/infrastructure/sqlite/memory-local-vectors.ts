/**
 * Local vectors of current memory records (schema 20, agent-memory spec, "Recall when needed").
 * The index can serve an accepted vector minutes later, so recall also compares the query with
 * these rows. The indexer writes them, and the memory projection deletes them in the commit that
 * retires the vector. Each function works inside the caller's transaction.
 * @packageDocumentation
 */
import {
	MEMORY_EMBEDDING_DIMENSIONS,
	MEMORY_SEMANTIC_MIN_SCORE,
	type MemoryVectorHit,
} from "@worker/application/memory-semantic";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import {
	memoryLocalVectors,
	memoryRegistry,
	memoryVectorState,
	meta,
} from "@worker/infrastructure/sqlite/schema-model";
import { and, asc, count, eq, inArray, isNull, ne, sql } from "drizzle-orm";

/** Most local vectors per scope. It equals the active records that recall reads per scope. */
export const MEMORY_LOCAL_VECTORS_PER_SCOPE = 128;

/**
 * Copy of `values` with length one, or `null` for a wrong dimension count, a number that is not
 * finite, or a zero vector, which has no direction.
 */
function unitVector(values: readonly number[]): Float32Array | null {
	if (values.length !== MEMORY_EMBEDDING_DIMENSIONS) return null;
	const norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
	if (!Number.isFinite(norm) || norm === 0) return null;
	return Float32Array.from(values, (value) => value / norm);
}

/** Dot product of two vectors of {@link MEMORY_EMBEDDING_DIMENSIONS} numbers. */
function dot(a: Float32Array, b: Float32Array): number {
	let sum = 0;
	for (let index = 0; index < MEMORY_EMBEDDING_DIMENSIONS; index += 1)
		sum += (a[index] ?? 0) * (b[index] ?? 0);
	return sum;
}

/**
 * Store the embedding of one outbox row as the only local vector of its record. It writes
 * nothing for a vector without a direction, or when the scope already holds
 * {@link MEMORY_LOCAL_VECTORS_PER_SCOPE} other records. Such a record is found through the index
 * only. The caller checks first that the row still asks for the vector.
 */
export function storeLocalVector(
	tx: VaultTransaction,
	row: typeof memoryVectorState.$inferSelect,
	values: readonly number[],
): void {
	const vector = unitVector(values);
	if (vector === null) return;
	const others =
		tx
			.select({ n: count() })
			.from(memoryLocalVectors)
			.where(
				and(
					eq(memoryLocalVectors.scope, row.scope),
					ne(memoryLocalVectors.memoryId, row.memoryId),
				),
			)
			.all()[0]?.n ?? 0;
	if (others >= MEMORY_LOCAL_VECTORS_PER_SCOPE) return;
	const stored = {
		vectorId: row.vectorId,
		epoch: row.epoch,
		rev: row.rev,
		modelGeneration: row.modelGeneration,
		vector,
	};
	tx.insert(memoryLocalVectors)
		.values({ scope: row.scope, memoryId: row.memoryId, ...stored })
		.onConflictDoUpdate({
			target: [memoryLocalVectors.scope, memoryLocalVectors.memoryId],
			set: stored,
		})
		.run();
}

/**
 * Odd obligation generation. Each change of `desired` adds one, and the first `present` has 1, so
 * a `present` row is odd. {@link reopenForLocalVector} adds one without a change of `desired`, so
 * an even `present` row already had its one try.
 */
const NOT_TRIED = sql`${memoryVectorState.obligationGeneration} % 2 = 1`;

/** Last place in an ascending order for the `present` rows that had their try. */
export const FILL_ROWS_LAST = sql`${memoryVectorState.desired} = 'present' AND NOT (${NOT_TRIED})`;

/**
 * At most `limit` vector IDs of current records without a local vector whose outbox row is closed,
 * such as a record that was indexed before schema 20. The registry must hold the same epoch and
 * revision, and `mayHaveVector` must accept the record. A row that had its try does not count. A
 * scope gives only as many rows as it has room for, so a record above
 * {@link MEMORY_LOCAL_VECTORS_PER_SCOPE} keeps its try until the scope has room. It reads the
 * registry once, with one key lookup per record in the other tables.
 */
export function findLocalVectorGaps(
	tx: VaultTransaction,
	limit: number,
	mayHaveVector: (
		record: Readonly<{ condition: string; conclusion: string }>,
	) => boolean,
): string[] {
	if (limit <= 0) return [];
	const rows = tx
		.select({
			vectorId: memoryVectorState.vectorId,
			scope: memoryVectorState.scope,
			condition: memoryRegistry.condition,
			conclusion: memoryRegistry.conclusion,
		})
		.from(memoryRegistry)
		.innerJoin(
			meta,
			and(eq(meta.key, "epoch"), eq(meta.value, memoryRegistry.epoch)),
		)
		// SQLite never moves the right table of a cross join to the left. Else it reads each retired
		// row of the outbox first, and their number only grows.
		.crossJoin(memoryVectorState)
		.leftJoin(
			memoryLocalVectors,
			and(
				eq(memoryLocalVectors.scope, memoryRegistry.scope),
				eq(memoryLocalVectors.memoryId, memoryRegistry.memoryId),
			),
		)
		.where(
			and(
				eq(memoryVectorState.scope, memoryRegistry.scope),
				eq(memoryVectorState.memoryId, memoryRegistry.memoryId),
				eq(memoryVectorState.epoch, memoryRegistry.epoch),
				eq(memoryVectorState.rev, memoryRegistry.rev),
				eq(memoryVectorState.desired, "present"),
				eq(memoryVectorState.reconcileState, "settled"),
				NOT_TRIED,
				isNull(memoryLocalVectors.vectorId),
			),
		)
		.orderBy(asc(memoryVectorState.updatedAt), asc(memoryVectorState.vectorId))
		.all();
	if (rows.length === 0) return [];
	const room = new Map(
		tx
			.select({ scope: memoryLocalVectors.scope, n: count() })
			.from(memoryLocalVectors)
			.groupBy(memoryLocalVectors.scope)
			.all()
			.map((row) => [row.scope, MEMORY_LOCAL_VECTORS_PER_SCOPE - row.n]),
	);
	const found: string[] = [];
	for (const row of rows) {
		if (found.length === limit) break;
		const left = room.get(row.scope) ?? MEMORY_LOCAL_VECTORS_PER_SCOPE;
		if (left <= 0 || !mayHaveVector(row)) continue;
		room.set(row.scope, left - 1);
		found.push(row.vectorId);
	}
	return found;
}

/**
 * Open one closed `present` row again for its one try to get a local vector, with a new obligation
 * generation ({@link NOT_TRIED}). The normal indexer step embeds, stores the local vector and
 * upserts. Until then the index keeps the old vector, so recall still finds the record.
 */
export function reopenForLocalVector(
	tx: VaultTransaction,
	vectorId: string,
	at: number,
): void {
	tx.update(memoryVectorState)
		.set({
			obligationGeneration: sql`${memoryVectorState.obligationGeneration} + 1`,
			reconcileState: "open",
			updatedAt: at,
		})
		.where(eq(memoryVectorState.vectorId, vectorId))
		.run();
}

/** Delete the local vector of one record, except when it is the vector `keep`. */
export function dropLocalVector(
	tx: VaultTransaction,
	record: Readonly<{ scope: string; memoryId: string }>,
	keep: string | null,
): void {
	tx.delete(memoryLocalVectors)
		.where(
			and(
				eq(memoryLocalVectors.scope, record.scope),
				eq(memoryLocalVectors.memoryId, record.memoryId),
				keep === null ? undefined : ne(memoryLocalVectors.vectorId, keep),
			),
		)
		.run();
}

/** Delete the local vectors with these vector IDs. The epoch sweep calls it with one batch. */
export function dropLocalVectorsById(
	tx: VaultTransaction,
	vectorIds: readonly string[],
): void {
	if (vectorIds.length === 0) return;
	tx.delete(memoryLocalVectors)
		.where(inArray(memoryLocalVectors.vectorId, [...vectorIds]))
		.run();
}

/**
 * Compare `query` with the local vectors of one scope, epoch and model generation, and return at
 * most `topK` hits with a score of at least {@link MEMORY_SEMANTIC_MIN_SCORE}, best first. One
 * indexed range read of at most {@link MEMORY_LOCAL_VECTORS_PER_SCOPE} rows. The hits have the
 * shape of index hits, so the caller joins both to the live registry with the same checks.
 */
export function searchLocalVectors(
	tx: VaultTransaction,
	query: readonly number[],
	options: Readonly<{
		scope: string;
		epoch: string;
		modelGeneration: number;
		topK: number;
	}>,
): MemoryVectorHit[] {
	const unit = unitVector(query);
	if (unit === null) return [];
	return tx
		.select()
		.from(memoryLocalVectors)
		.where(
			and(
				eq(memoryLocalVectors.scope, options.scope),
				eq(memoryLocalVectors.epoch, options.epoch),
				eq(memoryLocalVectors.modelGeneration, options.modelGeneration),
			),
		)
		.limit(MEMORY_LOCAL_VECTORS_PER_SCOPE)
		.all()
		.map((row) => ({
			vectorId: row.vectorId,
			score: dot(unit, row.vector),
			metadata: { memory_id: row.memoryId, rev: row.rev, epoch: row.epoch },
		}))
		.filter((hit) => hit.score >= MEMORY_SEMANTIC_MIN_SCORE)
		.sort((a, b) => b.score - a.score)
		.slice(0, options.topK);
}

/**
 * Whether the local vectors cover `records`: each record has a vector of its revision, in this
 * epoch and model generation, or may not have one at all. `mayHaveVector` answers the second
 * part. It runs only for a record without a vector. No record at all is covered too. When this
 * is `true`, the index can add no live hit to {@link searchLocalVectors}. One indexed range read
 * without the vectors.
 */
export function coversLocalVectors<
	Row extends Readonly<{ memoryId: string; rev: number }>,
>(
	tx: VaultTransaction,
	options: Readonly<{ scope: string; epoch: string; modelGeneration: number }>,
	records: readonly Row[],
	mayHaveVector: (record: Row) => boolean,
): boolean {
	const stored = new Map(
		tx
			.select({
				memoryId: memoryLocalVectors.memoryId,
				rev: memoryLocalVectors.rev,
			})
			.from(memoryLocalVectors)
			.where(
				and(
					eq(memoryLocalVectors.scope, options.scope),
					eq(memoryLocalVectors.epoch, options.epoch),
					eq(memoryLocalVectors.modelGeneration, options.modelGeneration),
				),
			)
			.limit(MEMORY_LOCAL_VECTORS_PER_SCOPE)
			.all()
			.map((row) => [row.memoryId, row.rev]),
	);
	return records.every(
		(record) =>
			stored.get(record.memoryId) === record.rev || !mayHaveVector(record),
	);
}
