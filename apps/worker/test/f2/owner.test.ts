import { env, runInDurableObject, SELF } from "cloudflare:test";
import { MEASUREMENT_LIMITS } from "@vaultwire/protocol";
import type { ClientRegistryGateway } from "@worker/application/clients";
import { createOwnerHandler } from "@worker/transport/owner";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Content Security Policy of the console document. */
const APP_POLICY =
	"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

describe("production owner console", () => {
	it("denies callers without a verified Access identity", async () => {
		for (const path of [
			"/owner/",
			"/owner/clients",
			"/owner/clients/any/grants",
			"/owner/exports",
			"/owner/api/v1/session",
			"/owner/api/v1/clients",
		]) {
			const response = await SELF.fetch(`https://service.test${path}`);
			expect(response.status, path).toBe(401);
			expect(response.headers.get("cache-control"), path).toBe("no-store");
			await response.body?.cancel();
		}
		// Access does not cover the bare root, so the production entry sends it to `/owner/`.
		for (const method of ["GET", "HEAD"]) {
			const bare = await SELF.fetch("https://service.test/owner?seq=7", {
				method,
				redirect: "manual",
			});
			expect(bare.status, method).toBe(302);
			expect(bare.headers.get("location"), method).toBe("/owner/?seq=7");
			expect(bare.headers.get("cache-control"), method).toBe("no-store");
			expect(await bare.text(), method).toBe("");
		}
		const blobGc = await SELF.fetch("https://service.test/owner/blob-gc");
		expect(blobGc.status).toBe(401);
		expect(blobGc.headers.get("cache-control")).toBe("no-store");
		const measurements = await SELF.fetch(
			"https://service.test/owner/measurements",
		);
		expect(measurements.status).toBe(401);
		expect(measurements.headers.get("cache-control")).toBe("no-store");
		const html = await SELF.fetch(
			"https://service.test/owner/measurements?format=html",
			{ headers: { "Cf-Access-Jwt-Assertion": "forged" } },
		);
		expect(html.status).toBe(401);
		expect(html.headers.get("cache-control")).toBe("no-store");
	});

	it("gives the durable registry and the measurements to verified owner Access only", async () => {
		const pair = await generateKeyPair("RS256");
		const jwk = await exportJWK(pair.publicKey);
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				Response.json({
					keys: [{ ...jwk, kid: "owner-console", alg: "RS256", use: "sig" }],
				}),
			),
		);
		const clientId = `owner-${crypto.randomUUID()}`;
		const stub = env.VAULTS.get(env.VAULTS.idFromName(env.VAULT_OBJECT_NAME!));
		const consent = await stub.beginClientConsent(
			"synthetic-owner",
			clientId,
			"<script>unsafe()</script>",
			null,
		);
		const grantId = `grant-${crypto.randomUUID()}`;
		expect(
			await stub.registerClientGrant({
				owner_subject: "synthetic-owner",
				client_id: clientId,
				grant_id: grantId,
				generation: consent.generation,
				consent_id: consent.consent_id,
			}),
		).toBe(true);
		await stub.revokeClient("synthetic-owner", clientId);
		const mixedClientId = `mixed-${crypto.randomUUID()}`;
		const firstConsent = await stub.beginClientConsent(
			"synthetic-owner",
			mixedClientId,
			"Mixed history client",
			"agent",
		);
		await stub.registerClientGrant({
			owner_subject: "synthetic-owner",
			client_id: mixedClientId,
			grant_id: `grant-old-${crypto.randomUUID()}`,
			generation: firstConsent.generation,
			consent_id: firstConsent.consent_id,
		});
		await stub.revokeClient("synthetic-owner", mixedClientId);
		const secondConsent = await stub.beginClientConsent(
			"synthetic-owner",
			mixedClientId,
			"Mixed history client",
			"device",
		);
		await stub.registerClientGrant({
			owner_subject: "synthetic-owner",
			client_id: mixedClientId,
			grant_id: `grant-new-${crypto.randomUUID()}`,
			generation: secondConsent.generation,
			consent_id: secondConsent.consent_id,
		});
		const ungrantedClientId = `ungranted-${crypto.randomUUID()}`;
		await stub.beginClientConsent(
			"synthetic-owner",
			ungrantedClientId,
			"No grant client",
			null,
		);
		/** Sign an Access assertion to test owner and non-owner subjects against the same key. */
		const signAccessAssertion = (subject: string) =>
			new SignJWT({})
				.setProtectedHeader({ alg: "RS256", kid: "owner-console" })
				.setIssuer("https://team.test")
				.setAudience("synthetic-access-app")
				.setSubject(subject)
				.setIssuedAt()
				.setExpirationTime("5m")
				.sign(pair.privateKey);
		const assertion = await signAccessAssertion("synthetic-owner");
		const nonOwnerAssertion = await signAccessAssertion("different-subject");
		const nonOwnerMeasurements = await SELF.fetch(
			"https://service.test/owner/measurements?format=html",
			{ headers: { "Cf-Access-Jwt-Assertion": nonOwnerAssertion } },
		);
		expect(nonOwnerMeasurements.status).toBe(401);
		expect(nonOwnerMeasurements.headers.get("cache-control")).toBe("no-store");
		const readMeasurements = vi.fn(async () => null);
		const ownerHandler = createOwnerHandler(
			() => {
				throw new Error("The registry resolver must not run");
			},
			() => ({ readMeasurements }),
		);
		const ownerFetch = ownerHandler.fetch;
		if (!ownerFetch) throw new Error("Owner handler has no fetch entry point");
		const nonOwnerRequest = new Request(
			"https://service.test/owner/measurements?format=html",
			{ headers: { "Cf-Access-Jwt-Assertion": nonOwnerAssertion } },
		) as Request<unknown, IncomingRequestCfProperties>;
		const blockedMeasurement = await ownerFetch(
			nonOwnerRequest,
			env,
			{} as ExecutionContext,
		);
		expect(blockedMeasurement.status).toBe(401);
		expect(readMeasurements).not.toHaveBeenCalled();
		const csrfRegistry = {
			storeOwnerCsrf: vi.fn(async () => undefined),
			consumeOwnerCsrf: vi.fn(async () => true),
		} as unknown as ClientRegistryGateway;
		const previewBlobGc = vi.fn(async () => ({ count: 2, bytes: 17 }));
		const statusBlobGc = vi.fn(async () => ({
			phase: "deleting" as const,
			marked_count: 1,
			marked_bytes: 9,
			delete_state: "unknown" as const,
			failure: null,
		}));
		const collectBlobGc = vi.fn(async () => ({
			phase: "marking" as const,
			marked_count: 1,
			marked_bytes: 9,
			delete_state: "idle" as const,
			failure: null,
		}));
		const gcHandler = createOwnerHandler(
			() => csrfRegistry,
			undefined,
			undefined,
			() => ({
				preview: previewBlobGc,
				status: statusBlobGc,
				collect: collectBlobGc,
			}),
		);
		if (!gcHandler.fetch)
			throw new Error("Owner GC handler has no fetch entry point");
		/** Send one request to the handler with the fake blob collection. */
		const gcFetch = (path: string, init: RequestInit = {}) =>
			Promise.resolve(
				gcHandler.fetch?.(
					new Request(`https://service.test/owner/api/v1${path}`, {
						...init,
						headers: {
							"Cf-Access-Jwt-Assertion": assertion,
							...(init.headers as Record<string, string> | undefined),
						},
					}) as Request<unknown, IncomingRequestCfProperties>,
					env,
					{} as ExecutionContext,
				) as Response,
			);
		const gcResponse = await gcFetch("/blob-gc");
		expect(gcResponse.status).toBe(200);
		// A read starts no CSRF state. The console shows these facts as text.
		expect(gcResponse.headers.get("set-cookie")).toBeNull();
		expect(csrfRegistry.storeOwnerCsrf).not.toHaveBeenCalled();
		expect(await gcResponse.json()).toEqual({
			preview: { count: 2, bytes: 17 },
			status: {
				phase: "deleting",
				marked_count: 1,
				marked_bytes: 9,
				delete_state: "unknown",
				failure: null,
			},
		});
		const opened = await gcFetch("/csrf", {
			method: "POST",
			headers: { Origin: "https://service.test" },
		});
		const state = ((await opened.json()) as { csrf: string }).csrf;
		const cookie = opened.headers.get("set-cookie")?.split(";")[0];
		if (!state || !cookie) throw new Error("Owner API gave no CSRF state");
		const confirmed = await gcFetch("/blob-gc", {
			method: "POST",
			headers: {
				Origin: "https://service.test",
				Cookie: cookie,
				"x-vaultwire-csrf": state,
				"Content-Type": "application/json",
			},
			body: "{}",
		});
		expect(confirmed.status).toBe(200);
		expect(await confirmed.json()).toMatchObject({ phase: "marking" });
		expect(csrfRegistry.consumeOwnerCsrf).toHaveBeenCalledOnce();
		expect(collectBlobGc).toHaveBeenCalledWith(
			"synthetic-owner",
			false,
			undefined,
		);
		const response = await SELF.fetch(
			"https://service.test/owner/api/v1/clients",
			{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
		);
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toContain("application/json");
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		const body = await response.text();
		const listed = (
			JSON.parse(body) as {
				clients: {
					client_id: string;
					name: string;
					kind: string | null;
					grant_count: number;
					active_grant_count: number;
					cleanup_pending_count: number;
				}[];
			}
		).clients;
		// The page URL gives the console document, which holds no registry data.
		const page = await SELF.fetch("https://service.test/owner/clients", {
			headers: { "Cf-Access-Jwt-Assertion": assertion },
		});
		expect(page.status).toBe(200);
		expect(page.headers.get("content-type")).toContain("text/html");
		expect(page.headers.get("content-security-policy")).toBe(APP_POLICY);
		const pageHtml = await page.text();
		expect(pageHtml).not.toContain(clientId);
		expect(pageHtml).not.toContain("unsafe()");
		const measurements = await SELF.fetch(
			"https://service.test/owner/measurements",
			{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
		);
		expect(measurements.status).toBe(200);
		expect(measurements.headers.get("cache-control")).toBe("no-store");
		expect(measurements.headers.get("content-type")).toContain(
			"application/json",
		);
		expect(await measurements.json()).toMatchObject({
			worker_isolate: {
				isolate_id: expect.any(String),
				active_slots: 0,
				available_slots: 12,
				limit: 12,
				expired_count: expect.any(Number),
				deadline_ms: 60_000,
				reclaimed_unsettled_count: expect.any(Number),
				reclaim_grace_ms: 60_000,
				held_rest_slots: 0,
				held_mcp_slots: 0,
				rest_read_bytes: 0,
				shared_bytes: expect.any(Number),
				oldest_rest_lease: null,
			},
			status: "unknown",
			coverage: "unknown",
			requests: {
				status: "unknown",
				count: null,
				observed_from: null,
				observed_through: null,
			},
			feed_latency: { status: "unknown", p95: null },
			storage: {
				database_bytes: { status: "observed" },
				referenced_blob_bytes: { status: "observed", value: 0 },
			},
		});
		const browserAccept =
			"text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7";
		for (const [query, accept, expectedType] of [
			["", "text/html, application/json", "application/json"],
			["", browserAccept, "text/html"],
			["", "text/html/extra", "application/json"],
			["", "text/html;q=1=garbage", "application/json"],
			["", "text/html;q=0.1;q=0.9", "application/json"],
			["", "text/html;q=0.1234", "application/json"],
			["", "text/html;q=0.9, application/json;q=0.8", "text/html"],
			["", "text/html;q=0, application/json;q=1", "application/json"],
			["", "text/*;q=0.9, application/json;q=0.8", "text/html"],
			["", "text/html;q=0, */*;q=0.8", "application/json"],
			["", "application/json;q=0, */*;q=0.8", "text/html"],
			["", "text/html;q=2, application/json;q=0.8", "application/json"],
			["", "*/*", "application/json"],
			["?format=html", "text/html/extra", "text/html"],
			["?format=json", "text/html;q=1=garbage", "application/json"],
		] as const) {
			const negotiated = await SELF.fetch(
				`https://service.test/owner/measurements${query}`,
				{
					headers: {
						"Cf-Access-Jwt-Assertion": assertion,
						Accept: accept,
					},
				},
			);
			expect(negotiated.status).toBe(200);
			expect(negotiated.headers.get("content-type")).toContain(expectedType);
			// The HTML answer is the console document. The JSON answer is the measurement body.
			expect(negotiated.headers.get("content-security-policy")).toBe(
				expectedType === "text/html" ? APP_POLICY : null,
			);
			const text = await negotiated.text();
			expect(text.startsWith("<!doctype html>")).toBe(
				expectedType === "text/html",
			);
		}
		/** Read the measurement body that the console shows. */
		const readMeasurementBody = async () =>
			(await (
				await SELF.fetch("https://service.test/owner/api/v1/measurements", {
					headers: { "Cf-Access-Jwt-Assertion": assertion },
				})
			).json()) as {
				coverage: string;
				observed_from: number | null;
				requests: {
					status: string;
					stale: boolean;
					observed_from: number | null;
					clients: {
						client_id: string;
						poll_cadence_incomplete: boolean;
						minimum_poll_interval_ms: number | null;
					}[];
				};
				feed_latency: {
					status: string;
					stale: boolean;
					sample_count: number;
					total_sample_count: number;
				};
				storage: {
					database_bytes: { status: string; value?: number };
					referenced_blob_bytes: { status: string; reason?: string };
				};
				worker_isolate?: { limit: number; deadline_ms: number };
			};
		const emptySummary = await readMeasurementBody();
		expect(emptySummary.requests).toMatchObject({
			status: "unknown",
			observed_from: null,
			clients: [],
		});
		expect(emptySummary.worker_isolate).toMatchObject({
			limit: 12,
			deadline_ms: 60_000,
		});
		expect(emptySummary.feed_latency).toMatchObject({
			status: "unknown",
			stale: true,
			sample_count: 0,
			total_sample_count: 0,
		});
		const observedFrom = 1_700_006_400_100;
		const requestObservedAt = 1_700_006_400_101;
		const firstRetainedSampleAt = 1_700_006_400_102;
		const retainedSampleCount = MEASUREMENT_LIMITS.latencySamples;
		const lastRetainedSampleAt =
			firstRetainedSampleAt + retainedSampleCount - 1;
		await runInDurableObject(stub, (_instance, state) => {
			const aggregate = {
				version: 1,
				day_start: 1_700_006_400_000,
				day_end: 1_700_092_800_000,
				observed_from: observedFrom,
				observed_through: lastRetainedSampleAt,
				request_observed_from: requestObservedAt,
				request_observed_through: requestObservedAt,
				coverage_incomplete: false,
				requests_rest: 1,
				requests_mcp: 0,
				clients: [
					{
						client_id: "device-<script>",
						requests_rest: 1,
						requests_mcp: 0,
						last_feed_request_at: requestObservedAt,
						minimum_poll_interval_ms: null,
						maximum_poll_interval_ms: null,
						poll_cadence_incomplete: true,
					},
				],
				latency_total_samples: retainedSampleCount + 2,
				latency_samples: Array.from(
					{ length: retainedSampleCount },
					(_, index) => ({
						observed_at: firstRetainedSampleAt + index,
						duration_ms: index + 1,
					}),
				),
			};
			state.storage.sql.exec(
				"INSERT INTO meta (key, value) VALUES (?, ?)",
				"service_measurements_v1",
				JSON.stringify(aggregate),
			);
		});
		const summary = await readMeasurementBody();
		expect(summary.coverage).toBe("partial");
		expect(summary.observed_from).toBe(observedFrom);
		expect(summary.requests).toMatchObject({ status: "observed", stale: true });
		expect(summary.feed_latency).toMatchObject({
			status: "observed",
			stale: true,
			sample_count: retainedSampleCount,
			total_sample_count: retainedSampleCount + 2,
		});
		// The id stays raw in JSON. The console shows it as text, never as markup.
		expect(summary.requests.clients).toEqual([
			expect.objectContaining({
				client_id: "device-<script>",
				poll_cadence_incomplete: true,
				minimum_poll_interval_ms: null,
			}),
		]);
		expect(summary.storage.database_bytes.status).toBe("observed");
		// The console links to this URL for the measurement JSON.
		const linkedJson = await SELF.fetch(
			"https://service.test/owner/measurements?format=json",
			{
				headers: {
					"Cf-Access-Jwt-Assertion": assertion,
					Accept: browserAccept,
				},
			},
		);
		expect(linkedJson.headers.get("content-type")).toContain(
			"application/json",
		);
		expect(linkedJson.status).toBe(200);
		const canonicalJson = await SELF.fetch(
			"https://service.test/owner/measurements?format=json",
			{
				headers: {
					"Cf-Access-Jwt-Assertion": assertion,
					Accept: browserAccept,
				},
			},
		);
		expect(canonicalJson.headers.get("content-type")).toContain(
			"application/json",
		);
		expect(await linkedJson.json()).toEqual(await canonicalJson.json());

		await runInDurableObject(stub, (_instance, state) => {
			const aggregate = JSON.parse(
				state.storage.sql
					.exec<{ value: string }>(
						"SELECT value FROM meta WHERE key = ?",
						"service_measurements_v1",
					)
					.one().value,
			) as { coverage_incomplete: boolean };
			aggregate.coverage_incomplete = true;
			state.storage.sql.exec(
				"UPDATE meta SET value = ? WHERE key = ?",
				JSON.stringify(aggregate),
				"service_measurements_v1",
			);
		});
		expect((await readMeasurementBody()).coverage).toBe("unknown");

		await runInDurableObject(stub, (_instance, state) => {
			state.storage.sql.exec("DROP TABLE files");
		});
		expect((await readMeasurementBody()).storage.referenced_blob_bytes).toEqual(
			{ status: "unknown", reason: "storage_error" },
		);

		const wrongOrigin = await SELF.fetch(
			"https://other.test/owner/measurements?format=html",
			{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
		);
		expect(wrongOrigin.status).toBe(404);
		// JSON carries the name as data. Its encoding cannot start markup in a document.
		const unsafe = listed.find((client) => client.client_id === clientId);
		expect(unsafe).toMatchObject({
			name: "<script>unsafe()</script>",
			kind: null,
			grant_count: 1,
			active_grant_count: 0,
			cleanup_pending_count: 1,
		});
		expect(
			listed.find((client) => client.client_id === ungrantedClientId),
		).toMatchObject({ grant_count: 0 });
		// The kind of the current registration wins over the kind of a revoked one.
		expect(
			listed.find((client) => client.client_id === mixedClientId)?.kind,
		).toBe("device");
		expect(listed.map((client) => client.kind)).not.toContain("agent");
		for (const secret of [
			"synthetic-owner",
			"access_token",
			"refresh_token",
			"client_secret",
		])
			expect(body).not.toContain(secret);
		const grantsResponse = await SELF.fetch(
			`https://service.test/owner/api/v1/clients/${encodeURIComponent(clientId)}/grants`,
			{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
		);
		const grantsBody = await grantsResponse.text();
		expect(JSON.parse(grantsBody)).toMatchObject({
			client: { client_id: clientId, kind: null, cleanup_pending_count: 1 },
			grants: [{ grant_id: grantId, revoked: true, cleanup_pending: true }],
		});
		expect(grantsBody).not.toContain("synthetic-owner");
		const mixedGrants = (await (
			await SELF.fetch(
				`https://service.test/owner/api/v1/clients/${encodeURIComponent(mixedClientId)}/grants`,
				{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
			)
		).json()) as { client: { kind: string | null } };
		expect(mixedGrants.client.kind).toBe("device");
		const oversized = await SELF.fetch(
			"https://service.test/owner/api/v1/clients/unused/rename",
			{
				method: "POST",
				headers: {
					"Cf-Access-Jwt-Assertion": assertion,
					"content-type": "application/json",
					origin: "https://service.test",
				},
				body: JSON.stringify({ name: "a".repeat(5_000) }),
			},
		);
		expect(oversized.status).toBe(400);
	});

	afterEach(() => vi.unstubAllGlobals());

	it("lists, starts, streams, and explains when a completed archive is missing", async () => {
		const pair = await generateKeyPair("RS256");
		const jwk = await exportJWK(pair.publicKey);
		vi.stubGlobal(
			"fetch",
			vi.fn(async () =>
				Response.json({
					keys: [{ ...jwk, kid: "owner-console", alg: "RS256", use: "sig" }],
				}),
			),
		);
		const ownerEnv = {
			...env,
			ACCESS_TEAM_DOMAIN: `https://team-${crypto.randomUUID()}.test`,
		};
		const assertion = await new SignJWT({})
			.setProtectedHeader({ alg: "RS256", kid: "owner-console" })
			.setIssuer(ownerEnv.ACCESS_TEAM_DOMAIN)
			.setAudience("synthetic-access-app")
			.setSubject("synthetic-owner")
			.setIssuedAt()
			.setExpirationTime("5m")
			.sign(pair.privateKey);
		const createdAt = "2026-11-07T03:00:00.000Z";
		const epoch = "a".repeat(32);
		const started = vi.fn(async (_owner: string, timestamp: string) => ({
			epoch,
			created_at: timestamp,
			status: "queued" as const,
			size: null,
			failure: null,
		}));
		let archiveAvailable = true;
		const download = vi.fn(async () => {
			if (!archiveAvailable) return null;
			return {
				body: new ReadableStream<Uint8Array>({
					/** Emit the fixed four-byte archive used by the download test. */
					start(controller) {
						controller.enqueue(new Uint8Array([1, 2, 3, 4]));
						controller.close();
					},
				}),
				size: 4,
			};
		});
		const csrfStates = new Map<string, { owner: string; browser: string }>();
		const registry = {
			/** Save one test CSRF state bound to its owner and browser. */
			async storeOwnerCsrf(input: {
				owner_subject: string;
				browser_id: string;
				state: string;
			}) {
				csrfStates.set(input.state, {
					owner: input.owner_subject,
					browser: input.browser_id,
				});
			},
			/** Consume only the exact saved owner, browser, and state tuple. */
			async consumeOwnerCsrf(input: {
				owner_subject: string;
				browser_id: string;
				state: string;
			}) {
				const saved = csrfStates.get(input.state);
				csrfStates.delete(input.state);
				return (
					saved?.owner === input.owner_subject &&
					saved.browser === input.browser_id
				);
			},
		} as unknown as ClientRegistryGateway;
		const handler = createOwnerHandler(
			() => registry,
			undefined,
			() => ({
				/** Return the requested idempotent test operation. */
				start: started,
				/** Return one completed row for owner snapshot rendering. */
				list: async () => [
					{
						epoch,
						created_at: createdAt,
						status: "complete",
						size: 4,
						failure: null,
					},
					{
						epoch,
						created_at: "2026-11-06T03:00:00.000Z",
						status: "failed",
						size: null,
						failure: { kind: "export_source_unavailable" },
					},
				],
				/** Refuse a page read, which this test does not make. */
				listPage: async () => null,
				/** Return the bounded archive stream for the protected download test. */
				download,
			}),
		);
		const ownerFetch = handler.fetch;
		if (!ownerFetch) throw new Error("Owner handler has no fetch entry point");
		const headers = { "Cf-Access-Jwt-Assertion": assertion };
		/** Send one request to the handler with the fake exports. */
		const send = (path: string, init: RequestInit = {}) =>
			ownerFetch(
				new Request(`https://service.test${path}`, {
					...init,
					headers: {
						...headers,
						...(init.headers as Record<string, string> | undefined),
					},
				}) as Request<unknown, IncomingRequestCfProperties>,
				ownerEnv,
				{} as ExecutionContext,
			);
		const page = await send("/owner/api/v1/exports");
		expect(page.status).toBe(200);
		expect(page.headers.get("cache-control")).toBe("no-store");
		const view = (await page.json()) as {
			snapshots: { download_url: string }[];
			failed: { kind: string }[];
		};
		expect(view.failed).toEqual([
			expect.objectContaining({ kind: "export_source_unavailable" }),
		]);
		expect(view.snapshots).toHaveLength(1);
		const downloadUrl = view.snapshots[0]?.download_url;
		expect(downloadUrl).toContain("/owner/exports/");
		const opened = await send("/owner/api/v1/csrf", {
			method: "POST",
			headers: { origin: "https://service.test" },
		});
		const cookie = opened.headers.get("set-cookie")?.split(";", 1)[0];
		const state = ((await opened.json()) as { csrf: string }).csrf;
		if (!cookie || !state) throw new Error("Owner API gave no browser state");
		const form = await send("/owner/api/v1/exports", {
			method: "POST",
			headers: {
				cookie,
				origin: "https://service.test",
				"x-vaultwire-csrf": state,
				"content-type": "application/json",
			},
			body: "{}",
		});
		expect(form.status).toBe(200);
		expect(await form.json()).toMatchObject({ status: "queued" });
		expect(started).toHaveBeenCalledWith(
			"synthetic-owner",
			expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
		);
		const response = await ownerFetch(
			new Request(new URL(downloadUrl ?? "", "https://service.test"), {
				headers,
			}) as Request<unknown, IncomingRequestCfProperties>,
			ownerEnv,
			{} as ExecutionContext,
		);
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("application/zip");
		expect(response.headers.get("content-disposition")).toContain(
			"attachment;",
		);
		expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual([
			1, 2, 3, 4,
		]);
		expect(download).toHaveBeenCalledWith("synthetic-owner", epoch, createdAt);

		archiveAvailable = false;
		const unavailable = await ownerFetch(
			new Request(new URL(downloadUrl ?? "", "https://service.test"), {
				headers,
			}) as Request<unknown, IncomingRequestCfProperties>,
			ownerEnv,
			{} as ExecutionContext,
		);
		expect(unavailable.status).toBe(404);
		expect(await unavailable.text()).toContain(
			"This packed export is no longer available. Return to /owner/exports to create a new export.",
		);
		expect(unavailable.headers.get("cache-control")).toBe("no-store");
	});

	it("rejects state changes from a different origin before the owner check", async () => {
		const response = await SELF.fetch(
			"https://service.test/owner/api/v1/clients/fake/revoke",
			{
				method: "POST",
				headers: {
					origin: "https://attacker.test",
					"content-type": "application/json",
				},
				body: "{}",
			},
		);
		expect(response.status).toBe(403);
	});

	it("has no form route: a retired form POST changes nothing", async () => {
		for (const path of [
			"/owner/clients/fake/rename",
			"/owner/clients/fake/revoke",
			"/owner/clients/fake/remove",
			"/owner/exports",
			"/owner/blob-gc",
		]) {
			const response = await SELF.fetch(`https://service.test${path}`, {
				method: "POST",
				headers: {
					origin: "https://service.test",
					"content-type": "application/x-www-form-urlencoded",
				},
				body: "csrf=fake",
			});
			expect(response.status, path).toBe(404);
			await response.body?.cancel();
		}
	});
});
