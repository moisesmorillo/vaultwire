import { env, runInDurableObject } from "cloudflare:test";
import {
	isCallToolResult,
	isJSONRPCResultResponse,
} from "@modelcontextprotocol/server";
import {
	type AuthorizationContext,
	formatETag,
	McpBeginAttachmentUploadResultSchema,
	pathKey,
} from "@vaultwire/protocol";
import {
	beginMcpAttachmentUpload,
	issueAttachmentDownloadUrl,
	transferTokenHash,
} from "@worker/application/attachment-transfers";
import type { BlobContentStore } from "@worker/application/blobs";
import type {
	GuideGateSource,
	GuideWriteGate,
} from "@worker/application/folder-guides";
import {
	createMcpNote,
	deleteMcpNote,
	type McpMutationGateway,
	type McpMutationOutcome,
	updateMcpNote,
	uploadMcpAttachment,
} from "@worker/application/mcp-mutations";
import { readMcpNote } from "@worker/application/mcp-notes";
import { prepareTextPayload } from "@worker/application/text-payload";
import { Vault } from "@worker/infrastructure/durable-object/vault";
import { bindVaultRoute } from "@worker/infrastructure/durable-object/vault-gateway";
import { R2BlobStore } from "@worker/infrastructure/r2/blobs";
import type { SqliteMutationCoordinator } from "@worker/infrastructure/sqlite/mutations";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import { vaultSchema } from "@worker/infrastructure/sqlite/schema-model";
import type { SqliteTransferGrants } from "@worker/infrastructure/sqlite/transfer-grants";
import { clearTestVault } from "@worker/test-fixtures/admission";
import { TEXT_FIXTURE_EPOCH } from "@worker/test-fixtures/text-files";
import { createTransferHandler } from "@worker/transport/attachment-transfers";
import { createWorker } from "@worker/transport/worker";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it, vi } from "vitest";

/** Vault epoch of every scenario. */
const EPOCH = TEXT_FIXTURE_EPOCH;

/** Public origin that the begin call puts into the signed upload URL. */
const ORIGIN = "https://gate.invalid";

