import {
	type AuthorizationContext,
	OBSIDIAN_OPEN_ACTION,
} from "@vaultwire/protocol";
import type { BlobContentStore } from "@worker/application/blobs";
import { listMcpBases } from "@worker/application/mcp-bases";
import { readMcpNote } from "@worker/application/mcp-notes";
import { VaultOverloaded } from "@worker/application/vault-overload";
import { runPage } from "@worker/test-fixtures/open-page";
import { acquireTestReadSlot as tryAcquireReadSlot } from "@worker/test-fixtures/read-slot";
import { describe, expect, it } from "vitest";

/** Hold started storage work until a test releases its completion barrier. */
function barrier() {
	let resolve!: () => void;
	const promise = new Promise<void>((yes) => {
		resolve = yes;
	});
	return { promise, resolve };
}

/** Identity scoped to the read authority used by one application operation. */
const identity: AuthorizationContext = {
	client_id: "mcp-client",
	grant_id: "mcp-grant",
	scopes: ["vault:read"],
};

describe("MCP list preparation cancellation", () => {
	it("settles an authorized Base list when cancellation aborts before summary read", async () => {
		const signal = new AbortController();
		const finished: string[] = [];
		let summaryReads = 0;
		const gateway = {
			authorize: async () => {
				signal.abort();
				return {
					ok: true as const,
					ticket: { id: "mcp-list-ticket", expires_at: 1_000 },
				};
			},
			readVault: async () => {
				summaryReads += 1;
				return { ok: true as const, body: {} };
			},
			finishAdmission: async (
				_identity: unknown,
				_ticket: string,
				result: string,
			) => {
				finished.push(result);
				return { ok: true as const };
			},
		} as unknown as Parameters<typeof listMcpBases>[0];
		const outcome = await listMcpBases(
			gateway,
			identity,
			undefined,
			false,
			signal.signal,
		);
		if (outcome.owner === undefined) throw new Error("Expected response owner");
		await outcome.owner.cancel();
		await outcome.owner.finish("settled");
		await outcome.owner.finish("settled");
		expect(outcome).toMatchObject({
			ok: false,
			failure: { kind: "internal_error" },
			owner: { completion: "settled", sourceComplete: true },
		});
		expect(summaryReads).toBe(0);
		expect(finished).toEqual(["settled"]);
	});

	it("retains uncertain completion for an overload during Base list preparation", async () => {
		const finished: string[] = [];
		const gateway = {
			authorize: async () => ({
				ok: true as const,
				ticket: { id: "mcp-list-ticket", expires_at: 1_000 },
			}),
			readVault: async () => {
				throw new VaultOverloaded();
			},
			finishAdmission: async (
				_identity: unknown,
				_ticket: string,
				result: string,
			) => {
				finished.push(result);
				return { ok: true as const };
			},
		} as unknown as Parameters<typeof listMcpBases>[0];
		const outcome = await listMcpBases(gateway, identity);
		if (outcome.owner === undefined) throw new Error("Expected response owner");
		await outcome.owner.finish("settled");
		expect(outcome.owner.completion).toBe("uncertain");
		expect(finished).toEqual(["uncertain"]);
	});
});

