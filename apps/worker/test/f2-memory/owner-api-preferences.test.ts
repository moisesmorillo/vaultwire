import { env, runInDurableObject } from "cloudflare:test";
import {
	DEFAULT_OWNER_PREFERENCES,
	OWNER_API_REFUSALS_BEFORE_EFFECT_5XX,
	OwnerApiErrorSchema,
	OwnerPreferencesSchema,
} from "@vaultwire/protocol";
import type { ClientRegistryGateway } from "@worker/application/clients";
import type { Env } from "@worker/env";
import {
	OWNER_PREFERENCES_META_KEY,
	OWNER_PREFERENCES_REVISION_META_KEY,
} from "@worker/infrastructure/sqlite/owner-preferences";
import {
	call,
	memoryEnv,
	ORIGIN,
	ownerAssertion,
	vaultOf,
} from "@worker/test-fixtures/f2-memory-oauth";
import {
	type ApiSession,
	apiGet,
	apiPost,
	openApiSession,
} from "@worker/test-fixtures/owner-api";
import { createOwnerHandler } from "@worker/transport/owner";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** Path of the preferences route. */
const ROUTE = "/owner/api/v1/preferences";
/** A synthetic browser ID and CSRF state of the requests to a handler with fake gateways. */
const UUID = "00000000-0000-4000-8000-000000000001";

/** One valid change at revision 0. */
const CHANGE = {
	revision: 0,
	theme: "nova",
	language: "es",
	time_zone: "Europe/Madrid",
} as const;

/** Parse an error body. */
async function errorOf(response: Response) {
	return OwnerApiErrorSchema.parse(await response.json());
}

/** Expect the headers that each owner API answer has. */
function expectApiHeaders(response: Response): void {
	expect(response.headers.get("cache-control")).toBe("no-store");
	expect(response.headers.get("content-type")).toBe(
		"application/json; charset=utf-8",
	);
	expect(response.headers.get("x-content-type-options")).toBe("nosniff");
}

/** Read the preferences of a session and check the answer. */
async function readPreferences(session: ApiSession) {
	const response = await apiGet(session, "/preferences");
	expect(response.status).toBe(200);
	expectApiHeaders(response);
	expect(response.headers.getSetCookie()).toEqual([]);
	return OwnerPreferencesSchema.parse(await response.json());
}

/** Call an owner handler that uses fake gateways. */
async function direct(
	handler: ExportedHandler<Env>,
	init: RequestInit = {},
	bindings: Env = env,
	path = ROUTE,
): Promise<Response> {
	if (!handler.fetch) throw new Error("The owner handler has no fetch entry");
	return handler.fetch(
		new Request(`${ORIGIN}${path}`, init) as Request<
			unknown,
			IncomingRequestCfProperties
		>,
		bindings,
		{} as ExecutionContext,
	);
}

/**
 * Build an owner handler with a registry that accepts each CSRF state. Without `gateway`, the
 * handler has no preferences gateway.
 */
function handlerWith(gateway?: Record<string, unknown>) {
	return createOwnerHandler(
		() =>
			({
				consumeOwnerCsrf: async () => true,
			}) as unknown as ClientRegistryGateway,
		undefined,
		undefined,
		undefined,
		undefined,
		undefined,
		gateway
			? () =>
					gateway as unknown as ReturnType<
						NonNullable<Parameters<typeof createOwnerHandler>[6]>
					>
			: undefined,
	);
}

/** Build a complete change request for a handler with fake gateways. */
async function changeInit(body: unknown): Promise<RequestInit> {
	return {
		method: "POST",
		headers: {
			"Cf-Access-Jwt-Assertion": await ownerAssertion(),
			Origin: ORIGIN,
			Cookie: `__Host-oab-owner=${UUID}`,
			"x-vaultwire-csrf": UUID,
			"content-type": "application/json",
		},
		body: JSON.stringify(body),
	};
}

