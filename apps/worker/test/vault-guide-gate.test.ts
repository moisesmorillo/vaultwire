import { env, runInDurableObject } from "cloudflare:test";
import {
	isCallToolResult,
	isJSONRPCResultResponse,
} from "@modelcontextprotocol/server";
import {
	type AuthorizationContext,
	formatETag,
	McpToolErrorSchema,
	pathKey,
} from "@vaultwire/protocol";
import type { BlobContentStore } from "@worker/application/blobs";
import {
	decodeGuideTokenKey,
	importGuideTokenKey,
	signGuideToken,
} from "@worker/application/guide-tokens";
import {
	createMcpBase,
	deleteMcpBase,
	updateMcpBase,
} from "@worker/application/mcp-bases";
import {
	appendMcpNote,
	appendUnderHeadingMcpNote,
	createMcpNote,
	deleteMcpNote,
	type McpMutationGateway,
	type McpMutationOutcome,
	replaceInMcpNote,
	restoreMcpNote,
	setTaskMcpNote,
	updateMcpNote,
	uploadMcpAttachment,
} from "@worker/application/mcp-mutations";
import { readMcpNote } from "@worker/application/mcp-notes";
import { executeTextMutation } from "@worker/application/text-files";
import { prepareTextPayload } from "@worker/application/text-payload";
import { Vault } from "@worker/infrastructure/durable-object/vault";
import { bindVaultRoute } from "@worker/infrastructure/durable-object/vault-gateway";
import { R2BlobStore } from "@worker/infrastructure/r2/blobs";
import { GUIDE_TOKEN_KEY_META } from "@worker/infrastructure/sqlite/folder-guides";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import { clearTestVault } from "@worker/test-fixtures/admission";
import { TEXT_FIXTURE_EPOCH } from "@worker/test-fixtures/text-files";
import { createWorker } from "@worker/transport/worker";
import { describe, expect, it, vi } from "vitest";

/** Vault epoch of every gate scenario. */
const EPOCH = TEXT_FIXTURE_EPOCH;

/** Identity of the MCP and REST caller, with every write scope. */
const CALLER: AuthorizationContext = {
	client_id: "gate-client",
	grant_id: "gate-grant",
	scopes: ["vault:read", "vault:write", "vault:delete"],
};

/** Another grant of the same client. Its tokens do not verify for `CALLER`. */
const OTHER_GRANT: AuthorizationContext = {
	...CALLER,
	grant_id: "gate-other-grant",
};

/** Settled response production for direct application calls. */
const DONE = Promise.resolve();

/** Blob store that text-only reads never use. */
const NO_BLOBS = {
	read: async () => {
		throw new Error("unexpected blob read");
	},
} as unknown as BlobContentStore;

/** The two route-bound gateways over one Vault instance and its storage. */
type GateFixture = {
	vault: Vault;
	storage: DurableObjectStorage;
	mcp: McpMutationGateway & ReturnType<typeof bindVaultRoute>;
	rest: McpMutationGateway & ReturnType<typeof bindVaultRoute>;
};

/**
 * Run `assert` against a Vault in a fresh object with `MCP_FOLDER_GUIDE_NAME` set to `name`.
 * `undefined` leaves the variable unset. The fixture has an MCP-bound and a REST-bound gateway.
 */
async function withGateVault(
	name: string | undefined,
	assert: (fixture: GateFixture) => Promise<void>,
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
			...(name === undefined ? {} : { MCP_FOLDER_GUIDE_NAME: name }),
		});
		await Reflect.get(vault, "initialization");
		const target = vault as unknown as DurableObjectStub<Vault>;
		await assert({
			vault,
			storage: state.storage,
			mcp: bindVaultRoute(target, "mcp"),
			rest: bindVaultRoute(target, "rest"),
		});
	});
}

/** Settle the response owner of one outcome, as the MCP response does at EOF. */
async function settle(
	outcome: McpMutationOutcome,
): Promise<McpMutationOutcome> {
	await outcome.owner.finish("settled");
	return outcome;
}

/** Current ETag of `path` from the `files` row. */
function etagOf(storage: DurableObjectStorage, path: string): string {
	const row = storage.sql
		.exec<{ rev: number }>("SELECT rev FROM files WHERE path = ?", path)
		.toArray()[0];
	if (!row) throw new Error(`no row for ${path}`);
	return formatETag(EPOCH, row.rev);
}

/** Create `path` through the REST gateway and fail the test when it does not commit. */
async function seed(fixture: GateFixture, path: string, content: string) {
	const outcome = await settle(
		await createMcpNote(
			fixture.rest,
			CALLER,
			{ path, content, epoch: EPOCH },
			DONE,
		),
	);
	if (!outcome.ok) throw new Error(`seed ${path}: ${outcome.failure.kind}`);
}

/** Replace `path` through the REST gateway at its current ETag. */
async function restUpdate(fixture: GateFixture, path: string, content: string) {
	const outcome = await settle(
		await updateMcpNote(
			fixture.rest,
			CALLER,
			{ path, content, etag: etagOf(fixture.storage, path) },
			DONE,
		),
	);
	if (!outcome.ok) throw new Error(`update ${path}: ${outcome.failure.kind}`);
}

