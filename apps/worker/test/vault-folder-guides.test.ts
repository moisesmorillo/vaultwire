import { env, runInDurableObject } from "cloudflare:test";
import { type AuthorizationContext, pathKey } from "@vaultwire/protocol";
import type { BlobContentStore } from "@worker/application/blobs";
import {
	type GuideReadSelection,
	parseFolderGuideConfig,
} from "@worker/application/folder-guides";
import {
	decodeGuideTokenKey,
	deliverGuideToken,
	GuideTokenKeyCache,
	importGuideTokenKey,
	verifyGuideToken,
} from "@worker/application/guide-tokens";
import { readMcpBase } from "@worker/application/mcp-bases";
import {
	readMcpNote,
	readNotesMcp,
	readSectionMcpNote,
} from "@worker/application/mcp-notes";
import { prepareTextPayload } from "@worker/application/text-payload";
import { Vault } from "@worker/infrastructure/durable-object/vault";
import { bindVaultRoute } from "@worker/infrastructure/durable-object/vault-gateway";
import {
	ensureGuideTokenKey,
	GUIDE_TOKEN_KEY_META,
	readGuideChain,
} from "@worker/infrastructure/sqlite/folder-guides";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import { vaultSchema } from "@worker/infrastructure/sqlite/schema-model";
import { clearTestVault } from "@worker/test-fixtures/admission";
import {
	TEXT_FIXTURE_CONTEXT,
	TEXT_FIXTURE_EPOCH,
	withTextStore,
} from "@worker/test-fixtures/text-files";
import type { Logger } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it, vi } from "vitest";

/** The `on` configuration for the guide name `AGENTS.md`. */
const AGENTS = activeConfig("AGENTS.md");

/** Parse a guide name that the test expects to be valid. */
function activeConfig(name: string) {
	const config = parseFolderGuideConfig(name);
	if (config.kind !== "on") throw new Error(`invalid test guide name ${name}`);
	return config;
}

/** Options of one seeded `files` row. */
type SeedOptions = {
	rev?: number;
	deleted?: boolean;
	kind?: "text" | "blob";
	/** Stored size that replaces the real UTF-8 size, for metadata-only chain rows. */
	size?: number;
};

/** Insert one current `files` row with an exact hash and size, without history rows. */
async function putFile(
	storage: DurableObjectStorage,
	path: string,
	content: string,
	options: SeedOptions = {},
): Promise<void> {
	const payload = await prepareTextPayload(new TextEncoder().encode(content));
	const deleted = options.deleted === true;
	const blob = options.kind === "blob";
	storage.sql.exec(
		"INSERT INTO files(path,path_key,rev,seq,hash,size,kind,content,blob_hash,deleted,updated_at,origin) VALUES (?,?,?,?,?,?,?,?,?,?,321,'seed-client')",
		path,
		pathKey(path),
		options.rev ?? 1,
		options.rev ?? 1,
		deleted ? "" : payload.payload_hash,
		options.size ?? (deleted ? 0 : payload.size),
		blob ? "blob" : "text",
		blob || deleted ? null : payload.content,
		blob ? payload.payload_hash : null,
		deleted ? 1 : 0,
	);
}

/** Run `readGuideChain` in one transaction and return it with the SQL statements it issued. */
function chainOf(storage: DurableObjectStorage, path: string, config = AGENTS) {
	const statements: Array<{ query: string; params: unknown[] }> = [];
	const logger: Logger = {
		logQuery: (query, params) => statements.push({ query, params }),
	};
	const db = drizzle(storage, { schema: vaultSchema, logger });
	const chain = db.transaction((tx) => readGuideChain(tx, path, config));
	return { chain, statements };
}

/** Selection that asks for a token on an unconditional full read. */
const TOKEN: GuideReadSelection = { config: AGENTS, token: true };

/** Read the stored guide token key text, if any. */
function keyRow(storage: DurableObjectStorage): string | undefined {
	return storage.sql
		.exec<{ value: string }>(
			"SELECT value FROM meta WHERE key = ?",
			GUIDE_TOKEN_KEY_META,
		)
		.toArray()[0]?.value;
}

