import { env } from "cloudflare:test";
import { tryAcquireReadSlot } from "@worker/application/read-budget";
import productionWorker from "@worker/index";
import { issueToken } from "@worker/test-fixtures/f2-mcp";
import { afterEach, describe, expect, it, vi } from "vitest";

/** The modern protocol revision that uses per-request `_meta` instead of `initialize`. */
const MODERN = "2026-07-28";

/** The 2025-era versions that the owner requires to keep their current behavior. */
const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;

/** Every tool that `/mcp` registers, in registration order. */
const TOOL_NAMES = [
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
];

/** The OAuth provider challenge for a request without a valid bearer token. */
const OAUTH_CHALLENGE =
	'Bearer realm="OAuth", resource_metadata="https://service.test/.well-known/oauth-protected-resource/mcp", scope="vault:read vault:write vault:delete"';

/** The Worker challenge for a token that lacks the scope of the requested operation. */
const MCP_CHALLENGE =
	'Bearer resource_metadata="https://service.test/.well-known/oauth-protected-resource/mcp"';

/** Server identity for 2025-11-25 and later with the configured public origin. */
const FULL_SERVER_INFO = {
	name: "vaultwire",
	version: "1.0.0",
	title: "Vaultwire",
	description:
		"Your Obsidian vault as long-term memory for AI agents. Search, read, and write notes with revision-safe edits, history, and restore. Agents keep their memory and daily logs under Agents/.",
	websiteUrl: "https://service.test",
	icons: [
		{
			src: "https://service.test/favicon.png?v=1",
			mimeType: "image/png",
			sizes: ["512x512"],
		},
		{
			src: "https://service.test/favicon.svg?v=1",
			mimeType: "image/svg+xml",
			sizes: ["any"],
		},
	],
};

/** One decoded JSON-RPC response body with the members these tests read. */
interface RpcBody {
	id?: unknown;
	result?: Record<string, unknown> & {
		_meta?: Record<string, unknown>;
		structuredContent?: Record<string, unknown>;
		content?: { type: string; text: string }[];
		tools?: { name: string }[];
	};
	error?: { code?: number; message?: string; data?: Record<string, unknown> };
}

/**
 * Read the whole response body and return an equal buffered response. A test that fails
 * before it reads a body would otherwise keep the Worker admission slot and turn later
 * requests into 429 answers.
 */
async function buffered(response: Response): Promise<Response> {
	const text = await response.text();
	return new Response(response.status === 202 ? null : text, {
		status: response.status,
		headers: response.headers,
	});
}

/** Send one POST to the production Worker in this isolate, so spies and slots apply. */
async function post(
	token: string | undefined,
	body: unknown,
	headers: Record<string, string> = {},
	bindings: typeof env = env,
): Promise<Response> {
	return buffered(
		await productionWorker.fetch(
			new Request("https://service.test/mcp", {
				method: "POST",
				headers: {
					...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
					...headers,
				},
				body: JSON.stringify(body),
			}),
			bindings,
		),
	);
}

/** Build the per-request `_meta` envelope that a 2026-07-28 client sends. */
function envelope(revision = MODERN) {
	return {
		"io.modelcontextprotocol/protocolVersion": revision,
		"io.modelcontextprotocol/clientInfo": {
			name: "era-test",
			version: "1.0.0",
		},
		"io.modelcontextprotocol/clientCapabilities": {},
	};
}

/**
 * Send one 2026-07-28 request with the standard headers. `headers` overrides or, with an
 * empty string value, removes one standard header.
 */
function postModern(
	token: string | undefined,
	method: string,
	params: Record<string, unknown> = {},
	headers: Record<string, string> = {},
	bindings: typeof env = env,
	revision = MODERN,
): Promise<Response> {
	const name =
		typeof params.name === "string"
			? { "mcp-name": params.name }
			: ({} as Record<string, string>);
	const merged: Record<string, string> = {
		"mcp-protocol-version": revision,
		"mcp-method": method,
		...name,
		...headers,
	};
	for (const [key, value] of Object.entries(merged))
		if (value === "") delete merged[key];
	return post(
		token,
		{
			jsonrpc: "2.0",
			id: 1,
			method,
			params: { ...params, _meta: envelope(revision) },
		},
		merged,
		bindings,
	);
}