/** Delete `path` through the REST gateway at its current ETag. */
async function restDelete(fixture: GateFixture, path: string) {
	const outcome = await settle(
		await deleteMcpNote(
			fixture.rest,
			CALLER,
			{ path, etag: etagOf(fixture.storage, path) },
			DONE,
		),
	);
	if (!outcome.ok) throw new Error(`delete ${path}: ${outcome.failure.kind}`);
}

/** Read `path` in full through MCP as `identity` and return its guide token. */
async function tokenOf(
	fixture: GateFixture,
	path: string,
	identity: AuthorizationContext = CALLER,
): Promise<string> {
	const read = await readMcpNote(
		fixture.mcp,
		identity,
		{ path, include_url: false },
		NO_BLOBS,
		undefined,
		undefined,
		true,
	);
	await read.owner?.finish("settled");
	const token = read.ok ? read.value.guide_token : undefined;
	if (token === undefined) throw new Error(`no token for ${path}`);
	return token;
}

/** Insert one raw current `files` row, for chain states that the public API cannot create. */
async function putRaw(
	storage: DurableObjectStorage,
	path: string,
	content: string,
	kind: "text" | "blob" = "text",
): Promise<void> {
	const payload = await prepareTextPayload(new TextEncoder().encode(content));
	storage.sql.exec(
		"INSERT INTO files(path,path_key,rev,seq,hash,size,kind,content,blob_hash,deleted,updated_at,origin) VALUES (?,?,1,1,?,?,?,?,?,0,321,'seed-client')",
		path,
		pathKey(path),
		payload.payload_hash,
		payload.size,
		kind,
		kind === "blob" ? null : payload.content,
		kind === "blob" ? payload.payload_hash : null,
	);
}

/** Count the idempotency claims of `key` for the caller client. */
function claimCount(storage: DurableObjectStorage, key: string): number {
	return storage.sql
		.exec<{ n: number }>(
			"SELECT COUNT(*) AS n FROM mutation_claims WHERE client_id = ? AND key = ?",
			CALLER.client_id,
			key,
		)
		.one().n;
}

/** Fresh idempotency key in the current window. */
function freshKey(): string {
	return crypto.randomUUID();
}

/** One MCP mutation tool, run on a gateway with optional guide tokens. */
type GatedOperation = readonly [
	tool: string,
	run: (
		fixture: GateFixture,
		gateway: McpMutationGateway,
		tokens: string[] | undefined,
	) => Promise<McpMutationOutcome>,
];

/** Spread `guide_tokens` into a tool input only when the caller sends tokens. */
function withTokens(tokens: string[] | undefined) {
	return tokens === undefined ? {} : { guide_tokens: tokens };
}

/** Seed folder `a` with its guide and one target file for each of the 12 MCP mutation tools. */
async function seedGuardedFolder(fixture: GateFixture) {
	await seed(fixture, "a/AGENTS.md", "folder rules");
	await seed(fixture, "a/note.md", "# H\n\n- [ ] task\nbody\n");
	await seed(fixture, "a/del.md", "delete me");
	await seed(fixture, "a/restore.md", "v1");
	await restDelete(fixture, "a/restore.md");
	await seed(fixture, "a/view.base", "views: []\n");
	await seed(fixture, "a/gone.base", "views: []\n");
}

/**
 * The five MCP tools that change the text of the note at `path`: a full update and four
 * computed edits. `path` holds a `# H` heading, a `task` item, and the word `body`.
 */
function noteOperations(path: string): GatedOperation[] {
	return [
		[
			"update_note",
			(f, gateway, tokens) =>
				updateMcpNote(
					gateway,
					CALLER,
					{
						path: path,
						content: "# H\n\n- [ ] task\nbody\nmore\n",
						etag: etagOf(f.storage, path),
						...withTokens(tokens),
					},
					DONE,
				),
		],
		[
			"append_to_note",
			(_f, gateway, tokens) =>
				appendMcpNote(
					gateway,
					CALLER,
					{
						path: path,
						text: "tail\n",
						epoch: EPOCH,
						idempotency_key: freshKey(),
						...withTokens(tokens),
					},
					DONE,
				),
		],
		[
			"append_under_heading",
			(f, gateway, tokens) =>
				appendUnderHeadingMcpNote(
					gateway,
					CALLER,
					{
						path: path,
						heading: "H",
						text: "under\n",
						etag: etagOf(f.storage, path),
						idempotency_key: freshKey(),
						...withTokens(tokens),
					},
					DONE,
				),
		],
		[
			"replace_in_note",
			(f, gateway, tokens) =>
				replaceInMcpNote(
					gateway,
					CALLER,
					{
						path: path,
						etag: etagOf(f.storage, path),
						old_string: "body",
						new_string: "BODY",
						idempotency_key: freshKey(),
						...withTokens(tokens),
					},
					DONE,
				),
		],
		[
			"set_task",
			(f, gateway, tokens) =>
				setTaskMcpNote(
					gateway,
					CALLER,
					{
						path: path,
						etag: etagOf(f.storage, path),
						task: "task",
						done: true,
						date: "2026-12-13",
						idempotency_key: freshKey(),
						...withTokens(tokens),
					},
					DONE,
				),
		],
	];
}

