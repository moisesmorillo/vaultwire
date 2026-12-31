import {
	createExecutionContext,
	env,
	runInDurableObject,
	waitOnExecutionContext,
} from "cloudflare:test";
import {
	DEVICE_CALLBACK_URI,
	MEMORY_OWNER_ISSUE_LIST_MAX,
	MemoryOwnerIssuesSchema,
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

/**
 * Sign a local Access assertion for `subject` and serve its public key through a stubbed JWKS
 * fetch. The default subject is the configured owner.
 */
async function ownerAssertion(subject = "synthetic-owner"): Promise<string> {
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
		.setSubject(subject)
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

/** Register one public client with the given redirect URIs through the production endpoint. */
async function registerClient(
	bindings: Env,
	redirect: string | readonly string[],
): Promise<string> {
	const response = await call(bindings, "/oauth/register", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			client_name: "Synthetic client",
			redirect_uris: typeof redirect === "string" ? [redirect] : redirect,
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
			budget: { daily_recalls: 1_000, monthly_recalls: 25_000 },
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

	it("refuses an owner request that mixes scopes", async () => {
		const bindings = consoleEnv();
		const clientId = await registerClient(bindings, DEVICE_CALLBACK_URI);
		for (const options of [
			{ scope: "owner:memory vault:read", resource: CONSOLE_RESOURCE },
			{ scope: "vault:read", resource: CONSOLE_RESOURCE },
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
		const budget = { daily_recalls: 0, monthly_recalls: 0 };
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
			daily_recalls: 1_000,
			monthly_recalls: 25_000,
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
			action: "revoke_client",
			grant_id: before.grants[0]?.grant_id,
			expected_owner_revision: before.owner_revision,
		});
		expect(revoked.status).toBe(200);
		const after = await state(bindings, owner);
		expect(after.grants).toEqual([]);
		expect(after.owner_revision).toBe(before.owner_revision + 1);
		expect((await handshake(bindings, adapter.access_token)).status).toBe(401);
		const again = await act(bindings, owner, {
			action: "revoke_client",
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
			{ action: "revoke_client", grant_id: current.grants[0]?.grant_id },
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

	it("adds 1 to the owner revision for an owner console change", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		await issueAdapterToken(bindings);
		const before = await state(bindings, owner);
		expect(
			(
				await sendMemoryAction(bindings, {
					action: "set_project_state",
					project_id: before.projects[0]?.project_id,
					state: "suspended",
				})
			).status,
		).toBe(200);
		expect((await state(bindings, owner)).owner_revision).toBe(
			before.owner_revision + 1,
		);
	});
});

describe("record deletion and promotion routes", () => {
	it("return not_implemented, because verified erasure and promotion do not exist", async () => {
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
			).toEqual([{ value: "23" }]);
		});
	});
});

/** Current owner revision, read in the Vault without an owner token. */
async function ownerRevision(bindings: Env): Promise<number> {
	return runInDurableObject(
		vaultOf(bindings),
		(_instance, durable) =>
			durable.storage.sql
				.exec<{ owner_revision: number }>(
					"SELECT owner_revision FROM memory_owner_state WHERE singleton = 1",
				)
				.toArray()[0]?.owner_revision ?? 0,
	);
}

/** Count the rows of `table` that match `column = value`, read in the Vault. */
async function countRows(
	bindings: Env,
	table: string,
	column: string,
	value: string,
): Promise<number> {
	return runInDurableObject(
		vaultOf(bindings),
		(_instance, durable) =>
			durable.storage.sql
				.exec<{ count: number }>(
					`SELECT COUNT(*) AS count FROM ${table} WHERE ${column} = ?`,
					value,
				)
				.one().count,
	);
}

/**
 * Send one change to the owner API as the console does: a new CSRF state first, then the JSON
 * body with that state, the browser cookie and the same-origin header. A client revocation or
 * removal without `given` sends the client generation that the API shows now.
 */
async function sendOwnerChange(
	bindings: Env,
	path: string,
	given?: unknown,
): Promise<Response> {
	const assertion = await ownerAssertion();
	const clientChange = /^(\/clients\/[^/]+)\/(?:revoke|remove)$/.exec(path);
	let body: unknown = given ?? {};
	if (clientChange && given === undefined) {
		const listed = await call(
			bindings,
			`/owner/api/v1${clientChange[1]}/grants`,
			{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
		);
		const { client } = (await listed.json()) as {
			client: { generation: number } | null;
		};
		body = { generation: client?.generation ?? 0 };
	}
	const opened = await call(bindings, "/owner/api/v1/csrf", {
		method: "POST",
		headers: { "Cf-Access-Jwt-Assertion": assertion, origin: ORIGIN },
	});
	const csrf = opened.ok
		? ((await opened.json()) as { csrf: string }).csrf
		: "";
	return call(bindings, `/owner/api/v1${path}`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin: ORIGIN,
			cookie: opened.headers.get("set-cookie")?.split(";")[0] ?? "",
			"x-vaultwire-csrf": csrf,
			"Cf-Access-Jwt-Assertion": assertion,
		},
		body: JSON.stringify(body),
	});
}

/** Send one owner memory action with the owner revision that the owner API shows now. */
async function sendMemoryAction(
	bindings: Env,
	action: Record<string, unknown>,
): Promise<Response> {
	const read = await call(bindings, "/owner/api/v1/memory", {
		headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() },
	});
	const view = (await read.json()) as {
		state: { owner_revision: number };
	};
	return sendOwnerChange(bindings, "/memory/actions", {
		action: { ...action, expected_owner_revision: view.state.owner_revision },
		confirm_zero: false,
	});
}

