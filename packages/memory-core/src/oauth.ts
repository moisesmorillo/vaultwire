/**
 * OAuth 2.1 client of the memory resource: dynamic client registration, authorization code with
 * PKCE, refresh and RFC 7009 revocation (`docs/spec.md` §9). The adapter asks for the adapter
 * role only (`memory:recall memory:capture`) and for the resource `<origin>/memory`.
 * @packageDocumentation
 */
import { join } from "node:path";
import { withFileLock } from "@memory-core/files";
import {
	grantRefused,
	refuseGrant,
	tokenStale,
} from "@memory-core/grant-state";
import type { MemoryRuntime } from "@memory-core/runtime";
import {
	type RepositoryBinding,
	readTokens,
	type StoredTokens,
	saveTokens,
} from "@memory-core/store";
import { z } from "zod";

/** Service paths that the adapter calls. `docs/api/memory-recall.md` describes `recall`. */
export const MEMORY_PATHS = {
	register: "/oauth/register",
	authorize: "/authorize",
	token: "/oauth/token",
	handshake: "/memory/v1/handshake",
	recall: "/memory/v1/recall",
	capture: "/memory/v1/capture",
	import: "/memory/v1/import",
} as const;

/** Scopes of the adapter role in the issuance matrix, in request order. */
export const ADAPTER_SCOPES = ["memory:recall", "memory:capture"] as const;

/** Refresh an access token this many milliseconds before it expires. */
const REFRESH_MARGIN_MS = 30_000;

/** The memory protected resource of `origin` (RFC 8707). */
export function memoryResource(origin: string): string {
	return `${origin}/memory`;
}

/** Token endpoint reply (RFC 6749 §5.1). Unknown fields pass, because servers add some. */
const TokenReplySchema = z.object({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1),
	token_type: z.string().regex(/^bearer$/i),
	expires_in: z.number().int().positive(),
	scope: z.string(),
});

/** Registration reply (RFC 7591 §3.2.1). Only the client ID matters to the adapter. */
const RegistrationReplySchema = z.object({ client_id: z.string().min(1) });

/** Read one JSON body, or `undefined` when it is not JSON. */
async function jsonBody(response: Response): Promise<unknown> {
	try {
		return await response.json();
	} catch {
		return undefined;
	}
}

/**
 * Register one public client with a single loopback redirect URI. Returns the client ID, or
 * `null` when the server refuses or answers with an unexpected body.
 */
