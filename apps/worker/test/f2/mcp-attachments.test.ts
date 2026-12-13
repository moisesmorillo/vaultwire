import { env, SELF } from "cloudflare:test";
import {
	type AuthorizationContext,
	McpListAttachmentsResultSchema,
	McpReadAttachmentResultSchema,
	McpUploadAttachmentResultSchema,
} from "@vaultwire/protocol";
import { bindVaultRoute } from "@worker/infrastructure/durable-object/vault-gateway";
import { R2BlobStore } from "@worker/infrastructure/r2/blobs";
import { issueToken, postMcp } from "@worker/test-fixtures/f2-mcp";
import {
	callTool,
	currentEpoch,
	localCallTool,
	mutationReceipt,
	toolFailure,
	toolResult,
} from "@worker/test-fixtures/f2-mcp-tools";
import { handleMcpHttp } from "@worker/transport/mcp-http";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Largest decoded attachment that one MCP upload or read carries, in bytes. */
const ATTACHMENT_LIMIT = 1_000_000;

/** Return the lowercase hexadecimal SHA-256 digest of test bytes. */
async function digestHex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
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

/** Build deterministic synthetic bytes that start with an optional signature. */
function syntheticBytes(
	size: number,
	signature: number[] = [],
): Uint8Array<ArrayBuffer> {
	const bytes = new Uint8Array(size);
	for (let index = 0; index < size; index += 1) bytes[index] = index % 251;
	bytes.set(signature.slice(0, size));
	return bytes;
}

/** PNG file signature, so the synthetic image bytes look like a PNG file. */
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Publish one blob through the REST sync route, outside the MCP tools under test. */
async function restPutBlob(
	restToken: string,
	epoch: string,
	path: string,
	bytes: Uint8Array<ArrayBuffer>,
): Promise<string> {
	const response = await SELF.fetch(`https://service.test/v1/files/${path}`, {
		method: "PUT",
		headers: {
			authorization: `Bearer ${restToken}`,
			"If-None-Match": "*",
			"X-Vault-Epoch": epoch,
			"X-Content-SHA256": await digestHex(bytes),
			"X-Content-Size": String(bytes.byteLength),
		},
		body: bytes,
	});
	expect(response.status, path).toBe(201);
	const etag = response.headers.get("etag");
	await response.text();
	if (etag === null) throw new Error("Expected blob ETag");
	return etag;
}

/** Tombstone one file through the REST sync route at its exact ETag. */
async function restDelete(restToken: string, path: string, etag: string) {
	const response = await SELF.fetch(`https://service.test/v1/files/${path}`, {
		method: "DELETE",
		headers: { authorization: `Bearer ${restToken}`, "If-Match": etag },
	});
	expect(response.status, path).toBe(200);
	const tombstone = response.headers.get("etag");
	await response.text();
	if (tombstone === null) throw new Error("Expected tombstone ETag");
	return tombstone;
}

/** Read one current blob through the REST sync route as raw bytes. */
async function restGetBytes(restToken: string, path: string) {
	const response = await SELF.fetch(`https://service.test/v1/files/${path}`, {
		headers: { authorization: `Bearer ${restToken}` },
	});
	expect(response.status, path).toBe(200);
	return new Uint8Array(await response.arrayBuffer());
}

