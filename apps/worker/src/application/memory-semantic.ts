/**
 * Ports of the semantic memory path (agent-memory spec, "Recall when needed"): one embedding
 * model and one vector index. The application depends on these ports only. Infrastructure
 * adapters wrap the Workers AI and Vectorize bindings, and tests use fakes. Neither port takes a
 * cancel signal: the caller can stop waiting, but the call continues until it settles.
 */

import type { MemorySemanticBudget } from "@vaultwire/protocol";

/**
 * Semantic budget of a vault whose owner never set one (owner decision, 2026-12-14). Semantic
 * recall is on by default, and this budget is its safety cap. An owner value replaces it, zero
 * included.
 */
export const MEMORY_SEMANTIC_BUDGET_DEFAULT: Readonly<MemorySemanticBudget> = {
	daily_recalls: 1_000,
	monthly_recalls: 25_000,
};

/** Dimensions of one `@cf/baai/bge-m3` embedding. */
export const MEMORY_EMBEDDING_DIMENSIONS = 1024;

/** Embedding model of the shared memory index `vaultwire-memory-bge-m3-v1`. */
export const MEMORY_EMBEDDING_MODEL = "@cf/baai/bge-m3";

/**
 * Lowest cosine score of a semantic hit that recall uses. Two synthetic bge-m3 measurements
 * set it. With filtered prompt terms, 0.50 finds 16 of 20 Spanish and 15 of 20 English
 * prompts, and 0.55 finds 9 of 20 for each language. The no-match maximum is 0.498 there and
 * 0.508 in the model comparison. So a rare weak result can pass. Recall gives it to the model as
 * delimited reference data only.
 */
export const MEMORY_SEMANTIC_MIN_SCORE = 0.5;

/** Embedding model port. */
export interface MemoryEmbedder {
	/**
	 * Embed each text. Returns one vector of {@link MEMORY_EMBEDDING_DIMENSIONS} finite numbers
	 * per text, in input order. Rejects on a provider failure or a wrong output shape.
	 */
	embed(texts: readonly string[]): Promise<number[][]>;
}

/**
 * Identity metadata of one memory vector: the memory ID, the note file revision and the vault
 * epoch. The index never holds note text.
 */
export type MemoryVectorMetadata = Readonly<{
	memory_id: string;
	rev: number;
	epoch: string;
}>;

/** One query hit: the vector ID, its cosine score and its identity metadata. */
export type MemoryVectorHit = Readonly<{
	vectorId: string;
	score: number;
	metadata: MemoryVectorMetadata;
}>;

/** One vector to store, in the namespace of its scope (a project ID or `general`). */
export type MemoryVectorRecord = Readonly<{
	vectorId: string;
	namespace: string;
	values: readonly number[];
	metadata: MemoryVectorMetadata;
}>;

/** Vector index port. */
export interface MemoryVectorIndex {
	/**
	 * Query one namespace. Returns at most `topK` hits, best first. A hit without valid identity
	 * metadata is dropped.
	 */
	query(
		vector: readonly number[],
		options: Readonly<{ namespace: string; topK: number }>,
	): Promise<MemoryVectorHit[]>;
	/** Insert or replace vectors by ID. Resolves when the index accepted the change. */
	upsert(records: readonly MemoryVectorRecord[]): Promise<void>;
	/** Delete vectors by ID. An absent ID is not an error. */
	deleteByIds(ids: readonly string[]): Promise<void>;
	/** Return the IDs among `ids` that the index holds. */
	getByIds(ids: readonly string[]): Promise<string[]>;
}

/** Both semantic ports. The semantic path is off when the Vault has none. */
export type MemorySemanticPorts = Readonly<{
	embedder: MemoryEmbedder;
	index: MemoryVectorIndex;
}>;

/** Whether `value` is valid identity metadata of a memory vector. */
export function isMemoryVectorMetadata(
	value: unknown,
): value is MemoryVectorMetadata {
	if (typeof value !== "object" || value === null) return false;
	const record = value as Record<string, unknown>;
	return (
		typeof record.memory_id === "string" &&
		typeof record.epoch === "string" &&
		typeof record.rev === "number" &&
		Number.isSafeInteger(record.rev) &&
		record.rev > 0
	);
}
