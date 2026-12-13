import { env, runInDurableObject, SELF } from "cloudflare:test";
import { admissionByteSnapshot } from "@worker/application/admission-budget";
import { readSlotCapacitySnapshot } from "@worker/application/read-budget";
import productionWorker from "@worker/index";
import {
	activeAdmissionStates,
	issueToken,
	postMcp,
} from "@worker/test-fixtures/f2-mcp";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Hash exact UTF-8 bytes for the local declared-blob REST fixture. */
async function digestHex(bytes: Uint8Array): Promise<string> {
	return Array.from(
		new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice())),
		(byte) => byte.toString(16).padStart(2, "0"),
	).join("");
}

/** Create live notes through the production API to test the bounded MCP list. */
async function seedMcpManifestRows(
	token: string,
	count: number,
	prefix = "Agents/overflow-",
): Promise<void> {
	const auth = { authorization: `Bearer ${token}` };
	const summary = await SELF.fetch("https://service.test/v1/vault", {
		headers: auth,
	});
	const epoch = ((await summary.json()) as { epoch: string }).epoch;
	for (let index = 0; index < count; index++) {
		const path = `${prefix}${String(index).padStart(3, "0")}.md`;
		const created = await SELF.fetch(`https://service.test/v1/files/${path}`, {
			method: "PUT",
			headers: {
				...auth,
				"If-None-Match": "*",
				"X-Vault-Epoch": epoch,
			},
			body: "overflow content",
		});
		expect(created.status).toBe(201);
		await created.text();
	}
}

/** Pause one finishAdmission RPC while preserving the real Durable Object cleanup call. */
function holdReadCleanup(bindings: typeof env): {
	environment: typeof env;
	reached: Promise<void>;
	release: () => void;
} {
	/** Signal that a real response owner reached Durable Object cleanup. */
	let signalReached = () => {};
	/** Resume the real Durable Object cleanup after contention assertions. */
	let resumeCleanup = () => {};
	const reached = new Promise<void>((resolve) => {
		signalReached = resolve;
	});
	const gate = new Promise<void>((resolve) => {
		resumeCleanup = resolve;
	});
	const namespace = new Proxy(bindings.VAULTS, {
		/** Preserve the namespace API and wrap only stubs for cleanup gating. */
		get(target, property) {
			const value = Reflect.get(target, property, target);
			if (property !== "get")
				return typeof value === "function" ? value.bind(target) : value;
			/** Return one real stub with only finishAdmission delayed by the test gate. */
			return (id: Parameters<typeof bindings.VAULTS.get>[0]) => {
				const stub = target.get(id);
				/** Run the actual durable cleanup after the test releases its barrier. */
				const delayedFinish = async (
					...args: Parameters<typeof stub.finishAdmission>
				) => {
					signalReached();
					await gate;
					return stub.finishAdmission(...args);
				};
				return new Proxy(stub, {
					/** Keep all stub RPCs unchanged except the controlled cleanup method. */
					get(targetStub, method) {
						if (method === "finishAdmission") return delayedFinish;
						return Reflect.get(targetStub, method, targetStub);
					},
				});
			};
		},
	});
	const environment = new Proxy(bindings, {
		/** Supply the wrapped namespace and delegate every other binding unchanged. */
		get(target, property) {
			return property === "VAULTS"
				? namespace
				: Reflect.get(target, property, target);
		},
	}) as typeof env;
	return { environment, reached, release: resumeCleanup };
}

/** Hold one request-body source until the test releases its explicit barrier. */
function holdBodyBytes(value: string): {
	body: ReadableStream<Uint8Array>;
	requested: Promise<void>;
	release: () => void;
	bytes: number;
} {
	const payload = new TextEncoder().encode(value);
	/** Signal that production code requested the gated body bytes. */
	let signalRequested = () => {};
	/** Release the request body after concurrent traffic reaches its barrier. */
	let releaseBody = () => {};
	const requested = new Promise<void>((resolve) => {
		signalRequested = resolve;
	});
	const gate = new Promise<void>((resolve) => {
		releaseBody = resolve;
	});
	const body = new ReadableStream<Uint8Array>(
		{
			/** Deliver the exact request bytes only after the explicit test release. */
			async pull(controller) {
				signalRequested();
				await gate;
				controller.enqueue(payload);
				controller.close();
			},
		},
		{ highWaterMark: 0 },
	);
	return { body, requested, release: releaseBody, bytes: payload.byteLength };
}

afterEach(() => vi.unstubAllGlobals());