describe("guide chain lookup", () => {
	it("finds live guides from the root to the folder of the path by path key", async () => {
		await withTextStore(async ({ storage }) => {
			await putFile(storage, "AGENTS.md", "root rules");
			await putFile(storage, "Projects/agents.MD", "project rules", {
				rev: 4,
			});
			await putFile(storage, "Projects/Alpha/note.md", "body");
			const { chain } = chainOf(storage, "PROJECTS/Alpha/note.md");
			expect(chain).toEqual({
				guides: [
					{ path: "AGENTS.md", rev: 1, usable: true },
					{ path: "Projects/agents.MD", rev: 4, usable: true },
				],
				problems: [],
			});
		});
	});

	it("matches an NFC guide name against a stored path in another case", async () => {
		await withTextStore(async ({ storage }) => {
			await putFile(storage, "Docs/GUÍA.md", "rules");
			const { chain } = chainOf(storage, "Docs/x.md", activeConfig("Guía.md"));
			expect(chain.guides).toEqual([
				{ path: "Docs/GUÍA.md", rev: 1, usable: true },
			]);
		});
	});

	it("skips a tombstone and continues to deeper levels", async () => {
		await withTextStore(async ({ storage }) => {
			await putFile(storage, "AGENTS.md", "", { deleted: true, rev: 3 });
			await putFile(storage, "a/AGENTS.md", "rules");
			expect(chainOf(storage, "a/b/note.md").chain).toEqual({
				guides: [{ path: "a/AGENTS.md", rev: 1, usable: true }],
				problems: [],
			});
		});
	});

	it("includes the guide itself when the path is a guide", async () => {
		await withTextStore(async ({ storage }) => {
			await putFile(storage, "a/AGENTS.md", "rules");
			expect(chainOf(storage, "a/AGENTS.md").chain.guides).toEqual([
				{ path: "a/AGENTS.md", rev: 1, usable: true },
			]);
		});
	});

	it("returns an empty chain when no guide exists", async () => {
		await withTextStore(async ({ storage }) => {
			await putFile(storage, "a/other.md", "x");
			expect(chainOf(storage, "a/b.md").chain).toEqual({
				guides: [],
				problems: [],
			});
		});
	});

	it("marks a guide over 65,536 bytes too_large and one at 65,536 usable", async () => {
		await withTextStore(async ({ storage }) => {
			await putFile(storage, "AGENTS.md", "x".repeat(65_536));
			await putFile(storage, "a/AGENTS.md", "x".repeat(65_537));
			expect(chainOf(storage, "a/note.md").chain).toEqual({
				guides: [
					{ path: "AGENTS.md", rev: 1, usable: true },
					{
						path: "a/AGENTS.md",
						rev: 1,
						usable: false,
						reason: "too_large",
					},
				],
				problems: [{ path: "a/AGENTS.md", reason: "too_large" }],
			});
		});
	});

	it("marks a blob guide unusable even when it is small", async () => {
		await withTextStore(async ({ storage }) => {
			await putFile(storage, "AGENTS.md", "rules", { kind: "blob" });
			expect(chainOf(storage, "note.md").chain).toEqual({
				guides: [{ path: "AGENTS.md", rev: 1, usable: false, reason: "blob" }],
				problems: [{ path: "AGENTS.md", reason: "blob" }],
			});
		});
	});

	it("keeps the 8 guides nearest the root and reports the 9th as chain_too_long", async () => {
		await withTextStore(async ({ storage }) => {
			const folders = ["", "a", "a/b", "a/b/c", "a/b/c/d", "a/b/c/d/e"];
			folders.push("a/b/c/d/e/f", "a/b/c/d/e/f/g", "a/b/c/d/e/f/g/h");
			folders.push("a/b/c/d/e/f/g/h/i");
			for (const folder of folders)
				await putFile(
					storage,
					folder === "" ? "AGENTS.md" : `${folder}/AGENTS.md`,
					"rules",
				);
			const { chain } = chainOf(storage, "a/b/c/d/e/f/g/h/i/note.md");
			expect(chain.guides.map((guide) => guide.path)).toEqual(
				folders
					.slice(0, 8)
					.map((folder) =>
						folder === "" ? "AGENTS.md" : `${folder}/AGENTS.md`,
					),
			);
			expect(chain.problems).toEqual([
				{ path: "a/b/c/d/e/f/g/h/AGENTS.md", reason: "chain_too_long" },
			]);
		});
	});

	it("issues at most one live-key point read per level for a 32-segment path", async () => {
		await withTextStore(async ({ storage }) => {
			const folders = Array.from({ length: 31 }, (_, index) => `d${index}`);
			const path = `${folders.join("/")}/note.md`;
			expect(path.split("/")).toHaveLength(32);
			await putFile(storage, `${folders.slice(0, 5).join("/")}/AGENTS.md`, "r");
			const { chain, statements } = chainOf(storage, path);
			expect(chain.guides).toHaveLength(1);
			expect(statements.length).toBeLessThanOrEqual(32);
			expect(statements).toHaveLength(32);
			for (const statement of statements) {
				expect(statement.query).not.toMatch(/content/);
				expect(statement.query).toMatch(/"deleted" = 0/);
			}
			const first = statements[0];
			if (first === undefined) throw new Error("no lookup statement");
			const plan = storage.sql
				.exec<{ detail: string }>(
					`EXPLAIN QUERY PLAN ${first.query}`,
					...(first.params as never[]),
				)
				.toArray()
				.map((row) => row.detail)
				.join("\n");
			expect(plan).toContain("files_live_key");
		});
	});

	it("skips a level whose candidate path would exceed the path bounds", async () => {
		await withTextStore(async ({ storage }) => {
			const folder = "f".repeat(505);
			const { statements } = chainOf(storage, `${folder}/n.md`);
			expect(statements).toHaveLength(1);
		});
	});
});