describe("owner console API for the preferences", () => {
	it("reads the defaults at revision 0 before the first save", async () => {
		const session = await openApiSession(memoryEnv(env, false));
		expect(await readPreferences(session)).toEqual(DEFAULT_OWNER_PREFERENCES);
	});

	it("saves a change, gives it to the next read and sets the page cookies", async () => {
		const session = await openApiSession(memoryEnv(env, false));
		const response = await apiPost(session, "/preferences", CHANGE);
		expect(response.status).toBe(200);
		expectApiHeaders(response);
		const saved = { ...CHANGE, revision: 1 };
		expect(OwnerPreferencesSchema.parse(await response.json())).toEqual(saved);
		expect(response.headers.getSetCookie()).toEqual([
			"vw-theme=nova; Path=/; Max-Age=31536000; SameSite=Lax; Secure",
			"vw-locale=es; Path=/; Max-Age=31536000; SameSite=Lax; Secure",
		]);
		expect(await readPreferences(session)).toEqual(saved);
		// A second device of the owner reads the same value.
		const other = await openApiSession(session.bindings);
		expect(await readPreferences(other)).toEqual(saved);
	});

	it("removes the page cookies for the system theme and the browser language", async () => {
		const session = await openApiSession(memoryEnv(env, false));
		await apiPost(session, "/preferences", CHANGE);
		const response = await apiPost(session, "/preferences", {
			revision: 1,
			theme: null,
			language: "auto",
			time_zone: null,
		});
		expect(response.status).toBe(200);
		expect(response.headers.getSetCookie()).toEqual([
			"vw-theme=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax; Secure",
			"vw-locale=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax; Secure",
		]);
		expect(await readPreferences(session)).toEqual({
			...DEFAULT_OWNER_PREFERENCES,
			revision: 2,
		});
	});

	it("refuses a stale revision with 412 and the current value, and changes nothing", async () => {
		const session = await openApiSession(memoryEnv(env, false));
		await apiPost(session, "/preferences", CHANGE);
		const saved = { ...CHANGE, revision: 1 };
		for (const revision of [0, 2]) {
			const response = await apiPost(session, "/preferences", {
				revision,
				theme: "alba",
				language: "en",
				time_zone: null,
			});
			expect(response.status, String(revision)).toBe(412);
			expectApiHeaders(response);
			expect(response.headers.getSetCookie()).toEqual([]);
			expect(await errorOf(response)).toEqual({
				code: "stale_revision",
				message: "The preferences changed. Review them and try again.",
				preferences: saved,
			});
		}
		expect(await readPreferences(session)).toEqual(saved);
	});

	it("refuses an invalid body with 400 before the CSRF state, and changes nothing", async () => {
		const session = await openApiSession(memoryEnv(env, false));
		await apiPost(session, "/preferences", CHANGE);
		const saved = { ...CHANGE, revision: 1 };
		const valid = { ...CHANGE, revision: 1 };
		const state = await session.csrf();
		for (const body of [
			{ ...valid, theme: "solarized" },
			{ ...valid, language: "fr" },
			{ ...valid, time_zone: "Europe/Atlantis" },
			{ ...valid, time_zone: "x".repeat(65) },
			{ ...valid, time_zone: "" },
			{ ...valid, density: "compact" },
			{ ...valid, revision: "1" },
			{ revision: 1, theme: "nox", language: "en" },
			{ revision: 1, language: "en", time_zone: null },
			{ theme: "nox", language: "en", time_zone: null },
			{},
			[],
		]) {
			const response = await session.send("/preferences", body, state);
			expect(response.status, JSON.stringify(body)).toBe(400);
			expectApiHeaders(response);
			expect(response.headers.getSetCookie()).toEqual([]);
			expect((await errorOf(response)).code).toBe("invalid_form");
		}
		expect(await readPreferences(session)).toEqual(saved);
		// No refusal consumed the state: the same state still serves one valid change.
		const accepted = await session.send(
			"/preferences",
			{ ...valid, theme: "argus" },
			state,
		);
		expect(accepted.status).toBe(200);
	});

	it("refuses a body with one member name two times", async () => {
		const session = await openApiSession(memoryEnv(env, false));
		const state = await session.csrf();
		const response = await call(session.bindings, ROUTE, {
			method: "POST",
			headers: {
				"Cf-Access-Jwt-Assertion": session.assertion,
				Origin: ORIGIN,
				Cookie: session.cookie,
				"x-vaultwire-csrf": state,
				"content-type": "application/json",
			},
			body: '{"revision":0,"theme":"nox","theme":"alba","language":"en","time_zone":null}',
		});
		expect(response.status).toBe(400);
		expect(await readPreferences(session)).toEqual(DEFAULT_OWNER_PREFERENCES);
	});

	it("refuses a request without a verified owner", async () => {
		const bindings = memoryEnv(env, false);
		const anonymous = await call(bindings, ROUTE);
		expect(anonymous.status).toBe(401);
		expectApiHeaders(anonymous);
		expect((await errorOf(anonymous)).code).toBe("unauthorized");
		const forged = await call(bindings, ROUTE, {
			headers: { "Cf-Access-Jwt-Assertion": "forged" },
		});
		expect(forged.status).toBe(401);
		const change = await call(bindings, ROUTE, {
			method: "POST",
			headers: { Origin: ORIGIN, "content-type": "application/json" },
			body: JSON.stringify(CHANGE),
		});
		expect(change.status).toBe(401);
		expect((await errorOf(change)).code).toBe("unauthorized");
		const session = await openApiSession(bindings);
		expect(await readPreferences(session)).toEqual(DEFAULT_OWNER_PREFERENCES);
	});

	it("refuses a change from another origin before the owner check", async () => {
		const bindings = memoryEnv(env, false);
		// No owner and no service origin: the origin check gives 403, and the owner check would
		// give 401. So 403 proves that the origin check runs first.
		for (const origin of ["https://attacker.test", undefined]) {
			const headers: Record<string, string> = {
				"content-type": "application/json",
			};
			if (origin) headers.Origin = origin;
			const response = await call(bindings, ROUTE, {
				method: "POST",
				headers,
				body: JSON.stringify(CHANGE),
			});
			expect(response.status).toBe(403);
			expect((await errorOf(response)).code).toBe("forbidden");
		}
		// The owner at another origin gets the same refusal, and nothing changes.
		const session = await openApiSession(bindings);
		const state = await session.csrf();
		const owner = await call(bindings, ROUTE, {
			method: "POST",
			headers: {
				"Cf-Access-Jwt-Assertion": session.assertion,
				Origin: "https://attacker.test",
				Cookie: session.cookie,
				"x-vaultwire-csrf": state,
				"content-type": "application/json",
			},
			body: JSON.stringify(CHANGE),
		});
		expect(owner.status).toBe(403);
		expect(await readPreferences(session)).toEqual(DEFAULT_OWNER_PREFERENCES);
	});

	it("gives one 200 and 412 for the rest to simultaneous changes at one revision", async () => {
		const bindings = memoryEnv(env, false);
		const themes = ["nox", "nova", "argus", "alba", "rose-pine"] as const;
		// Each browser has its own CSRF state. A new state replaces the earlier state of a browser.
		const browsers = await Promise.all(
			themes.map(async (theme) => {
				const session = await openApiSession(bindings);
				return { session, theme, state: await session.csrf() };
			}),
		);
		const responses = await Promise.all(
			browsers.map(({ session, theme, state }) =>
				session.send("/preferences", { ...CHANGE, theme }, state),
			),
		);
		expect(responses.map((response) => response.status).sort()).toEqual([
			200, 412, 412, 412, 412,
		]);
		const winnerIndex = responses.findIndex(
			(response) => response.status === 200,
		);
		const winner = OwnerPreferencesSchema.parse(
			await responses[winnerIndex]?.json(),
		);
		expect(winner).toEqual({
			...CHANGE,
			theme: themes[winnerIndex],
			revision: 1,
		});
		for (const [index, response] of responses.entries()) {
			if (index === winnerIndex) continue;
			expect((await errorOf(response)).preferences).toEqual(winner);
		}
		const reader = browsers[0]?.session;
		if (!reader) throw new Error("The test has no browser");
		expect(await readPreferences(reader)).toEqual(winner);
	});

	it("refuses a change without a CSRF state, with an unknown state and with a used state", async () => {
		const session = await openApiSession(memoryEnv(env, false));
		const state = await session.csrf();
		const absent = await call(session.bindings, ROUTE, {
			method: "POST",
			headers: {
				"Cf-Access-Jwt-Assertion": session.assertion,
				Origin: ORIGIN,
				Cookie: session.cookie,
				"content-type": "application/json",
			},
			body: JSON.stringify(CHANGE),
		});
		expect(absent.status).toBe(400);
		expect((await errorOf(absent)).code).toBe("invalid_form");
		const unknown = await session.send("/preferences", CHANGE, UUID);
		expect(unknown.status).toBe(403);
		expect((await errorOf(unknown)).code).toBe("csrf_rejected");
		expect(unknown.headers.getSetCookie()).toEqual([]);
		expect(await readPreferences(session)).toEqual(DEFAULT_OWNER_PREFERENCES);
		expect((await session.send("/preferences", CHANGE, state)).status).toBe(
			200,
		);
		// A second copy of the same request does not run the change again.
		const replay = await session.send(
			"/preferences",
			{ ...CHANGE, revision: 1, theme: "alba" },
			state,
		);
		expect(replay.status).toBe(403);
		expect((await errorOf(replay)).code).toBe("csrf_rejected");
		expect(await readPreferences(session)).toEqual({ ...CHANGE, revision: 1 });
	});

	it("refuses a read with a query", async () => {
		const session = await openApiSession(memoryEnv(env, false));
		const response = await apiGet(session, "/preferences?revision=0");
		expect(response.status).toBe(400);
		expect((await errorOf(response)).code).toBe("invalid_form");
	});

	it("reads a corrupt stored value as the defaults at the stored revision, never as a 500", async () => {
		const bindings = memoryEnv(env, false);
		const session = await openApiSession(bindings);
		for (const revision of [0, 1, 2])
			expect(
				(await apiPost(session, "/preferences", { ...CHANGE, revision }))
					.status,
			).toBe(200);
		await runInDurableObject(vaultOf(bindings), (_instance, state) => {
			state.storage.sql.exec(
				"UPDATE meta SET value = ? WHERE key = ?",
				'{"theme":',
				OWNER_PREFERENCES_META_KEY,
			);
		});
		const observed = await readPreferences(session);
		expect(observed).toEqual({ ...DEFAULT_OWNER_PREFERENCES, revision: 3 });
		const repaired = await apiPost(session, "/preferences", {
			...CHANGE,
			revision: observed.revision,
		});
		expect(repaired.status).toBe(200);
		// A device that still holds revision 1 cannot overwrite the newer value.
		const old = await apiPost(session, "/preferences", {
			...CHANGE,
			revision: 1,
			theme: "alba",
		});
		expect(old.status).toBe(412);
		expect((await errorOf(old)).preferences).toEqual({
			...CHANGE,
			revision: 4,
		});
		expect(await readPreferences(session)).toEqual({ ...CHANGE, revision: 4 });
	});

	it("answers 503 to a change while the revision counter is unreadable, and changes nothing", async () => {
		const bindings = memoryEnv(env, false);
		const session = await openApiSession(bindings);
		await apiPost(session, "/preferences", CHANGE);
		vi.spyOn(console, "warn").mockImplementation(() => {});
		/** Read the stored value text. */
		const valueText = () =>
			runInDurableObject(
				vaultOf(bindings),
				(_instance, state) =>
					state.storage.sql
						.exec<{ value: string }>(
							"SELECT value FROM meta WHERE key = ?",
							OWNER_PREFERENCES_META_KEY,
						)
						.one().value,
			);
		const before = await valueText();
		await runInDurableObject(vaultOf(bindings), (_instance, state) => {
			state.storage.sql.exec(
				"DELETE FROM meta WHERE key = ?",
				OWNER_PREFERENCES_REVISION_META_KEY,
			);
		});
		expect(await readPreferences(session)).toEqual(DEFAULT_OWNER_PREFERENCES);
		for (const revision of [0, 1]) {
			const response = await apiPost(session, "/preferences", {
				...CHANGE,
				revision,
				theme: "alba",
			});
			expect(response.status).toBe(503);
			expect(response.headers.getSetCookie()).toEqual([]);
			const error = await errorOf(response);
			expect(error.code).toBe("unavailable");
			expect(OWNER_API_REFUSALS_BEFORE_EFFECT_5XX).not.toContain(error.code);
		}
		expect(await valueText()).toBe(before);
	});
});

