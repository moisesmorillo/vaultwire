import { env } from "cloudflare:test";
import {
	MEASUREMENT_HISTORY_LIMITS,
	MeasurementHistoryResponseSchema,
	OwnerApiErrorSchema,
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
import { apiGet, openApiSession } from "@worker/test-fixtures/owner-api";
import { createOwnerHandler } from "@worker/transport/owner";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** Milliseconds of one history hour. */
const HOUR = MEASUREMENT_HISTORY_LIMITS.hourMs;
/** Path of the history route. */
const ROUTE = "/owner/api/v1/measurements/history";

/** Start of the UTC hour of a Unix millisecond time. */
function hourOf(at: number): number {
	return at - (at % HOUR);
}

/** Parse an error body and return its code. */
async function errorCode(response: Response): Promise<string> {
	return OwnerApiErrorSchema.parse(await response.json()).code;
}

/** Expect the headers that each owner API answer has. */
function expectApiHeaders(response: Response): void {
	expect(response.headers.get("cache-control")).toBe("no-store");
	expect(response.headers.get("content-type")).toBe(
		"application/json; charset=utf-8",
	);
	expect(response.headers.get("x-content-type-options")).toBe("nosniff");
	expect(response.headers.get("set-cookie")).toBeNull();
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

/** Build an owner handler whose measurement gateway is `gateway`. */
function handlerWith(gateway: Record<string, unknown>) {
	return createOwnerHandler(
		() => ({}) as unknown as ClientRegistryGateway,
		() =>
			gateway as unknown as ReturnType<
				NonNullable<Parameters<typeof createOwnerHandler>[1]>
			>,
	);
}

describe("owner console API for the measurement history", () => {
	it("gives the observed hours of a range with the headers of the daily read", async () => {
		const bindings = memoryEnv(env, false);
		const session = await openApiSession(bindings);
		const current = hourOf(Date.now());
		const vault = vaultOf(bindings);
		await vault.recordMeasurementRequest({
			client_id: "device-1",
			protocol: "rest",
			feed_request: true,
			observed_at: current,
		});
		await vault.recordFeedPreparation({
			client_id: "device-1",
			observed_at: current,
			duration_ms: 8,
		});
		const query = `from=${current - 2 * HOUR}&to=${current + HOUR}`;
		const response = await apiGet(
			session,
			`/measurements/history?${query}&clients=1`,
		);
		expect(response.status).toBe(200);
		expectApiHeaders(response);
		const body = MeasurementHistoryResponseSchema.parse(await response.json());
		expect(body).toMatchObject({
			from: current - 2 * HOUR,
			to: current + HOUR,
			hour_ms: HOUR,
			retention_hours: 720,
			client_limit: 32,
			client_range_hours: 168,
		});
		// The two idle hours of the range are absent. They are not zero rows.
		expect(body.hours).toHaveLength(1);
		expect(body.hours[0]).toMatchObject({
			hour_start: current,
			status: "observed",
			requests_rest: 1,
			requests_mcp: 0,
			feed_latency: { sample_count: 1, max: 8, p95_upper_bound: 8 },
			clients: [{ client_id: "device-1", requests_rest: 1, requests_mcp: 0 }],
			other_clients: { requests_rest: 0, requests_mcp: 0 },
		});
		const plain = await apiGet(session, `/measurements/history?${query}`);
		const plainBody = MeasurementHistoryResponseSchema.parse(
			await plain.json(),
		);
		expect(plainBody.hours[0]).not.toHaveProperty("clients");
		expect(plainBody.hours[0]).not.toHaveProperty("other_clients");
		// The daily read does not change.
		const daily = await apiGet(session, "/measurements");
		expect(daily.status).toBe(200);
	});

	it("refuses a read without a verified owner and on another host", async () => {
		const bindings = memoryEnv(env, false);
		const current = hourOf(Date.now());
		const path = `${ROUTE}?from=${current}&to=${current + HOUR}`;
		const anonymous = await call(bindings, path);
		expect(anonymous.status).toBe(401);
		expectApiHeaders(anonymous);
		expect(await errorCode(anonymous)).toBe("unauthorized");
		const forged = await call(bindings, path, {
			headers: { "Cf-Access-Jwt-Assertion": "forged" },
		});
		expect(forged.status).toBe(401);
		const readMeasurementHistory = vi.fn(async () => null);
		const otherHost = await direct(
			handlerWith({ readMeasurementHistory }),
			path,
			{ headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() } },
			{ ...env, SERVICE_ORIGIN: "https://other.test" },
		);
		expect(otherHost.status).toBe(404);
		expect(readMeasurementHistory).not.toHaveBeenCalled();
	});

	it("refuses an invalid range before the Vault read", async () => {
		const assertion = await ownerAssertion();
		const readMeasurementHistory = vi.fn(async () => null);
		const handler = handlerWith({ readMeasurementHistory });
		const current = hourOf(Date.now());
		for (const query of [
			"",
			`from=${current}`,
			`from=${current}&to=${current}`,
			`from=${current + HOUR}&to=${current}`,
			`from=${current + 1}&to=${current + HOUR}`,
			`from=${current}&to=${current + HOUR + 1}`,
			`from=${current - 721 * HOUR}&to=${current}`,
			`from=${current - 169 * HOUR}&to=${current}&clients=1`,
			`from=${current}&from=${current}&to=${current + HOUR}`,
			`from=${current}&to=${current + HOUR}&clients=yes`,
			`from=${current}&to=${current + HOUR}&limit=1`,
			`from=-${HOUR}&to=${HOUR}`,
		]) {
			const response = await direct(handler, `${ROUTE}?${query}`, {
				headers: { "Cf-Access-Jwt-Assertion": assertion },
			});
			expect(response.status, query).toBe(400);
			expectApiHeaders(response);
			expect(await errorCode(response)).toBe("invalid_form");
		}
		expect(readMeasurementHistory).not.toHaveBeenCalled();
	});

	it("accepts the longest range and passes the verified subject to the Vault", async () => {
		const assertion = await ownerAssertion();
		const current = hourOf(Date.now());
		const readMeasurementHistory = vi.fn(async () => null);
		const response = await direct(
			handlerWith({ readMeasurementHistory }),
			`${ROUTE}?from=${current - 720 * HOUR}&to=${current}&clients=0`,
			{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
		);
		expect(readMeasurementHistory).toHaveBeenCalledWith("synthetic-owner", {
			from: current - 720 * HOUR,
			to: current,
			include_clients: false,
		});
		await direct(
			handlerWith({ readMeasurementHistory }),
			`${ROUTE}?from=${current - 168 * HOUR}&to=${current}&clients=1`,
			{ headers: { "Cf-Access-Jwt-Assertion": assertion } },
		);
		expect(readMeasurementHistory).toHaveBeenLastCalledWith("synthetic-owner", {
			from: current - 168 * HOUR,
			to: current,
			include_clients: true,
		});
		// The Vault refused the subject: `null`.
		expect(response.status).toBe(403);
		expectApiHeaders(response);
		expect(await errorCode(response)).toBe("forbidden");
	});

	it("answers 503 without the gateway, when it fails and for an unknown answer shape", async () => {
		const assertion = await ownerAssertion();
		const current = hourOf(Date.now());
		const path = `${ROUTE}?from=${current}&to=${current + HOUR}`;
		const init = { headers: { "Cf-Access-Jwt-Assertion": assertion } };
		for (const gateway of [
			{},
			{
				readMeasurementHistory: async () => {
					throw new Error("synthetic failure");
				},
			},
			{ readMeasurementHistory: async () => ({ hours: "synthetic" }) },
		]) {
			const response = await direct(handlerWith(gateway), path, init);
			expect(response.status).toBe(503);
			expectApiHeaders(response);
			expect(await errorCode(response)).toBe("unavailable");
		}
		const withoutResolver = await direct(
			createOwnerHandler(() => ({}) as unknown as ClientRegistryGateway),
			path,
			init,
		);
		expect(withoutResolver.status).toBe(503);
	});
});
