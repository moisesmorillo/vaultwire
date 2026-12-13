import { env, runInDurableObject } from "cloudflare:test";
import type { McpServer } from "@modelcontextprotocol/server";
import type { SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import type { AuthorizationContext } from "@vaultwire/protocol";
import failuresText from "@worker/../skills/vaultwire/references/failures.md";
import skillText from "@worker/../skills/vaultwire/SKILL.md";
import productionWorker from "@worker/index";
import { bindVaultRoute } from "@worker/infrastructure/durable-object/vault-gateway";
import { R2BlobStore } from "@worker/infrastructure/r2/blobs";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import { clearTestVault } from "@worker/test-fixtures/admission";
import { issueToken } from "@worker/test-fixtures/f2-mcp";
import { TEXT_FIXTURE_EPOCH } from "@worker/test-fixtures/text-files";
import { handleMcpHttp } from "@worker/transport/mcp-http";
import {
	loadVaultwireSkills,
	vaultwireSkills,
} from "@worker/transport/mcp-skills";
import { afterEach, describe, expect, it, vi } from "vitest";

/** The modern protocol revision that carries `capabilities.extensions`. */
const MODERN = "2026-07-28";

/** SEP-2640 extension identifier that the server declares in its capabilities. */
const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";

/** URI of the served skill entry file. */
const SKILL_URI = "skill://vaultwire/SKILL.md";

/** URI of the failure and recovery reference that the skill loads on demand. */
const FAILURES_URI = "skill://vaultwire/references/failures.md";

/** The OAuth provider challenge for a request without a valid bearer token. */
const OAUTH_CHALLENGE =
	'Bearer realm="OAuth", resource_metadata="https://service.test/.well-known/oauth-protected-resource/mcp", scope="vault:read vault:write vault:delete"';

/** The Worker challenge for a token that has no vault scope. */
const MCP_CHALLENGE =
	'Bearer resource_metadata="https://service.test/.well-known/oauth-protected-resource/mcp"';

/** The members of one SEP-2640 skill entry that these tests read. */
interface SkillEntry {
	/** Resource URI of the skill `SKILL.md`. */
	uri: string;
	/** The `SKILL.md` frontmatter as the server parsed it. */
	frontmatter: { name: string; description: string };
	/** Every file of the skill with its digest and size. */
	resources: { uri: string }[];
}

/** One decoded JSON-RPC response body with the members these tests read. */
interface RpcBody {
	result?: Record<string, unknown> & {
		capabilities?: Record<string, unknown> & {
			extensions?: Record<string, unknown>;
		};
		skills?: SkillEntry[];
		skill?: SkillEntry;
		contents?: { uri: string; text?: string }[];
		resources?: { uri: string }[];
		resourceTemplates?: { uriTemplate: string }[];
		tools?: { name: string }[];
		structuredContent?: Record<string, unknown>;
	};
	error?: { code?: number };
}

/** Skills requests that a client sends, with the params that each one needs. */
const SKILL_REQUESTS: [string, Record<string, unknown>][] = [
	["skills/list", {}],
	["skills/get", { uri: SKILL_URI }],
	["resources/read", { uri: SKILL_URI }],
];

/** Build the per-request `_meta` envelope that a 2026-07-28 client sends. */
function envelope() {
	return {
		"io.modelcontextprotocol/protocolVersion": MODERN,
		"io.modelcontextprotocol/clientInfo": { name: "skills-test", version: "1" },
		"io.modelcontextprotocol/clientCapabilities": {},
	};
}

/**
 * Build one 2026-07-28 request with the standard headers. `Mcp-Name` mirrors `params.name`
 * or, for `resources/read`, `params.uri`, as the SDK header table requires.
 */
function modernRequest(
	token: string | undefined,
	method: string,
	params: Record<string, unknown> = {},
): Request {
	const name =
		method === "tools/call"
			? params.name
			: method === "resources/read"
				? params.uri
				: undefined;
	return new Request("https://service.test/mcp", {
		method: "POST",
		headers: {
			...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": MODERN,
			"mcp-method": method,
			...(typeof name === "string" ? { "mcp-name": name } : {}),
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method,
			params: { ...params, _meta: envelope() },
		}),
	});
}