describe("production MCP transport", () => {
	it.each([
		[
			"low-byte high-element envelope",
			`{"jsonrpc":"2.0","id":1,"method":"ping","params":{"padding":[${"null,".repeat(20_000)}null]}}`,
		],
		[
			"excessively nested envelope",
			`{"jsonrpc":"2.0","id":1,"method":"ping","params":{"padding":${"[".repeat(80)}0${"]".repeat(80)}}}`,
		],
		[
			"low-byte high-key envelope",
			`{"jsonrpc":"2.0","id":1,"method":"ping","params":{"padding":{${Array.from({ length: 20_000 }, (_, index) => `"k${index}":0`).join(",")}}}}`,
		],
	])("rejects %s before full JSON parsing", async (_label, body) => {
		const { token } = await issueToken();
		const response = await productionWorker.fetch(
			new Request("https://service.test/mcp", {
				method: "POST",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body,
			}),
			env,
		);
		const responseBody = await response.text();
		expect(response.status).toBe(413);
		expect(responseBody).toContain("request_too_complex");
	});

	it("streams a worst-case escaped note with bounded chunks and JSON-RPC framing", async () => {
		const { token, restToken } = await issueToken();
		const auth = { authorization: `Bearer ${token}` };
		const restAuth = { authorization: `Bearer ${restToken}` };
		const summary = await SELF.fetch("https://service.test/v1/vault", {
			headers: restAuth,
		});
		const { epoch } = (await summary.json()) as { epoch: string };
		const path = `Escaped/escaped-${crypto.randomUUID()}.canvas`;
		const content = "\0".repeat(1_000_000);
		const written = await SELF.fetch(
			`https://service.test/v1/files/${encodeURIComponent(path)}`,
			{
				method: "PUT",
				headers: {
					...restAuth,
					"If-None-Match": "*",
					"X-Vault-Epoch": epoch,
				},
				body: content,
			},
		);
		expect(written.status).toBe(201);
		await written.text();
		const longId = `request-${"x".repeat(70_000)}`;
		const response = await productionWorker.fetch(
			new Request("https://service.test/mcp", {
				method: "POST",
				headers: {
					...auth,
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: longId,
					method: "tools/call",
					params: { name: "read_note", arguments: { path } },
				}),
			}),
			env,
		);
		expect(response.status).toBe(200);
		const reader = response.body?.getReader();
		if (!reader) throw new Error("MCP response has no stream");
		let encodedBytes = 0;
		let maximumChunkBytes = 0;
		let trailingText = "";
		let echoedLongId = false;
		try {
			for (;;) {
				const item = await reader.read();
				if (item.done) break;
				encodedBytes += item.value.byteLength;
				maximumChunkBytes = Math.max(maximumChunkBytes, item.value.byteLength);
				trailingText = trailingText + new TextDecoder().decode(item.value);
				if (trailingText.includes(longId)) echoedLongId = true;
				trailingText = trailingText.slice(-longId.length);
			}
		} finally {
			await reader.cancel();
		}
		expect(echoedLongId).toBe(true);
		expect(encodedBytes).toBeGreaterThan(6_000_000 + longId.length);
		expect(maximumChunkBytes).toBeLessThanOrEqual(65_536);
	});

	it("runs worst-case MCP output with gated REST bodies and slow REST responses", async () => {
		const { token, restToken, clientId } = await issueToken();
		const auth = { authorization: `Bearer ${token}` };
		const restAuth = { authorization: `Bearer ${restToken}` };
		const summary = await SELF.fetch("https://service.test/v1/vault", {
			headers: restAuth,
		});
		const { epoch } = (await summary.json()) as { epoch: string };
		const escapedPath = `Escaped/aggregate-${crypto.randomUUID()}.canvas`;
		const escapedNote = "\0".repeat(1_000_000);
		const seeded = await SELF.fetch(
			`https://service.test/v1/files/${encodeURIComponent(escapedPath)}`,
			{
				method: "PUT",
				headers: {
					...restAuth,
					"If-None-Match": "*",
					"X-Vault-Epoch": epoch,
				},
				body: escapedNote,
			},
		);
		expect(seeded.status).toBe(201);
		await seeded.text();
		const restReads: Response[] = [];
		let mcpResponse: Response | undefined;
		let mcpReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
		const restBodyContents = ["R".repeat(65_536), "S".repeat(65_536)];
		const bodyGates = restBodyContents.map(holdBodyBytes);
		const restWrites: Promise<Response>[] = [];
		try {
			const slowRest = await productionWorker.fetch(
				new Request(
					`https://service.test/v1/files/${encodeURIComponent(escapedPath)}`,
					{ headers: restAuth },
				),
				env,
			);
			restReads.push(slowRest);
			for (let index = 0; index < 3; index += 1)
				restReads.push(
					await productionWorker.fetch(
						new Request("https://service.test/v1/manifest", {
							headers: restAuth,
						}),
						env,
					),
				);
			const longId = `aggregate-${"i".repeat(70_000)}`;
			const longEnvelope = JSON.stringify({
				jsonrpc: "2.0",
				id: longId,
				method: "tools/call",
				params: {
					name: "read_note",
					arguments: { path: escapedPath },
				},
			});
			mcpResponse = await productionWorker.fetch(
				new Request("https://service.test/mcp", {
					method: "POST",
					headers: {
						...auth,
						"content-type": "application/json",
						"content-length": String(
							new TextEncoder().encode(longEnvelope).byteLength,
						),
						accept: "application/json, text/event-stream",
					},
					body: longEnvelope,
				}),
				env,
			);
			expect(restReads.every((response) => response.status === 200)).toBe(true);
			expect(mcpResponse.status).toBe(200);
			mcpReader = mcpResponse.body?.getReader();
			if (!mcpReader) throw new Error("Expected MCP output stream");
			const firstMcpChunk = await mcpReader.read();
			if (firstMcpChunk.done) throw new Error("Expected streamed MCP output");
			let mcpEncodedBytes = firstMcpChunk.value.byteLength;
			let maximumMcpChunkBytes = firstMcpChunk.value.byteLength;
			let mcpScan = new TextDecoder().decode(firstMcpChunk.value);
			let longIdObserved = mcpScan.includes(longId);
			mcpScan = mcpScan.slice(-longId.length);
			expect(maximumMcpChunkBytes).toBeLessThanOrEqual(65_536);
			expect(await activeAdmissionStates(clientId)).toHaveLength(5);
			expect(restReads[0]?.bodyUsed).toBe(false);
			const competingRest = await productionWorker.fetch(
				new Request("https://service.test/v1/vault", { headers: restAuth }),
				env,
			);
			expect(competingRest.status).toBe(429);
			let competingMcpBodyPulls = 0;
			const competingMcp = await productionWorker.fetch(
				new Request("https://service.test/mcp", {
					method: "POST",
					headers: {
						...auth,
						"content-type": "application/json",
						accept: "application/json, text/event-stream",
					},
					body: new ReadableStream<Uint8Array>(
						{
							/** Count body demand refused by the held MCP envelope. */
							pull() {
								competingMcpBodyPulls += 1;
							},
						},
						{ highWaterMark: 0 },
					),
				}),
				env,
			);
			expect(competingMcp.status).toBe(429);
			expect(competingMcpBodyPulls).toBe(0);
			const writePaths = bodyGates.map(
				(_, index) =>
					`REST/aggregate-body-${index}-${crypto.randomUUID()}.canvas`,
			);
			for (let index = 0; index < bodyGates.length; index += 1) {
				const gate = bodyGates[index];
				const path = writePaths[index];
				if (!gate || !path) throw new Error("Missing gated REST body");
				restWrites.push(
					productionWorker.fetch(
						new Request(
							`https://service.test/v1/files/${encodeURIComponent(path)}`,
							{
								method: "PUT",
								headers: {
									...restAuth,
									"If-None-Match": "*",
									"X-Vault-Epoch": epoch,
									"Content-Length": String(gate.bytes),
								},
								body: gate.body,
								duplex: "half",
							} as RequestInit,
						),
						env,
					),
				);
			}
			await Promise.all(bodyGates.map((gate) => gate.requested));
			expect(await activeAdmissionStates(clientId)).toHaveLength(7);
			for (const gate of bodyGates) gate.release();
			const writeResponses = await Promise.all(restWrites);
			const actualBodies: string[] = [];
			for (const [index, response] of writeResponses.entries()) {
				expect(response.status).toBe(201);
				const receipt = (await response.json()) as {
					size: number;
					hash: string;
				};
				const expected = restBodyContents[index];
				if (expected === undefined)
					throw new Error("Missing expected REST body");
				expect(receipt.size).toBe(bodyGates[index]?.bytes);
				expect(receipt.hash).toBe(
					await digestHex(new TextEncoder().encode(expected)),
				);
				actualBodies.push(expected);
			}
			const vault = env.VAULTS.get(
				env.VAULTS.idFromName(env.VAULT_OBJECT_NAME!),
			);
			const stored = await runInDurableObject(vault, (_instance, state) =>
				state.storage.sql
					.exec(
						"SELECT path, content, size, hash, origin FROM files WHERE path IN (?, ?) ORDER BY path",
						...writePaths,
					)
					.toArray(),
			);
			expect(stored).toHaveLength(2);
			for (const [index, row] of stored.entries()) {
				expect(row).toMatchObject({
					path: writePaths[index],
					content: actualBodies[index],
					size: 65_536,
					hash: await digestHex(
						new TextEncoder().encode(actualBodies[index] ?? ""),
					),
					origin: clientId,
				});
			}
			const escapedStored = await runInDurableObject(
				vault,
				(_instance, state) =>
					state.storage.sql
						.exec(
							"SELECT size, length(CAST(content AS BLOB)) AS bytes, hash, origin FROM files WHERE path = ?",
							escapedPath,
						)
						.toArray(),
			);
			expect(escapedStored).toEqual([
				expect.objectContaining({
					size: 1_000_000,
					bytes: 1_000_000,
					hash: await digestHex(new TextEncoder().encode(escapedNote)),
					origin: clientId,
				}),
			]);
			const publications = await runInDurableObject(vault, (_instance, state) =>
				state.storage.sql
					.exec(
						"SELECT path, rev, op, origin FROM changes WHERE path IN (?, ?, ?) ORDER BY seq",
						escapedPath,
						...writePaths,
					)
					.toArray(),
			);
			expect(publications).toHaveLength(3);
			expect(publications.map((row) => row.path)).toEqual(
				[escapedPath, ...writePaths].sort(),
			);
			expect(
				publications.every(
					(row) => row.rev === 1 && row.op === "put" && row.origin === clientId,
				),
			).toBe(true);

			/** Count encoded bytes and enforce chunk bounds without collecting a full response. */
			const measureResponse = async (
				response: Response,
				expectedId?: string,
			) => {
				const reader = response.body?.getReader();
				if (!reader) throw new Error("Expected a streamed response");
				let total = 0;
				let maximumChunk = 0;
				let scan = "";
				let idFound = expectedId === undefined;
				try {
					for (;;) {
						const item = await reader.read();
						if (item.done) break;
						total += item.value.byteLength;
						maximumChunk = Math.max(maximumChunk, item.value.byteLength);
						scan += new TextDecoder().decode(item.value);
						if (expectedId && scan.includes(expectedId)) idFound = true;
						scan = scan.slice(-(expectedId?.length ?? 32));
					}
				} finally {
					await reader.cancel();
				}
				expect(maximumChunk).toBeLessThanOrEqual(65_536);
				return { total, idFound };
			};
			for (;;) {
				const item = await mcpReader.read();
				if (item.done) break;
				mcpEncodedBytes += item.value.byteLength;
				maximumMcpChunkBytes = Math.max(
					maximumMcpChunkBytes,
					item.value.byteLength,
				);
				mcpScan += new TextDecoder().decode(item.value);
				if (mcpScan.includes(longId)) longIdObserved = true;
				mcpScan = mcpScan.slice(-longId.length);
			}
			expect(longIdObserved).toBe(true);
			expect(mcpEncodedBytes).toBeGreaterThan(6_000_000 + longId.length);
			expect(maximumMcpChunkBytes).toBeLessThanOrEqual(65_536);
			const heldRest = restReads[0];
			if (!heldRest) throw new Error("Missing held REST response");
			const restMeasurement = await measureResponse(heldRest);
			expect(restMeasurement.total).toBeGreaterThan(6_000_000);
			expect(await activeAdmissionStates(clientId)).toHaveLength(3);
		} finally {
			for (const gate of bodyGates) gate.release();
			await mcpReader?.cancel().catch(() => undefined);
			for (const response of restReads)
				await response.body?.cancel().catch(() => undefined);
			await mcpResponse?.body?.cancel().catch(() => undefined);
			await Promise.all(
				restWrites.map((pending) => pending.catch(() => undefined)),
			);
		}
	}, 30_000);

	it("rejects an oversized declared envelope before body demand", async () => {
		const { token } = await issueToken();
		let pulls = 0;
		const body = new ReadableStream<Uint8Array>(
			{
				/** Count pulls so the declared-size rejection proves no body demand. */
				pull() {
					pulls += 1;
				},
			},
			{ highWaterMark: 0 },
		);
		const response = await productionWorker.fetch(
			new Request("https://service.test/mcp", {
				method: "POST",
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
					"content-length": "6100001",
				},
				body,
			}),
			env,
		);
		expect(response.status).toBe(413);
		expect(pulls).toBe(0);
		await response.body?.cancel();
	});

	it("owns one envelope slot before body demand and rejects competing traffic", async () => {
		const { token } = await issueToken();
		const controller = new AbortController();
		/** Signal that the first request reached its body reader. */
		let firstPull = () => {};
		const reachedBody = new Promise<void>((resolve) => {
			firstPull = resolve;
		});
		const firstBody = new ReadableStream<Uint8Array>(
			{
				/** Hold body demand until the competing request tests admission. */
				pull() {
					firstPull();
				},
			},
			{ highWaterMark: 0 },
		);
		const first = productionWorker.fetch(
			new Request("https://service.test/mcp", {
				method: "POST",
				signal: controller.signal,
				headers: {
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: firstBody,
			}),
			env,
		);
		let competingPulls = 0;
		try {
			await reachedBody;
			const competing = await productionWorker.fetch(
				new Request("https://service.test/mcp", {
					method: "POST",
					headers: {
						authorization: `Bearer ${token}`,
						"content-type": "application/json",
						accept: "application/json, text/event-stream",
					},
					body: new ReadableStream<Uint8Array>(
						{
							/** Count competing body demand after the slot refusal. */
							pull() {
								competingPulls += 1;
							},
						},
						{ highWaterMark: 0 },
					),
				}),
				env,
			);
			expect(competing.status).toBe(429);
			expect(competingPulls).toBe(0);
			controller.abort();
			const aborted = await first;
			expect(aborted.status).toBe(500);
			await aborted.body?.cancel();
		} finally {
			controller.abort();
		}
	});

	it("keeps OAuth challenges on unauthenticated MCP requests", async () => {
		const response = await SELF.fetch("https://service.test/mcp", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: {},
			}),
		});
		expect(response.status).toBe(401);
		expect(response.headers.get("www-authenticate")).toBe(
			'Bearer realm="OAuth", resource_metadata="https://service.test/.well-known/oauth-protected-resource/mcp", scope="vault:read vault:write vault:delete"',
		);
	});

	// A 30,000 ms bound covers 256 serial production writes and preserves hang detection.
	it("serves MCP initialization, discovery, and read operations through real OAuth and DO state", async () => {
		const { token, restToken, clientId } = await issueToken();
		const auth = { authorization: `Bearer ${token}` };
		const restAuth = { authorization: `Bearer ${restToken}` };
		const summary = await SELF.fetch("https://service.test/v1/vault", {
			headers: restAuth,
		});
		const epoch = ((await summary.json()) as { epoch: string }).epoch;
		const path = "Agents/Log/2026-10-24.md";
		const created = await SELF.fetch(`https://service.test/v1/files/${path}`, {
			method: "PUT",
			headers: { ...restAuth, "If-None-Match": "*", "X-Vault-Epoch": epoch },
			body: "created: 2026-10-24\nsource: mcp-test\n\nInitial mcp note content.",
		});
		expect(created.status).toBe(201);
		await created.text();

		const initialize = await postMcp(token, {
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: {
				protocolVersion: "2025-03-26",
				capabilities: {},
				clientInfo: { name: "local-test", version: "1" },
			},
		});
		expect(initialize.status).toBe(200);
		const initialized = (await initialize.json()) as {
			result?: { instructions?: string };
		};
		expect(initialized.result?.instructions).toContain(
			"Agents/Log/YYYY-MM-DD.md",
		);
		expect(initialized.result?.instructions).toContain(
			"frontmatter with created and source fields",
		);
		expect(initialized.result?.instructions).toContain(
			"Search before you create a note",
		);
		expect(initialized.result?.instructions).toContain(
			"Pass the exact ETag from read_note",
		);
		expect(initialized.result?.instructions).toContain("fresh idempotency key");
		expect(initialized.result?.instructions).toContain("Receipts last 30 days");
		const negotiated = await postMcp(token, {
			jsonrpc: "2.0",
			id: 13,
			method: "initialize",
			params: {
				protocolVersion: "2099-01-01",
				capabilities: {},
				clientInfo: { name: "version-test", version: "1" },
			},
		});
		const negotiatedResult = (await negotiated.json()) as {
			result?: { protocolVersion?: string };
			error?: { code?: number };
		};
		expect(negotiated.status).toBe(200);
		expect(negotiatedResult.error).toBeUndefined();
		expect(negotiatedResult.result?.protocolVersion).toMatch(/^202[45]-/);
		expect(
			(
				await postMcp(token, {
					jsonrpc: "2.0",
					method: "notifications/initialized",
				})
			).status,
		).toBe(202);

		const tools = await postMcp(token, {
			jsonrpc: "2.0",
			id: 2,
			method: "tools/list",
		});
		const toolResult = (await tools.json()) as {
			result?: { tools?: { name: string; description?: string }[] };
		};
		expect(toolResult.result?.tools?.map((tool) => tool.name)).toEqual([
			"create_note",
			"update_note",
			"append_to_note",
			"append_under_heading",
			"replace_in_note",
			"set_task",
			"delete_note",
			"restore_note",
			"list_notes",
			"read_note",
			"read_section",
			"search_notes",
			"query_notes",
			"read_notes",
			"get_history",
			"list_bases",
			"read_base",
			"create_base",
			"update_base",
			"delete_base",
			"validate_base",
			"list_attachments",
			"read_attachment",
			"upload_attachment",
			"begin_attachment_upload",
		]);
		const noteTools = toolResult.result?.tools?.filter((tool) =>
			["list_notes", "read_note", "search_notes"].includes(tool.name),
		);
		expect(noteTools).toHaveLength(3);
		for (const tool of noteTools ?? []) {
			expect(tool.description).toContain("HTTPS open URL");
			expect(tool.description).toContain("include_url");
			expect(tool.description).not.toContain("obsidian_uri");
		}
		const manifestResponse = await SELF.fetch(
			"https://service.test/v1/manifest",
			{ headers: restAuth },
		);
		const manifestBody: unknown = await manifestResponse.json();
		expect(manifestBody).toHaveProperty("entries.0.path", path);
		expect(manifestBody).not.toHaveProperty("entries.0.updated_at");
		const list = await postMcp(token, {
			jsonrpc: "2.0",
			id: 3,
			method: "tools/call",
			params: { name: "list_notes", arguments: { prefix: "Agents/" } },
		});
		const listed = (await list.json()) as {
			result?: {
				structuredContent?: {
					epoch?: string;
					entries?: { path: string; updated_at: number }[];
				};
			};
		};
		expect(listed.result?.structuredContent?.epoch).toBe(epoch);
		expect(listed.result?.structuredContent?.entries).toEqual([
			expect.objectContaining({
				path,
				updated_at: expect.any(Number),
				url: `https://service.test/open#file=${encodeURIComponent(path)}`,
			}),
		]);
		const legacyList = await postMcp(token, {
			jsonrpc: "2.0",
			id: 38,
			method: "tools/call",
			params: {
				name: "list_notes",
				arguments: { prefix: "Agents/", include_url: false },
			},
		});
		const legacyListResult = (await legacyList.json()) as {
			result?: {
				structuredContent?: { entries?: { path: string }[] };
			};
		};
		expect(legacyListResult.result?.structuredContent?.entries).toEqual([
			expect.objectContaining({ path, updated_at: expect.any(Number) }),
		]);
		expect(
			legacyListResult.result?.structuredContent?.entries?.[0],
		).not.toHaveProperty("url");
		const linkedList = await postMcp(token, {
			jsonrpc: "2.0",
			id: 35,
			method: "tools/call",
			params: {
				name: "list_notes",
				arguments: { prefix: "Agents/", include_url: true },
			},
		});
		const linkedListResult = (await linkedList.json()) as {
			result?: {
				structuredContent?: {
					entries?: { path: string; url?: string }[];
				};
			};
		};
		expect(linkedListResult.result?.structuredContent?.entries).toEqual([
			expect.objectContaining({
				path,
				url: `https://service.test/open#file=${encodeURIComponent(path)}`,
			}),
		]);
		const largePath = "Agents/large.md";
		const largeBytes = new TextEncoder().encode(`${"a".repeat(999_999)}💖note`);
		const largeCurrent = await SELF.fetch("https://service.test/v1/vault", {
			headers: restAuth,
		});
		const largeEpoch = ((await largeCurrent.json()) as { epoch: string }).epoch;
		const largePut = await SELF.fetch(
			`https://service.test/v1/files/${largePath}`,
			{
				method: "PUT",
				headers: {
					...restAuth,
					"If-None-Match": "*",
					"X-Vault-Epoch": largeEpoch,
					"X-Content-SHA256": await digestHex(largeBytes),
					"X-Content-Size": String(largeBytes.byteLength),
				},
				body: largeBytes,
			},
		);
		expect(largePut.status).toBe(201);
		await largePut.text();
		const defaultLargeList = await postMcp(token, {
			jsonrpc: "2.0",
			id: 33,
			method: "tools/call",
			params: { name: "list_notes", arguments: { prefix: largePath } },
		});
		const defaultLargeRows = (await defaultLargeList.json()) as {
			result?: { structuredContent?: { entries?: { path: string }[] } };
		};
		expect(defaultLargeRows.result?.structuredContent?.entries).toEqual([]);
		const includeLargeList = await postMcp(token, {
			jsonrpc: "2.0",
			id: 34,
			method: "tools/call",
			params: {
				name: "list_notes",
				arguments: { prefix: largePath, include_large: true },
			},
		});
		const includeLargeRows = (await includeLargeList.json()) as {
			result?: { structuredContent?: { entries?: { path: string }[] } };
		};
		expect(includeLargeRows.result?.structuredContent?.entries).toEqual([
			expect.objectContaining({ path: largePath }),
		]);
		await seedMcpManifestRows(restToken, 256);
		const oversizedList = await postMcp(token, {
			jsonrpc: "2.0",
			id: 16,
			method: "tools/call",
			params: { name: "list_notes", arguments: { prefix: "Agents/" } },
		});
		const oversizedListResult = (await oversizedList.json()) as {
			result?: {
				isError?: boolean;
				structuredContent?: {
					epoch?: string;
					code?: string;
					entries?: unknown[];
				};
			};
		};
		expect(oversizedListResult.result?.isError).toBe(true);
		expect(oversizedListResult.result?.structuredContent?.code).toBe(
			"result_too_large",
		);
		expect(oversizedListResult.result?.structuredContent?.epoch).toMatch(
			/^[0-9a-f]{32}$/,
		);
		expect(
			oversizedListResult.result?.structuredContent?.entries,
		).toBeUndefined();
		const largeRead = await postMcp(token, {
			jsonrpc: "2.0",
			id: 31,
			method: "tools/call",
			params: {
				name: "read_note",
				arguments: { path: largePath, offset: 999_999, length: 2 },
			},
		});
		const largeResult = (await largeRead.json()) as {
			result?: {
				structuredContent?: {
					epoch?: string;
					etag?: string;
					content?: string;
					truncated?: boolean;
					url?: string;
				};
			};
		};
		expect(largeResult.result?.structuredContent?.epoch).toMatch(
			/^[0-9a-f]{32}$/,
		);
		expect(largeResult.result?.structuredContent?.content).toBe("💖");
		expect(largeResult.result?.structuredContent?.truncated).toBe(true);
		expect(largeResult.result?.structuredContent?.url).toBe(
			"https://service.test/open#file=Agents%2Flarge.md",
		);
		const legacyBlobRead = await postMcp(token, {
			jsonrpc: "2.0",
			id: 44,
			method: "tools/call",
			params: {
				name: "read_note",
				arguments: {
					path: largePath,
					offset: 999_999,
					length: 2,
					include_url: false,
				},
			},
		});
		const legacyBlobResult = (await legacyBlobRead.json()) as {
			result?: {
				structuredContent?: {
					etag?: string;
					content?: string;
					url?: string;
				};
			};
		};
		expect(legacyBlobResult.result?.structuredContent?.content).toBe("💖");
		expect(legacyBlobResult.result?.structuredContent).not.toHaveProperty(
			"url",
		);
		expect(legacyBlobResult.result?.structuredContent?.etag).toBe(
			largeResult.result?.structuredContent?.etag,
		);
		const oversizedResult = await postMcp(token, {
			jsonrpc: "2.0",
			id: 32,
			method: "tools/call",
			params: { name: "read_note", arguments: { path: largePath } },
		});
		const oversizedTool = (await oversizedResult.json()) as {
			result?: {
				isError?: boolean;
				structuredContent?: { epoch?: string; code?: string };
			};
		};
		expect(oversizedTool.result?.isError).toBe(true);
		expect(oversizedTool.result?.structuredContent?.epoch).toMatch(
			/^[0-9a-f]{32}$/,
		);
		expect(oversizedTool.result?.structuredContent?.code).toBe(
			"result_too_large",
		);

		const read = await postMcp(token, {
			jsonrpc: "2.0",
			id: 4,
			method: "tools/call",
			params: { name: "read_note", arguments: { path } },
		});
		const readResult = (await read.json()) as {
			result?: {
				structuredContent?: {
					epoch?: string;
					etag?: string;
					content?: string;
					url?: string;
				};
			};
		};
		expect(readResult.result?.structuredContent?.epoch).toMatch(
			/^[0-9a-f]{32}$/,
		);
		const etag = readResult.result?.structuredContent?.etag ?? "";
		expect(readResult.result?.structuredContent?.content).toContain(
			"Initial mcp",
		);
		expect(readResult.result?.structuredContent?.url).toBe(
			`https://service.test/open#file=${encodeURIComponent(path)}`,
		);
		const legacyRead = await postMcp(token, {
			jsonrpc: "2.0",
			id: 39,
			method: "tools/call",
			params: {
				name: "read_note",
				arguments: { path, include_url: false },
			},
		});
		const legacyReadResult = (await legacyRead.json()) as {
			result?: {
				structuredContent?: { etag?: string; url?: string };
			};
		};
		expect(legacyReadResult.result?.structuredContent?.etag).toBe(etag);
		expect(legacyReadResult.result?.structuredContent).not.toHaveProperty(
			"url",
		);
		const linkedRead = await postMcp(token, {
			jsonrpc: "2.0",
			id: 36,
			method: "tools/call",
			params: {
				name: "read_note",
				arguments: { path, include_url: true },
			},
		});
		const linkedReadResult = (await linkedRead.json()) as {
			result?: {
				structuredContent?: {
					etag?: string;
					url?: string;
				};
			};
		};
		expect(linkedReadResult.result?.structuredContent?.etag).toBe(etag);
		expect(linkedReadResult.result?.structuredContent?.url).toBe(
			`https://service.test/open#file=${encodeURIComponent(path)}`,
		);
		const current = await SELF.fetch("https://service.test/v1/vault", {
			headers: restAuth,
		});
		const currentEpoch = ((await current.json()) as { epoch: string }).epoch;
		const updated = await SELF.fetch(`https://service.test/v1/files/${path}`, {
			method: "PUT",
			headers: { ...restAuth, "If-Match": etag, "X-Vault-Epoch": currentEpoch },
			body: 'created: 2026-10-24\nsource: mcp-test\n\nChanged mcp AND "quoted" café note content.',
		});
		expect(updated.status).toBe(200);
		const updatedRevision = (await updated.json()) as { etag: string };
		const stale = await postMcp(token, {
			jsonrpc: "2.0",
			id: 5,
			method: "tools/call",
			params: {
				name: "read_note",
				arguments: { path, etag, offset: 0, length: 4 },
			},
		});
		const staleResult = (await stale.json()) as {
			result?: { structuredContent?: { etag?: string; content?: string } };
		};
		expect(staleResult.result?.structuredContent?.content).toBeUndefined();
		expect(staleResult.result?.structuredContent?.etag).not.toBe(etag);

		const search = await postMcp(token, {
			jsonrpc: "2.0",
			id: 6,
			method: "tools/call",
			params: { name: "search_notes", arguments: { query: "mcp" } },
		});
		const searchResult = (await search.json()) as {
			result?: {
				content?: unknown[];
				structuredContent?: {
					epoch?: string;
					results?: { path: string; url?: string }[];
					indexed_files?: number;
					unindexed_large_files?: number;
				};
			};
		};
		expect(searchResult.result?.content).toEqual([]);
		expect(searchResult.result?.structuredContent?.epoch).toMatch(
			/^[0-9a-f]{32}$/,
		);
		expect(searchResult.result?.structuredContent?.results?.[0]?.path).toBe(
			path,
		);
		expect(searchResult.result?.structuredContent?.results?.[0]?.url).toBe(
			`https://service.test/open#file=${encodeURIComponent(path)}`,
		);
		const legacySearch = await postMcp(token, {
			jsonrpc: "2.0",
			id: 40,
			method: "tools/call",
			params: {
				name: "search_notes",
				arguments: { query: "mcp", include_url: false },
			},
		});
		const legacySearchResult = (await legacySearch.json()) as {
			result?: {
				structuredContent?: { results?: { path: string }[] };
			};
		};
		expect(legacySearchResult.result?.structuredContent?.results?.[0]).toEqual(
			expect.objectContaining({ path }),
		);
		expect(
			legacySearchResult.result?.structuredContent?.results?.[0],
		).not.toHaveProperty("url");
		const linkedSearch = await postMcp(token, {
			jsonrpc: "2.0",
			id: 37,
			method: "tools/call",
			params: {
				name: "search_notes",
				arguments: { query: "mcp", include_url: true },
			},
		});
		const linkedSearchResult = (await linkedSearch.json()) as {
			result?: {
				structuredContent?: {
					results?: { path: string; url?: string }[];
				};
			};
		};
		expect(
			linkedSearchResult.result?.structuredContent?.results?.[0],
		).toMatchObject({
			path,
			url: `https://service.test/open#file=${encodeURIComponent(path)}`,
		});
		expect(searchResult.result?.structuredContent?.indexed_files).toBe(257);
		expect(searchResult.result?.structuredContent?.unindexed_large_files).toBe(
			1,
		);
		const literalSearch = await postMcp(token, {
			jsonrpc: "2.0",
			id: 17,
			method: "tools/call",
			params: { name: "search_notes", arguments: { query: 'AND "quoted"' } },
		});
		const literalSearchResult = (await literalSearch.json()) as {
			result?: { structuredContent?: { results?: { path: string }[] } };
		};
		expect(
			literalSearchResult.result?.structuredContent?.results?.[0]?.path,
		).toBe(path);
		const diacriticSearch = await postMcp(token, {
			jsonrpc: "2.0",
			id: 18,
			method: "tools/call",
			params: { name: "search_notes", arguments: { query: "cafe" } },
		});
		const diacriticSearchResult = (await diacriticSearch.json()) as {
			result?: { structuredContent?: { results?: { path: string }[] } };
		};
		expect(
			diacriticSearchResult.result?.structuredContent?.results?.[0]?.path,
		).toBe(path);
		const history = await postMcp(token, {
			jsonrpc: "2.0",
			id: 7,
			method: "tools/call",
			params: { name: "get_history", arguments: { path } },
		});
		const historyResult = (await history.json()) as {
			result?: {
				content?: unknown[];
				structuredContent?: { epoch?: string; entries?: unknown[] };
			};
		};
		expect(historyResult.result?.structuredContent?.epoch).toMatch(
			/^[0-9a-f]{32}$/,
		);
		expect(historyResult.result?.content).toEqual([]);
		expect(historyResult.result?.structuredContent?.entries).toHaveLength(2);
		const missing = await postMcp(token, {
			jsonrpc: "2.0",
			id: 14,
			method: "tools/call",
			params: { name: "read_note", arguments: { path: "Agents/missing.md" } },
		});
		const missingResult = (await missing.json()) as {
			result?: {
				content?: unknown[];
				isError?: boolean;
				structuredContent?: { epoch?: string; code?: string };
			};
		};
		expect(missingResult.result?.isError).toBe(true);
		expect(missingResult.result?.structuredContent?.code).toBe("not_found");
		expect(missingResult.result?.content).toEqual([
			expect.objectContaining({
				type: "text",
				text: expect.stringMatching(/^not_found: /),
			}),
		]);
		expect(missingResult.result?.structuredContent?.epoch).toMatch(
			/^[0-9a-f]{32}$/,
		);
		const deleteEpochResponse = await SELF.fetch(
			"https://service.test/v1/vault",
			{ headers: restAuth },
		);
		const deleteEpoch = (
			(await deleteEpochResponse.json()) as { epoch: string }
		).epoch;
		const { restToken: deleteToken } = await issueToken(
			"vault:read vault:delete",
		);
		const deleted = await SELF.fetch(`https://service.test/v1/files/${path}`, {
			method: "DELETE",
			headers: {
				authorization: `Bearer ${deleteToken}`,
				"If-Match": updatedRevision.etag,
				"X-Vault-Epoch": deleteEpoch,
			},
		});
		expect(deleted.status).toBe(200);
		await deleted.text();
		const tombstone = await postMcp(token, {
			jsonrpc: "2.0",
			id: 15,
			method: "tools/call",
			params: { name: "read_note", arguments: { path } },
		});
		const tombstoneResult = (await tombstone.json()) as {
			result?: { isError?: boolean; structuredContent?: { code?: string } };
		};
		expect(tombstoneResult.result?.isError).toBe(true);
		expect(tombstoneResult.result?.structuredContent?.code).toBe("not_found");
		const ping = await postMcp(token, {
			jsonrpc: "2.0",
			id: 8,
			method: "ping",
		});
		expect(ping.status).toBe(200);
		await ping.text();

		expect(
			(
				await SELF.fetch("https://service.test/mcp", {
					method: "GET",
					headers: auth,
				})
			).status,
		).toBe(405);
		expect(
			(
				await SELF.fetch("https://service.test/mcp", {
					method: "DELETE",
					headers: auth,
				})
			).status,
		).toBe(405);
		expect(
			(
				await SELF.fetch("https://service.test/mcp", {
					method: "POST",
					headers: {
						...auth,
						"content-type": "text/plain",
						accept: "application/json, text/event-stream",
					},
					body: "{}",
				})
			).status,
		).toBe(415);
		expect(
			(
				await SELF.fetch("https://service.test/mcp", {
					method: "POST",
					headers: {
						...auth,
						"content-type": "application/json",
						accept: "text/plain",
					},
					body: "{}",
				})
			).status,
		).toBe(406);
		expect(
			(
				await SELF.fetch("https://service.test/mcp", {
					method: "POST",
					headers: {
						...auth,
						"content-type": "application/json",
						accept: "application/json",
					},
					body: "{}",
				})
			).status,
		).toBe(406);
		expect(
			(
				await SELF.fetch("https://service.test/mcp", {
					method: "POST",
					headers: {
						...auth,
						origin: "https://attacker.test",
						"content-type": "application/json",
						accept: "application/json",
					},
					body: "{}",
				})
			).status,
		).toBe(403);
		const validOrigin = await postMcp(
			token,
			{ jsonrpc: "2.0", id: 19, method: "ping" },
			{ origin: "https://service.test" },
		);
		expect(validOrigin.status).toBe(200);
		await validOrigin.text();
		const uppercaseMedia = await postMcp(
			token,
			{ jsonrpc: "2.0", id: 20, method: "ping" },
			{
				"content-type": "Application/JSON; charset=utf-8",
				accept: "APPLICATION/JSON, TEXT/EVENT-STREAM",
			},
		);
		expect(uppercaseMedia.status).toBe(200);
		await uppercaseMedia.text();
		const malformedJson = await SELF.fetch("https://service.test/mcp", {
			method: "POST",
			headers: {
				...auth,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: "{",
		});
		expect(malformedJson.status).toBe(400);
		expect(await malformedJson.text()).toContain("invalid_json");
		const invalidUtf8 = await SELF.fetch("https://service.test/mcp", {
			method: "POST",
			headers: {
				...auth,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: new Uint8Array([0xff]),
		});
		expect(invalidUtf8.status).toBe(400);
		expect(await invalidUtf8.text()).toContain("invalid_json");
		const malformedMessage = await postMcp(token, null);
		expect(malformedMessage.status).toBe(400);
		expect(await malformedMessage.text()).toContain("invalid_request");
		const oversizedEnvelope = await productionWorker.fetch(
			new Request("https://service.test/mcp", {
				method: "POST",
				headers: {
					...auth,
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
					"content-length": "6100001",
				},
				body: "{}",
			}),
			env,
		);
		expect(oversizedEnvelope.status).toBe(413);
		await oversizedEnvelope.text();
		const unsupportedVersion = await postMcp(
			token,
			{ jsonrpc: "2.0", id: 9, method: "ping" },
			{ "mcp-protocol-version": "2099-01-01" },
		);
		expect(unsupportedVersion.status).toBe(400);
		await unsupportedVersion.text();
		const unknown = await postMcp(token, {
			jsonrpc: "2.0",
			id: 10,
			method: "unknown/method",
		});
		const unknownResult = (await unknown.json()) as {
			error?: { code?: number };
		};
		expect(unknownResult.error?.code).toBe(-32601);
		const invalidToolArguments = await postMcp(token, {
			jsonrpc: "2.0",
			id: 20,
			method: "tools/call",
			params: {
				name: "read_note",
				arguments: { path: "Agents/Log/2026-10-24.md", offset: 1_000_001 },
			},
		});
		const invalidToolResult = (await invalidToolArguments.json()) as {
			result?: {
				content?: unknown[];
				isError?: boolean;
				structuredContent?: { epoch?: string; code?: string };
			};
		};
		expect(invalidToolResult.result?.isError).toBe(true);
		expect(invalidToolResult.result?.content).toEqual([
			expect.objectContaining({
				type: "text",
				text: expect.stringMatching(/^invalid_request: /),
			}),
		]);
		expect(invalidToolResult.result?.structuredContent?.code).toBe(
			"invalid_request",
		);
		expect(invalidToolResult.result?.structuredContent?.epoch).toMatch(
			/^[0-9a-f]{32}$/,
		);
		const cancelled = await productionWorker.fetch(
			new Request("https://service.test/mcp", {
				method: "POST",
				headers: {
					...auth,
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/list" }),
			}),
			env,
		);
		const responseReader = cancelled.body?.getReader();
		await responseReader?.read();
		await responseReader?.cancel();
		const afterCancel = await postMcp(token, {
			jsonrpc: "2.0",
			id: 12,
			method: "ping",
		});
		expect(afterCancel.status).toBe(200);
		await afterCancel.text();
		const vault = env.VAULTS.get(env.VAULTS.idFromName(env.VAULT_OBJECT_NAME!));
		await vault.revokeClient("synthetic-owner", clientId);
		for (const message of [
			{ jsonrpc: "2.0", id: 21, method: "tools/list" },
			{
				jsonrpc: "2.0",
				id: 22,
				method: "tools/call",
				params: { name: "list_notes", arguments: {} },
			},
			{
				jsonrpc: "2.0",
				id: 23,
				method: "tools/call",
				params: { name: "read_note", arguments: { path } },
			},
			{
				jsonrpc: "2.0",
				id: 24,
				method: "tools/call",
				params: { name: "search_notes", arguments: { query: "mcp" } },
			},
			{
				jsonrpc: "2.0",
				id: 25,
				method: "tools/call",
				params: { name: "get_history", arguments: { path } },
			},
			...[
				"list_bases",
				"read_base",
				"create_base",
				"update_base",
				"delete_base",
				"validate_base",
			].map((name, index) => ({
				jsonrpc: "2.0" as const,
				id: 26 + index,
				method: "tools/call" as const,
				params: { name, arguments: {} },
			})),
		]) {
			const revoked = await postMcp(token, message);
			expect(revoked.status, JSON.stringify(message)).toBe(401);
			expect(revoked.headers.get("www-authenticate")).toBeNull();
			expect(await revoked.text()).not.toContain("epoch");
		}
	}, 30_000);

	// A 30,000 ms bound covers 258 serial writes and preserves hang detection.
	it("filters late prefix matches across metadata pages", async () => {
		const { token, restToken } = await issueToken();
		const prefix = `Z-mcp-late-${crypto.randomUUID()}/`;
		await seedMcpManifestRows(
			restToken,
			256,
			`A-mcp-scan-${crypto.randomUUID()}/`,
		);
		await seedMcpManifestRows(restToken, 2, prefix);
		const listed = await postMcp(token, {
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: "list_notes", arguments: { prefix } },
		});
		const listedResult = (await listed.json()) as {
			result?: {
				isError?: boolean;
				structuredContent?: { entries?: { path: string }[] };
			};
		};
		expect(listedResult.result?.isError).not.toBe(true);
		expect(listedResult.result?.structuredContent?.entries).toHaveLength(2);
		expect(
			listedResult.result?.structuredContent?.entries?.every((entry) =>
				entry.path.startsWith(prefix),
			),
		).toBe(true);
	}, 30_000);

	// A 30,000 ms bound covers 256 serial writes and preserves hang detection.
	it("rejects linked lists that exceed the byte budget and supports legacy retry", async () => {
		const { token, restToken } = await issueToken();
		const prefix = `Agents/${"long-directory-".repeat(5)}${crypto.randomUUID()}/`;
		await seedMcpManifestRows(restToken, 256, prefix);
		const legacyList = await postMcp(token, {
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: {
				name: "list_notes",
				arguments: { prefix, include_url: false },
			},
		});
		const legacyResult = (await legacyList.json()) as {
			result?: {
				isError?: boolean;
				structuredContent?: { entries?: unknown[] };
			};
		};
		expect(legacyResult.result?.isError).not.toBe(true);
		expect(legacyResult.result?.structuredContent?.entries).toHaveLength(256);

		const linkedList = await postMcp(token, {
			jsonrpc: "2.0",
			id: 2,
			method: "tools/call",
			params: { name: "list_notes", arguments: { prefix } },
		});
		const linkedResult = (await linkedList.json()) as {
			result?: {
				isError?: boolean;
				structuredContent?: { code?: string; entries?: unknown[] };
			};
		};
		expect(linkedResult.result?.isError).toBe(true);
		expect(linkedResult.result?.structuredContent?.code).toBe(
			"result_too_large",
		);
		expect(linkedResult.result?.structuredContent?.entries).toBeUndefined();
	}, 30_000);

	// A 30,000 ms bound covers 256 serial writes and preserves hang detection.
	it("rejects byte-heavy matching prefixes without partial rows", async () => {
		const { token, restToken, clientId } = await issueToken();
		const widePrefix = `MCP-wide-${crypto.randomUUID()}/${"w".repeat(420)}/`;
		await seedMcpManifestRows(restToken, 256, widePrefix);
		const wideList = await postMcp(token, {
			jsonrpc: "2.0",
			id: 2,
			method: "tools/call",
			params: { name: "list_notes", arguments: { prefix: widePrefix } },
		});
		// The one-chunk error body reaches producer EOF once the runtime takes it, so admission may
		// already be settled here. Producer EOF does not prove client receipt (spec 6.5).
		const wideResult = (await wideList.json()) as {
			result?: {
				content?: unknown[];
				isError?: boolean;
				structuredContent?: { code?: string; entries?: unknown[] };
			};
		};
		expect(wideResult.result?.isError).toBe(true);
		expect(wideResult.result?.structuredContent?.code).toBe("result_too_large");
		expect(wideResult.result?.content).toEqual([
			expect.objectContaining({
				type: "text",
				text: expect.stringMatching(/^result_too_large: /),
			}),
		]);
		expect(wideResult.result?.structuredContent?.entries).toBeUndefined();
		expect(await activeAdmissionStates(clientId)).toEqual([]);
	}, 30_000);

	// A 30,000 ms bound covers 256 serial writes and preserves hang detection.
	it("returns MCP read capacity promptly after a client cancels a read_note response", async () => {
		const { token, restToken, clientId } = await issueToken();
		const auth = { authorization: `Bearer ${token}` };
		const restAuth = { authorization: `Bearer ${restToken}` };
		const summary = await SELF.fetch("https://service.test/v1/vault", {
			headers: restAuth,
		});
		const { epoch } = (await summary.json()) as { epoch: string };
		const path = `Cancelled/cancelled-${crypto.randomUUID()}.md`;
		const written = await SELF.fetch(
			`https://service.test/v1/files/${encodeURIComponent(path)}`,
			{
				method: "PUT",
				headers: { ...restAuth, "If-None-Match": "*", "X-Vault-Epoch": epoch },
				body: "x".repeat(1_000_000),
			},
		);
		expect(written.status).toBe(201);
		await written.text();
		/** Call read_note for the seeded note over the runtime boundary. */
		const readNote = () =>
			SELF.fetch("https://service.test/mcp", {
				method: "POST",
				headers: {
					...auth,
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "tools/call",
					params: { name: "read_note", arguments: { path } },
				}),
			});
		// Source-side evidence: the JSON encoder calls TextEncoder.encode for each token and each
		// 8,192-character content window, so a full read makes many more calls than a cancelled one.
		const encodes = vi.spyOn(TextEncoder.prototype, "encode");
		const full = await readNote();
		expect((await full.text()).length).toBeGreaterThan(1_000_000);
		await vi.waitFor(
			async () => expect(await activeAdmissionStates(clientId)).toEqual([]),
			{ timeout: 5_000 },
		);
		const fullEncodes = encodes.mock.calls.length;
		encodes.mockClear();
		const sharedBefore = admissionByteSnapshot().shared_bytes;
		const response = await readNote();
		expect(response.status).toBe(200);
		const reader = response.body?.getReader();
		expect((await reader?.read())?.done).toBe(false);
		expect(readSlotCapacitySnapshot().held_mcp_slots).toBe(1);
		expect(admissionByteSnapshot().shared_bytes).toBeGreaterThan(sharedBefore);
		await reader?.cancel();
		const deadline = Date.now() + 2_000;
		while (
			(readSlotCapacitySnapshot().held_mcp_slots !== 0 ||
				admissionByteSnapshot().shared_bytes !== sharedBefore) &&
			Date.now() < deadline
		)
			await scheduler.wait(20);
		expect(readSlotCapacitySnapshot().held_mcp_slots).toBe(0);
		expect(admissionByteSnapshot().shared_bytes).toBe(sharedBefore);
		expect(await activeAdmissionStates(clientId)).toEqual([]);
		const cancelledEncodes = encodes.mock.calls.length;
		encodes.mockRestore();
		expect(fullEncodes).toBeGreaterThan(100);
		expect(cancelledEncodes).toBeLessThan(fullEncodes / 2);
	});

	it("keeps real durable admission until MCP response EOF and cancellation", async () => {
		const { token, restToken, clientId } = await issueToken();
		const prefix = `MCP-lifecycle-${crypto.randomUUID()}/`;
		await seedMcpManifestRows(restToken, 256, prefix);
		/**
		 * Start a production list request without consuming its response body. The prefix keeps the
		 * result to the seeded rows, so earlier tests in this file cannot turn it into a short error.
		 */
		const request = () =>
			productionWorker.fetch(
				new Request("https://service.test/mcp", {
					method: "POST",
					headers: {
						authorization: `Bearer ${token}`,
						"content-type": "application/json",
						accept: "application/json, text/event-stream",
					},
					body: JSON.stringify({
						jsonrpc: "2.0",
						id: 1,
						method: "tools/call",
						params: {
							name: "list_notes",
							arguments: { prefix, include_url: false },
						},
					}),
				}),
				env,
			);

		const response = await request();
		expect(response.status).toBe(200);
		const reader = response.body?.getReader();
		if (!reader) throw new Error("MCP response has no body");
		try {
			expect(await activeAdmissionStates(clientId)).toEqual(["active"]);
			let chunks = 0;
			for (;;) {
				const item = await reader.read();
				if (item.done) break;
				chunks += 1;
				if (chunks === 1)
					expect(await activeAdmissionStates(clientId)).toEqual(["active"]);
			}
			expect(chunks).toBeGreaterThan(1);
			expect(await activeAdmissionStates(clientId)).toEqual([]);
		} finally {
			await reader.cancel();
		}

		const cancelled = await request();
		const cancelledReader = cancelled.body?.getReader();
		if (!cancelledReader) throw new Error("MCP response has no body");
		try {
			expect(await activeAdmissionStates(clientId)).toEqual(["active"]);
			await cancelledReader.read();
			expect(await activeAdmissionStates(clientId)).toEqual(["active"]);
			await cancelledReader.cancel();
			// A native body observes cancellation at its next write; await cancel does not join cleanup.
			await vi.waitFor(
				async () => expect(await activeAdmissionStates(clientId)).toEqual([]),
				{ timeout: 5_000 },
			);
		} finally {
			await cancelledReader.cancel();
		}
	}, 30_000);

	it("reuses read capacity before delayed durable cleanup", async () => {
		const { token, restToken, clientId } = await issueToken();
		const cleanup = holdReadCleanup(env);
		const auth = { authorization: `Bearer ${token}` };
		const restAuth = { authorization: `Bearer ${restToken}` };
		const restResponses: Response[] = [];
		let mcpResponse: Response | undefined;
		let cancelMcp: Promise<void> | undefined;
		try {
			for (let index = 0; index < 3; index += 1)
				restResponses.push(
					await productionWorker.fetch(
						new Request("https://service.test/v1/manifest", {
							headers: restAuth,
						}),
						cleanup.environment,
					),
				);
			mcpResponse = await productionWorker.fetch(
				new Request("https://service.test/mcp", {
					method: "POST",
					headers: {
						...auth,
						"content-type": "application/json",
						accept: "application/json, text/event-stream",
					},
					body: JSON.stringify({
						jsonrpc: "2.0",
						id: "gated-cleanup-list",
						method: "tools/call",
						params: { name: "list_notes", arguments: {} },
					}),
				}),
				cleanup.environment,
			);
			expect(restResponses.every((response) => response.status === 200)).toBe(
				true,
			);
			expect(mcpResponse.status).toBe(200);
			const reader = mcpResponse.body?.getReader();
			if (!reader) throw new Error("MCP response has no body");
			cancelMcp = reader.cancel();
			await cleanup.reached;
			expect(await activeAdmissionStates(clientId)).toHaveLength(4);
			const competingRest = await productionWorker.fetch(
				new Request("https://service.test/v1/vault", { headers: restAuth }),
				cleanup.environment,
			);
			expect(competingRest.status).toBe(200);
			cleanup.release();
			await competingRest.body?.cancel();
			await cancelMcp;
			// A native body observes cancellation at its next write; await cancel does not join cleanup.
			await vi.waitFor(
				async () =>
					expect(await activeAdmissionStates(clientId)).toHaveLength(3),
				{ timeout: 5_000 },
			);
			const reusedRest = await productionWorker.fetch(
				new Request("https://service.test/v1/vault", { headers: restAuth }),
				cleanup.environment,
			);
			expect(reusedRest.status).toBe(200);
			await reusedRest.body?.cancel();
			const reusedMcp = await productionWorker.fetch(
				new Request("https://service.test/mcp", {
					method: "POST",
					headers: {
						...auth,
						"content-type": "application/json",
						accept: "application/json, text/event-stream",
					},
					body: JSON.stringify({
						jsonrpc: "2.0",
						id: "envelope-released",
						method: "tools/list",
					}),
				}),
				cleanup.environment,
			);
			expect(reusedMcp.status).toBe(200);
			await reusedMcp.text();
		} finally {
			cleanup.release();
			await cancelMcp?.catch(() => undefined);
			for (const response of restResponses)
				await response.body?.cancel().catch(() => undefined);
			await mcpResponse?.body?.cancel().catch(() => undefined);
		}
	}, 30_000);

	// A 30,000 ms bound covers 256 serial writes and preserves hang detection.
	it("keeps four REST reads available while the MCP read pool stays separate", async () => {
		const { token, restToken } = await issueToken();
		await seedMcpManifestRows(
			restToken,
			256,
			`MCP-shared-${crypto.randomUUID()}/`,
		);
		const auth = { authorization: `Bearer ${token}` };
		const restAuth = { authorization: `Bearer ${restToken}` };
		const restResponses: Response[] = [];
		let mcpResponse: Response | undefined;
		try {
			for (let index = 0; index < 4; index += 1)
				restResponses.push(
					await productionWorker.fetch(
						new Request("https://service.test/v1/manifest", {
							headers: restAuth,
						}),
						env,
					),
				);
			mcpResponse = await productionWorker.fetch(
				new Request("https://service.test/mcp", {
					method: "POST",
					headers: {
						...auth,
						"content-type": "application/json",
						accept: "application/json, text/event-stream",
					},
					body: JSON.stringify({
						jsonrpc: "2.0",
						id: 1,
						method: "tools/call",
						params: { name: "list_notes", arguments: {} },
					}),
				}),
				env,
			);
			expect(restResponses.every((response) => response.status === 200)).toBe(
				true,
			);
			expect(mcpResponse.status).toBe(200);
			const limited = await productionWorker.fetch(
				new Request("https://service.test/v1/vault", { headers: restAuth }),
				env,
			);
			expect(limited.status).toBe(429);
			await restResponses[0].body?.cancel();
			const available = await productionWorker.fetch(
				new Request("https://service.test/v1/vault", { headers: restAuth }),
				env,
			);
			expect(available.status).toBe(200);
			await available.body?.cancel();
		} finally {
			for (const response of restResponses.slice(1))
				await response.body?.cancel();
			await mcpResponse?.body?.cancel();
		}
	}, 30_000);

	it("runs all five conditional mutation tools through OAuth and the production DO", async () => {
		const { token, restToken } = await issueToken(
			"vault:read vault:write vault:delete",
		);
		const restAuth = { authorization: `Bearer ${restToken}` };
		const summary = await SELF.fetch("https://service.test/v1/vault", {
			headers: restAuth,
		});
		const { epoch } = (await summary.json()) as { epoch: string };
		const path = "Agents/mcp-mutation-cycle.md";
		/** Send one tool request with the test client's verified bearer token. */
		const call = (name: string, args: Record<string, unknown>) =>
			postMcp(token, {
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name, arguments: args },
			});
		/** Decode the structured mutation receipt from one MCP HTTP response. */
		const result = async (response: Response) =>
			(await response.clone().json()) as {
				result?: { structuredContent?: { epoch?: string; etag?: string } };
			};
		const created = await call("create_note", {
			path,
			content: "first",
			epoch,
		});
		expect(created.status).toBe(200);
		const firstEtag = (await result(created)).result?.structuredContent?.etag;
		expect(firstEtag).toBeTruthy();
		const updated = await call("update_note", {
			path,
			content: "second",
			etag: firstEtag,
		});
		expect(updated.status).toBe(200);
		const secondEtag = (await result(updated)).result?.structuredContent?.etag;
		const staleUpdate = await call("update_note", {
			path,
			content: "stale",
			etag: firstEtag,
		});
		expect(staleUpdate.status).toBe(200);
		expect((await result(staleUpdate)).result?.structuredContent).toMatchObject(
			{ epoch, code: "precondition_failed" },
		);
		expect(
			(await result(staleUpdate)).result?.structuredContent,
		).toHaveProperty("content", "second");
		const staleCreate = await call("create_note", {
			path,
			content: "duplicate",
			epoch: `a${"0".repeat(31)}`,
		});
		expect(staleCreate.status).toBe(200);
		expect((await result(staleCreate)).result?.structuredContent).toMatchObject(
			{ epoch, code: "epoch_mismatch" },
		);
		const appended = await call("append_to_note", {
			path,
			text: " third",
			epoch,
			idempotency_key: "append-key-00001",
		});
		expect(appended.status).toBe(200);
		const thirdEtag = (await result(appended)).result?.structuredContent?.etag;
		const appendRetry = await call("append_to_note", {
			path,
			text: " third",
			epoch,
			idempotency_key: "append-key-00001",
		});
		expect((await result(appendRetry)).result?.structuredContent?.etag).toBe(
			thirdEtag,
		);
		const changedRetry = await call("append_to_note", {
			path,
			text: " changed",
			epoch,
			idempotency_key: "append-key-00001",
		});
		expect(
			(await result(changedRetry)).result?.structuredContent,
		).toMatchObject({
			epoch,
			code: "idempotency_mismatch",
		});
		const secondClient = await issueToken(
			"vault:read vault:write vault:delete",
		);
		const otherClientAppend = await postMcp(secondClient.token, {
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: {
				name: "append_to_note",
				arguments: {
					path,
					text: " third",
					epoch,
					idempotency_key: "append-key-00001",
				},
			},
		});
		expect(otherClientAppend.status).toBe(200);
		const otherClientEtag = (await result(otherClientAppend)).result
			?.structuredContent?.etag;
		expect(otherClientEtag).not.toBe(thirdEtag);
		const deleted = await call("delete_note", { path, etag: otherClientEtag });
		expect(deleted.status).toBe(200);
		const deletedEtag = (await result(deleted)).result?.structuredContent?.etag;
		const restored = await call("restore_note", {
			path,
			source_etag: firstEtag,
			current_etag: deletedEtag,
			as_conflict_copy: true,
		});
		expect(restored.status).toBe(200);
		expect((await result(restored)).result?.structuredContent).toMatchObject({
			epoch,
		});
		expect(secondEtag).not.toBe(firstEtag);
	});

	it("denies delete without delete scope for a read/write grant", async () => {
		const { token } = await issueToken("vault:read vault:write");
		const response = await postMcp(token, {
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: {
				name: "delete_note",
				arguments: { path: "Agents/missing.md", etag: `"${"a".repeat(32)}.1"` },
			},
		});
		expect(response.status).toBe(403);
		expect(response.headers.get("www-authenticate")).toBe(
			'Bearer resource_metadata="https://service.test/.well-known/oauth-protected-resource/mcp"',
		);
		expect(await response.text()).not.toContain("epoch");
	});

	it("keeps a listed path when the bridge rejects its encoded marker", async () => {
		const { token, restToken } = await issueToken(
			"vault:read vault:write vault:delete",
		);
		const path = `Z-review/Report%2Efinal-${crypto.randomUUID()}.md`;
		const restAuth = { authorization: `Bearer ${restToken}` };
		const summary = await SELF.fetch("https://service.test/v1/vault", {
			headers: restAuth,
		});
		const { epoch: initialEpoch } = (await summary.json()) as { epoch: string };
		const created = await SELF.fetch(
			`https://service.test/v1/files/${path.replaceAll("%", "%25")}`,
			{
				method: "PUT",
				headers: {
					...restAuth,
					"If-None-Match": "*",
					"X-Vault-Epoch": initialEpoch,
				},
				body: "report content",
			},
		);
		expect(created.status).toBe(201);
		const createdReceipt = (await created.json()) as { etag: string };

		const response = await postMcp(token, {
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: "list_notes", arguments: { prefix: path } },
		});
		const result = (await response.json()) as {
			result?: {
				structuredContent?: { entries?: { path: string; url?: string }[] };
			};
		};
		const entry = result.result?.structuredContent?.entries?.[0];
		expect(entry?.path).toBe(path);
		expect(entry).not.toHaveProperty("url");

		const current = await SELF.fetch("https://service.test/v1/vault", {
			headers: restAuth,
		});
		const { epoch: currentEpoch } = (await current.json()) as { epoch: string };
		const deleted = await SELF.fetch(
			`https://service.test/v1/files/${path.replaceAll("%", "%25")}`,
			{
				method: "DELETE",
				headers: {
					...restAuth,
					"If-Match": createdReceipt.etag,
					"X-Vault-Epoch": currentEpoch,
				},
			},
		);
		expect(deleted.status).toBe(200);
		await deleted.text();
	});
});
