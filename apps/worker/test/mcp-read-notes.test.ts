import {
	type AuthorizationContext,
	NOTE_QUERY_LIMITS,
} from "@vaultwire/protocol";
import type { BlobContentStore } from "@worker/application/blobs";
import { readNotesMcp } from "@worker/application/mcp-notes";
import { VaultOverloaded } from "@worker/application/vault-overload";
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

/** Fault that the fake gateway injects for one path. */
type Fault = "throw" | "overload" | "revoke-read" | "revoke-settle" | "limited";

/** Optional fake gateway behavior: faults by path, read delays, and a hook at each read. */
type FakeOptions = {
	/** Fault for one path. */
	faults?: ReadonlyMap<string, Fault>;
	/** Read delay in milliseconds for one path. The default is 1 ms. */
	delays?: ReadonlyMap<string, number>;
	/** Called when a text read starts, before its delay. */
	onRead?: (path: string) => void;
};

/**
 * Build a fake read gateway over fixed note texts that counts admission rows as the Vault does.
 * `active` counts unsettled rows. A row finished as `uncertain` stays as `retained` until its
 * deadline, as `SqliteAdmissionAuthority.finish` keeps it. `peakRows` is the largest
 * `active + retained`. `revoked.md` fails at authorization. `faults` adds a thrown read, an
 * overloaded read, a revocation between authorization and read, a revoked settlement, or an
 * `admission_limited` authorization.
 */
