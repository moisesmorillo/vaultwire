import { env } from "cloudflare:test";
import {
	BLOB_GC_GUARD_KEY,
	R2BlobGcStore,
} from "@worker/infrastructure/r2/blob-gc";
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
	it("keeps the guard in one service object outside the attachment prefix, and writes it only on the version that it read", async () => {
		await env.R2_BUCKET.delete(BLOB_GC_GUARD_KEY);
		const store = new R2BlobGcStore(env.R2_BUCKET);
		const state = {
			epoch: "e".repeat(32),
			headSeq: 12,
			headId: "1".repeat(64),
			latchedAt: null,
			holdAllUntil: null,
			holds: { [`${"a".repeat(64)}`]: { at: 5, pending: true } },
		};
		try {
			expect(await store.readGuard()).toEqual({ kind: "absent" });
			const first = await store.writeGuard(state, null);
			expect(first).toEqual(expect.any(String));
			expect(BLOB_GC_GUARD_KEY).toBe("service/cleanup-guard.json");
			expect(await store.readGuard()).toEqual({
				kind: "state",
				version: first,
				state,
			});
			// A second create, and a write on a version that is not the stored one, change nothing.
			expect(await store.writeGuard({ ...state, headSeq: 1 }, null)).toBeNull();
			const second = await store.writeGuard({ ...state, headSeq: 13 }, first);
			expect(second).not.toBeNull();
			// The delayed write of sequence 10 arrives after the write of sequence 13.
			expect(
				await store.writeGuard({ ...state, headSeq: 10 }, first),
			).toBeNull();
			expect(await store.readGuard()).toMatchObject({
				version: second,
				state: { headSeq: 13 },
			});
			// The report that the owner confirmed is a part of the object. An object without one
			// has no member for it.
			const report = { at: 1_700_000_000_000, count: 12, bytes: 3_400 };
			const third = await store.writeGuard(
				{ ...state, confirmedReport: report },
				second,
			);
			expect(await store.readGuard()).toMatchObject({
				state: { confirmedReport: report },
			});
			const stored = await env.R2_BUCKET.get(BLOB_GC_GUARD_KEY);
			expect(await stored?.json()).toMatchObject({ confirmed_report: report });
			await store.writeGuard(state, third);
			const plain = await env.R2_BUCKET.get(BLOB_GC_GUARD_KEY);
			expect(await plain?.json()).not.toHaveProperty("confirmed_report");
			// A confirmation that does not decode makes the guard invalid: no run trusts it.
			await env.R2_BUCKET.put(
				BLOB_GC_GUARD_KEY,
				JSON.stringify({
					version: 2,
					epoch: null,
					head_seq: 0,
					head_id: null,
					latched_at: null,
					hold_all_until: null,
					holds: {},
					confirmed_report: { at: 1, count: "12", bytes: 3 },
				}),
			);
			expect(await store.readGuard()).toMatchObject({ kind: "invalid" });
			// A guard that does not decode is not an absent guard, and it can be replaced.
			for (const text of [
				"{",
				"{}",
				'{"epoch":"x","head_seq":-1}',
				JSON.stringify({ epoch: "e".repeat(32), head_seq: 12 }),
			]) {
				await env.R2_BUCKET.put(BLOB_GC_GUARD_KEY, text);
				const read = await store.readGuard();
				expect(read).toEqual({ kind: "invalid", version: expect.any(String) });
				if (read.kind !== "invalid") throw new Error("unreachable");
				expect(await store.writeGuard(state, read.version)).not.toBeNull();
			}
		} finally {
			await env.R2_BUCKET.delete(BLOB_GC_GUARD_KEY);
		}
	});
});
