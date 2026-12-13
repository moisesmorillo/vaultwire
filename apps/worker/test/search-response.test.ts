import type {
	AdmissionCompletion,
	AdmissionResult,
	AuthorizationContext,
	SearchRequest,
	SearchResponse,
} from "@vaultwire/protocol";
import type { SearchVaultGateway } from "@worker/application/search";
import type { Env } from "@worker/env";
import { acquireTestReadSlot as tryAcquireReadSlot } from "@worker/test-fixtures/read-slot";
import {
	encodeJsonChunks,
	jsonReadSource,
	ownedReadResponse,
} from "@worker/transport/read-response";
import { createSearchRouter } from "@worker/transport/search";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

/** Hold an operation until the test releases its completion barrier. */
function barrier<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((yes) => {
		resolve = yes;
	});
	return { promise, resolve };
}

/** Verify search output retains shared response ownership through EOF. */
describe("search response ownership", () => {
	it("releases search capacity before bounded preparation settlement", async () => {
		const settling = barrier<void>();
		const cleanup = barrier<void>();
		const finished: AdmissionCompletion[] = [];
		const gateway: SearchVaultGateway = {
			authorize: async (): Promise<AdmissionResult> => ({
				ok: true,
				ticket: { id: "1".repeat(32), expires_at: 60_000 },
			}),
			search: async (
				_identity: AuthorizationContext,
				_query: SearchRequest,
			): Promise<SearchResponse> => ({
				ok: false,
				failure: { kind: "revoked" },
			}),
			finishAdmission: async (_identity, _ticket, completion) => {
				finished.push(completion);
				settling.resolve();
				await cleanup.promise;
				return { ok: true };
			},
		};
		const worker = new Hono<{ Bindings: Env }>().route(
			"/",
			createSearchRouter(
				async () => ({
					client_id: "search",
					grant_id: "grant",
					scopes: ["vault:read"],
				}),
				() => gateway,
			),
		);
		const held = Array.from({ length: 3 }, () => tryAcquireReadSlot());
		const pending = worker.fetch(
			new Request("https://search.invalid/search?q=abc"),
			{} as Env,
		);
		let available: (() => void) | undefined;
		try {
			await settling.promise;
			available = tryAcquireReadSlot();
			const response = await Promise.race([
				pending,
				new Promise<undefined>((resolve) =>
					setTimeout(() => resolve(undefined), 6_500),
				),
			]);
			expect(available).toBeTypeOf("function");
			expect(response?.status).toBe(500);
			if (response)
				expect(await response.json()).toMatchObject({
					error: "internal_error",
				});
			expect(finished).toEqual(["settled"]);
		} finally {
			cleanup.resolve();
			available?.();
			for (const release of held) release?.();
		}
		await pending;
	}, 10_000);
	it("keeps invalid_request after abort during completed search preparation", async () => {
		const started = barrier<void>();
		const result = barrier<SearchResponse>();
		const finished: AdmissionCompletion[] = [];
		const gateway: SearchVaultGateway = {
			authorize: async (): Promise<AdmissionResult> => ({
				ok: true,
				ticket: { id: "1".repeat(32), expires_at: 60_000 },
			}),
			search: async () => {
				started.resolve();
				return result.promise;
			},
			finishAdmission: async (_identity, _ticket, completion) => {
				finished.push(completion);
				return { ok: true };
			},
		};
		const worker = new Hono<{ Bindings: Env }>().route(
			"/",
			createSearchRouter(
				async () => ({
					client_id: "search",
					grant_id: "grant",
					scopes: ["vault:read"],
				}),
				() => gateway,
			),
		);
		const abort = new AbortController();
		const pending = worker.fetch(
			new Request("https://search.invalid/search?q=abc", {
				signal: abort.signal,
			}),
			{} as Env,
		);
		await started.promise;
		abort.abort();
		result.resolve({
			ok: true,
			body: {
				epoch: "a".repeat(32),
				results: [],
				indexed_files: 0,
				unindexed_large_files: 0,
			},
		});
		const response = await pending;
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "invalid_request" });
		expect(finished).toEqual(["settled"]);
	});
	it("refuses a /v1 result that carries matched_query and settles its admission", async () => {
		const finished: AdmissionCompletion[] = [];
		const requests: unknown[] = [];
		const epoch = "a".repeat(32);
		const gateway: SearchVaultGateway = {
			authorize: async (): Promise<AdmissionResult> => ({
				ok: true,
				ticket: { id: "1".repeat(32), expires_at: 60_000 },
			}),
			search: async (_identity, request) => {
				requests.push(request);
				return {
					ok: true,
					body: {
						epoch,
						results: [
							{
								path: "Notes/a.md",
								etag: `"${epoch}.1"`,
								snippet: "abc",
								score: -1,
								matched_query: "abc",
							},
						],
						indexed_files: 1,
						unindexed_large_files: 0,
					},
				};
			},
			finishAdmission: async (_identity, _ticket, completion) => {
				finished.push(completion);
				return { ok: true };
			},
		};
		const worker = new Hono<{ Bindings: Env }>().route(
			"/",
			createSearchRouter(
				async () => ({
					client_id: "search",
					grant_id: "grant",
					scopes: ["vault:read"],
				}),
				() => gateway,
			),
		);
		const response = await worker.fetch(
			new Request("https://search.invalid/search?q=abc"),
			{} as Env,
		);
		expect(response.status).toBe(500);
		expect(await response.json()).toMatchObject({ error: "internal_error" });
		expect(requests).toEqual([{ query: "abc", limit: 20 }]);
		expect(finished).toEqual(["settled"]);
		const available = tryAcquireReadSlot();
		expect(available).toBeTypeOf("function");
		available?.();
	});
	it("keeps the slot after the data chunk until the consumer requests EOF", async () => {
		const release = vi.fn();
		const finish = vi.fn(async () => ({ ok: true as const }));
		const response = ownedReadResponse(
			jsonReadSource(encodeJsonChunks({ results: [] })),
			{ finish },
			release,
		);
		const reader = response.body?.getReader();
		expect(reader).toBeDefined();
		let json = "";
		while (!json.endsWith("}")) {
			const data = await reader?.read();
			expect(data?.done).toBe(false);
			json += new TextDecoder().decode(data?.value);
		}
		expect(json).toBe('{"results":[]}');
		expect(release).not.toHaveBeenCalled();
		await reader?.read();
		expect(finish).toHaveBeenCalledWith("settled");
		expect(release).toHaveBeenCalledTimes(1);
	});
});
