import { env } from "cloudflare:test";
import {
	ListClientsResultSchema,
	MeasurementResponseSchema,
	OWNER_API_REFUSALS_BEFORE_EFFECT_5XX,
	OwnerApiBlobGcSchema,
	OwnerApiClientGrantsSchema,
	OwnerApiCsrfSchema,
	OwnerApiErrorSchema,
	OwnerApiExportsSchema,
	OwnerApiSessionSchema,
} from "@vaultwire/protocol";
import type { ClientRegistryGateway } from "@worker/application/clients";
import type { Env } from "@worker/env";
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
import { WORKER_VERSION } from "@worker/transport/owner-pages/version";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** An isolated environment without memory. */
function plainEnv(): Env {
	return memoryEnv(env, false);
}

/** Parse an error body and return its code. */
async function errorCode(response: Response): Promise<string> {
	return OwnerApiErrorSchema.parse(await response.json()).code;
}

/** Register one synthetic client with one grant and return its client ID. */
async function seedClient(bindings: Env, name: string): Promise<string> {
	const clientId = `client-${crypto.randomUUID()}`;
	const stub = vaultOf(bindings);
	const consent = await stub.beginClientConsent(
		"synthetic-owner",
		clientId,
		name,
		"agent",
	);
	expect(
		await stub.registerClientGrant({
			owner_subject: "synthetic-owner",
			client_id: clientId,
			grant_id: `grant-${crypto.randomUUID()}`,
			generation: consent.generation,
			consent_id: consent.consent_id,
		}),
	).toBe(true);
	return clientId;
}