/** The 12 MCP mutation tools, each targeting folder `a` as seeded by `seedGuardedFolder`. */
const OPERATIONS: readonly GatedOperation[] = [
	[
		"create_note",
		(_f, gateway, tokens) =>
			createMcpNote(
				gateway,
				CALLER,
				{
					path: "a/new.md",
					content: "new",
					epoch: EPOCH,
					...withTokens(tokens),
				},
				DONE,
			),
	],
	...noteOperations("a/note.md"),
	[
		"delete_note",
		(f, gateway, tokens) =>
			deleteMcpNote(
				gateway,
				CALLER,
				{
					path: "a/del.md",
					etag: etagOf(f.storage, "a/del.md"),
					...withTokens(tokens),
				},
				DONE,
			),
	],
	[
		"restore_note",
		(f, gateway, tokens) =>
			restoreMcpNote(
				gateway,
				CALLER,
				{
					path: "a/restore.md",
					source_etag: formatETag(EPOCH, 1),
					current_etag: etagOf(f.storage, "a/restore.md"),
					...withTokens(tokens),
				},
				DONE,
			),
	],
	[
		"create_base",
		(_f, gateway, tokens) =>
			createMcpBase(
				gateway,
				CALLER,
				{
					path: "a/new.base",
					content: "views: []\n",
					epoch: EPOCH,
					...withTokens(tokens),
				},
				DONE,
			),
	],
	[
		"update_base",
		(f, gateway, tokens) =>
			updateMcpBase(
				gateway,
				CALLER,
				{
					path: "a/view.base",
					content: "views: []\n\n",
					etag: etagOf(f.storage, "a/view.base"),
					...withTokens(tokens),
				},
				DONE,
			),
	],
	[
		"delete_base",
		(f, gateway, tokens) =>
			deleteMcpBase(
				gateway,
				CALLER,
				{
					path: "a/gone.base",
					etag: etagOf(f.storage, "a/gone.base"),
					...withTokens(tokens),
				},
				DONE,
			),
	],
	[
		"upload_attachment",
		(_f, gateway, tokens) =>
			uploadMcpAttachment(
				gateway,
				new R2BlobStore(env.R2_BUCKET),
				CALLER,
				{
					path: "a/file.png",
					epoch: EPOCH,
					content_base64: "aGVsbG8=",
					...withTokens(tokens),
				},
				DONE,
				new AbortController().signal,
			),
	],
];

describe("MCP write gate origin", () => {
	it.each(OPERATIONS)(
		"refuses %s through MCP without tokens and commits it through REST",
		async (_tool, run) => {
			await withGateVault("AGENTS.md", async (fixture) => {
				await seedGuardedFolder(fixture);
				const refused = await settle(
					await run(fixture, fixture.mcp, undefined),
				);
				expect(refused).toMatchObject({
					ok: false,
					failure: { kind: "guide_required", missing: ["a/AGENTS.md"] },
				});
				const rest = await settle(await run(fixture, fixture.rest, undefined));
				expect(rest.ok).toBe(true);
			});
		},
	);

	it.each(OPERATIONS)(
		"commits %s through MCP with the guide token",
		async (_tool, run) => {
			await withGateVault("AGENTS.md", async (fixture) => {
				await seedGuardedFolder(fixture);
				const token = await tokenOf(fixture, "a/AGENTS.md");
				const outcome = await settle(await run(fixture, fixture.mcp, [token]));
				expect(outcome.ok ? "committed" : outcome.failure).toBe("committed");
			});
		},
	);

	it("accepts a plugin-style /v1 write into a guarded folder and gates the same MCP tool call", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const worker = workerOver(fixture);
			const put = await worker.fetch(
				new Request("https://gate.invalid/v1/files/a/rest.md", {
					method: "PUT",
					headers: { "if-none-match": "*", "x-vault-epoch": EPOCH },
					body: "rest body",
				}),
				env,
			);
			expect(put.status).toBe(201);
			const direct = await executeTextMutation(
				fixture.rest,
				CALLER,
				{
					op: "put",
					paths: ["a/AGENTS.md"],
					precondition: {
						kind: "match",
						etag: etagOf(fixture.storage, "a/AGENTS.md"),
					},
					epoch: EPOCH,
				},
				undefined,
				async () => prepareTextPayload(new TextEncoder().encode("owner edit")),
			);
			expect(direct.ok).toBe(true);
			const refused = await callTool(worker, "create_note", {
				path: "a/mcp.md",
				epoch: EPOCH,
				content: "mcp body",
			});
			expect(refused.isError).toBe(true);
			expect(refused.structuredContent).toMatchObject({
				code: "guide_required",
				missing: ["a/AGENTS.md"],
			});
		});
	});
});

