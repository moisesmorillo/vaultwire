/**
 * Fakes of the semantic memory ports. No test calls Workers AI or Vectorize. The fake embedder
 * maps words to shared concepts, so a Spanish query and an English fact of the same concept get
 * the same vector. Each fake can be slow, fail, or never settle.
 */
import {
	MEMORY_EMBEDDING_DIMENSIONS,
	type MemoryEmbedder,
	type MemorySemanticPorts,
	type MemoryVectorHit,
	type MemoryVectorIndex,
	type MemoryVectorMetadata,
	type MemoryVectorRecord,
} from "@worker/application/memory-semantic";

/**
 * Behavior of one fake call: `ok` after `delayMs`, `fail` (reject after `delayMs`), or `never`
 * (the promise never settles, as a provider that never confirms).
 */
export type FakeCallMode = Readonly<{
	mode?: "ok" | "fail" | "never";
	delayMs?: number;
}>;

/** Words of each shared concept, English and Spanish, accent-free and lower case. */
const CONCEPTS: readonly (readonly string[])[] = [
	["tests", "test", "pruebas", "prueba"],
	["deploy", "deployment", "despliegue", "desplegar"],
	["database", "base", "datos"],
	["cache", "cachear", "caché"],
	["timeout", "tiempo", "espera"],
];

/** Settle `value` as `behavior` says. */
function settle<T>(behavior: FakeCallMode, value: () => T): Promise<T> {
	if (behavior.mode === "never") return new Promise<T>(() => {});
	return new Promise<T>((resolve, reject) => {
		setTimeout(() => {
			if (behavior.mode === "fail") reject(new Error("fake provider failure"));
			else resolve(value());
		}, behavior.delayMs ?? 0);
	});
}

/**
 * Concept vector of one text: one dimension per matched concept, normalized. A text without a
 * concept gets the last dimension, so it matches no concept text.
 */
export function fakeConceptVector(text: string): number[] {
	const words = new Set(
		text
			.normalize("NFD")
			.replace(/\p{M}/gu, "")
			.toLowerCase()
			.split(/[^\p{L}\p{N}]+/u),
	);
	const vector = Array.from(
		{ length: MEMORY_EMBEDDING_DIMENSIONS },
		(): number => 0,
	);
	CONCEPTS.forEach((concept, index) => {
		if (concept.some((word) => words.has(word))) vector[index] = 1;
	});
	if (!vector.some((value) => value !== 0))
		vector[MEMORY_EMBEDDING_DIMENSIONS - 1] = 1;
	const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
	return vector.map((value) => value / norm);
}

/** Cosine similarity of two normalized vectors. */
function cosine(a: readonly number[], b: readonly number[]): number {
	return a.reduce((sum, value, index) => sum + value * (b[index] ?? 0), 0);
}

/** Fake embedder with a call log and a mutable behavior. */
export class FakeEmbedder implements MemoryEmbedder {
	/** Texts of each call, in call order. */
	readonly calls: string[][] = [];

	/** @param behavior - Behavior of every call. Tests may replace it between calls. */
	constructor(public behavior: FakeCallMode = {}) {}

	/** Embed each text with {@link fakeConceptVector}, after the configured behavior. */
	embed(texts: readonly string[]): Promise<number[][]> {
		this.calls.push([...texts]);
		return settle(this.behavior, () => texts.map(fakeConceptVector));
	}
}

/** One stored fake vector. */
type StoredVector = {
	values: readonly number[];
	metadata: MemoryVectorMetadata;
};