/** Call an owner handler that uses fake gateways. */
async function direct(
	handler: ExportedHandler<Env>,
	path: string,
	init: RequestInit = {},
	bindings: Env = env,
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

/** A registry that accepts each CSRF state and records the calls. */
function fakeRegistry() {
	return {
		storeOwnerCsrf: vi.fn(async () => undefined),
		consumeOwnerCsrf: vi.fn(async () => true),
	};
}

/** Headers of a change that a fake registry accepts. */
function changeHeaders(assertion: string): Record<string, string> {
	return {
		"Cf-Access-Jwt-Assertion": assertion,
		Origin: ORIGIN,
		Cookie: `__Host-oab-owner=${crypto.randomUUID()}`,
		"x-vaultwire-csrf": crypto.randomUUID(),
		"content-type": "application/json",
	};
}

describe("owner console API guards", () => {
	it("refuses each read without a verified owner and stores nothing", async () => {
		const bindings = plainEnv();
		for (const path of [
			"/session",
			"/clients",
			"/clients/x/grants",
			"/measurements",
			"/exports",
			"/blob-gc",
			"/memory",
			"/memory/records?scope=general",
			"/memory/import?project=x",
		]) {
			const response = await call(bindings, `/owner/api/v1${path}`);
			expect(response.status, path).toBe(401);
			expect(response.headers.get("cache-control")).toBe("no-store");
			expect(response.headers.get("content-type")).toBe(
				"application/json; charset=utf-8",
			);
			expect(response.headers.get("x-content-type-options")).toBe("nosniff");
			expect(response.headers.get("set-cookie")).toBeNull();
			expect(await errorCode(response)).toBe("unauthorized");
		}
		const forged = await call(bindings, "/owner/api/v1/clients", {
			headers: { "Cf-Access-Jwt-Assertion": "forged" },
		});
		expect(forged.status).toBe(401);
	});

	it("refuses a read on another host with 404", async () => {
		const assertion = await ownerAssertion();
		const registry = fakeRegistry();
		const handler = createOwnerHandler(
			() => registry as unknown as ClientRegistryGateway,
		);
		const response = await direct(
			handler,
			"/owner/api/v1/session",
			{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
			{ ...env, SERVICE_ORIGIN: "https://other.test" },
		);
		// The Access audience still matches, so only the origin check refuses.
		expect(response.status).toBe(404);
		expect(await errorCode(response)).toBe("not_found");
	});

	it("checks the origin of a change before the owner", async () => {
		const bindings = plainEnv();
		const assertion = await ownerAssertion();
		for (const path of [
			"/csrf",
			"/clients/x/rename",
			"/clients/x/revoke",
			"/clients/x/remove",
			"/exports",
			"/blob-gc",
		]) {
			const crossSite = await call(bindings, `/owner/api/v1${path}`, {
				method: "POST",
				headers: {
					"Cf-Access-Jwt-Assertion": assertion,
					Origin: "https://attacker.test",
					"content-type": "application/json",
				},
				body: "{}",
			});
			expect(crossSite.status, path).toBe(403);
			expect(await errorCode(crossSite)).toBe("forbidden");
			const noOrigin = await call(bindings, `/owner/api/v1${path}`, {
				method: "POST",
				headers: {
					"Cf-Access-Jwt-Assertion": assertion,
					"content-type": "application/json",
				},
				body: "{}",
			});
			expect(noOrigin.status, path).toBe(403);
			const anonymous = await call(bindings, `/owner/api/v1${path}`, {
				method: "POST",
				headers: { Origin: ORIGIN, "content-type": "application/json" },
				body: "{}",
			});
			expect(anonymous.status, path).toBe(401);
			expect(await errorCode(anonymous)).toBe("unauthorized");
		}
	});

	it("refuses a change without a well-formed body, state or browser cookie", async () => {
		const bindings = plainEnv();
		const session = await openApiSession(bindings);
		const csrf = await session.csrf();
		const base = {
			"Cf-Access-Jwt-Assertion": session.assertion,
			Origin: ORIGIN,
		};
		const attempts: [string, Record<string, string>, string][] = [
			[
				"no state header",
				{ ...base, Cookie: session.cookie, "content-type": "application/json" },
				"{}",
			],
			[
				"no cookie",
				{
					...base,
					"x-vaultwire-csrf": csrf,
					"content-type": "application/json",
				},
				"{}",
			],
			[
				"form body",
				{
					...base,
					Cookie: session.cookie,
					"x-vaultwire-csrf": csrf,
					"content-type": "application/x-www-form-urlencoded",
				},
				"csrf=x",
			],
			[
				"array body",
				{
					...base,
					Cookie: session.cookie,
					"x-vaultwire-csrf": csrf,
					"content-type": "application/json",
				},
				"[]",
			],
			[
				"large body",
				{
					...base,
					Cookie: session.cookie,
					"x-vaultwire-csrf": csrf,
					"content-type": "application/json",
				},
				JSON.stringify({ name: "x".repeat(5000) }),
			],
			[
				"malformed state",
				{
					...base,
					Cookie: session.cookie,
					"x-vaultwire-csrf": "not-a-uuid",
					"content-type": "application/json",
				},
				"{}",
			],
		];
		for (const [label, headers, body] of attempts) {
			const response = await call(bindings, "/owner/api/v1/clients/x/rename", {
				method: "POST",
				headers,
				body,
			});
			expect(response.status, label).toBe(400);
			expect(await errorCode(response)).toBe("invalid_form");
		}
		// None of the malformed requests used the state.
		const unknown = await call(bindings, "/owner/api/v1/clients/x/rename", {
			method: "POST",
			headers: {
				...base,
				Cookie: session.cookie,
				"x-vaultwire-csrf": crypto.randomUUID(),
				"content-type": "application/json",
			},
			body: JSON.stringify({ name: "x" }),
		});
		expect(unknown.status).toBe(403);
		expect(await errorCode(unknown)).toBe("csrf_rejected");
	});

	it("binds a state to its browser, uses it one time and sets an HttpOnly cookie", async () => {
		const bindings = plainEnv();
		const clientId = await seedClient(bindings, "First name");
		const assertion = await ownerAssertion();
		const issued = await call(bindings, "/owner/api/v1/csrf", {
			method: "POST",
			headers: { "Cf-Access-Jwt-Assertion": assertion, Origin: ORIGIN },
		});
		expect(issued.status).toBe(200);
		expect(issued.headers.get("cache-control")).toBe("no-store");
		const setCookie = issued.headers.get("set-cookie") ?? "";
		expect(setCookie).toMatch(
			/^__Host-oab-owner=[0-9a-f-]{36}; Secure; HttpOnly; SameSite=Strict; Path=\/; Max-Age=600$/,
		);
		const cookie = setCookie.split(";")[0] ?? "";
		const { csrf } = OwnerApiCsrfSchema.parse(await issued.json());
		/** Send one rename with the issued state and `browser` as the cookie. */
		const rename = (browser: string) =>
			call(bindings, `/owner/api/v1/clients/${clientId}/rename`, {
				method: "POST",
				headers: {
					"Cf-Access-Jwt-Assertion": assertion,
					Origin: ORIGIN,
					Cookie: browser,
					"x-vaultwire-csrf": csrf,
					"content-type": "application/json",
				},
				body: JSON.stringify({ name: "Second name" }),
			});
		const otherBrowser = await rename(
			`__Host-oab-owner=${crypto.randomUUID()}`,
		);
		expect(otherBrowser.status).toBe(403);
		const first = await rename(cookie);
		expect(first.status).toBe(200);
		expect(await first.json()).toEqual({ ok: true });
		const replay = await rename(cookie);
		expect(replay.status).toBe(403);
		expect(await errorCode(replay)).toBe("csrf_rejected");
	});

	it("keeps the browser cookie of a valid session and replaces a malformed one", async () => {
		const bindings = plainEnv();
		const assertion = await ownerAssertion();
		const browser = crypto.randomUUID();
		const kept = await call(bindings, "/owner/api/v1/csrf", {
			method: "POST",
			headers: {
				"Cf-Access-Jwt-Assertion": assertion,
				Origin: ORIGIN,
				Cookie: `__Host-oab-owner=${browser}`,
			},
		});
		expect(kept.headers.get("set-cookie")).toContain(browser);
		const replaced = await call(bindings, "/owner/api/v1/csrf", {
			method: "POST",
			headers: {
				"Cf-Access-Jwt-Assertion": assertion,
				Origin: ORIGIN,
				Cookie: "__Host-oab-owner=<script>",
			},
		});
		expect(replaced.status).toBe(200);
		expect(replaced.headers.get("set-cookie")).not.toContain("<script>");
	});

	it("lets a page that stayed open more than ten minutes and a second tab act", async () => {
		const bindings = plainEnv();
		const clientId = await seedClient(bindings, "Old name");
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(Date.UTC(2026, 11, 30, 12, 0, 0));
		const firstTab: ApiSession = await openApiSession(bindings);
		const stale = await firstTab.csrf();
		vi.setSystemTime(Date.UTC(2026, 11, 30, 12, 11, 0));
		// The state that the page requested eleven minutes ago is too old.
		const expired = await firstTab.send(
			`/clients/${clientId}/rename`,
			{ name: "Too late" },
			stale,
		);
		expect(expired.status).toBe(403);
		// The application requests a new state immediately before each change.
		const afterWait = await apiPost(firstTab, `/clients/${clientId}/rename`, {
			name: "After the wait",
		});
		expect(afterWait.status).toBe(200);
		// A second tab of the same browser shares the cookie and replaces the state.
		const secondTab: ApiSession = { ...firstTab };
		const pendingFirst = await firstTab.csrf();
		const secondResult = await apiPost(
			secondTab,
			`/clients/${clientId}/rename`,
			{ name: "Second tab" },
		);
		expect(secondResult.status).toBe(200);
		// The first tab lost the state that the second tab replaced. Its next action asks again.
		const replaced = await firstTab.send(
			`/clients/${clientId}/rename`,
			{ name: "Lost" },
			pendingFirst,
		);
		expect(replaced.status).toBe(403);
		const firstAgain = await apiPost(firstTab, `/clients/${clientId}/rename`, {
			name: "First tab again",
		});
		expect(firstAgain.status).toBe(200);
		const list = ListClientsResultSchema.parse(
			await (await apiGet(firstTab, "/clients")).json(),
		);
		expect(list.clients.map((client) => client.name)).toEqual([
			"First tab again",
		]);
	});

	it("refuses a state that another tab replaced, changes nothing, and accepts one retry of each tab", async () => {
		const bindings = plainEnv();
		const first = await seedClient(bindings, "First");
		const second = await seedClient(bindings, "Second");
		const tabA: ApiSession = await openApiSession(bindings);
		// Both tabs share the browser cookie. Each one issues a state before its change.
		const stateA = await tabA.csrf();
		const tabB: ApiSession = { ...tabA };
		const stateB = await tabB.csrf();
		/** Names of the two clients as the list gives them now. */
		const names = async () =>
			ListClientsResultSchema.parse(
				await (await apiGet(tabA, "/clients")).json(),
			)
				.clients.map((client) => client.name)
				.sort();
		// Tab A sends with the state that tab B replaced. The server refuses and changes nothing.
		const lost = await tabA.send(
			`/clients/${first}/rename`,
			{ name: "From A" },
			stateA,
		);
		expect(lost.status).toBe(403);
		expect(await errorCode(lost)).toBe("csrf_rejected");
		expect(await names()).toEqual(["First", "Second"]);
		// The refusal of tab A did not consume the state of tab B.
		const fromB = await tabB.send(
			`/clients/${second}/rename`,
			{ name: "From B" },
			stateB,
		);
		expect(fromB.status).toBe(200);
		// A used state is refused, so a repeat of the same request changes nothing more.
		const replay = await tabB.send(
			`/clients/${second}/rename`,
			{ name: "Replay" },
			stateB,
		);
		expect(replay.status).toBe(403);
		// The one retry of tab A, with a new state, applies its change. No change is lost.
		const retried = await apiPost(tabA, `/clients/${first}/rename`, {
			name: "From A",
		});
		expect(retried.status).toBe(200);
		expect(await names()).toEqual(["From A", "From B"]);
	});

	it("answers an unknown API route in JSON", async () => {
		const response = await call(plainEnv(), "/owner/api/v1/unknown");
		expect(response.status).toBe(404);
		expect(await errorCode(response)).toBe("not_found");
	});
});

describe("owner console API for clients", () => {
	it("gives the session facts and writes no CSRF state on a read", async () => {
		const assertion = await ownerAssertion();
		const registry = fakeRegistry();
		const handler = createOwnerHandler(
			() =>
				({
					...registry,
					sweepStaleClients: async () => undefined,
					listClients: async () => ({ clients: [], next_cursor: null }),
				}) as unknown as ClientRegistryGateway,
		);
		const session = await direct(handler, "/owner/api/v1/session", {
			headers: { "Cf-Access-Jwt-Assertion": assertion },
		});
		expect(session.status).toBe(200);
		expect(OwnerApiSessionSchema.parse(await session.json())).toEqual({
			service: { host: "service.test", worker_version: WORKER_VERSION },
			memory_enabled: true,
		});
		const clients = await direct(handler, "/owner/api/v1/clients", {
			headers: { "Cf-Access-Jwt-Assertion": assertion },
		});
		expect(clients.status).toBe(200);
		expect(clients.headers.get("set-cookie")).toBeNull();
		expect(registry.storeOwnerCsrf).not.toHaveBeenCalled();
		const off = await apiGet(await openApiSession(plainEnv()), "/session");
		expect(OwnerApiSessionSchema.parse(await off.json()).memory_enabled).toBe(
			false,
		);
	});

	it("lists, renames, revokes and removes a client", async () => {
		const bindings = plainEnv();
		const clientId = await seedClient(bindings, "<script>unsafe()</script>");
		const session = await openApiSession(bindings);
		const listed = ListClientsResultSchema.parse(
			await (await apiGet(session, "/clients")).json(),
		);
		expect(listed.next_cursor).toBeNull();
		expect(listed.clients).toHaveLength(1);
		expect(listed.clients[0]).toMatchObject({
			client_id: clientId,
			name: "<script>unsafe()</script>",
			kind: "agent",
			grant_count: 1,
			active_grant_count: 1,
			cleanup_pending_count: 0,
		});

		const grants = OwnerApiClientGrantsSchema.parse(
			await (await apiGet(session, `/clients/${clientId}/grants`)).json(),
		);
		expect(grants.client?.client_id).toBe(clientId);
		expect(grants.grants).toHaveLength(1);
		expect(grants.grants[0]).toMatchObject({
			revoked: false,
			cleanup_pending: false,
		});
		const unknown = await apiGet(session, "/clients/absent-client/grants");
		expect(unknown.status).toBe(200);
		expect(OwnerApiClientGrantsSchema.parse(await unknown.json())).toEqual({
			client: null,
			grants: [],
			next_cursor: null,
		});

		const blank = await apiPost(session, `/clients/${clientId}/rename`, {
			name: "   ",
		});
		expect(blank.status).toBe(400);
		expect(await blank.json()).toEqual({
			code: "invalid_client_name",
			message: "Invalid client name",
		});
		const long = await apiPost(session, `/clients/${clientId}/rename`, {
			name: "x".repeat(81),
		});
		expect(long.status).toBe(400);
		const absent = await apiPost(session, "/clients/absent-client/rename", {
			name: "Name",
		});
		expect(absent.status).toBe(404);
		expect(await absent.json()).toEqual({
			code: "client_not_found",
			message: "Client not found",
		});
		const renamed = await apiPost(session, `/clients/${clientId}/rename`, {
			name: "  Work laptop  ",
		});
		expect(renamed.status).toBe(200);

		const early = await apiPost(session, `/clients/${clientId}/remove`, {
			generation: 0,
		});
		expect(early.status).toBe(409);
		expect(await early.json()).toEqual({
			code: "client_removal_blocked",
			message: "Client removal needs revocation and complete provider cleanup",
		});
		const noClient = await apiPost(session, "/clients/absent-client/revoke", {
			generation: 0,
		});
		expect(noClient.status).toBe(404);
		expect(await errorCode(noClient)).toBe("client_not_found");
		const revoked = await apiPost(session, `/clients/${clientId}/revoke`, {
			generation: 0,
		});
		expect(revoked.status).toBe(200);
		const after = ListClientsResultSchema.parse(
			await (await apiGet(session, "/clients")).json(),
		);
		expect(after.clients[0]).toMatchObject({
			name: "Work laptop",
			active_grant_count: 0,
			cleanup_pending_count: 0,
		});
		// Revoke stays available on a revoked client, as the cleanup retry.
		const again = await apiPost(session, `/clients/${clientId}/revoke`, {
			generation: 1,
		});
		expect(again.status).toBe(200);
		const removed = await apiPost(session, `/clients/${clientId}/remove`, {
			generation: 2,
		});
		expect(removed.status).toBe(200);
		const empty = ListClientsResultSchema.parse(
			await (await apiGet(session, "/clients")).json(),
		);
		expect(empty.clients).toEqual([]);
	});

	it("lists the clients at a page size of 50 or 100, with both cursors", async () => {
		const bindings = plainEnv();
		for (let index = 0; index < 3; index += 1)
			await seedClient(bindings, `Synthetic client ${index}`);
		const session = await openApiSession(bindings);
		const sized = ListClientsResultSchema.parse(
			await (await apiGet(session, "/clients?limit=50")).json(),
		);
		expect(sized.clients).toHaveLength(3);
		expect(sized).toMatchObject({ next_cursor: null, previous_cursor: null });
		const later = ListClientsResultSchema.parse(
			await (await apiGet(session, "/clients?limit=100&cursor=v1:2")).json(),
		);
		expect(later.clients).toHaveLength(1);
		expect(later).toMatchObject({ next_cursor: null, previous_cursor: "v1:0" });
		// A list without a size has no earlier cursor, as before the page size existed.
		const plain = ListClientsResultSchema.parse(
			await (await apiGet(session, "/clients")).json(),
		);
		expect(plain.previous_cursor).toBeUndefined();
		for (const query of [
			"limit=32",
			"limit=0",
			"limit=500",
			"limit=50&page=2",
		]) {
			const refused = await apiGet(session, `/clients?${query}`);
			expect(refused.status, query).toBe(400);
			expect(await errorCode(refused)).toBe("invalid_form");
		}
		// The grant page keeps its own query and takes no size.
		expect(
			(await apiGet(session, "/clients/absent-client/grants?limit=50")).status,
		).toBe(400);
	});

	it("revokes a client only at the generation that the owner observed", async () => {
		const bindings = plainEnv();
		const clientId = await seedClient(bindings, "Observed");
		const session = await openApiSession(bindings);
		/** The listed client now. */
		const listed = async () =>
			ListClientsResultSchema.parse(
				await (await apiGet(session, "/clients")).json(),
			).clients[0];
		expect((await listed())?.generation).toBe(0);
		// The owner read another generation. The check is in the transaction of the change.
		for (const generation of [1, 7]) {
			const stale = await apiPost(session, `/clients/${clientId}/revoke`, {
				generation,
			});
			expect(stale.status).toBe(412);
			expect(await stale.json()).toEqual({
				code: "client_changed",
				message: "The client changed. Review it and try again.",
			});
		}
		expect(await listed()).toMatchObject({
			generation: 0,
			active_grant_count: 1,
		});
		const current = await apiPost(session, `/clients/${clientId}/revoke`, {
			generation: 0,
		});
		expect(current.status).toBe(200);
		expect(await listed()).toMatchObject({
			generation: 1,
			active_grant_count: 0,
		});
		// The same request again names a generation that is now old.
		const repeated = await apiPost(session, `/clients/${clientId}/revoke`, {
			generation: 0,
		});
		expect(repeated.status).toBe(412);
		expect((await listed())?.generation).toBe(1);
	});

	it("removes a client only at the generation that the owner observed", async () => {
		const bindings = plainEnv();
		const clientId = await seedClient(bindings, "Observed");
		const session = await openApiSession(bindings);
		expect(
			(await apiPost(session, `/clients/${clientId}/revoke`, { generation: 0 }))
				.status,
		).toBe(200);
		// The client is ready for removal at generation 1. The owner read generation 0.
		const stale = await apiPost(session, `/clients/${clientId}/remove`, {
			generation: 0,
		});
		expect(stale.status).toBe(412);
		expect(await errorCode(stale)).toBe("client_changed");
		const kept = ListClientsResultSchema.parse(
			await (await apiGet(session, "/clients")).json(),
		);
		expect(kept.clients.map((client) => client.client_id)).toEqual([clientId]);
		const current = await apiPost(session, `/clients/${clientId}/remove`, {
			generation: 1,
		});
		expect(current.status).toBe(200);
		// A client that left is not a changed client.
		const gone = await apiPost(session, `/clients/${clientId}/remove`, {
			generation: 1,
		});
		expect(gone.status).toBe(409);
	});

	it("needs the observed generation in a revoke and in a removal", async () => {
		const bindings = plainEnv();
		const clientId = await seedClient(bindings, "Observed");
		const session = await openApiSession(bindings);
		for (const step of ["revoke", "remove"])
			for (const body of [
				{},
				{ generation: "0" },
				{ generation: -1 },
				{ generation: 0.5 },
				{ generation: 0, force: true },
			]) {
				const response = await apiPost(
					session,
					`/clients/${clientId}/${step}`,
					body,
				);
				expect([step, body, response.status]).toEqual([step, body, 400]);
				expect(await errorCode(response)).toBe("invalid_form");
			}
		const listed = ListClientsResultSchema.parse(
			await (await apiGet(session, "/clients")).json(),
		);
		expect(listed.clients[0]).toMatchObject({
			generation: 0,
			active_grant_count: 1,
		});
	});

	it("answers 503 for a revoke without the provider store", async () => {
		const bindings = { ...plainEnv(), OAUTH_KV: undefined } as unknown as Env;
		const assertion = await ownerAssertion();
		const registry = {
			...fakeRegistry(),
			revokeClient: vi.fn(async () => null),
		};
		const handler = createOwnerHandler(
			() => registry as unknown as ClientRegistryGateway,
		);
		const response = await direct(
			handler,
			"/owner/api/v1/clients/x/revoke",
			{
				method: "POST",
				headers: changeHeaders(assertion),
				body: '{"generation":0}',
			},
			bindings,
		);
		// This refusal comes before the revocation, so it proves that nothing changed.
		expect(registry.revokeClient).not.toHaveBeenCalled();
		expect(OWNER_API_REFUSALS_BEFORE_EFFECT_5XX).toContain(
			"oauth_cleanup_unavailable",
		);
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({
			code: "oauth_cleanup_unavailable",
			message: "OAuth cleanup is unavailable",
		});
	});

	it("answers 503 in JSON when the registry fails", async () => {
		const assertion = await ownerAssertion();
		const handler = createOwnerHandler(
			() =>
				({
					sweepStaleClients: async () => {
						throw new Error("synthetic failure");
					},
				}) as unknown as ClientRegistryGateway,
		);
		const response = await direct(handler, "/owner/api/v1/clients", {
			headers: { "Cf-Access-Jwt-Assertion": assertion },
		});
		expect(response.status).toBe(503);
		expect(await errorCode(response)).toBe("unavailable");
	});
});

describe("owner console API for measurements, backups and storage", () => {
	it("gives the measurement body of the JSON page", async () => {
		const bindings = plainEnv();
		const session = await openApiSession(bindings);
		const api = await apiGet(session, "/measurements");
		expect(api.status).toBe(200);
		const body = MeasurementResponseSchema.parse(await api.json());
		const page = await call(bindings, "/owner/measurements?format=json", {
			headers: { "Cf-Access-Jwt-Assertion": session.assertion },
		});
		const pageBody = MeasurementResponseSchema.parse(await page.json());
		expect(body.coverage).toBe(pageBody.coverage);
		expect(body.requests).toEqual(pageBody.requests);
		expect(body.worker_isolate?.limit).toBe(12);
	});

	it("lists completed and failed exports and starts one", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(Date.UTC(2026, 11, 30, 12, 20, 0));
		const assertion = await ownerAssertion();
		const registry = fakeRegistry();
		const epoch = "e".repeat(32);
		const start = vi.fn(async (_owner: string, createdAt: string) => ({
			epoch,
			created_at: createdAt,
			status: "queued" as const,
			size: null,
			failure: null,
		}));
		const list = vi.fn(async () => [
			{
				epoch,
				created_at: "2026-12-30T12:00:00.000Z",
				status: "complete" as const,
				size: 2048,
				failure: null,
			},
			{
				epoch,
				created_at: "2026-12-30T11:00:00.000Z",
				status: "failed" as const,
				size: null,
				failure: { kind: "export_limit_exceeded" as const },
			},
			{
				epoch,
				created_at: "2026-12-30T10:00:00.000Z",
				status: "uploading" as const,
				size: null,
				failure: null,
			},
		]);
		/** One run of the fake page, with the facts that each state shares. */
		const run = (hour: number, state: "complete" | "removed" | "failed") => ({
			epoch,
			created_at: `2026-12-30T${hour}:00:00.000Z`,
			state,
			started_at: `2026-12-30T${hour}:00:01.000Z`,
			finished_at: `2026-12-30T${hour}:00:41.000Z`,
			size: state === "failed" ? null : 2048,
			files: state === "failed" ? null : 12,
			progress: null,
			failure: state === "failed" ? { kind: "export_stalled" as const } : null,
		});
		const running = {
			epoch,
			created_at: "2026-12-30T12:10:00.000Z",
			state: "in_progress" as const,
			started_at: "2026-12-30T12:10:00.000Z",
			finished_at: null,
			size: null,
			files: 12,
			progress: {
				files_done: 3,
				files_total: 12,
				bytes_done: 300,
				bytes_total: 1200,
			},
			failure: null,
		};
		const listPage = vi.fn(
			async (_owner: string, request: { offset: number; limit: number }) => ({
				runs:
					request.offset === 0
						? [
								running,
								run(12, "complete"),
								run(11, "failed"),
								run(10, "removed"),
							]
						: [],
				total: 54,
				count: 51,
				bytes: 9_000,
				retained_count: 40,
				retained_bytes: 7_000,
				latest_created_at: "2026-12-30T12:00:00.000Z",
				last_terminal: {
					epoch,
					created_at: "2026-12-30T12:00:00.000Z",
					status: "complete" as const,
					size: 2048,
					failure: null,
				},
				last_terminal_ended_at: "2026-12-30T12:00:41.000Z",
				oldest_started_at: "2026-12-01T12:00:00.000Z",
				vault_created_at: "2026-11-01T00:00:00.000Z",
				failed_attempt_at: null,
			}),
		);
		const handler = createOwnerHandler(
			() => registry as unknown as ClientRegistryGateway,
			undefined,
			() => ({ start, list, listPage, download: async () => null }),
		);
		const read = await direct(handler, "/owner/api/v1/exports", {
			headers: { "Cf-Access-Jwt-Assertion": assertion },
		});
		expect(read.status).toBe(200);
		expect(OwnerApiExportsSchema.parse(await read.json())).toEqual({
			next_run: "2026-12-30T15:00:00.000Z",
			snapshots: [
				{
					epoch,
					created_at: "2026-12-30T12:00:00.000Z",
					size: 2048,
					download_url: `/owner/exports/${epoch}/2026-12-30T12%3A00%3A00.000Z/download`,
				},
			],
			failed: [
				{
					created_at: "2026-12-30T11:00:00.000Z",
					kind: "export_limit_exceeded",
				},
			],
		});
		expect(registry.storeOwnerCsrf).not.toHaveBeenCalled();
		// The list without a size never reads a page.
		expect(listPage).not.toHaveBeenCalled();
		const paged = await direct(handler, "/owner/api/v1/exports?limit=50", {
			headers: { "Cf-Access-Jwt-Assertion": assertion },
		});
		expect(paged.status).toBe(200);
		expect(OwnerApiExportsSchema.parse(await paged.json())).toEqual({
			next_run: "2026-12-30T15:00:00.000Z",
			snapshots: [
				{
					epoch,
					created_at: "2026-12-30T12:00:00.000Z",
					size: 2048,
					download_url: `/owner/exports/${epoch}/2026-12-30T12%3A00%3A00.000Z/download`,
				},
			],
			// The failed runs of the page. A console before OAB-127.10 reads `kind` and accepts
			// no newer kind there, so the exact kind is in the new member `reason`.
			failed: [
				{
					created_at: "2026-12-30T11:00:00.000Z",
					kind: "unknown",
					reason: "export_stalled",
				},
			],
			// The cursor counts the runs that the page gave, below the total of 54.
			next_cursor: "v1:4",
			previous_cursor: null,
			completed: {
				count: 51,
				bytes: 9_000,
				latest_created_at: "2026-12-30T12:00:00.000Z",
			},
			retained: { count: 40, bytes: 7_000 },
			attention: { stale: false, stale_after_hours: 4, last_failed: null },
			runs: [
				{ ...running, download_url: null },
				{
					...run(12, "complete"),
					download_url: `/owner/exports/${epoch}/2026-12-30T12%3A00%3A00.000Z/download`,
				},
				{ ...run(11, "failed"), download_url: null },
				// A copy that the bucket rule removed has no download.
				{ ...run(10, "removed"), download_url: null },
			],
		});
		expect(listPage).toHaveBeenLastCalledWith("synthetic-owner", {
			offset: 0,
			limit: 50,
		});
		const last = await direct(
			handler,
			"/owner/api/v1/exports?limit=50&cursor=v1:50",
			{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
		);
		expect(OwnerApiExportsSchema.parse(await last.json())).toMatchObject({
			snapshots: [],
			next_cursor: null,
			previous_cursor: "v1:0",
		});
		expect(listPage).toHaveBeenLastCalledWith("synthetic-owner", {
			offset: 50,
			limit: 50,
		});
		for (const query of ["limit=32", "cursor=next", "limit=50&limit=100"]) {
			const refused = await direct(handler, `/owner/api/v1/exports?${query}`, {
				headers: { "Cf-Access-Jwt-Assertion": assertion },
			});
			expect(refused.status, query).toBe(400);
		}
		const started = await direct(handler, "/owner/api/v1/exports", {
			method: "POST",
			headers: changeHeaders(assertion),
			body: "{}",
		});
		expect(started.status).toBe(200);
		expect(await started.json()).toEqual({
			epoch,
			created_at: "2026-12-30T12:20:00.000Z",
			status: "queued",
			size: null,
			failure: null,
		});
		expect(start).toHaveBeenCalledWith(
			"synthetic-owner",
			"2026-12-30T12:20:00.000Z",
		);
		// A start that failed with a newer kind keeps a kind that an older console accepts.
		start.mockResolvedValueOnce({
			epoch,
			created_at: "2026-12-30T12:20:00.000Z",
			status: "failed" as never,
			size: null,
			failure: { kind: "export_capture_failed" } as never,
		});
		const failedStart = await direct(handler, "/owner/api/v1/exports", {
			method: "POST",
			headers: changeHeaders(assertion),
			body: "{}",
		});
		expect(await failedStart.json()).toEqual({
			epoch,
			created_at: "2026-12-30T12:20:00.000Z",
			status: "failed",
			size: null,
			failure: {
				kind: "export_storage_unavailable",
				reason: "export_capture_failed",
			},
		});
		expect(registry.consumeOwnerCsrf).toHaveBeenCalledTimes(2);
	});

	it("answers 503 without an export gateway and 403 when the Vault refuses the subject", async () => {
		const assertion = await ownerAssertion();
		const registry = fakeRegistry();
		const absent = createOwnerHandler(
			() => registry as unknown as ClientRegistryGateway,
		);
		for (const init of [
			{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
			{ method: "POST", headers: changeHeaders(assertion), body: "{}" },
		]) {
			const response = await direct(absent, "/owner/api/v1/exports", init);
			expect(response.status).toBe(503);
			expect(await errorCode(response)).toBe("unavailable");
		}
		expect(registry.consumeOwnerCsrf).not.toHaveBeenCalled();
		const refused = createOwnerHandler(
			() => registry as unknown as ClientRegistryGateway,
			undefined,
			() => ({
				start: async () => null,
				list: async () => null,
				listPage: async () => null,
				download: async () => null,
			}),
		);
		const response = await direct(refused, "/owner/api/v1/exports", {
			headers: { "Cf-Access-Jwt-Assertion": assertion },
		});
		expect(response.status).toBe(403);
		expect(await errorCode(response)).toBe("forbidden");
	});

	it("reads the blob inventory, runs one batch and keeps the 503 body", async () => {
		const assertion = await ownerAssertion();
		const registry = fakeRegistry();
		const status = {
			phase: "deleting" as const,
			marked_count: 1,
			marked_bytes: 9,
			delete_state: "unknown" as const,
			failure: null,
		};
		const collect = vi.fn(async () => ({
			...status,
			phase: "marking" as const,
			delete_state: "idle" as const,
		}));
		const handler = createOwnerHandler(
			() => registry as unknown as ClientRegistryGateway,
			undefined,
			undefined,
			() => ({
				preview: async () => ({ count: 2, bytes: 17 }),
				status: async () => status,
				collect,
			}),
		);
		const read = await direct(handler, "/owner/api/v1/blob-gc", {
			headers: { "Cf-Access-Jwt-Assertion": assertion },
		});
		expect(read.status).toBe(200);
		expect(OwnerApiBlobGcSchema.parse(await read.json())).toEqual({
			preview: { count: 2, bytes: 17 },
			status,
		});
		expect(registry.storeOwnerCsrf).not.toHaveBeenCalled();
		const batch = await direct(handler, "/owner/api/v1/blob-gc", {
			method: "POST",
			headers: changeHeaders(assertion),
			body: "{}",
		});
		expect(batch.status).toBe(200);
		expect(await batch.json()).toMatchObject({ phase: "marking" });
		expect(collect).toHaveBeenCalledWith("synthetic-owner", false, undefined);

		const failing = createOwnerHandler(
			() => registry as unknown as ClientRegistryGateway,
			undefined,
			undefined,
			() => ({
				preview: async () => ({ count: 2, bytes: 17 }),
				status: async () => {
					throw new Error("synthetic failure");
				},
				collect: async () => {
					throw new Error("synthetic failure");
				},
			}),
		);
		for (const init of [
			{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
			{ method: "POST", headers: changeHeaders(assertion), body: "{}" },
		]) {
			const response = await direct(failing, "/owner/api/v1/blob-gc", init);
			expect(response.status).toBe(503);
			expect(response.headers.get("retry-after")).toBe("1");
			expect(response.headers.get("cache-control")).toBe("no-store");
			expect(await response.json()).toEqual({
				kind: "blob_gc_unavailable",
				retry_after_seconds: 1,
			});
		}
	});

	it("gives the state and the facts without a preview when the listing of the files fails", async () => {
		const assertion = await ownerAssertion();
		const registry = fakeRegistry();
		const status = {
			phase: "deleting" as const,
			marked_count: 3,
			marked_bytes: 9,
			delete_state: "unknown" as const,
			failure: "blob_gc_unavailable" as const,
		};
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		try {
			const handler = createOwnerHandler(
				() => registry as unknown as ClientRegistryGateway,
				undefined,
				undefined,
				() => ({
					preview: async () => {
						throw new Error("synthetic listing failure");
					},
					status: async () => status,
					collect: async () => status,
				}),
			);
			const read = await direct(handler, "/owner/api/v1/blob-gc", {
				headers: { "Cf-Access-Jwt-Assertion": assertion },
			});
			expect(read.status).toBe(200);
			expect(OwnerApiBlobGcSchema.parse(await read.json())).toEqual({
				preview: null,
				status,
			});
			expect(warn).toHaveBeenCalledWith("blob cleanup preview unavailable");
		} finally {
			warn.mockRestore();
		}
	});

	it("passes the confirmed numbers to the start, and accepts the database without a start", async () => {
		const assertion = await ownerAssertion();
		const registry = fakeRegistry();
		const status = {
			phase: "idle" as const,
			marked_count: 0,
			marked_bytes: 0,
			delete_state: "idle" as const,
			failure: null,
		};
		const collect = vi.fn(async () => status);
		const accept = vi.fn(async () => status);
		const confirmReport = vi.fn(
			async (): Promise<typeof status | "blob_gc_report_changed"> => status,
		);
		const handler = createOwnerHandler(
			() => registry as unknown as ClientRegistryGateway,
			undefined,
			undefined,
			() => ({
				preview: async () => ({ count: 0, bytes: 0 }),
				status: async () => status,
				collect,
				accept,
				confirmReport,
			}),
		);
		/** Send one cleanup change with `body`. */
		const post = (body: string) =>
			direct(handler, "/owner/api/v1/blob-gc", {
				method: "POST",
				headers: changeHeaders(assertion),
				body,
			});
		expect((await post('{"confirm":{"count":3,"bytes":9}}')).status).toBe(200);
		expect(collect).toHaveBeenCalledWith("synthetic-owner", false, {
			count: 3,
			bytes: 9,
		});
		expect(accept).not.toHaveBeenCalled();
		expect((await post('{"accept_database":true}')).status).toBe(200);
		expect(accept).toHaveBeenCalledWith("synthetic-owner");
		expect(collect).toHaveBeenCalledOnce();
		// The confirmation of a report carries its time and its totals, and starts nothing.
		expect(
			(
				await post(
					'{"confirm_report":{"at":1700000000000,"count":3,"bytes":9}}',
				)
			).status,
		).toBe(200);
		expect(confirmReport).toHaveBeenCalledExactlyOnceWith("synthetic-owner", {
			at: 1_700_000_000_000,
			count: 3,
			bytes: 9,
		});
		expect(collect).toHaveBeenCalledOnce();
		confirmReport.mockResolvedValueOnce("blob_gc_report_changed");
		const stale = await post('{"confirm_report":{"at":1,"count":3,"bytes":9}}');
		expect(stale.status).toBe(409);
		expect(await stale.text()).toContain("blob_gc_report_changed");
		for (const body of [
			'{"accept_database":true,"continue":true}',
			'{"confirm":{"count":3}}',
			'{"confirm_report":{"count":3,"bytes":9}}',
			'{"confirm_report":{"at":1,"count":3,"bytes":9,"listed":4}}',
			'{"confirm_report":{"at":1,"count":3,"bytes":9},"continue":true}',
		])
			expect((await post(body)).status).toBe(400);
	});

	it("adds the cleanup facts and the storage use to the blob collection read", async () => {
		const assertion = await ownerAssertion();
		const registry = fakeRegistry();
		const status = {
			phase: "idle" as const,
			marked_count: 0,
			marked_bytes: 0,
			delete_state: "idle" as const,
			failure: null,
		};
		const facts = {
			cleanup: {
				run: null,
				last: {
					finished_at: 1_800_000_000_000,
					freed_count: 24,
					freed_bytes: 1_280,
				},
				automatic: {
					enabled: true,
					confirmed: true,
					next_at: 1_800_086_400_000,
				},
				report: null,
				refusal: null,
				held: [],
				held_count: 0,
				held_all_until: null,
				report_state: "none" as const,
				retry: null,
				stopped: null,
			},
			usage: {
				database: { bytes: 1_000, limit_bytes: 2_000 },
				attachments: { bytes: 300, warning_bytes: 4_000 },
				backups: { count: 2, bytes: 90 },
				measured_at: 1_800_000_000_000,
			},
		};
		/** Read the blob collection through a handler whose facts come from `read`. */
		const readWith = (
			read: (subject: string) => Promise<typeof facts | null>,
		) =>
			direct(
				createOwnerHandler(
					() => registry as unknown as ClientRegistryGateway,
					undefined,
					undefined,
					() => ({
						preview: async () => ({ count: 2, bytes: 17 }),
						status: async () => status,
						collect: async () => status,
						facts: read,
					}),
				),
				"/owner/api/v1/blob-gc",
				{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
			);
		const subjects: string[] = [];
		const full = await readWith(async (subject) => {
			subjects.push(subject);
			return facts;
		});
		expect(full.status).toBe(200);
		expect(OwnerApiBlobGcSchema.parse(await full.json())).toEqual({
			preview: { count: 2, bytes: 17 },
			status,
			...facts,
		});
		expect(subjects).toEqual(["synthetic-owner"]);

		// The facts are an addition: their failure keeps the inventory and the state.
		const partial = await readWith(async () => {
			throw new Error("synthetic failure");
		});
		expect(partial.status).toBe(200);
		expect(await partial.json()).toEqual({
			preview: { count: 2, bytes: 17 },
			status,
		});

		expect((await readWith(async () => null)).status).toBe(403);
		// Facts outside the contract never leave the service.
		const invalid = await readWith(
			async () => ({ ...facts, usage: {} }) as unknown as typeof facts,
		);
		expect(invalid.status).toBe(200);
		expect(await invalid.json()).toEqual({
			preview: { count: 2, bytes: 17 },
			status,
		});
	});

	it("passes a continuation request to the collection and refuses an unknown member", async () => {
		const assertion = await ownerAssertion();
		const registry = fakeRegistry();
		const status = {
			phase: "idle" as const,
			marked_count: 0,
			marked_bytes: 0,
			delete_state: "idle" as const,
			failure: null,
		};
		const calls: (boolean | undefined)[] = [];
		const handler = createOwnerHandler(
			() => registry as unknown as ClientRegistryGateway,
			undefined,
			undefined,
			() => ({
				preview: async () => ({ count: 0, bytes: 0 }),
				status: async () => status,
				collect: async (_owner: string, continueOnly?: boolean) => {
					calls.push(continueOnly);
					return status;
				},
			}),
		);
		/** Send one cleanup request with this body. */
		const post = (body: string) =>
			direct(handler, "/owner/api/v1/blob-gc", {
				method: "POST",
				headers: changeHeaders(assertion),
				body,
			});
		expect((await post("{}")).status).toBe(200);
		expect((await post('{"continue":true}')).status).toBe(200);
		expect(calls).toEqual([false, true]);
		for (const body of ['{"continue":false}', '{"force":true}'])
			expect((await post(body)).status, body).toBe(400);
		expect(calls).toHaveLength(2);
	});

	it("does not answer a lost collection result with a refusal that proves no change", async () => {
		const assertion = await ownerAssertion();
		const registry = fakeRegistry();
		let batches = 0;
		const handler = createOwnerHandler(
			() => registry as unknown as ClientRegistryGateway,
			undefined,
			undefined,
			() => ({
				preview: async () => ({ count: 0, bytes: 0 }),
				status: async () => null,
				/** The batch commits, then its answer is lost. */
				collect: async () => {
					batches += 1;
					throw new Error("synthetic lost answer");
				},
			}),
		);
		const response = await direct(handler, "/owner/api/v1/blob-gc", {
			method: "POST",
			headers: changeHeaders(assertion),
			body: "{}",
		});
		expect(batches).toBe(1);
		expect(response.status).toBe(503);
		const body = (await response.json()) as { kind?: string; code?: string };
		// The console reads each 5xx of a change as an unknown result, except these codes.
		expect(OWNER_API_REFUSALS_BEFORE_EFFECT_5XX).not.toContain(body.kind);
		expect(OWNER_API_REFUSALS_BEFORE_EFFECT_5XX).not.toContain(body.code);
		expect([...OWNER_API_REFUSALS_BEFORE_EFFECT_5XX].sort()).toEqual([
			"import_capacity",
			"oauth_cleanup_unavailable",
		]);
	});
});