describe("guide token key row", () => {
	it("creates the key once, keeps it, and passes the startup validator", async () => {
		await withTextStore(async ({ storage }) => {
			const db = drizzle(storage, { schema: vaultSchema });
			expect(keyRow(storage)).toBeUndefined();
			const first = db.transaction((tx) => ensureGuideTokenKey(tx));
			expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
			expect(decodeGuideTokenKey(first ?? "")).toHaveLength(32);
			const second = db.transaction((tx) => ensureGuideTokenKey(tx));
			expect(second).toBe(first);
			expect(keyRow(storage)).toBe(first);
			expect(() =>
				initializeVaultStorage(
					storage,
					() => TEXT_FIXTURE_EPOCH,
					() => 10_000,
				),
			).not.toThrow();
			expect(keyRow(storage)).toBe(first);
		});
	});

	it.each([
		["a short value", "abc"],
		["padding", `${"A".repeat(43)}=`],
		["standard base64 text", `${"A".repeat(42)}+`],
	])(
		"fails closed with %s and keeps the stored value",
		async (_case, value) => {
			await withTextStore(async ({ storage }) => {
				storage.sql.exec(
					"INSERT INTO meta(key, value) VALUES (?, ?)",
					GUIDE_TOKEN_KEY_META,
					value,
				);
				const db = drizzle(storage, { schema: vaultSchema });
				expect(db.transaction((tx) => ensureGuideTokenKey(tx))).toBeUndefined();
				expect(keyRow(storage)).toBe(value);
			});
		},
	);
});