describe("MCP note read cancellation", () => {
	it("does not return an HTTPS link when read authorization fails", async () => {
		let reads = 0;
		const gateway = {
			authorize: async () => ({
				ok: false as const,
				failure: { kind: "forbidden_scope" as const },
			}),
			readText: async () => {
				reads += 1;
				throw new Error("Unauthorized read reached storage");
			},
		} as unknown as Parameters<typeof readMcpNote>[0];
		const store: BlobContentStore = {
			head: async () => undefined,
			putVerified: async ({ payload_hash, size }) => ({
				hash: payload_hash,
				size,
			}),
			read: async () => {
				throw new Error("Unauthorized read reached blob storage");
			},
		};
		const outcome = await readMcpNote(
			gateway,
			{ ...identity, scopes: ["vault:write"] },
			{ path: "Agents/private.md" },
			store,
		);
		expect(outcome).toEqual({
			ok: false,
			failure: { kind: "forbidden_scope" },
		});
		expect(reads).toBe(0);
	});

	it("honors include_url:false from the direct read input", async () => {
		const path = "Agents/direct-option.md";
		const etag = '"0123456789abcdef0123456789abcdef.1"';
		const content = "note";
		const gateway = {
			authorize: async () => ({
				ok: true as const,
				ticket: { id: "mcp-direct-option-ticket", expires_at: 1_000 },
			}),
			readText: async () => ({
				ok: true as const,
				body: {
					path,
					etag,
					hash: "a".repeat(64),
					size: content.length,
					kind: "text" as const,
					deleted: false,
					origin: "mcp-client",
					updated_at: 1,
					content,
					offset: 0,
					length: content.length,
					truncated: false,
				},
			}),
			readBlobMetadata: async () => {
				throw new Error("Unexpected blob metadata read");
			},
			finishAdmission: async () => ({ ok: true as const }),
		} as unknown as Parameters<typeof readMcpNote>[0];
		const store: BlobContentStore = {
			head: async () => undefined,
			putVerified: async ({ payload_hash, size }) => ({
				hash: payload_hash,
				size,
			}),
			read: async () => {
				throw new Error("Unexpected blob content read");
			},
		};
		const linkedOutcome = await readMcpNote(
			gateway,
			identity,
			{ path },
			store,
			undefined,
			"https://service.test",
		);
		expect(linkedOutcome).toMatchObject({
			ok: true,
			value: {
				path,
				url: `https://service.test/open#file=${encodeURIComponent(path)}`,
			},
		});
		const outcome = await readMcpNote(
			gateway,
			identity,
			{
				path,
				include_url: false,
			},
			store,
			undefined,
			"https://service.test",
		);
		expect(outcome).toMatchObject({
			ok: true,
			value: { path, etag, content, truncated: false },
		});
		if (outcome.ok) expect(outcome.value).not.toHaveProperty("url");
	});

	it("omits bridge-rejected percent markers and preserves benign percent paths", async () => {
		const etag = '"0123456789abcdef0123456789abcdef.1"';
		const gateway = {
			authorize: async () => ({
				ok: true as const,
				ticket: { id: "mcp-percent-path-ticket", expires_at: 1_000 },
			}),
			readText: async (_identity: unknown, input: { path: string }) => ({
				ok: true as const,
				body: {
					path: input.path,
					etag,
					hash: "a".repeat(64),
					size: 4,
					kind: "text" as const,
					deleted: false,
					origin: "mcp-client",
					updated_at: 1,
					content: "note",
					offset: 0,
					length: 4,
					truncated: false,
				},
			}),
			finishAdmission: async () => ({ ok: true as const }),
		} as unknown as Parameters<typeof readMcpNote>[0];
		const store: BlobContentStore = {
			head: async () => undefined,
			putVerified: async ({ payload_hash, size }) => ({
				hash: payload_hash,
				size,
			}),
			read: async () => {
				throw new Error("Unexpected blob content read");
			},
		};

		for (const marker of ["%2E", "%2F", "%5C"]) {
			const path = `Agents/Report${marker}final.md`;
			const rejected = await readMcpNote(
				gateway,
				identity,
				{ path },
				store,
				undefined,
				"https://service.test",
			);
			if (!rejected.ok) throw new Error("Expected successful note read");
			expect(rejected.value).not.toHaveProperty("url");
			const page = await runPage(`#file=${encodeURIComponent(path)}`);
			expect(page.elements.get("open")?.href).toBe("");
		}

		const benign = await readMcpNote(
			gateway,
			identity,
			{ path: "Agents/Report%25final.md" },
			store,
			undefined,
			"https://service.test",
		);
		if (!benign.ok || !benign.value.url)
			throw new Error("Expected an eligible HTTPS note URL");
		expect(benign.value.url).toBe(
			"https://service.test/open#file=Agents%2FReport%2525final.md",
		);
		const page = await runPage(new URL(benign.value.url).hash);
		page.runTimers();
		expect(page.automaticTargets).toEqual([
			`obsidian://${OBSIDIAN_OPEN_ACTION}?file=Agents%2FReport%2525final.md`,
		]);
	});

	it("keeps stale tombstone ETag results without URLs for inline reads", async () => {
		const path = "Agents/gone.md";
		const currentEtag = '"0123456789abcdef0123456789abcdef.2"';
		const gateway = {
			authorize: async () => ({
				ok: true as const,
				ticket: { id: "mcp-tombstone-ticket", expires_at: 1_000 },
			}),
			readText: async () => ({
				ok: true as const,
				body: {
					path,
					etag: currentEtag,
					hash: "",
					size: 0,
					kind: "text" as const,
					deleted: true,
					origin: "mcp-client",
					updated_at: 2,
					content: null,
					offset: 0,
					length: 0,
					truncated: false,
				},
			}),
			readBlobMetadata: async () => {
				throw new Error("Unexpected blob metadata read");
			},
			finishAdmission: async () => ({ ok: true as const }),
		} as unknown as Parameters<typeof readMcpNote>[0];
		const store: BlobContentStore = {
			head: async () => undefined,
			putVerified: async ({ payload_hash, size }) => ({
				hash: payload_hash,
				size,
			}),
			read: async () => {
				throw new Error("Unexpected blob content read");
			},
		};

		for (const include of [undefined, false]) {
			const outcome = await readMcpNote(
				gateway,
				identity,
				{
					path,
					etag: '"0123456789abcdef0123456789abcdef.1"',
					include_url: include,
				},
				store,
				undefined,
				"https://service.test",
			);
			expect(outcome).toMatchObject({
				ok: true,
				value: { path, etag: currentEtag, truncated: false },
			});
			if (outcome.ok) expect(outcome.value).not.toHaveProperty("url");
		}
	});

	it("keeps stale tombstone ETag results without URLs for blob metadata", async () => {
		const path = "Agents/gone-large.md";
		const currentEtag = '"0123456789abcdef0123456789abcdef.2"';
		const gateway = {
			authorize: async () => ({
				ok: true as const,
				ticket: { id: "mcp-tombstone-blob-ticket", expires_at: 1_000 },
			}),
			readText: async () => ({
				ok: false as const,
				failure: { kind: "not_implemented" as const },
			}),
			readBlobMetadata: async () => ({
				ok: true as const,
				body: {
					path,
					etag: currentEtag,
					hash: "",
					size: 0,
					kind: "blob" as const,
					deleted: true,
					origin: "mcp-client",
					updated_at: 2,
					large: false,
				},
			}),
			finishAdmission: async () => ({ ok: true as const }),
		} as unknown as Parameters<typeof readMcpNote>[0];
		const store: BlobContentStore = {
			head: async () => undefined,
			putVerified: async ({ payload_hash, size }) => ({
				hash: payload_hash,
				size,
			}),
			read: async () => {
				throw new Error("Tombstone cannot read blob content");
			},
		};

		for (const include of [undefined, false]) {
			const outcome = await readMcpNote(
				gateway,
				identity,
				{
					path,
					etag: '"0123456789abcdef0123456789abcdef.1"',
					include_url: include,
				},
				store,
				undefined,
				"https://service.test",
			);
			expect(outcome).toMatchObject({
				ok: true,
				value: { path, etag: currentEtag, truncated: true },
			});
			if (outcome.ok) expect(outcome.value).not.toHaveProperty("url");
		}
	});

	it("joins a started blob read before the shared read slot can be reused", async () => {
		const started = barrier();
		const cancelStarted = barrier();
		const cancellationCleanup = barrier();
		const signal = new AbortController();
		const heldSlots = Array.from({ length: 4 }, () => tryAcquireReadSlot());
		expect(heldSlots.every((release) => release !== undefined)).toBe(true);
		const releaseRead = heldSlots[0];
		if (!releaseRead) throw new Error("Read slot was not acquired");
		const work = barrier();
		const store: BlobContentStore = {
			head: async () => undefined,
			putVerified: async ({ payload_hash, size }) => ({
				hash: payload_hash,
				size,
			}),
			read: async () =>
				new ReadableStream<Uint8Array>({
					/** Hold one started storage read until cancellation can join it. */
					pull() {
						started.resolve();
						return work.promise;
					},
					/** Wait for started source work and cancellation cleanup. */
					async cancel() {
						cancelStarted.resolve();
						await work.promise;
						await cancellationCleanup.promise;
					},
				}),
		};
		const gateway = {
			authorize: async () => ({
				ok: true as const,
				ticket: { id: "mcp-read-ticket", expires_at: 1_000 },
			}),
			readText: async () => ({
				ok: false as const,
				failure: { kind: "not_implemented" as const },
			}),
			readBlobMetadata: async () => ({
				ok: true as const,
				body: {
					path: "Agents/large.md",
					etag: '"0123456789abcdef0123456789abcdef.1"',
					hash: "a".repeat(64),
					size: 1_000_001,
					kind: "blob" as const,
					deleted: false,
					origin: "mcp-client",
					updated_at: 1,
					large: true,
				},
			}),
			finishAdmission: async () => ({ ok: true as const }),
		} satisfies Parameters<typeof readMcpNote>[0];
		let settled = false;
		const read = readMcpNote(
			gateway,
			identity,
			{ path: "Agents/large.md", offset: 0, length: 1 },
			store,
			signal.signal,
		).finally(() => {
			settled = true;
			releaseRead();
		});
		await started.promise;
		signal.abort();
		await cancelStarted.promise;
		expect(settled).toBe(false);
		expect(tryAcquireReadSlot()).toBeUndefined();
		work.resolve();
		expect(settled).toBe(false);
		expect(tryAcquireReadSlot()).toBeUndefined();
		cancellationCleanup.resolve();
		await expect(read).resolves.toMatchObject({
			ok: false,
			failure: { kind: "invalid_request" },
			owner: { completion: "settled" },
		});
		const reusedSlot = tryAcquireReadSlot();
		expect(reusedSlot).toBeDefined();
		reusedSlot?.();
		for (const release of heldSlots.slice(1)) release?.();
	});

	it("retains uncertain admission when a durable read rejects", async () => {
		const failure = new Error("read transport failed");
		let completion: string | undefined;
		const gateway = {
			authorize: async () => ({
				ok: true as const,
				ticket: { id: "mcp-read-ticket", expires_at: 1_000 },
			}),
			readText: async () => {
				throw failure;
			},
			readBlobMetadata: async () => {
				throw new Error("unexpected blob metadata read");
			},
			finishAdmission: async (_identity, _ticket, result) => {
				completion = result;
				return { ok: true as const };
			},
		} satisfies Parameters<typeof readMcpNote>[0];
		const store: BlobContentStore = {
			head: async () => undefined,
			putVerified: async ({ payload_hash, size }) => ({
				hash: payload_hash,
				size,
			}),
			read: async () => {
				throw new Error("unexpected blob content read");
			},
		};
		const outcome = await readMcpNote(
			gateway,
			identity,
			{ path: "Agents/read.md" },
			store,
		);
		expect(outcome).toMatchObject({
			ok: false,
			failure: { kind: "internal_error" },
			owner: { completion: "uncertain" },
		});
		expect(completion).toBeUndefined();
		if (outcome.owner) await outcome.owner.finish("settled");
		expect(completion).toBe("uncertain");
	});
});