/** Send one `tools/call` on the 2026-07-28 path. */
function callModern(
	token: string,
	name: string,
	args: Record<string, unknown>,
): Promise<Response> {
	return postModern(token, "tools/call", { name, arguments: args });
}

/** Send one `tools/call` on the 2025 path with the version header. */
function callLegacy(
	token: string,
	version: string,
	name: string,
	args: Record<string, unknown>,
): Promise<Response> {
	return post(
		token,
		{
			jsonrpc: "2.0",
			id: 7,
			method: "tools/call",
			params: { name, arguments: args },
		},
		{ "mcp-protocol-version": version },
	);
}

/** Read the current vault epoch through the REST token of the same client. */
async function currentEpoch(restToken: string): Promise<string> {
	const summary = await productionWorker.fetch(
		new Request("https://service.test/v1/vault", {
			headers: { authorization: `Bearer ${restToken}` },
		}),
		env,
	);
	return ((await summary.json()) as { epoch: string }).epoch;
}

/** Create one note through REST and return its ETag. */
async function seedNote(
	restToken: string,
	path: string,
	content: string,
): Promise<string> {
	const epoch = await currentEpoch(restToken);
	const created = await productionWorker.fetch(
		new Request(`https://service.test/v1/files/${path}`, {
			method: "PUT",
			headers: {
				authorization: `Bearer ${restToken}`,
				"If-None-Match": "*",
				"X-Vault-Epoch": epoch,
			},
			body: content,
		}),
		env,
	);
	expect(created.status).toBe(201);
	await created.text();
	return created.headers.get("etag") ?? "";
}

/**
 * Replace values that change between runs with stable markers, so a snapshot that the
 * unchanged code recorded proves the same wire bytes after the change.
 */