/** Issue one adapter token for {@link REMOTE} to a new web client, bound to `project`. */
async function issueAdapterTokenFor(
	bindings: Env,
	project: string,
): Promise<IssuedTokens> {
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
			["memory_project", project],
		],
	);
}

describe("owner console revocation authority", () => {
	it("refuses the owner token of a revoked plugin client without provider cleanup", async () => {
		const bindings = consoleEnv();
		const clientId = await registerClient(bindings, DEVICE_CALLBACK_URI);
		await issueDeviceToken(bindings, clientId);
		const owner = (await issueOwnerToken(bindings, clientId)).access_token;
		expect((await readState(bindings, owner)).status).toBe(200);
		// Only the Vault revocation runs. Provider KV keeps the token.
		expect(
			await vaultOf(bindings).revokeClient("synthetic-owner", clientId),
		).not.toBeNull();
		expect((await readState(bindings, owner)).status).toBe(401);
		expect(
			(
				await act(bindings, owner, {
					action: "set_semantic_budget",
					budget: { daily_recalls: 1, monthly_recalls: 1 },
					expected_owner_revision: 0,
				})
			).status,
		).toBe(401);
	});

	it("keeps a prior owner grant that waits for provider cleanup, but refuses its token", async () => {
		const bindings = consoleEnv();
		const clientId = await registerClient(bindings, DEVICE_CALLBACK_URI);
		const first = await issueOwnerToken(bindings, clientId);
		const firstGrant = await runInDurableObject(
			vaultOf(bindings),
			(_instance, durable) => {
				const grantId = durable.storage.sql
					.exec<{ grant_id: string }>(
						"SELECT grant_id FROM memory_owner_grants WHERE client_id = ?",
						clientId,
					)
					.one().grant_id;
				durable.storage.sql.exec(
					"UPDATE client_grants SET cleanup_pending = 1 WHERE grant_id = ?",
					grantId,
				);
				return grantId;
			},
		);
		const second = await issueOwnerToken(bindings, clientId);
		expect(
			await countRows(bindings, "client_grants", "grant_id", firstGrant),
		).toBe(1);
		expect((await readState(bindings, first.access_token)).status).toBe(401);
		expect((await readState(bindings, second.access_token)).status).toBe(200);
	});

	it("revokes the client first and reports the new revision when provider cleanup fails", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		const adapter = await issueAdapterToken(bindings);
		const before = await state(bindings, owner);
		const kv = bindings.OAUTH_KV;
		if (!kv) throw new Error("test KV is missing");
		const failing = new Proxy(kv, {
			/** Make every KV `delete` throw, so provider cleanup fails. Other members pass through. */
			get(target, property, receiver) {
				if (property === "delete")
					return async () => {
						throw new Error("synthetic KV failure");
					};
				const value = Reflect.get(target, property, receiver);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		const failingBindings = { ...bindings, OAUTH_KV: failing };
		const revoked = await act(failingBindings, owner, {
			action: "revoke_client",
			grant_id: before.grants[0]?.grant_id,
			expected_owner_revision: before.owner_revision,
		});
		expect(revoked.status).toBe(200);
		expect(await revoked.json()).toEqual({
			owner_revision: before.owner_revision + 1,
		});
		const after = await state(bindings, owner);
		expect(after.owner_revision).toBe(before.owner_revision + 1);
		expect(after.grants).toEqual([]);
		expect((await handshake(bindings, adapter.access_token)).status).toBe(401);
		expect(
			await countRows(
				bindings,
				"client_grants",
				"grant_id",
				before.grants[0]?.grant_id ?? "",
			),
		).toBe(1);
		await runInDurableObject(vaultOf(bindings), (_instance, durable) => {
			expect(
				durable.storage.sql
					.exec<{ cleanup_pending: number }>(
						"SELECT cleanup_pending FROM client_grants WHERE grant_id = ?",
						before.grants[0]?.grant_id ?? "",
					)
					.one().cleanup_pending,
			).toBe(1);
		});
	});

	it("stores no refresh token for an owner grant and refuses every refresh", async () => {
		const bindings = consoleEnv();
		const clientId = await registerClient(bindings, DEVICE_CALLBACK_URI);
		const owner = await issueOwnerToken(bindings, clientId);
		const [userId, grantId] = owner.access_token.split(":");
		const stored = await bindings.OAUTH_KV?.get<Record<string, unknown>>(
			`grant:${userId}:${grantId}`,
			{ type: "json" },
		);
		expect(stored).toBeTruthy();
		expect(stored?.refreshTokenId).toBeUndefined();
		expect(stored?.previousRefreshTokenId).toBeUndefined();
		for (const candidate of [
			`${userId}:${grantId}:synthetic-refresh-secret`,
			`${userId}:${grantId}:`,
			owner.access_token,
		]) {
			const refresh = await call(bindings, "/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "refresh_token",
					client_id: clientId,
					refresh_token: candidate,
					resource: CONSOLE_RESOURCE,
				}),
			});
			expect(refresh.status).toBe(400);
			expect(
				(await refresh.json()) as { access_token?: string },
			).not.toHaveProperty("access_token");
		}
	});

	it("adds nothing to the owner revision when a vault-only client is revoked or removed", async () => {
		const bindings = consoleEnv();
		const clientId = await registerClient(bindings, DEVICE_CALLBACK_URI);
		await issueDeviceToken(bindings, clientId);
		const path = `/clients/${encodeURIComponent(clientId)}`;
		expect((await sendOwnerChange(bindings, `${path}/revoke`)).status).toBe(
			200,
		);
		expect((await sendOwnerChange(bindings, `${path}/remove`)).status).toBe(
			200,
		);
		expect(await ownerRevision(bindings)).toBe(0);
	});

	it("adds 1 when the owner revokes a client that holds only an owner grant", async () => {
		const bindings = consoleEnv();
		const clientId = await registerClient(bindings, DEVICE_CALLBACK_URI);
		await issueOwnerToken(bindings, clientId);
		expect(
			await vaultOf(bindings).revokeClient("synthetic-owner", clientId),
		).not.toBeNull();
		expect(await ownerRevision(bindings)).toBe(1);
	});
});

