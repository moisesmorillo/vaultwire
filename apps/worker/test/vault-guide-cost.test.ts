import { env, runInDurableObject } from "cloudflare:test";
import {
	type AuthorizationContext,
	FOLDER_GUIDE_LIMITS,
	NOTE_QUERY_LIMITS,
	pathKey,
} from "@vaultwire/protocol";
import type { BlobContentStore } from "@worker/application/blobs";
import {
	createMcpNote,
	type McpMutationOutcome,
	replaceInMcpNote,
	updateMcpNote,
} from "@worker/application/mcp-mutations";
import { readMcpNote, readNotesMcp } from "@worker/application/mcp-notes";
import { prepareTextPayload } from "@worker/application/text-payload";
import { Vault } from "@worker/infrastructure/durable-object/vault";
import { bindVaultRoute } from "@worker/infrastructure/durable-object/vault-gateway";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import { clearTestVault } from "@worker/test-fixtures/admission";
import { TEXT_FIXTURE_EPOCH } from "@worker/test-fixtures/text-files";
import { describe, expect, it, vi } from "vitest";

/**
 * Cost bounds of folder guides (OAB-101 AC7, design "Cost bounds"). The tests assert the design
 * bounds only. They count SQL statements, chain lookups, HMAC signatures and checks, serialized
 * bytes, and MCP calls with the feature on, at path depth 32 and with a 25-item `read_notes` batch.
 */

/** Configured guide name of every cost scenario. */
const GUIDE_NAME = "AGENTS.md";

/** Vault epoch of every cost scenario. */
const EPOCH = TEXT_FIXTURE_EPOCH;

/** Identity of the MCP caller, with read and write scopes. */
const CALLER: AuthorizationContext = {
	client_id: "cost-client",
	grant_id: "cost-grant",
	scopes: ["vault:read", "vault:write", "vault:delete"],
};

/** Settled response production for direct application calls. */
const DONE = Promise.resolve();

/** Blob store that the text-only scenarios never read. */
const NO_BLOBS = {
	read: async () => {
		throw new Error("unexpected blob read");
	},
} as unknown as BlobContentStore;

/** The 31 folder segments of a 32-segment path: `d0` to `d30`. */
const FOLDERS = Array.from({ length: 31 }, (_, index) => `d${index}`);

/** The 8 guide paths nearest the root along `FOLDERS`: the root guide, then one per level. */
const GUIDES = Array.from(
	{ length: FOLDER_GUIDE_LIMITS.maxChain },
	(_, level) => [...FOLDERS.slice(0, level), GUIDE_NAME].join("/"),
);

/** A 32-segment note path below all 8 guides. */
function deepNote(name: string): string {
	const path = `${FOLDERS.join("/")}/${name}`;
	if (path.split("/").length !== 32) throw new Error("path is not 32 deep");
	return path;
}

/**
 * Largest usable guide text whose JSON escaping is the worst case: 65,536 bytes of U+0001, which
 * `JSON.stringify` writes as six bytes each.
 */
const WORST_GUIDE_TEXT = "\u0001".repeat(FOLDER_GUIDE_LIMITS.maxGuideBytes);

/** The route-bound MCP gateway, the storage, and the probes of one cost scenario. */
type CostFixture = {
	storage: DurableObjectStorage;
	mcp: ReturnType<typeof bindVaultRoute>;
	rest: ReturnType<typeof bindVaultRoute>;
	probe: CostProbe;
};

/**
 * Counters over one scenario: every SQL statement the storage runs, and every HMAC sign and
 * verify call. `reset` starts a new measured window.
 */
type CostProbe = {
	/** Statements that select one guide candidate (one level of a chain lookup). */
	lookupStatements: () => number;
	/** Chain lookups: each starts with the root candidate, so this counts root-level reads. */
	chainLookups: () => number;
	/** HMAC signatures, one per issued guide token. */
	signatures: () => number;
	/** HMAC verifications, one per checked guide token MAC. */
	macChecks: () => number;
	/** Start a new measured window. */
	reset: () => void;
};

