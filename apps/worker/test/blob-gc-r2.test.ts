import { R2BlobGcStore } from "@worker/infrastructure/r2/blob-gc";
import { describe, expect, it, vi } from "vitest";

describe("R2 blob-GC namespace", () => {
	it("lists only canonical blobs keys and never returns backup keys", async () => {
		const list = vi.fn(async () => ({
			objects: [
				{ key: `blobs/${"a".repeat(64)}`, size: 5, uploaded: new Date(1_234) },
				{ key: `blobs/${"d".repeat(64)}`, size: 6 },
				{ key: "backups/archive.zip", size: 99, uploaded: new Date(1) },
				{ key: "blobs/not-a-hash", size: 1 },
			],
			truncated: false,
			cursor: undefined,
		}));
		const bucket = { list, delete: vi.fn() } as unknown as R2Bucket;
		const store = new R2BlobGcStore(bucket);

		expect(await store.list(null)).toEqual({
			objects: [
				{ hash: "a".repeat(64), size: 5, uploadedAt: 1_234 },
				// An object without an upload time has no valid time, so the cleanup keeps it.
				{ hash: "d".repeat(64), size: 6, uploadedAt: Number.NaN },
			],
			cursor: null,
		});
		expect(list).toHaveBeenCalledWith({ prefix: "blobs/", limit: 1_000 });
	});

	it("maps validated hashes to blob keys only for deletion", async () => {
		const remove = vi.fn(async () => undefined);
		const bucket = { delete: remove } as unknown as R2Bucket;
		const store = new R2BlobGcStore(bucket);
		const hashes = ["b".repeat(64), "c".repeat(64)];

		await store.delete(hashes);

		expect(remove).toHaveBeenCalledWith(hashes.map((hash) => `blobs/${hash}`));
	});
	it("keeps the rollback guard in one service object outside the attachment prefix", async () => {
		const stored = new Map<string, string>();
		const bucket = {
			get: vi.fn(async (key: string) => {
				const text = stored.get(key);
				return text === undefined ? null : { text: async () => text };
			}),
			put: vi.fn(async (key: string, text: string) => {
				stored.set(key, text);
			}),
		} as unknown as R2Bucket;
		const store = new R2BlobGcStore(bucket);
		expect(await store.readGuard()).toBeNull();
		await store.writeGuard({ epoch: "e".repeat(32), headSeq: 12 });
		expect([...stored.keys()]).toEqual(["service/cleanup-guard.json"]);
		expect(await store.readGuard()).toEqual({
			epoch: "e".repeat(32),
			headSeq: 12,
		});
		// A guard that does not decode is not an absent guard: the read fails.
		for (const text of ["{", "{}", '{"epoch":"x","head_seq":-1}'])
			stored.set("service/cleanup-guard.json", text);
		await expect(store.readGuard()).rejects.toThrow();
	});
});
