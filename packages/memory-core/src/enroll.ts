/**
 * Browser enrollment of one repository (agent-memory spec, "Host packages"). The adapter
 * registers a public client with a loopback redirect, opens the consent page with the pinned
 * remote, receives the code by loopback or paste, exchanges it with PKCE, and confirms the grant with
 * one handshake. Only then does it store the binding and the tokens.
 * @packageDocumentation
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setImmediate } from "node:timers/promises";
import { recordPendingRevocation } from "@memory-core/disconnect";
import { base64Url, pkcePair, randomHexId } from "@memory-core/ids";
import {
	authorizeUrl,
	exchangeCode,
	registerClient,
	revokeGrant,
} from "@memory-core/oauth";
import { resolveRepository } from "@memory-core/repository";
import type { MemoryRuntime } from "@memory-core/runtime";
import { handshake } from "@memory-core/service";
import {
	deleteTokens,
	ensureConfig,
	findBinding,
	type RepositoryBinding,
	readTokens,
	type StoredTokens,
	saveBinding,
	saveOrigin,
	saveTokens,
} from "@memory-core/store";

/** Default wait for the owner's browser approval, in milliseconds. */
export const ENROLL_TIMEOUT_MS = 5 * 60_000;

/**
 * What happened to a grant that the enrollment gave up: `revoked` when the token endpoint
 * accepted the RFC 7009 revocation, `revocation_pending` when it did not. A pending grant
 * also gets a non-secret reference in `pending-revocations.json` for the owner.
 */
export type GrantRevocation = "revoked" | "revocation_pending";

/**
 * Outcome of one enrollment. A refusal stores no binding and no token.
 *
 * - `previous_grant` tells what happened to the grant of an earlier binding of the same
 *   repository: `none` when there was no earlier binding.
 * - `new_grant` is present when the server issued a grant that the adapter could not keep,
 *   for example because the secret store failed.
 */
export type EnrollResult =
	| {
			status: "enrolled";
			binding_id: string;
			scope_label: string;
			previous_grant: "none" | GrantRevocation;
	  }
	| { status: "refused"; reason: string; new_grant?: GrantRevocation };

/** Page that the browser shows after the redirect. It holds no data. */
const DONE_PAGE =
	"<!doctype html><title>Vaultwire memory</title><p>Vaultwire memory received the answer. You can close this tab.</p>";

/**
 * Normalize the service origin. It must be an HTTPS origin, or HTTP on a loopback host for
 * local development. A path, query, fragment or user information fails. Returns `null` then.
 */
export function normalizeOrigin(origin: string): string | null {
	let url: URL;
	try {
		url = new URL(origin);
	} catch {
		return null;
	}
	const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
	if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
		return null;
	if (url.username || url.password || url.search || url.hash) return null;
	if (url.pathname !== "/" && url.pathname !== "") return null;
	return url.origin;
}

/** Read one private line. Stop on abort or EOF. A retry follows an invalid line. */
type PastedCallback = (
	signal: AbortSignal,
	retry: boolean,
) => Promise<string | undefined>;

/** Accept only this enrollment's redirect with a code or an explicit OAuth refusal. */
function matchesCallback(url: URL, state: string): boolean {
	const query = url.searchParams;
	return (
		url.pathname === "/callback" &&
		query.get("state") === state &&
		Boolean(query.get("code") || query.get("error"))
	);
}