/** Live-key parameter of the root guide candidate: the first read of every chain lookup. */
const ROOT_CANDIDATE_KEY = pathKey(GUIDE_NAME);

/**
 * Return whether one SQL statement is a chain lookup level: a point read of the guide columns on
 * the live path key. No other query selects exactly these four columns.
 */
function isLookupStatement(query: string): boolean {
	return /^select "path", "rev", "kind", "size" from "files" where \("files"\."path_key" = \? and "files"\."deleted" = 0\)/.test(
		query,
	);
}

/**
 * Run `assert` against a Vault in a fresh object with the guide feature on, with SQL and HMAC
 * probes installed before the Vault starts.
 */
async function withCostVault(
	assert: (fixture: CostFixture) => Promise<void>,
): Promise<void> {
	const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
	await runInDurableObject(stub, async (_instance, state) => {
		clearTestVault(state.storage);
		state.storage.sql.exec("PRAGMA foreign_keys = ON");
		initializeVaultStorage(
			state.storage,
			() => EPOCH,
			() => Date.now(),
		);
		const vault = new Vault(state, {
			...env,
			MCP_FOLDER_GUIDE_NAME: GUIDE_NAME,
		});
		await Reflect.get(vault, "initialization");
		const exec = vi.spyOn(state.storage.sql, "exec");
		const sign = vi.spyOn(crypto.subtle, "sign");
		const verify = vi.spyOn(crypto.subtle, "verify");
		/** Statement calls of the window whose query is a chain lookup level. */
		const lookups = () =>
			exec.mock.calls.filter(([query]) => isLookupStatement(String(query)));
		/** Calls of an HMAC spy in the window. */
		const hmac = (spy: typeof sign | typeof verify) =>
			spy.mock.calls.filter(([algorithm]) => algorithm === "HMAC").length;
		const probe: CostProbe = {
			lookupStatements: () => lookups().length,
			chainLookups: () =>
				lookups().filter(([, key]) => key === ROOT_CANDIDATE_KEY).length,
			signatures: () => hmac(sign),
			macChecks: () => hmac(verify),
			reset: () => {
				exec.mockClear();
				sign.mockClear();
				verify.mockClear();
			},
		};
		const target = vault as unknown as DurableObjectStub<Vault>;
		try {
			await assert({
				storage: state.storage,
				mcp: bindVaultRoute(target, "mcp"),
				rest: bindVaultRoute(target, "rest"),
				probe,
			});
		} finally {
			exec.mockRestore();
			sign.mockRestore();
			verify.mockRestore();
		}
	});
}

/** Insert one current inline text row, for guide states the MCP route cannot create. */
async function putGuide(
	storage: DurableObjectStorage,
	path: string,
	content: string,
): Promise<void> {
	const payload = await prepareTextPayload(new TextEncoder().encode(content));
	storage.sql.exec(
		"INSERT INTO files(path,path_key,rev,seq,hash,size,kind,content,blob_hash,deleted,updated_at,origin) VALUES (?,?,1,1,?,?,'text',?,NULL,0,321,'seed-client')",
		path,
		pathKey(path),
		payload.payload_hash,
		payload.size,
		payload.content,
	);
}

/** Seed the 8 guides of `GUIDES` with `content`. */
async function seedGuides(
	storage: DurableObjectStorage,
	content: string,
): Promise<void> {
	for (const path of GUIDES) await putGuide(storage, path, content);
}

/** Settle the response owner of one mutation outcome, as the MCP response does at EOF. */
async function settle(
	outcome: McpMutationOutcome,
): Promise<McpMutationOutcome> {
	await outcome.owner.finish("settled");
	return outcome;
}

/** Create `path` through the REST route, which the gate never meets, and return its ETag. */
async function seedNote(
	fixture: CostFixture,
	path: string,
	content: string,
): Promise<string> {
	const outcome = await settle(
		await createMcpNote(
			fixture.rest,
			CALLER,
			{ path, content, epoch: EPOCH },
			DONE,
		),
	);
	if (!outcome.ok) throw new Error(`seed ${path}: ${outcome.failure.kind}`);
	return outcome.etag;
}

