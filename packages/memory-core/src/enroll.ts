/**
 * Browser enrollment of one repository (agent-memory spec, "Host packages"). The adapter
 * registers a public client with a loopback redirect, opens the consent page with the pinned
 * remote, receives the code on `127.0.0.1`, exchanges it with PKCE, and confirms the grant with
 * one handshake. Only then does it store the binding and the tokens.
 * @packageDocumentation
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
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
	saveBinding,
	saveOrigin,
	saveTokens,
} from "@memory-core/store";

/** Default wait for the owner's browser approval, in milliseconds. */
export const ENROLL_TIMEOUT_MS = 5 * 60_000;

/** Outcome of one enrollment. A refusal stores nothing. */
export type EnrollResult =
	| { status: "enrolled"; binding_id: string; scope_label: string }
	| { status: "refused"; reason: string };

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

/**
 * One-shot loopback listener on `127.0.0.1` with a random port. `wait` resolves with the query
 * of the first request to `/callback`, or `null` at the timeout. Other paths get `404`.
 */
async function loopbackListener(): Promise<{
	redirectUri: string;
	wait: (timeoutMs: number) => Promise<URLSearchParams | null>;
	close: () => void;
}> {
	/** Resolves `received` with the query of the first callback request. */
	let deliver: (params: URLSearchParams) => void = () => {};
	const received = new Promise<URLSearchParams>((resolve) => {
		deliver = resolve;
	});
	const server = createServer((request, response) => {
		const url = new URL(request.url ?? "/", "http://127.0.0.1");
		if (url.pathname !== "/callback") {
			response.writeHead(404).end();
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
		wait: (timeoutMs) =>
			Promise.race([
				received,
				new Promise<null>((resolve) =>
					setTimeout(() => resolve(null), timeoutMs).unref(),
				),
			]),
		close: () => {
			server.closeAllConnections();
			server.close();
		},
	};
}

/**
 * Enroll the repository of `cwd` with the adapter role.
 *
 * Refusal reasons: a repository reason (`not_a_repository`, `no_origin`, `ambiguous_remote`,
 * `remote_refused`), `origin_missing`, `origin_invalid`, `registration_failed`,
 * `authorization_failed` (denied, wrong state, or timeout), `scope_mismatch`, `token_failed`,
 * a handshake error code such as `binding_mismatch`, or `handshake_failed`.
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
		await runtime.openBrowser(url);
		const params = await listener.wait(options.timeoutMs ?? ENROLL_TIMEOUT_MS);
		const code = params?.get("code");
		if (!params || params.get("state") !== state || !code)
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
		const previous = await findBinding(runtime, repository.commonDir);
		await saveTokens(runtime, bindingId, tokens);
		await saveBinding(runtime, {
			binding_id: bindingId,
			origin,
			common_dir: repository.commonDir,
			remote_name: "origin",
			remote_key: repository.remote.key,
			raw_remote: repository.rawRemote,
			client_id: clientId,
			scope_label: shake.value.scope_label,
			created_at: runtime.now(),
		});
		if (previous) await deleteTokens(runtime, previous.binding_id);
		await saveOrigin(runtime, origin);
		return {
			status: "enrolled",
			binding_id: bindingId,
			scope_label: shake.value.scope_label,
		};
	} finally {
		listener.close();
	}
}