describe("memory grant refresh", () => {
	it("adds 1 for the first code exchange and nothing for refreshes", async () => {
		const bindings = consoleEnv();
		const clientId = await registerClient(bindings, WEB_REDIRECT);
		let tokens = await authorize(
			bindings,
			{
				clientId,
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
		// One for the enrollment, one for the new memory grant.
		expect(await ownerRevision(bindings)).toBe(2);
		for (let refresh = 0; refresh < 3; refresh += 1) {
			const response = await call(bindings, "/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "refresh_token",
					client_id: clientId,
					refresh_token: tokens.refresh_token ?? "",
					resource: MEMORY_RESOURCE,
				}),
			});
			expect(response.status).toBe(200);
			tokens = (await response.json()) as IssuedTokens;
		}
		expect(await ownerRevision(bindings)).toBe(2);
		expect((await handshake(bindings, tokens.access_token)).status).toBe(200);
	});

	it("filters the owner scope out of a memory resource request", async () => {
		const bindings = consoleEnv();
		const options = {
			clientId: await registerClient(bindings, WEB_REDIRECT),
			redirect: WEB_REDIRECT,
			scope: "memory:recall memory:capture owner:memory",
			resource: MEMORY_RESOURCE,
			remote: REMOTE,
		};
		const consent = await openConsent(
			bindings,
			await ownerAssertion(),
			options,
		);
		expect(consent.response.status).toBe(200);
		expect(consent.html).not.toContain("owner:memory");
		const token = await authorize(bindings, options, [
			["memory_remote", REMOTE],
			["memory_project", "new"],
		]);
		expect(token.scope.split(" ").sort()).toEqual([
			"memory:capture",
			"memory:recall",
		]);
		expect((await handshake(bindings, token.access_token)).status).toBe(200);
	});
});