/** Read `paths` in full with one MCP `read_notes` call and return the ok items. */
async function readAll(fixture: CostFixture, paths: readonly string[]) {
	const outcome = await readNotesMcp(
		fixture.mcp,
		CALLER,
		{ items: paths.map((path) => ({ path })), include_url: false },
		NO_BLOBS,
	);
	await outcome.owner?.finish("settled");
	if (!outcome.ok) throw new Error(`read_notes: ${outcome.failure.kind}`);
	return outcome;
}

/** Guide tokens of the ok items of one `read_notes` result, in input order. */
function tokensOf(items: readonly unknown[]): string[] {
	return items.flatMap((item) => {
		const token = (item as { guide_token?: unknown }).guide_token;
		return typeof token === "string" ? [token] : [];
	});
}

/** Serialized UTF-8 bytes of the item results, counted as the batch budget counts them. */
function serializedBytes(items: readonly unknown[]): number {
	const encoder = new TextEncoder();
	return items.reduce<number>(
		(total, item) => total + encoder.encode(JSON.stringify(item)).byteLength,
		0,
	);
}

describe("guide cost at path depth 32", () => {
	it("reads at most 32 lookup statements in one chain lookup", async () => {
		await withCostVault(async (fixture) => {
			await seedGuides(fixture.storage, "rules");
			const note = deepNote("note.md");
			await seedNote(fixture, note, "body\n");
			fixture.probe.reset();
			const read = await readMcpNote(
				fixture.mcp,
				CALLER,
				{ path: note, include_url: false },
				NO_BLOBS,
				undefined,
				undefined,
				true,
			);
			await read.owner?.finish("settled");
			expect(read).toMatchObject({
				ok: true,
				value: { guide: { chain: GUIDES } },
			});
			expect(fixture.probe.chainLookups()).toBe(1);
			expect(fixture.probe.lookupStatements()).toBeLessThanOrEqual(32);
			expect(fixture.probe.signatures()).toBe(0);
		});
	});

	it("does at most 2 chain lookups per computation attempt and at most 8 MAC checks per mutation", async () => {
		await withCostVault(async (fixture) => {
			await seedGuides(fixture.storage, "rules");
			const note = deepNote("note.md");
			let etag = await seedNote(fixture, note, "body\n");
			const tokens = tokensOf((await readAll(fixture, GUIDES)).value.items);
			expect(tokens).toHaveLength(FOLDER_GUIDE_LIMITS.maxTokens);

			fixture.probe.reset();
			const replaced = await settle(
				await replaceInMcpNote(
					fixture.mcp,
					CALLER,
					{
						path: note,
						etag,
						old_string: "body",
						new_string: "edited",
						idempotency_key: crypto.randomUUID(),
						guide_tokens: tokens,
					},
					DONE,
				),
			);
			expect(replaced.ok).toBe(true);
			if (replaced.ok) etag = replaced.etag;
			expect(fixture.probe.chainLookups()).toBeGreaterThan(0);
			expect(fixture.probe.chainLookups()).toBeLessThanOrEqual(2);
			expect(fixture.probe.lookupStatements()).toBeLessThanOrEqual(2 * 32);
			expect(fixture.probe.macChecks()).toBeGreaterThan(0);
			expect(fixture.probe.macChecks()).toBeLessThanOrEqual(
				FOLDER_GUIDE_LIMITS.maxTokens,
			);
			expect(fixture.probe.signatures()).toBe(0);

			fixture.probe.reset();
			const updated = await settle(
				await updateMcpNote(
					fixture.mcp,
					CALLER,
					{ path: note, content: "whole\n", etag, guide_tokens: tokens },
					DONE,
				),
			);
			expect(updated.ok).toBe(true);
			expect(fixture.probe.chainLookups()).toBeGreaterThan(0);
			expect(fixture.probe.chainLookups()).toBeLessThanOrEqual(2);
			expect(fixture.probe.lookupStatements()).toBeLessThanOrEqual(2 * 32);
			expect(fixture.probe.macChecks()).toBeGreaterThan(0);
			expect(fixture.probe.macChecks()).toBeLessThanOrEqual(
				FOLDER_GUIDE_LIMITS.maxTokens,
			);
		});
	});
});

