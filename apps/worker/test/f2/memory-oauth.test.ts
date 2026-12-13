import {
	createExecutionContext,
	env,
	runInDurableObject,
	waitOnExecutionContext,
} from "cloudflare:test";
import type { Env } from "@worker/env";
import productionWorker from "@worker/index";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Origin of the local test service. */
const ORIGIN = "https://service.test";
/** Canonical URI of the memory protected resource. */
const MEMORY_RESOURCE = `${ORIGIN}/memory`;
/** Redirect URI that every synthetic client registers. */
const REDIRECT = "https://flow.test/callback";

let ownerKeyPair: Awaited<ReturnType<typeof generateKeyPair>> | undefined;
let ownerJwk: Awaited<ReturnType<typeof exportJWK>> | undefined;

afterEach(() => {
	vi.unstubAllGlobals();
});

/** Sign a local Access assertion and serve its public key through a stubbed JWKS fetch. */
async function ownerAssertion(): Promise<string> {
	ownerKeyPair ??= await generateKeyPair("RS256");
	ownerJwk ??= await exportJWK(ownerKeyPair.publicKey);
	vi.stubGlobal(
		"fetch",
		vi.fn(async () =>
			Response.json({
				keys: [{ ...ownerJwk, kid: "f2-owner", alg: "RS256", use: "sig" }],
			}),
		),
	);
	return new SignJWT({})
		.setProtectedHeader({ alg: "RS256", kid: "f2-owner" })
		.setIssuer("https://team.test")
		.setAudience("synthetic-access-app")
		.setSubject("synthetic-owner")
		.setIssuedAt()
		.setExpirationTime("1h")
		.sign(ownerKeyPair.privateKey);
}

/**
 * Environment of one isolated memory test: its own Vault object, so project limits and
 * bindings never leak between tests, and memory enabled unless `enabled` is false.
 */
function memoryEnv(enabled = true): Env {
	return {
		...env,
		VAULT_OBJECT_NAME: `memory-oauth-${crypto.randomUUID()}`,
		MEMORY_ENABLED: enabled ? "true" : undefined,
	};
}

/** Send one request through the production entry with the given environment. */
async function call(
	bindings: Env,
	path: string,
	init: RequestInit = {},
): Promise<Response> {
	const context = createExecutionContext();
	const response = await productionWorker.fetch(
		new Request(`${ORIGIN}${path}`, init),
		bindings,
		context,
	);
	await waitOnExecutionContext(context);
	return response;
}

/** Register one public client through the production registration endpoint. */
async function registerClient(bindings: Env): Promise<string> {
	const response = await call(bindings, "/oauth/register", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			client_name: "Synthetic memory client",
			redirect_uris: [REDIRECT],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		}),
	});
	expect(response.status).toBe(201);
	return ((await response.json()) as { client_id: string }).client_id;
}

/** A fixed PKCE verifier and its S256 challenge. */
async function pkce(): Promise<{ verifier: string; challenge: string }> {
	const verifier =
		"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-._~";
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(verifier),
	);
	const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
	return { verifier, challenge };
}

/** Open the consent page for one authorization request and return the response and its body. */
async function openConsent(
	bindings: Env,
	clientId: string,
	assertion: string,
	options: { scope: string; resource: string; remote?: string },
): Promise<{ response: Response; html: string; verifier: string }> {
	const { verifier, challenge } = await pkce();
	const query = new URLSearchParams({
		response_type: "code",
		client_id: clientId,
		redirect_uri: REDIRECT,
		scope: options.scope,
		state: "synthetic-state",
		code_challenge: challenge,
		code_challenge_method: "S256",
		resource: options.resource,
		...(options.remote === undefined
			? {}
			: { vaultwire_remote: options.remote }),
	});
	const response = await call(bindings, `/authorize?${query}`, {
		headers: { "Cf-Access-Jwt-Assertion": assertion },
	});
	return { response, html: await response.text(), verifier };
}

/** Tokens and the code of one completed authorization. */
interface IssuedTokens {
	access_token: string;
	refresh_token: string;
	scope: string;
}

/**
 * Approve one memory authorization and do not exchange its code, as an abandoned consent
 * does. Returns the redirect location and the PKCE verifier. Throws `consent failed <status>`
 * when the approval does not redirect.
 */
async function approveMemoryConsent(
	bindings: Env,
	clientId: string,
	options: { scope: string; remote?: string; project?: string },
): Promise<{ location: string; verifier: string }> {
	const assertion = await ownerAssertion();
	const consent = await openConsent(bindings, clientId, assertion, {
		scope: options.scope,
		resource: MEMORY_RESOURCE,
		remote: options.remote,
	});
	expect(consent.response.status).toBe(200);
	const handle = consent.html.match(/name="handle" value="([^"]+)"/)?.[1];
	const form = new URLSearchParams({
		handle: handle ?? "",
		decision: "approve",
	});
	if (options.remote !== undefined) form.set("memory_remote", options.remote);
	if (options.project !== undefined)
		form.set("memory_project", options.project);
	const approved = await call(bindings, "/authorize/consent", {
		method: "POST",
		redirect: "manual",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			cookie: consent.response.headers.get("set-cookie")?.split(";")[0] ?? "",
			"Cf-Access-Jwt-Assertion": assertion,
		},
		body: form,
	});
	const location = approved.headers.get("location");
	if (!location)
		throw new Error(
			`consent failed ${approved.status}: ${await approved.text()}`,
		);
	return { location, verifier: consent.verifier };
}

