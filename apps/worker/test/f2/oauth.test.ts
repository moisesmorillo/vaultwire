import { env, SELF } from "cloudflare:test";
import { OAuthAuthorizationServer } from "@cloudflare/workers-oauth-provider";
import { DEVICE_CALLBACK_URI, VaultScopeSchema } from "@vaultwire/protocol";
import type { Env } from "@worker/env";
import productionWorker from "@worker/index";
import {
	createAuthorizationServerOptions,
	createAuthorizeHandler,
} from "@worker/infrastructure/auth/oauth";
import { deriveProviderUserId } from "@worker/infrastructure/auth/provider-identity";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";

let ownerKeyPair: Awaited<ReturnType<typeof generateKeyPair>> | undefined;
let ownerJwk: Awaited<ReturnType<typeof exportJWK>> | undefined;

/** Sign a local Access assertion and expose its public key through a local JWKS response. */
async function ownerAssertion(expiry = "1h"): Promise<string> {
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
		.setExpirationTime(expiry)
		.sign(ownerKeyPair.privateKey);
}

/** Register a public client through the production Worker endpoint. */
async function registerPublicClient(
	redirectUri = "https://flow.test/callback",
	clientName = "Synthetic flow client",
): Promise<{ client_id: string }> {
	const response = await SELF.fetch("https://service.test/oauth/register", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			client_name: clientName,
			redirect_uris: [redirectUri],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		}),
	});
	expect(response.status).toBe(201);
	return (await response.json()) as { client_id: string };
}

/** Create the verifier and S256 challenge pair required by OAuth 2.1. */
function createPkce(): { verifier: string; challenge: Promise<string> } {
	const verifier =
		"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-._~";
	const challenge = crypto.subtle
		.digest("SHA-256", new TextEncoder().encode(verifier))
		.then((digest) =>
			btoa(String.fromCharCode(...new Uint8Array(digest)))
				.replaceAll("+", "-")
				.replaceAll("/", "_")
				.replaceAll("=", ""),
		);
	return { verifier, challenge };
}

/** Fail a test with a clear message when a required response field is absent. */
function requireValue<T>(value: T | null | undefined, label: string): T {
	if (value === null || value === undefined)
		throw new Error(`${label} is missing`);
	return value;
}

/**
 * Create one authorization request and exchange its code using the real entry point.
 * `resource` names the RFC 8707 indicator sent on both requests. The parameter default is
 * the origin resource that the plugin sends. `null` omits the indicator, so the server
 * `defaultResource` applies, which is `<origin>/mcp`. `consentHeaders` adds browser
 * headers, such as platform hints, to the consent POST only. The consent form always
 * submits a `client_name` field, which the Worker must ignore.
 */
async function issueAccessToken(
	clientId: string,
	assertion: string,
	scope: string,
	redirectUri = "https://flow.test/callback",
	selectedScopes = scope.split(" "),
	resource: string | null = "https://service.test",
	consentHeaders: Record<string, string> = {},
): Promise<{
	access_token: string;
	refresh_token: string;
	scope: string;
	resource: string;
	authorization_code: string;
}> {
	const { verifier, challenge } = createPkce();
	const query = new URLSearchParams({
		response_type: "code",
		client_id: clientId,
		redirect_uri: redirectUri,
		scope,
		state: "synthetic-state",
		code_challenge: await challenge,
		code_challenge_method: "S256",
		...(resource === null ? {} : { resource }),
	});
	const consent = await SELF.fetch(`https://service.test/authorize?${query}`, {
		headers: { "Cf-Access-Jwt-Assertion": assertion },
	});
	const cookie = consent.headers.get("set-cookie")?.split(";")[0] ?? "";
	const handle =
		(await consent.text()).match(/name="handle" value="([^"]+)"/)?.[1] ?? "";
	const consentForm = new URLSearchParams({
		handle,
		decision: "approve",
		client_name: "Named client",
	});
	for (const selectedScope of selectedScopes)
		consentForm.append("scope", selectedScope);
	const approved = await SELF.fetch("https://service.test/authorize/consent", {
		method: "POST",
		redirect: "manual",
		headers: {
			...consentHeaders,
			"content-type": "application/x-www-form-urlencoded",
			cookie,
			"Cf-Access-Jwt-Assertion": assertion,
		},
		body: consentForm,
	});
	const location = approved.headers.get("location");
	if (!location)
		throw new Error(
			`authorization redirect missing with ${approved.status}: ${await approved.text()}`,
		);
	const redirect = location;
	const code = requireValue(
		new URL(redirect).searchParams.get("code"),
		"authorization code",
	);
	const response = await SELF.fetch("https://service.test/oauth/token", {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			client_id: clientId,
			code,
			redirect_uri: redirectUri,
			code_verifier: verifier,
			...(resource === null ? {} : { resource }),
		}),
	});
	expect(response.status).toBe(200);
	return {
		...((await response.json()) as {
			access_token: string;
			refresh_token: string;
			scope: string;
			resource: string;
		}),
		authorization_code: code,
	};
}

/** Count cleanup KV and registry calls while preserving real local state. */
function trackOwnerCleanupEnv(
	hooks: {
		failListPrefix?: string;
		afterList?: (prefix: string) => Promise<void>;
	} = {},
): {
	bindings: Env;
	counts: {
		kv: number;
		list: number;
		get: number;
		delete: number;
		registry: number;
	};
} {
	const kv = requireValue(env.OAUTH_KV, "OAuth KV binding");
	const counts = { kv: 0, list: 0, get: 0, delete: 0, registry: 0 };
	const trackedKv = new Proxy(kv, {
		/** Count provider list, get, and delete calls through the real KV namespace. */
		get(target, property) {
			const value = Reflect.get(target, property, target);
			if (!["list", "get", "delete"].includes(String(property)))
				return typeof value === "function" ? value.bind(target) : value;
			return async (...args: unknown[]) => {
				counts.kv += 1;
				if (property === "list") {
					counts.list += 1;
					const input = args[0] as { prefix?: unknown } | undefined;
					const prefix = typeof input?.prefix === "string" ? input.prefix : "";
					if (prefix === hooks.failListPrefix)
						throw new Error("Synthetic provider list failure");
					const result = await Reflect.apply(value, target, args);
					await hooks.afterList?.(prefix);
					return result;
				}
				if (property === "get") counts.get += 1;
				if (property === "delete") counts.delete += 1;
				return await Reflect.apply(value, target, args);
			};
		},
	});
	const vaults = new Proxy(env.VAULTS, {
		/** Return real Durable Object stubs and count cleanup authority calls. */
		get(target, property) {
			const value = Reflect.get(target, property, target);
			if (property !== "get")
				return typeof value === "function" ? value.bind(target) : value;
			return (id: Parameters<typeof env.VAULTS.get>[0]) => {
				const stub = target.get(id);
				return new Proxy(stub, {
					/** Count CSRF, denial, and completion RPCs through the real stub. */
					get(stubTarget, method) {
						const operation = Reflect.get(stubTarget, method, stubTarget);
						if (
							![
								"consumeOwnerCsrf",
								"revokeClient",
								"markGrantCleanupComplete",
							].includes(String(method))
						)
							return operation;
						return async (...args: unknown[]) => {
							counts.registry += 1;
							return await Reflect.apply(operation, stubTarget, args);
						};
					},
				});
			};
		},
	});
	const bindings = new Proxy(env, {
		/** Replace only provider KV and registry bindings for call observation. */
		get(target, property) {
			if (property === "OAUTH_KV") return trackedKv;
			if (property === "VAULTS") return vaults;
			return Reflect.get(target, property, target);
		},
	}) as Env;
	return { bindings, counts };
}

/** Revoke one client through the owner form with verified Access and CSRF. */
async function revokeOwnerClient(
	assertion: string,
	clientId: string,
	bindings: Env = env,
): Promise<void> {
	const page = await SELF.fetch("https://service.test/owner/clients", {
		headers: { "Cf-Access-Jwt-Assertion": assertion },
	});
	const html = await page.text();
	const csrf = requireValue(
		html.match(/name="csrf" value="([^"]+)"/)?.[1],
		"owner csrf state",
	);
	const cookie = requireValue(
		page.headers.get("set-cookie")?.split(";")[0],
		"owner browser cookie",
	);
	const request = new Request(
		`https://service.test/owner/clients/${encodeURIComponent(clientId)}/revoke`,
		{
			method: "POST",
			headers: {
				"content-type": "application/x-www-form-urlencoded",
				origin: "https://service.test",
				cookie,
				"Cf-Access-Jwt-Assertion": assertion,
			},
			body: new URLSearchParams({ csrf }),
		},
	);
	const response = await productionWorker.fetch(request, bindings);
	expect(response.status).toBe(303);
}

/** Create an authorization code without exchanging it so a test can control its callback order. */
async function createAuthorizationCode(
	clientId: string,
	assertion: string,
): Promise<{ code: string; verifier: string }> {
	const { verifier, challenge } = createPkce();
	const query = new URLSearchParams({
		response_type: "code",
		client_id: clientId,
		redirect_uri: "https://flow.test/callback",
		scope: "vault:read",
		state: "controlled-race",
		code_challenge: await challenge,
		code_challenge_method: "S256",
		resource: "https://service.test",
	});
	const consent = await SELF.fetch(`https://service.test/authorize?${query}`, {
		headers: { "Cf-Access-Jwt-Assertion": assertion },
	});
	const cookie = consent.headers.get("set-cookie")?.split(";")[0] ?? "";
	const handle = requireValue(
		(await consent.text()).match(/name="handle" value="([^"]+)"/)?.[1],
		"consent handle",
	);
	const approved = await SELF.fetch("https://service.test/authorize/consent", {
		method: "POST",
		redirect: "manual",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			cookie,
			"Cf-Access-Jwt-Assertion": assertion,
		},
		body: new URLSearchParams({
			handle,
			decision: "approve",
			scope: "vault:read",
		}),
	});
	const redirect = new URL(
		requireValue(approved.headers.get("location"), "authorization redirect"),
	);
	return {
		code: requireValue(redirect.searchParams.get("code"), "authorization code"),
		verifier,
	};
}

/** Create a pinned-provider legacy code with raw identity and a current durable consent fence. */
async function createLegacyAuthorizationCode(
	clientId: string,
	scope = "vault:read",
): Promise<{ code: string; verifier: string }> {
	const { verifier, challenge } = createPkce();
	const query = new URLSearchParams({
		response_type: "code",
		client_id: clientId,
		redirect_uri: "https://flow.test/callback",
		scope,
		state: "legacy-transition-fixture",
		code_challenge: await challenge,
		code_challenge_method: "S256",
		resource: "https://service.test",
	});
	const options = requireValue(
		createAuthorizationServerOptions(env),
		"provider options",
	);
	const api = new OAuthAuthorizationServer(options).getOAuthApi(env);
	const authRequest = await api.parseAuthRequest(
		new Request(`https://service.test/authorize?${query}`),
	);
	const consent = await api.beginConsent(authRequest);
	const cookie = consent.headers.get("set-cookie")?.split(";")[0] ?? "";
	const approved = await api.approveConsent(
		new Request("https://service.test/authorize/consent", {
			headers: { cookie },
		}),
		consent.handle,
	);
	const vault = env.VAULTS.get(env.VAULTS.idFromName(env.VAULT_OBJECT_NAME!));
	const fence = await vault.beginClientConsent(
		"synthetic-owner",
		clientId,
		"Pinned legacy fixture",
		null,
	);
	const legacyCode = await api.completeAuthorization({
		request: approved.request,
		userId: "synthetic-owner",
		metadata: { client_name: "Pinned legacy fixture" },
		scope: approved.request.scope,
		props: {
			client_id: clientId,
			generation: fence.generation,
			consent_id: fence.consent_id,
		},
	});
	return {
		code: requireValue(
			new URL(legacyCode.redirectTo).searchParams.get("code"),
			"legacy authorization code",
		),
		verifier,
	};
}

/** Pause the real registry RPC before or after its durable transaction for race tests. */
function holdGrantRegistration(
	bindings: Env,
	position: "before" | "after",
): { env: Env; reached: Promise<void>; release: () => void } {
	/** Signals after the callback reaches the selected RPC boundary. */
	let signalReached = () => {};
	/** Releases the callback to finish the real grant-registration RPC. */
	let resumeRegistration = () => {};
	const reached = new Promise<void>((resolve) => {
		signalReached = resolve;
	});
	const gate = new Promise<void>((resolve) => {
		resumeRegistration = resolve;
	});
	const namespace = new Proxy(bindings.VAULTS, {
		/** Wraps namespace lookup while preserving its other Worker binding methods. */
		get(target, property) {
			const value = Reflect.get(target, property, target);
			if (property !== "get")
				return typeof value === "function" ? value.bind(target) : value;
			return (id: Parameters<typeof bindings.VAULTS.get>[0]) => {
				const stub = target.get(id);
				/** Calls the actual Durable Object method through the RPC stub. */
				const register = (
					...args: Parameters<typeof stub.registerClientGrant>
				) => stub.registerClientGrant(...args);
				/** Stops callback progress on the requested side of durable registration. */
				const intercept = async (
					...args: Parameters<typeof stub.registerClientGrant>
				) => {
					if (position === "before") {
						signalReached();
						await gate;
						return register(...args);
					}
					const result = await register(...args);
					signalReached();
					await gate;
					return result;
				};
				return new Proxy(stub, {
					/** Replaces only grant registration with its controlled test wrapper. */
					get(targetStub, method) {
						if (method === "registerClientGrant") return intercept;
						return Reflect.get(targetStub, method, targetStub);
					},
				});
			};
		},
	});
	const controlledEnv = new Proxy(bindings, {
		/** Supplies the wrapped namespace and delegates every other binding unchanged. */
		get(target, property) {
			return property === "VAULTS"
				? namespace
				: Reflect.get(target, property, target);
		},
	}) as Env;
	return { env: controlledEnv, reached, release: resumeRegistration };
}