describe("MCP write gate chain", () => {
	it("needs a token for every guide of the chain", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "AGENTS.md", "root rules");
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const root = await tokenOf(fixture, "AGENTS.md");
			const folder = await tokenOf(fixture, "a/AGENTS.md");
			/** Create a note below both guides, sending `tokens`, and settle the outcome. */
			const create = (tokens: string[]) =>
				createMcpNote(
					fixture.mcp,
					CALLER,
					{
						path: "a/b/x.md",
						content: "x",
						epoch: EPOCH,
						guide_tokens: tokens,
					},
					DONE,
				).then(settle);
			expect(await create([])).toMatchObject({
				failure: {
					kind: "guide_required",
					missing: ["AGENTS.md", "a/AGENTS.md"],
				},
			});
			expect(await create([folder])).toMatchObject({
				failure: { kind: "guide_required", missing: ["AGENTS.md"] },
			});
			expect(await create([root])).toMatchObject({
				failure: { kind: "guide_required", missing: ["a/AGENTS.md"] },
			});
			expect((await create([folder, root])).ok).toBe(true);
		});
	});

	it("refuses old tokens after a parent guide changes and lists only that parent", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "AGENTS.md", "root rules");
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const tokens = [
				await tokenOf(fixture, "AGENTS.md"),
				await tokenOf(fixture, "a/AGENTS.md"),
			];
			await restUpdate(fixture, "AGENTS.md", "new root rules");
			const refused = await settle(
				await createMcpNote(
					fixture.mcp,
					CALLER,
					{ path: "a/x.md", content: "x", epoch: EPOCH, guide_tokens: tokens },
					DONE,
				),
			);
			expect(refused).toMatchObject({
				ok: false,
				failure: { kind: "guide_required", missing: ["AGENTS.md"] },
			});
		});
	});

	it("ignores extra, malformed, duplicate, and foreign-grant tokens", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			await seed(fixture, "b/AGENTS.md", "other rules");
			const own = await tokenOf(fixture, "a/AGENTS.md");
			const extra = await tokenOf(fixture, "b/AGENTS.md");
			const foreign = await tokenOf(fixture, "a/AGENTS.md", OTHER_GRANT);
			/** Create the note at `path`, sending `tokens`, and settle the outcome. */
			const create = (path: string, tokens: string[]) =>
				createMcpNote(
					fixture.mcp,
					CALLER,
					{ path, content: "x", epoch: EPOCH, guide_tokens: tokens },
					DONE,
				).then(settle);
			expect(await create("a/1.md", [foreign])).toMatchObject({
				failure: { kind: "guide_required", missing: ["a/AGENTS.md"] },
			});
			expect(await create("a/2.md", ["gt1.not.valid", "x"])).toMatchObject({
				failure: { kind: "guide_required", missing: ["a/AGENTS.md"] },
			});
			expect(
				(await create("a/3.md", [extra, "gt1.bad", foreign, own, own])).ok,
			).toBe(true);
		});
	});

	it.each([
		["another epoch", { epoch: "f".repeat(32) }],
		["another path", { path: "b/AGENTS.md" }],
		["another revision", { rev: 2 }],
	])("refuses a correctly signed token for %s", async (_case, change) => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			await tokenOf(fixture, "a/AGENTS.md");
			const text = fixture.storage.sql
				.exec<{ value: string }>(
					"SELECT value FROM meta WHERE key = ?",
					GUIDE_TOKEN_KEY_META,
				)
				.one().value;
			const bytes = decodeGuideTokenKey(text);
			if (bytes === undefined) throw new Error("bad key");
			const token = await signGuideToken(
				await importGuideTokenKey(bytes),
				{ epoch: EPOCH, path: "a/AGENTS.md", rev: 1, ...change },
				CALLER.grant_id,
			);
			const outcome = await settle(
				await createMcpNote(
					fixture.mcp,
					CALLER,
					{
						path: "a/x.md",
						content: "x",
						epoch: EPOCH,
						guide_tokens: [token],
					},
					DONE,
				),
			);
			expect(outcome).toMatchObject({
				failure: { kind: "guide_required", missing: ["a/AGENTS.md"] },
			});
		});
	});

	it("runs the gate before the precondition in plain and computed writes", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			await seed(fixture, "a/note.md", "body");
			const stale = formatETag(EPOCH, 99);
			const update = await settle(
				await updateMcpNote(
					fixture.mcp,
					CALLER,
					{ path: "a/note.md", content: "x", etag: stale },
					DONE,
				),
			);
			expect(update).toMatchObject({
				failure: { kind: "guide_required" },
			});
			const replace = await settle(
				await replaceInMcpNote(
					fixture.mcp,
					CALLER,
					{
						path: "a/note.md",
						etag: stale,
						old_string: "body",
						new_string: "x",
						idempotency_key: freshKey(),
					},
					DONE,
				),
			);
			expect(replace).toMatchObject({
				failure: { kind: "guide_required" },
			});
		});
	});

	it("catches a guide change between the computed snapshot and its publication", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			await seed(fixture, "a/note.md", "body\n");
			const token = await tokenOf(fixture, "a/AGENTS.md");
			const coordinator = Reflect.get(fixture.vault, "mutationCoordinator") as {
				commit: (...args: unknown[]) => unknown;
			};
			const commit = coordinator.commit;
			const spy = vi
				.spyOn(coordinator, "commit")
				.mockImplementationOnce(function (this: unknown, ...args: unknown[]) {
					fixture.storage.sql.exec(
						"UPDATE files SET rev = rev + 1 WHERE path = 'a/AGENTS.md'",
					);
					return commit.apply(this, args);
				});
			const outcome = await settle(
				await appendMcpNote(
					fixture.mcp,
					CALLER,
					{
						path: "a/note.md",
						text: "tail\n",
						epoch: EPOCH,
						idempotency_key: freshKey(),
						guide_tokens: [token],
					},
					DONE,
				),
			);
			spy.mockRestore();
			expect(outcome).toMatchObject({
				ok: false,
				failure: { kind: "guide_required", missing: ["a/AGENTS.md"] },
			});
			expect(
				fixture.storage.sql
					.exec<{ content: string }>(
						"SELECT content FROM files WHERE path = 'a/note.md'",
					)
					.one().content,
			).toBe("body\n");
		});
	});

	it("returns no edit changes when the gate refuses a partial edit at snapshot or publication", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			await seed(fixture, "a/note.md", "one body\n");
			/** Replace one word of `a/note.md` at its current ETag with `tokens`, and settle it. */
			const replace = async (
				oldString: string,
				newString: string,
				tokens?: string[],
			) =>
				settle(
					await replaceInMcpNote(
						fixture.mcp,
						CALLER,
						{
							path: "a/note.md",
							etag: etagOf(fixture.storage, "a/note.md"),
							old_string: oldString,
							new_string: newString,
							idempotency_key: freshKey(),
							...(tokens === undefined ? {} : { guide_tokens: tokens }),
						},
						DONE,
					),
				);
			const atSnapshot = await replace("one", "two");
			expect(atSnapshot).toMatchObject({
				ok: false,
				failure: { kind: "guide_required" },
			});
			expect(atSnapshot).not.toHaveProperty("changes");
			const token = await tokenOf(fixture, "a/AGENTS.md");
			const control = await replace("one", "two", [token]);
			expect(control).toMatchObject({ ok: true });
			expect(control).toHaveProperty("changes");
			const coordinator = Reflect.get(fixture.vault, "mutationCoordinator") as {
				commit: (...args: unknown[]) => unknown;
			};
			const commit = coordinator.commit;
			const spy = vi
				.spyOn(coordinator, "commit")
				.mockImplementationOnce(function (this: unknown, ...args: unknown[]) {
					fixture.storage.sql.exec(
						"UPDATE files SET rev = rev + 1 WHERE path = 'a/AGENTS.md'",
					);
					return commit.apply(this, args);
				});
			const atPublication = await replace("two", "three", [token]);
			spy.mockRestore();
			expect(atPublication).toMatchObject({
				ok: false,
				failure: { kind: "guide_required", missing: ["a/AGENTS.md"] },
			});
			expect(atPublication).not.toHaveProperty("changes");
			expect(
				fixture.storage.sql
					.exec<{ content: string }>(
						"SELECT content FROM files WHERE path = 'a/note.md'",
					)
					.one().content,
			).toBe("two body\n");
		});
	});

	it("replays a committed write after a guide change", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			await seed(fixture, "a/note.md", "body\n");
			const tokens = [await tokenOf(fixture, "a/AGENTS.md")];
			const createKey = freshKey();
			const appendKey = freshKey();
			/** Create `a/x.md` under one fixed key with the guide tokens, and settle the outcome. */
			const create = () =>
				createMcpNote(
					fixture.mcp,
					CALLER,
					{
						path: "a/x.md",
						content: "x",
						epoch: EPOCH,
						idempotency_key: createKey,
						guide_tokens: tokens,
					},
					DONE,
				).then(settle);
			/** Append to `a/note.md` under one fixed key with the guide tokens, and settle the outcome. */
			const append = () =>
				appendMcpNote(
					fixture.mcp,
					CALLER,
					{
						path: "a/note.md",
						text: "tail\n",
						epoch: EPOCH,
						idempotency_key: appendKey,
						guide_tokens: tokens,
					},
					DONE,
				).then(settle);
			const created = await create();
			const appended = await append();
			expect(created.ok && appended.ok).toBe(true);
			await restUpdate(fixture, "a/AGENTS.md", "changed rules");
			expect(await create()).toEqual({
				...created,
				owner: expect.anything(),
				replayed: true,
			});
			expect(await append()).toEqual({
				...appended,
				owner: expect.anything(),
				replayed: true,
			});
		});
	});
});