/**
 * Fake gateway and store for one live blob-stored note. The store returns the UTF-8 bytes in
 * chunks of `chunk` bytes, so multibyte characters and the boundary window cross chunk edges.
 */
function blobNote(note: string, chunk: number) {
	const bytes = new TextEncoder().encode(note);
	let pulled = 0;
	let cancelled = false;
	const gateway = {
		authorize: async () => ({
			ok: true as const,
			ticket: { id: "mcp-body-ticket", expires_at: 1_000 },
		}),
		readText: async () => ({
			ok: false as const,
			failure: { kind: "not_implemented" as const },
		}),
		readBlobMetadata: async () => ({
			ok: true as const,
			body: {
				path: "Agents/body.md",
				etag: '"0123456789abcdef0123456789abcdef.1"',
				hash: "a".repeat(64),
				size: bytes.byteLength,
				kind: "blob" as const,
				deleted: false,
				origin: "mcp-client",
				updated_at: 1,
				large: true,
			},
		}),
		finishAdmission: async () => ({ ok: true as const }),
	} satisfies Parameters<typeof readMcpNote>[0];
	const store: BlobContentStore = {
		head: async () => undefined,
		putVerified: async ({ payload_hash, size }) => ({
			hash: payload_hash,
			size,
		}),
		read: async () => {
			let offset = 0;
			return new ReadableStream<Uint8Array>({
				/** Deliver the next fixed-size byte chunk. */
				pull(controller) {
					if (offset >= bytes.byteLength) return controller.close();
					controller.enqueue(bytes.slice(offset, offset + chunk));
					offset += chunk;
					pulled = offset;
				},
				/** Record that the reader stopped before the stream end. */
				cancel() {
					cancelled = true;
				},
			});
		},
	};
	return {
		gateway,
		store,
		/** Bytes that the reader pulled and whether it cancelled the stream. */
		stats: () => ({ pulled, cancelled }),
	};
}