function stableWire(status: number, text: string, epoch: string): string {
	return `${status} ${text
		.replaceAll(epoch, "<epoch>")
		.replace(/\\"[0-9a-f]{16,}[^"\\]*\\"/g, '\\"<etag>\\"')
		.replace(/"[0-9a-f]{16,}[^"]*"/g, '"<etag>"')
		.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, "<time>")}`;
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("2025-era MCP traffic keeps its current wire behavior", () => {
	it.each(LEGACY_VERSIONS)(
		"serves initialize, tools, receipts, and errors for %s exactly as before",
		async (version) => {
			const { token, restToken } = await issueToken(
				"vault:read vault:write vault:delete",
			);
			const path = `Agents/eras/legacy-${version}.md`;
			const etag = await seedNote(restToken, path, "legacy era body");
			const epoch = await currentEpoch(restToken);
			const wire: string[] = [];
			/** Record one response as stable text for the era snapshot. */
			const record = async (response: Response) =>
				wire.push(stableWire(response.status, await response.text(), epoch));

			await record(
				await post(token, {
					jsonrpc: "2.0",
					id: 1,
					method: "initialize",
					params: {
						protocolVersion: version,
						capabilities: {},
						clientInfo: { name: "legacy-test", version: "1" },
					},
				}),
			);
			const headers = { "mcp-protocol-version": version };
			await record(
				await post(
					token,
					{ jsonrpc: "2.0", method: "notifications/initialized" },
					headers,
				),
			);
			await record(
				await post(
					token,
					{ jsonrpc: "2.0", id: 2, method: "tools/list" },
					headers,
				),
			);
			await record(
				await callLegacy(token, version, "read_note", {
					path,
					include_url: false,
				}),
			);
			await record(
				await callLegacy(token, version, "update_note", {
					path,
					content: "next",
					etag: '"0000000000000000000000000000000000000000000000000000000000000000"',
				}),
			);
			await record(
				await callLegacy(token, version, "update_note", {
					path,
					content: "next",
					etag,
				}),
			);
			await record(
				await callLegacy(token, version, "update_note", {
					path,
					content: "stale",
					etag,
				}),
			);
			await record(
				await callLegacy(token, version, "append_to_note", {
					path,
					text: " tail",
					epoch,
				}),
			);
			await record(
				await callLegacy(token, version, "read_note", {
					path,
					offset: 1_000_001,
				}),
			);
			await record(
				await post(
					token,
					{ jsonrpc: "2.0", id: 3, method: "server/discover" },
					headers,
				),
			);
			expect(wire).toMatchSnapshot();
		},
	);

	it.each(LEGACY_VERSIONS)(
		"returns the %s initialize identity, capabilities, and instructions",
		async (version) => {
			const { token } = await issueToken();
			const response = await post(token, {
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: {
					protocolVersion: version,
					capabilities: {},
					clientInfo: { name: "legacy-test", version: "1" },
				},
			});
			expect(response.status).toBe(200);
			const body = (await response.json()) as RpcBody;
			const expectedInfo =
				version === "2025-03-26"
					? { name: "vaultwire", version: "1.0.0" }
					: version === "2025-06-18"
						? { name: "vaultwire", version: "1.0.0", title: "Vaultwire" }
						: FULL_SERVER_INFO;
			expect(body.result?.protocolVersion).toBe(version);
			expect(body.result?.serverInfo).toEqual(expectedInfo);
			expect(body.result?.capabilities).toEqual({
				tools: { listChanged: true },
			});
			expect(body.result?.instructions).toContain("Agents/Log/YYYY-MM-DD.md");
			expect(body.result).not.toHaveProperty("resultType");
			expect(body.result).not.toHaveProperty("_meta");
		},
	);

	it("keeps the old refusals for an unknown header, GET, DELETE, and a missing token", async () => {
		const { token } = await issueToken();
		const unknown = await post(
			token,
			{ jsonrpc: "2.0", id: 1, method: "tools/list" },
			{ "mcp-protocol-version": "2099-01-01" },
		);
		expect(unknown.status).toBe(400);
		expect(await unknown.json()).toEqual({
			error: "unsupported_protocol_version",
		});
		for (const method of ["GET", "DELETE"]) {
			const refused = await buffered(
				await productionWorker.fetch(
					new Request("https://service.test/mcp", {
						method,
						headers: { authorization: `Bearer ${token}` },
					}),
					env,
				),
			);
			expect(refused.status, method).toBe(405);
			expect(refused.headers.get("allow")).toBe("POST");
		}
		const anonymous = await post(undefined, {
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: {
				protocolVersion: "2025-11-25",
				capabilities: {},
				clientInfo: { name: "anonymous", version: "1" },
			},
		});
		expect(anonymous.status).toBe(401);
		expect(anonymous.headers.get("www-authenticate")).toBe(OAUTH_CHALLENGE);
	});
});

describe("2026-07-28 MCP traffic", () => {
	it("answers server/discover without initialize", async () => {
		const { token } = await issueToken();
		const response = await postModern(token, "server/discover");
		expect(response.status).toBe(200);
		const body = (await response.json()) as RpcBody;
		expect(body.error).toBeUndefined();
		expect(body.result).toMatchObject({
			resultType: "complete",
			supportedVersions: [MODERN],
			capabilities: { tools: { listChanged: false } },
			ttlMs: 0,
			cacheScope: "private",
		});
		expect(body.result?.instructions).toContain("Agents/Log/YYYY-MM-DD.md");
		expect(body.result?._meta?.["io.modelcontextprotocol/serverInfo"]).toEqual(
			FULL_SERVER_INFO,
		);
	});

	it("applies the configured branding to the 2026-07-28 server identity", async () => {
		const { token } = await issueToken();
		const response = await postModern(
			token,
			"server/discover",
			{},
			{},
			{
				...env,
				MCP_SERVER_TITLE: " Team Vault ",
				MCP_SERVER_DESCRIPTION: "A shared vault for agents.",
			},
		);
		const body = (await response.json()) as RpcBody;
		expect(body.result?._meta?.["io.modelcontextprotocol/serverInfo"]).toEqual({
			...FULL_SERVER_INFO,
			title: "Team Vault",
			description: "A shared vault for agents.",
		});
	});

	it("lists every tool and runs reads, receipts, and tool errors without initialize", async () => {
		const { token, restToken } = await issueToken(
			"vault:read vault:write vault:delete",
		);
		const listed = await postModern(token, "tools/list");
		expect(listed.status).toBe(200);
		const listBody = (await listed.json()) as RpcBody;
		expect(listBody.result?.tools?.map((tool) => tool.name)).toEqual(
			TOOL_NAMES,
		);
		expect(listBody.result).toMatchObject({
			resultType: "complete",
			ttlMs: 0,
			cacheScope: "private",
		});

		const epoch = await currentEpoch(restToken);
		const path = "Agents/eras/modern.md";
		const created = (await (
			await callModern(token, "create_note", {
				path,
				content: "modern body",
				epoch,
			})
		).json()) as RpcBody;
		expect(created.result?.structuredContent).toMatchObject({ epoch });
		const etag = String(created.result?.structuredContent?.etag);
		expect(created.result?.content?.[0]?.text).toBe(
			JSON.stringify({ epoch, etag }),
		);
		expect(
			created.result?._meta?.["io.modelcontextprotocol/serverInfo"],
		).toEqual(FULL_SERVER_INFO);

		const read = (await (
			await callModern(token, "read_note", { path, include_url: false })
		).json()) as RpcBody;
		expect(read.result?.structuredContent).toMatchObject({
			epoch,
			etag,
			content: "modern body",
		});
		expect(read.result?.content).toEqual([]);

		const updated = (await (
			await callModern(token, "update_note", { path, content: "next", etag })
		).json()) as RpcBody;
		const nextEtag = String(updated.result?.structuredContent?.etag);
		expect(nextEtag).not.toBe(etag);
		const stale = (await (
			await callModern(token, "update_note", {
				path,
				content: "stale",
				etag,
			})
		).json()) as RpcBody;
		expect(stale.result?.isError).toBe(true);
		expect(stale.result?.structuredContent).toMatchObject({
			epoch,
			code: "precondition_failed",
			content: "next",
		});
		expect(stale.result?.content?.[0]?.text).toMatch(/^precondition_failed: /);
		expect(stale.result?.content?.[0]?.text).toContain(
			'"content_omitted":true',
		);

		const invalid = (await (
			await callModern(token, "read_note", { path, offset: 1_000_001 })
		).json()) as RpcBody;
		expect(invalid.result?.isError).toBe(true);
		expect(invalid.result?.structuredContent).toEqual({
			epoch,
			code: "invalid_request",
			message: "Tool input failed canonical schema validation.",
		});
		expect(invalid.result?.resultType).toBe("complete");

		for (const [name, args] of [
			["list_notes", { prefix: "Agents/eras/", include_url: false }],
			["search_notes", { query: "modern", include_url: false }],
			["query_notes", { prefix: "Agents/eras/", include_url: false }],
			["read_notes", { items: [{ path }], include_url: false }],
			["get_history", { path }],
			["list_bases", {}],
			["validate_base", { content: "views: []\n" }],
		] as const) {
			const result = (await (
				await callModern(token, name, args)
			).json()) as RpcBody;
			expect(result.error, name).toBeUndefined();
			expect(result.result?.structuredContent, name).toMatchObject({ epoch });
		}
		const deleted = (await (
			await callModern(token, "delete_note", { path, etag: nextEtag })
		).json()) as RpcBody;
		expect(deleted.result?.structuredContent).toMatchObject({ epoch });
	});

	it("sends the same general vault usage rules in both eras within 2,048 characters", async () => {
		const { token } = await issueToken();
		const discovered = (await (
			await postModern(token, "server/discover")
		).json()) as RpcBody;
		const initialized = (await (
			await post(token, {
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: {
					protocolVersion: "2025-11-25",
					capabilities: {},
					clientInfo: { name: "legacy-test", version: "1" },
				},
			})
		).json()) as RpcBody;
		const instructions = String(discovered.result?.instructions);
		expect(initialized.result?.instructions).toBe(instructions);
		expect(instructions.length).toBeLessThanOrEqual(2_048);
		expect(instructions).not.toContain(
			"After each write, read the note again to verify the change.",
		);
		for (const rule of [
			"Agents/Log/YYYY-MM-DD.md",
			"created and source",
			"Search before you create",
			"Read only the notes that the task needs",
			"read_notes",
			"exact ETag",
			"After a partial edit, check changes, or its text summary when you see no structuredContent.",
			"Read the note again when changes is absent, replayed, superseded, or unclear, or when truncated lost a region.",
			"After other writes, read the note to verify.",
			"When a write result fails output schema validation, the write can already be in the vault.",
			"Read the note before you retry, and keep the same key and arguments.",
			"Then ask the user to start a new session.",
			"precondition_failed",
			"Never force",
			"fresh idempotency key",
			"Receipts last 30 days",
			"Ask the user before you delete",
			"get_history",
			"restore_note",
			"as_conflict_copy true when the note still exists",
			"Use only the url that a tool returns",
			"Never build a URL",
			"give the path",
			"validate_base",
			"vaultwire skill",
			"When a result has guide, read each guide in its chain in full with read_notes before you change notes there.",
			"Pass their guide_token values in guide_tokens.",
			"When guide.problems is not empty, do not write there, and tell the user that the owner must fix the guide.",
		])
			expect(instructions, rule).toContain(rule);
	});

	it("describes frontmatter skipping and the delete scope in the tool text", async () => {
		const { token } = await issueToken();
		const listed = (await (await postModern(token, "tools/list")).json()) as {
			result?: { tools?: { name: string; description?: string }[] };
		};
		/** Return the listed description of one tool, or an empty string when the tool is missing. */
		const description = (name: string) =>
			listed.result?.tools?.find((tool) => tool.name === name)?.description ??
			"";
		expect(description("append_under_heading")).toContain("frontmatter");
		expect(description("append_under_heading")).toContain(
			"Only body headings count",
		);
		expect(description("delete_note")).toContain("Requires vault:delete.");
	});

	it("keeps the idempotency-key status for an append without a key", async () => {
		const { token, restToken } = await issueToken();
		const epoch = await currentEpoch(restToken);
		const path = "Agents/eras/append-key.md";
		await seedNote(restToken, path, "append base");
		const legacy = await callLegacy(token, "2025-11-25", "append_to_note", {
			path,
			text: " tail",
			epoch,
		});
		const modern = await callModern(token, "append_to_note", {
			path,
			text: " tail",
			epoch,
		});
		expect(modern.status).toBe(legacy.status);
		const legacyBody = (await legacy.json()) as RpcBody;
		const modernBody = (await modern.json()) as RpcBody;
		expect(modernBody.result?.structuredContent).toEqual(
			legacyBody.result?.structuredContent,
		);
		expect(modernBody.result?.structuredContent?.code).toBe(
			"idempotency_key_required",
		);
		expect(modernBody.result?.resultType).toBe("complete");
		expect(
			modernBody.result?._meta?.["io.modelcontextprotocol/serverInfo"],
		).toEqual(FULL_SERVER_INFO);
	});

	it("keeps the -32020 status for an append without a key and a wrong Mcp-Name", async () => {
		const { token, restToken } = await issueToken();
		const epoch = await currentEpoch(restToken);
		const response = await postModern(
			token,
			"tools/call",
			{
				name: "append_to_note",
				arguments: { path: "Agents/eras/append-key.md", text: " x", epoch },
			},
			{ "mcp-name": "read_note" },
		);
		expect(response.status).toBe(400);
		expect(((await response.json()) as RpcBody).error?.code).toBe(-32020);
	});

	it.each([
		[
			"a wrong Mcp-Method",
			"server/discover",
			{},
			{ "mcp-method": "tools/list" },
		],
		[
			"a wrong Mcp-Name",
			"tools/call",
			{ name: "list_notes", arguments: {} },
			{ "mcp-name": "read_note" },
		],
		["a missing Mcp-Method", "tools/list", {}, { "mcp-method": "" }],
		[
			"a missing MCP-Protocol-Version",
			"tools/list",
			{},
			{ "mcp-protocol-version": "" },
		],
	])(
		"refuses %s with 400 and -32020",
		async (_label, method, params, headers) => {
			const { token } = await issueToken();
			const response = await postModern(token, method, params, headers);
			expect(response.status).toBe(400);
			expect(((await response.json()) as RpcBody).error?.code).toBe(-32020);
		},
	);

	it("refuses an unsupported modern revision with -32022 and the supported versions", async () => {
		const { token } = await issueToken();
		const response = await postModern(
			token,
			"server/discover",
			{},
			{},
			env,
			"2099-01-01",
		);
		expect(response.status).toBe(400);
		const body = (await response.json()) as RpcBody;
		expect(body.error?.code).toBe(-32022);
		expect(body.error?.data?.supported).toContain(MODERN);
	});

	it("refuses a 2026-07-28 header without an envelope with the SDK -32602 body", async () => {
		const { token } = await issueToken();
		const response = await post(
			token,
			{ jsonrpc: "2.0", id: 1, method: "server/discover" },
			{ "mcp-protocol-version": MODERN, "mcp-method": "server/discover" },
		);
		expect(response.status).toBe(400);
		expect(((await response.json()) as RpcBody).error?.code).toBe(-32602);
	});

	it.each(["unknown/method", "subscriptions/listen"])(
		"answers %s with 404 and -32601",
		async (method) => {
			const { token } = await issueToken();
			const response = await postModern(token, method, {
				notifications: { toolsListChanged: true },
			});
			expect(response.status).toBe(404);
			expect(((await response.json()) as RpcBody).error?.code).toBe(-32601);
		},
	);

	it("acknowledges a modern notification with 202", async () => {
		const { token } = await issueToken();
		const response = await post(
			token,
			{
				jsonrpc: "2.0",
				method: "notifications/cancelled",
				params: { requestId: 9, _meta: envelope() },
			},
			{
				"mcp-protocol-version": MODERN,
				"mcp-method": "notifications/cancelled",
			},
		);
		expect(response.status).toBe(202);
	});

	it("keeps the bearer challenge, scope refusal, and revocation for 2026-07-28 requests", async () => {
		const anonymous = await postModern(undefined, "server/discover");
		expect(anonymous.status).toBe(401);
		expect(anonymous.headers.get("www-authenticate")).toBe(OAUTH_CHALLENGE);

		const { token, restToken, clientId } = await issueToken("vault:read");
		const epoch = await currentEpoch(restToken);
		const refused = await callModern(token, "create_note", {
			path: "Agents/eras/scope.md",
			content: "x",
			epoch,
		});
		expect(refused.status).toBe(403);
		expect(await refused.json()).toEqual({ error: "forbidden_scope" });
		expect(refused.headers.get("www-authenticate")).toBe(MCP_CHALLENGE);

		const vault = env.VAULTS.get(env.VAULTS.idFromName(env.VAULT_OBJECT_NAME!));
		await vault.revokeClient("synthetic-owner", clientId);
		const revoked = await postModern(token, "tools/list");
		expect(revoked.status).toBe(401);
		expect(revoked.headers.get("www-authenticate")).toBeNull();
	});

	it("applies the MCP read slot to 2026-07-28 read tools", async () => {
		const { token } = await issueToken();
		const leases = [];
		for (;;) {
			const lease = tryAcquireReadSlot("mcp");
			if (lease === undefined) break;
			leases.push(lease);
		}
		try {
			const response = await callModern(token, "list_notes", {});
			expect(response.status).toBe(429);
			expect(response.headers.get("retry-after")).not.toBeNull();
		} finally {
			for (const lease of leases) lease();
		}
	});

	it("writes no mcp_discover line for a refused discover probe", async () => {
		const { token } = await issueToken();
		const info = vi.spyOn(console, "info").mockImplementation(() => {});
		const mismatch = await postModern(
			token,
			"server/discover",
			{},
			{ "mcp-method": "tools/list" },
		);
		expect(mismatch.status).toBe(400);
		const unsupported = await postModern(
			token,
			"server/discover",
			{},
			{},
			env,
			"2099-01-01",
		);
		expect(unsupported.status).toBe(400);
		expect(info).not.toHaveBeenCalled();
	});

	it("writes one sanitized mcp_discover line and no initialize line", async () => {
		const { token } = await issueToken();
		const info = vi.spyOn(console, "info").mockImplementation(() => {});
		const response = await post(
			token,
			{
				jsonrpc: "2.0",
				id: 1,
				method: "server/discover",
				params: {
					_meta: {
						...envelope(),
						"io.modelcontextprotocol/clientInfo": {
							name: " Claude-User\u0000\n",
							version: "2.0 ",
						},
					},
				},
			},
			{ "mcp-protocol-version": MODERN, "mcp-method": "server/discover" },
		);
		expect(response.status).toBe(200);
		const lines = info.mock.calls.map(([line]) => JSON.parse(String(line)));
		expect(lines).toEqual([
			{
				event: "mcp_discover",
				protocol_version: MODERN,
				requested_protocol_version: MODERN,
				client_name: "Claude-User",
				client_version: "2.0",
			},
		]);
	});
});
