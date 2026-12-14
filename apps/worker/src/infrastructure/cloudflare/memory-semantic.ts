/**
 * Workers AI and Vectorize adapters of the semantic memory ports. The Vault builds them from its
 * bindings. Tests never call these adapters with live bindings: they use fakes of the ports.
 */
import {
	isMemoryVectorMetadata,
	MEMORY_EMBEDDING_DIMENSIONS,
	MEMORY_EMBEDDING_MODEL,
	type MemoryEmbedder,
	type MemorySemanticPorts,
	type MemoryVectorIndex,
} from "@worker/application/memory-semantic";

/** Bindings that the semantic path needs. Both are optional in the Worker environment. */
export type MemorySemanticBindings = Readonly<{
	AI?: Ai;
	MEMORY_VECTORS?: Vectorize;
}>;

/**
 * Build the semantic ports from the bindings. Returns `null` when either binding is missing, so
 * the semantic path and the indexer stay off.
 */
export function cloudflareMemorySemantic(
	bindings: MemorySemanticBindings,
): MemorySemanticPorts | null {
	if (bindings.AI === undefined || bindings.MEMORY_VECTORS === undefined)
		return null;
	return {
		embedder: workersAiEmbedder(bindings.AI),
		index: vectorizeIndex(bindings.MEMORY_VECTORS),
	};
}

/** Embedder over the Workers AI binding. It checks the output count and every dimension. */
function workersAiEmbedder(ai: Ai): MemoryEmbedder {
	return {
		/** Embed the texts with bge-m3 and reject any unexpected output shape. */
		async embed(texts) {
			const output: unknown = await ai.run(MEMORY_EMBEDDING_MODEL, {
				text: [...texts],
			});
			const data = (output as { data?: unknown } | null)?.data;
			if (
				!Array.isArray(data) ||
				data.length !== texts.length ||
				!data.every(isEmbedding)
			)
				throw new Error("Workers AI returned an unexpected embedding shape");
			return data;
		},
	};
}

/** Whether `value` is one embedding of the expected size with finite numbers only. */
function isEmbedding(value: unknown): value is number[] {
	return (
		Array.isArray(value) &&
		value.length === MEMORY_EMBEDDING_DIMENSIONS &&
		value.every((item) => typeof item === "number" && Number.isFinite(item))
	);
}

/**
 * Vector index over a Vectorize binding. A query reads all metadata, then keeps only hits with
 * valid identity metadata, so a foreign or damaged vector never reaches the join.
 */
function vectorizeIndex(vectors: Vectorize): MemoryVectorIndex {
	return {
		/** Query one namespace with all metadata, then keep the hits with identity metadata. */
		async query(vector, options) {
			const result = await vectors.query([...vector], {
				namespace: options.namespace,
				topK: options.topK,
				returnMetadata: "all",
			});
			return result.matches.flatMap((match) =>
				isMemoryVectorMetadata(match.metadata)
					? [
							{
								vectorId: match.id,
								score: match.score,
								metadata: {
									memory_id: match.metadata.memory_id,
									rev: match.metadata.rev,
									epoch: match.metadata.epoch,
								},
							},
						]
					: [],
			);
		},
		/** Upsert each record under its vector ID and namespace, with identity metadata only. */
		async upsert(records) {
			await vectors.upsert(
				records.map((record) => ({
					id: record.vectorId,
					namespace: record.namespace,
					values: [...record.values],
					metadata: { ...record.metadata },
				})),
			);
		},
		/** Delete the vectors by ID. Vectorize ignores an absent ID. */
		async deleteByIds(ids) {
			await vectors.deleteByIds([...ids]);
		},
		/** Read the vectors by ID and return the IDs that the index holds. */
		async getByIds(ids) {
			const found = await vectors.getByIds([...ids]);
			return found.map((vector) => vector.id);
		},
	};
}