describe("protected guides", () => {
	/** The MCP note tools whose target can be a guide path, aimed at a live or a deleted guide. */
	const AT_GUIDES: readonly GatedOperation[] = [
		[
			"create_note at a deleted guide",
			(_f, gateway, tokens) =>
				createMcpNote(
					gateway,
					CALLER,
					{
						path: "b/AGENTS.md",
						content: "new",
						epoch: EPOCH,
						...withTokens(tokens),
					},
					DONE,
				),
		],
		[
			"create_note at an absent guide path",
			(_f, gateway, tokens) =>
				createMcpNote(
					gateway,
					CALLER,
					{
						path: "c/agents.md",
						content: "new",
						epoch: EPOCH,
						...withTokens(tokens),
					},
					DONE,
				),
		],
		...noteOperations("a/AGENTS.md"),
		[
			"delete_note",
			(f, gateway, tokens) =>
				deleteMcpNote(
					gateway,
					CALLER,
					{
						path: "a/AGENTS.md",
						etag: etagOf(f.storage, "a/AGENTS.md"),
						...withTokens(tokens),
					},
					DONE,
				),
		],
		[
			"restore_note of a deleted guide",
			(f, gateway, tokens) =>
				restoreMcpNote(
					gateway,
					CALLER,
					{
						path: "b/AGENTS.md",
						source_etag: formatETag(EPOCH, 1),
						current_etag: etagOf(f.storage, "b/AGENTS.md"),
						...withTokens(tokens),
					},
					DONE,
				),
		],
	];

	/** Seed a live guide with a heading and a task, and a deleted guide with one retained revision. */
	async function seedGuides(fixture: GateFixture) {
		await seed(fixture, "a/AGENTS.md", "# H\n\n- [ ] task\nbody\n");
		await seed(fixture, "b/AGENTS.md", "old rules");
		await restDelete(fixture, "b/AGENTS.md");
	}

	it.each(AT_GUIDES)(
		"refuses %s through MCP, even with tokens, and commits it through REST",
		async (_tool, run) => {
			await withGateVault("AGENTS.md", async (fixture) => {
				await seedGuides(fixture);
				const tokens = [await tokenOf(fixture, "a/AGENTS.md")];
				expect(await settle(await run(fixture, fixture.mcp, tokens))).toEqual({
					ok: false,
					failure: { kind: "guide_protected" },
					epoch: EPOCH,
					owner: expect.anything(),
				});
				expect(
					(await settle(await run(fixture, fixture.rest, undefined))).ok,
				).toBe(true);
			});
		},
	);
});