describe("MCP blob body reads", () => {
	it.each([1, 3, 7, 65_536, 2_000_000])(
		"finds the boundary and selects the body window across %i-byte chunks",
		async (chunk) => {
			const head = `---\nemoji: 💖é\n${"k: v\n".repeat(13_000)}---\r\n`;
			const note = `${head}# Body 💖\n${"line\n".repeat(50)}`;
			const { gateway, store } = blobNote(note, chunk);
			const full = await readMcpNote(
				gateway,
				identity,
				{ path: "Agents/body.md", exclude_frontmatter: true },
				store,
			);
			expect(full).toMatchObject({
				ok: true,
				value: { body_offset: head.length, truncated: false },
			});
			if (full.ok)
				expect(full.value.content === note.slice(head.length)).toBe(true);
			const window = await readMcpNote(
				gateway,
				identity,
				{
					path: "Agents/body.md",
					offset: 3,
					length: head.length + 4,
					exclude_frontmatter: true,
				},
				store,
			);
			expect(window).toMatchObject({
				ok: true,
				value: {
					body_offset: head.length,
					content: note.slice(head.length, head.length + 7),
					truncated: true,
				},
			});
		},
	);

	it("stops the stream after the prefix when the frontmatter is too large", async () => {
		const note = `---\n${"a: 1\n".repeat(200_000)}---\nbody`;
		const { gateway, store, stats } = blobNote(note, 4_096);
		const outcome = await readMcpNote(
			gateway,
			identity,
			{ path: "Agents/body.md", exclude_frontmatter: true },
			store,
		);
		expect(outcome).toMatchObject({
			ok: false,
			failure: { kind: "frontmatter_too_large" },
		});
		expect(stats().pulled).toBeLessThan(200_000);
		expect(stats().cancelled).toBe(true);
	});
});
