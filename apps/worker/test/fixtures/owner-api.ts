/**
 * Requests of the owner console API tests: one browser session with its Access assertion and its
 * browser cookie, a read, and a change that first requests a new CSRF state as the application does.
 * @packageDocumentation
 */
import type { Env } from "@worker/env";
import {
	call,
	ORIGIN,
	ownerAssertion,
} from "@worker/test-fixtures/f2-memory-oauth";
import { expect } from "vitest";

/** Path prefix of the API. */
const PREFIX = "/owner/api/v1";

/** One synthetic browser of the owner. */
export interface ApiSession {
	/** Worker environment of the session. */
	bindings: Env;
	/** Signed Access assertion of the synthetic owner. */
	assertion: string;
	/** `name=value` of the browser cookie. Empty before the first CSRF request. */
	cookie: string;
	/** Request a new CSRF state. It sets `cookie` and replaces each earlier state. */
	csrf(): Promise<string>;
	/** Send one change with the given CSRF state. */
	send(path: string, body: unknown, csrf: string): Promise<Response>;
}

/** Open a session for the synthetic owner. It sends no request. */
export async function openApiSession(bindings: Env): Promise<ApiSession> {
	const session: ApiSession = {
		bindings,
		assertion: await ownerAssertion(),
		cookie: "",
		/** Request a new state and keep the browser cookie of the response. */
		async csrf() {
			const headers: Record<string, string> = {
				"Cf-Access-Jwt-Assertion": session.assertion,
				Origin: ORIGIN,
			};
			if (session.cookie) headers.Cookie = session.cookie;
			const response = await call(bindings, `${PREFIX}/csrf`, {
				method: "POST",
				headers,
			});
			expect(response.status).toBe(200);
			session.cookie =
				response.headers.get("set-cookie")?.split(";")[0] ?? session.cookie;
			return ((await response.json()) as { csrf: string }).csrf;
		},
		/** Post `body` as JSON with the state and the browser cookie. */
		send(path, body, csrf) {
			return call(bindings, `${PREFIX}${path}`, {
				method: "POST",
				headers: {
					"Cf-Access-Jwt-Assertion": session.assertion,
					Origin: ORIGIN,
					Cookie: session.cookie,
					"x-vaultwire-csrf": csrf,
					"content-type": "application/json",
				},
				body: JSON.stringify(body),
			});
		},
	};
	return session;
}

/** Read one API route as the owner. */
export function apiGet(session: ApiSession, path: string): Promise<Response> {
	return call(session.bindings, `${PREFIX}${path}`, {
		headers: { "Cf-Access-Jwt-Assertion": session.assertion },
	});
}

/** Send one change after a new CSRF state, as the application does. */
export async function apiPost(
	session: ApiSession,
	path: string,
	body: unknown,
): Promise<Response> {
	return session.send(path, body, await session.csrf());
}
