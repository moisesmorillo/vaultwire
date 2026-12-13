import {
	createExecutionContext,
	env,
	runInDurableObject,
	waitOnExecutionContext,
} from "cloudflare:test";
import {
	DEVICE_CALLBACK_URI,
	type MemoryOwnerState,
	MemoryOwnerStateSchema,
} from "@vaultwire/protocol";
import type { Env } from "@worker/env";
import productionWorker from "@worker/index";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Origin of the local test service. */
const ORIGIN = "https://service.test";
/** Canonical URI of the owner console protected resource. */
const CONSOLE_RESOURCE = `${ORIGIN}/console`;
/** Canonical URI of the memory protected resource. */
const MEMORY_RESOURCE = `${ORIGIN}/memory`;
/** Redirect URI of a synthetic web or agent client. */
const WEB_REDIRECT = "https://flow.test/callback";
/** Synthetic repository remote of the memory grants in these tests. */
const REMOTE = "https://github.com/org/repo.git";
/** A session ID accepted by the memory handshake. */
const SESSION = "session-0001";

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

/** Environment of one isolated test: its own Vault object, memory on unless `enabled` is false. */
function consoleEnv(enabled = true): Env {
	return {
		...env,
		VAULT_OBJECT_NAME: `owner-console-${crypto.randomUUID()}`,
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

/** Register one public client with one redirect URI through the production endpoint. */
async function registerClient(
	bindings: Env,
	redirect: string,
): Promise<string> {
	const response = await call(bindings, "/oauth/register", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			client_name: "Synthetic client",
			redirect_uris: [redirect],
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

/** One authorization request of a test. */
interface AuthorizeOptions {
	clientId: string;
	redirect: string;
	scope: string;
	resource: string;
	remote?: string;
}

/** Open the consent page for one authorization request. */
async function openConsent(
	bindings: Env,
	assertion: string,
	options: AuthorizeOptions,
): Promise<{ response: Response; html: string; verifier: string }> {
	const { verifier, challenge } = await pkce();
	const query = new URLSearchParams({
		response_type: "code",
		client_id: options.clientId,
		redirect_uri: options.redirect,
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

/** Token response of one completed authorization. */
interface IssuedTokens {
	access_token: string;
	refresh_token?: string;
	expires_in: number;
	scope: string;
	resource?: string;
}

/**
 * Approve one authorization with the given extra form fields and exchange its code. Throws
 * `consent failed <status>` when the approval does not redirect.
 */
async function authorize(
	bindings: Env,
	options: AuthorizeOptions,
	fields: Array<[string, string]>,
): Promise<IssuedTokens> {
	const assertion = await ownerAssertion();
	const consent = await openConsent(bindings, assertion, options);
	if (consent.response.status !== 200)
		throw new Error(`consent failed ${consent.response.status}`);
	const handle = consent.html.match(/name="handle" value="([^"]+)"/)?.[1];
	const form = new URLSearchParams({
		handle: handle ?? "",
		decision: "approve",
	});
	for (const [name, value] of fields) form.append(name, value);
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
	const token = await call(bindings, "/oauth/token", {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			client_id: options.clientId,
			code: new URL(location).searchParams.get("code") ?? "",
			redirect_uri: options.redirect,
			code_verifier: consent.verifier,
			resource: options.resource,
		}),
	});
	expect(token.status).toBe(200);
	return (await token.json()) as IssuedTokens;
}

/** Issue one owner console token to a client that registered only the plugin callback. */
async function issueOwnerToken(
	bindings: Env,
	clientId?: string,
): Promise<IssuedTokens> {
	return authorize(
		bindings,
		{
			clientId:
				clientId ?? (await registerClient(bindings, DEVICE_CALLBACK_URI)),
			redirect: DEVICE_CALLBACK_URI,
			scope: "owner:memory",
			resource: CONSOLE_RESOURCE,
		},
		[],
	);
}

/** Issue one vault token on the origin resource to a plugin-callback client. */
async function issueDeviceToken(
	bindings: Env,
	clientId: string,
): Promise<IssuedTokens> {
	return authorize(
		bindings,
		{
			clientId,
			redirect: DEVICE_CALLBACK_URI,
			scope: "vault:read vault:write vault:delete",
			resource: ORIGIN,
		},
		[
			["scope", "vault:read"],
			["scope", "vault:write"],
			["scope", "vault:delete"],
		],
	);
}

/** Issue one adapter memory token bound to {@link REMOTE} in a new project. */
async function issueAdapterToken(bindings: Env): Promise<IssuedTokens> {
	return authorize(
		bindings,
		{
			clientId: await registerClient(bindings, WEB_REDIRECT),
			redirect: WEB_REDIRECT,
			scope: "memory:recall memory:capture",
			resource: MEMORY_RESOURCE,
			remote: REMOTE,
		},
		[
			["memory_remote", REMOTE],
			["memory_project", "new"],
		],
	);
}

/** Read the owner state with a bearer token. */
async function readState(bindings: Env, token: string): Promise<Response> {
	return call(bindings, "/console/v1/memory", {
		headers: { authorization: `Bearer ${token}` },
	});
}

/** Parse one successful owner state read. */
async function state(bindings: Env, token: string): Promise<MemoryOwnerState> {
	const response = await readState(bindings, token);
	expect(response.status).toBe(200);
	expect(response.headers.get("cache-control")).toBe("no-store");
	return MemoryOwnerStateSchema.parse(await response.json());
}

/** Send one owner action with a bearer token. */
async function act(
	bindings: Env,
	token: string,
	action: Record<string, unknown>,
): Promise<Response> {
	return call(bindings, "/console/v1/memory/actions", {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
		body: JSON.stringify(action),
	});
}

/** Send one memory handshake for {@link REMOTE}. */
async function handshake(bindings: Env, token: string): Promise<Response> {
	return call(bindings, "/memory/v1/handshake", {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
		body: JSON.stringify({ remote: REMOTE, session: SESSION }),
	});
}

/** Return the Vault stub of the test environment. */
function vaultOf(bindings: Env) {
	return bindings.VAULTS.get(
		bindings.VAULTS.idFromName(bindings.VAULT_OBJECT_NAME ?? ""),
	);
}

describe("owner console credential", () => {
	it("issues a short-lived owner token without a refresh token to a plugin client", async () => {
		const bindings = consoleEnv();
		const token = await issueOwnerToken(bindings);
		expect(token.scope).toBe("owner:memory");
		expect(token.expires_in).toBe(900);
		expect(token.refresh_token).toBeUndefined();
		const current = await state(bindings, token.access_token);
		expect(current).toEqual({
			owner_revision: 0,
			projects: [],
			grants: [],
			budget: { daily_recalls: 0, monthly_recalls: 0 },
		});
	});

	it("keeps the device vault grant valid after an owner consent", async () => {
		const bindings = consoleEnv();
		const clientId = await registerClient(bindings, DEVICE_CALLBACK_URI);
		const device = await issueDeviceToken(bindings, clientId);
		await issueOwnerToken(bindings, clientId);
		const vault = await call(bindings, "/v1/vault", {
			headers: { authorization: `Bearer ${device.access_token}` },
		});
		expect(vault.status).toBe(200);
	});

	it("keeps at most one owner grant per client across many approvals", async () => {
		const bindings = consoleEnv();
		const clientId = await registerClient(bindings, DEVICE_CALLBACK_URI);
		const device = await issueDeviceToken(bindings, clientId);
		const tokens: string[] = [];
		for (let approval = 0; approval < 6; approval += 1)
			tokens.push((await issueOwnerToken(bindings, clientId)).access_token);
		const grants = await runInDurableObject(
			vaultOf(bindings),
			(_instance, durable) =>
				durable.storage.sql
					.exec<{ count: number }>(
						"SELECT COUNT(*) AS count FROM client_grants WHERE client_id = ?",
						clientId,
					)
					.one().count,
		);
		expect(grants).toBe(2);
		for (const stale of tokens.slice(0, -1))
			expect((await readState(bindings, stale)).status).toBe(401);
		expect((await readState(bindings, tokens.at(-1) ?? "")).status).toBe(200);
		const vault = await call(bindings, "/v1/vault", {
			headers: { authorization: `Bearer ${device.access_token}` },
		});
		expect(vault.status).toBe(200);
	});

	it("refuses the owner scope to a client with any other redirect", async () => {
		const bindings = consoleEnv();
		const clientId = await registerClient(bindings, WEB_REDIRECT);
		const consent = await openConsent(bindings, await ownerAssertion(), {
			clientId,
			redirect: WEB_REDIRECT,
			scope: "owner:memory",
			resource: CONSOLE_RESOURCE,
		});
		expect(consent.response.status).toBe(400);
		expect(consent.html).not.toContain('name="handle"');
	});

	it("refuses an owner request that mixes scopes or names another resource", async () => {
		const bindings = consoleEnv();
		const clientId = await registerClient(bindings, DEVICE_CALLBACK_URI);
		for (const options of [
			{ scope: "owner:memory vault:read", resource: CONSOLE_RESOURCE },
			{ scope: "vault:read", resource: CONSOLE_RESOURCE },
			{ scope: "owner:memory", resource: ORIGIN },
			{ scope: "owner:memory", resource: `${ORIGIN}/mcp` },
		]) {
			const consent = await openConsent(bindings, await ownerAssertion(), {
				clientId,
				redirect: DEVICE_CALLBACK_URI,
				...options,
			});
			expect(consent.response.status).toBe(400);
		}
	});

	it("gives the owner token no vault or memory access", async () => {
		const bindings = consoleEnv();
		const owner = await issueOwnerToken(bindings);
		const auth = { authorization: `Bearer ${owner.access_token}` };
		expect((await call(bindings, "/v1/vault", { headers: auth })).status).toBe(
			401,
		);
		expect((await handshake(bindings, owner.access_token)).status).toBe(401);
		const mcp = await call(bindings, "/mcp", {
			method: "POST",
			headers: { ...auth, "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		expect(mcp.status).toBe(401);
	});

	it("refuses vault and memory tokens on the owner console", async () => {
		const bindings = consoleEnv();
		const device = await issueDeviceToken(
			bindings,
			await registerClient(bindings, DEVICE_CALLBACK_URI),
		);
		const adapter = await issueAdapterToken(bindings);
		for (const token of [device.access_token, adapter.access_token, "bogus"]) {
			expect((await readState(bindings, token)).status).toBe(401);
			expect(
				(
					await act(bindings, token, {
						action: "set_semantic_budget",
						budget: { daily_recalls: 1, monthly_recalls: 1 },
						expected_owner_revision: 0,
					})
				).status,
			).toBe(401);
		}
		expect((await call(bindings, "/console/v1/memory")).status).toBe(401);
	});

	it("serves no owner console when memory is off", async () => {
		const bindings = consoleEnv(false);
		const clientId = await registerClient(bindings, DEVICE_CALLBACK_URI);
		const consent = await openConsent(bindings, await ownerAssertion(), {
			clientId,
			redirect: DEVICE_CALLBACK_URI,
			scope: "owner:memory",
			resource: CONSOLE_RESOURCE,
		});
		expect(consent.response.status).toBe(400);
		expect((await call(bindings, "/console/v1/memory")).status).toBe(404);
	});
});

describe("owner memory actions", () => {
	it("applies an action only at the observed owner revision", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		const budget = { daily_recalls: 1_000, monthly_recalls: 25_000 };
		const stale = await act(bindings, owner, {
			action: "set_semantic_budget",
			budget,
			expected_owner_revision: 7,
		});
		expect(stale.status).toBe(412);
		expect(await stale.json()).toMatchObject({
			error: "stale_revision",
			owner_revision: 0,
		});
		expect((await state(bindings, owner)).budget).toEqual({
			daily_recalls: 0,
			monthly_recalls: 0,
		});
		const applied = await act(bindings, owner, {
			action: "set_semantic_budget",
			budget,
			expected_owner_revision: 0,
		});
		expect(applied.status).toBe(200);
		expect(await applied.json()).toEqual({ owner_revision: 1 });
		const current = await state(bindings, owner);
		expect(current.owner_revision).toBe(1);
		expect(current.budget).toEqual(budget);
	});

	it("refuses an invalid budget and an unknown action without a change", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		for (const body of [
			{
				action: "set_semantic_budget",
				budget: { daily_recalls: 2, monthly_recalls: 1 },
				expected_owner_revision: 0,
			},
			{ action: "drop_everything", expected_owner_revision: 0 },
		]) {
			const response = await act(bindings, owner, body);
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({ error: "invalid_request" });
		}
		expect((await state(bindings, owner)).owner_revision).toBe(0);
	});

	it("turns recall off and on for one grant with the kill switch", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		const adapter = await issueAdapterToken(bindings);
		const before = await state(bindings, owner);
		expect(before.grants).toHaveLength(1);
		const grant = before.grants[0];
		expect(grant).toMatchObject({
			role: "adapter",
			capture_enabled: true,
			recall_enabled: true,
			project_id: before.projects[0]?.project_id,
		});
		expect((await handshake(bindings, adapter.access_token)).status).toBe(200);
		const off = await act(bindings, owner, {
			action: "set_grant_controls",
			grant_id: grant?.grant_id,
			capture_enabled: false,
			recall_enabled: false,
			expected_owner_revision: before.owner_revision,
		});
		expect(off.status).toBe(200);
		const refused = await handshake(bindings, adapter.access_token);
		expect(refused.status).toBe(403);
		expect(await refused.json()).toMatchObject({ error: "grant_disabled" });
		const stub = vaultOf(bindings);
		const context = {
			client_id: grant?.client_id ?? "",
			grant_id: grant?.grant_id ?? "",
			scopes: ["memory:capture", "memory:recall"],
		};
		expect(await stub.memoryCaptureEnabled(context)).toBe(false);
		const on = await act(bindings, owner, {
			action: "set_grant_controls",
			grant_id: grant?.grant_id,
			capture_enabled: true,
			recall_enabled: true,
			expected_owner_revision: before.owner_revision + 1,
		});
		expect(on.status).toBe(200);
		expect((await handshake(bindings, adapter.access_token)).status).toBe(200);
		expect(await stub.memoryCaptureEnabled(context)).toBe(true);
		const after = await state(bindings, owner);
		expect(after.grants[0]).toMatchObject({
			capture_enabled: true,
			recall_enabled: true,
		});
		expect(after.grants[0]?.last_used_at).not.toBeNull();
	});

	it("revokes one memory grant and removes it from the live list", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		const adapter = await issueAdapterToken(bindings);
		const before = await state(bindings, owner);
		const revoked = await act(bindings, owner, {
			action: "revoke_grant",
			grant_id: before.grants[0]?.grant_id,
			expected_owner_revision: before.owner_revision,
		});
		expect(revoked.status).toBe(200);
		const after = await state(bindings, owner);
		expect(after.grants).toEqual([]);
		expect(after.owner_revision).toBe(before.owner_revision + 1);
		expect((await handshake(bindings, adapter.access_token)).status).toBe(401);
		const again = await act(bindings, owner, {
			action: "revoke_grant",
			grant_id: before.grants[0]?.grant_id,
			expected_owner_revision: after.owner_revision,
		});
		expect(again.status).toBe(404);
	});

	it("withdraws an alias, suspends, resumes and deletes a project at exact revisions", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		await issueAdapterToken(bindings);
		let current = await state(bindings, owner);
		const project = current.projects[0];
		expect(project).toBeDefined();
		const busy = await act(bindings, owner, {
			action: "delete_project",
			project_id: project?.project_id,
			expected_owner_revision: current.owner_revision,
		});
		expect(busy.status).toBe(409);
		expect(await busy.json()).toMatchObject({ error: "in_use" });
		expect((await state(bindings, owner)).owner_revision).toBe(
			current.owner_revision,
		);
		for (const action of [
			{
				action: "set_project_state",
				project_id: project?.project_id,
				state: "suspended",
			},
			{
				action: "set_project_state",
				project_id: project?.project_id,
				state: "active",
			},
			{
				action: "withdraw_alias",
				remote_key: project?.aliases[0]?.remote_key,
			},
			{ action: "revoke_grant", grant_id: current.grants[0]?.grant_id },
			{ action: "delete_project", project_id: project?.project_id },
		]) {
			const response = await act(bindings, owner, {
				...action,
				expected_owner_revision: current.owner_revision,
			});
			expect(response.status).toBe(200);
			current = await state(bindings, owner);
		}
		expect(current.projects).toEqual([]);
		const absent = await act(bindings, owner, {
			action: "set_project_state",
			project_id: project?.project_id,
			state: "active",
			expected_owner_revision: current.owner_revision,
		});
		expect(absent.status).toBe(404);
	});

	it("adds 1 to the owner revision for an owner page change", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		await issueAdapterToken(bindings);
		const before = await state(bindings, owner);
		expect(
			await vaultOf(bindings).setMemoryProjectState(
				"synthetic-owner",
				before.projects[0]?.project_id ?? "",
				"suspended",
			),
		).toBe(true);
		expect((await state(bindings, owner)).owner_revision).toBe(
			before.owner_revision + 1,
		);
	});
});

describe("record deletion and promotion routes", () => {
	it("return not_implemented until memory records exist", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		for (const path of [
			"/console/v1/memory/records/deletions/preview",
			"/console/v1/memory/records/deletions",
			"/console/v1/memory/records/promotions/preview",
			"/console/v1/memory/records/promotions",
		]) {
			const response = await call(bindings, path, {
				method: "POST",
				headers: {
					authorization: `Bearer ${owner}`,
					"content-type": "application/json",
				},
				body: "{}",
			});
			expect(response.status).toBe(501);
			expect(await response.json()).toMatchObject({
				error: "not_implemented",
			});
		}
	});

	it("keeps the owner revision in a dedicated schema-12 table", async () => {
		const bindings = consoleEnv();
		await runInDurableObject(vaultOf(bindings), (_instance, durable) => {
			expect(
				durable.storage.sql
					.exec("SELECT value FROM meta WHERE key = 'schema_version'")
					.toArray(),
			).toEqual([{ value: "12" }]);
		});
	});
});