describe("owner console consent", () => {
	it("refuses a client that registered the plugin callback and a web redirect", async () => {
		const bindings = consoleEnv();
		const clientId = await registerClient(bindings, [
			DEVICE_CALLBACK_URI,
			WEB_REDIRECT,
		]);
		const consent = await openConsent(bindings, await ownerAssertion(), {
			clientId,
			redirect: DEVICE_CALLBACK_URI,
			scope: "owner:memory",
			resource: CONSOLE_RESOURCE,
		});
		expect(consent.response.status).toBe(400);
		expect(consent.html).not.toContain('name="handle"');
	});

	it("refuses an Access subject that is not the owner", async () => {
		const bindings = consoleEnv();
		const clientId = await registerClient(bindings, DEVICE_CALLBACK_URI);
		const options = {
			clientId,
			redirect: DEVICE_CALLBACK_URI,
			scope: "owner:memory",
			resource: CONSOLE_RESOURCE,
		};
		const stranger = await openConsent(
			bindings,
			await ownerAssertion("synthetic-stranger"),
			options,
		);
		expect(stranger.response.status).toBe(401);
		expect(stranger.html).not.toContain('name="handle"');
		const opened = await openConsent(bindings, await ownerAssertion(), options);
		const approved = await call(bindings, "/authorize/consent", {
			method: "POST",
			redirect: "manual",
			headers: {
				"content-type": "application/x-www-form-urlencoded",
				cookie: opened.response.headers.get("set-cookie")?.split(";")[0] ?? "",
				"Cf-Access-Jwt-Assertion": await ownerAssertion("synthetic-stranger"),
			},
			body: new URLSearchParams({
				handle: opened.html.match(/name="handle" value="([^"]+)"/)?.[1] ?? "",
				decision: "approve",
			}),
		});
		expect(approved.status).toBe(401);
		expect(approved.headers.get("location")).toBeNull();
	});

	it("filters the owner scope out of an MCP request for every advertised scope", async () => {
		const bindings = consoleEnv();
		const metadata = (await (
			await call(bindings, "/.well-known/oauth-authorization-server")
		).json()) as { scopes_supported: string[] };
		expect(metadata.scopes_supported).toContain("owner:memory");
		const clientId = await registerClient(bindings, WEB_REDIRECT);
		const options = {
			clientId,
			redirect: WEB_REDIRECT,
			scope: metadata.scopes_supported.join(" "),
			resource: `${ORIGIN}/mcp`,
		};
		const consent = await openConsent(
			bindings,
			await ownerAssertion(),
			options,
		);
		expect(consent.response.status).toBe(200);
		expect(consent.html).not.toContain("owner:memory");
		const token = await authorize(bindings, options, [
			["scope", "vault:read"],
			["scope", "vault:write"],
		]);
		expect(token.scope.split(" ")).not.toContain("owner:memory");
		const origin = await openConsent(bindings, await ownerAssertion(), {
			...options,
			resource: ORIGIN,
		});
		expect(origin.response.status).toBe(200);
		expect(origin.html).not.toContain("owner:memory");
	});

	it("keeps the plugin client's display name and kind at an owner consent", async () => {
		const bindings = consoleEnv();
		const clientId = await registerClient(bindings, DEVICE_CALLBACK_URI);
		await issueDeviceToken(bindings, clientId);
		expect(
			await vaultOf(bindings).renameClient(
				"synthetic-owner",
				clientId,
				"Owner tablet",
			),
		).toBe(true);
		/** Stored display name and kind of the plugin client. */
		const identity = () =>
			runInDurableObject(vaultOf(bindings), (_instance, durable) =>
				durable.storage.sql
					.exec<{ name: string; kind: string | null }>(
						"SELECT name, kind FROM client_generations WHERE client_id = ?",
						clientId,
					)
					.one(),
			);
		const before = await identity();
		await issueOwnerToken(bindings, clientId);
		expect(await identity()).toEqual({ ...before, name: "Owner tablet" });
	});

	it("publishes no console resource or owner scope when memory is off", async () => {
		const bindings = consoleEnv(false);
		expect(
			(await call(bindings, "/.well-known/oauth-protected-resource/console"))
				.status,
		).toBe(404);
		const metadata = (await (
			await call(bindings, "/.well-known/oauth-authorization-server")
		).json()) as { scopes_supported: string[] };
		expect(metadata.scopes_supported).toEqual([
			"vault:read",
			"vault:write",
			"vault:delete",
		]);
	});
});