/**
 * Approve one memory authorization and exchange its code. `project` is `new`, a project ID,
 * or `undefined` for an importer. Returns the token response, or the failed consent response.
 */
async function issueMemoryToken(
	bindings: Env,
	clientId: string,
	options: { scope: string; remote?: string; project?: string },
): Promise<IssuedTokens> {
	const { location, verifier } = await approveMemoryConsent(
		bindings,
		clientId,
		options,
	);
	const code = new URL(location).searchParams.get("code") ?? "";
	const token = await call(bindings, "/oauth/token", {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			client_id: clientId,
			code,
			redirect_uri: REDIRECT,
			code_verifier: verifier,
			resource: MEMORY_RESOURCE,
		}),
	});
	expect(token.status).toBe(200);
	return (await token.json()) as IssuedTokens;
}

/** Issue one vault token for `resource` with all three vault scopes. */
async function issueVaultToken(
	bindings: Env,
	clientId: string,
	resource: string,
): Promise<IssuedTokens> {
	const assertion = await ownerAssertion();
	const consent = await openConsent(bindings, clientId, assertion, {
		scope: "vault:read vault:write vault:delete",
		resource,
	});
	const handle = consent.html.match(/name="handle" value="([^"]+)"/)?.[1];
	const form = new URLSearchParams({
		handle: handle ?? "",
		decision: "approve",
	});
	for (const scope of ["vault:read", "vault:write", "vault:delete"])
		form.append("scope", scope);
	const approved = await call(bindings, "/authorize/consent", {
		method: "POST",
		redirect: "manual",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			cookie: consent.response.headers.get("set-cookie")?.split(";")[0] ?? "",
			"Cf-Access-Jwt-Assertion": assertion,
		},
		body: form,
	});
	const code =
		new URL(approved.headers.get("location") ?? "").searchParams.get("code") ??
		"";
	const token = await call(bindings, "/oauth/token", {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			client_id: clientId,
			code,
			redirect_uri: REDIRECT,
			code_verifier: consent.verifier,
			resource,
		}),
	});
	expect(token.status).toBe(200);
	return (await token.json()) as IssuedTokens;
}

/** Send one handshake with a bearer token. */
async function handshake(
	bindings: Env,
	token: string,
	body: unknown,
): Promise<Response> {
	return call(bindings, "/memory/v1/handshake", {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
		body: JSON.stringify(body),
	});
}

/** Send one MCP JSON-RPC request to `path` with a bearer token. */
async function mcp(
	bindings: Env,
	path: string,
	token: string,
	method: string,
	params: unknown = {},
): Promise<Response> {
	return call(bindings, path, {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": "2025-06-18",
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
	});
}

/** Read the vault epoch directly from the test Vault's metadata. */
async function epochOf(bindings: Env): Promise<unknown> {
	const stub = bindings.VAULTS.get(
		bindings.VAULTS.idFromName(bindings.VAULT_OBJECT_NAME ?? ""),
	);
	return runInDurableObject(
		stub,
		(_instance, state) =>
			state.storage.sql
				.exec("SELECT value FROM meta WHERE key = 'epoch'")
				.toArray()[0]?.value,
	);
}

/** Every `/v1` route with a representative method, for the cross-resource denial loop. */
const VAULT_ROUTES: Array<[string, string]> = [
	["GET", "/v1/vault"],
	["GET", "/v1/manifest"],
	["GET", `/v1/changes?epoch=${"a".repeat(32)}&since=0`],
	["GET", "/v1/files/note.md"],
	["PUT", "/v1/files/note.md"],
	["DELETE", "/v1/files/note.md"],
	["POST", "/v1/files/note.md:rename"],
	["POST", "/v1/files/note.md:append"],
	["POST", "/v1/files/note.md:restore"],
	["GET", "/v1/history/note.md"],
	["GET", "/v1/search?q=abc"],
];

/** A session ID accepted by the memory wire schemas. */
const SESSION = "session-0001";