describe("unusable guides", () => {
	it.each([
		["too_large", "a/AGENTS.md", "x".repeat(65_537), "text"],
		["blob", "a/AGENTS.md", "rules", "blob"],
	] as const)(
		"refuses a write below a %s guide with its path",
		async (reason, path, content, kind) => {
			await withGateVault("AGENTS.md", async (fixture) => {
				await putRaw(fixture.storage, path, content, kind);
				const outcome = await settle(
					await createMcpNote(
						fixture.mcp,
						CALLER,
						{ path: "a/b/x.md", content: "x", epoch: EPOCH },
						DONE,
					),
				);
				expect(outcome).toMatchObject({
					ok: false,
					failure: { kind: "guide_unusable", path, reason },
				});
			});
		},
	);

	it("refuses a write below a chain of 9 guides with chain_too_long and the 9th path", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			const folders = ["", "a", "a/b", "a/b/c", "a/b/c/d", "a/b/c/d/e"];
			folders.push("a/b/c/d/e/f", "a/b/c/d/e/f/g", "a/b/c/d/e/f/g/h");
			for (const folder of folders)
				await putRaw(
					fixture.storage,
					folder === "" ? "AGENTS.md" : `${folder}/AGENTS.md`,
					"rules",
				);
			const outcome = await settle(
				await createMcpNote(
					fixture.mcp,
					CALLER,
					{ path: "a/b/c/d/e/f/g/h/x.md", content: "x", epoch: EPOCH },
					DONE,
				),
			);
			expect(outcome).toMatchObject({
				ok: false,
				failure: {
					kind: "guide_unusable",
					path: "a/b/c/d/e/f/g/h/AGENTS.md",
					reason: "chain_too_long",
				},
			});
		});
	});
});