export async function registerClient(
	runtime: MemoryRuntime,
	origin: string,
	redirectUri: string,
	signal?: AbortSignal,
): Promise<string | null> {
	const response = await runtime.fetch(`${origin}${MEMORY_PATHS.register}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			client_name: "Vaultwire memory",
			redirect_uris: [redirectUri],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		}),
		signal,
	});
	if (!response.ok) return null;
	const parsed = RegistrationReplySchema.safeParse(await jsonBody(response));
	return parsed.success ? parsed.data.client_id : null;
}

/** Fields of one authorization request. */
export interface AuthorizeRequest {
	/** Service origin. */
	origin: string;
	/** Registered client ID. */
	clientId: string;
	/** Registered loopback redirect URI. */
	redirectUri: string;
	/** Random state that the callback must return. */
	state: string;
	/** PKCE S256 challenge. */
	challenge: string;
	/** Raw pinned remote that the consent page shows and binds. */
	remote: string;
}

/** Build the `/authorize` URL with resource, adapter scopes, PKCE and `vaultwire_remote`. */
export function authorizeUrl(request: AuthorizeRequest): string {
	const url = new URL(`${request.origin}${MEMORY_PATHS.authorize}`);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("client_id", request.clientId);
	url.searchParams.set("redirect_uri", request.redirectUri);
	url.searchParams.set("scope", ADAPTER_SCOPES.join(" "));
	url.searchParams.set("state", request.state);
	url.searchParams.set("code_challenge", request.challenge);
	url.searchParams.set("code_challenge_method", "S256");
	url.searchParams.set("resource", memoryResource(request.origin));
	url.searchParams.set("vaultwire_remote", request.remote);
	return url.toString();
}

/**
 * Why a token request failed: the grant is gone, the service does not know the client, the scopes
 * differ, or the call failed.
 */
export type TokenFailure =
	| "invalid_grant"
	| "invalid_client"
	| "scope_mismatch"
	| "unavailable";

/**
 * Post one form to the token endpoint and parse the token reply. The reply must carry exactly
 * the adapter scopes. Any other scope set gives `scope_mismatch`, so the adapter never keeps a
 * broader or narrower grant than it asked for.
 */
async function requestTokens(
	runtime: MemoryRuntime,
	origin: string,
	form: Record<string, string>,
	clientId: string,
	signal?: AbortSignal,
): Promise<StoredTokens | TokenFailure> {
	let response: Response;
	try {
		response = await runtime.fetch(`${origin}${MEMORY_PATHS.token}`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams(form).toString(),
			signal,
		});
	} catch {
		return "unavailable";
	}
	const body = await jsonBody(response);
	if (!response.ok) {
		const error = (body as { error?: unknown } | undefined)?.error;
		return error === "invalid_grant" || error === "invalid_client"
			? error
			: "unavailable";
	}
	const parsed = TokenReplySchema.safeParse(body);
	if (!parsed.success) return "unavailable";
	const scope = parsed.data.scope
		.split(" ")
		.filter((item) => item !== "")
		.sort();
	if (scope.join(" ") !== [...ADAPTER_SCOPES].sort().join(" "))
		return "scope_mismatch";
	return {
		access_token: parsed.data.access_token,
		refresh_token: parsed.data.refresh_token,
		expires_at: runtime.now() + parsed.data.expires_in * 1_000,
		scope,
		client_id: clientId,
		resource: memoryResource(origin),
	};
}

/** Exchange one authorization code with its PKCE verifier for adapter tokens. */
export function exchangeCode(
	runtime: MemoryRuntime,
	origin: string,
	exchange: {
		clientId: string;
		code: string;
		redirectUri: string;
		verifier: string;
	},
): Promise<StoredTokens | TokenFailure> {
	return requestTokens(
		runtime,
		origin,
		{
			grant_type: "authorization_code",
			code: exchange.code,
			redirect_uri: exchange.redirectUri,
			client_id: exchange.clientId,
			code_verifier: exchange.verifier,
			resource: memoryResource(origin),
		},
		exchange.clientId,
	);
}

/**
 * Longest time of one refresh request, in milliseconds. A refresh runs to its end under the
 * lock even when the caller stops waiting, so a rotated refresh token is never lost.
 */
const REFRESH_TIMEOUT_MS = 10_000;

/**
 * Time during which the process sends no new refresh after `invalid_grant`, in milliseconds: 10
 * minutes. One false refusal then does not stop memory until the process ends.
 */
const REFUSED_REFRESH_MS = 10 * 60_000;

/**
 * Refresh requests of this process that have not settled. A caller can stop waiting for a
 * refresh, so a refresh can outlive the call that started it. {@link settlePendingRefresh}
 * waits for these before the process ends.
 */
const pendingRefreshes = new Set<Promise<unknown>>();

/**
 * Wait until every refresh of this process settles, or until `maxMs` pass. Returns `true`
 * when none is left, `false` at the time limit. A host wrapper calls it after it gives the
 * core result to the host and before its process ends, so a rotated refresh token is stored.
 * It never ends the process itself and never throws.
 *
 * @param maxMs - Longest wait in milliseconds. The refresh request limit is 10,000.
 */
export async function settlePendingRefresh(maxMs: number): Promise<boolean> {
	if (pendingRefreshes.size === 0) return true;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const limit = new Promise<false>((resolve) => {
		timer = setTimeout(() => resolve(false), Math.max(0, maxMs));
	});
	try {
		return await Promise.race([
			Promise.allSettled([...pendingRefreshes]).then(() => true),
			limit,
		]);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Settle with the value of `work`, or with `null` as soon as `signal` aborts. The work goes on
 * after an abort, and its result is then dropped.
 */
function untilAborted<T>(
	work: Promise<T>,
	signal: AbortSignal | undefined,
): Promise<T | null> {
	if (!signal) return work;
	if (signal.aborted) return Promise.resolve(null);
	return new Promise((resolve, reject) => {
		/** Settle with `null` at the abort. */
		const onAbort = () => resolve(null);
		signal.addEventListener("abort", onAbort, { once: true });
		work.then(resolve, reject).finally(() => {
			signal.removeEventListener("abort", onAbort);
		});
	});
}

/** Result of {@link grantToken} for a failure that can pass. */
const UNAVAILABLE: GrantToken = { ok: false, reason: "unavailable" };

/**
 * Access token of a binding, or why there is none. `refused` means that the owner revoked the
 * grant, or that the service refused its refresh. Most often only a new enrollment helps, so the
 * user gets a line. `unavailable` can pass: a network failure, a busy lock, an abort or a missing secret.
 */
export type GrantToken =
	| { ok: true; token: string }
	| { ok: false; reason: "refused" | "unavailable" };

/**
 * Return a usable access token for `binding`. Refreshes under a per-binding lock when the token
 * expires within `marginMs` (default 30 seconds), or when the service did not accept it. After
 * the lock, it reads the tokens again, so two processes never spend one refresh token twice. A
 * refused refresh keeps the old secret, so the owner sees the grant in `status` and can
 * disconnect it. After `invalid_grant`, the process sends that refresh token again only after
 * {@link REFUSED_REFRESH_MS}. After any other refusal it never does.
 *
 * `signal` bounds the wait of the caller: the lock wait stops when it aborts, and the call
 * then returns at once. A refresh request that already started is not aborted. It
 * finishes under the lock within 10 seconds and stores the new tokens, because the server can
 * rotate the refresh token. {@link settlePendingRefresh} waits for it. The function never
 * throws.
 */
export async function grantToken(
	runtime: MemoryRuntime,
	binding: RepositoryBinding,
	signal?: AbortSignal,
	marginMs: number = REFRESH_MARGIN_MS,
): Promise<GrantToken> {
	/** Result for stored tokens that need no refresh, or `undefined`. */
	const settled = (tokens: StoredTokens): GrantToken | undefined => {
		if (grantRefused(runtime, tokens.access_token))
			return { ok: false, reason: "refused" };
		return tokens.expires_at - marginMs > runtime.now() &&
			!tokenStale(runtime, tokens.access_token)
			? { ok: true, token: tokens.access_token }
			: undefined;
	};
	try {
		const current = await readTokens(runtime, binding.binding_id);
		if (!current || signal?.aborted) return UNAVAILABLE;
		const ready = settled(current);
		if (ready) return ready;
		const lock = join(
			runtime.directories.state,
			"locks",
			`${binding.binding_id}.refresh.lock`,
		);
		const refresh = withFileLock(
			lock,
			async (): Promise<GrantToken> => {
				const latest = await readTokens(runtime, binding.binding_id);
				if (!latest) return UNAVAILABLE;
				const renewed = settled(latest);
				if (renewed) return renewed;
				const refreshed = await requestTokens(
					runtime,
					binding.origin,
					{
						grant_type: "refresh_token",
						refresh_token: latest.refresh_token,
						client_id: latest.client_id,
						resource: latest.resource,
					},
					latest.client_id,
					AbortSignal.timeout(REFRESH_TIMEOUT_MS),
				);
				if (refreshed === "unavailable") return UNAVAILABLE;
				if (typeof refreshed === "string") {
					refuseGrant(
						runtime,
						latest.access_token,
						refreshed === "invalid_grant" ? REFUSED_REFRESH_MS : undefined,
					);
					return { ok: false, reason: "refused" };
				}
				await saveTokens(runtime, binding.binding_id, refreshed);
				return { ok: true, token: refreshed.access_token };
			},
			{ signal },
		);
		pendingRefreshes.add(refresh);
		refresh
			.catch(() => {})
			.finally(() => {
				pendingRefreshes.delete(refresh);
			});
		return (await untilAborted(refresh, signal)) ?? UNAVAILABLE;
	} catch {
		return UNAVAILABLE;
	}
}

/** Token of {@link grantToken}, or `null` for each reason. */
export async function accessToken(
	runtime: MemoryRuntime,
	binding: RepositoryBinding,
	signal?: AbortSignal,
	marginMs?: number,
): Promise<string | null> {
	const grant = await grantToken(runtime, binding, signal, marginMs);
	return grant.ok ? grant.token : null;
}

/**
 * Ask the server to revoke the grant of `tokens` (RFC 7009 at the token endpoint). Returns
 * whether the server answered `200`. That answer does not prove revocation, because the
 * endpoint also answers `200` for an unknown token. The caller confirms with a handshake.
 */
export async function revokeGrant(
	runtime: MemoryRuntime,
	origin: string,
	tokens: StoredTokens,
	signal?: AbortSignal,
): Promise<boolean> {
	try {
		const response = await runtime.fetch(`${origin}${MEMORY_PATHS.token}`, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				token: tokens.refresh_token,
				token_type_hint: "refresh_token",
				client_id: tokens.client_id,
			}).toString(),
			signal,
		});
		await response.body?.cancel();
		return response.status === 200;
	} catch {
		return false;
	}
}