describe("memory protected resource", () => {
	it("publishes its own RFC 9728 metadata with memory scopes only", async () => {
		const bindings = memoryEnv();
		const response = await call(
			bindings,
			"/.well-known/oauth-protected-resource/memory",
		);
		expect(response.status).toBe(200);
		const metadata = (await response.json()) as Record<string, unknown>;
		expect(metadata.resource).toBe(MEMORY_RESOURCE);
		expect(metadata.authorization_servers).toEqual([ORIGIN]);
		expect(metadata.scopes_supported).toEqual([
			"memory:recall",
			"memory:capture",
		]);
		const challenge = await call(bindings, "/memory/v1/handshake", {
			method: "POST",
		});
		expect(challenge.status).toBe(401);
		expect(challenge.headers.get("www-authenticate")).toContain(
			'scope="memory:recall memory:capture"',
		);
	});

	it("adds only the memory and owner console scopes and resources to authorization-server metadata", async () => {
		const on = (await (
			await call(memoryEnv(), "/.well-known/oauth-authorization-server")
		).json()) as Record<string, unknown>;
		const off = (await (
			await call(memoryEnv(false), "/.well-known/oauth-authorization-server")
		).json()) as Record<string, unknown>;
		expect({
			...on,
			scopes_supported: null,
			protected_resources: null,
		}).toEqual({ ...off, scopes_supported: null, protected_resources: null });
		expect(on.protected_resources).toEqual([
			...(off.protected_resources as string[]),
			MEMORY_RESOURCE,
			`${ORIGIN}/console`,
		]);
		expect(on.scopes_supported).toEqual([
			...(off.scopes_supported as string[]),
			"memory:recall",
			"memory:capture",
			"memory:import",
			"owner:memory",
		]);
	});

	it("keeps vault resource metadata and the vault MCP tool list unchanged", async () => {
		const on = memoryEnv();
		const off = { ...on, MEMORY_ENABLED: undefined };
		for (const path of [
			"/.well-known/oauth-protected-resource",
			"/.well-known/oauth-protected-resource/mcp",
		])
			expect(await (await call(on, path)).json()).toEqual(
				await (await call(off, path)).json(),
			);
		const token = await issueVaultToken(
			on,
			await registerClient(on),
			`${ORIGIN}/mcp`,
		);
		const listOn = await (
			await mcp(on, "/mcp", token.access_token, "tools/list")
		).json();
		const listOff = await (
			await mcp(off, "/mcp", token.access_token, "tools/list")
		).json();
		expect(listOn).toEqual(listOff);
	});

	it("is absent when memory is disabled", async () => {
		const bindings = memoryEnv(false);
		expect(
			(await call(bindings, "/.well-known/oauth-protected-resource/memory"))
				.status,
		).toBe(404);
		expect(
			(
				await call(bindings, "/memory/v1/handshake", {
					method: "POST",
					headers: { authorization: "Bearer x" },
				})
			).status,
		).toBe(404);
		const consent = await openConsent(
			bindings,
			await registerClient(bindings),
			await ownerAssertion(),
			{
				scope: "memory:recall",
				resource: MEMORY_RESOURCE,
				remote: "git@github.com:org/repo.git",
			},
		);
		expect(consent.response.status).toBe(400);
		expect(consent.html).not.toContain('name="handle"');
	});
});

describe("memory issuance matrix", () => {
	it.each([
		["memory:capture"],
		["memory:recall memory:import"],
		["memory:capture memory:import"],
		["memory:recall memory:capture memory:import"],
		["memory:recall vault:read"],
	])("refuses %s at authorization", async (scope) => {
		const bindings = memoryEnv();
		const consent = await openConsent(
			bindings,
			await registerClient(bindings),
			await ownerAssertion(),
			{ scope, resource: MEMORY_RESOURCE, remote: "git@github.com:o/r.git" },
		);
		expect(consent.response.status).toBe(400);
		expect(consent.html).not.toContain('name="handle"');
	});

	it("shows the role and remote, and never shows vault:read on memory consent", async () => {
		const bindings = memoryEnv();
		const consent = await openConsent(
			bindings,
			await registerClient(bindings),
			await ownerAssertion(),
			{
				scope: "memory:recall memory:capture",
				resource: MEMORY_RESOURCE,
				remote: "https://ci:s3cr3t@github.com/Org/Repo.git",
			},
		);
		expect(consent.response.status).toBe(200);
		expect(consent.html).toContain("github.com/Org/Repo");
		expect(consent.html).toContain("memory:capture");
		expect(consent.html).not.toContain("vault:read");
		expect(consent.html).not.toContain("s3cr3t");
	});

	it("refuses an unknown host remote without an approve button", async () => {
		const bindings = memoryEnv();
		const consent = await openConsent(
			bindings,
			await registerClient(bindings),
			await ownerAssertion(),
			{
				scope: "memory:recall",
				resource: MEMORY_RESOURCE,
				remote: "https://gitlab.com/org/repo.git",
			},
		);
		expect(consent.response.status).toBe(400);
		expect(consent.html).not.toContain(
			'<button name="decision" value="approve">',
		);
		expect(consent.html).not.toContain('name="handle"');
	});

	it("drops memory scopes from vault consent without refusing it", async () => {
		const bindings = memoryEnv();
		const consent = await openConsent(
			bindings,
			await registerClient(bindings),
			await ownerAssertion(),
			{
				scope: "vault:read memory:recall memory:capture",
				resource: `${ORIGIN}/mcp`,
			},
		);
		expect(consent.response.status).toBe(200);
		expect(consent.html).toContain("vault:read");
		expect(consent.html).not.toContain("memory:");
	});

	it("gives each role exactly its own operations", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const recall = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote,
				project: "new",
			},
		);
		expect(recall.scope).toBe("memory:recall");
		const recallHandshake = await handshake(bindings, recall.access_token, {
			remote,
			session: SESSION,
		});
		expect(recallHandshake.status).toBe(200);
		const bound = (await recallHandshake.json()) as {
			project_id: string;
			scope_label: string;
			epoch: string;
		};
		expect(bound.scope_label).toBe("github.com/org/repo");
		expect(bound.epoch).toBe(await epochOf(bindings));

		const adapter = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall memory:capture",
				remote,
				project: bound.project_id,
			},
		);
		expect(
			(
				await handshake(bindings, adapter.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(200);
		const adapterMcp = await mcp(
			bindings,
			"/memory/mcp",
			adapter.access_token,
			"tools/list",
		);
		expect(adapterMcp.status).toBe(403);
		expect(await adapterMcp.json()).toEqual({
			error: "forbidden_scope",
			message: expect.any(String),
		});
		expect(
			(await mcp(bindings, "/memory/mcp", recall.access_token, "tools/list"))
				.status,
		).toBe(501);

		const importer = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{ scope: "memory:import" },
		);
		const importerHandshake = await handshake(bindings, importer.access_token, {
			remote,
			session: SESSION,
		});
		expect(importerHandshake.status).toBe(403);
		expect(((await importerHandshake.json()) as { error: string }).error).toBe(
			"forbidden_scope",
		);
	});
});