describe("owner revision for every owner-visible change", () => {
	it("adds 1 for each memory enrollment and each registered memory grant", async () => {
		const bindings = consoleEnv();
		expect(await ownerRevision(bindings)).toBe(0);
		await issueAdapterToken(bindings);
		expect(await ownerRevision(bindings)).toBe(2);
	});

	it("adds 1 when an enrollment activates a withdrawn alias again", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		await issueAdapterToken(bindings);
		const project = (await state(bindings, owner)).projects[0];
		const withdrawn = await sendMemoryAction(bindings, {
			action: "withdraw_alias",
			remote_key: project?.aliases[0]?.remote_key ?? "",
		});
		expect(withdrawn.status).toBe(200);
		const before = await ownerRevision(bindings);
		await issueAdapterTokenFor(bindings, project?.project_id ?? "");
		expect(await ownerRevision(bindings)).toBe(before + 2);
		const after = await state(bindings, owner);
		expect(after.projects[0]?.aliases[0]?.state).toBe("active");
	});

	it("adds 1 for the alias withdraw and project delete actions", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		await issueAdapterToken(bindings);
		const current = await state(bindings, owner);
		const project = current.projects[0];
		let revision = await ownerRevision(bindings);
		expect(
			(
				await sendMemoryAction(bindings, {
					action: "withdraw_alias",
					remote_key: project?.aliases[0]?.remote_key ?? "",
				})
			).status,
		).toBe(200);
		expect(await ownerRevision(bindings)).toBe(revision + 1);
		revision += 1;
		expect(
			(
				await sendOwnerChange(
					bindings,
					`/clients/${encodeURIComponent(current.grants[0]?.client_id ?? "")}/revoke`,
				)
			).status,
		).toBe(200);
		expect(await ownerRevision(bindings)).toBe(revision + 1);
		revision += 1;
		expect(
			(
				await sendMemoryAction(bindings, {
					action: "delete_project",
					project_id: project?.project_id ?? "",
				})
			).status,
		).toBe(200);
		expect(await ownerRevision(bindings)).toBe(revision + 1);
		expect((await state(bindings, owner)).projects).toEqual([]);
	});

	it("adds 1 for the client revoke and remove changes", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		await issueAdapterToken(bindings);
		const clientId = (await state(bindings, owner)).grants[0]?.client_id ?? "";
		const before = await ownerRevision(bindings);
		const path = `/clients/${encodeURIComponent(clientId)}`;
		expect((await sendOwnerChange(bindings, `${path}/revoke`)).status).toBe(
			200,
		);
		expect(await ownerRevision(bindings)).toBe(before + 1);
		expect((await sendOwnerChange(bindings, `${path}/remove`)).status).toBe(
			200,
		);
		expect(await ownerRevision(bindings)).toBe(before + 2);
	});
});