describe("guide delivery in the text store", () => {
	it("returns the chain and records the selected revision for a full guide read", async () => {
		await withTextStore(async ({ storage, store }) => {
			await putFile(storage, "a/AGENTS.md", "rules", { rev: 5 });
			const result = await store.readText(
				TEXT_FIXTURE_CONTEXT,
				{ path: "a/AGENTS.md" },
				undefined,
				TOKEN,
			);
			expect(result).toMatchObject({
				ok: true,
				guide: { chain: ["a/AGENTS.md"] },
				delivery: {
					record: { epoch: TEXT_FIXTURE_EPOCH, path: "a/AGENTS.md", rev: 5 },
					key: keyRow(storage),
				},
			});
			expect(result).not.toHaveProperty("guide_token");
		});
	});

	it("returns the chain of a note without a delivery and creates no key", async () => {
		await withTextStore(async ({ storage, store }) => {
			await putFile(storage, "a/AGENTS.md", "rules");
			await putFile(storage, "a/note.md", "body");
			const result = await store.readText(
				TEXT_FIXTURE_CONTEXT,
				{ path: "a/note.md" },
				undefined,
				TOKEN,
			);
			expect(result).toMatchObject({
				ok: true,
				guide: { chain: ["a/AGENTS.md"] },
			});
			expect(result).not.toHaveProperty("delivery");
			expect(keyRow(storage)).toBeUndefined();
		});
	});

	it("omits guide when the chain is empty", async () => {
		await withTextStore(async ({ storage, store }) => {
			await putFile(storage, "note.md", "body");
			const result = await store.readText(
				TEXT_FIXTURE_CONTEXT,
				{ path: "note.md" },
				undefined,
				TOKEN,
			);
			expect(result.ok).toBe(true);
			expect(result).not.toHaveProperty("guide");
		});
	});

	it.each<[string, Parameters<typeof deliveryOf>[1]]>([
		["no token request", { selection: { config: AGENTS, token: false } }],
		["an offset", { request: { offset: 0 } }],
		["a length", { request: { length: 100 } }],
		["a truncating length", { request: { length: 2 } }],
		["a body-only read", { request: { exclude_frontmatter: true } }],
		[
			"a stale ETag",
			{ selection: { ...TOKEN, etag: `"${TEXT_FIXTURE_EPOCH}.9"` } },
		],
		[
			"a historical revision",
			{ request: { rev: 1, epoch: TEXT_FIXTURE_EPOCH } },
		],
	])("records no delivery for %s", async (_case, options) => {
		await withTextStore(async ({ storage, store }) => {
			await putFile(storage, "a/AGENTS.md", "rules");
			storage.sql.exec(
				"INSERT INTO revisions(path,rev,hash,size,kind,content,deleted,origin,at) SELECT path,rev,hash,size,kind,content,deleted,origin,updated_at FROM files",
			);
			const result = await deliveryOf(store, options);
			expect(result).toMatchObject({
				ok: true,
				guide: { chain: ["a/AGENTS.md"] },
			});
			expect(result).not.toHaveProperty("delivery");
		});
	});

	it("records a delivery when the supplied ETag matches", async () => {
		await withTextStore(async ({ storage, store }) => {
			await putFile(storage, "a/AGENTS.md", "rules", { rev: 2 });
			const result = await deliveryOf(store, {
				selection: { ...TOKEN, etag: `"${TEXT_FIXTURE_EPOCH}.2"` },
			});
			expect(result).toHaveProperty("delivery.record.rev", 2);
		});
	});

	it("records no delivery for a guide over 65,536 bytes and does at 65,536", async () => {
		await withTextStore(async ({ storage, store }) => {
			await putFile(storage, "AGENTS.md", "x".repeat(65_536));
			await putFile(storage, "a/AGENTS.md", "x".repeat(65_537));
			const usable = await store.readText(
				TEXT_FIXTURE_CONTEXT,
				{ path: "AGENTS.md" },
				undefined,
				TOKEN,
			);
			expect(usable).toHaveProperty("delivery.record.path", "AGENTS.md");
			const large = await store.readText(
				TEXT_FIXTURE_CONTEXT,
				{ path: "a/AGENTS.md" },
				undefined,
				TOKEN,
			);
			expect(large).toMatchObject({
				ok: true,
				guide: {
					chain: ["AGENTS.md", "a/AGENTS.md"],
					problems: [{ path: "a/AGENTS.md", reason: "too_large" }],
				},
			});
			expect(large).not.toHaveProperty("delivery");
		});
	});

	it("records no delivery for a deleted guide", async () => {
		await withTextStore(async ({ storage, store }) => {
			await putFile(storage, "AGENTS.md", "", { deleted: true });
			const result = await store.readText(
				TEXT_FIXTURE_CONTEXT,
				{ path: "AGENTS.md" },
				undefined,
				TOKEN,
			);
			expect(result).toMatchObject({ ok: true, body: { deleted: true } });
			expect(result).not.toHaveProperty("delivery");
			expect(result).not.toHaveProperty("guide");
		});
	});

	it("fails closed with guide_config_invalid when the stored key is bad", async () => {
		await withTextStore(async ({ storage, store }) => {
			await putFile(storage, "AGENTS.md", "rules");
			storage.sql.exec(
				"INSERT INTO meta(key, value) VALUES (?, 'bad')",
				GUIDE_TOKEN_KEY_META,
			);
			expect(
				await store.readText(
					TEXT_FIXTURE_CONTEXT,
					{ path: "AGENTS.md" },
					undefined,
					TOKEN,
				),
			).toEqual({ ok: false, failure: { kind: "guide_config_invalid" } });
		});
	});

	it("returns the chain of a blob read and never a delivery", async () => {
		await withTextStore(async ({ storage, store }) => {
			await putFile(storage, "AGENTS.md", "rules", { kind: "blob" });
			const result = await store.readBlobMetadata(
				TEXT_FIXTURE_CONTEXT,
				{ path: "AGENTS.md" },
				undefined,
				TOKEN,
			);
			expect(result).toMatchObject({
				ok: true,
				guide: {
					chain: ["AGENTS.md"],
					problems: [{ path: "AGENTS.md", reason: "blob" }],
				},
			});
			expect(result).not.toHaveProperty("delivery");
			expect(keyRow(storage)).toBeUndefined();
		});
	});

	it("reads without guide fields when no selection is given", async () => {
		await withTextStore(async ({ storage, store }) => {
			await putFile(storage, "AGENTS.md", "rules");
			const text = await store.readText(TEXT_FIXTURE_CONTEXT, {
				path: "AGENTS.md",
			});
			expect(Object.keys(text).sort()).toEqual(["body", "ok"]);
		});
	});

	it("signs the record selected in the read, not a revision committed after it", async () => {
		await withTextStore(async ({ storage, store }) => {
			await putFile(storage, "AGENTS.md", "old rules", { rev: 1 });
			const selected = await store.readText(
				TEXT_FIXTURE_CONTEXT,
				{ path: "AGENTS.md" },
				undefined,
				TOKEN,
			);
			storage.sql.exec(
				"UPDATE files SET rev = 2, content = 'new rules' WHERE path = 'AGENTS.md'",
			);
			const keys = new GuideTokenKeyCache();
			const delivered = await deliverGuideToken(
				selected,
				TEXT_FIXTURE_CONTEXT.grant_id,
				keys,
			);
			expect(delivered).toMatchObject({
				ok: true,
				body: { content: "old rules" },
			});
			expect(delivered).not.toHaveProperty("delivery");
			const token = (delivered as { guide_token?: string }).guide_token ?? "";
			expect(
				await verifyGuideToken(
					await keys.key(keyRow(storage) ?? ""),
					token,
					TEXT_FIXTURE_CONTEXT.grant_id,
				),
			).toEqual({ epoch: TEXT_FIXTURE_EPOCH, path: "AGENTS.md", rev: 1 });
		});
	});
});