/** Submit the first valid paste. EOF leaves loopback active until its original deadline. */
async function readPastes(
	read: PastedCallback,
	signal: AbortSignal,
	state: string,
	deliver: (params: URLSearchParams) => void,
): Promise<void> {
	let retry = false;
	while (!signal.aborted) {
		const line = await read(signal, retry);
		if (line === undefined || signal.aborted) return;
		const address = line.replace(/^[\s'"]+|[\s'"]+$/g, "");
		const url = URL.canParse(address) ? new URL(address) : null;
		if (url && matchesCallback(url, state)) {
			deliver(url.searchParams);
			return;
		}
		retry = true;
		// Give loopback and the timeout a turn even when input is ready at once.
		await setImmediate();
	}
}

/**
 * Listen on a random loopback port. Both sources share one result and one deadline.
 * Ignore invalid callbacks and cancel terminal input before the token exchange.
 */
async function loopbackListener(): Promise<{
	redirectUri: string;
	wait: (
		state: string,
		timeoutMs: number,
		read?: PastedCallback,
	) => Promise<URLSearchParams | null>;
	close: () => void;
}> {
	/** State that a callback must carry. `undefined` until `wait` sets it. */
	let expected: string | undefined;
	const controller = new AbortController();
	/** Resolve once for either a paste or an HTTP request. */
	let deliver: (params: URLSearchParams | null) => void = () => {};
	const received = new Promise<URLSearchParams | null>((resolve) => {
		deliver = resolve;
	});
	const server = createServer((request, response) => {
		const url = new URL(request.url ?? "/", "http://127.0.0.1");
		if (url.pathname !== "/callback") {
			response.writeHead(404).end();
			return;
		}
		if (expected === undefined || !matchesCallback(url, expected)) {
			response.writeHead(400, { "cache-control": "no-store" }).end();
			return;
		}
		response
			.writeHead(200, {
				"content-type": "text/html; charset=utf-8",
				"cache-control": "no-store",
			})
			.end(DONE_PAGE);
		deliver(url.searchParams);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return {
		redirectUri: `http://127.0.0.1:${port}/callback`,
		wait: (state, timeoutMs, read) => {
			expected = state;
			if (read)
				void readPastes(read, controller.signal, state, deliver).catch(
					() => {},
				);
			const timer = setTimeout(() => deliver(null), timeoutMs).unref();
			return received.finally(() => {
				expected = undefined;
				clearTimeout(timer);
				controller.abort();
			});
		},
		close: () => {
			deliver(null);
			server.closeAllConnections();
			server.close();
		},
	};
}

/**
 * Revoke the grant of `tokens` (RFC 7009) and record a pending reference for `binding` when the
 * token endpoint does not accept it within 10 seconds. Never throws.
 */
async function giveUpGrant(
	runtime: MemoryRuntime,
	binding: RepositoryBinding,
	tokens: StoredTokens | undefined,
): Promise<GrantRevocation> {
	const revoked = tokens
		? await revokeGrant(
				runtime,
				binding.origin,
				tokens,
				AbortSignal.timeout(10_000),
			).catch(() => false)
		: false;
	if (revoked) return "revoked";
	await recordPendingRevocation(runtime, binding).catch(() => {});
	return "revocation_pending";
}

/**
 * Enroll the repository of `cwd` with the adapter role.
 *
 * Refusal reasons: a repository reason (`not_a_repository`, `no_origin`, `ambiguous_remote`,
 * `remote_refused`), `origin_missing`, `origin_invalid`, `registration_failed`,
 * `authorization_failed` (denied, or no callback with the right state before the timeout),
 * `scope_mismatch`, `token_failed`, a handshake error code such as `binding_mismatch`,
 * `handshake_failed`, or `token_store_failed` (the secret store or the bindings file failed:
 * the adapter then revokes the new grant).
 *
 * A new enrollment of a bound repository replaces the binding and revokes the old grant.
 *
 * `options.origin` defaults to the origin of the last enrollment. `options.onAuthorizeUrl`
 * receives the consent URL, so a command can print it.
 */
export async function enroll(
	runtime: MemoryRuntime,
	options: {
		cwd: string;
		origin?: string;
		timeoutMs?: number;
		onAuthorizeUrl?: (url: string) => void;
		/** Optional alternative to the loopback redirect on a remote host. */
		pastedCallback?: PastedCallback;
	},
): Promise<EnrollResult> {
	const config = await ensureConfig(runtime);
	const requested = options.origin ?? config.origin;
	if (requested === undefined)
		return { status: "refused", reason: "origin_missing" };
	const origin = normalizeOrigin(requested);
	if (origin === null) return { status: "refused", reason: "origin_invalid" };
	const repository = await resolveRepository(options.cwd);
	if (!repository.ok) return { status: "refused", reason: repository.reason };
	const listener = await loopbackListener();
	try {
		const clientId = await registerClient(
			runtime,
			origin,
			listener.redirectUri,
		).catch(() => null);
		if (clientId === null)
			return { status: "refused", reason: "registration_failed" };
		const state = base64Url(runtime.random(16));
		const pkce = pkcePair(runtime.random);
		const url = authorizeUrl({
			origin,
			clientId,
			redirectUri: listener.redirectUri,
			state,
			challenge: pkce.challenge,
			remote: repository.rawRemote,
		});
		options.onAuthorizeUrl?.(url);
		const callback = listener.wait(
			state,
			options.timeoutMs ?? ENROLL_TIMEOUT_MS,
			options.pastedCallback,
		);
		await runtime.openBrowser(url);
		const params = await callback;
		const code = params?.get("code");
		if (!params || params.get("error") || !code)
			return { status: "refused", reason: "authorization_failed" };
		const tokens = await exchangeCode(runtime, origin, {
			clientId,
			code,
			redirectUri: listener.redirectUri,
			verifier: pkce.verifier,
		});
		if (tokens === "scope_mismatch")
			return { status: "refused", reason: "scope_mismatch" };
		if (typeof tokens === "string")
			return { status: "refused", reason: "token_failed" };
		const bindingId = randomHexId(runtime.random);
		const shake = await handshake(runtime, {
			origin,
			token: tokens.access_token,
			timeoutMs: 10_000,
			remote: repository.rawRemote,
			session: `enroll-${bindingId.slice(0, 16)}`,
		});
		if (!shake.ok) {
			await revokeGrant(runtime, origin, tokens).catch(() => false);
			const reason = shake.error?.error;
			return { status: "refused", reason: reason ?? "handshake_failed" };
		}
		const binding: RepositoryBinding = {
			binding_id: bindingId,
			origin,
			common_dir: repository.commonDir,
			remote_name: "origin",
			remote_key: repository.remote.key,
			raw_remote: repository.rawRemote,
			client_id: clientId,
			scope_label: shake.value.scope_label,
			created_at: runtime.now(),
		};
		const previous = await findBinding(runtime, repository.commonDir);
		const previousTokens = previous
			? await readTokens(runtime, previous.binding_id)
			: undefined;
		try {
			await saveTokens(runtime, bindingId, tokens);
			await saveBinding(runtime, binding);
		} catch {
			await deleteTokens(runtime, bindingId).catch(() => false);
			return {
				status: "refused",
				reason: "token_store_failed",
				new_grant: await giveUpGrant(runtime, binding, tokens),
			};
		}
		let previousGrant: "none" | GrantRevocation = "none";
		if (previous) {
			previousGrant = await giveUpGrant(runtime, previous, previousTokens);
			await deleteTokens(runtime, previous.binding_id);
		}
		await saveOrigin(runtime, origin);
		return {
			status: "enrolled",
			binding_id: bindingId,
			scope_label: shake.value.scope_label,
			previous_grant: previousGrant,
		};
	} finally {
		listener.close();
	}
}