describe("owner control rows follow their grant", () => {
	it("removes the kill switches of a removed client", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		await issueAdapterToken(bindings);
		const current = await state(bindings, owner);
		const grant = current.grants[0];
		expect(
			(
				await act(bindings, owner, {
					action: "set_grant_controls",
					grant_id: grant?.grant_id,
					capture_enabled: false,
					recall_enabled: true,
					expected_owner_revision: current.owner_revision,
				})
			).status,
		).toBe(200);
		expect(
			await countRows(
				bindings,
				"memory_grant_controls",
				"grant_id",
				grant?.grant_id ?? "",
			),
		).toBe(1);
		const path = `/clients/${encodeURIComponent(grant?.client_id ?? "")}`;
		expect((await sendOwnerChange(bindings, `${path}/revoke`)).status).toBe(
			200,
		);
		expect((await sendOwnerChange(bindings, `${path}/remove`)).status).toBe(
			200,
		);
		expect(
			await countRows(
				bindings,
				"memory_grant_controls",
				"grant_id",
				grant?.grant_id ?? "",
			),
		).toBe(0);
	});

	it("removes the kill switches of a deleted project's grants", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		await issueAdapterToken(bindings);
		let current = await state(bindings, owner);
		const grant = current.grants[0];
		const project = current.projects[0];
		for (const action of [
			{
				action: "set_grant_controls",
				grant_id: grant?.grant_id,
				capture_enabled: true,
				recall_enabled: false,
			},
			{ action: "revoke_client", grant_id: grant?.grant_id },
			{ action: "delete_project", project_id: project?.project_id },
		]) {
			const response = await act(bindings, owner, {
				...action,
				expected_owner_revision: current.owner_revision,
			});
			expect(response.status).toBe(200);
			current = await state(bindings, owner);
		}
		expect(
			await countRows(
				bindings,
				"memory_grant_controls",
				"grant_id",
				grant?.grant_id ?? "",
			),
		).toBe(0);
	});

	it("removes the owner grant record of a removed plugin client", async () => {
		const bindings = consoleEnv();
		const clientId = await registerClient(bindings, DEVICE_CALLBACK_URI);
		await issueOwnerToken(bindings, clientId);
		expect(
			await countRows(bindings, "memory_owner_grants", "client_id", clientId),
		).toBe(1);
		const path = `/clients/${encodeURIComponent(clientId)}`;
		expect((await sendOwnerChange(bindings, `${path}/revoke`)).status).toBe(
			200,
		);
		expect((await sendOwnerChange(bindings, `${path}/remove`)).status).toBe(
			200,
		);
		expect(
			await countRows(bindings, "memory_owner_grants", "client_id", clientId),
		).toBe(0);
	});
});

/** Read the owner issue list with a bearer token. */
async function readIssues(bindings: Env, token: string): Promise<Response> {
	return call(bindings, "/console/v1/memory/issues", {
		headers: { authorization: `Bearer ${token}` },
	});
}

/** Insert one memory issue row directly into the Vault of the test environment. */
async function seedIssue(
	bindings: Env,
	row: {
		id: string;
		kind: string;
		scope: string | null;
		subject: string;
		state: "open" | "resolved";
		createdAt: number;
	},
): Promise<void> {
	await runInDurableObject(vaultOf(bindings), (_instance, durable) => {
		durable.storage.sql.exec(
			"INSERT INTO memory_issues (issue_id, kind, scope, subject, state, created_at, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
			row.id,
			row.kind,
			row.scope,
			row.subject,
			row.state,
			row.createdAt,
			row.state === "resolved" ? row.createdAt + 1 : null,
		);
	});
}