describe("memory credential separation", () => {
	it("refuses a memory token on every /v1 route and every vault MCP tool", async () => {
		const bindings = memoryEnv();
		const memory = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall memory:capture",
				remote: "git@github.com:org/repo.git",
				project: "new",
			},
		);
		for (const [method, path] of VAULT_ROUTES) {
			const response = await call(bindings, path, {
				method,
				headers: { authorization: `Bearer ${memory.access_token}` },
			});
			expect([path, response.status]).toEqual([path, 401]);
			await response.body?.cancel();
		}
		const vault = await issueVaultToken(
			bindings,
			await registerClient(bindings),
			`${ORIGIN}/mcp`,
		);
		const tools = (
			(await (
				await mcp(bindings, "/mcp", vault.access_token, "tools/list")
			).json()) as { result: { tools: Array<{ name: string }> } }
		).result.tools;
		expect(tools.length).toBeGreaterThan(0);
		for (const tool of tools) {
			const response = await mcp(
				bindings,
				"/mcp",
				memory.access_token,
				"tools/call",
				{ name: tool.name, arguments: {} },
			);
			expect([tool.name, response.status]).toEqual([tool.name, 401]);
			await response.body?.cancel();
		}
	});

	it("refuses vault tokens on every memory route", async () => {
		const bindings = memoryEnv();
		for (const resource of [ORIGIN, `${ORIGIN}/mcp`]) {
			const vault = await issueVaultToken(
				bindings,
				await registerClient(bindings),
				resource,
			);
			expect(
				(
					await handshake(bindings, vault.access_token, {
						remote: "git@github.com:org/repo.git",
						session: SESSION,
					})
				).status,
			).toBe(401);
			expect(
				(await mcp(bindings, "/memory/mcp", vault.access_token, "tools/list"))
					.status,
			).toBe(401);
		}
	});

	it("keeps the memory resource across refresh and refuses another resource", async () => {
		const bindings = memoryEnv();
		const clientId = await registerClient(bindings);
		const remote = "git@github.com:org/repo.git";
		const memory = await issueMemoryToken(bindings, clientId, {
			scope: "memory:recall",
			remote,
			project: "new",
		});
		for (const resource of [ORIGIN, `${ORIGIN}/mcp`]) {
			const refused = await call(bindings, "/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "refresh_token",
					client_id: clientId,
					refresh_token: memory.refresh_token,
					resource,
				}),
			});
			expect(refused.status).toBe(400);
			expect(((await refused.json()) as { error: string }).error).toBe(
				"invalid_target",
			);
		}
		const refreshed = await call(bindings, "/oauth/token", {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				client_id: clientId,
				refresh_token: memory.refresh_token,
				resource: MEMORY_RESOURCE,
			}),
		});
		expect(refreshed.status).toBe(200);
		const next = (await refreshed.json()) as IssuedTokens;
		expect(
			(
				await handshake(bindings, next.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(200);
	});

	it("revokes one machine while another machine of the project keeps access", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const firstClient = await registerClient(bindings);
		const first = await issueMemoryToken(bindings, firstClient, {
			scope: "memory:recall",
			remote,
			project: "new",
		});
		const project = (
			(await (
				await handshake(bindings, first.access_token, {
					remote,
					session: SESSION,
				})
			).json()) as { project_id: string }
		).project_id;
		const second = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{ scope: "memory:recall", remote, project },
		);
		const vault = bindings.VAULTS.get(
			bindings.VAULTS.idFromName(bindings.VAULT_OBJECT_NAME ?? ""),
		);
		expect(
			await vault.revokeClient("synthetic-owner", firstClient),
		).not.toBeNull();
		expect(
			(
				await handshake(bindings, first.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(401);
		expect(
			(
				await handshake(bindings, second.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(200);
		expect(
			(await mcp(bindings, "/memory/mcp", first.access_token, "tools/list"))
				.status,
		).toBe(401);
		expect(
			(await mcp(bindings, "/memory/mcp", second.access_token, "tools/list"))
				.status,
		).toBe(501);
	});

	it("refuses a malformed project choice at consent without a server error", async () => {
		const bindings = memoryEnv();
		await expect(
			issueMemoryToken(bindings, await registerClient(bindings), {
				scope: "memory:recall",
				remote: "git@github.com:org/repo.git",
				project: "not-a-project",
			}),
		).rejects.toThrow("consent failed 400");
	});
});

describe("memory project binding", () => {
	it("binds SSH and HTTPS spellings of one repository to one project", async () => {
		const bindings = memoryEnv();
		const ssh = "git@github.com:Org/Repo.git";
		const https = "https://github.com/org/repo";
		const first = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote: ssh,
				project: "new",
			},
		);
		const bound = (await (
			await handshake(bindings, first.access_token, {
				remote: ssh,
				session: SESSION,
			})
		).json()) as { project_id: string; scope_label: string };
		expect(bound.scope_label).toBe("github.com/Org/Repo");
		const consent = await openConsent(
			bindings,
			await registerClient(bindings),
			await ownerAssertion(),
			{ scope: "memory:recall", resource: MEMORY_RESOURCE, remote: https },
		);
		expect(consent.html).toContain(bound.project_id);
		const second = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{ scope: "memory:recall", remote: https, project: bound.project_id },
		);
		expect(
			await (
				await handshake(bindings, second.access_token, {
					remote: https,
					session: SESSION,
				})
			).json(),
		).toMatchObject({
			project_id: bound.project_id,
			scope_label: "github.com/Org/Repo",
		});
	});

	it("refuses a new project for a remote that already has an active alias", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		await issueMemoryToken(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote,
			project: "new",
		});
		await expect(
			issueMemoryToken(bindings, await registerClient(bindings), {
				scope: "memory:recall",
				remote,
				project: "new",
			}),
		).rejects.toThrow(/consent failed 400/);
	});

	it("approves a renamed remote as an alias and keeps the display folder", async () => {
		const bindings = memoryEnv();
		const old = "git@github.com:org/repo.git";
		const renamed = "git@github.com:org/renamed.git";
		const first = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote: old,
				project: "new",
			},
		);
		const { project_id } = (await (
			await handshake(bindings, first.access_token, {
				remote: old,
				session: SESSION,
			})
		).json()) as { project_id: string };
		const moved = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote: renamed,
				project: project_id,
			},
		);
		expect(
			await (
				await handshake(bindings, moved.access_token, {
					remote: renamed,
					session: SESSION,
				})
			).json(),
		).toMatchObject({ project_id, scope_label: "github.com/org/repo" });
	});

	it("fails closed on a changed remote and denies another project without details", async () => {
		const bindings = memoryEnv();
		const a = "git@github.com:org/alpha.git";
		const b = "git@github.com:org/beta.git";
		const tokenA = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote: a,
				project: "new",
			},
		);
		const tokenB = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote: b,
				project: "new",
			},
		);
		const projectB = (
			(await (
				await handshake(bindings, tokenB.access_token, {
					remote: b,
					session: SESSION,
				})
			).json()) as { project_id: string }
		).project_id;
		const denied = await handshake(bindings, tokenA.access_token, {
			remote: b,
			session: SESSION,
		});
		expect(denied.status).toBe(403);
		const body = await denied.text();
		expect(JSON.parse(body)).toEqual({
			error: "binding_mismatch",
			message: expect.any(String),
		});
		expect(body).not.toContain(projectB);
		expect(body).not.toContain("beta");
	});

	it("refuses malformed handshakes and a folder path field", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const token = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote,
				project: "new",
			},
		);
		const invalid = await handshake(bindings, token.access_token, {
			remote: "/Users/owner/repo",
			session: SESSION,
		});
		expect(invalid.status).toBe(422);
		expect(((await invalid.json()) as { error: string }).error).toBe(
			"remote_invalid",
		);
		const withPath = await handshake(bindings, token.access_token, {
			remote,
			session: SESSION,
			path: "/Users/owner/repo",
		});
		expect(withPath.status).toBe(400);
		expect(((await withPath.json()) as { error: string }).error).toBe(
			"invalid_request",
		);
	});

	it("admits at most two pilot projects", async () => {
		const bindings = memoryEnv();
		for (const repo of ["one", "two"])
			await issueMemoryToken(bindings, await registerClient(bindings), {
				scope: "memory:recall",
				remote: `git@github.com:org/${repo}.git`,
				project: "new",
			});
		await expect(
			issueMemoryToken(bindings, await registerClient(bindings), {
				scope: "memory:recall",
				remote: "git@github.com:org/three.git",
				project: "new",
			}),
		).rejects.toThrow(/consent failed 400/);
	});

	it("suffixes the display folder with the full ID after a withdrawn alias", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		await issueMemoryToken(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote,
			project: "new",
		});
		const vault = bindings.VAULTS.get(
			bindings.VAULTS.idFromName(bindings.VAULT_OBJECT_NAME ?? ""),
		);
		expect(
			await vault.withdrawMemoryAlias("synthetic-owner", "github.com/org/repo"),
		).toBe(true);
		const next = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote,
				project: "new",
			},
		);
		const bound = (await (
			await handshake(bindings, next.access_token, { remote, session: SESSION })
		).json()) as { project_id: string; scope_label: string };
		expect(bound.scope_label).toBe(`github.com/org/repo-${bound.project_id}`);
	});

	it("disables a suspended project for every grant", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const token = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote,
				project: "new",
			},
		);
		const { project_id } = (await (
			await handshake(bindings, token.access_token, {
				remote,
				session: SESSION,
			})
		).json()) as { project_id: string };
		const vault = bindings.VAULTS.get(
			bindings.VAULTS.idFromName(bindings.VAULT_OBJECT_NAME ?? ""),
		);
		expect(
			await vault.setMemoryProjectState(
				"synthetic-owner",
				project_id,
				"suspended",
			),
		).toBe(true);
		const denied = await handshake(bindings, token.access_token, {
			remote,
			session: SESSION,
		});
		expect(denied.status).toBe(403);
		expect(((await denied.json()) as { error: string }).error).toBe("unbound");
	});
});