/** Identity of the MCP and REST caller, with every write scope. */
const CALLER: AuthorizationContext = {
	client_id: "upload-gate-client",
	grant_id: "upload-gate-grant",
	scopes: ["vault:read", "vault:write", "vault:delete"],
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

/** Current revision of `path` from the `files` row. */
function revOf(storage: DurableObjectStorage, path: string): number {
	return storage.sql
		.exec<{ rev: number }>("SELECT rev FROM files WHERE path = ?", path)
		.one().rev;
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

/** Read `path` in full through MCP and return its guide token. */
async function tokenOf(fixture: GateFixture, path: string): Promise<string> {
	const read = await readMcpNote(
		fixture.mcp,
		CALLER,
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

/** Lowercase hexadecimal SHA-256 digest of test bytes. */
async function digestHex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

/** Unique synthetic attachment bytes, so no two scenarios share one R2 object. */
function uniqueBytes(): Uint8Array<ArrayBuffer> {
	return new TextEncoder().encode(
		`synthetic upload ${crypto.randomUUID()}`,
	) as Uint8Array<ArrayBuffer>;
}

/**
 * R2 blob store with a spy on `putVerified`, to prove when a refusal stores no bytes. `original`
 * is the unspied method, for a spy implementation that still stores the bytes.
 */
function spyStore() {
	const store = new R2BlobStore(env.R2_BUCKET);
	const original = store.putVerified.bind(store);
	const putVerified = vi.spyOn(store, "putVerified");
	return { store, putVerified, original };
}

/** Run `begin_attachment_upload` through the MCP gateway for `bytes` at `path`. */
async function begin(
	fixture: GateFixture,
	path: string,
	bytes: Uint8Array<ArrayBuffer>,
	tokens?: string[],
) {
	return beginMcpAttachmentUpload(
		fixture.mcp,
		CALLER,
		{
			path,
			epoch: EPOCH,
			sha256: await digestHex(bytes),
			size: bytes.byteLength,
			...(tokens === undefined ? {} : { guide_tokens: tokens }),
		},
		ORIGIN,
	);
}

/** Run `begin_attachment_upload` and fail the test unless it returns an upload URL. */
async function beginOk(
	fixture: GateFixture,
	path: string,
	bytes: Uint8Array<ArrayBuffer>,
	tokens?: string[],
): Promise<string> {
	const outcome = await begin(fixture, path, bytes, tokens);
	if (!outcome.ok) throw new Error(`begin ${path}: ${outcome.failure.kind}`);
	return outcome.value.upload_url;
}

/** PUT `bytes` to a signed upload URL through the capability route over the REST gateway. */
async function putGranted(
	fixture: GateFixture,
	store: BlobContentStore,
	url: string,
	bytes: Uint8Array<ArrayBuffer>,
) {
	const handler = createTransferHandler(
		() => fixture.rest,
		() => store,
	);
	const fetch = handler.fetch;
	if (fetch === undefined) throw new Error("transfer handler has no fetch");
	const response = await fetch(
		new Request(url, {
			method: "PUT",
			headers: { "content-length": String(bytes.byteLength) },
			body: bytes,
		}) as Parameters<typeof fetch>[0],
		env,
		{} as ExecutionContext,
	);
	return {
		status: response.status,
		etag: response.headers.get("etag"),
		body: (await response.json()) as Record<string, unknown>,
	};
}

/** Stored `guide_records` value of the grant behind one capability URL. */
async function storedRecords(
	storage: DurableObjectStorage,
	url: string,
): Promise<unknown> {
	const hash = await transferTokenHash(url.slice(url.lastIndexOf("/") + 1));
	return storage.sql
		.exec<{ guide_records: string | null }>(
			"SELECT guide_records FROM transfer_grants WHERE token_hash = ?",
			hash,
		)
		.one().guide_records;
}

/** Overwrite the stored `guide_records` value of the grant behind one capability URL. */
async function setStoredRecords(
	storage: DurableObjectStorage,
	url: string,
	value: string | null,
): Promise<void> {
	const hash = await transferTokenHash(url.slice(url.lastIndexOf("/") + 1));
	storage.sql.exec(
		"UPDATE transfer_grants SET guide_records = ? WHERE token_hash = ?",
		value,
		hash,
	);
}

/** Whether a live `files` row exists at `path`. */
function isLive(storage: DurableObjectStorage, path: string): boolean {
	return (
		storage.sql
			.exec<{ n: number }>(
				"SELECT COUNT(*) AS n FROM files WHERE path = ? AND deleted = 0",
				path,
			)
			.one().n === 1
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

/** Whether the admission row `id` still exists, so its claim has not cascaded away. */
function admissionExists(storage: DurableObjectStorage, id: string): boolean {
	return (
		storage.sql
			.exec<{ n: number }>(
				"SELECT COUNT(*) AS n FROM operation_admissions WHERE id = ?",
				id,
			)
			.one().n === 1
	);
}

/** Number of admission rows of the caller client that response settlement has not removed. */
function unsettledAdmissions(storage: DurableObjectStorage): number {
	return storage.sql
		.exec<{ n: number }>(
			"SELECT COUNT(*) AS n FROM operation_admissions WHERE client_id = ?",
			CALLER.client_id,
		)
		.one().n;
}

/** Number of stored transfer grant rows. */
function grantCount(storage: DurableObjectStorage): number {
	return storage.sql
		.exec<{ n: number }>("SELECT COUNT(*) AS n FROM transfer_grants")
		.one().n;
}

describe("begin_attachment_upload write gate", () => {
	it("refuses a guarded folder without tokens and stores no grant", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const outcome = await begin(fixture, "a/file.png", uniqueBytes());
			expect(outcome).toEqual({
				ok: false,
				failure: { kind: "guide_required", missing: ["a/AGENTS.md"] },
				epoch: EPOCH,
			});
			expect(grantCount(fixture.storage)).toBe(0);
		});
	});

	it("refuses stale tokens after a guide change", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "AGENTS.md", "root rules");
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const tokens = [
				await tokenOf(fixture, "AGENTS.md"),
				await tokenOf(fixture, "a/AGENTS.md"),
			];
			await restUpdate(fixture, "a/AGENTS.md", "new folder rules");
			const outcome = await begin(fixture, "a/file.png", uniqueBytes(), tokens);
			expect(outcome).toMatchObject({
				ok: false,
				failure: { kind: "guide_required", missing: ["a/AGENTS.md"] },
			});
		});
	});

	it("refuses a path below an unusable guide", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await putRaw(fixture.storage, "a/AGENTS.md", "x".repeat(65_537));
			const outcome = await begin(fixture, "a/b/file.png", uniqueBytes());
			expect(outcome).toMatchObject({
				ok: false,
				failure: {
					kind: "guide_unusable",
					path: "a/AGENTS.md",
					reason: "too_large",
				},
			});
			expect(grantCount(fixture.storage)).toBe(0);
		});
	});

	it("refuses with guide_config_invalid when the configuration is invalid", async () => {
		await withGateVault("rules.txt", async (fixture) => {
			const outcome = await begin(fixture, "a/file.png", uniqueBytes());
			expect(outcome).toMatchObject({
				ok: false,
				failure: { kind: "guide_config_invalid" },
			});
			expect(grantCount(fixture.storage)).toBe(0);
		});
	});

	it("runs the gate before the create-only precondition", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const { store } = spyStore();
			const token = await tokenOf(fixture, "a/AGENTS.md");
			const first = uniqueBytes();
			const url = await beginOk(fixture, "a/file.png", first, [token]);
			expect((await putGranted(fixture, store, url, first)).status).toBe(201);
			const outcome = await begin(fixture, "a/file.png", uniqueBytes());
			expect(outcome).toMatchObject({
				ok: false,
				failure: { kind: "guide_required" },
			});
		});
	});

	it("issues with valid tokens and stores the chain records, nearest the root first", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "AGENTS.md", "root rules");
			await seed(fixture, "a/AGENTS.md", "folder rules");
			await restUpdate(fixture, "a/AGENTS.md", "folder rules v2");
			const tokens = [
				await tokenOf(fixture, "a/AGENTS.md"),
				await tokenOf(fixture, "AGENTS.md"),
			];
			const url = await beginOk(fixture, "a/file.png", uniqueBytes(), tokens);
			expect(
				JSON.parse(String(await storedRecords(fixture.storage, url))),
			).toEqual([
				{
					epoch: EPOCH,
					path: "AGENTS.md",
					rev: revOf(fixture.storage, "AGENTS.md"),
				},
				{
					epoch: EPOCH,
					path: "a/AGENTS.md",
					rev: revOf(fixture.storage, "a/AGENTS.md"),
				},
			]);
		});
	});

	it("issues without a gate while the feature is off and stores an empty record set", async () => {
		await withGateVault(undefined, async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const url = await beginOk(fixture, "a/file.png", uniqueBytes(), [
				"not a token",
			]);
			expect(await storedRecords(fixture.storage, url)).toBe("[]");
		});
	});

	it("stores an empty record set for an unguarded path and NULL for a download grant", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			const { store } = spyStore();
			const bytes = uniqueBytes();
			const url = await beginOk(fixture, "b/file.png", bytes);
			expect(await storedRecords(fixture.storage, url)).toBe("[]");
			const put = await putGranted(fixture, store, url, bytes);
			expect(put.status).toBe(201);
			const download = await issueAttachmentDownloadUrl(
				fixture.mcp,
				CALLER,
				{
					path: "b/file.png",
					etag: put.etag ?? "",
					hash: await digestHex(bytes),
					size: bytes.byteLength,
				},
				ORIGIN,
			);
			if (!download.ok) throw new Error(download.failure.kind);
			expect(await storedRecords(fixture.storage, download.download_url)).toBe(
				null,
			);
		});
	});
});