/** Call one tool through a direct handler with a fixed identity and the real Durable Object. */
async function directCall(
	scopes: AuthorizationContext["scopes"],
	name: string,
	args: object,
): Promise<Response> {
	const stub = env.VAULTS.get(env.VAULTS.idFromName(env.VAULT_OBJECT_NAME!));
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
		async () => ({ client_id: "scope-agent", grant_id: "scope-grant", scopes }),
		() => bindVaultRoute(stub, "mcp"),
		() => new R2BlobStore(env.R2_BUCKET),
	);
	const text = await response.text();
	return new Response(text, {
		status: response.status,
		headers: response.headers,
	});
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("MCP attachment tools", () => {
	it("lists live attachments only, with prefix, glob, and URL policy", async () => {
		const { token, restToken } = await issueToken(
			"vault:read vault:write vault:delete",
		);
		const epoch = await currentEpoch(token);
		const root = `Agents/Attachments/${crypto.randomUUID()}`;
		const pdf = syntheticBytes(300);
		const png = syntheticBytes(120, PNG_SIGNATURE);
		const pdfTag = await restPutBlob(restToken, epoch, `${root}/a.pdf`, pdf);
		const pngTag = await restPutBlob(
			restToken,
			epoch,
			`${root}/img/p.png`,
			png,
		);
		await restPutBlob(restToken, epoch, `${root}/data.bin`, syntheticBytes(5));
		const goneTag = await restPutBlob(
			restToken,
			epoch,
			`${root}/gone.pdf`,
			syntheticBytes(7),
		);
		await restDelete(restToken, `${root}/gone.pdf`, goneTag);
		for (const [path, content] of [
			[`${root}/note.md`, "x"],
			[`${root}/board.canvas`, "{}"],
			[`${root}/view.base`, "views: []\n"],
		] as const)
			await mutationReceipt(
				await callTool(
					token,
					path.endsWith(".base") ? "create_base" : "create_note",
					{ path, content, epoch },
				),
			);

		const listed = McpListAttachmentsResultSchema.parse(
			(
				await toolResult(
					await callTool(token, "list_attachments", {
						prefix: `${root}/`,
						include_url: false,
					}),
				)
			).structuredContent,
		);
		expect(listed.epoch).toBe(epoch);
		expect(
			[...listed.entries].sort((a, b) => a.path.localeCompare(b.path)),
		).toEqual([
			{
				path: `${root}/a.pdf`,
				size: 300,
				content_type: "application/pdf",
				etag: pdfTag,
			},
			{
				path: `${root}/data.bin`,
				size: 5,
				content_type: "application/octet-stream",
				etag: expect.any(String),
			},
			{
				path: `${root}/img/p.png`,
				size: 120,
				content_type: "image/png",
				etag: pngTag,
			},
		]);

		const globbed = McpListAttachmentsResultSchema.parse(
			(
				await toolResult(
					await callTool(token, "list_attachments", {
						glob: `${root}/**/*.png`,
					}),
				)
			).structuredContent,
		);
		expect(globbed.entries).toEqual([
			{
				path: `${root}/img/p.png`,
				size: 120,
				content_type: "image/png",
				etag: pngTag,
				url: `https://service.test/open#file=${encodeURIComponent(`${root}/img/p.png`)}`,
			},
		]);
		const invalidGlob = await toolResult(
			await callTool(token, "list_attachments", { glob: "" }),
		);
		expect(invalidGlob.isError).toBe(true);
		expect(invalidGlob.structuredContent).toMatchObject({
			code: "invalid_request",
		});
	});

	it("uploads exact bytes and reads them back with an image content item", async () => {
		const { token, restToken } = await issueToken();
		const epoch = await currentEpoch(token);
		const root = `Agents/Attachments/${crypto.randomUUID()}`;
		const imagePath = `${root}/photo.png`;
		const image = syntheticBytes(4_096, PNG_SIGNATURE);
		const hash = await digestHex(image);
		const response = await callTool(token, "upload_attachment", {
			path: imagePath,
			epoch,
			content_base64: toBase64(image),
			sha256: hash,
		});
		expect(response.status).toBe(200);
		const uploaded = await toolResult(response);
		expect(uploaded.isError).not.toBe(true);
		const receipt = McpUploadAttachmentResultSchema.parse(
			uploaded.structuredContent,
		);
		expect(receipt).toMatchObject({ epoch, size: image.byteLength, hash });
		expect(uploaded.content).toEqual([
			{ type: "text", text: JSON.stringify(uploaded.structuredContent) },
		]);
		expect(await restGetBytes(restToken, imagePath)).toEqual(image);

		const read = await toolResult(
			await callTool(token, "read_attachment", { path: imagePath }),
		);
		expect(read.isError).not.toBe(true);
		const body = McpReadAttachmentResultSchema.parse(read.structuredContent);
		expect(body).toMatchObject({
			epoch,
			path: imagePath,
			etag: receipt.etag,
			size: image.byteLength,
			content_type: "image/png",
			url: `https://service.test/open#file=${encodeURIComponent(imagePath)}`,
		});
		expect(fromBase64(body.content_base64)).toEqual(image);
		expect(read.content).toEqual([
			{ type: "image", data: body.content_base64, mimeType: "image/png" },
		]);

		const pinned = await toolResult(
			await callTool(token, "read_attachment", {
				path: imagePath,
				etag: receipt.etag,
				include_url: false,
			}),
		);
		expect(pinned.structuredContent).not.toHaveProperty("url");

		const pdfPath = `${root}/doc.pdf`;
		const pdf = syntheticBytes(10);
		await mutationReceiptWithBlob(token, pdfPath, epoch, pdf);
		const pdfRead = await toolResult(
			await callTool(token, "read_attachment", { path: pdfPath }),
		);
		const pdfBody = McpReadAttachmentResultSchema.parse(
			pdfRead.structuredContent,
		);
		expect(pdfBody.content_type).toBe("application/pdf");
		expect(fromBase64(pdfBody.content_base64)).toEqual(pdf);
		expect(pdfRead.content).toEqual([]);

		const empty = await mutationReceiptWithBlob(
			token,
			`${root}/empty.bin`,
			epoch,
			new Uint8Array(),
		);
		expect(empty.size).toBe(0);
		const emptyRead = McpReadAttachmentResultSchema.parse(
			(
				await toolResult(
					await callTool(token, "read_attachment", {
						path: `${root}/empty.bin`,
					}),
				)
			).structuredContent,
		);
		expect(emptyRead).toMatchObject({
			etag: empty.etag,
			size: 0,
			content_base64: "",
		});
	});

	it("keeps create-only, epoch, and tombstone semantics of create_note", async () => {
		const { token, restToken } = await issueToken(
			"vault:read vault:write vault:delete",
		);
		const epoch = await currentEpoch(token);
		const path = `Agents/Attachments/${crypto.randomUUID()}/scan.pdf`;
		const first = await mutationReceiptWithBlob(
			token,
			path,
			epoch,
			syntheticBytes(64),
		);
		const occupied = await toolFailure(
			await callTool(token, "upload_attachment", {
				path,
				epoch,
				content_base64: toBase64(syntheticBytes(65)),
			}),
			epoch,
			"path_occupied",
		);
		expect(occupied.etag).toBe(first.etag);
		await toolFailure(
			await callTool(token, "upload_attachment", {
				path: `${path}.copy.pdf`,
				epoch: "0000000000000000000000000000000a",
				content_base64: toBase64(syntheticBytes(3)),
			}),
			epoch,
			"epoch_mismatch",
		);
		const tombstone = await restDelete(restToken, path, first.etag);
		const missing = await toolFailure(
			await callTool(token, "read_attachment", { path }),
			epoch,
			"not_found",
		);
		expect(missing.etag).toBeUndefined();
		const recreated = await mutationReceiptWithBlob(
			token,
			path,
			epoch,
			syntheticBytes(66),
		);
		expect(recreated.etag).not.toBe(tombstone);
		expect((await restGetBytes(restToken, path)).byteLength).toBe(66);
	});

	it("refuses note paths, invalid base64, oversize bytes, and a digest mismatch", async () => {
		const { token } = await issueToken();
		const epoch = await currentEpoch(token);
		const root = `Agents/Attachments/${crypto.randomUUID()}`;
		for (const path of [`${root}/a.md`, `${root}/b.CANVAS`, `${root}/c.base`])
			await toolFailure(
				await callTool(token, "upload_attachment", {
					path,
					epoch,
					content_base64: "AAAA",
				}),
				epoch,
				"invalid_request",
			);
		for (const content_base64 of ["abc", "ab=c", "QR==", "AA AA", "AAA*"])
			await toolFailure(
				await callTool(token, "upload_attachment", {
					path: `${root}/bad.bin`,
					epoch,
					content_base64,
				}),
				epoch,
				"invalid_request",
			);
		await toolFailure(
			await callTool(token, "upload_attachment", {
				path: `${root}/big.bin`,
				epoch,
				content_base64: toBase64(new Uint8Array(ATTACHMENT_LIMIT + 1)),
			}),
			epoch,
			"blob_too_large",
		);
		await toolFailure(
			await callTool(token, "upload_attachment", {
				path: `${root}/huge.bin`,
				epoch,
				content_base64: "A".repeat(1_400_000),
			}),
			epoch,
			"blob_too_large",
		);
		await toolFailure(
			await callTool(token, "upload_attachment", {
				path: `${root}/mismatch.bin`,
				epoch,
				content_base64: toBase64(syntheticBytes(32)),
				sha256: "0".repeat(64),
			}),
			epoch,
			"blob_integrity_mismatch",
		);
		await toolFailure(
			await callTool(token, "read_attachment", {
				path: `${root}/mismatch.bin`,
			}),
			epoch,
			"not_found",
		);
		await toolFailure(
			await callTool(token, "read_attachment", { path: `${root}/a.md` }),
			epoch,
			"invalid_request",
		);
		const full = syntheticBytes(ATTACHMENT_LIMIT);
		const fullReceipt = await mutationReceiptWithBlob(
			token,
			`${root}/full.bin`,
			epoch,
			full,
		);
		expect(fullReceipt.size).toBe(ATTACHMENT_LIMIT);
	}, 30_000);

	it("replays a keyed upload and refuses the key for other bytes", async () => {
		const { token } = await issueToken();
		const epoch = await currentEpoch(token);
		const path = `Agents/Attachments/${crypto.randomUUID()}/keyed.pdf`;
		const bytes = syntheticBytes(200);
		const args = {
			path,
			epoch,
			content_base64: toBase64(bytes),
			idempotency_key: `attachment-${crypto.randomUUID()}`,
		};
		const first = await mutationReceiptOf(
			await callTool(token, "upload_attachment", args),
		);
		const replay = await mutationReceiptOf(
			await callTool(token, "upload_attachment", args),
		);
		expect(replay).toEqual(first);
		await toolFailure(
			await callTool(token, "upload_attachment", {
				...args,
				// Same size, one flipped byte: the receipt fingerprint must bind the digest.
				content_base64: toBase64(
					bytes.map((byte, index) => (index === 0 ? byte ^ 0xff : byte)),
				),
			}),
			epoch,
			"idempotency_mismatch",
		);
	});

	it("refuses a stale ETag and a read above the size limit", async () => {
		const { token, restToken } = await issueToken(
			"vault:read vault:write vault:delete",
		);
		const epoch = await currentEpoch(token);
		const root = `Agents/Attachments/${crypto.randomUUID()}`;
		const path = `${root}/scan.pdf`;
		const receipt = await mutationReceiptWithBlob(
			token,
			path,
			epoch,
			syntheticBytes(40),
		);
		const stale = await toolFailure(
			await callTool(token, "read_attachment", {
				path,
				etag: `"${epoch}.999999"`,
			}),
			epoch,
			"precondition_failed",
		);
		expect(stale).toMatchObject({ etag: receipt.etag, deleted: false });
		expect(stale).not.toHaveProperty("content");
		const largePath = `${root}/large.bin`;
		await restPutBlob(
			restToken,
			epoch,
			largePath,
			syntheticBytes(ATTACHMENT_LIMIT + 1),
		);
		const storageRead = vi.spyOn(R2BlobStore.prototype, "read");
		await toolFailure(
			await localCallTool(token, "read_attachment", { path: largePath }),
			epoch,
			"result_too_large",
		);
		expect(storageRead).not.toHaveBeenCalled();
		storageRead.mockRestore();
		const gonePath = `${root}/gone.pdf`;
		const gone = await mutationReceiptWithBlob(
			token,
			gonePath,
			epoch,
			syntheticBytes(8),
		);
		const tombstone = await restDelete(restToken, gonePath, gone.etag);
		const staleTombstone = await toolFailure(
			await callTool(token, "read_attachment", {
				path: gonePath,
				etag: gone.etag,
			}),
			epoch,
			"precondition_failed",
		);
		expect(staleTombstone).toMatchObject({
			etag: tombstone,
			hash: "",
			deleted: true,
		});
		const listed = McpListAttachmentsResultSchema.parse(
			(
				await toolResult(
					await callTool(token, "list_attachments", { prefix: `${root}/` }),
				)
			).structuredContent,
		);
		expect(
			listed.entries.map((entry) => entry.size).sort((a, b) => a - b),
		).toEqual([40, ATTACHMENT_LIMIT + 1]);
	}, 30_000);

	it("applies the tool scope before dispatch", async () => {
		const { token } = await issueToken("vault:read");
		const refused = await postMcp(token, {
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: "upload_attachment", arguments: {} },
		});
		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({ error: "forbidden_scope" });
		for (const name of ["list_attachments", "read_attachment"]) {
			const response = await directCall(["vault:write"], name, {
				path: "Agents/scope.pdf",
			});
			expect(response.status, name).toBe(403);
			expect(await response.json()).toMatchObject({
				error: "forbidden_scope",
			});
		}
	});
});

/** Upload bytes through MCP and return the parsed receipt after the shared receipt checks. */
async function mutationReceiptWithBlob(
	token: string,
	path: string,
	epoch: string,
	bytes: Uint8Array,
) {
	return mutationReceiptOf(
		await callTool(token, "upload_attachment", {
			path,
			epoch,
			content_base64: toBase64(bytes),
		}),
	);
}

/** Assert a successful upload receipt whose text block repeats its structured content. */
async function mutationReceiptOf(response: Response) {
	expect(response.status).toBe(200);
	const result = await toolResult(response);
	expect(result.isError, JSON.stringify(result)).not.toBe(true);
	expect(result.content).toEqual([
		{ type: "text", text: JSON.stringify(result.structuredContent) },
	]);
	return McpUploadAttachmentResultSchema.parse(result.structuredContent);
}