/** Open the owner memory page and return its body, CSRF value and browser cookie. */
async function openOwnerMemory(
	bindings: Env,
	assertion: string,
): Promise<{ response: Response; html: string; csrf: string; cookie: string }> {
	const response = await call(bindings, "/owner/memory", {
		headers: { "Cf-Access-Jwt-Assertion": assertion },
	});
	const html = await response.text();
	return {
		response,
		html,
		csrf: html.match(/name="csrf" value="([^"]+)"/)?.[1] ?? "",
		cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "",
	};
}

/** Post one owner memory form with a fresh CSRF value and the same-origin header. */
async function postOwnerMemory(
	bindings: Env,
	path: string,
	fields: Record<string, string>,
): Promise<Response> {
	const assertion = await ownerAssertion();
	const page = await openOwnerMemory(bindings, assertion);
	return call(bindings, path, {
		method: "POST",
		redirect: "manual",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			origin: ORIGIN,
			cookie: page.cookie,
			"Cf-Access-Jwt-Assertion": assertion,
		},
		body: new URLSearchParams({ csrf: page.csrf, ...fields }),
	});
}

describe("owner memory page", () => {
	it("lists projects and aliases escaped, and needs Access", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const token = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote,
				project: "new",
			},
		);
		const { project_id } = (await (
			await handshake(bindings, token.access_token, {
				remote,
				session: SESSION,
			})
		).json()) as { project_id: string };
		expect((await call(bindings, "/owner/memory")).status).toBe(401);
		const page = await openOwnerMemory(bindings, await ownerAssertion());
		expect(page.response.status).toBe(200);
		expect(page.response.headers.get("cache-control")).toBe("no-store");
		expect(page.html).toContain(project_id);
		expect(page.html).toContain("github.com/org/repo");
		expect(page.csrf).not.toBe("");
	});

	it("withdraws an alias and suspends and resumes a project through CSRF forms", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const token = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote,
				project: "new",
			},
		);
		const { project_id } = (await (
			await handshake(bindings, token.access_token, {
				remote,
				session: SESSION,
			})
		).json()) as { project_id: string };
		const suspended = await postOwnerMemory(
			bindings,
			`/owner/memory/projects/${project_id}/state`,
			{ project_state: "suspended" },
		);
		expect(suspended.status).toBe(303);
		expect(
			(
				await handshake(bindings, token.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(403);
		expect(
			(
				await postOwnerMemory(
					bindings,
					`/owner/memory/projects/${project_id}/state`,
					{ project_state: "active" },
				)
			).status,
		).toBe(303);
		expect(
			(
				await handshake(bindings, token.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(200);
		expect(
			(
				await postOwnerMemory(bindings, "/owner/memory/aliases/withdraw", {
					remote_key: "github.com/org/repo",
				})
			).status,
		).toBe(303);
		const denied = await handshake(bindings, token.access_token, {
			remote,
			session: SESSION,
		});
		expect(((await denied.json()) as { error: string }).error).toBe(
			"binding_mismatch",
		);
	});

	it("refuses a form without a valid CSRF value", async () => {
		const bindings = memoryEnv();
		const assertion = await ownerAssertion();
		const page = await openOwnerMemory(bindings, assertion);
		const response = await call(bindings, "/owner/memory/aliases/withdraw", {
			method: "POST",
			headers: {
				"content-type": "application/x-www-form-urlencoded",
				origin: ORIGIN,
				cookie: page.cookie,
				"Cf-Access-Jwt-Assertion": assertion,
			},
			body: new URLSearchParams({
				csrf: crypto.randomUUID(),
				remote_key: "github.com/org/repo",
			}),
		});
		expect(response.status).toBe(403);
	});

	it("answers 404 for an alias key that is not a normalized remote", async () => {
		const bindings = memoryEnv();
		await issueMemoryToken(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote: "git@github.com:org/repo.git",
			project: "new",
		});
		const response = await postOwnerMemory(
			bindings,
			"/owner/memory/aliases/withdraw",
			{ remote_key: "x".repeat(600) },
		);
		expect(await response.text()).toBe("Alias not found");
		expect(response.status).toBe(404);
	});

	it("is absent when memory is disabled", async () => {
		const bindings = memoryEnv(false);
		const page = await openOwnerMemory(bindings, await ownerAssertion());
		expect(page.response.status).toBe(404);
	});
});

/** Refresh one memory grant, asking for `scope` when it is given. */
function refreshMemory(
	bindings: Env,
	clientId: string,
	refreshToken: string,
	scope?: string,
): Promise<Response> {
	const body = new URLSearchParams({
		grant_type: "refresh_token",
		client_id: clientId,
		refresh_token: refreshToken,
		resource: MEMORY_RESOURCE,
	});
	if (scope !== undefined) body.set("scope", scope);
	return call(bindings, "/oauth/token", {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body,
	});
}

/** Return the Vault stub of one test environment. */
function vaultOf(bindings: Env) {
	return bindings.VAULTS.get(
		bindings.VAULTS.idFromName(bindings.VAULT_OBJECT_NAME ?? ""),
	);
}

/**
 * Return the ID of the project whose display folder is `displayPath`, or, with `prefix`,
 * starts with it.
 */
async function projectIdOf(
	bindings: Env,
	displayPath: string,
	prefix = false,
): Promise<string> {
	const overview =
		await vaultOf(bindings).readMemoryOverview("synthetic-owner");
	const project = overview?.projects.find((item) =>
		prefix
			? item.display_path.startsWith(displayPath)
			: item.display_path === displayPath,
	);
	if (!project) throw new Error(`no project ${displayPath}`);
	return project.project_id;
}

describe("memory binding durability", () => {
	it("refuses a grant from before a withdrawal after the alias is approved again", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const old = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote,
				project: "new",
			},
		);
		const project = await projectIdOf(bindings, "github.com/org/repo");
		expect(
			await vaultOf(bindings).withdrawMemoryAlias(
				"synthetic-owner",
				"github.com/org/repo",
			),
		).toBe(true);
		const renewed = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{ scope: "memory:recall", remote, project },
		);
		const denied = await handshake(bindings, old.access_token, {
			remote,
			session: SESSION,
		});
		expect(denied.status).toBe(403);
		expect(((await denied.json()) as { error: string }).error).toBe(
			"binding_mismatch",
		);
		expect(
			(
				await handshake(bindings, renewed.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(200);
		const third = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{ scope: "memory:recall", remote, project },
		);
		for (const token of [renewed, third])
			expect(
				(
					await handshake(bindings, token.access_token, {
						remote,
						session: SESSION,
					})
				).status,
			).toBe(200);
	});

	it("links the client grant and the memory grant together or not at all", async () => {
		const bindings = memoryEnv();
		const clientId = await registerClient(bindings);
		const vault = vaultOf(bindings);
		const fence = await vault.beginClientConsent(
			"synthetic-owner",
			clientId,
			"Synthetic memory client",
			null,
		);
		expect(
			await vault.registerMemoryClientGrant(
				{
					owner_subject: "synthetic-owner",
					client_id: clientId,
					grant_id: "grant-without-enrollment",
					generation: fence.generation,
					consent_id: fence.consent_id,
				},
				"recall",
			),
		).toBe(false);
		expect(
			await vault.hasRegisteredGrant(clientId, "grant-without-enrollment"),
		).toBe(false);
	});

	it("refuses a capture-only refresh with invalid_scope and keeps the grant", async () => {
		const bindings = memoryEnv();
		const clientId = await registerClient(bindings);
		const adapter = await issueMemoryToken(bindings, clientId, {
			scope: "memory:recall memory:capture",
			remote: "git@github.com:org/repo.git",
			project: "new",
		});
		const narrowed = await refreshMemory(
			bindings,
			clientId,
			adapter.refresh_token,
			"memory:capture",
		);
		expect(narrowed.status).toBe(400);
		expect(((await narrowed.json()) as { error: string }).error).toBe(
			"invalid_scope",
		);
		expect(
			(await refreshMemory(bindings, clientId, adapter.refresh_token)).status,
		).toBe(200);
	});

	it("narrows an adapter grant to recall on refresh", async () => {
		const bindings = memoryEnv();
		const clientId = await registerClient(bindings);
		const remote = "git@github.com:org/repo.git";
		const adapter = await issueMemoryToken(bindings, clientId, {
			scope: "memory:recall memory:capture",
			remote,
			project: "new",
		});
		const narrowed = await refreshMemory(
			bindings,
			clientId,
			adapter.refresh_token,
			"memory:recall",
		);
		expect(narrowed.status).toBe(200);
		const recall = (await narrowed.json()) as IssuedTokens & { scope: string };
		expect(recall.scope).toBe("memory:recall");
		expect(
			(
				await handshake(bindings, recall.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(200);
		expect(
			(await mcp(bindings, "/memory/mcp", recall.access_token, "tools/list"))
				.status,
		).toBe(501);
	});

	it("keeps a withdrawal generation after the project of a rebound alias is deleted", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const key = "github.com/org/repo";
		const old = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote,
				project: "new",
			},
		);
		const first = await projectIdOf(bindings, key);
		expect(
			await vaultOf(bindings).withdrawMemoryAlias("synthetic-owner", key),
		).toBe(true);
		const reboundClient = await registerClient(bindings);
		await issueMemoryToken(bindings, reboundClient, {
			scope: "memory:recall",
			remote,
			project: "new",
		});
		const second = await projectIdOf(bindings, `${key}-`, true);
		await vaultOf(bindings).revokeClient("synthetic-owner", reboundClient);
		expect(
			(
				await postOwnerMemory(
					bindings,
					`/owner/memory/projects/${second}/delete`,
					{},
				)
			).status,
		).toBe(303);
		const renewed = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{ scope: "memory:recall", remote, project: first },
		);
		const denied = await handshake(bindings, old.access_token, {
			remote,
			session: SESSION,
		});
		expect(denied.status).toBe(403);
		expect(((await denied.json()) as { error: string }).error).toBe(
			"binding_mismatch",
		);
		expect(
			(
				await handshake(bindings, renewed.access_token, {
					remote,
					session: SESSION,
				})
			).status,
		).toBe(200);
	});
});