describe("signed upload PUT gate", () => {
	it("publishes when the chain did not change", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const { store, putVerified } = spyStore();
			const bytes = uniqueBytes();
			const url = await beginOk(fixture, "a/file.png", bytes, [
				await tokenOf(fixture, "a/AGENTS.md"),
			]);
			const put = await putGranted(fixture, store, url, bytes);
			expect(put.status).toBe(201);
			expect(putVerified).toHaveBeenCalledTimes(1);
			expect(isLive(fixture.storage, "a/file.png")).toBe(true);
		});
	});

	it("refuses with 428 after a guide update, before storing bytes, and keeps the grant open", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const { store, putVerified } = spyStore();
			const bytes = uniqueBytes();
			const url = await beginOk(fixture, "a/file.png", bytes, [
				await tokenOf(fixture, "a/AGENTS.md"),
			]);
			await restUpdate(fixture, "a/AGENTS.md", "changed rules");
			const put = await putGranted(fixture, store, url, bytes);
			expect(put).toMatchObject({
				status: 428,
				body: { error: "guide_required", missing: ["a/AGENTS.md"] },
			});
			expect(putVerified).not.toHaveBeenCalled();
			expect(isLive(fixture.storage, "a/file.png")).toBe(false);
			const hash = await transferTokenHash(url.slice(url.lastIndexOf("/") + 1));
			expect(
				fixture.storage.sql
					.exec<{ state: string }>(
						"SELECT state FROM transfer_grants WHERE token_hash = ?",
						hash,
					)
					.one(),
			).toEqual({ state: "open" });
		});
	});

	it("deletes only the exact upload-grant claim before settlement, in the preflight and at publication", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const bytes = uniqueBytes();
			const url = await beginOk(fixture, "a/file.png", bytes, [
				await tokenOf(fixture, "a/AGENTS.md"),
			]);
			const hash = await transferTokenHash(url.slice(url.lastIndexOf("/") + 1));
			const key = `upload-grant:${hash}`;
			const declaration = {
				payload_hash: await digestHex(bytes),
				size: bytes.byteLength,
			};
			const intent = {
				op: "put" as const,
				paths: ["a/file.png"],
				precondition: { kind: "absent" as const },
				epoch: EPOCH,
				...declaration,
			};
			/** Reserve the grant key on the REST route and return the admission. */
			const reserve = async () => {
				const lease = await fixture.rest.beginMutation(
					CALLER,
					{
						op: "put",
						paths: ["a/file.png"],
						precondition: { kind: "absent" },
						epoch: EPOCH,
					},
					key,
				);
				if (!lease.ok) throw new Error(lease.failure.kind);
				expect(claimCount(fixture.storage, key)).toBe(1);
				return lease.lease.admission_id;
			};
			// Publication: authorize under the unchanged chain, store the bytes, then change the guide.
			const first = await reserve();
			const authorized = await fixture.rest.authorizeBlob(
				CALLER,
				intent,
				first,
				key,
				undefined,
				hash,
			);
			if (!authorized.ok || "response" in authorized)
				throw new Error("authorization did not return a ticket");
			await new R2BlobStore(env.R2_BUCKET).putVerified(
				declaration,
				new Blob([bytes]).stream(),
				new AbortController().signal,
			);
			await restUpdate(fixture, "a/AGENTS.md", "changed rules");
			expect(
				await fixture.rest.commitBlob(
					CALLER,
					intent,
					authorized.ticket.id,
					key,
					undefined,
					hash,
				),
			).toMatchObject({ ok: false, failure: { kind: "guide_required" } });
			expect(claimCount(fixture.storage, key)).toBe(0);
			expect(admissionExists(fixture.storage, first)).toBe(true);
			await fixture.rest.finishAdmission(CALLER, first, "settled");
			// Preflight: a new reservation of the same key is refused before the bytes move.
			const second = await reserve();
			expect(
				await fixture.rest.authorizeBlob(
					CALLER,
					intent,
					second,
					key,
					undefined,
					hash,
				),
			).toMatchObject({ ok: false, failure: { kind: "guide_required" } });
			expect(claimCount(fixture.storage, key)).toBe(0);
			expect(admissionExists(fixture.storage, second)).toBe(true);
			await fixture.rest.finishAdmission(CALLER, second, "settled");
		});
	});

	it("fails with epoch_mismatch before the gate after an epoch change between issue and PUT", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const { store, putVerified } = spyStore();
			const bytes = uniqueBytes();
			const url = await beginOk(fixture, "a/file.png", bytes, [
				await tokenOf(fixture, "a/AGENTS.md"),
			]);
			const nextEpoch = "f".repeat(32);
			fixture.storage.sql.exec(
				"UPDATE meta SET value = ? WHERE key = 'epoch'",
				nextEpoch,
			);
			const put = await putGranted(fixture, store, url, bytes);
			expect(put.status).toBe(409);
			expect(put.body).toMatchObject({ error: "epoch_mismatch" });
			expect(put.body).not.toHaveProperty("missing");
			expect(putVerified).not.toHaveBeenCalled();
			expect(isLive(fixture.storage, "a/file.png")).toBe(false);
		});
	});

	it("refuses when a new guide appears in a parent folder after issue", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const { store, putVerified } = spyStore();
			const bytes = uniqueBytes();
			const url = await beginOk(fixture, "a/file.png", bytes, [
				await tokenOf(fixture, "a/AGENTS.md"),
			]);
			await seed(fixture, "AGENTS.md", "new root rules");
			const put = await putGranted(fixture, store, url, bytes);
			expect(put).toMatchObject({
				status: 428,
				body: { error: "guide_required", missing: ["AGENTS.md"] },
			});
			expect(putVerified).not.toHaveBeenCalled();
			expect(isLive(fixture.storage, "a/file.png")).toBe(false);
		});
	});

	it("publishes after the guide is deleted, because an empty chain needs no record", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const { store } = spyStore();
			const bytes = uniqueBytes();
			const url = await beginOk(fixture, "a/file.png", bytes, [
				await tokenOf(fixture, "a/AGENTS.md"),
			]);
			await restDelete(fixture, "a/AGENTS.md");
			expect((await putGranted(fixture, store, url, bytes)).status).toBe(201);
			expect(isLive(fixture.storage, "a/file.png")).toBe(true);
		});
	});

	it("refuses at publication when the guide changes during the R2 put", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const { store, putVerified, original } = spyStore();
			putVerified.mockImplementation(async (...args) => {
				const evidence = await original(...args);
				await restUpdate(fixture, "a/AGENTS.md", "changed during put");
				return evidence;
			});
			const bytes = uniqueBytes();
			const url = await beginOk(fixture, "a/file.png", bytes, [
				await tokenOf(fixture, "a/AGENTS.md"),
			]);
			const put = await putGranted(fixture, store, url, bytes);
			expect(put).toMatchObject({
				status: 428,
				body: { error: "guide_required", missing: ["a/AGENTS.md"] },
			});
			expect(putVerified).toHaveBeenCalledTimes(1);
			expect(isLive(fixture.storage, "a/file.png")).toBe(false);
		});
	});

	it("replays a committed upload after a guide change", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const { store, putVerified } = spyStore();
			const bytes = uniqueBytes();
			const url = await beginOk(fixture, "a/file.png", bytes, [
				await tokenOf(fixture, "a/AGENTS.md"),
			]);
			const first = await putGranted(fixture, store, url, bytes);
			expect(first.status).toBe(201);
			await restUpdate(fixture, "a/AGENTS.md", "changed rules");
			const replay = await putGranted(fixture, store, url, bytes);
			expect(replay).toEqual(first);
			expect(putVerified).toHaveBeenCalledTimes(1);
		});
	});

	it("publishes without a gate while the feature is off", async () => {
		await withGateVault(undefined, async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const { store } = spyStore();
			const bytes = uniqueBytes();
			const url = await beginOk(fixture, "a/file.png", bytes);
			await restUpdate(fixture, "a/AGENTS.md", "changed rules");
			expect((await putGranted(fixture, store, url, bytes)).status).toBe(201);
		});
	});

	it("reads a legacy NULL record set as empty: a guarded path fails, an empty chain publishes", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const { store, putVerified } = spyStore();
			const guarded = uniqueBytes();
			const guardedUrl = await beginOk(fixture, "a/file.png", guarded, [
				await tokenOf(fixture, "a/AGENTS.md"),
			]);
			await setStoredRecords(fixture.storage, guardedUrl, null);
			expect(
				await putGranted(fixture, store, guardedUrl, guarded),
			).toMatchObject({
				status: 428,
				body: { error: "guide_required", missing: ["a/AGENTS.md"] },
			});
			expect(putVerified).not.toHaveBeenCalled();
			const open = uniqueBytes();
			const openUrl = await beginOk(fixture, "b/file.png", open);
			await setStoredRecords(fixture.storage, openUrl, null);
			expect((await putGranted(fixture, store, openUrl, open)).status).toBe(
				201,
			);
		});
	});

	it.each([
		["malformed JSON", "{"],
		["a non-array value", '{"epoch":"x"}'],
		["a record with an extra field", null],
	] as const)(
		"fails closed on %s in the stored record set",
		async (_label, raw) => {
			await withGateVault("AGENTS.md", async (fixture) => {
				await seed(fixture, "a/AGENTS.md", "folder rules");
				const { store, putVerified } = spyStore();
				const bytes = uniqueBytes();
				const url = await beginOk(fixture, "a/file.png", bytes, [
					await tokenOf(fixture, "a/AGENTS.md"),
				]);
				const stored = JSON.parse(
					String(await storedRecords(fixture.storage, url)),
				);
				await setStoredRecords(
					fixture.storage,
					url,
					raw ??
						JSON.stringify(
							stored.map((record: object) => ({ ...record, extra: 1 })),
						),
				);
				expect(await putGranted(fixture, store, url, bytes)).toMatchObject({
					status: 428,
					body: { error: "guide_required" },
				});
				expect(putVerified).not.toHaveBeenCalled();
			});
		},
	);

	it("fails with guide_config_invalid when the configuration becomes invalid", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			const { store } = spyStore();
			const bytes = uniqueBytes();
			const url = await beginOk(fixture, "b/file.png", bytes);
			Reflect.set(fixture.vault, "folderGuides", { kind: "invalid" });
			expect(await putGranted(fixture, store, url, bytes)).toMatchObject({
				status: 503,
				body: { error: "guide_config_invalid" },
			});
		});
	});
});