describe("idempotency claims after a gate refusal", () => {
	it("lets a retry with the same key claim it at once, and a late finish keeps the newer claim", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const key = freshKey();
			/** Create `a/x.md` under the fixed key, sending `tokens` when given. The caller settles it. */
			const create = (tokens?: string[]) =>
				createMcpNote(
					fixture.mcp,
					CALLER,
					{
						path: "a/x.md",
						content: "x",
						epoch: EPOCH,
						idempotency_key: key,
						...withTokens(tokens),
					},
					DONE,
				);
			const refused = await create();
			expect(refused).toMatchObject({
				failure: { kind: "guide_required" },
			});
			expect(claimCount(fixture.storage, key)).toBe(0);
			// A newer request claims the key while the refused admission is still unsettled.
			const newer = await fixture.mcp.beginMutation(
				CALLER,
				{
					op: "put",
					paths: ["a/x.md"],
					precondition: { kind: "absent" },
					epoch: EPOCH,
				},
				key,
			);
			if (!newer.ok) throw new Error(newer.failure.kind);
			expect(claimCount(fixture.storage, key)).toBe(1);
			await settle(refused);
			expect(claimCount(fixture.storage, key)).toBe(1);
			await fixture.mcp.finishAdmission(
				CALLER,
				newer.lease.admission_id,
				"settled",
			);
			expect(claimCount(fixture.storage, key)).toBe(0);
			const retried = await settle(
				await create([await tokenOf(fixture, "a/AGENTS.md")]),
			);
			expect(retried.ok).toBe(true);
			const replay = await settle(await create());
			expect(replay).toEqual({
				...retried,
				owner: expect.anything(),
				replayed: true,
			});
		});
	});

	/** One definitive refusal: seed the vault, then run the refused tool under `key`. */
	type ClaimRefusalCase = readonly [
		name: string,
		kind: "guide_required" | "guide_protected" | "guide_unusable",
		setup: (fixture: GateFixture) => Promise<void>,
		run: (fixture: GateFixture, key: string) => Promise<McpMutationOutcome>,
	];

	/**
	 * One case per definitive refusal path that the `create_note` claim test does not cover: a
	 * computed tool refused in its snapshot transaction, a protected guide, and an unusable guide.
	 */
	const CLAIM_REFUSALS: readonly ClaimRefusalCase[] = [
		[
			"append_to_note without tokens (refused in the snapshot transaction)",
			"guide_required",
			async (fixture) => {
				await seed(fixture, "a/AGENTS.md", "folder rules");
				await seed(fixture, "a/note.md", "body\n");
			},
			(fixture, key) =>
				appendMcpNote(
					fixture.mcp,
					CALLER,
					{
						path: "a/note.md",
						text: "tail\n",
						epoch: EPOCH,
						idempotency_key: key,
					},
					DONE,
				),
		],
		[
			"append_to_note at a guide",
			"guide_protected",
			async (fixture) => {
				await seed(fixture, "a/AGENTS.md", "folder rules");
			},
			async (fixture, key) =>
				appendMcpNote(
					fixture.mcp,
					CALLER,
					{
						path: "a/AGENTS.md",
						text: "tail\n",
						epoch: EPOCH,
						idempotency_key: key,
						guide_tokens: [await tokenOf(fixture, "a/AGENTS.md")],
					},
					DONE,
				),
		],
		[
			"create_note below a too-large guide",
			"guide_unusable",
			async (fixture) => {
				await putRaw(fixture.storage, "a/AGENTS.md", "x".repeat(65_537));
			},
			(fixture, key) =>
				createMcpNote(
					fixture.mcp,
					CALLER,
					{
						path: "a/x.md",
						content: "x",
						epoch: EPOCH,
						idempotency_key: key,
					},
					DONE,
				),
		],
	];

	it.each(CLAIM_REFUSALS)(
		"deletes the claim after the %s refusal, so a same-key retry is refused again at once",
		async (_name, kind, setup, run) => {
			await withGateVault("AGENTS.md", async (fixture) => {
				await setup(fixture);
				const key = freshKey();
				const refused = await run(fixture, key);
				expect(refused).toMatchObject({ ok: false, failure: { kind } });
				expect(claimCount(fixture.storage, key)).toBe(0);
				// The first admission is still unsettled; a kept claim would answer idempotency_in_progress.
				const retried = await run(fixture, key);
				expect(retried).toMatchObject({ ok: false, failure: { kind } });
				expect(claimCount(fixture.storage, key)).toBe(0);
				await settle(refused);
				await settle(retried);
				expect(claimCount(fixture.storage, key)).toBe(0);
			});
		},
	);

	it.each([
		["9 tokens", Array.from({ length: 9 }, () => "t")],
		["a token of 1,025 characters", ["t".repeat(1_025)]],
	])(
		"refuses %s with invalid_request before a stored receipt replays",
		async (_case, tokens) => {
			await withGateVault("AGENTS.md", async (fixture) => {
				const key = freshKey();
				/** Create `x.md` under the fixed key with `guide_tokens`, and settle the outcome. */
				const create = (guideTokens: string[]) =>
					createMcpNote(
						fixture.mcp,
						CALLER,
						{
							path: "x.md",
							content: "x",
							epoch: EPOCH,
							idempotency_key: key,
							guide_tokens: guideTokens,
						},
						DONE,
					).then(settle);
				await seed(fixture, "AGENTS.md", "root rules");
				const created = await create([await tokenOf(fixture, "AGENTS.md")]);
				expect(created.ok).toBe(true);
				expect(await create(tokens)).toMatchObject({
					ok: false,
					failure: { kind: "invalid_request" },
				});
			});
		},
	);

	it("keeps the claim of a guide_config_invalid refusal until settlement", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			await withGateVault("a/AGENTS.md", async (fixture) => {
				const key = freshKey();
				/** Create `x.md` under the fixed key. The caller settles it. */
				const create = () =>
					createMcpNote(
						fixture.mcp,
						CALLER,
						{
							path: "x.md",
							content: "x",
							epoch: EPOCH,
							idempotency_key: key,
						},
						DONE,
					);
				const refused = await create();
				expect(refused).toMatchObject({
					failure: { kind: "guide_config_invalid" },
				});
				expect(claimCount(fixture.storage, key)).toBe(1);
				expect(await settle(await create())).toMatchObject({
					failure: { kind: "idempotency_in_progress" },
				});
				await settle(refused);
				const rest = await settle(
					await createMcpNote(
						fixture.rest,
						CALLER,
						{ path: "x.md", content: "x", epoch: EPOCH },
						DONE,
					),
				);
				expect(rest.ok).toBe(true);
			});
		} finally {
			errors.mockRestore();
		}
	});

	it("fails closed with guide_config_invalid when the stored key is bad", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			fixture.storage.sql.exec(
				"INSERT INTO meta(key, value) VALUES (?, 'bad')",
				GUIDE_TOKEN_KEY_META,
			);
			const outcome = await settle(
				await createMcpNote(
					fixture.mcp,
					CALLER,
					{ path: "x.md", content: "x", epoch: EPOCH },
					DONE,
				),
			);
			expect(outcome).toMatchObject({
				failure: { kind: "guide_config_invalid" },
			});
		});
	});
});