/** Build a real production token request that uses the controlled Worker environment. */
function exchangeRequest(body: URLSearchParams): Request {
	return new Request("https://service.test/oauth/token", {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body,
	});
}

/** Read the provider's creation and expiry timestamps for one synthetic access token. */
async function readAccessTokenTimes(
	token: string,
): Promise<{ createdAt: number; expiresAt: number }> {
	const [userId, grantId] = token.split(":");
	const digest = new Uint8Array(
		await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)),
	);
	const tokenId = Array.from(digest, (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
	const kv = requireValue(env.OAUTH_KV, "OAuth KV binding");
	const stored = (await kv.get(`token:${userId}:${grantId}:${tokenId}`, {
		type: "json",
	})) as { createdAt?: unknown; expiresAt?: unknown } | null;
	if (
		!stored ||
		typeof stored.createdAt !== "number" ||
		typeof stored.expiresAt !== "number"
	)
		throw new Error("Synthetic OAuth token timestamps are missing");
	return { createdAt: stored.createdAt, expiresAt: stored.expiresAt };
}

/** Mark one stored access token as expired to test the production token check. */
async function expireAccessToken(token: string): Promise<void> {
	const [userId, grantId] = token.split(":");
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(token),
	);
	const tokenId = Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
	const kv = requireValue(env.OAUTH_KV, "OAuth KV binding");
	const key = `token:${userId}:${grantId}:${tokenId}`;
	const stored = (await kv.get(key, { type: "json" })) as Record<
		string,
		unknown
	> | null;
	if (!stored) throw new Error("OAuth token record is missing");
	await kv.put(
		key,
		JSON.stringify({ ...stored, expiresAt: Math.floor(Date.now() / 1000) - 1 }),
	);
}

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("production OAuth entry", () => {
	it("routes REST, owner, consent, and grant work through the configured object name", async () => {
		const selectedNames: string[] = [];
		const vaults = new Proxy(env.VAULTS, {
			/** Preserve the namespace while recording every selected object name. */
			get(target, property) {
				if (property === "idFromName")
					return (name: string) => {
						selectedNames.push(name);
						return target.idFromName(name);
					};
				const value = Reflect.get(target, property, target);
				return typeof value === "function" ? value.bind(target) : value;
			},
		});
		const bindings = new Proxy(env, {
			/** Replace only the namespace binding for routing observation. */
			get(target, property) {
				return property === "VAULTS"
					? vaults
					: Reflect.get(target, property, target);
			},
		}) as Env;
		const client = await registerPublicClient();
		const assertion = await ownerAssertion();
		const token = await issueAccessToken(
			client.client_id,
			assertion,
			"vault:read",
		);
		const rest = await productionWorker.fetch(
			new Request("https://service.test/v1/vault", {
				headers: { authorization: `Bearer ${token.access_token}` },
			}),
			bindings,
		);
		expect(rest.status).toBe(200);
		await rest.text();
		for (const path of [
			"/owner/clients",
			"/owner/measurements?format=json",
			"/owner/exports",
			"/owner/blob-gc",
		]) {
			const response = await productionWorker.fetch(
				new Request(`https://service.test${path}`, {
					headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() },
				}),
				bindings,
			);
			expect(response.status).toBe(200);
			await response.text();
		}
		const { verifier, challenge } = createPkce();
		const query = new URLSearchParams({
			response_type: "code",
			client_id: client.client_id,
			redirect_uri: "https://flow.test/callback",
			scope: "vault:read",
			state: "object-name-consent",
			code_challenge: await challenge,
			code_challenge_method: "S256",
			resource: "https://service.test",
		});
		const consentHandler = createAuthorizeHandler();
		const consentPage = await consentHandler.fetch?.(
			new Request(`https://service.test/authorize?${query}`, {
				headers: { "Cf-Access-Jwt-Assertion": assertion },
			}) as Parameters<NonNullable<typeof consentHandler.fetch>>[0],
			bindings,
			{} as ExecutionContext,
		);
		expect(consentPage?.status).toBe(200);
		const cookie = consentPage?.headers.get("set-cookie")?.split(";")[0] ?? "";
		const handle = (await consentPage?.text())?.match(
			/name="handle" value="([^"]+)"/,
		)?.[1];
		const consent = await consentHandler.fetch?.(
			new Request("https://service.test/authorize/consent", {
				method: "POST",
				headers: {
					"Cf-Access-Jwt-Assertion": assertion,
					cookie,
					"content-type": "application/x-www-form-urlencoded",
				},
				body: new URLSearchParams({
					handle: handle ?? "",
					decision: "approve",
					scope: "vault:read",
				}),
			}) as Parameters<NonNullable<typeof consentHandler.fetch>>[0],
			bindings,
			{} as ExecutionContext,
		);
		expect(consent?.status).toBe(302);
		const location = consent?.headers.get("location");
		const authorizationCode = location
			? new URL(location).searchParams.get("code")
			: null;
		expect(authorizationCode).toBeTruthy();
		const tokenResponse = await productionWorker.fetch(
			new Request("https://service.test/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "authorization_code",
					client_id: client.client_id,
					code: authorizationCode ?? "",
					redirect_uri: "https://flow.test/callback",
					code_verifier: verifier,
					resource: "https://service.test",
				}),
			}),
			bindings,
		);
		expect(tokenResponse.status).toBe(200);
		await tokenResponse.text();
		expect(selectedNames.length).toBeGreaterThan(0);
		expect(selectedNames).toEqual(
			Array.from({ length: selectedNames.length }, () => "vaultwire-f2-tests"),
		);
		expect(selectedNames).not.toContain("service.test");
	});

	it("fails closed at the Worker entry when the object name is missing or empty", async () => {
		for (const objectName of [undefined, ""] as const) {
			const idFromName = vi.fn();
			const bindings = new Proxy(env, {
				/** Override object selection to test the Worker entry guard. */
				get(target, property) {
					if (property === "VAULT_OBJECT_NAME") return objectName;
					if (property === "VAULTS")
						return { idFromName } as unknown as Env["VAULTS"];
					return Reflect.get(target, property, target);
				},
			}) as Env;
			const response = await productionWorker.fetch(
				new Request("https://service.test/v1/vault"),
				bindings,
			);
			expect(response.status).toBe(503);
			expect(await response.text()).toBe("Vault object name is not configured");
			expect(response.headers.get("cache-control")).toBe("no-store");
			expect(idFromName).not.toHaveBeenCalled();
		}
	});

	it("rejects consent requests without an object name before namespace access", async () => {
		const idFromName = vi.fn();
		const missingName = new Proxy(env, {
			/** Hide object selection while leaving OAuth and Access fixtures intact. */
			get(target, property) {
				if (property === "VAULT_OBJECT_NAME") return undefined;
				if (property === "VAULTS")
					return { idFromName } as unknown as Env["VAULTS"];
				return Reflect.get(target, property, target);
			},
		}) as Env;
		const assertion = await ownerAssertion();
		const handler = createAuthorizeHandler();
		for (const [path, method] of [
			["/authorize", "GET"],
			["/authorize/consent", "POST"],
		] as const) {
			const response = await handler.fetch?.(
				new Request(`https://service.test${path}`, {
					method,
					headers: { "Cf-Access-Jwt-Assertion": assertion },
				}) as Parameters<NonNullable<typeof handler.fetch>>[0],
				missingName,
				{} as ExecutionContext,
			);
			expect(response?.status).toBe(401);
		}
		expect(idFromName).not.toHaveBeenCalled();
	});
	it("publishes configured issuer, grant types, and origin resource", async () => {
		const response = await SELF.fetch(
			"https://service.test/.well-known/oauth-authorization-server",
		);
		expect(response.status).toBe(200);
		const metadata = (await response.json()) as Record<string, unknown>;
		expect(metadata.issuer).toBe("https://service.test");
		expect(metadata.grant_types_supported).toEqual([
			"authorization_code",
			"refresh_token",
		]);
		expect(metadata.scopes_supported).toEqual(VaultScopeSchema.options);
		const resource = await SELF.fetch(
			"https://service.test/.well-known/oauth-protected-resource",
		);
		const resourceMetadata = (await resource.json()) as Record<string, unknown>;
		expect(resourceMetadata.resource).toBe("https://service.test");
		expect(resourceMetadata.scopes_supported).toEqual(VaultScopeSchema.options);
		expect(
			(
				await SELF.fetch(
					"https://untrusted.test/.well-known/oauth-authorization-server",
				)
			).status,
		).toBe(404);
	});

	it("uses protected-resource scopes for a real OAuth token and MCP initialize", async () => {
		const resource = await SELF.fetch(
			"https://service.test/.well-known/oauth-protected-resource/mcp",
		);
		const metadata = (await resource.json()) as {
			resource: string;
			scopes_supported: string[];
		};
		const scopes = metadata.scopes_supported.join(" ");
		const client = await registerPublicClient();
		const token = await issueAccessToken(
			client.client_id,
			await ownerAssertion(),
			scopes,
			undefined,
			undefined,
			metadata.resource,
		);
		const opaqueIdentity = await deriveProviderUserId(
			"synthetic-owner",
			"https://service.test",
		);
		expect(token.authorization_code.startsWith(`${opaqueIdentity}:`)).toBe(
			true,
		);
		expect(token.access_token.startsWith(`${opaqueIdentity}:`)).toBe(true);
		expect(token.refresh_token.startsWith(`${opaqueIdentity}:`)).toBe(true);
		expect(token.authorization_code).not.toContain("synthetic-owner");
		const response = await SELF.fetch("https://service.test/mcp", {
			method: "POST",
			headers: {
				authorization: `Bearer ${token.access_token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: {
					protocolVersion: "2025-03-26",
					capabilities: {},
					clientInfo: { name: "scope-discovery-test", version: "1" },
				},
			}),
		});
		expect(response.status).toBe(200);
		await response.text();
	});

	it("denies an old-identity token at the empty Vaultwire registry without a content write", async () => {
		const client = await registerPublicClient();
		const oldIdentitySeparator = [
			"obsidian",
			"-ai",
			"-bridge/provider-identity/v1",
		].join("");
		const oldIdentityDigest = new Uint8Array(
			await crypto.subtle.digest(
				"SHA-256",
				new TextEncoder().encode(
					JSON.stringify([
						oldIdentitySeparator,
						"https://service.test",
						"synthetic-owner",
					]),
				),
			),
		);
		const oldUserId = `oab${"1_"}${Array.from(oldIdentityDigest, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
		const oldObjectName = ["obsidian", "-bridge", ".mmorillo.dev"].join("");
		const oldEnv = new Proxy(env, {
			/** Select the released object name only for old-token creation. */
			get(target, property) {
				return property === "VAULT_OBJECT_NAME"
					? oldObjectName
					: Reflect.get(target, property, target);
			},
		}) as Env;
		const options = requireValue(
			createAuthorizationServerOptions(oldEnv),
			"old provider options",
		);
		const oldRegistry = env.VAULTS.get(env.VAULTS.idFromName(oldObjectName));
		const fence = await oldRegistry.beginClientConsent(
			"synthetic-owner",
			client.client_id,
			"Released client",
			null,
		);
		options.tokenExchangeCallback = async ({
			clientId,
			grantId,
			requestedScope,
			userId,
			props,
		}) => {
			expect(userId).toBe(oldUserId);
			const accepted = await oldRegistry.registerClientGrant({
				owner_subject: "synthetic-owner",
				client_id: clientId,
				grant_id: grantId,
				generation: props?.generation,
				consent_id: props?.consent_id,
			});
			if (!accepted) throw new Error("Old registry rejected its fixture grant");
			return {
				newProps: {
					...props,
					client_id: clientId,
					grant_id: grantId,
					generation: fence.generation,
					consent_id: fence.consent_id,
				},
				accessTokenScope: requestedScope,
			};
		};
		const api = new OAuthAuthorizationServer(options).getOAuthApi(oldEnv);
		const { verifier, challenge } = createPkce();
		const authorization = new URLSearchParams({
			response_type: "code",
			client_id: client.client_id,
			redirect_uri: "https://flow.test/callback",
			scope: "vault:read vault:write",
			state: "old-object-token",
			code_challenge: await challenge,
			code_challenge_method: "S256",
			resource: "https://service.test",
		});
		const authRequest = await api.parseAuthRequest(
			new Request(`https://service.test/authorize?${authorization}`),
		);
		const consent = await api.beginConsent(authRequest);
		const cookie = consent.headers.get("set-cookie")?.split(";")[0] ?? "";
		const approved = await api.approveConsent(
			new Request("https://service.test/authorize/consent", {
				headers: { cookie },
			}),
			consent.handle,
		);
		const completed = await api.completeAuthorization({
			request: approved.request,
			userId: oldUserId,
			metadata: { client_name: "Released client" },
			scope: approved.request.scope,
			props: {
				client_id: client.client_id,
				generation: fence.generation,
				consent_id: fence.consent_id,
			},
		});
		const code = requireValue(
			new URL(completed.redirectTo).searchParams.get("code"),
			"old-identity authorization code",
		);
		const issued = await new OAuthAuthorizationServer(options).fetch(
			new Request("https://service.test/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "authorization_code",
					client_id: client.client_id,
					code,
					redirect_uri: "https://flow.test/callback",
					code_verifier: verifier,
					resource: "https://service.test",
				}),
			}),
			oldEnv,
			{} as ExecutionContext,
		);
		expect(issued.status).toBe(200);
		const token = (await issued.json()) as { access_token: string };
		expect(token.access_token.startsWith(`${oldUserId}:`)).toBe(true);

		const newObjectName = requireValue(
			env.VAULT_OBJECT_NAME,
			"new object name",
		);
		const newRegistry = env.VAULTS.get(env.VAULTS.idFromName(newObjectName));
		let contentWrites = 0;
		const observedVaults = new Proxy(env.VAULTS, {
			/** Keep real registry RPCs and count any content commit. */
			get(target, property) {
				if (property !== "get") {
					const value = Reflect.get(target, property, target);
					return typeof value === "function" ? value.bind(target) : value;
				}
				return (id: Parameters<typeof env.VAULTS.get>[0]) => {
					const stub = target.get(id);
					return new Proxy(stub, {
						/** Count content commit attempts while preserving the real stub. */
						get(stubTarget, method) {
							if (method === "commitText")
								return async (...args: Parameters<typeof stub.commitText>) => {
									contentWrites += 1;
									return await stub.commitText(...args);
								};
							return Reflect.get(stubTarget, method, stubTarget);
						},
					});
				};
			},
		});
		const newEnv = new Proxy(env, {
			/** Observe content commit calls without replacing registry authority. */
			get(target, property) {
				return property === "VAULTS"
					? observedVaults
					: Reflect.get(target, property, target);
			},
		}) as Env;
		const response = await productionWorker.fetch(
			new Request("https://service.test/v1/files/old-token-denied.md", {
				method: "PUT",
				headers: {
					authorization: `Bearer ${token.access_token}`,
					"content-type": "text/markdown",
					"if-none-match": "*",
					"x-vault-epoch": "0".repeat(32),
				},
				body: "must not be stored",
			}),
			newEnv,
			{} as ExecutionContext,
		);
		expect(response.status).toBe(401);
		expect(contentWrites).toBe(0);
		expect(
			await oldRegistry.listClientGrants("synthetic-owner", client.client_id),
		).toMatchObject({
			grants: [
				expect.objectContaining({ grant_id: token.access_token.split(":")[1] }),
			],
		});
		expect(
			await newRegistry.listClientGrants("synthetic-owner", client.client_id),
		).toMatchObject({
			grants: [],
		});
	});

	it("rejects other provider identities and invalid callback configuration before registration", async () => {
		let registrations = 0;
		let namespaceSelections = 0;
		const vaults = new Proxy(env.VAULTS, {
			/** Count namespace selection and wrap stubs for grant registration. */
			get(target, property) {
				if (property === "idFromName")
					return (name: string) => {
						namespaceSelections += 1;
						return target.idFromName(name);
					};
				const value = Reflect.get(target, property, target);
				if (property !== "get")
					return typeof value === "function" ? value.bind(target) : value;
				return (id: Parameters<typeof env.VAULTS.get>[0]) => {
					const stub = target.get(id);
					return new Proxy(stub, {
						/** Count durable registration while delegating all other methods. */
						get(stubTarget, method) {
							if (method === "registerClientGrant")
								return async (
									...args: Parameters<typeof stub.registerClientGrant>
								) => {
									registrations += 1;
									return await stub.registerClientGrant(...args);
								};
							return Reflect.get(stubTarget, method, stubTarget);
						},
					});
				};
			},
		});
		const guardedEnv = new Proxy(env, {
			/** Replace only the registry namespace used by the callback. */
			get(target, property) {
				return property === "VAULTS"
					? vaults
					: Reflect.get(target, property, target);
			},
		}) as Env;
		const options = requireValue(
			createAuthorizationServerOptions(env),
			"provider options",
		);
		const callback = requireValue(
			options.tokenExchangeCallback,
			"token exchange callback",
		);
		const oldIdentityDigest = new Uint8Array(
			await crypto.subtle.digest(
				"SHA-256",
				new TextEncoder().encode(
					JSON.stringify([
						["obsidian", "-ai", "-bridge/provider-identity/v1"].join(""),
						"https://service.test",
						"synthetic-owner",
					]),
				),
			),
		);
		const oldProviderIdentity = `${["oab", "1_"].join("")}${Array.from(oldIdentityDigest, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
		const invalidIdentities = [
			"synthetic-other-owner",
			oldProviderIdentity,
			await deriveProviderUserId(
				"synthetic-other-owner",
				"https://service.test",
			),
			await deriveProviderUserId("synthetic-owner", "https://other.test"),
		];
		for (const userId of invalidIdentities) {
			await expect(
				callback({
					grantType: "authorization_code",
					clientId: "synthetic-client",
					grantId: "synthetic-grant",
					scope: ["vault:read"],
					requestedScope: ["vault:read"],
					userId,
					props: { generation: 1, consent_id: "synthetic-consent" },
					env: guardedEnv,
				} as Parameters<typeof callback>[0]),
			).rejects.toMatchObject({ code: "invalid_grant" });
		}
		const invalidConfigurations: Array<
			Partial<Env> & { VAULT_OBJECT_NAME?: string }
		> = [
			{ VAULT_OBJECT_NAME: undefined },
			{ VAULT_OBJECT_NAME: "other-stable-object-name" },
			{ VAULT_OBJECT_NAME: "" },
			{ OWNER_SUBJECT: undefined },
			{ SERVICE_ORIGIN: "http://service.test" },
			{ OWNER_SUBJECT: "synthetic-other-owner" },
			{ SERVICE_ORIGIN: "https://other.test" },
		];
		for (const override of invalidConfigurations) {
			const callbackEnv = new Proxy(guardedEnv, {
				/** Override one callback configuration value without changing other bindings. */
				get(target, property) {
					return property in override
						? override[property as keyof Env]
						: Reflect.get(target, property, target);
				},
			}) as Env;
			await expect(
				callback({
					grantType: "authorization_code",
					clientId: "synthetic-client",
					grantId: "synthetic-grant",
					scope: ["vault:read"],
					requestedScope: ["vault:read"],
					userId: await deriveProviderUserId(
						"synthetic-owner",
						"https://service.test",
					),
					props: { generation: 1, consent_id: "synthetic-consent" },
					env: callbackEnv,
				} as Parameters<typeof callback>[0]),
			).rejects.toMatchObject({ code: "invalid_grant" });
		}
		expect(registrations).toBe(0);
		expect(namespaceSelections).toBe(0);
		expect(
			createAuthorizationServerOptions(
				new Proxy(env, {
					/** Hide the required object-name binding for configuration validation. */
					get(target, property) {
						return property === "VAULT_OBJECT_NAME"
							? undefined
							: Reflect.get(target, property, target);
					},
				}) as Env,
			),
		).toBeNull();
	});

	it("denies unauthenticated owner and REST requests before durable work", async () => {
		expect(
			(await SELF.fetch("https://service.test/authorize?response_type=code"))
				.status,
		).toBe(401);
		expect(
			(
				await SELF.fetch("https://service.test/authorize?response_type=code", {
					headers: { "Cf-Access-Jwt-Assertion": "not-a-jwt" },
				})
			).status,
		).toBe(401);
		const bodyRequest = new Request(
			"https://service.test/v1/files/private.md",
			{
				method: "PUT",
				body: "must not reach the DO or R2",
			},
		);
		expect((await productionWorker.fetch(bodyRequest, env)).status).toBe(401);
		expect(bodyRequest.bodyUsed).toBe(false);
		expect((await SELF.fetch("https://service.test/mcp")).status).toBe(401);
		expect(
			(
				await SELF.fetch("https://service.test/v1/vault", {
					headers: {
						authorization: "Bearer malformed-external-token",
						"X-OAB-Verified-Authorization": JSON.stringify({
							client_id: "forged",
							grant_id: "forged",
							scopes: ["vault:read", "vault:write", "vault:delete"],
						}),
					},
				})
			).status,
		).toBe(401);
	});

	it.each([
		["missing OAuth KV", { OAUTH_KV: undefined }],
		["invalid owner configuration", { OWNER_SUBJECT: "" }],
	] as const)(
		"denies protected production traffic before identity, vault, or body demand with %s",
		async (_label, override) => {
			const vaultCalls = { lookup: 0, read: 0, mutation: 0 };
			const vaults = new Proxy(env.VAULTS, {
				/** Observe namespace access and any subsequent vault authority call. */
				get(target, property) {
					if (property === "get")
						return (id: Parameters<typeof env.VAULTS.get>[0]) => {
							vaultCalls.lookup += 1;
							const stub = target.get(id);
							return new Proxy(stub, {
								/** Count read or mutation authority calls after namespace selection. */
								get(stubTarget, method) {
									const operation = Reflect.get(stubTarget, method, stubTarget);
									if (typeof operation !== "function") return operation;
									return (...args: unknown[]) => {
										const name = String(method);
										if (name.startsWith("read")) vaultCalls.read += 1;
										if (
											/^(begin|authorize|commit|finish|revoke|rename|register)/.test(
												name,
											)
										)
											vaultCalls.mutation += 1;
										return Reflect.apply(operation, stubTarget, args);
									};
								},
							});
						};
					const value = Reflect.get(target, property, target);
					return typeof value === "function" ? value.bind(target) : value;
				},
			});
			const guardedEnv = new Proxy(env, {
				/** Override only the test configuration and vault namespace. */
				get(target, property) {
					if (property in override)
						return override[property as keyof typeof override];
					return property === "VAULTS"
						? vaults
						: Reflect.get(target, property, target);
				},
			}) as Env;
			let bodyPulls = 0;
			const body = new ReadableStream<Uint8Array>(
				{
					/** Count request-body demand on the protected production path. */
					pull() {
						bodyPulls += 1;
					},
				},
				{ highWaterMark: 0 },
			);
			const request = new Request("https://service.test/v1/files/private.md", {
				method: "PUT",
				headers: {
					authorization: "Bearer not-a-provider-token",
					"X-OAB-Verified-Authorization": JSON.stringify({
						client_id: "forged",
						grant_id: "forged",
						scopes: ["vault:read", "vault:write", "vault:delete"],
					}),
				},
				body,
			});
			const response = await productionWorker.fetch(request, guardedEnv);
			expect(response.status).toBeGreaterThanOrEqual(400);
			expect(vaultCalls).toEqual({ lookup: 0, read: 0, mutation: 0 });
			expect(bodyPulls).toBe(0);
			expect(request.bodyUsed).toBe(false);
		},
	);

	it("uses provider-validated identity instead of a forged internal header when configured", async () => {
		const client = await registerPublicClient();
		const assertion = await ownerAssertion();
		const token = await issueAccessToken(
			client.client_id,
			assertion,
			"vault:read",
		);
		const response = await SELF.fetch("https://service.test/v1/vault", {
			headers: {
				authorization: `Bearer ${token.access_token}`,
				"X-OAB-Verified-Authorization": JSON.stringify({
					client_id: "forged",
					grant_id: "forged",
					scopes: ["vault:write", "vault:delete"],
				}),
			},
		});
		expect(response.status).toBe(200);
	});

	it("registers and exchanges codes for only the exact Obsidian private callback", async () => {
		const client = await registerPublicClient(
			DEVICE_CALLBACK_URI,
			"Obsidian desktop",
		);
		const token = await issueAccessToken(
			client.client_id,
			await ownerAssertion(),
			"vault:read vault:write vault:delete",
			DEVICE_CALLBACK_URI,
		);
		expect(token.access_token).toEqual(expect.any(String));
		for (const redirectUri of [
			"otherapp://callback",
			"http://remote.test/callback",
		]) {
			const rejected = await SELF.fetch("https://service.test/oauth/register", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					client_name: "Rejected redirect client",
					redirect_uris: [redirectUri],
					grant_types: ["authorization_code", "refresh_token"],
					response_types: ["code"],
					token_endpoint_auth_method: "none",
				}),
			});
			expect(rejected.status).toBe(400);
		}
		const options = createAuthorizationServerOptions(env);
		const providerApi = new OAuthAuthorizationServer(
			requireValue(options, "OAuth provider options"),
		).getOAuthApi(env);
		const preRegistered = await providerApi.createClient({
			redirectUris: ["otherapp://callback"],
			grantTypes: ["authorization_code", "refresh_token"],
			responseTypes: ["code"],
			tokenEndpointAuthMethod: "none",
		});
		const { challenge } = createPkce();
		const authorization = new URLSearchParams({
			response_type: "code",
			client_id: preRegistered.clientId,
			redirect_uri: "otherapp://callback",
			scope: "vault:read",
			state: "private-callback-policy",
			code_challenge: await challenge,
			code_challenge_method: "S256",
			resource: "https://service.test",
		});
		expect(
			(
				await SELF.fetch(`https://service.test/authorize?${authorization}`, {
					headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() },
				})
			).status,
		).toBe(400);
	});

	it("stores a derived client name and kind and ignores a submitted client_name", async () => {
		const assertion = await ownerAssertion();
		const loopback = "http://127.0.0.1:33418/callback";
		const cases: {
			redirect: string;
			name: string;
			headers: Record<string, string>;
			expected: string;
			kind: "device" | "agent" | "app";
		}[] = [
			{
				redirect: loopback,
				name: "Claude Code",
				headers: { "sec-ch-ua-platform": '"macOS"' },
				expected: "Claude Code · macOS",
				kind: "agent",
			},
			{
				redirect: loopback,
				name: "Claude",
				headers: {
					"user-agent":
						"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
				},
				expected: "OAuth client · Windows",
				kind: "agent",
			},
			{
				redirect: "https://flow.test/callback",
				name: "Synthetic\u0007 flow   client",
				headers: { "sec-ch-ua-platform": '"macOS"' },
				expected: "Synthetic flow client",
				kind: "app",
			},
			{
				redirect: DEVICE_CALLBACK_URI,
				name: "Mac",
				headers: { "sec-ch-ua-platform": '"macOS"' },
				expected: "Obsidian · Mac",
				kind: "device",
			},
		];
		const vault = env.VAULTS.get(
			env.VAULTS.idFromName(
				requireValue(env.VAULT_OBJECT_NAME, "vault object name"),
			),
		);
		for (const item of cases) {
			const client = await registerPublicClient(item.redirect, item.name);
			await issueAccessToken(
				client.client_id,
				assertion,
				"vault:read",
				item.redirect,
				["vault:read"],
				"https://service.test",
				item.headers,
			);
			const listed = (await vault.listClients("synthetic-owner")).clients.find(
				(entry) => entry.client_id === client.client_id,
			);
			expect(listed?.name).toBe(item.expected);
			expect(listed?.kind).toBe(item.kind);
		}
	});

	it("registers public clients through production OAuth", async () => {
		const client = await registerPublicClient();
		expect(client.client_id).toEqual(expect.any(String));
	});

	it("enforces S256 and renders escaped client and redirect facts", async () => {
		const assertion = await ownerAssertion();
		const client = await registerPublicClient(
			"https://client.test/callback?value=a&next=b",
			"<script>alert(1)</script>",
		);
		const { challenge } = createPkce();
		const query = new URLSearchParams({
			response_type: "code",
			client_id: client.client_id,
			redirect_uri: "https://client.test/callback?value=a&next=b",
			scope: "vault:read",
			state: "s256-state",
			code_challenge: await challenge,
			code_challenge_method: "plain",
			resource: "https://service.test",
		});
		const plain = await SELF.fetch(`https://service.test/authorize?${query}`, {
			headers: { "Cf-Access-Jwt-Assertion": assertion },
		});
		expect(plain.status).toBe(400);
		query.delete("code_challenge");
		query.delete("code_challenge_method");
		expect(
			(
				await SELF.fetch(`https://service.test/authorize?${query}`, {
					headers: { "Cf-Access-Jwt-Assertion": assertion },
				})
			).status,
		).toBe(400);
		query.set("code_challenge", await challenge);
		query.set("code_challenge_method", "S256");
		query.set("redirect_uri", "https://evil.test/callback");
		expect(
			(
				await SELF.fetch(`https://service.test/authorize?${query}`, {
					headers: { "Cf-Access-Jwt-Assertion": assertion },
				})
			).status,
		).toBe(400);
		query.set("redirect_uri", "https://client.test/callback?value=a&next=b");
		query.set("client_name", "<script>alert(1)</script>");
		const consent = await SELF.fetch(
			`https://service.test/authorize?${query}`,
			{
				headers: { "Cf-Access-Jwt-Assertion": assertion },
			},
		);
		expect(consent.status).toBe(200);
		const html = await consent.text();
		expect(html).toContain("&lt;script&gt;");
		expect(html).toContain("https://client.test/callback?value=a&amp;next=b");
		expect(html).toContain("vault:read");
		expect(html).not.toContain('name="client_name"');
	});

	it.each([
		[["vault:read"], "vault:read"],
		[["vault:read", "vault:write"], "vault:read vault:write"],
		[["vault:read", "vault:delete"], "vault:read vault:delete"],
		[
			["vault:read", "vault:write", "vault:delete"],
			"vault:read vault:write vault:delete",
		],
	] as const)(
		"grants only the selected scopes %j",
		async (selectedScopes, expectedScope) => {
			const assertion = await ownerAssertion();
			const client = await registerPublicClient();
			const token = await issueAccessToken(
				client.client_id,
				assertion,
				"vault:read vault:write vault:delete",
				"https://flow.test/callback",
				[...selectedScopes],
			);
			expect(token.scope).toBe(expectedScope);
			const refreshed = await SELF.fetch("https://service.test/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "refresh_token",
					client_id: client.client_id,
					refresh_token: token.refresh_token,
					scope: expectedScope,
					resource: "https://service.test",
				}),
			});
			expect(refreshed.status).toBe(200);
			expect(((await refreshed.json()) as { scope: string }).scope).toBe(
				expectedScope,
			);
		},
	);

	it("exchanges S256 codes once, downscopes, and rotates refresh tokens", async () => {
		const assertion = await ownerAssertion();
		const client = await registerPublicClient();
		const { verifier, challenge } = createPkce();
		const query = new URLSearchParams({
			response_type: "code",
			client_id: client.client_id,
			redirect_uri: "https://flow.test/callback",
			scope: "vault:read vault:write",
			state: "flow-state",
			code_challenge: await challenge,
			code_challenge_method: "S256",
			resource: "https://service.test",
		});
		const consent = await SELF.fetch(
			`https://service.test/authorize?${query}`,
			{
				headers: { "Cf-Access-Jwt-Assertion": assertion },
			},
		);
		const cookie = consent.headers.get("set-cookie")?.split(";")[0] ?? "";
		const handle =
			(await consent.text()).match(/name="handle" value="([^"]+)"/)?.[1] ?? "";
		const approved = await SELF.fetch(
			"https://service.test/authorize/consent",
			{
				method: "POST",
				redirect: "manual",
				headers: {
					"content-type": "application/x-www-form-urlencoded",
					cookie,
					"Cf-Access-Jwt-Assertion": assertion,
				},
				body: new URLSearchParams([
					["handle", handle],
					["decision", "approve"],
					["client_name", "Named client"],
					["scope", "vault:read"],
					["scope", "vault:write"],
				]),
			},
		);
		const location = requireValue(
			approved.headers.get("location"),
			"authorization redirect",
		);
		const code = requireValue(
			new URL(location).searchParams.get("code"),
			"authorization code",
		);
		/** Exchange this single-use code with the verifier from the authorization request. */
		const exchange = (codeVerifier: string) =>
			SELF.fetch("https://service.test/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "authorization_code",
					client_id: client.client_id,
					code,
					redirect_uri: "https://flow.test/callback",
					code_verifier: codeVerifier,
					resource: "https://service.test",
				}),
			});
		expect((await exchange(`${verifier}wrong`)).status).not.toBe(200);
		const response = await exchange(verifier);
		expect(response.status).toBe(200);
		const token = (await response.json()) as {
			access_token: string;
			refresh_token: string;
			scope: string;
		};
		expect(token.scope).toBe("vault:read vault:write");
		expect(
			(
				await SELF.fetch("https://service.test/v1/vault", {
					headers: { authorization: `Bearer ${token.access_token}` },
				})
			).status,
		).toBe(200);
		await expireAccessToken(token.access_token);
		expect(
			(
				await SELF.fetch("https://service.test/v1/vault", {
					headers: { authorization: `Bearer ${token.access_token}` },
				})
			).status,
		).toBe(401);
		/** Rotate a refresh token while asking for a downscoped permission set. */
		const refresh = (refreshToken: string) =>
			SELF.fetch("https://service.test/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "refresh_token",
					client_id: client.client_id,
					refresh_token: refreshToken,
					scope: "vault:read",
					resource: "https://service.test",
				}),
			});
		const rotated = await refresh(token.refresh_token);
		expect(rotated.status).toBe(200);
		const next = (await rotated.json()) as {
			refresh_token: string;
			scope: string;
		};
		expect(next.scope).toBe("vault:read");
		expect(next.refresh_token).not.toBe(token.refresh_token);
		expect((await refresh(next.refresh_token)).status).toBe(200);
		expect((await refresh(token.refresh_token)).status).not.toBe(200);
		expect((await refresh("malformed-refresh-token")).status).not.toBe(200);
		expect((await exchange(verifier)).status).not.toBe(200);
	});

	it("preserves a pinned-provider legacy grant through code exchange and refresh", async () => {
		const assertion = await ownerAssertion();
		const client = await registerPublicClient();
		const legacy = await createLegacyAuthorizationCode(
			client.client_id,
			"vault:read vault:write",
		);
		const { code, verifier } = legacy;
		expect(code.startsWith("synthetic-owner:")).toBe(true);
		const exchanged = await SELF.fetch("https://service.test/oauth/token", {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "authorization_code",
				client_id: client.client_id,
				code,
				redirect_uri: "https://flow.test/callback",
				code_verifier: verifier,
				resource: "https://service.test",
			}),
		});
		expect(exchanged.status).toBe(200);
		const legacyTokens = (await exchanged.json()) as {
			access_token: string;
			refresh_token: string;
		};
		expect(legacyTokens.access_token.startsWith("synthetic-owner:")).toBe(true);
		expect(legacyTokens.refresh_token.startsWith("synthetic-owner:")).toBe(
			true,
		);
		const legacyAccess = await SELF.fetch("https://service.test/v1/vault", {
			headers: { authorization: `Bearer ${legacyTokens.access_token}` },
		});
		expect(legacyAccess.status).toBe(200);
		await legacyAccess.text();
		const grantId = legacyTokens.refresh_token.split(":")[1];
		const kv = requireValue(env.OAUTH_KV, "OAuth KV binding");
		const grantKey = `grant:synthetic-owner:${grantId}`;
		const originalGrant = (await kv.get(grantKey, { type: "json" })) as {
			expiresAt: number;
		};
		const originalAccessTimes = await readAccessTokenTimes(
			legacyTokens.access_token,
		);
		const refreshed = await (async () => {
			vi.useFakeTimers();
			try {
				vi.setSystemTime(Date.now() + 5_000);
				return await SELF.fetch("https://service.test/oauth/token", {
					method: "POST",
					headers: { "content-type": "application/x-www-form-urlencoded" },
					body: new URLSearchParams({
						grant_type: "refresh_token",
						client_id: client.client_id,
						refresh_token: legacyTokens.refresh_token,
						scope: "vault:read",
						resource: "https://service.test",
					}),
				});
			} finally {
				vi.useRealTimers();
			}
		})();
		expect(refreshed.status).toBe(200);
		const rotated = (await refreshed.json()) as {
			access_token: string;
			refresh_token: string;
			scope: string;
		};
		expect(rotated.scope).toBe("vault:read");
		expect(rotated.refresh_token).not.toBe(legacyTokens.refresh_token);
		expect(rotated.refresh_token.startsWith("synthetic-owner:")).toBe(true);
		const refreshedGrant = (await kv.get(grantKey, { type: "json" })) as {
			expiresAt: number;
		};
		const rotatedAccessTimes = await readAccessTokenTimes(rotated.access_token);
		expect(rotatedAccessTimes.createdAt).toBeGreaterThan(
			originalAccessTimes.createdAt,
		);
		expect(refreshedGrant.expiresAt).toBe(originalGrant.expiresAt);
		const newConsent = await issueAccessToken(
			client.client_id,
			assertion,
			"vault:read",
		);
		const opaqueIdentity = await deriveProviderUserId(
			"synthetic-owner",
			"https://service.test",
		);
		expect(newConsent.access_token.startsWith(`${opaqueIdentity}:`)).toBe(true);
		expect(
			(await kv.list({ prefix: "grant:synthetic-owner:" })).keys.some(
				(key) => key.name === grantKey,
			),
		).toBe(true);
		expect(
			(await kv.list({ prefix: `grant:${opaqueIdentity}:` })).keys.some((key) =>
				key.name.startsWith(`grant:${opaqueIdentity}:`),
			),
		).toBe(true);
		const preservedLegacyAccess = await SELF.fetch(
			"https://service.test/v1/vault",
			{ headers: { authorization: `Bearer ${legacyTokens.access_token}` } },
		);
		expect(preservedLegacyAccess.status).toBe(200);
		await preservedLegacyAccess.text();
	});

	it("preserves the first opaque grant after repeated consent for one client", async () => {
		const assertion = await ownerAssertion();
		const client = await registerPublicClient();
		const first = await issueAccessToken(
			client.client_id,
			assertion,
			"vault:read",
		);
		const second = await issueAccessToken(
			client.client_id,
			assertion,
			"vault:read",
		);
		const opaqueIdentity = await deriveProviderUserId(
			"synthetic-owner",
			"https://service.test",
		);
		expect(first.access_token.startsWith(`${opaqueIdentity}:`)).toBe(true);
		expect(second.access_token.startsWith(`${opaqueIdentity}:`)).toBe(true);
		const kv = requireValue(env.OAUTH_KV, "OAuth KV binding");
		for (const accessToken of [first.access_token, second.access_token]) {
			const grantId = requireValue(accessToken.split(":")[1], "grant id");
			expect(
				await kv.get(`grant:${opaqueIdentity}:${grantId}`, { type: "json" }),
			).not.toBeNull();
		}
		for (const accessToken of [first.access_token, second.access_token]) {
			const response = await SELF.fetch("https://service.test/v1/vault", {
				headers: { authorization: `Bearer ${accessToken}` },
			});
			expect(response.status).toBe(200);
			await response.text();
		}
	});

	it("requires one explicit consent decision before it consumes the handle", async () => {
		const assertion = await ownerAssertion();
		const client = await registerPublicClient();
		const { challenge } = createPkce();
		const query = new URLSearchParams({
			response_type: "code",
			client_id: client.client_id,
			redirect_uri: "https://flow.test/callback",
			scope: "vault:read",
			state: "explicit-decision-state",
			code_challenge: await challenge,
			code_challenge_method: "S256",
			resource: "https://service.test",
		});
		const consent = await SELF.fetch(
			`https://service.test/authorize?${query}`,
			{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
		);
		const handle = requireValue(
			(await consent.text()).match(/name="handle" value="([^"]+)"/)?.[1],
			"consent handle",
		);
		const cookie = requireValue(
			consent.headers.get("set-cookie")?.split(";")[0],
			"consent cookie",
		);
		const kv = requireValue(env.OAUTH_KV, "OAuth KV binding");
		const opaqueIdentity = await deriveProviderUserId(
			"synthetic-owner",
			"https://service.test",
		);
		const grantPrefix = `grant:${opaqueIdentity}:`;
		const grantsBefore = (await kv.list({ prefix: grantPrefix })).keys.map(
			(key) => key.name,
		);
		/** Submit one or more decision fields with the real owner and browser bindings. */
		const submitConsent = (decisions: (string | File)[]) => {
			const body = new FormData();
			body.set("handle", handle);
			body.append("scope", "vault:read");
			for (const decision of decisions) body.append("decision", decision);
			return SELF.fetch("https://service.test/authorize/consent", {
				method: "POST",
				redirect: "manual",
				headers: {
					cookie,
					"Cf-Access-Jwt-Assertion": assertion,
				},
				body,
			});
		};
		const malformedDecisions: (string | File)[][] = [
			[],
			["maybe"],
			["approve", "deny"],
			[new File(["approve"], "decision.txt")],
		];
		for (const decisions of malformedDecisions) {
			const response = await submitConsent(decisions);
			expect(response.status).toBe(400);
			expect(response.headers.get("location")).toBeNull();
			expect(
				(await kv.list({ prefix: grantPrefix })).keys.map((key) => key.name),
			).toEqual(grantsBefore);
		}
		const approved = await submitConsent(["approve"]);
		expect(approved.status).toBe(302);
		const redirect = new URL(
			requireValue(approved.headers.get("location"), "authorization redirect"),
		);
		expect(redirect.searchParams.get("code")).toEqual(expect.any(String));
		expect((await kv.list({ prefix: grantPrefix })).keys).toHaveLength(
			grantsBefore.length + 1,
		);
	});

	it("rejects invalid or unrequested scope selections before registry consent", async () => {
		const assertion = await ownerAssertion();
		const client = await registerPublicClient();
		const scenarios = [
			{ requested: "vault:read vault:write vault:delete", selected: [] },
			{
				requested: "vault:read vault:write",
				selected: ["vault:read", "vault:read"],
			},
			{
				requested: "vault:read vault:write",
				selected: ["vault:read", "vault:admin"],
			},
			{ requested: "vault:read", selected: ["vault:read", "vault:write"] },
		] as const;
		for (const scenario of scenarios) {
			const { challenge } = createPkce();
			const query = new URLSearchParams({
				response_type: "code",
				client_id: client.client_id,
				redirect_uri: "https://flow.test/callback",
				scope: scenario.requested,
				state: crypto.randomUUID(),
				code_challenge: await challenge,
				code_challenge_method: "S256",
				resource: "https://service.test",
			});
			const page = await SELF.fetch(`https://service.test/authorize?${query}`, {
				headers: { "Cf-Access-Jwt-Assertion": assertion },
			});
			const cookie = page.headers.get("set-cookie")?.split(";")[0] ?? "";
			const handle = requireValue(
				(await page.text()).match(/name="handle" value="([^"]+)"/)?.[1],
				"consent handle",
			);
			const form = new URLSearchParams({ handle, decision: "approve" });
			for (const scope of scenario.selected) form.append("scope", scope);
			const response = await SELF.fetch(
				"https://service.test/authorize/consent",
				{
					method: "POST",
					redirect: "manual",
					headers: {
						"Cf-Access-Jwt-Assertion": assertion,
						cookie,
					},
					body: form,
				},
			);
			expect(response.status).toBe(400);
			expect(response.headers.get("location")).toBeNull();
		}
	});

	it("rejects forged, expired, reused, and foreign-browser consent handles and permits denial", async () => {
		const assertion = await ownerAssertion();
		const client = await registerPublicClient();
		const { challenge } = createPkce();
		const query = new URLSearchParams({
			response_type: "code",
			client_id: client.client_id,
			redirect_uri: "https://flow.test/callback",
			scope: "vault:read",
			state: "deny-state",
			code_challenge: await challenge,
			code_challenge_method: "S256",
			resource: "https://service.test",
		});
		const consent = await SELF.fetch(
			`https://service.test/authorize?${query}`,
			{
				headers: { "Cf-Access-Jwt-Assertion": assertion },
			},
		);
		const handle =
			(await consent.text()).match(/name="handle" value="([^"]+)"/)?.[1] ?? "";
		/** Submit one consent decision with the selected browser cookie and handle. */
		const post = (cookie: string, value: string) =>
			SELF.fetch("https://service.test/authorize/consent", {
				method: "POST",
				redirect: "manual",
				headers: {
					"content-type": "application/x-www-form-urlencoded",
					cookie,
					"Cf-Access-Jwt-Assertion": assertion,
				},
				body: new URLSearchParams({ handle: value, decision: "deny" }),
			});
		const cookie = consent.headers.get("set-cookie")?.split(";")[0] ?? "";
		expect((await post(cookie, "forged-handle")).status).toBe(400);
		expect((await post("", handle)).status).toBe(400);
		const denial = await post(cookie, handle);
		expect(denial.status).toBe(302);
		expect(
			new URL(
				requireValue(denial.headers.get("location"), "denial redirect"),
			).searchParams.get("error"),
		).toBe("access_denied");
		expect((await post(cookie, handle)).status).toBe(400);
		const expiringConsent = await SELF.fetch(
			`https://service.test/authorize?${query}`,
			{
				headers: { "Cf-Access-Jwt-Assertion": assertion },
			},
		);
		const expiringHandle =
			(await expiringConsent.text()).match(
				/name="handle" value="([^"]+)"/,
			)?.[1] ?? "";
		const expiringCookie =
			expiringConsent.headers.get("set-cookie")?.split(";")[0] ?? "";
		const digest = await crypto.subtle.digest(
			"SHA-256",
			new TextEncoder().encode(expiringHandle),
		);
		const hash = Array.from(new Uint8Array(digest), (byte) =>
			byte.toString(16).padStart(2, "0"),
		).join("");
		await requireValue(env.OAUTH_KV, "OAuth KV binding").delete(
			`transaction:${hash}`,
		);
		expect((await post(expiringCookie, expiringHandle)).status).toBe(400);
	});

	it("connects production OAuth, REST, MCP, refresh, and scoped client access", async () => {
		const assertion = await ownerAssertion();
		const dynamic = await registerPublicClient(
			"https://flow.test/callback",
			"Dynamic integration client",
		);
		const preRegisteredOptions = createAuthorizationServerOptions(env);
		const api = new OAuthAuthorizationServer(
			requireValue(preRegisteredOptions, "provider options"),
		).getOAuthApi(env);
		const preRegistered = await api.createClient({
			redirectUris: ["https://registered.test/callback"],
			grantTypes: ["authorization_code", "refresh_token"],
			responseTypes: ["code"],
			tokenEndpointAuthMethod: "none",
		});
		for (const [clientId, redirectUri] of [
			[dynamic.client_id, "https://flow.test/callback"],
			[preRegistered.clientId, "https://registered.test/callback"],
		] as const) {
			const token = await issueAccessToken(
				clientId,
				assertion,
				"vault:read vault:write",
				redirectUri,
			);
			const mcpToken = await issueAccessToken(
				clientId,
				assertion,
				"vault:read vault:write",
				redirectUri,
				undefined,
				"https://service.test/mcp",
			);
			const summary = await SELF.fetch("https://service.test/v1/vault", {
				headers: { authorization: `Bearer ${token.access_token}` },
			});
			const { epoch } = (await summary.json()) as { epoch: string };
			const path = `integration/${clientId}.md`;
			const written = await SELF.fetch(
				`https://service.test/v1/files/${encodeURIComponent(path)}`,
				{
					method: "PUT",
					headers: {
						authorization: `Bearer ${token.access_token}`,
						"If-None-Match": "*",
						"X-Vault-Epoch": epoch,
					},
					body: "REST creates; MCP reads and updates.",
				},
			);
			expect(written.status).toBe(201);
			await written.text();
			const initialEtag = requireValue(
				written.headers.get("etag"),
				"REST write ETag",
			);
			const read = await SELF.fetch(`https://service.test/mcp`, {
				method: "POST",
				headers: {
					authorization: `Bearer ${mcpToken.access_token}`,
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: `read-${clientId}`,
					method: "tools/call",
					params: { name: "read_note", arguments: { path } },
				}),
			});
			expect(read.status).toBe(200);
			expect(await read.text()).toContain(
				"REST creates; MCP reads and updates.",
			);
			const updated = await SELF.fetch("https://service.test/mcp", {
				method: "POST",
				headers: {
					authorization: `Bearer ${mcpToken.access_token}`,
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: `write-${clientId}`,
					method: "tools/call",
					params: {
						name: "update_note",
						arguments: {
							path,
							etag: initialEtag,
							content: "MCP updates; REST verifies.",
						},
					},
				}),
			});
			expect(updated.status).toBe(200);
			await updated.text();
			const verified = await SELF.fetch(
				`https://service.test/v1/files/${encodeURIComponent(path)}`,
				{ headers: { authorization: `Bearer ${token.access_token}` } },
			);
			expect(verified.status).toBe(200);
			expect(await verified.text()).toContain("MCP updates; REST verifies.");
			const refreshed = await SELF.fetch("https://service.test/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "refresh_token",
					client_id: clientId,
					refresh_token: token.refresh_token,
					scope: "vault:read",
					resource: "https://service.test",
				}),
			});
			expect(refreshed.status).toBe(200);
			const rotated = (await refreshed.json()) as { access_token: string };
			const deniedWrite = await SELF.fetch(
				`https://service.test/v1/files/${encodeURIComponent(path)}`,
				{
					method: "PUT",
					headers: {
						authorization: `Bearer ${rotated.access_token}`,
						"If-Match": initialEtag,
						"X-Vault-Epoch": epoch,
					},
					body: "read-only refresh cannot write",
				},
			);
			expect(deniedWrite.status).toBe(403);
		}
	});

	it("bounds paged provider cleanup and resumes interrupted real grant cleanup", async () => {
		const assertion = await ownerAssertion();
		const client = await registerPublicClient();
		const token = await issueAccessToken(
			client.client_id,
			assertion,
			"vault:read",
		);
		const vault = env.VAULTS.get(env.VAULTS.idFromName(env.VAULT_OBJECT_NAME!));
		const grant = (
			await vault.listClientGrants("synthetic-owner", client.client_id)
		).grants[0]?.grant_id;
		if (!grant)
			throw new Error("Provider grant is missing from the durable registry");
		const kv = requireValue(env.OAUTH_KV, "OAuth KV binding");
		const opaqueIdentity = await deriveProviderUserId(
			"synthetic-owner",
			"https://service.test",
		);
		const prefix = `token:${opaqueIdentity}:${grant}:`;
		const legacyPrefix = `token:synthetic-owner:${grant}:`;
		for (let index = 0; index < 50; index += 1) {
			await kv.put(
				`${prefix}page-test-${String(index).padStart(2, "0")}`,
				"{}",
			);
			if (index < 5)
				await kv.put(
					`${legacyPrefix}legacy-test-${String(index).padStart(2, "0")}`,
					"{}",
				);
		}

		/** Count every provider KV and registry RPC during one owner request. */
		const createTrackedEnv = (failTokenDeleteAt?: number) => {
			const counts = { kv: 0, list: 0, get: 0, delete: 0, registry: 0 };
			let tokenDeletes = 0;
			const trackedKv = new Proxy(kv, {
				/** Count provider list, get, and delete calls while preserving real KV state. */
				get(target, property) {
					const value = Reflect.get(target, property, target);
					if (!["list", "get", "delete"].includes(String(property)))
						return typeof value === "function" ? value.bind(target) : value;
					return async (...args: unknown[]) => {
						counts.kv += 1;
						if (property === "list") counts.list += 1;
						if (property === "get") counts.get += 1;
						if (property === "delete") {
							counts.delete += 1;
							if (String(args[0]).startsWith("token:")) {
								tokenDeletes += 1;
								if (tokenDeletes === failTokenDeleteAt)
									throw new Error("Synthetic interrupted token deletion");
							}
						}
						return await Reflect.apply(value, target, args);
					};
				},
			});
			const vaults = new Proxy(env.VAULTS, {
				/** Return a real stub that counts cleanup-related registry RPCs. */
				get(target, property) {
					const value = Reflect.get(target, property, target);
					if (property !== "get")
						return typeof value === "function" ? value.bind(target) : value;
					return (id: Parameters<typeof env.VAULTS.get>[0]) => {
						const stub = target.get(id);
						return new Proxy(stub, {
							/** Count only CSRF, durable denial, and cleanup-completion RPCs. */
							get(stubTarget, method) {
								const operation = Reflect.get(stubTarget, method, stubTarget);
								if (
									![
										"consumeOwnerCsrf",
										"revokeClient",
										"markGrantCleanupComplete",
									].includes(String(method))
								)
									return operation;
								return async (...args: unknown[]) => {
									counts.registry += 1;
									return await Reflect.apply(operation, stubTarget, args);
								};
							},
						});
					};
				},
			});
			const bindings = new Proxy(env, {
				/** Supply counted bindings and delegate all unrelated bindings unchanged. */
				get(target, property) {
					if (property === "OAUTH_KV") return trackedKv;
					if (property === "VAULTS") return vaults;
					return Reflect.get(target, property, target);
				},
			}) as Env;
			return { bindings, counts };
		};

		/** Submit a fresh browser-bound owner revocation using the supplied Worker bindings. */
		async function revokeWith(bindings: Env): Promise<Response> {
			const page = await SELF.fetch("https://service.test/owner/clients", {
				headers: { "Cf-Access-Jwt-Assertion": assertion },
			});
			const html = await page.text();
			const csrf = requireValue(
				html.match(/name="csrf" value="([^"]+)"/)?.[1],
				"owner csrf",
			);
			const cookie = requireValue(
				page.headers.get("set-cookie")?.split(";")[0],
				"owner cookie",
			);
			return productionWorker.fetch(
				new Request(
					`https://service.test/owner/clients/${encodeURIComponent(client.client_id)}/revoke`,
					{
						method: "POST",
						redirect: "manual",
						headers: {
							"content-type": "application/x-www-form-urlencoded",
							origin: "https://service.test",
							cookie,
							"Cf-Access-Jwt-Assertion": assertion,
						},
						body: new URLSearchParams({ csrf }),
					},
				),
				bindings,
			);
		}

		const first = createTrackedEnv();
		const firstResponse = await revokeWith(first.bindings);
		expect(firstResponse.status).toBe(303);
		expect(first.counts.registry).toBe(2);
		expect(first.counts.list).toBe(3);
		expect(first.counts.delete).toBe(40);
		expect(first.counts.get).toBe(0);
		expect(first.counts.registry + first.counts.kv).toBe(45);
		const denied = await SELF.fetch("https://service.test/v1/vault", {
			headers: { authorization: `Bearer ${token.access_token}` },
		});
		expect(denied.status).toBe(401);

		const interrupted = createTrackedEnv(3);
		const interruptedResponse = await revokeWith(interrupted.bindings);
		expect(interruptedResponse.status).toBe(303);
		expect(interrupted.counts.registry).toBe(2);
		expect(interrupted.counts.list).toBe(2);
		expect(interrupted.counts.delete).toBe(3);
		expect(interrupted.counts.registry + interrupted.counts.kv).toBe(7);

		const recovery = createTrackedEnv();
		const recovered = await revokeWith(recovery.bindings);
		expect(recovered.status).toBe(303);
		expect(recovery.counts.registry + recovery.counts.kv).toBeLessThanOrEqual(
			48,
		);
		expect((await kv.list({ prefix })).keys).toEqual([]);
		expect((await kv.list({ prefix: legacyPrefix })).keys).toEqual([]);
		expect(
			await kv.get(`grant:${opaqueIdentity}:${grant}`, { type: "json" }),
		).toBeNull();
		expect(
			await kv.get(`grant:synthetic-owner:${grant}`, { type: "json" }),
		).toBeNull();
		const grants = await vault.listClientGrants(
			"synthetic-owner",
			client.client_id,
		);
		expect(grants.grants[0]).toMatchObject({
			revoked: true,
			cleanup_pending: false,
		});
		const listedClients = await vault.listClients("synthetic-owner");
		expect(
			listedClients.clients.find((item) => item.client_id === client.client_id),
		).toMatchObject({
			grant_count: 1,
			active_grant_count: 0,
			cleanup_pending_count: 0,
		});
		const grantPage = await SELF.fetch(
			`https://service.test/owner/clients/${encodeURIComponent(client.client_id)}/grants`,
			{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
		);
		expect(await grantPage.text()).toContain(">Complete</td>");
	});

	it("keeps durable denial pending when provider namespace listing fails", async () => {
		const assertion = await ownerAssertion();
		const client = await registerPublicClient();
		const token = await issueAccessToken(
			client.client_id,
			assertion,
			"vault:read",
		);
		const grantId = requireValue(token.access_token.split(":")[1], "grant id");
		const tracked = trackOwnerCleanupEnv({
			failListPrefix: `token:synthetic-owner:${grantId}:`,
		});
		await revokeOwnerClient(assertion, client.client_id, tracked.bindings);
		expect(tracked.counts.registry).toBe(2);
		expect(tracked.counts.list).toBe(1);
		expect(tracked.counts.delete).toBe(0);
		expect(tracked.counts.registry + tracked.counts.kv).toBeLessThanOrEqual(48);
		const grants = await env.VAULTS.get(
			env.VAULTS.idFromName(env.VAULT_OBJECT_NAME!),
		).listClientGrants("synthetic-owner", client.client_id);
		expect(grants.grants[0]).toMatchObject({
			revoked: true,
			cleanup_pending: true,
		});
		const denied = await SELF.fetch("https://service.test/v1/vault", {
			headers: { authorization: `Bearer ${token.access_token}` },
		});
		expect(denied.status).toBe(401);
		expect(await denied.text()).toContain("revoked");
	});

	it("keeps a late token write unusable after cleanup observes empty namespaces", async () => {
		const assertion = await ownerAssertion();
		const client = await registerPublicClient();
		const token = await issueAccessToken(
			client.client_id,
			assertion,
			"vault:read",
		);
		const [providerUserId, grantId] = token.access_token.split(":");
		const opaqueIdentity = await deriveProviderUserId(
			"synthetic-owner",
			"https://service.test",
		);
		const tokenDigest = new Uint8Array(
			await crypto.subtle.digest(
				"SHA-256",
				new TextEncoder().encode(token.access_token),
			),
		);
		const tokenId = Array.from(tokenDigest, (byte) =>
			byte.toString(16).padStart(2, "0"),
		).join("");
		const tokenKey = `token:${providerUserId}:${grantId}:${tokenId}`;
		const kv = requireValue(env.OAUTH_KV, "OAuth KV binding");
		const tokenRecord = await kv.get(tokenKey, { type: "json" });
		if (!tokenRecord)
			throw new Error("Synthetic provider token record is missing");
		for (const namespace of ["synthetic-owner", opaqueIdentity]) {
			const tokens = await kv.list({
				prefix: `token:${namespace}:${grantId}:`,
			});
			for (const key of tokens.keys) await kv.delete(key.name);
		}
		let lateWrites = 0;
		const tracked = trackOwnerCleanupEnv({
			afterList: async (prefix) => {
				if (prefix !== `token:${opaqueIdentity}:${grantId}:`) return;
				lateWrites += 1;
				await kv.put(tokenKey, JSON.stringify(tokenRecord));
			},
		});
		await revokeOwnerClient(assertion, client.client_id, tracked.bindings);
		expect(lateWrites).toBe(1);
		expect(tracked.counts.list).toBe(2);
		expect(tracked.counts.delete).toBe(2);
		expect(tracked.counts.registry).toBe(3);
		expect(tracked.counts.registry + tracked.counts.kv).toBeLessThanOrEqual(48);
		expect(await kv.get(tokenKey, { type: "json" })).not.toBeNull();
		const denied = await SELF.fetch("https://service.test/v1/vault", {
			headers: { authorization: `Bearer ${token.access_token}` },
		});
		expect(denied.status).toBe(401);
		expect(await denied.text()).toContain("revoked");
	});

	it("commits durable denial before provider cleanup and blocks the next REST and refresh requests", async () => {
		const assertion = await ownerAssertion();
		const client = await registerPublicClient();
		const token = await issueAccessToken(
			client.client_id,
			assertion,
			"vault:read vault:write",
		);
		const mcpToken = await issueAccessToken(
			client.client_id,
			assertion,
			"vault:read",
			undefined,
			undefined,
			"https://service.test/mcp",
		);
		const summary = await SELF.fetch("https://service.test/v1/vault", {
			headers: { authorization: `Bearer ${token.access_token}` },
		});
		const epoch = ((await summary.json()) as { epoch: string }).epoch;
		const committed = await SELF.fetch(
			"https://service.test/v1/files/committed-before-revoke.md",
			{
				method: "PUT",
				headers: {
					authorization: `Bearer ${token.access_token}`,
					"If-None-Match": "*",
					"X-Vault-Epoch": epoch,
				},
				body: "Committed data survives client revocation.",
			},
		);
		expect(committed.status).toBe(201);
		await committed.text();
		const kv = requireValue(env.OAUTH_KV, "OAuth KV binding");
		const providerGrantPrefix = "grant:synthetic-owner:";
		const providerGrantsBefore = (
			await kv.list({ prefix: providerGrantPrefix })
		).keys.map((key) => key.name);
		const deleteKey = kv.delete.bind(kv);
		vi.spyOn(kv, "delete").mockImplementation(async (key) => {
			if (key.startsWith("token:") || key.startsWith("grant:"))
				throw new Error("synthetic provider cleanup failure");
			await deleteKey(key);
		});
		const page = await SELF.fetch("https://service.test/owner/clients", {
			headers: { "Cf-Access-Jwt-Assertion": assertion },
		});
		expect(page.status).toBe(200);
		const html = await page.text();
		expect(html).toContain(client.client_id);
		const csrf = requireValue(
			html.match(/name="csrf" value="([^"]+)"/)?.[1],
			"owner csrf state",
		);
		const cookie = requireValue(
			page.headers.get("set-cookie")?.split(";")[0],
			"owner browser cookie",
		);
		const revoked = await SELF.fetch(
			`https://service.test/owner/clients/${encodeURIComponent(client.client_id)}/revoke`,
			{
				method: "POST",
				redirect: "manual",
				headers: {
					"content-type": "application/x-www-form-urlencoded",
					origin: "https://service.test",
					cookie,
					"Cf-Access-Jwt-Assertion": assertion,
				},
				body: new URLSearchParams({ csrf }),
			},
		);
		expect(revoked.status).toBe(303);
		const reconnected = await issueAccessToken(
			client.client_id,
			assertion,
			"vault:read",
		);
		const preserved = await SELF.fetch(
			"https://service.test/v1/files/committed-before-revoke.md",
			{
				headers: {
					authorization: `Bearer ${reconnected.access_token}`,
					"X-Vault-Epoch": epoch,
				},
			},
		);
		expect(preserved.status).toBe(200);
		expect(((await preserved.json()) as { content: string }).content).toBe(
			"Committed data survives client revocation.",
		);
		const rest = await SELF.fetch("https://service.test/v1/vault", {
			headers: { authorization: `Bearer ${token.access_token}` },
		});
		expect(rest.status).toBe(401);
		expect(await rest.text()).toContain("revoked");
		const mcp = await SELF.fetch("https://service.test/mcp", {
			method: "POST",
			headers: {
				authorization: `Bearer ${mcpToken.access_token}`,
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: "revoked-next-request",
				method: "tools/call",
				params: {
					name: "read_note",
					arguments: { path: "committed-before-revoke.md" },
				},
			}),
		});
		expect(mcp.status).toBe(401);
		expect(mcp.headers.get("www-authenticate")).toBeNull();
		const mcpDenial = await mcp.text();
		expect(mcpDenial).toContain("revoked");
		expect(mcpDenial).not.toContain(epoch);
		expect(mcpDenial).not.toContain(
			"Committed data survives client revocation.",
		);
		expect(
			(await kv.list({ prefix: providerGrantPrefix })).keys.map(
				(key) => key.name,
			),
		).toEqual(expect.arrayContaining(providerGrantsBefore));
		const pendingPage = await SELF.fetch("https://service.test/owner/clients", {
			headers: { "Cf-Access-Jwt-Assertion": assertion },
		});
		const nextState = await pendingPage.text();
		const grantPage = await SELF.fetch(
			`https://service.test/owner/clients/${encodeURIComponent(client.client_id)}/grants`,
			{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
		);
		expect(await grantPage.text()).toContain(">Pending</td>");
		const retryCsrf = requireValue(
			nextState.match(/name="csrf" value="([^"]+)"/)?.[1],
			"retry csrf state",
		);
		const retryCookie = requireValue(
			pendingPage.headers.get("set-cookie")?.split(";")[0],
			"retry browser cookie",
		);
		const repeated = await SELF.fetch(
			`https://service.test/owner/clients/${encodeURIComponent(client.client_id)}/revoke`,
			{
				method: "POST",
				redirect: "manual",
				headers: {
					"content-type": "application/x-www-form-urlencoded",
					origin: "https://service.test",
					cookie: retryCookie,
					"Cf-Access-Jwt-Assertion": assertion,
				},
				body: new URLSearchParams({ csrf: retryCsrf }),
			},
		);
		expect(repeated.status).toBe(303);
		const stillPending = await SELF.fetch(
			`https://service.test/owner/clients/${encodeURIComponent(client.client_id)}/grants`,
			{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
		);
		expect(await stillPending.text()).toContain(">Pending</td>");
		const refresh = await SELF.fetch("https://service.test/oauth/token", {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				client_id: client.client_id,
				refresh_token: token.refresh_token,
				resource: "https://service.test",
			}),
		});
		expect(refresh.status).not.toBe(200);
	});

	it("rejects an authorization code after its consent generation is revoked", async () => {
		const assertion = await ownerAssertion();
		const client = await registerPublicClient();
		const { verifier, challenge } = createPkce();
		const query = new URLSearchParams({
			response_type: "code",
			client_id: client.client_id,
			redirect_uri: "https://flow.test/callback",
			scope: "vault:read",
			state: "revoke-before-exchange",
			code_challenge: await challenge,
			code_challenge_method: "S256",
			resource: "https://service.test",
		});
		const consent = await SELF.fetch(
			`https://service.test/authorize?${query}`,
			{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
		);
		const cookie = consent.headers.get("set-cookie")?.split(";")[0] ?? "";
		const handle = requireValue(
			(await consent.text()).match(/name="handle" value="([^"]+)"/)?.[1],
			"consent handle",
		);
		const approved = await SELF.fetch(
			"https://service.test/authorize/consent",
			{
				method: "POST",
				redirect: "manual",
				headers: {
					"content-type": "application/x-www-form-urlencoded",
					cookie,
					"Cf-Access-Jwt-Assertion": assertion,
				},
				body: new URLSearchParams({
					handle,
					decision: "approve",
					scope: "vault:read",
				}),
			},
		);
		const redirect = new URL(
			requireValue(approved.headers.get("location"), "authorization redirect"),
		);
		const code = requireValue(
			redirect.searchParams.get("code"),
			"authorization code",
		);
		await revokeOwnerClient(assertion, client.client_id);
		const exchange = await SELF.fetch("https://service.test/oauth/token", {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "authorization_code",
				client_id: client.client_id,
				code,
				redirect_uri: "https://flow.test/callback",
				code_verifier: verifier,
				resource: "https://service.test",
			}),
		});
		expect(exchange.status).not.toBe(200);
	});

	it("rejects authorization-code access when revocation follows durable grant registration", async () => {
		const assertion = await ownerAssertion();
		const client = await registerPublicClient();
		const pending = await createAuthorizationCode(client.client_id, assertion);
		const gate = holdGrantRegistration(env, "after");
		const exchange = productionWorker.fetch(
			exchangeRequest(
				new URLSearchParams({
					grant_type: "authorization_code",
					client_id: client.client_id,
					code: pending.code,
					redirect_uri: "https://flow.test/callback",
					code_verifier: pending.verifier,
					resource: "https://service.test",
				}),
			),
			gate.env,
		);
		await gate.reached;
		await revokeOwnerClient(assertion, client.client_id);
		gate.release();
		const response = await exchange;
		expect(response.status).toBe(200);
		const token = (await response.json()) as {
			access_token: string;
			refresh_token: string;
		};
		const rest = await SELF.fetch("https://service.test/v1/vault", {
			headers: { authorization: `Bearer ${token.access_token}` },
		});
		expect(rest.status).toBe(401);
		expect(await rest.text()).toContain("revoked");
		const refresh = await SELF.fetch("https://service.test/oauth/token", {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				client_id: client.client_id,
				refresh_token: token.refresh_token,
				resource: "https://service.test",
			}),
		});
		expect(refresh.status).not.toBe(200);
	});

	it("rejects authorization-code issuance when revocation precedes grant registration", async () => {
		const assertion = await ownerAssertion();
		const client = await registerPublicClient();
		const pending = await createAuthorizationCode(client.client_id, assertion);
		const gate = holdGrantRegistration(env, "before");
		const exchange = productionWorker.fetch(
			exchangeRequest(
				new URLSearchParams({
					grant_type: "authorization_code",
					client_id: client.client_id,
					code: pending.code,
					redirect_uri: "https://flow.test/callback",
					code_verifier: pending.verifier,
					resource: "https://service.test",
				}),
			),
			gate.env,
		);
		await gate.reached;
		await revokeOwnerClient(assertion, client.client_id);
		gate.release();
		const response = await exchange;
		expect(response.status).toBe(400);
		expect(((await response.json()) as { error: string }).error).toBe(
			"invalid_grant",
		);
	});

	it("rejects refreshed access and refresh after revocation follows durable grant registration", async () => {
		const assertion = await ownerAssertion();
		const client = await registerPublicClient();
		const original = await issueAccessToken(
			client.client_id,
			assertion,
			"vault:read",
		);
		const gate = holdGrantRegistration(env, "after");
		const refresh = productionWorker.fetch(
			exchangeRequest(
				new URLSearchParams({
					grant_type: "refresh_token",
					client_id: client.client_id,
					refresh_token: original.refresh_token,
					resource: "https://service.test",
				}),
			),
			gate.env,
		);
		await gate.reached;
		await revokeOwnerClient(assertion, client.client_id);
		gate.release();
		const response = await refresh;
		expect(response.status).toBe(200);
		const token = (await response.json()) as {
			access_token: string;
			refresh_token: string;
		};
		const rest = await SELF.fetch("https://service.test/v1/vault", {
			headers: { authorization: `Bearer ${token.access_token}` },
		});
		expect(rest.status).toBe(401);
		expect(await rest.text()).toContain("revoked");
		const refreshAgain = await SELF.fetch("https://service.test/oauth/token", {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "refresh_token",
				client_id: client.client_id,
				refresh_token: token.refresh_token,
				resource: "https://service.test",
			}),
		});
		expect(refreshAgain.status).not.toBe(200);
	});

	it("rejects refresh-token issuance when revocation precedes grant registration", async () => {
		const assertion = await ownerAssertion();
		const client = await registerPublicClient();
		const original = await issueAccessToken(
			client.client_id,
			assertion,
			"vault:read",
		);
		const gate = holdGrantRegistration(env, "before");
		const refresh = productionWorker.fetch(
			exchangeRequest(
				new URLSearchParams({
					grant_type: "refresh_token",
					client_id: client.client_id,
					refresh_token: original.refresh_token,
					resource: "https://service.test",
				}),
			),
			gate.env,
		);
		await gate.reached;
		await revokeOwnerClient(assertion, client.client_id);
		gate.release();
		const response = await refresh;
		expect(response.status).toBe(400);
		expect(((await response.json()) as { error: string }).error).toBe(
			"invalid_grant",
		);
	});

	it.each(["before", "after"] as const)(
		"preserves legacy authorization-code fencing when revocation occurs %s registration",
		async (position) => {
			const assertion = await ownerAssertion();
			const client = await registerPublicClient();
			const pending = await createLegacyAuthorizationCode(client.client_id);
			expect(pending.code.startsWith("synthetic-owner:")).toBe(true);
			const gate = holdGrantRegistration(env, position);
			const exchange = productionWorker.fetch(
				exchangeRequest(
					new URLSearchParams({
						grant_type: "authorization_code",
						client_id: client.client_id,
						code: pending.code,
						redirect_uri: "https://flow.test/callback",
						code_verifier: pending.verifier,
						resource: "https://service.test",
					}),
				),
				gate.env,
			);
			await gate.reached;
			await revokeOwnerClient(assertion, client.client_id);
			gate.release();
			const response = await exchange;
			if (position === "before") {
				expect(response.status).toBe(400);
				expect(((await response.json()) as { error: string }).error).toBe(
					"invalid_grant",
				);
				return;
			}
			expect(response.status).toBe(200);
			const token = (await response.json()) as {
				access_token: string;
				refresh_token: string;
			};
			expect(token.access_token.startsWith("synthetic-owner:")).toBe(true);
			const rest = await SELF.fetch("https://service.test/v1/vault", {
				headers: { authorization: `Bearer ${token.access_token}` },
			});
			expect(rest.status).toBe(401);
			expect(await rest.text()).toContain("revoked");
			const refresh = await SELF.fetch("https://service.test/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "refresh_token",
					client_id: client.client_id,
					refresh_token: token.refresh_token,
					resource: "https://service.test",
				}),
			});
			expect(refresh.status).not.toBe(200);
		},
	);

	it.each(["before", "after"] as const)(
		"preserves legacy refresh fencing when revocation occurs %s registration",
		async (position) => {
			const assertion = await ownerAssertion();
			const client = await registerPublicClient();
			const pending = await createLegacyAuthorizationCode(client.client_id);
			const originalResponse = await SELF.fetch(
				"https://service.test/oauth/token",
				{
					method: "POST",
					headers: {
						"content-type": "application/x-www-form-urlencoded",
					},
					body: new URLSearchParams({
						grant_type: "authorization_code",
						client_id: client.client_id,
						code: pending.code,
						redirect_uri: "https://flow.test/callback",
						code_verifier: pending.verifier,
						resource: "https://service.test",
					}),
				},
			);
			expect(originalResponse.status).toBe(200);
			const original = (await originalResponse.json()) as {
				refresh_token: string;
			};
			expect(original.refresh_token.startsWith("synthetic-owner:")).toBe(true);
			const gate = holdGrantRegistration(env, position);
			const refresh = productionWorker.fetch(
				exchangeRequest(
					new URLSearchParams({
						grant_type: "refresh_token",
						client_id: client.client_id,
						refresh_token: original.refresh_token,
						resource: "https://service.test",
					}),
				),
				gate.env,
			);
			await gate.reached;
			await revokeOwnerClient(assertion, client.client_id);
			gate.release();
			const response = await refresh;
			if (position === "before") {
				expect(response.status).toBe(400);
				expect(((await response.json()) as { error: string }).error).toBe(
					"invalid_grant",
				);
				return;
			}
			expect(response.status).toBe(200);
			const token = (await response.json()) as {
				access_token: string;
				refresh_token: string;
			};
			expect(token.refresh_token.startsWith("synthetic-owner:")).toBe(true);
			const rest = await SELF.fetch("https://service.test/v1/vault", {
				headers: { authorization: `Bearer ${token.access_token}` },
			});
			expect(rest.status).toBe(401);
			expect(await rest.text()).toContain("revoked");
			const refreshAgain = await SELF.fetch(
				"https://service.test/oauth/token",
				{
					method: "POST",
					headers: {
						"content-type": "application/x-www-form-urlencoded",
					},
					body: new URLSearchParams({
						grant_type: "refresh_token",
						client_id: client.client_id,
						refresh_token: token.refresh_token,
						resource: "https://service.test",
					}),
				},
			);
			expect(refreshAgain.status).not.toBe(200);
		},
	);

	it("keeps read/write tokens from deleting", async () => {
		const assertion = await ownerAssertion();
		const client = await registerPublicClient();
		const token = await issueAccessToken(
			client.client_id,
			assertion,
			"vault:read vault:write",
		);
		expect(token.scope).toBe("vault:read vault:write");
		const headers = { authorization: `Bearer ${token.access_token}` };
		expect(
			(await SELF.fetch("https://service.test/v1/vault", { headers })).status,
		).toBe(200);
		expect(
			(
				await SELF.fetch("https://service.test/v1/files/forbidden.md", {
					method: "DELETE",
					headers: {
						...headers,
						"If-Match": '"0123456789abcdef0123456789abcdef.1"',
					},
				})
			).status,
		).toBe(403);
	});

	it("rejects client credentials and unknown scopes", async () => {
		const credentials = await SELF.fetch(
			"https://service.test/oauth/register",
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					client_name: "Credentials client",
					redirect_uris: ["https://credentials.test/callback"],
					grant_types: ["client_credentials"],
					response_types: ["token"],
					token_endpoint_auth_method: "client_secret_post",
				}),
			},
		);
		expect(credentials.status).not.toBe(201);
		const unsupportedGrant = await SELF.fetch(
			"https://service.test/oauth/token",
			{
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({
					grant_type: "client_credentials",
					client_id: "unknown-client",
				}),
			},
		);
		expect(unsupportedGrant.status).not.toBe(200);
		const assertion = await ownerAssertion();
		const client = await registerPublicClient();
		const { challenge } = createPkce();
		const query = new URLSearchParams({
			response_type: "code",
			client_id: client.client_id,
			redirect_uri: "https://flow.test/callback",
			scope: "vault:admin",
			state: "unknown-scope",
			code_challenge: await challenge,
			code_challenge_method: "S256",
			resource: "https://service.test",
		});
		expect(
			(
				await SELF.fetch(`https://service.test/authorize?${query}`, {
					headers: { "Cf-Access-Jwt-Assertion": assertion },
				})
			).status,
		).toBe(400);
	});

	it("supports pre-registered public clients through the production flow", async () => {
		const options = createAuthorizationServerOptions(env);
		const api = new OAuthAuthorizationServer(
			requireValue(options, "provider options"),
		).getOAuthApi(env);
		const client = await api.createClient({
			redirectUris: ["https://registered.test/callback"],
			grantTypes: ["authorization_code", "refresh_token"],
			responseTypes: ["code"],
			tokenEndpointAuthMethod: "none",
		});
		const token = await issueAccessToken(
			client.clientId,
			await ownerAssertion(),
			"vault:read",
			"https://registered.test/callback",
		);
		expect(token.scope).toBe("vault:read");
	});

	describe("canonical MCP resource", () => {
		const origin = "https://service.test";
		const mcpResource = "https://service.test/mcp";

		/** Post one form token request to the production Worker and parse its JSON body. */
		async function tokenRequest(
			fields: Record<string, string>,
		): Promise<{ status: number; body: Record<string, unknown> }> {
			const response = await SELF.fetch("https://service.test/oauth/token", {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams(fields),
			});
			return {
				status: response.status,
				body: (await response.json()) as Record<string, unknown>,
			};
		}

		/** Refresh one grant, optionally naming a resource indicator. */
		async function refresh(
			clientId: string,
			refreshToken: string,
			resource?: string,
		): Promise<{ status: number; body: Record<string, unknown> }> {
			return tokenRequest({
				grant_type: "refresh_token",
				client_id: clientId,
				refresh_token: refreshToken,
				...(resource === undefined ? {} : { resource }),
			});
		}

		/** Send one MCP initialize request with a bearer token and return the raw response. */
		async function mcpInitialize(accessToken?: string): Promise<Response> {
			return SELF.fetch("https://service.test/mcp", {
				method: "POST",
				headers: {
					...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 1,
					method: "initialize",
					params: {
						protocolVersion: "2025-03-26",
						capabilities: {},
						clientInfo: { name: "canonical-resource-test", version: "1" },
					},
				}),
			});
		}

		/** Call the plugin vault route with a bearer token and return the raw response. */
		async function vaultRequest(accessToken?: string): Promise<Response> {
			return SELF.fetch("https://service.test/v1/vault", {
				headers: accessToken ? { authorization: `Bearer ${accessToken}` } : {},
			});
		}

		it("publishes one metadata document for each protected resource", async () => {
			const root = await SELF.fetch(
				"https://service.test/.well-known/oauth-protected-resource",
			);
			expect(root.status).toBe(200);
			expect(await root.json()).toMatchObject({
				resource: origin,
				authorization_servers: [origin],
				scopes_supported: VaultScopeSchema.options,
			});
			const mcp = await SELF.fetch(
				"https://service.test/.well-known/oauth-protected-resource/mcp",
			);
			expect(mcp.status).toBe(200);
			expect(await mcp.json()).toMatchObject({
				resource: mcpResource,
				authorization_servers: [origin],
				scopes_supported: VaultScopeSchema.options,
			});
			const other = await SELF.fetch(
				"https://service.test/.well-known/oauth-protected-resource/v1",
			);
			expect(other.status).toBe(404);
			await other.body?.cancel();
		});

		it("points each unauthenticated challenge at its own metadata document", async () => {
			const mcp = await mcpInitialize();
			expect(mcp.status).toBe(401);
			expect(mcp.headers.get("www-authenticate")).toContain(
				'resource_metadata="https://service.test/.well-known/oauth-protected-resource/mcp"',
			);
			await mcp.body?.cancel();
			const vault = await vaultRequest();
			expect(vault.status).toBe(401);
			expect(vault.headers.get("www-authenticate")).toContain(
				'resource_metadata="https://service.test/.well-known/oauth-protected-resource"',
			);
			await vault.body?.cancel();
		});

		it("issues and refreshes /mcp tokens that MCP accepts and /v1 refuses", async () => {
			const client = await registerPublicClient();
			const token = await issueAccessToken(
				client.client_id,
				await ownerAssertion(),
				"vault:read",
				undefined,
				undefined,
				mcpResource,
			);
			expect(token.resource).toBe(mcpResource);
			const initialized = await mcpInitialize(token.access_token);
			expect(initialized.status).toBe(200);
			await initialized.text();
			const refused = await vaultRequest(token.access_token);
			expect(refused.status).toBe(401);
			await refused.body?.cancel();

			const refreshed = await refresh(
				client.client_id,
				token.refresh_token,
				mcpResource,
			);
			expect(refreshed.status).toBe(200);
			expect(refreshed.body.resource).toBe(mcpResource);
			const again = await mcpInitialize(String(refreshed.body.access_token));
			expect(again.status).toBe(200);
			await again.text();

			const implicit = await refresh(
				client.client_id,
				String(refreshed.body.refresh_token),
			);
			expect(implicit.status).toBe(200);
			expect(implicit.body.resource).toBe(mcpResource);
		});

		it("keeps the plugin origin flow for /v1 and refuses its tokens at /mcp", async () => {
			const client = await registerPublicClient();
			const token = await issueAccessToken(
				client.client_id,
				await ownerAssertion(),
				"vault:read",
			);
			expect(token.resource).toBe(origin);
			const vault = await vaultRequest(token.access_token);
			expect(vault.status).toBe(200);
			await vault.text();
			const mcp = await mcpInitialize(token.access_token);
			expect(mcp.status).toBe(401);
			expect(mcp.headers.get("www-authenticate")).toContain(
				'resource_metadata="https://service.test/.well-known/oauth-protected-resource/mcp"',
			);
			expect(mcp.headers.get("www-authenticate")).toContain(
				'error="invalid_token"',
			);
			await mcp.body?.cancel();

			const refreshed = await refresh(
				client.client_id,
				token.refresh_token,
				origin,
			);
			expect(refreshed.status).toBe(200);
			expect(refreshed.body.resource).toBe(origin);
			const after = await vaultRequest(String(refreshed.body.access_token));
			expect(after.status).toBe(200);
			await after.text();
		});

		it("answers an origin-bound grant refreshed for /mcp with invalid_target", async () => {
			const client = await registerPublicClient();
			const token = await issueAccessToken(
				client.client_id,
				await ownerAssertion(),
				"vault:read",
			);
			const refreshed = await refresh(
				client.client_id,
				token.refresh_token,
				mcpResource,
			);
			expect(refreshed.status).toBe(400);
			expect(refreshed.body).toEqual({
				error: "invalid_target",
				error_description:
					"The requested resource does not match the authorization grant",
			});
		});

		it("refuses a resource with another path", async () => {
			const client = await registerPublicClient();
			const token = await issueAccessToken(
				client.client_id,
				await ownerAssertion(),
				"vault:read",
				undefined,
				undefined,
				mcpResource,
			);
			const refreshed = await refresh(
				client.client_id,
				token.refresh_token,
				"https://service.test/mcp/other",
			);
			expect(refreshed.status).toBe(400);
			expect(refreshed.body.error).toBe("invalid_target");
			const code = await createAuthorizationCode(
				client.client_id,
				await ownerAssertion(),
			);
			const exchanged = await tokenRequest({
				grant_type: "authorization_code",
				client_id: client.client_id,
				code: code.code,
				redirect_uri: "https://flow.test/callback",
				code_verifier: code.verifier,
				resource: "https://service.test/v1",
			});
			expect(exchanged.status).toBe(400);
			expect(exchanged.body.error).toBe("invalid_target");
		});

		it("binds a grant stored without a resource to the origin", async () => {
			const client = await registerPublicClient();
			const token = await issueAccessToken(
				client.client_id,
				await ownerAssertion(),
				"vault:read",
			);
			const [userId, grantId] = token.refresh_token.split(":");
			const kv = requireValue(env.OAUTH_KV, "OAuth KV binding");
			const grantKey = `grant:${userId}:${grantId}`;
			const grant = requireValue(
				await kv.get<Record<string, unknown>>(grantKey, { type: "json" }),
				"stored grant",
			);
			expect(grant.resource).toBe(origin);
			delete grant.resource;
			await kv.put(grantKey, JSON.stringify(grant));

			const mismatched = await refresh(
				client.client_id,
				token.refresh_token,
				mcpResource,
			);
			expect(mismatched.status).toBe(400);
			expect(mismatched.body.error).toBe("invalid_target");
			const refreshed = await refresh(client.client_id, token.refresh_token);
			expect(refreshed.status).toBe(200);
			expect(refreshed.body.resource).toBe(origin);
			const vault = await vaultRequest(String(refreshed.body.access_token));
			expect(vault.status).toBe(200);
			await vault.text();
		});

		it.each([
			["/mcpx", 404, null],
			["/v1x", 404, null],
			["/mcp/", 401, "/.well-known/oauth-protected-resource/mcp"],
			["/mcp/x", 401, "/.well-known/oauth-protected-resource/mcp"],
			["/v1/", 401, "/.well-known/oauth-protected-resource"],
		])(
			"routes %s by path-segment boundary",
			async (path, status, metadataPath) => {
				const response = await SELF.fetch(`https://service.test${path}`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: "{}",
				});
				expect(response.status).toBe(status);
				const challenge = response.headers.get("www-authenticate");
				if (metadataPath === null) expect(challenge).toBeNull();
				else
					expect(challenge).toContain(
						`resource_metadata="https://service.test${metadataPath}"`,
					);
				await response.body?.cancel();
			},
		);

		it("serves the /mcp metadata only at its exact path", async () => {
			const response = await SELF.fetch(
				"https://service.test/.well-known/oauth-protected-resource/mcp/x",
			);
			expect(response.status).toBe(404);
			await response.body?.cancel();
		});

		it("refuses an origin token below /mcp", async () => {
			const client = await registerPublicClient();
			const token = await issueAccessToken(
				client.client_id,
				await ownerAssertion(),
				"vault:read",
			);
			const response = await SELF.fetch("https://service.test/mcp/x", {
				method: "POST",
				headers: {
					authorization: `Bearer ${token.access_token}`,
					"content-type": "application/json",
				},
				body: "{}",
			});
			expect(response.status).toBe(401);
			expect(response.headers.get("www-authenticate")).toContain(
				'error="invalid_token"',
			);
			await response.body?.cancel();
		});

		it("selects the /mcp resource for an authorization request without one", async () => {
			const client = await registerPublicClient();
			const token = await issueAccessToken(
				client.client_id,
				await ownerAssertion(),
				"vault:read",
				undefined,
				undefined,
				null,
			);
			expect(token.resource).toBe(mcpResource);
			const initialized = await mcpInitialize(token.access_token);
			expect(initialized.status).toBe(200);
			await initialized.text();
		});
	});
});