/** Read `a/AGENTS.md` with a changed request or selection. */
async function deliveryOf(
	store: Parameters<Parameters<typeof withTextStore>[0]>[0]["store"],
	options: {
		request?: Record<string, unknown>;
		selection?: GuideReadSelection;
	},
) {
	return store.readText(
		TEXT_FIXTURE_CONTEXT,
		{ path: "a/AGENTS.md", ...options.request },
		undefined,
		options.selection ?? TOKEN,
	);
}

/** Identity of the MCP caller in the Vault-level tests. */
const CALLER: AuthorizationContext = {
	client_id: "guide-client",
	grant_id: "guide-grant",
	scopes: ["vault:read", "vault:write"],
};

/** Blob store that the text-only Vault-level tests never read. */
const NO_BLOBS = {
	read: async () => {
		throw new Error("unexpected blob read");
	},
} as unknown as BlobContentStore;

/**
 * Run `assert` against a Vault built in a fresh object with `MCP_FOLDER_GUIDE_NAME` set to
 * `name`. `undefined` leaves it unset. The Vault validates storage before the test seeds rows.
 */
async function withGuideVault(
	name: string | undefined,
	assert: (vault: Vault, storage: DurableObjectStorage) => Promise<void>,
): Promise<void> {
	const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
	await runInDurableObject(stub, async (_instance, state) => {
		clearTestVault(state.storage);
		state.storage.sql.exec("PRAGMA foreign_keys = ON");
		initializeVaultStorage(
			state.storage,
			() => TEXT_FIXTURE_EPOCH,
			() => Date.now(),
		);
		const vault = new Vault(state, {
			...env,
			...(name === undefined ? {} : { MCP_FOLDER_GUIDE_NAME: name }),
		});
		await Reflect.get(vault, "initialization");
		await assert(vault, state.storage);
	});
}

/** Verify `token` with the stored key for the caller grant. */
async function verifyStored(
	storage: DurableObjectStorage,
	token: string | undefined,
) {
	const bytes = decodeGuideTokenKey(keyRow(storage) ?? "");
	if (bytes === undefined || token === undefined) return undefined;
	return verifyGuideToken(
		await importGuideTokenKey(bytes),
		token,
		CALLER.grant_id,
	);
}

/** Return whether the Vault admission port reports the guide feature on. */
function guidesEnabled(vault: Vault): boolean {
	const ports = Reflect.get(Reflect.get(vault, "admissionAuthority"), "ports");
	return (ports as { guidesEnabled: () => boolean }).guidesEnabled();
}

