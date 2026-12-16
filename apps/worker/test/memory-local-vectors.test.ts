import { MEMORY_EMBEDDING_DIMENSIONS } from "@worker/application/memory-semantic";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import {
	MEMORY_LOCAL_VECTORS_PER_SCOPE,
	searchLocalVectors,
	storeLocalVector,
} from "@worker/infrastructure/sqlite/memory-local-vectors";
import {
	type memoryVectorState,
	vaultSchema,
} from "@worker/infrastructure/sqlite/schema-model";
import { withTextStore } from "@worker/test-fixtures/text-files";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it } from "vitest";

/** Scope of the test records. */
const SCOPE = "a".repeat(32);

/** Outbox row of record `n` in `scope`, with the fields that the store reads. */
function outboxRow(
	n: number,
	scope = SCOPE,
): typeof memoryVectorState.$inferSelect {
	return {
		vectorId: `vector-${scope}-${n}`,
		scope,
		memoryId: `memory-${n}`,
		epoch: "epoch",
		rev: 1,
		modelGeneration: 1,
		desired: "present",
		obligationGeneration: 1,
		inflightOps: 0,
		uncertainOps: 0,
		confirmedState: "absent",
		reconcileState: "open",
		updatedAt: 1,
	};
}

/** Vector of length `length` whose cosine with the first axis is `score`. */
function vectorOf(score: number, length = 1): number[] {
	const values = Array.from({ length: MEMORY_EMBEDDING_DIMENSIONS }, () => 0);
	values[0] = score * length;
	values[1] = Math.sqrt(1 - score ** 2) * length;
	return values;
}

/** Run `body` in one transaction of a new isolated vault. */
function inVault(body: (tx: VaultTransaction) => void): Promise<void> {
	return withTextStore(async (fixture) => {
		drizzle(fixture.storage, { schema: vaultSchema }).transaction(body);
	});
}

/** Local hits of `query` in `scope`, at most `topK`, as `[memory_id, score]`. */
function search(
	tx: VaultTransaction,
	query: readonly number[],
	scope = SCOPE,
	topK = 8,
) {
	return searchLocalVectors(tx, query, {
		scope,
		epoch: "epoch",
		modelGeneration: 1,
		topK,
	}).map((hit) => [hit.metadata.memory_id, hit.score] as const);
}

describe("local vectors", () => {
	it("returns the best eight of more hits, best first", async () => {
		await inVault((tx) => {
			for (let n = 0; n < 12; n += 1)
				storeLocalVector(tx, outboxRow(n), vectorOf(0.6 + n * 0.03));
			expect(search(tx, vectorOf(1)).map(([id]) => id)).toEqual(
				[11, 10, 9, 8, 7, 6, 5, 4].map((n) => `memory-${n}`),
			);
		});
	});

	it("gives the cosine for a vector and a query of another length", async () => {
		await inVault((tx) => {
			storeLocalVector(tx, outboxRow(1), vectorOf(0.8, 10));
			storeLocalVector(tx, outboxRow(2), vectorOf(0.4, 10));
			storeLocalVector(tx, outboxRow(3), vectorOf(0.7, 0.1));
			const hits = search(tx, vectorOf(1, 5));
			expect(hits.map(([id]) => id)).toEqual(["memory-1", "memory-3"]);
			expect(hits[0]?.[1]).toBeCloseTo(0.8, 5);
			expect(hits[1]?.[1]).toBeCloseTo(0.7, 5);
		});
	});

	it("keeps at most 128 records per scope, and still replaces a stored one", async () => {
		await inVault((tx) => {
			const cap = MEMORY_LOCAL_VECTORS_PER_SCOPE;
			expect(cap).toBe(128);
			for (let n = 0; n <= cap; n += 1)
				storeLocalVector(tx, outboxRow(n), vectorOf(0.6));
			/** Stored local vectors of every scope. */
			const count = () =>
				tx.select().from(vaultSchema.memoryLocalVectors).all().length;
			expect(count()).toBe(cap);
			storeLocalVector(tx, outboxRow(5), vectorOf(0.9));
			expect(count()).toBe(cap);
			expect(search(tx, vectorOf(1))[0]?.[0]).toBe("memory-5");
			storeLocalVector(tx, outboxRow(1, "general"), vectorOf(0.9));
			expect(search(tx, vectorOf(1), "general")).toHaveLength(1);
		});
	});
});