describe("feature off", () => {
	it("runs no gate and ignores guide_tokens", async () => {
		await withGateVault(undefined, async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const created = await settle(
				await createMcpNote(
					fixture.mcp,
					CALLER,
					{
						path: "a/x.md",
						content: "x",
						epoch: EPOCH,
						guide_tokens: ["not a token"],
					},
					DONE,
				),
			);
			expect(created.ok).toBe(true);
			const updated = await settle(
				await updateMcpNote(
					fixture.mcp,
					CALLER,
					{
						path: "a/AGENTS.md",
						content: "agent edit",
						etag: etagOf(fixture.storage, "a/AGENTS.md"),
					},
					DONE,
				),
			);
			expect(updated.ok).toBe(true);
			expect(
				fixture.storage.sql
					.exec("SELECT value FROM meta WHERE key = ?", GUIDE_TOKEN_KEY_META)
					.toArray(),
			).toEqual([]);
		});
	});
});

describe("guide refusal tool result", () => {
	it("returns the same small object in structuredContent and in its text copy, with at most 8 paths", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			const folders = ["", "a", "a/b", "a/b/c", "a/b/c/d", "a/b/c/d/e"];
			folders.push("a/b/c/d/e/f", "a/b/c/d/e/f/g");
			const guides = folders.map((folder) =>
				folder === "" ? "AGENTS.md" : `${folder}/AGENTS.md`,
			);
			for (const guide of guides) await seed(fixture, guide, "rules");
			const worker = workerOver(fixture);
			const refused = await callTool(worker, "create_note", {
				path: "a/b/c/d/e/f/g/x.md",
				epoch: EPOCH,
				content: "x",
			});
			expect(refused.isError).toBe(true);
			const structured = McpToolErrorSchema.parse(refused.structuredContent);
			expect(structured).toEqual({
				epoch: EPOCH,
				code: "guide_required",
				message:
					"Read each missing folder guide in full and send its guide token.",
				missing: guides,
			});
			const text = (refused.content as Array<{ text: string }>)[0]?.text ?? "";
			const [summary, json] = text.split("\n");
			expect(summary).toBe(`guide_required: ${structured.message}`);
			expect(JSON.parse(json ?? "")).toEqual(structured);
			const tokens = await Promise.all(
				guides.map((guide) => tokenOf(fixture, guide)),
			);
			const created = await callTool(worker, "create_note", {
				path: "a/b/c/d/e/f/g/x.md",
				epoch: EPOCH,
				content: "x",
				guide_tokens: tokens,
			});
			expect(created.isError).toBeFalsy();
		});
	});
});

/** Build the Worker router over the fixture Vault, with the real route binding. */
function workerOver(fixture: GateFixture) {
	const target = fixture.vault as unknown as DurableObjectStub<Vault>;
	return createWorker(
		async () => CALLER,
		(_env, _request, route) => bindVaultRoute(target, route),
		() => new R2BlobStore(env.R2_BUCKET),
	);
}

/** Send one stateless MCP tool call through `worker` and decode its tool result. */
async function callTool(
	worker: ReturnType<typeof createWorker>,
	name: string,
	args: object,
) {
	const body = JSON.stringify({
		jsonrpc: "2.0",
		id: 1,
		method: "tools/call",
		params: { name, arguments: args },
	});
	const response = await worker.fetch(
		new Request("https://gate.invalid/mcp", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"content-length": String(new TextEncoder().encode(body).byteLength),
			},
			body,
		}),
		env,
	);
	const message: unknown = await response.json();
	if (!isJSONRPCResultResponse(message) || !isCallToolResult(message.result))
		throw new Error(`Expected tool result: ${JSON.stringify(message)}`);
	return message.result;
}