describe("owner memory project cleanup", () => {
	it("deletes a project of an abandoned consent and frees its pilot slot", async () => {
		const bindings = memoryEnv();
		for (const repo of ["a", "b"])
			await approveMemoryConsent(bindings, await registerClient(bindings), {
				scope: "memory:recall",
				remote: `git@github.com:org/${repo}.git`,
				project: "new",
			});
		await expect(
			issueMemoryToken(bindings, await registerClient(bindings), {
				scope: "memory:recall",
				remote: "git@github.com:org/c.git",
				project: "new",
			}),
		).rejects.toThrow("consent failed 400");
		const abandoned = await projectIdOf(bindings, "github.com/org/a");
		expect(
			(
				await postOwnerMemory(
					bindings,
					`/owner/memory/projects/${abandoned}/delete`,
					{},
				)
			).status,
		).toBe(303);
		await issueMemoryToken(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote: "git@github.com:org/c.git",
			project: "new",
		});
	});

	it("refuses to delete a project with a live grant", async () => {
		const bindings = memoryEnv();
		await issueMemoryToken(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote: "git@github.com:org/repo.git",
			project: "new",
		});
		const project = await projectIdOf(bindings, "github.com/org/repo");
		expect(
			(
				await postOwnerMemory(
					bindings,
					`/owner/memory/projects/${project}/delete`,
					{},
				)
			).status,
		).toBe(409);
	});

	it("counts only live grants on the owner page", async () => {
		const bindings = memoryEnv();
		const clientId = await registerClient(bindings);
		await issueMemoryToken(bindings, clientId, {
			scope: "memory:recall",
			remote: "git@github.com:org/repo.git",
			project: "new",
		});
		const before = await openOwnerMemory(bindings, await ownerAssertion());
		expect(before.html).toContain("<td>active</td><td>1</td>");
		await vaultOf(bindings).revokeClient("synthetic-owner", clientId);
		const after = await openOwnerMemory(bindings, await ownerAssertion());
		expect(after.html).toContain("<td>active</td><td>0</td>");
	});
});