describe("upload_attachment preflight gate", () => {
	it("deletes only the exact claim of a keyed preflight refusal before settlement", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const { store, putVerified } = spyStore();
			const key = crypto.randomUUID();
			const other = crypto.randomUUID();
			const held = await fixture.mcp.beginMutation(
				CALLER,
				{
					op: "put",
					paths: ["b/other.png"],
					precondition: { kind: "absent" },
					epoch: EPOCH,
				},
				other,
			);
			if (!held.ok) throw new Error(held.failure.kind);
			const refused = await uploadMcpAttachment(
				fixture.mcp,
				store,
				CALLER,
				{
					path: "a/keyed.png",
					epoch: EPOCH,
					content_base64: btoa(`keyed ${crypto.randomUUID()}`),
					idempotency_key: key,
				},
				DONE,
				new AbortController().signal,
			);
			expect(refused).toMatchObject({
				ok: false,
				failure: { kind: "guide_required", missing: ["a/AGENTS.md"] },
			});
			expect(putVerified).not.toHaveBeenCalled();
			expect(claimCount(fixture.storage, key)).toBe(0);
			expect(claimCount(fixture.storage, other)).toBe(1);
			expect(unsettledAdmissions(fixture.storage)).toBe(2);
			await settle(refused);
			await fixture.mcp.finishAdmission(
				CALLER,
				held.lease.admission_id,
				"settled",
			);
		});
	});

	it("refuses before the R2 put without a valid token and stores bytes with one", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const { store, putVerified } = spyStore();
			const input = {
				path: "a/inline.png",
				epoch: EPOCH,
				content_base64: btoa(`inline ${crypto.randomUUID()}`),
			};
			const refused = await settle(
				await uploadMcpAttachment(
					fixture.mcp,
					store,
					CALLER,
					input,
					DONE,
					new AbortController().signal,
				),
			);
			expect(refused).toMatchObject({
				ok: false,
				failure: { kind: "guide_required", missing: ["a/AGENTS.md"] },
			});
			expect(putVerified).not.toHaveBeenCalled();
			const committed = await settle(
				await uploadMcpAttachment(
					fixture.mcp,
					store,
					CALLER,
					{
						...input,
						guide_tokens: [await tokenOf(fixture, "a/AGENTS.md")],
					},
					DONE,
					new AbortController().signal,
				),
			);
			expect(committed.ok ? "committed" : committed.failure).toBe("committed");
			expect(putVerified).toHaveBeenCalledTimes(1);
		});
	});
});

