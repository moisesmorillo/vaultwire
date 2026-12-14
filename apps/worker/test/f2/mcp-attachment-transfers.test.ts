import { env, runInDurableObject } from "cloudflare:test";
import {
	type AuthorizationContext,
	McpBeginAttachmentUploadResultSchema,
	McpReadAttachmentResultSchema,
	McpReadAttachmentUrlResultSchema,
	McpUploadAttachmentResultSchema,
} from "@vaultwire/protocol";
import productionWorker from "@worker/index";
import { Vault } from "@worker/infrastructure/durable-object/vault";
import { bindVaultRoute } from "@worker/infrastructure/durable-object/vault-gateway";
import { R2BlobStore } from "@worker/infrastructure/r2/blobs";
import { issueToken } from "@worker/test-fixtures/f2-mcp";
import {
	callTool,
	currentEpoch,
	toolFailure,
	toolResult,
} from "@worker/test-fixtures/f2-mcp-tools";
import { handleMcpHttp } from "@worker/transport/mcp-http";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Largest decoded attachment that one inline MCP upload or read carries, in bytes. */
const INLINE_LIMIT = 1_000_000;

/** Return the lowercase hexadecimal SHA-256 digest of test bytes. */
async function digestHex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

/** Build deterministic synthetic bytes. `seed` changes every byte for a different body. */
function syntheticBytes(size: number, seed = 0): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(size);
	for (let index = 0; index < size; index += 1)
		bytes[index] = (index + seed) % 251;
	return bytes;
}

/** Encode test bytes as standard padded base64 in bounded chunks. */
function toBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let index = 0; index < bytes.byteLength; index += 0x8000)
		binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
	return btoa(binary);
}