describe("owner console API for the preferences with fake gateways", () => {
	it("answers 404 on another host before the Vault read", async () => {
		const read = vi.fn(async () => null);
		const response = await direct(
			handlerWith({ read, write: vi.fn() }),
			{ headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() } },
			{ ...env, SERVICE_ORIGIN: "https://other.test" },
		);
		expect(response.status).toBe(404);
		expect(read).not.toHaveBeenCalled();
	});

	it("passes the verified subject and the body to the Vault", async () => {
		const read = vi.fn(async () => DEFAULT_OWNER_PREFERENCES);
		const write = vi.fn(async () => ({
			status: "saved",
			preferences: { ...CHANGE, revision: 1 },
		}));
		const handler = handlerWith({ read, write });
		const assertion = await ownerAssertion();
		await direct(handler, {
			headers: { "Cf-Access-Jwt-Assertion": assertion },
		});
		expect(read).toHaveBeenCalledWith("synthetic-owner");
		const response = await direct(handler, await changeInit(CHANGE));
		expect(response.status).toBe(200);
		expect(write).toHaveBeenCalledWith("synthetic-owner", CHANGE);
	});

	it("answers 403 when the Vault refuses the subject", async () => {
		const handler = handlerWith({
			read: async () => null,
			write: async () => null,
		});
		const read = await direct(handler, {
			headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() },
		});
		expect(read.status).toBe(403);
		const change = await direct(handler, await changeInit(CHANGE));
		expect(change.status).toBe(403);
		expect((await errorOf(change)).code).toBe("forbidden");
		expect(change.headers.getSetCookie()).toEqual([]);
	});

	it("answers 503, not a refusal, when the gateway gives no result", async () => {
		// Only `null` is the refusal of the Vault. Another empty result can come after a commit.
		for (const empty of [undefined, false, 0, ""]) {
			const handler = handlerWith({
				read: async () => empty,
				write: async () => empty,
			});
			const read = await direct(handler, {
				headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() },
			});
			expect(read.status, String(empty)).toBe(503);
			const change = await direct(handler, await changeInit(CHANGE));
			expect(change.status, String(empty)).toBe(503);
			expect((await errorOf(change)).code).toBe("unavailable");
		}
	});

	it("answers 400 when the Vault refuses the time zone", async () => {
		const handler = handlerWith({
			read: async () => null,
			write: async () => ({ status: "invalid_time_zone" }),
		});
		const response = await direct(handler, await changeInit(CHANGE));
		expect(response.status).toBe(400);
		expect((await errorOf(response)).code).toBe("invalid_form");
	});

	it("does not call the Vault for a time zone that the runtime does not know", async () => {
		const write = vi.fn(async () => null);
		const response = await direct(
			handlerWith({ read: async () => null, write }),
			await changeInit({ ...CHANGE, time_zone: "Mars/Olympus_Mons" }),
		);
		expect(response.status).toBe(400);
		expect(write).not.toHaveBeenCalled();
	});

	it("answers 503 unavailable without a gateway and when the gateway fails", async () => {
		const assertion = await ownerAssertion();
		const absent = handlerWith();
		const failing = handlerWith({
			read: async () => {
				throw new Error("synthetic failure");
			},
			write: async () => {
				throw new Error("synthetic failure");
			},
		});
		for (const handler of [absent, failing]) {
			const read = await direct(handler, {
				headers: { "Cf-Access-Jwt-Assertion": assertion },
			});
			expect(read.status).toBe(503);
			const change = await direct(handler, await changeInit(CHANGE));
			expect(change.status).toBe(503);
			const error = await errorOf(change);
			expect(error.code).toBe("unavailable");
			// A failed change can come after the write, so its code proves no refusal before it.
			expect(OWNER_API_REFUSALS_BEFORE_EFFECT_5XX).not.toContain(error.code);
		}
	});

	it("answers 503 when the Vault gives a value outside the contract", async () => {
		const handler = handlerWith({
			read: async () => ({ ...DEFAULT_OWNER_PREFERENCES, theme: "solarized" }),
			write: async () => ({ status: "other" }),
		});
		const read = await direct(handler, {
			headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() },
		});
		expect(read.status).toBe(503);
		expect((await direct(handler, await changeInit(CHANGE))).status).toBe(503);
	});
});