describe("plugin route", () => {
	it("accepts a /v1 blob PUT into a guarded folder with the feature on", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const worker = workerOver(fixture);
			const bytes = uniqueBytes();
			const put = await worker.fetch(
				new Request("https://gate.invalid/v1/files/a/plugin.png", {
					method: "PUT",
					headers: {
						"if-none-match": "*",
						"x-vault-epoch": EPOCH,
						"x-content-sha256": await digestHex(bytes),
						"x-content-size": String(bytes.byteLength),
					},
					body: bytes,
				}),
				env,
			);
			expect(put.status).toBe(201);
			expect(isLive(fixture.storage, "a/plugin.png")).toBe(true);
		});
	});
});

describe("begin_attachment_upload over MCP", () => {
	it("returns the guide refusal as a tool error and issues with guide_tokens", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const worker = workerOver(fixture);
			const bytes = uniqueBytes();
			const args = {
				path: "a/file.png",
				epoch: EPOCH,
				sha256: await digestHex(bytes),
				size: bytes.byteLength,
			};
			const refused = await callTool(worker, "begin_attachment_upload", args);
			expect(refused.isError).toBe(true);
			expect(refused.structuredContent).toMatchObject({
				epoch: EPOCH,
				code: "guide_required",
				missing: ["a/AGENTS.md"],
			});
			const issued = await callTool(worker, "begin_attachment_upload", {
				...args,
				guide_tokens: [await tokenOf(fixture, "a/AGENTS.md")],
			});
			expect(issued.isError).toBeFalsy();
			const grant = McpBeginAttachmentUploadResultSchema.parse(
				issued.structuredContent,
			);
			const { store } = spyStore();
			expect(
				(await putGranted(fixture, store, grant.upload_url, bytes)).status,
			).toBe(201);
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

/** Send one stateless MCP tool call through `worker`, with the public origin set, and decode it. */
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
		new Request(`${ORIGIN}/mcp`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				"content-length": String(new TextEncoder().encode(body).byteLength),
			},
			body,
		}),
		{ ...env, SERVICE_ORIGIN: ORIGIN },
	);
	const message: unknown = await response.json();
	if (!isJSONRPCResultResponse(message) || !isCallToolResult(message.result))
		throw new Error(`Expected tool result: ${JSON.stringify(message)}`);
	return message.result;
}