function fakeGateway(notes: Map<string, string>, options: FakeOptions = {}) {
	const stats = {
		active: 0,
		retained: 0,
		peak: 0,
		peakRows: 0,
		authorized: 0,
		reads: 0,
		finished: 0,
	};
	const ticketPaths = new Map<string, string>();
	let ticket = 0;
	/** Return the configured fault of one path, if any. */
	const fault = (path: string) => options.faults?.get(path);
	const gateway = {
		authorize: async (_identity: unknown, intent: { paths: string[] }) => {
			const path = intent.paths[0] ?? "";
			if (path === "revoked.md")
				return { ok: false as const, failure: { kind: "revoked" as const } };
			if (fault(path) === "limited")
				return {
					ok: false as const,
					failure: {
						kind: "admission_limited" as const,
						retry_after_seconds: 5,
					},
				};
			ticket += 1;
			ticketPaths.set(`ticket-${ticket}`, path);
			stats.authorized += 1;
			stats.active += 1;
			stats.peak = Math.max(stats.peak, stats.active);
			stats.peakRows = Math.max(stats.peakRows, stats.active + stats.retained);
			return {
				ok: true as const,
				ticket: { id: `ticket-${ticket}`, expires_at: 1_000 },
			};
		},
		readText: async (_identity: unknown, request: { path: string }) => {
			stats.reads += 1;
			options.onRead?.(request.path);
			await new Promise((resolve) =>
				setTimeout(resolve, options.delays?.get(request.path) ?? 1),
			);
			if (fault(request.path) === "throw") throw new Error("RPC lost");
			if (fault(request.path) === "overload") throw new VaultOverloaded();
			if (fault(request.path) === "revoke-read")
				return { ok: false as const, failure: { kind: "revoked" as const } };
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
		finishAdmission: async (
			_identity: unknown,
			id: string,
			completion: "settled" | "uncertain",
		) => {
			stats.active -= 1;
			stats.finished += 1;
			if (completion === "uncertain") stats.retained += 1;
			if (fault(ticketPaths.get(id) ?? "") === "revoke-settle")
				return { ok: false as const, failure: { kind: "revoked" as const } };
			return { ok: true as const };
		},
		getCurrentEpoch: async () => ({
			ok: true as const,
			current_epoch: epoch,
		}),
	} as unknown as Parameters<typeof readNotesMcp>[0];
	return { gateway, stats };
}

/** Synthetic notes `n0.md` to `n24.md` with short texts. */
function shortNotes() {
	return new Map(
		Array.from({ length: 25 }, (_, index) => [`n${index}.md`, `note ${index}`]),
	);
}

/**
 * Read delays that make `path` end first: 1 ms for it and 10 ms for every other short note.
 * A fault then lands while the other reads of the first window still run.
 */
function faultFirst(path: string) {
	return new Map(
		Array.from({ length: 25 }, (_, index) => [
			`n${index}.md`,
			`n${index}.md` === path ? 1 : 10,
		]),
	);
}

/** Items that read every note of {@link shortNotes} in order. */
const allItems = Array.from({ length: 25 }, (_, index) => ({
	path: `n${index}.md`,
}));

/** Map each item result to `ok`, its code, or `dup`. */
function codes(items: readonly object[]) {
	return items.map((item) =>
		"ok" in item && item.ok === true
			? "ok"
			: "code" in item
				? String(item.code)
				: "dup",
	);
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

	it("truncates explicitly at the serialized result budget", async () => {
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
		expect(codes(outcome.value.items)).toEqual([
			"ok",
			"ok",
			"ok",
			...Array.from({ length: 9 }, () => "batch_budget_exceeded"),
		]);
		// Items after the first item past the budget start no read.
		expect(stats.reads).toBeLessThan(12);
		expect(stats.active).toBe(0);
	});

	it("counts JSON escaping against the budget and reports the exact output bytes", async () => {
		// 600,000 quotes are 600,000 content bytes but 1,200,002 serialized bytes.
		const quoted = '"'.repeat(600_000);
		const notes = new Map(
			Array.from({ length: 6 }, (_, index) => [`q${index}.md`, quoted]),
		);
		const { gateway } = fakeGateway(notes);
		const items = Array.from({ length: 6 }, (_, index) => ({
			path: `q${index}.md`,
		}));
		const outcome = await readNotesMcp(gateway, identity, { items }, store);
		if (!outcome.ok) throw new Error(JSON.stringify(outcome.failure));
		expect(codes(outcome.value.items)).toEqual([
			"ok",
			"ok",
			...Array.from({ length: 4 }, () => "batch_budget_exceeded"),
		]);
		const serialized = JSON.stringify({
			epoch: outcome.epoch,
			...outcome.value,
		});
		expect(outcome.outputBytes).toBe(
			new TextEncoder().encode(serialized).byteLength,
		);
		expect(outcome.outputBytes).toBeLessThanOrEqual(
			NOTE_QUERY_LIMITS.batchResultBytes + 1_000,
		);
		const mixed = new Map([["m.md", 'a\u0001\u00e9\u{1F600}"\\\ud800']]);
		const small = await readNotesMcp(
			fakeGateway(mixed).gateway,
			identity,
			{ items: [{ path: "m.md" }, { path: "m.md" }, { path: "none.md" }] },
			store,
		);
		if (!small.ok) throw new Error(JSON.stringify(small.failure));
		expect(small.outputBytes).toBe(
			new TextEncoder().encode(
				JSON.stringify({ epoch: small.epoch, ...small.value }),
			).byteLength,
		);
	});

	it("starts a read only inside a window of four after the commit head", async () => {
		let authorizedWhenFirstDone = 0;
		const { gateway, stats } = fakeGateway(shortNotes(), {
			delays: new Map([["n0.md", 30]]),
			onRead: () => {},
		});
		const wrapped = {
			...gateway,
			readText: async (...args: Parameters<typeof gateway.readText>) => {
				const result = await gateway.readText(...args);
				if (args[1].path === "n0.md")
					authorizedWhenFirstDone = stats.authorized;
				return result;
			},
		} as typeof gateway;
		const outcome = await readNotesMcp(
			wrapped,
			identity,
			{ items: allItems },
			store,
		);
		if (!outcome.ok) throw new Error(JSON.stringify(outcome.failure));
		expect(authorizedWhenFirstDone).toBe(4);
		expect(codes(outcome.value.items)).toEqual(allItems.map(() => "ok"));
	});

	it("starts no read after an uncertain read and keeps at most four admission rows", async () => {
		const { gateway, stats } = fakeGateway(shortNotes(), {
			faults: new Map([["n2.md", "throw"]]),
			delays: faultFirst("n2.md"),
		});
		const outcome = await readNotesMcp(
			gateway,
			identity,
			{ items: allItems },
			store,
		);
		if (!outcome.ok) throw new Error(JSON.stringify(outcome.failure));
		const result = codes(outcome.value.items);
		expect(result.slice(0, 4)).toEqual(["ok", "ok", "internal_error", "ok"]);
		expect(result.slice(4)).toEqual(
			Array.from({ length: 21 }, () => "batch_stopped"),
		);
		expect(stats.authorized).toBe(4);
		expect(stats.retained).toBe(1);
		expect(stats.peak).toBeLessThanOrEqual(4);
		expect(stats.peakRows).toBeLessThanOrEqual(4);
		expect(stats.active).toBe(0);
	});

	it("stops the batch after an overloaded read or an admission_limited refusal", async () => {
		const overloaded = fakeGateway(shortNotes(), {
			faults: new Map([["n1.md", "overload"]]),
			delays: faultFirst("n1.md"),
		});
		const first = await readNotesMcp(
			overloaded.gateway,
			identity,
			{ items: allItems },
			store,
		);
		if (!first.ok) throw new Error(JSON.stringify(first.failure));
		expect(codes(first.value.items).slice(0, 5)).toEqual([
			"ok",
			"admission_limited",
			"ok",
			"ok",
			"batch_stopped",
		]);
		expect(overloaded.stats.authorized).toBe(4);
		expect(overloaded.stats.peakRows).toBeLessThanOrEqual(4);
		const limited = fakeGateway(shortNotes(), {
			faults: new Map([["n0.md", "limited"]]),
		});
		const second = await readNotesMcp(
			limited.gateway,
			identity,
			{ items: allItems },
			store,
		);
		if (!second.ok) throw new Error(JSON.stringify(second.failure));
		expect(codes(second.value.items)[0]).toBe("admission_limited");
		expect(codes(second.value.items).slice(4)).toEqual(
			Array.from({ length: 21 }, () => "batch_stopped"),
		);
		expect(limited.stats.authorized).toBeLessThanOrEqual(3);
		expect(limited.stats.active).toBe(0);
	});

	it("fails the whole call when revocation lands between authorization and read", async () => {
		const { gateway, stats } = fakeGateway(shortNotes(), {
			faults: new Map([["n1.md", "revoke-read"]]),
			delays: faultFirst("n1.md"),
		});
		const outcome = await readNotesMcp(
			gateway,
			identity,
			{ items: allItems },
			store,
		);
		expect(outcome).toMatchObject({ ok: false, failure: { kind: "revoked" } });
		expect(stats.authorized).toBe(4);
		expect(stats.active).toBe(0);
	});

	it("classifies a revoked settlement as the whole-call revoked failure", async () => {
		const { gateway, stats } = fakeGateway(shortNotes(), {
			faults: new Map([["n1.md", "revoke-settle"]]),
			delays: faultFirst("n1.md"),
		});
		const outcome = await readNotesMcp(
			gateway,
			identity,
			{ items: allItems },
			store,
		);
		expect(outcome).toMatchObject({ ok: false, failure: { kind: "revoked" } });
		expect(stats.authorized).toBe(4);
		expect(stats.active).toBe(0);
	});

	it("starts no authorization after an abort during the batch", async () => {
		const controller = new AbortController();
		let authorizedAtAbort = 0;
		const { gateway, stats } = fakeGateway(shortNotes(), {
			onRead: (path) => {
				if (path !== "n5.md") return;
				authorizedAtAbort = stats.authorized;
				controller.abort();
			},
		});
		const outcome = await readNotesMcp(
			gateway,
			identity,
			{ items: allItems },
			store,
			controller.signal,
		);
		expect(outcome).toMatchObject({
			ok: false,
			failure: { kind: "invalid_request" },
		});
		expect(stats.authorized).toBe(authorizedAtAbort);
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
