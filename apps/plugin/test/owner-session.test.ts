import { describe, expect, it } from "vitest";
import type {
	OAuthTransport,
	OAuthTransportResponse,
} from "../src/infrastructure/oauth-transport";
import {
	OwnerSession,
	type OwnerSessionHost,
	type OwnerSessionStatus,
	OwnerSessionUnavailableError,
} from "../src/memory/owner-session";

const origin = "https://service.test";

/** Records every owner request and answers with synthetic OAuth and console data. */
class FakeOwnerTransport implements OAuthTransport {
	readonly calls: { url: string; options?: Record<string, unknown> }[] = [];
	/** Discovery body that replaces the default metadata when set. */
	discovery: unknown = null;
	/** Token response body of the code exchange. */
	token: unknown = {
		access_token: "synthetic-owner-token",
		token_type: "bearer",
		expires_in: 900,
		scope: "owner:memory",
	};
	/** HTTP status of the next console response. */
	consoleStatus = 200;

	/** Returns discovery metadata or the synthetic owner token. */
	async request(
		url: string,
		options?: Record<string, unknown>,
	): Promise<unknown> {
		this.calls.push({ url, options });
		if (url.endsWith("oauth-authorization-server"))
			return (
				this.discovery ?? {
					issuer: origin,
					registration_endpoint: `${origin}/oauth/register`,
					authorization_endpoint: `${origin}/authorize`,
					token_endpoint: `${origin}/oauth/token`,
					response_types_supported: ["code"],
					grant_types_supported: ["authorization_code", "refresh_token"],
					code_challenge_methods_supported: ["S256"],
				}
			);
		if (url.endsWith("oauth/token")) return this.token;
		throw new Error(`unexpected request ${url}`);
	}

	/** Returns one synthetic console response with the configured status. */
	async requestResponse(
		url: string,
		options?: Record<string, unknown>,
	): Promise<OAuthTransportResponse> {
		this.calls.push({ url, options });
		return { status: this.consoleStatus, headers: {}, text: "{}" };
	}
}

/** Builds a session with a fake host that records browser opens and status changes. */
function setup(clientId: string | null = "device-client") {
	const transport = new FakeOwnerTransport();
	const statuses: OwnerSessionStatus[] = [];
	const opened: string[] = [];
	const remembered: Array<{ state: string; expiresAt: number }> = [];
	const timers: Array<{
		callback: () => void;
		delayMs: number;
		cancelled: boolean;
	}> = [];
	let now = 1_000_000;
	const host: OwnerSessionHost = {
		transport,
		getClientId: () => clientId,
		openBrowser: (url) => opened.push(url),
		statusChanged: (status) => statuses.push(status),
		rememberConsentState: (state, expiresAt) =>
			remembered.push({ state, expiresAt }),
	};
	const session = new OwnerSession(
		origin,
		host,
		() => now,
		(callback, delayMs) => {
			const timer = { callback, delayMs, cancelled: false };
			timers.push(timer);
			return () => {
				timer.cancelled = true;
			};
		},
	);
	return {
		session,
		transport,
		statuses,
		opened,
		remembered,
		timers,
		advance: (ms: number) => {
			now += ms;
		},
	};
}

/** Reads the `state` value of one authorization URL. */
function stateOf(url: string): string {
	return new URL(url).searchParams.get("state") ?? "";
}

/** Runs one complete approval: start, then the callback with the matching state. */
async function approve(test: ReturnType<typeof setup>): Promise<void> {
	const url = await test.session.approve();
	await test.session.callback({ code: "owner-code", state: stateOf(url) });
}