/** Build one 2025-era request with the version header and no envelope. */
function legacyRequest(
	token: string | undefined,
	method: string,
	params: Record<string, unknown> = {},
	version = "2025-11-25",
): Request {
	return new Request("https://service.test/mcp", {
		method: "POST",
		headers: {
			...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": version,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
}

/** Send one request to the production Worker and read the whole body. */
async function send(request: Request): Promise<Response> {
	const response = await productionWorker.fetch(request, env);
	const text = await response.text();
	return new Response(response.status === 202 ? null : text, {
		status: response.status,
		headers: response.headers,
	});
}

/**
 * Serve one request through `handleMcpHttp` with a synthetic identity, a fresh Vault object,
 * and an injected skill catalog resolver. The provider OAuth layer is not part of this path.
 */
async function direct(
	request: Request,
	scopes: AuthorizationContext["scopes"],
	resolveSkills?: Parameters<typeof handleMcpHttp>[5],
): Promise<Response> {
	const stub = env.VAULTS.get(env.VAULTS.idFromName("mcp-skills.invalid"));
	await runInDurableObject(stub, (_instance, state) => {
		clearTestVault(state.storage);
		initializeVaultStorage(
			state.storage,
			() => TEXT_FIXTURE_EPOCH,
			() => Date.now(),
		);
	});
	const identity: AuthorizationContext = {
		client_id: "skills-agent",
		grant_id: "skills-grant",
		scopes,
	};
	const response = await handleMcpHttp(
		request,
		env,
		async () => identity,
		() => bindVaultRoute(stub, "mcp"),
		() => new R2BlobStore(env.R2_BUCKET),
		resolveSkills,
	);
	const text = await response.text();
	return new Response(response.status === 202 ? null : text, {
		status: response.status,
		headers: response.headers,
	});
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("MCP skills extension (2026-07-28)", () => {
	it("declares the extension and resources in server/discover", async () => {
		const { token } = await issueToken();
		const response = await send(modernRequest(token, "server/discover"));
		expect(response.status).toBe(200);
		const body = (await response.json()) as RpcBody;
		expect(body.result?.capabilities).toEqual({
			tools: { listChanged: false },
			resources: { listChanged: false },
			extensions: { [SKILLS_EXTENSION]: { directoryRead: true } },
		});
	});

	it("lists, gets, and reads the vaultwire skill with the default cache hint", async () => {
		const { token } = await issueToken();
		const listed = (await (
			await send(modernRequest(token, "skills/list"))
		).json()) as RpcBody;
		expect(
			listed.result?.skills?.map((skill) => [
				skill.frontmatter.name,
				skill.uri,
			]),
		).toEqual([["vaultwire", SKILL_URI]]);
		expect(
			listed.result?.skills?.[0]?.resources.map((file) => file.uri).sort(),
		).toEqual([SKILL_URI, FAILURES_URI]);
		expect(listed.result).toMatchObject({ ttlMs: 0, cacheScope: "private" });

		const got = (await (
			await send(modernRequest(token, "skills/get", { uri: SKILL_URI }))
		).json()) as RpcBody;
		expect(got.result?.skill).toEqual(listed.result?.skills?.[0]);

		const read = (await (
			await send(modernRequest(token, "resources/read", { uri: SKILL_URI }))
		).json()) as RpcBody;
		expect(read.result?.contents?.[0]?.uri).toBe(SKILL_URI);
		expect(read.result?.contents?.[0]?.text).toBe(skillText);

		const reference = (await (
			await send(modernRequest(token, "resources/read", { uri: FAILURES_URI }))
		).json()) as RpcBody;
		expect(reference.result?.contents?.[0]?.uri).toBe(FAILURES_URI);
		expect(reference.result?.contents?.[0]?.text).toBe(failuresText);
	});

	it.each(SKILL_REQUESTS)(
		"refuses an anonymous %s in both eras with the bearer challenge",
		async (method, params) => {
			for (const request of [
				modernRequest(undefined, method, params),
				legacyRequest(undefined, method, params),
			]) {
				const response = await send(request);
				expect(response.status, method).toBe(401);
				expect(response.headers.get("www-authenticate")).toBe(OAUTH_CHALLENGE);
			}
		},
	);

	it.each(SKILL_REQUESTS)(
		"refuses %s for a revoked grant in both eras",
		async (method, params) => {
			const { token, clientId } = await issueToken();
			const vault = env.VAULTS.get(
				env.VAULTS.idFromName(env.VAULT_OBJECT_NAME ?? ""),
			);
			await vault.revokeClient("synthetic-owner", clientId);
			for (const request of [
				modernRequest(token, method, params),
				legacyRequest(token, method, params),
			]) {
				const response = await send(request);
				expect(response.status, method).toBe(401);
				expect(response.headers.get("www-authenticate")).toBeNull();
			}
		},
	);

	it.each(SKILL_REQUESTS)(
		"refuses %s without a vault scope in both eras",
		async (method, params) => {
			for (const request of [
				modernRequest("synthetic", method, params),
				legacyRequest("synthetic", method, params),
			]) {
				const response = await direct(request, []);
				expect(response.status, method).toBe(403);
				expect(await response.json()).toEqual({ error: "forbidden_scope" });
				expect(response.headers.get("www-authenticate")).toBe(MCP_CHALLENGE);
			}
		},
	);
});

describe("MCP skills resources (2026-07-28)", () => {
	it("lists the skill file, the skill template, and the skill directory", async () => {
		const { token } = await issueToken();
		const resources = (await (
			await send(modernRequest(token, "resources/list"))
		).json()) as RpcBody;
		expect(resources.result?.resources?.map((entry) => entry.uri)).toEqual([
			SKILL_URI,
		]);

		const templates = (await (
			await send(modernRequest(token, "resources/templates/list"))
		).json()) as RpcBody;
		expect(
			templates.result?.resourceTemplates?.map((entry) => entry.uriTemplate),
		).toEqual(["skill://{+path}"]);

		const directory = (await (
			await send(
				modernRequest(token, "resources/directory/read", {
					uri: "skill://vaultwire",
				}),
			)
		).json()) as RpcBody;
		expect(
			directory.result?.resources?.map((entry) => entry.uri).sort(),
		).toEqual([SKILL_URI, "skill://vaultwire/references"]);

		const references = (await (
			await send(
				modernRequest(token, "resources/directory/read", {
					uri: "skill://vaultwire/references",
				}),
			)
		).json()) as RpcBody;
		expect(references.result?.resources?.map((entry) => entry.uri)).toEqual([
			FAILURES_URI,
		]);
	});

	it("loads the production catalog once per isolate", () => {
		expect(vaultwireSkills()).toBe(vaultwireSkills());
	});
});

describe("2025-era MCP traffic has no skills", () => {
	it("declares no extensions and no resources, and refuses skills/list", async () => {
		const { token } = await issueToken();
		const initialized = (await (
			await send(
				legacyRequest(token, "initialize", {
					protocolVersion: "2025-11-25",
					capabilities: {},
					clientInfo: { name: "legacy-test", version: "1" },
				}),
			)
		).json()) as RpcBody;
		expect(initialized.result?.capabilities).toEqual({
			tools: { listChanged: true },
		});
		const listed = (await (
			await send(legacyRequest(token, "skills/list"))
		).json()) as RpcBody;
		expect(listed.error?.code).toBe(-32601);
		for (const [method, params] of [
			["resources/read", { uri: SKILL_URI }],
			["resources/list", {}],
		] as const) {
			const refused = (await (
				await send(legacyRequest(token, method, params))
			).json()) as RpcBody;
			expect(refused.error?.code, method).toBe(-32601);
		}
	});
});

describe("MCP skills fail open", () => {
	it("serves tools without the extension when the catalog does not load, and logs one content-free line", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const failing = loadVaultwireSkills({
			"vaultwire/SKILL.md": "This file has no frontmatter.",
		});
		/** Return the same failed load for each request, as the isolate cache does. */
		const resolveSkills = () => failing;
		const scopes: AuthorizationContext["scopes"] = ["vault:read"];

		const discovered = (await (
			await direct(
				modernRequest("synthetic", "server/discover"),
				scopes,
				resolveSkills,
			)
		).json()) as RpcBody;
		expect(discovered.result?.capabilities).toEqual({
			tools: { listChanged: false },
		});

		const tools = (await (
			await direct(
				modernRequest("synthetic", "tools/list"),
				scopes,
				resolveSkills,
			)
		).json()) as RpcBody;
		expect(tools.result?.tools?.length).toBeGreaterThan(0);

		const listed = (await (
			await direct(
				modernRequest("synthetic", "tools/call", {
					name: "list_notes",
					arguments: { include_url: false },
				}),
				scopes,
				resolveSkills,
			)
		).json()) as RpcBody;
		expect(listed.result?.structuredContent).toMatchObject({
			epoch: TEXT_FIXTURE_EPOCH,
		});

		const skills = await direct(
			modernRequest("synthetic", "skills/list"),
			scopes,
			resolveSkills,
		);
		expect(skills.status).toBe(404);
		expect(((await skills.json()) as RpcBody).error?.code).toBe(-32601);

		expect(errors.mock.calls).toEqual([
			[JSON.stringify({ event: "mcp_skills_unavailable" })],
		]);
	});

	it("serves tools on a fresh server when the extension attach throws, and logs one content-free line for that extension", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		/** Extension stub that changes the server, then throws, like a partly applied attach. */
		const broken = {
			/** Declare the extension on the server, then throw before the attach completes. */
			attach(server: McpServer) {
				server.server.registerCapabilities({
					extensions: { [SKILLS_EXTENSION]: {} },
				});
				throw new Error("synthetic attach failure");
			},
		} as unknown as SkillsExtension;
		/** Return the broken extension for each request. */
		const resolveSkills = async () => broken;
		const scopes: AuthorizationContext["scopes"] = ["vault:read"];

		const discovered = (await (
			await direct(
				modernRequest("synthetic", "server/discover"),
				scopes,
				resolveSkills,
			)
		).json()) as RpcBody;
		expect(discovered.result?.capabilities).toEqual({
			tools: { listChanged: false },
		});
		const tools = (await (
			await direct(
				modernRequest("synthetic", "tools/list"),
				scopes,
				resolveSkills,
			)
		).json()) as RpcBody;
		expect(tools.result?.tools?.length).toBeGreaterThan(0);
		const listed = (await (
			await direct(
				modernRequest("synthetic", "tools/call", {
					name: "list_notes",
					arguments: { include_url: false },
				}),
				scopes,
				resolveSkills,
			)
		).json()) as RpcBody;
		expect(listed.result?.structuredContent).toMatchObject({
			epoch: TEXT_FIXTURE_EPOCH,
		});
		expect(errors.mock.calls).toEqual([
			[JSON.stringify({ event: "mcp_skills_unavailable" })],
		]);
	});
});
