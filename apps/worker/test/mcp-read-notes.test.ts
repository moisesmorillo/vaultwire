import type { AuthorizationContext } from "@vaultwire/protocol";
import type { BlobContentStore } from "@worker/application/blobs";
import { readNotesMcp } from "@worker/application/mcp-notes";
import { describe, expect, it } from "vitest";

/** Identity scoped to the read authority of one application operation. */
const identity: AuthorizationContext = {
	client_id: "batch-client",
	grant_id: "batch-grant",
	scopes: ["vault:read"],
};

/** Synthetic epoch of every fake revision. */
const epoch = "c".repeat(32);

/** Blob store that a text-only fixture never reads. */
const store = {
	read: async () => {
		throw new Error("unexpected blob read");
	},
} as unknown as BlobContentStore;

/**
 * Build a fake read gateway over fixed note texts. It counts live admissions and their peak,
 * delays each text read by one macrotask, and refuses `revoked.md` at authorization.
 */
function fakeGateway(notes: Map<string, string>) {
	const stats = { active: 0, peak: 0, authorized: 0, reads: 0, finished: 0 };
	let ticket = 0;
	const gateway = {
		authorize: async (_identity: unknown, intent: { paths: string[] }) => {
			if (intent.paths[0] === "revoked.md")
				return { ok: false as const, failure: { kind: "revoked" as const } };
			ticket += 1;
			stats.authorized += 1;
			stats.active += 1;
			stats.peak = Math.max(stats.peak, stats.active);
			return {
				ok: true as const,
				ticket: { id: `ticket-${ticket}`, expires_at: 1_000 },
			};
		},
		readText: async (_identity: unknown, request: { path: string }) => {
			stats.reads += 1;
			await new Promise((resolve) => setTimeout(resolve, 1));
			const content = notes.get(request.path);
			if (content === undefined)
				return { ok: false as const, failure: { kind: "not_found" as const } };
			return {
				ok: true as const,
				body: {
					etag: `"${epoch}.1"`,
					content,
					truncated: false,
					deleted: false,
				},
			};
		},
		readBlobMetadata: async () => {
			throw new Error("unexpected blob metadata read");
		},
		finishAdmission: async () => {
			stats.active -= 1;
			stats.finished += 1;
			return { ok: true as const };
		},
		getCurrentEpoch: async () => ({
			ok: true as const,
			current_epoch: epoch,
		}),
	} as unknown as Parameters<typeof readNotesMcp>[0];
	return { gateway, stats };
}

describe("read_notes application", () => {
	it("keeps input order, deduplicates, and holds at most four admissions", async () => {
		const notes = new Map(
			Array.from({ length: 12 }, (_, index) => [
				`n${index}.md`,
				`note ${index}`,
			]),
		);
		const { gateway, stats } = fakeGateway(notes);
		const items = [
			...Array.from({ length: 12 }, (_, index) => ({ path: `n${index}.md` })),
			{ path: "n3.md" },
			{ path: "missing.md" },
			{ path: "n0.md", etag: `"${epoch}.9"` },
		];
		const outcome = await readNotesMcp(gateway, identity, { items }, store);
		if (!outcome.ok) throw new Error(JSON.stringify(outcome.failure));
		expect(outcome.epoch).toBe(epoch);
		expect(outcome.value.items.map((item) => item.index)).toEqual(
			items.map((_, index) => index),
		);
		expect(outcome.value.items[0]).toEqual({
			index: 0,
			path: "n0.md",
			ok: true,
			etag: `"${epoch}.1"`,
			content: "note 0",
			truncated: false,
		});
		expect(outcome.value.items[12]).toEqual({
			index: 12,
			path: "n3.md",
			duplicate_of: 3,
		});
		expect(outcome.value.items[13]).toEqual({
			index: 13,
			path: "missing.md",
			ok: false,
			code: "not_found",
		});
		// A stale ETag keeps the read_note receipt: the current ETag and no content.
		expect(outcome.value.items[14]).toEqual({
			index: 14,
			path: "n0.md",
			ok: true,
			etag: `"${epoch}.1"`,
			truncated: false,
		});
		expect(stats.reads).toBe(14);
		expect(stats.peak).toBeLessThanOrEqual(4);
		expect(stats.peak).toBeGreaterThan(1);
		expect(stats.active).toBe(0);
		expect(stats.finished).toBe(stats.authorized);
		await outcome.owner?.finish("settled");
		expect(outcome.owner?.sourceComplete).not.toBe(true);
	});

	it("truncates explicitly at the total content budget", async () => {
		const big = "x".repeat(900_000);
		const notes = new Map(
			Array.from({ length: 12 }, (_, index) => [`big${index}.md`, big]),
		);
		const { gateway, stats } = fakeGateway(notes);
		const items = Array.from({ length: 12 }, (_, index) => ({
			path: `big${index}.md`,
		}));
		const outcome = await readNotesMcp(gateway, identity, { items }, store);
		if (!outcome.ok) throw new Error(JSON.stringify(outcome.failure));
		expect(
			outcome.value.items.map((item) =>
				"ok" in item && item.ok ? "ok" : "code" in item ? item.code : "dup",
			),
		).toEqual([
			"ok",
			"ok",
			"ok",
			"ok",
			...Array.from({ length: 8 }, () => "batch_budget_exceeded"),
		]);
		// Items after the first item past the budget start no read.
		expect(stats.reads).toBeLessThan(12);
		expect(stats.active).toBe(0);
	});

	it("fails the whole call on an authorization failure", async () => {
		const { gateway, stats } = fakeGateway(new Map([["a.md", "a"]]));
		const outcome = await readNotesMcp(
			gateway,
			identity,
			{ items: [{ path: "a.md" }, { path: "revoked.md" }] },
			store,
		);
		expect(outcome).toMatchObject({ ok: false, failure: { kind: "revoked" } });
		expect(stats.active).toBe(0);
	});
});