describe("owner session", () => {
	it("asks for the console resource and the owner scope with the device client", async () => {
		const test = setup();
		const url = new URL(await test.session.approve());

		expect(`${url.origin}${url.pathname}`).toBe(`${origin}/authorize`);
		expect(url.searchParams.get("resource")).toBe(`${origin}/console`);
		expect(url.searchParams.get("scope")).toBe("owner:memory");
		expect(url.searchParams.get("client_id")).toBe("device-client");
		expect(url.searchParams.get("redirect_uri")).toBe(
			"obsidian://vaultwire/callback",
		);
		expect(url.searchParams.get("code_challenge_method")).toBe("S256");
		expect(url.searchParams.get("code_challenge")).toMatch(/^[\w-]{43}$/);
		expect(test.opened).toEqual([url.toString()]);
		expect(test.session.status()).toBe("approving");
		expect(
			test.transport.calls.some((call) => call.url.endsWith("register")),
		).toBe(false);
	});

	it("refuses to start without an enrolled device client", async () => {
		const test = setup(null);
		await expect(test.session.approve()).rejects.toThrow(
			OwnerSessionUnavailableError,
		);
		expect(test.transport.calls).toEqual([]);
	});

	it("claims only a callback with its own pending state", async () => {
		const test = setup();
		expect(test.session.claims({ code: "c", state: "any" })).toBe(false);
		const url = await test.session.approve();
		expect(test.session.claims({ code: "c", state: "other" })).toBe(false);
		expect(test.session.claims({ code: "c", state: stateOf(url) })).toBe(true);
	});

	it("exchanges the code for the console resource and keeps the token in memory", async () => {
		const test = setup();
		await approve(test);

		const exchange = test.transport.calls.find((call) =>
			call.url.endsWith("oauth/token"),
		);
		const form = new URLSearchParams(String(exchange?.options?.body));
		expect(form.get("grant_type")).toBe("authorization_code");
		expect(form.get("client_id")).toBe("device-client");
		expect(form.get("code")).toBe("owner-code");
		expect(form.get("resource")).toBe(`${origin}/console`);
		expect(form.get("code_verifier")).toMatch(/^[\w-]{43}$/);
		expect(test.session.status()).toBe("approved");
		expect(test.statuses.at(-1)).toBe("approved");

		await test.session.request("/console/v1/memory");
		const read = test.transport.calls.at(-1);
		expect(read?.url).toBe(`${origin}/console/v1/memory`);
		expect(read?.options?.headers).toEqual({
			authorization: "Bearer synthetic-owner-token",
		});
	});

	it("refuses a token with another scope", async () => {
		const test = setup();
		test.transport.token = {
			access_token: "t",
			token_type: "Bearer",
			expires_in: 900,
			scope: "vault:read",
		};
		await expect(approve(test)).rejects.toThrow();
		expect(test.session.status()).toBe("signed_out");
	});

	it("drops the token at expiry and after a 401", async () => {
		const expiring = setup();
		await approve(expiring);
		expiring.advance(900_000);
		await expect(
			expiring.session.request("/console/v1/memory"),
		).rejects.toThrow(OwnerSessionUnavailableError);
		expect(expiring.session.status()).toBe("signed_out");

		const refused = setup();
		await approve(refused);
		refused.transport.consoleStatus = 401;
		const response = await refused.session.request("/console/v1/memory");
		expect(response.status).toBe(401);
		expect(refused.session.status()).toBe("signed_out");
		await expect(refused.session.request("/console/v1/memory")).rejects.toThrow(
			OwnerSessionUnavailableError,
		);
	});

	it("refuses a request outside the console path", async () => {
		const test = setup();
		await approve(test);
		await expect(test.session.request("/v1/notes")).rejects.toThrow();
		await expect(
			test.session.request("https://other.test/console/v1/memory"),
		).rejects.toThrow();
	});

	it("refuses discovery endpoints on another origin", async () => {
		const test = setup();
		test.transport.discovery = {
			issuer: origin,
			registration_endpoint: `${origin}/oauth/register`,
			authorization_endpoint: "https://other.test/authorize",
			token_endpoint: `${origin}/oauth/token`,
			response_types_supported: ["code"],
			code_challenge_methods_supported: ["S256"],
		};
		await expect(test.session.approve()).rejects.toThrow();
		expect(test.opened).toEqual([]);
	});

	it("drops the pending consent and the token on close", async () => {
		const test = setup();
		await approve(test);
		const url = await test.session.approve();
		test.session.close();
		expect(test.session.claims({ code: "c", state: stateOf(url) })).toBe(false);
		await expect(test.session.request("/console/v1/memory")).rejects.toThrow();
		expect(test.session.status()).toBe("signed_out");
	});

	it("remembers each consent state until the consent expires", async () => {
		const test = setup();
		const first = await test.session.approve();
		const second = await test.session.approve();
		expect(test.remembered).toEqual([
			{ state: stateOf(first), expiresAt: 1_000_000 + 10 * 60 * 1000 },
			{ state: stateOf(second), expiresAt: 1_000_000 + 10 * 60 * 1000 },
		]);
		expect(test.session.claims({ code: "c", state: stateOf(first) })).toBe(
			false,
		);
	});

	it("drops the token with a timer at expiry and cancels the timer on close", async () => {
		const test = setup();
		await approve(test);
		expect(test.timers.map((timer) => timer.delayMs)).toEqual([900_000]);
		test.timers[0]?.callback();
		expect(test.session.status()).toBe("signed_out");
		expect(test.statuses.at(-1)).toBe("signed_out");

		const closing = setup();
		await approve(closing);
		closing.session.close();
		expect(closing.timers[0]?.cancelled).toBe(true);
	});

	it("caps the token life at the owner token TTL", async () => {
		const test = setup();
		test.transport.token = {
			access_token: "long-owner-token",
			token_type: "Bearer",
			expires_in: 3600,
			scope: "owner:memory",
		};
		await approve(test);
		expect(test.timers.map((timer) => timer.delayMs)).toEqual([900_000]);
		test.advance(900_000);
		expect(test.session.status()).toBe("signed_out");
	});

	it("refuses an expired consent", async () => {
		const test = setup();
		const url = await test.session.approve();
		test.advance(10 * 60 * 1000);
		await expect(
			test.session.callback({ code: "c", state: stateOf(url) }),
		).rejects.toThrow();
		expect(test.session.status()).toBe("signed_out");
	});
});