/** Fake vector index: in-memory namespaces, cosine ranking, a call log and per-call behavior. */
export class FakeVectorIndex implements MemoryVectorIndex {
	/** Stored vectors per namespace, by vector ID. */
	readonly namespaces = new Map<string, Map<string, StoredVector>>();
	/** Method and argument summary of each call, in call order. */
	readonly calls: { method: string; detail: unknown }[] = [];
	/** Query behavior per namespace. An absent namespace uses `defaultQueryBehavior`. */
	readonly queryBehavior = new Map<string, FakeCallMode>();
	/** Default query behavior. */
	defaultQueryBehavior: FakeCallMode = {};
	/**
	 * Whether queries serve the vectors of later upserts. While `false`, the index accepts an
	 * upsert and {@link getByIds} sees it, but no query returns it, as Vectorize does for minutes.
	 */
	servesUpserts = true;
	/** Accepted vector IDs that no query returns yet. */
	private readonly unserved = new Set<string>();
	/** Behavior of upserts. */
	upsertBehavior: FakeCallMode = {};
	/** Behavior of deletes. */
	deleteBehavior: FakeCallMode = {};

	/** Store one vector directly, as an earlier upsert would. */
	put(
		namespace: string,
		vectorId: string,
		values: readonly number[],
		metadata: MemoryVectorMetadata,
	) {
		this.space(namespace).set(vectorId, { values, metadata });
	}

	/** Let queries return every accepted vector, as Vectorize does at last. */
	serveAll(): void {
		this.servesUpserts = true;
		this.unserved.clear();
	}

	/** IDs of every stored vector, sorted. */
	ids(): string[] {
		return [...this.namespaces.values()]
			.flatMap((space) => [...space.keys()])
			.sort();
	}

	/** Query one namespace by cosine, best first, after the namespace behavior. */
	query(
		vector: readonly number[],
		options: Readonly<{ namespace: string; topK: number }>,
	): Promise<MemoryVectorHit[]> {
		this.calls.push({ method: "query", detail: options.namespace });
		return settle(
			this.queryBehavior.get(options.namespace) ?? this.defaultQueryBehavior,
			() =>
				[...this.space(options.namespace).entries()]
					.filter(([vectorId]) => !this.unserved.has(vectorId))
					.map(([vectorId, stored]) => ({
						vectorId,
						score: cosine(vector, stored.values),
						metadata: stored.metadata,
					}))
					.sort((a, b) => b.score - a.score)
					.slice(0, options.topK),
		);
	}

	/** Store each record after the upsert behavior. The log keeps the exact metadata keys. */
	upsert(records: readonly MemoryVectorRecord[]): Promise<void> {
		this.calls.push({
			method: "upsert",
			detail: records.map((record) => ({
				vectorId: record.vectorId,
				namespace: record.namespace,
				metadata: record.metadata,
			})),
		});
		return settle(this.upsertBehavior, () => {
			for (const record of records) {
				if (!this.servesUpserts) this.unserved.add(record.vectorId);
				this.put(
					record.namespace,
					record.vectorId,
					record.values,
					record.metadata,
				);
			}
		});
	}

	/** Delete each ID from every namespace after the delete behavior. */
	deleteByIds(ids: readonly string[]): Promise<void> {
		this.calls.push({ method: "deleteByIds", detail: [...ids] });
		return settle(this.deleteBehavior, () => {
			for (const space of this.namespaces.values())
				for (const id of ids) space.delete(id);
		});
	}

	/** IDs among `ids` that any namespace holds. */
	getByIds(ids: readonly string[]): Promise<string[]> {
		this.calls.push({ method: "getByIds", detail: [...ids] });
		const held = new Set(this.ids());
		return settle({}, () => ids.filter((id) => held.has(id)));
	}

	/** Vectors of one namespace, created on first use. */
	private space(namespace: string): Map<string, StoredVector> {
		const existing = this.namespaces.get(namespace);
		if (existing) return existing;
		const created = new Map<string, StoredVector>();
		this.namespaces.set(namespace, created);
		return created;
	}
}

/** Both fakes as semantic ports. */
export function fakeSemantic(): {
	embedder: FakeEmbedder;
	index: FakeVectorIndex;
	ports: MemorySemanticPorts;
} {
	const embedder = new FakeEmbedder();
	const index = new FakeVectorIndex();
	return { embedder, index, ports: { embedder, index } };
}
