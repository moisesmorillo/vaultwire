/**
 * Shared helpers of the memory OAuth tests in the production entry: a synthetic Access owner,
 * public client registration, memory and vault consent, token issue, and Vault reads.
 * @packageDocumentation
 */
import {
	createExecutionContext,
	runInDurableObject,
	waitOnExecutionContext,
} from "cloudflare:test";
import type { MemoryOwnerAction, OwnerApiMemory } from "@vaultwire/protocol";
import type { Env } from "@worker/env";
import productionWorker from "@worker/index";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { expect, vi } from "vitest";

/** Origin of the local test service. */
export const ORIGIN = "https://service.test";
/** Canonical URI of the memory protected resource. */
export const MEMORY_RESOURCE = `${ORIGIN}/memory`;
/** Redirect URI that every synthetic client registers. */
export const REDIRECT = "https://flow.test/callback";

/** Lazily created signing key of the synthetic Access owner. */
let ownerKeyPair: Awaited<ReturnType<typeof generateKeyPair>> | undefined;
/** Public JWK of {@link ownerKeyPair}, served by the stubbed JWKS fetch. */
let ownerJwk: Awaited<ReturnType<typeof exportJWK>> | undefined;

/** Sign a local Access assertion and serve its public key through a stubbed JWKS fetch. */
export async function ownerAssertion(): Promise<string> {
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
 * bindings never leak between tests, and memory enabled unless `enabled` is false. `base` is
 * the test environment of the calling suite.
 */
export function memoryEnv(base: Env, enabled = true): Env {
	return {
		...base,
		VAULT_OBJECT_NAME: `memory-oauth-${crypto.randomUUID()}`,
		MEMORY_ENABLED: enabled ? "true" : undefined,
	};
}

/** Send one request through the production entry with the given environment. */
export async function call(
	bindings: Env,
	path: string,
	init: RequestInit = {},
	origin = ORIGIN,
): Promise<Response> {
	const context = createExecutionContext();
	const response = await productionWorker.fetch(
		new Request(`${origin}${path}`, init),
		bindings,
		context,
	);
	await waitOnExecutionContext(context);
	return response;
}

/** Register one public client through the production registration endpoint. */
export async function registerClient(bindings: Env): Promise<string> {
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
export async function pkce(): Promise<{ verifier: string; challenge: string }> {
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
export async function openConsent(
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
export interface IssuedTokens {
	access_token: string;
	refresh_token: string;
	scope: string;
}

/**
 * Approve one memory authorization and do not exchange its code, as an abandoned consent
 * does. Returns the redirect location and the PKCE verifier. Throws `consent failed <status>`
 * when the approval does not redirect.
 */
export async function approveMemoryConsent(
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
export async function issueMemoryToken(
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
export async function issueVaultToken(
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
export async function handshake(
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
export async function mcp(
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
export async function epochOf(bindings: Env): Promise<unknown> {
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
export const VAULT_ROUTES: Array<[string, string]> = [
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
export const SESSION = "session-0001";

/** Refresh one memory grant, asking for `scope` when it is given. */
export function refreshMemory(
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
export function vaultOf(bindings: Env) {
	return bindings.VAULTS.get(
		bindings.VAULTS.idFromName(bindings.VAULT_OBJECT_NAME ?? ""),
	);
}

/**
 * Wait until the Vault has no open memory reconcile and its alarm handler ended. A new Vault and
 * each project enrollment ask for a reconcile one millisecond later. Without this wait, that
 * alarm can change rows or the alarm time between two steps of a test. The alarm is `null`
 * while its handler runs, and the handler sets the next one at its end.
 */
export async function settleMemoryReconcile(bindings: Env): Promise<void> {
	const vault = vaultOf(bindings);
	await vi.waitFor(
		() =>
			runInDurableObject(vault, async (instance, state) => {
				const coordinator = Reflect.get(instance, "mutationCoordinator");
				expect(coordinator.memoryReconcilePending()).toBe(false);
				expect(await state.storage.getAlarm()).not.toBeNull();
			}),
		{ timeout: 10_000, interval: 5 },
	);
}

/**
 * Return the ID of the project whose display folder is `displayPath`, or, with `prefix`,
 * starts with it.
 */
export async function projectIdOf(
	bindings: Env,
	displayPath: string,
	prefix = false,
): Promise<string> {
	const overview =
		await vaultOf(bindings).readMemoryOwnerState("synthetic-owner");
	const project = overview?.projects.find((item) =>
		prefix
			? item.display_path.startsWith(displayPath)
			: item.display_path === displayPath,
	);
	if (!project) throw new Error(`no project ${displayPath}`);
	return project.project_id;
}

/** Owner action of a test, without its revision. */
type UnrevisionedAction = MemoryOwnerAction extends infer Action
	? Action extends MemoryOwnerAction
		? Omit<Action, "expected_owner_revision">
		: never
	: never;

/** Apply one owner action in the Vault at the current owner revision. Returns its success. */
export async function applyOwnerAction(
	bindings: Env,
	action: UnrevisionedAction,
): Promise<boolean> {
	const vault = vaultOf(bindings);
	const state = await vault.readMemoryOwnerState("synthetic-owner");
	const outcome = await vault.applyMemoryOwnerAction("synthetic-owner", {
		...action,
		expected_owner_revision: state?.owner_revision,
	});
	return outcome.ok;
}

/** Path prefix of the owner API. */
const OWNER_API = "/owner/api/v1";

/** Read the owner memory state through the owner API. `view` is `null` when the read fails. */
export async function readOwnerMemory(
	bindings: Env,
	assertion: string,
): Promise<{ response: Response; view: OwnerApiMemory | null }> {
	const response = await call(bindings, `${OWNER_API}/memory`, {
		headers: { "Cf-Access-Jwt-Assertion": assertion },
	});
	return {
		response,
		view: response.ok
			? ((await response.clone().json()) as OwnerApiMemory)
			: null,
	};
}

/**
 * Send one change to the owner API as the console does: a new CSRF state first, then the JSON
 * body with that state, the browser cookie and the same-origin header.
 */
export async function sendOwnerChange(
	bindings: Env,
	path: string,
	body: unknown = {},
): Promise<Response> {
	const assertion = await ownerAssertion();
	const state = await call(bindings, `${OWNER_API}/csrf`, {
		method: "POST",
		headers: { "Cf-Access-Jwt-Assertion": assertion, origin: ORIGIN },
	});
	const csrf = state.ok ? ((await state.json()) as { csrf: string }).csrf : "";
	return call(bindings, `${OWNER_API}${path}`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin: ORIGIN,
			cookie: state.headers.get("set-cookie")?.split(";")[0] ?? "",
			"x-vaultwire-csrf": csrf,
			"Cf-Access-Jwt-Assertion": assertion,
		},
		body: JSON.stringify(body),
	});
}

/**
 * Send one owner memory action through the owner API with the owner revision that the API shows
 * now. `confirmZero` is the separate confirmation of a zero semantic budget.
 */
export async function sendOwnerMemoryAction(
	bindings: Env,
	action: Record<string, unknown>,
	confirmZero = false,
): Promise<Response> {
	const { view } = await readOwnerMemory(bindings, await ownerAssertion());
	return sendOwnerChange(bindings, "/memory/actions", {
		action: {
			...action,
			expected_owner_revision: view?.state.owner_revision ?? 0,
		},
		confirm_zero: confirmZero,
	});
}