describe("guide delivery in the Vault", () => {
	it("signs a token for the caller grant on an MCP read of a usable guide", async () => {
		await withGuideVault("AGENTS.md", async (vault, storage) => {
			await putFile(storage, "a/AGENTS.md", "rules", { rev: 3 });
			const result = await vault.readText(
				CALLER,
				{ path: "a/AGENTS.md" },
				"mcp",
				undefined,
				{ token: true },
			);
			expect(result).toMatchObject({
				ok: true,
				guide: { chain: ["a/AGENTS.md"] },
			});
			expect(result).not.toHaveProperty("delivery");
			const token = (result as { guide_token?: string }).guide_token;
			expect(await verifyStored(storage, token)).toEqual({
				epoch: TEXT_FIXTURE_EPOCH,
				path: "a/AGENTS.md",
				rev: 3,
			});
			expect(guidesEnabled(vault)).toBe(true);
		});
	});

	it("returns no guide fields to the REST route", async () => {
		await withGuideVault("AGENTS.md", async (vault, storage) => {
			await putFile(storage, "a/AGENTS.md", "rules");
			const text = await vault.readText(
				CALLER,
				{ path: "a/AGENTS.md" },
				"rest",
				undefined,
				{ token: true },
			);
			expect(Object.keys(text).sort()).toEqual(["body", "ok"]);
			await putFile(storage, "a/file.bin", "x", { kind: "blob" });
			const blob = await vault.readBlobMetadata(
				CALLER,
				{ path: "a/file.bin" },
				"rest",
				undefined,
				{ token: true },
			);
			expect(Object.keys(blob).sort()).toEqual(["body", "ok"]);
			expect(keyRow(storage)).toBeUndefined();
		});
	});

	it("returns the blob chain on an MCP blob read, with no token", async () => {
		await withGuideVault("AGENTS.md", async (vault, storage) => {
			await putFile(storage, "AGENTS.md", "rules");
			await putFile(storage, "a/file.bin", "x", { kind: "blob" });
			const blob = await vault.readBlobMetadata(
				CALLER,
				{ path: "a/file.bin" },
				"mcp",
				undefined,
				{ token: true },
			);
			expect(blob).toMatchObject({ ok: true, guide: { chain: ["AGENTS.md"] } });
			expect(blob).not.toHaveProperty("guide_token");
		});
	});

	it.each([
		["off", undefined, false],
		["empty", "", false],
		["invalid", "a/AGENTS.md", true],
	])(
		"returns no guide fields when the configuration is %s",
		async (_case, name, enabled) => {
			const errors = vi.spyOn(console, "error").mockImplementation(() => {});
			try {
				await withGuideVault(name, async (vault, storage) => {
					await putFile(storage, "AGENTS.md", "rules");
					const result = await vault.readText(
						CALLER,
						{ path: "AGENTS.md" },
						"mcp",
						undefined,
						{ token: true },
					);
					expect(Object.keys(result).sort()).toEqual(["body", "ok"]);
					expect(keyRow(storage)).toBeUndefined();
					expect(guidesEnabled(vault)).toBe(enabled);
				});
				const lines = errors.mock.calls.map((call) => call.join(" "));
				if (enabled) {
					expect(lines).toEqual([
						JSON.stringify({ event: "guide_config_invalid" }),
					]);
					expect(lines.join("")).not.toContain("AGENTS");
				} else expect(lines).toEqual([]);
			} finally {
				errors.mockRestore();
			}
		},
	);

	it("signs the revision selected in the read when the guide changes before signing", async () => {
		await withGuideVault("AGENTS.md", async (vault, storage) => {
			await putFile(storage, "AGENTS.md", "old rules", { rev: 1 });
			const real = new GuideTokenKeyCache();
			Reflect.set(vault, "guideTokenKeys", {
				key: async (text: string) => {
					storage.sql.exec(
						"UPDATE files SET rev = 2, content = 'new rules' WHERE path = 'AGENTS.md'",
					);
					return real.key(text);
				},
			});
			const result = await vault.readText(
				CALLER,
				{ path: "AGENTS.md" },
				"mcp",
				undefined,
				{ token: true },
			);
			expect(result).toMatchObject({
				ok: true,
				body: { content: "old rules" },
			});
			const token = (result as { guide_token?: string }).guide_token;
			expect(await verifyStored(storage, token)).toEqual({
				epoch: TEXT_FIXTURE_EPOCH,
				path: "AGENTS.md",
				rev: 1,
			});
		});
	});
});