describe("guide cost of one read_notes batch", () => {
	it("bounds 25 items below 8 worst-case guides by 800 lookup statements, 25 signatures, and the batch budget", async () => {
		await withCostVault(async (fixture) => {
			await seedGuides(fixture.storage, WORST_GUIDE_TEXT);
			const notes = Array.from(
				{ length: NOTE_QUERY_LIMITS.batchItems - GUIDES.length },
				(_, index) => deepNote(`n${index}.md`),
			);
			for (const note of notes) await seedNote(fixture, note, "body\n");
			fixture.probe.reset();
			const outcome = await readAll(fixture, [...GUIDES, ...notes]);
			const items = outcome.value.items;
			expect(items).toHaveLength(25);
			// A guide's own chain ends at itself; every deep note has all 8 guides.
			for (const [index, item] of items.entries())
				expect(item).toMatchObject({
					ok: true,
					guide: { chain: GUIDES.slice(0, Math.min(index + 1, GUIDES.length)) },
				});
			expect(tokensOf(items)).toHaveLength(GUIDES.length);
			expect(fixture.probe.chainLookups()).toBeLessThanOrEqual(25);
			expect(fixture.probe.lookupStatements()).toBeLessThanOrEqual(800);
			expect(fixture.probe.signatures()).toBeGreaterThan(0);
			expect(fixture.probe.signatures()).toBeLessThanOrEqual(25);
			expect(serializedBytes(items)).toBeLessThanOrEqual(
				NOTE_QUERY_LIMITS.batchResultBytes,
			);
		});
	});
});

describe("guide flows", () => {
	/**
	 * Counter of MCP tool calls in one flow. Every call waits for the previous result, so each
	 * call is one sequential round.
	 */
	function callCounter() {
		let calls = 0;
		return {
			/** Count one MCP call and return its result. */
			call: async <T>(work: () => Promise<T>): Promise<T> => {
				calls += 1;
				return await work();
			},
			/** MCP calls (and sequential rounds) so far. */
			calls: () => calls,
		};
	}

	it("writes in a guarded folder in 3 calls cold and 1 call warm", async () => {
		await withCostVault(async (fixture) => {
			await seedGuides(fixture.storage, "rules");
			const note = deepNote("note.md");
			await seedNote(fixture, note, "body\n");

			const cold = callCounter();
			const read = await cold.call(async () => {
				const outcome = await readMcpNote(
					fixture.mcp,
					CALLER,
					{ path: note, include_url: false },
					NO_BLOBS,
					undefined,
					undefined,
					true,
				);
				await outcome.owner?.finish("settled");
				return outcome;
			});
			if (!read.ok) throw new Error(`read_note: ${read.failure.kind}`);
			const chain = read.value.guide?.chain ?? [];
			expect(chain).toEqual(GUIDES);
			const guides = await cold.call(() => readAll(fixture, chain));
			const tokens = tokensOf(guides.value.items);
			const first = await cold.call(async () =>
				settle(
					await replaceInMcpNote(
						fixture.mcp,
						CALLER,
						{
							path: note,
							etag: read.value.etag,
							old_string: "body",
							new_string: "first",
							idempotency_key: crypto.randomUUID(),
							guide_tokens: tokens,
						},
						DONE,
					),
				),
			);
			expect(first.ok).toBe(true);
			expect(cold.calls()).toBeLessThanOrEqual(3);

			const warm = callCounter();
			const second = await warm.call(async () =>
				settle(
					await replaceInMcpNote(
						fixture.mcp,
						CALLER,
						{
							path: note,
							etag: first.ok ? first.etag : "",
							old_string: "first",
							new_string: "second",
							idempotency_key: crypto.randomUUID(),
							guide_tokens: tokens,
						},
						DONE,
					),
				),
			);
			expect(second.ok).toBe(true);
			expect(warm.calls()).toBe(1);
		});
	});
});