/** Decode standard base64 test output into bytes. */
function fromBase64(value: string): Uint8Array {
	return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

/** Send one request through the production Worker in this isolate, so spies see storage calls. */
async function production(url: string, init: RequestInit = {}) {
	const response = await productionWorker.fetch(new Request(url, init), env);
	const bytes = new Uint8Array(await response.arrayBuffer());
	return { status: response.status, headers: response.headers, bytes };
}

/** Parse one JSON response body captured by `production`. */
function json(result: { bytes: Uint8Array }): Record<string, unknown> {
	return JSON.parse(new TextDecoder().decode(result.bytes));
}

/** PUT the bytes to an upload URL with the headers that `begin_attachment_upload` returned. */
function putUpload(
	grant: { upload_url: string; headers: Record<string, string> },
	bytes: Uint8Array<ArrayBuffer>,
	headers: Record<string, string> = grant.headers,
) {
	return production(grant.upload_url, {
		method: "PUT",
		headers: { ...headers, "content-length": String(bytes.byteLength) },
		body: bytes,
	});
}

/** Run `begin_attachment_upload` and parse its successful result. */
async function beginUpload(
	token: string,
	args: { path: string; epoch: string; sha256: string; size: number },
) {
	const result = await toolResult(
		await callTool(token, "begin_attachment_upload", args),
	);
	expect(result.isError, JSON.stringify(result)).not.toBe(true);
	return McpBeginAttachmentUploadResultSchema.parse(result.structuredContent);
}

/** Issue an upload grant for synthetic bytes at a fresh path and return both. */
async function grantFor(token: string, epoch: string, size = 2_048, name = "") {
	const path = `Agents/Transfers/${crypto.randomUUID()}/${name || "file.bin"}`;
	const bytes = syntheticBytes(size);
	const grant = await beginUpload(token, {
		path,
		epoch,
		sha256: await digestHex(bytes),
		size,
	});
	return { path, bytes, grant };
}

/** Run `read_attachment` with `mode: "url"` and parse its successful result. */
async function downloadUrl(token: string, path: string, etag?: string) {
	const result = await toolResult(
		await callTool(token, "read_attachment", {
			path,
			mode: "url",
			...(etag === undefined ? {} : { etag }),
		}),
	);
	expect(result.isError, JSON.stringify(result)).not.toBe(true);
	expect(result.content).toEqual([
		{ type: "text", text: JSON.stringify(result.structuredContent) },
	]);
	return McpReadAttachmentUrlResultSchema.parse(result.structuredContent);
}

/** Return the configured production Vault object stub. */
function vault() {
	const name = env.VAULT_OBJECT_NAME;
	if (name === undefined) throw new Error("VAULT_OBJECT_NAME is not set");
	return env.VAULTS.get(env.VAULTS.idFromName(name));
}

/** Expire every grant whose URL holds `token`, by its stored hash, in Durable Object storage. */
async function expireGrant(url: string) {
	const token = url.slice(url.lastIndexOf("/") + 1);
	const tokenHash = await digestHex(new TextEncoder().encode(token));
	await runInDurableObject(vault(), (_instance, state) => {
		state.storage.sql.exec(
			"UPDATE transfer_grants SET expires_at = 1 WHERE token_hash = ?",
			tokenHash,
		);
	});
}

/** Call one tool through a direct handler with a fixed identity and the real Durable Object. */
async function directCall(
	context: AuthorizationContext,
	name: string,
	args: object,
) {
	const response = await handleMcpHttp(
		new Request("https://service.test/mcp", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name, arguments: args },
			}),
		}),
		env,
		async () => context,
		() => bindVaultRoute(vault(), "mcp"),
		() => new R2BlobStore(env.R2_BUCKET),
	);
	return new Response(await response.text(), {
		status: response.status,
		headers: response.headers,
	});
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("attachment transfer URLs", () => {
	it("uploads through a signed URL and reads back inline and by a download URL", async () => {
		const { token, restToken } = await issueToken();
		const epoch = await currentEpoch(token);
		const { path, bytes, grant } = await grantFor(
			token,
			epoch,
			2_048,
			"scan é (1).pdf",
		);
		const sha256 = await digestHex(bytes);
		expect(grant).toMatchObject({
			epoch,
			method: "PUT",
			headers: { "X-Content-SHA256": sha256, "X-Content-Size": "2048" },
		});
		expect(grant.upload_url).toMatch(
			/^https:\/\/service\.test\/v1\/uploads\/[A-Za-z0-9_-]{43}$/,
		);
		expect(grant.expires_at).toBeGreaterThan(Date.now() + 9 * 60_000);
		expect(grant.expires_at).toBeLessThanOrEqual(Date.now() + 10 * 60_000);

		const uploaded = await putUpload(grant, bytes);
		expect(uploaded.status).toBe(201);
		const etag = uploaded.headers.get("etag");
		expect(json(uploaded)).toMatchObject({ etag });

		const inline = McpReadAttachmentResultSchema.parse(
			(
				await toolResult(
					await callTool(token, "read_attachment", { path, etag }),
				)
			).structuredContent,
		);
		expect(fromBase64(inline.content_base64)).toEqual(bytes);

		const link = await downloadUrl(token, path, etag ?? undefined);
		expect(link).toMatchObject({
			epoch,
			path,
			etag,
			size: 2_048,
			content_type: "application/pdf",
		});
		expect(link).not.toHaveProperty("content_base64");
		expect(link.download_url).toMatch(
			/^https:\/\/service\.test\/v1\/downloads\/[A-Za-z0-9_-]{43}$/,
		);
		const downloaded = await production(link.download_url);
		expect(downloaded.status).toBe(200);
		expect(downloaded.bytes).toEqual(bytes);
		expect(downloaded.headers.get("content-length")).toBe("2048");
		expect(downloaded.headers.get("etag")).toBe(etag);
		expect(downloaded.headers.get("content-type")).toBe("application/pdf");
		expect(downloaded.headers.get("cache-control")).toBe(
			"no-store, no-transform",
		);
		expect(downloaded.headers.get("content-disposition")).toBe(
			"attachment; filename*=UTF-8''scan%20%C3%A9%20%281%29.pdf",
		);
		expect(downloaded.headers.get("x-content-type-options")).toBe("nosniff");
		expect(downloaded.headers.get("content-security-policy")).toBe(
			"default-src 'none'; sandbox",
		);

		const again = await production(link.download_url);
		expect(again.status).toBe(404);
		expect(json(again)).toMatchObject({ error: "not_found" });

		const rest = await production(`https://service.test/v1/files/${path}`, {
			headers: { authorization: `Bearer ${restToken}` },
		});
		expect(rest.bytes).toEqual(bytes);
	});

	it("binds the rest admission route on both capability routes", async () => {
		const { token } = await issueToken();
		const epoch = await currentEpoch(token);
		const { path, bytes, grant } = await grantFor(token, epoch);
		/** Admission RPCs of the Vault and the argument index of their route. */
		const routed = {
			beginMutation: 2,
			authorizeBlob: 3,
			commitBlob: 3,
			authorize: 2,
			readBlobMetadata: 2,
		} as const;
		const spies = Object.keys(routed).map((method) =>
			vi.spyOn(Vault.prototype, method as keyof typeof routed),
		);
		/** Every route argument that the spied Vault RPCs received, as `method:route`. */
		const routes = () =>
			Object.entries(routed).flatMap(([method, position], index) =>
				(spies[index]?.mock.calls ?? []).map(
					(call) => `${method}:${String(call[position])}`,
				),
			);
		const uploaded = await putUpload(grant, bytes);
		expect(uploaded.status).toBe(201);
		expect(routes().sort()).toEqual([
			"authorizeBlob:rest",
			"beginMutation:rest",
			"commitBlob:rest",
		]);
		const etag = uploaded.headers.get("etag") ?? undefined;
		const link = await downloadUrl(token, path, etag);
		for (const spy of spies) spy.mockClear();
		const downloaded = await production(link.download_url);
		expect(downloaded.status).toBe(200);
		expect(routes().sort()).toEqual([
			"authorize:rest",
			"readBlobMetadata:rest",
		]);
	});

	it("moves a file above the inline limit in both directions", async () => {
		const { token } = await issueToken();
		const epoch = await currentEpoch(token);
		const { path, bytes, grant } = await grantFor(
			token,
			epoch,
			INLINE_LIMIT + 4_097,
		);
		expect((await putUpload(grant, bytes)).status).toBe(201);
		await toolFailure(
			await callTool(token, "read_attachment", { path }),
			epoch,
			"result_too_large",
		);
		const link = await downloadUrl(token, path);
		expect(link.size).toBe(INLINE_LIMIT + 4_097);
		const downloaded = await production(link.download_url);
		expect(downloaded.status).toBe(200);
		expect(downloaded.bytes).toEqual(bytes);
	}, 30_000);

	it("replays a completed upload and lets a failed body retry until success", async () => {
		const { token } = await issueToken();
		const epoch = await currentEpoch(token);
		const { path, bytes, grant } = await grantFor(token, epoch);
		const wrong = syntheticBytes(bytes.byteLength, 7);
		const mismatch = await putUpload(grant, wrong);
		expect(mismatch.status).toBe(422);
		expect(json(mismatch)).toMatchObject({ error: "blob_integrity_mismatch" });
		await toolFailure(
			await callTool(token, "read_attachment", { path }),
			epoch,
			"not_found",
		);
		const first = await putUpload(grant, bytes);
		expect(first.status).toBe(201);
		const put = vi.spyOn(R2BlobStore.prototype, "putVerified");
		const replay = await putUpload(grant, bytes);
		expect(replay.status).toBe(first.status);
		expect(replay.headers.get("etag")).toBe(first.headers.get("etag"));
		expect(json(replay)).toEqual(json(first));
		expect(put).not.toHaveBeenCalled();
	});

	it("refuses size and digest declarations that differ from the grant", async () => {
		const { token } = await issueToken();
		const epoch = await currentEpoch(token);
		const { path, bytes, grant } = await grantFor(token, epoch);
		const put = vi.spyOn(R2BlobStore.prototype, "putVerified");
		for (const headers of [
			{ ...grant.headers, "X-Content-SHA256": "0".repeat(64) },
			{ ...grant.headers, "X-Content-Size": "2047" },
		]) {
			const refused = await putUpload(grant, bytes, headers);
			expect(refused.status, JSON.stringify(headers)).toBe(400);
			expect(json(refused)).toMatchObject({ error: "invalid_request" });
		}
		const short = await production(grant.upload_url, {
			method: "PUT",
			headers: { "content-length": "2047" },
			body: bytes.subarray(0, 2_047),
		});
		expect(short.status).toBe(400);
		expect(put).not.toHaveBeenCalled();
		const plain = await production(grant.upload_url, {
			method: "PUT",
			headers: { "content-length": String(bytes.byteLength) },
			body: bytes,
		});
		expect(plain.status).toBe(201);
		const link = await downloadUrl(token, path);
		expect((await production(link.download_url)).bytes).toEqual(bytes);
	});

	it("answers expired, unknown, and malformed tokens with one not_found", async () => {
		const { token } = await issueToken();
		const epoch = await currentEpoch(token);
		const { path, bytes, grant } = await grantFor(token, epoch);
		await expireGrant(grant.upload_url);
		const expired = await putUpload(grant, bytes);
		expect(expired.status).toBe(404);
		const unknown = await putUpload(
			{
				...grant,
				upload_url: `https://service.test/v1/uploads/${"A".repeat(43)}`,
			},
			bytes,
		);
		const malformed = await putUpload(
			{ ...grant, upload_url: "https://service.test/v1/uploads/short" },
			bytes,
		);
		for (const refused of [expired, unknown, malformed]) {
			expect(refused.status).toBe(404);
			expect(json(refused)).toEqual(json(expired));
		}
		await toolFailure(
			await callTool(token, "read_attachment", { path }),
			epoch,
			"not_found",
		);

		const second = await grantFor(token, epoch);
		expect((await putUpload(second.grant, second.bytes)).status).toBe(201);
		const link = await downloadUrl(token, second.path);
		await expireGrant(link.download_url);
		const late = await production(link.download_url);
		expect(late.status).toBe(404);
		expect(json(late)).toEqual(json(expired));
	});

	it("refuses a revoked client before storage", async () => {
		const { token, clientId } = await issueToken();
		const epoch = await currentEpoch(token);
		const upload = await grantFor(token, epoch);
		const stored = await grantFor(token, epoch);
		expect((await putUpload(stored.grant, stored.bytes)).status).toBe(201);
		const link = await downloadUrl(token, stored.path);
		await vault().revokeClient("synthetic-owner", clientId);
		const put = vi.spyOn(R2BlobStore.prototype, "putVerified");
		const read = vi.spyOn(R2BlobStore.prototype, "read");
		const refusedUpload = await putUpload(upload.grant, upload.bytes);
		expect(refusedUpload.status).toBe(401);
		expect(json(refusedUpload)).toMatchObject({ error: "revoked" });
		const refusedDownload = await production(link.download_url);
		expect(refusedDownload.status).toBe(401);
		expect(json(refusedDownload)).toMatchObject({ error: "revoked" });
		expect(put).not.toHaveBeenCalled();
		expect(read).not.toHaveBeenCalled();
	});

	it("applies tool scopes, path class, size, and epoch checks at issue", async () => {
		const readOnly = await issueToken("vault:read");
		const refused = await callTool(readOnly.token, "begin_attachment_upload", {
			path: "Agents/Transfers/scope.bin",
			epoch: "0".repeat(32),
			sha256: "0".repeat(64),
			size: 1,
		});
		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({ error: "forbidden_scope" });
		const writeOnly = await directCall(
			{
				client_id: "transfer-agent",
				grant_id: `transfer-grant-${crypto.randomUUID()}`,
				scopes: ["vault:write"],
			},
			"read_attachment",
			{ path: "Agents/Transfers/scope.bin", mode: "url" },
		);
		expect(writeOnly.status).toBe(403);

		const { token } = await issueToken();
		const epoch = await currentEpoch(token);
		const base = {
			epoch,
			sha256: "a".repeat(64),
			size: 10,
		};
		for (const path of [
			"Agents/T/a.md",
			"Agents/T/b.canvas",
			"Agents/T/c.base",
		])
			await toolFailure(
				await callTool(token, "begin_attachment_upload", { ...base, path }),
				epoch,
				"invalid_request",
			);
		for (const bad of [
			{ size: 0 },
			{ size: 1.5 },
			{ sha256: "A".repeat(64) },
			{ extra: true },
		])
			await toolFailure(
				await callTool(token, "begin_attachment_upload", {
					...base,
					path: "Agents/T/bad.bin",
					...bad,
				}),
				epoch,
				"invalid_request",
			);
		await toolFailure(
			await callTool(token, "begin_attachment_upload", {
				...base,
				path: "Agents/T/huge.bin",
				size: 25_000_001,
			}),
			epoch,
			"blob_too_large",
		);
		await toolFailure(
			await callTool(token, "begin_attachment_upload", {
				...base,
				path: "Agents/T/stale.bin",
				epoch: "0000000000000000000000000000000a",
			}),
			epoch,
			"epoch_mismatch",
		);
	});

	it("keeps create-only semantics at issue and at commit", async () => {
		const { token } = await issueToken();
		const epoch = await currentEpoch(token);
		const { path, bytes, grant } = await grantFor(token, epoch);
		const winner = syntheticBytes(64, 3);
		const created = McpUploadAttachmentResultSchema.parse(
			(
				await toolResult(
					await callTool(token, "upload_attachment", {
						path,
						epoch,
						content_base64: toBase64(winner),
					}),
				)
			).structuredContent,
		);
		const late = await putUpload(grant, bytes);
		expect(late.status).toBe(409);
		expect(json(late)).toMatchObject({ error: "path_occupied" });
		const current = McpReadAttachmentResultSchema.parse(
			(await toolResult(await callTool(token, "read_attachment", { path })))
				.structuredContent,
		);
		expect(current.etag).toBe(created.etag);
		expect(fromBase64(current.content_base64)).toEqual(winner);

		const occupied = await toolFailure(
			await callTool(token, "begin_attachment_upload", {
				path,
				epoch,
				sha256: await digestHex(bytes),
				size: bytes.byteLength,
			}),
			epoch,
			"path_occupied",
		);
		expect(occupied.etag).toBe(created.etag);
	});

	it("serves a download URL to only one of two concurrent requests", async () => {
		const { token } = await issueToken();
		const epoch = await currentEpoch(token);
		const { path, bytes, grant } = await grantFor(token, epoch);
		expect((await putUpload(grant, bytes)).status).toBe(201);
		const link = await downloadUrl(token, path);
		const results = await Promise.all([
			production(link.download_url),
			production(link.download_url),
		]);
		expect(results.map((result) => result.status).sort()).toEqual([200, 404]);
		const served = results.find((result) => result.status === 200);
		expect(served?.bytes).toEqual(bytes);
	});

	it("refuses a download grant for a note path at the Vault authority", async () => {
		const refused = await vault().issueTransferGrant(
			{
				client_id: "transfer-agent",
				grant_id: `transfer-grant-${crypto.randomUUID()}`,
				scopes: ["vault:read"],
			},
			{
				kind: "download",
				token_hash: "f".repeat(64),
				path: "Agents/Transfers/note.md",
				etag: `"${"0".repeat(32)}.1"`,
				hash: "a".repeat(64),
				size: 1,
			},
			"mcp",
		);
		expect(refused).toEqual({
			ok: false,
			failure: { kind: "invalid_request" },
		});
	});

	it("refuses a download URL after the file changes", async () => {
		const { token, restToken } = await issueToken(
			"vault:read vault:write vault:delete",
		);
		const epoch = await currentEpoch(token);
		const changed = await grantFor(token, epoch);
		const first = await putUpload(changed.grant, changed.bytes);
		const firstTag = first.headers.get("etag") ?? "";
		const link = await downloadUrl(token, changed.path);
		const next = syntheticBytes(99, 5);
		const replaced = await production(
			`https://service.test/v1/files/${changed.path}`,
			{
				method: "PUT",
				headers: {
					authorization: `Bearer ${restToken}`,
					"If-Match": firstTag,
					"X-Vault-Epoch": epoch,
					"X-Content-SHA256": await digestHex(next),
					"X-Content-Size": "99",
				},
				body: next,
			},
		);
		expect(replaced.status).toBe(200);
		const stale = await production(link.download_url);
		expect(stale.status).toBe(412);
		expect(json(stale)).toMatchObject({
			error: "precondition_failed",
			etag: replaced.headers.get("etag"),
		});

		const deleted = await grantFor(token, epoch);
		const stored = await putUpload(deleted.grant, deleted.bytes);
		const deletedLink = await downloadUrl(token, deleted.path);
		const removed = await production(
			`https://service.test/v1/files/${deleted.path}`,
			{
				method: "DELETE",
				headers: {
					authorization: `Bearer ${restToken}`,
					"If-Match": stored.headers.get("etag") ?? "",
				},
			},
		);
		expect(removed.status).toBe(200);
		const gone = await production(deletedLink.download_url);
		expect(gone.status).toBe(404);
		expect(json(gone)).toMatchObject({ error: "not_found" });
	});

	it("caps open grants per client", async () => {
		const { token } = await issueToken();
		const epoch = await currentEpoch(token);
		const root = `Agents/Transfers/${crypto.randomUUID()}`;
		const args = { epoch, sha256: "b".repeat(64), size: 5 };
		for (let index = 0; index < 16; index += 1)
			await beginUpload(token, { ...args, path: `${root}/${index}.bin` });
		const limited = await toolFailure(
			await callTool(token, "begin_attachment_upload", {
				...args,
				path: `${root}/over.bin`,
			}),
			epoch,
			"admission_limited",
		);
		expect(limited.code).toBe("admission_limited");
		const other = await issueToken();
		await beginUpload(other.token, { ...args, path: `${root}/other.bin` });
	});

	it("serves only the allowed method on each capability route", async () => {
		const { token } = await issueToken();
		const epoch = await currentEpoch(token);
		const { grant } = await grantFor(token, epoch);
		for (const method of ["GET", "POST", "DELETE", "HEAD"]) {
			const response = await production(grant.upload_url, { method });
			expect(response.status, method).toBe(405);
			expect(response.headers.get("allow")).toBe("PUT");
		}
		const download = `https://service.test/v1/downloads/${"B".repeat(43)}`;
		for (const method of ["PUT", "POST", "DELETE"]) {
			const response = await production(download, { method });
			expect(response.status, method).toBe(405);
			expect(response.headers.get("allow")).toBe("GET");
		}
	});

	it("keeps bearer authentication on every other /v1 route", async () => {
		for (const url of [
			"https://service.test/v1/files/Agents/a.bin",
			"https://service.test/v1/vault",
			"https://service.test/v1/uploads",
			"https://service.test/v1/downloads",
			"https://service.test/v1/uploadsx/abc",
		]) {
			const response = await production(url);
			expect(response.status, url).toBe(401);
		}
	});

	it("binds the upload to the issuing grant, not to a presented bearer or context header", async () => {
		const { token, clientId } = await issueToken();
		const other = await issueToken();
		const epoch = await currentEpoch(token);
		const { path, bytes, grant } = await grantFor(token, epoch);
		const info = vi.spyOn(console, "info");
		const log = vi.spyOn(console, "log");
		const error = vi.spyOn(console, "error");
		const uploaded = await putUpload(grant, bytes, {
			...grant.headers,
			authorization: `Bearer ${other.restToken}`,
			"X-OAB-Verified-Authorization": JSON.stringify({
				client_id: other.clientId,
				grant_id: "forged",
				scopes: ["vault:read", "vault:write", "vault:delete"],
			}),
		});
		expect(uploaded.status).toBe(201);
		const origins = await runInDurableObject(vault(), (_instance, state) => ({
			file: state.storage.sql
				.exec("SELECT origin FROM files WHERE path = ?", path)
				.toArray(),
			revisions: state.storage.sql
				.exec("SELECT origin FROM revisions WHERE path = ?", path)
				.toArray(),
		}));
		expect(clientId).not.toBe(other.clientId);
		expect(origins).toEqual({
			file: [{ origin: clientId }],
			revisions: [{ origin: clientId }],
		});
		const secret = grant.upload_url.slice(
			grant.upload_url.lastIndexOf("/") + 1,
		);
		for (const spy of [info, log, error])
			for (const call of spy.mock.calls)
				expect(JSON.stringify(call)).not.toContain(secret);
		const stored = await runInDurableObject(vault(), (_instance, state) =>
			state.storage.sql
				.exec("SELECT token_hash FROM transfer_grants WHERE path = ?", path)
				.toArray(),
		);
		expect(JSON.stringify(stored)).not.toContain(secret);
	});
});