describe("guide gate trust paths", () => {
	it.each([
		["tokens", "mcp", "guide_required"],
		["tokens", "rest", undefined],
		["upload_grant", "rest", "guide_required"],
		["upload_grant", "mcp", undefined],
	] as const)(
		"a %s gate on the %s route gives %s",
		async (source: GuideGateSource, route, expected) => {
			await withGateVault("AGENTS.md", async (fixture) => {
				await seed(fixture, "a/AGENTS.md", "folder rules");
				const coordinator = Reflect.get(
					fixture.vault,
					"mutationCoordinator",
				) as SqliteMutationCoordinator;
				const gate: GuideWriteGate = {
					kind: "on",
					source,
					config: { kind: "on", name: "AGENTS.md", nameKey: "agents.md" },
					verified: new Set(),
				};
				const result = drizzle(fixture.storage, {
					schema: vaultSchema,
				}).transaction((tx) =>
					coordinator.guideGateInTransaction(
						tx,
						CALLER,
						"ticket",
						route,
						undefined,
						gate,
						"a/file.png",
					),
				);
				expect(result?.ok === false ? result.failure.kind : undefined).toBe(
					expected,
				);
			});
		},
	);

	it("drops the upload grant on an MCP gateway and guide tokens on a REST gateway", async () => {
		const calls: Array<[string, unknown[]]> = [];
		/** Record each RPC name and its arguments. */
		const record =
			(name: string) =>
			async (...args: unknown[]) => {
				calls.push([name, args]);
				return { ok: false, failure: { kind: "invalid_request" } };
			};
		const stub = {
			authorizeBlob: record("authorizeBlob"),
			commitBlob: record("commitBlob"),
			issueTransferGrant: record("issueTransferGrant"),
		} as unknown as DurableObjectStub<Vault>;
		const intent = {
			op: "put" as const,
			paths: ["a/file.png"],
			precondition: { kind: "absent" as const },
			epoch: EPOCH,
			payload_hash: "a".repeat(64),
			size: 1,
		};
		const request = {
			kind: "upload" as const,
			token_hash: "b".repeat(64),
			path: "a/file.png",
			epoch: EPOCH,
			hash: "a".repeat(64),
			size: 1,
		};
		for (const route of ["mcp", "rest"] as const) {
			const gateway = bindVaultRoute(stub, route);
			await gateway.authorizeBlob(CALLER, intent, "adm", "key", ["t"], "hash");
			await gateway.commitBlob(CALLER, intent, "tic", "key", ["t"], "hash");
			await gateway.issueTransferGrant(CALLER, request, ["t"]);
		}
		expect(calls).toEqual([
			["authorizeBlob", [CALLER, intent, "adm", "mcp", "key", ["t"]]],
			["commitBlob", [CALLER, intent, "tic", "mcp", "key", ["t"]]],
			["issueTransferGrant", [CALLER, request, "mcp", ["t"]]],
			[
				"authorizeBlob",
				[CALLER, intent, "adm", "rest", "key", undefined, "hash"],
			],
			["commitBlob", [CALLER, intent, "tic", "rest", "key", undefined, "hash"]],
			["issueTransferGrant", [CALLER, request, "rest"]],
		]);
	});

	it("returns no guide records for another client's token hash", async () => {
		await withGateVault("AGENTS.md", async (fixture) => {
			await seed(fixture, "a/AGENTS.md", "folder rules");
			const url = await beginOk(fixture, "a/file.png", uniqueBytes(), [
				await tokenOf(fixture, "a/AGENTS.md"),
			]);
			const hash = await transferTokenHash(url.slice(url.lastIndexOf("/") + 1));
			const grants = Reflect.get(
				fixture.vault,
				"transferGrants",
			) as SqliteTransferGrants;
			expect(grants.guideRecords(hash, CALLER.client_id)).toEqual([
				{
					epoch: EPOCH,
					path: "a/AGENTS.md",
					rev: revOf(fixture.storage, "a/AGENTS.md"),
				},
			]);
			expect(grants.guideRecords(hash, "another-client")).toEqual([]);
		});
	});
});