describe("guide delivery through MCP reads", () => {
	/** Run `assert` with an MCP gateway over a guide-enabled Vault seeded with two guides. */
	async function withMcp(
		assert: (
			gateway: ReturnType<typeof bindVaultRoute>,
			storage: DurableObjectStorage,
		) => Promise<void>,
	) {
		await withGuideVault("AGENTS.md", async (vault, storage) => {
			await putFile(storage, "AGENTS.md", "root rules", { rev: 2 });
			await putFile(storage, "a/AGENTS.md", "folder rules", { rev: 4 });
			await putFile(storage, "a/note.md", "# Title\n\nbody\n");
			await putFile(storage, "a/view.base", "views: []\n");
			await assert(
				bindVaultRoute(vault as unknown as DurableObjectStub<Vault>, "mcp"),
				storage,
			);
		});
	}

	it("returns guide and guide_token on a full read_note of a guide", async () => {
		await withMcp(async (gateway, storage) => {
			const read = await readMcpNote(
				gateway,
				CALLER,
				{ path: "a/AGENTS.md", include_url: false },
				NO_BLOBS,
				undefined,
				undefined,
				true,
			);
			await read.owner?.finish("settled");
			expect(read).toMatchObject({
				ok: true,
				value: {
					content: "folder rules",
					guide: { chain: ["AGENTS.md", "a/AGENTS.md"] },
				},
			});
			const token = read.ok ? read.value.guide_token : undefined;
			expect(await verifyStored(storage, token)).toMatchObject({
				path: "a/AGENTS.md",
				rev: 4,
			});
		});
	});

	it.each([
		["an offset", { offset: 0 }],
		["a length", { length: 3 }],
		["a stale ETag", { etag: `"${TEXT_FIXTURE_EPOCH}.3"` }],
	])("gives no token to a read_note with %s", async (_case, input) => {
		await withMcp(async (gateway) => {
			const read = await readMcpNote(
				gateway,
				CALLER,
				{ path: "a/AGENTS.md", include_url: false, ...input },
				NO_BLOBS,
				undefined,
				undefined,
				true,
			);
			await read.owner?.finish("settled");
			expect(read).toMatchObject({
				ok: true,
				value: { guide: { chain: ["AGENTS.md", "a/AGENTS.md"] } },
			});
			expect(read.ok && read.value.guide_token).toBeFalsy();
		});
	});

	it("returns guide without a token on a body-only read_note of a guide", async () => {
		await withMcp(async (gateway) => {
			const read = await readMcpNote(
				gateway,
				CALLER,
				{ path: "a/AGENTS.md", include_url: false, exclude_frontmatter: true },
				NO_BLOBS,
				undefined,
				undefined,
				true,
			);
			await read.owner?.finish("settled");
			expect(read).toMatchObject({
				ok: true,
				value: {
					content: "folder rules",
					body_offset: 0,
					guide: { chain: ["AGENTS.md", "a/AGENTS.md"] },
				},
			});
			expect(read.ok && "guide_token" in read.value).toBe(false);
		});
	});

	it("returns guide on a body-only read_note of a note", async () => {
		await withMcp(async (gateway) => {
			const read = await readMcpNote(
				gateway,
				CALLER,
				{ path: "a/note.md", include_url: false, exclude_frontmatter: true },
				NO_BLOBS,
				undefined,
				undefined,
				true,
			);
			await read.owner?.finish("settled");
			expect(read).toMatchObject({
				ok: true,
				value: { guide: { chain: ["AGENTS.md", "a/AGENTS.md"] } },
			});
			expect(read.ok && "guide_token" in read.value).toBe(false);
		});
	});

	it("gives a token to a read_note whose ETag matches", async () => {
		await withMcp(async (gateway) => {
			const read = await readMcpNote(
				gateway,
				CALLER,
				{
					path: "a/AGENTS.md",
					include_url: false,
					etag: `"${TEXT_FIXTURE_EPOCH}.4"`,
				},
				NO_BLOBS,
				undefined,
				undefined,
				true,
			);
			await read.owner?.finish("settled");
			expect(read.ok && read.value.guide_token).toMatch(/^gt1\./);
		});
	});

	it("gives no token when the read is not a token tool", async () => {
		await withMcp(async (gateway) => {
			const read = await readMcpNote(
				gateway,
				CALLER,
				{ path: "a/AGENTS.md", include_url: false },
				NO_BLOBS,
			);
			await read.owner?.finish("settled");
			expect(read.ok && read.value.guide).toEqual({
				chain: ["AGENTS.md", "a/AGENTS.md"],
			});
			expect(read.ok && read.value.guide_token).toBeFalsy();
		});
	});

	it("returns guide without a token on read_section", async () => {
		await withMcp(async (gateway) => {
			const section = await readSectionMcpNote(
				gateway,
				CALLER,
				{ path: "a/note.md", heading: "Title", include_url: false },
				NO_BLOBS,
			);
			await section.owner?.finish("settled");
			expect(section).toMatchObject({
				ok: true,
				value: { guide: { chain: ["AGENTS.md", "a/AGENTS.md"] } },
			});
			expect(section.ok && "guide_token" in section.value).toBe(false);
		});
	});

	it("returns guide without a token on read_base", async () => {
		await withMcp(async (gateway) => {
			const read = await readMcpBase(
				gateway as Parameters<typeof readMcpBase>[0],
				CALLER,
				{ path: "a/view.base" },
				NO_BLOBS,
			);
			if ("owner" in read) await read.owner?.finish("settled");
			expect(read).toMatchObject({
				ok: true,
				value: { guide: { chain: ["AGENTS.md", "a/AGENTS.md"] } },
			});
			expect(read.ok && "guide_token" in read.value).toBe(false);
		});
	});

	it("gives a body-only read_notes item guide but no token, and the same path read whole its token", async () => {
		await withMcp(async (gateway, storage) => {
			const outcome = await readNotesMcp(
				gateway,
				CALLER,
				{
					items: [
						{ path: "a/AGENTS.md", exclude_frontmatter: true },
						{ path: "a/AGENTS.md" },
						{ path: "a/AGENTS.md", exclude_frontmatter: true },
					],
					include_url: false,
				},
				NO_BLOBS,
			);
			expect(outcome.ok).toBe(true);
			if (!outcome.ok) return;
			const [bodyOnly, whole, repeated] = outcome.value.items as Array<
				Record<string, unknown>
			>;
			expect(bodyOnly).toMatchObject({
				ok: true,
				body_offset: 0,
				guide: { chain: ["AGENTS.md", "a/AGENTS.md"] },
			});
			expect(bodyOnly).not.toHaveProperty("guide_token");
			expect(repeated).toEqual({
				index: 2,
				path: "a/AGENTS.md",
				duplicate_of: 0,
			});
			expect(whole).toMatchObject({
				ok: true,
				guide: { chain: ["AGENTS.md", "a/AGENTS.md"] },
			});
			expect(whole).not.toHaveProperty("body_offset");
			expect(
				await verifyStored(storage, whole?.guide_token as string),
			).toMatchObject({ path: "a/AGENTS.md", rev: 4 });
		});
	});

	it("gives each read_notes item its own chain and token", async () => {
		await withMcp(async (gateway, storage) => {
			const outcome = await readNotesMcp(
				gateway,
				CALLER,
				{
					items: [
						{ path: "AGENTS.md" },
						{ path: "a/AGENTS.md" },
						{ path: "a/note.md" },
						{ path: "a/AGENTS.md", length: 3 },
					],
					include_url: false,
				},
				NO_BLOBS,
			);
			expect(outcome.ok).toBe(true);
			if (!outcome.ok) return;
			const [root, folder, note, fragment] = outcome.value.items as Array<
				Record<string, unknown>
			>;
			expect(root).toMatchObject({ guide: { chain: ["AGENTS.md"] } });
			expect(folder).toMatchObject({
				guide: { chain: ["AGENTS.md", "a/AGENTS.md"] },
			});
			expect(note).toMatchObject({
				guide: { chain: ["AGENTS.md", "a/AGENTS.md"] },
			});
			expect(note).not.toHaveProperty("guide_token");
			expect(fragment).not.toHaveProperty("guide_token");
			expect(
				await verifyStored(storage, root?.guide_token as string),
			).toMatchObject({ path: "AGENTS.md", rev: 2 });
			expect(
				await verifyStored(storage, folder?.guide_token as string),
			).toMatchObject({ path: "a/AGENTS.md", rev: 4 });
		});
	});
});
