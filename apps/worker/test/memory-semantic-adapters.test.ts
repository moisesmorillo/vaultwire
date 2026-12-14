import { MEMORY_EMBEDDING_DIMENSIONS } from "@worker/application/memory-semantic";
import { cloudflareMemorySemantic } from "@worker/infrastructure/cloudflare/memory-semantic";
import { describe, expect, it } from "vitest";

/** Vector of the embedding size with `value` in every dimension. */
function vector(value: number): number[] {
	return Array.from({ length: MEMORY_EMBEDDING_DIMENSIONS }, () => value);
}

/** Fake Workers AI binding that records its calls and returns `output`. */
function fakeAi(output: unknown) {
	const calls: { model: string; input: unknown }[] = [];
	return {
		calls,
		binding: {
			run: async (model: string, input: unknown) => {
				calls.push({ model, input });
				return output;
			},
		} as unknown as Ai,
	};
}

/** Fake Vectorize binding that records its calls. */
function fakeVectors(matches: unknown[] = [], found: string[] = []) {
	const calls: { method: string; args: unknown[] }[] = [];
	/** Binding method that records its arguments and resolves with `result`. */
	const record =
		(method: string, result: unknown) =>
		async (...args: unknown[]) => {
			calls.push({ method, args });
			return result;
		};
	return {
		calls,
		binding: {
			query: record("query", { matches, count: matches.length }),
			upsert: record("upsert", { mutationId: "m" }),
			deleteByIds: record("deleteByIds", { mutationId: "m" }),
			getByIds: record(
				"getByIds",
				found.map((id) => ({ id, values: [] })),
			),
		} as unknown as Vectorize,
	};
}

describe("cloudflareMemorySemantic", () => {
	it("is null without both bindings", () => {
		expect(cloudflareMemorySemantic({})).toBeNull();
		expect(cloudflareMemorySemantic({ AI: fakeAi({}).binding })).toBeNull();
		expect(
			cloudflareMemorySemantic({ MEMORY_VECTORS: fakeVectors().binding }),
		).toBeNull();
	});

	it("embeds with bge-m3 and checks the count and the dimensions", async () => {
		const good = fakeAi({ shape: [2, 1024], data: [vector(1), vector(2)] });
		const ports = cloudflareMemorySemantic({
			AI: good.binding,
			MEMORY_VECTORS: fakeVectors().binding,
		});
		expect(await ports?.embedder.embed(["a", "b"])).toEqual([
			vector(1),
			vector(2),
		]);
		expect(good.calls).toEqual([
			{ model: "@cf/baai/bge-m3", input: { text: ["a", "b"] } },
		]);
		for (const output of [
			{ data: [vector(1)] },
			{ data: [vector(1), [1, 2]] },
			{ data: [vector(1), vector(Number.NaN)] },
			{ response: [] },
		]) {
			const bad = cloudflareMemorySemantic({
				AI: fakeAi(output).binding,
				MEMORY_VECTORS: fakeVectors().binding,
			});
			await expect(bad?.embedder.embed(["a", "b"])).rejects.toThrow();
		}
	});

	it("queries one namespace and keeps only hits with valid identity metadata", async () => {
		const vectors = fakeVectors([
			{
				id: "v1",
				score: 0.8,
				metadata: { memory_id: "m1", rev: 2, epoch: "e" },
			},
			{ id: "v2", score: 0.7, metadata: { memory_id: "m2" } },
			{ id: "v3", score: 0.6 },
		]);
		const ports = cloudflareMemorySemantic({
			AI: fakeAi({}).binding,
			MEMORY_VECTORS: vectors.binding,
		});
		expect(
			await ports?.index.query(vector(1), { namespace: "general", topK: 8 }),
		).toEqual([
			{
				vectorId: "v1",
				score: 0.8,
				metadata: { memory_id: "m1", rev: 2, epoch: "e" },
			},
		]);
		expect(vectors.calls[0]).toEqual({
			method: "query",
			args: [
				vector(1),
				{ namespace: "general", topK: 8, returnMetadata: "all" },
			],
		});
	});

	it("upserts identity metadata only and deletes and reads by ID", async () => {
		const vectors = fakeVectors([], ["v1"]);
		const ports = cloudflareMemorySemantic({
			AI: fakeAi({}).binding,
			MEMORY_VECTORS: vectors.binding,
		});
		await ports?.index.upsert([
			{
				vectorId: "v1",
				namespace: "p1",
				values: vector(1),
				metadata: { memory_id: "m1", rev: 1, epoch: "e" },
			},
		]);
		await ports?.index.deleteByIds(["v0"]);
		expect(await ports?.index.getByIds(["v1", "v9"])).toEqual(["v1"]);
		expect(vectors.calls.slice(0, 2)).toEqual([
			{
				method: "upsert",
				args: [
					[
						{
							id: "v1",
							namespace: "p1",
							values: vector(1),
							metadata: { memory_id: "m1", rev: 1, epoch: "e" },
						},
					],
				],
			},
			{ method: "deleteByIds", args: [["v0"]] },
		]);
	});
});