describe("owner memory issues", () => {
	it("lists no issue and no semantic use on a new vault", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		const response = await readIssues(bindings, owner);
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		expect(MemoryOwnerIssuesSchema.parse(await response.json())).toEqual({
			issues: [],
			budget_use: {
				today_recalls: 0,
				month_recalls: 0,
				recovery_reserve: 2_500,
			},
		});
	});

	it("reports the semantic recalls of the current UTC day and month and the reserve", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		const iso = new Date().toISOString();
		await runInDurableObject(vaultOf(bindings), (_instance, durable) => {
			const sql = durable.storage.sql;
			sql.exec("INSERT INTO memory_semantic_budget VALUES (1, 100, 1000, 1)");
			sql.exec(
				"INSERT INTO memory_semantic_use VALUES (?, 3, 1, 6144, 1024, 1), (?, 7, 1, 14336, 1024, 1), ('day:2000-01-01', 9, 0, 0, 0, 1)",
				`day:${iso.slice(0, 10)}`,
				`month:${iso.slice(0, 7)}`,
			);
		});
		const response = await readIssues(bindings, owner);
		expect(
			MemoryOwnerIssuesSchema.parse(await response.json()).budget_use,
		).toEqual({
			today_recalls: 3,
			month_recalls: 7,
			recovery_reserve: 100,
		});
	});

	it("lists open issues newest first and leaves the owner state unchanged", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		const before = await state(bindings, owner);
		const project = "b".repeat(32);
		await seedIssue(bindings, {
			id: "issue-1",
			kind: "capacity",
			scope: project,
			subject: `${project}:active_entries`,
			state: "open",
			createdAt: 10,
		});
		await seedIssue(bindings, {
			id: "issue-2",
			kind: "inactive",
			scope: "general",
			subject: "Agents/Memory/general/x.md",
			state: "open",
			createdAt: 20,
		});
		await seedIssue(bindings, {
			id: "issue-3",
			kind: "issue_overflow",
			scope: null,
			subject: "memory_issues",
			state: "resolved",
			createdAt: 30,
		});
		const response = await readIssues(bindings, owner);
		expect(response.status).toBe(200);
		expect(MemoryOwnerIssuesSchema.parse(await response.json())).toEqual({
			issues: [
				{
					kind: "inactive",
					scope: "general",
					subject: "Agents/Memory/general/x.md",
					first_seen: 20,
				},
				{
					kind: "capacity",
					scope: project,
					subject: `${project}:active_entries`,
					first_seen: 10,
				},
			],
			budget_use: {
				today_recalls: 0,
				month_recalls: 0,
				recovery_reserve: 2_500,
			},
		});
		expect(await state(bindings, owner)).toEqual(before);
	});

	it("orders issues of one opening time by issue ID, newest ID first", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		for (const id of ["issue-a", "issue-c", "issue-b"])
			await seedIssue(bindings, {
				id,
				kind: "unbound",
				scope: null,
				subject: `Agents/Memory/general/${id}.md`,
				state: "open",
				createdAt: 5,
			});
		const body = MemoryOwnerIssuesSchema.parse(
			await (await readIssues(bindings, owner)).json(),
		);
		expect(body.issues.map((issue) => issue.subject)).toEqual([
			"Agents/Memory/general/issue-c.md",
			"Agents/Memory/general/issue-b.md",
			"Agents/Memory/general/issue-a.md",
		]);
	});

	it("refuses an owner token when the configured owner is another Access subject", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		const other = { ...bindings, OWNER_SUBJECT: "synthetic-stranger" };
		expect((await readState(other, owner)).status).toBe(401);
		expect((await readIssues(other, owner)).status).toBe(401);
		expect((await readIssues(bindings, owner)).status).toBe(200);
	});

	it("bounds the list at the open cap plus the overflow marker", async () => {
		const bindings = consoleEnv();
		const owner = (await issueOwnerToken(bindings)).access_token;
		await runInDurableObject(vaultOf(bindings), (_instance, durable) => {
			for (let index = 0; index < MEMORY_OWNER_ISSUE_LIST_MAX + 4; index += 1)
				durable.storage.sql.exec(
					"INSERT INTO memory_issues (issue_id, kind, scope, subject, state, created_at, resolved_at) VALUES (?, 'unbound', NULL, ?, 'open', ?, NULL)",
					`issue-${index}`,
					`Agents/Memory/general/${index}.md`,
					index,
				);
		});
		const body = MemoryOwnerIssuesSchema.parse(
			await (await readIssues(bindings, owner)).json(),
		);
		expect(body.issues).toHaveLength(MEMORY_OWNER_ISSUE_LIST_MAX);
		expect(body.issues[0]?.first_seen).toBe(MEMORY_OWNER_ISSUE_LIST_MAX + 3);
	});

	it("refuses vault, memory and absent tokens, and is absent when memory is off", async () => {
		const bindings = consoleEnv();
		const device = await issueDeviceToken(
			bindings,
			await registerClient(bindings, DEVICE_CALLBACK_URI),
		);
		const adapter = await issueAdapterToken(bindings);
		for (const token of [device.access_token, adapter.access_token, "bogus"])
			expect((await readIssues(bindings, token)).status).toBe(401);
		expect((await call(bindings, "/console/v1/memory/issues")).status).toBe(
			401,
		);
		const off = consoleEnv(false);
		expect((await call(off, "/console/v1/memory/issues")).status).toBe(404);
	});
});
