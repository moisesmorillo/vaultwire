import { env, runInDurableObject } from "cloudflare:test";
import type { Env } from "@worker/env";
import {
	approveMemoryConsent,
	call,
	epochOf,
	issueMemoryToken,
	issueVaultToken,
	memoryEnv as memoryEnvOf,
	ORIGIN,
	projectIdOf,
	registerClient,
	SESSION,
	vaultOf,
} from "@worker/test-fixtures/f2-memory-oauth";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.unstubAllGlobals();
});

/** Isolated memory environment of this suite, with the Vault memory flag on, see the fixture. */
function memoryEnv(enabled = true): Env {
	return memoryEnvOf(env, enabled);
}

/** Send one capture with a bearer token and a raw or JSON body. */
async function captureCall(
	bindings: Env,
	token: string,
	body: unknown,
): Promise<Response> {
	return call(bindings, "/memory/v1/capture", {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
}

/** One valid v1 create request for the current epoch, with a fresh UUIDv7 key. */
function captureBody(epoch: unknown): Record<string, unknown> {
	const hex = Date.now().toString(16).padStart(12, "0");
	const random = crypto.randomUUID().slice(-12);
	return {
		session: SESSION,
		epoch,
		key: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7abc-8def-${random}`,
		turn: "turn-0001",
		intent: "create",
		candidate: {
			schema_version: 1,
			kind: "convention",
			condition: "When the capture route runs",
			learning: "It writes one pilot note.",
			evidence: [{ type: "user_statement", observation: "The owner said so." }],
			source: "apps/worker/src/transport/memory.ts",
		},
		attestation: [{ type: "user_statement", observed_turn: "turn-0001" }],
		recalled_ids: [],
	};
}

describe("memory capture route", () => {
	it("captures with an adapter token and replays the receipt", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const adapter = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{ scope: "memory:recall memory:capture", remote, project: "new" },
		);
		const body = captureBody(await epochOf(bindings));
		const first = await captureCall(bindings, adapter.access_token, body);
		expect(first.status).toBe(200);
		expect(first.headers.get("cache-control")).toBe("no-store");
		const created = (await first.json()) as { result: string };
		expect(created.result).toBe("created");
		const again = await captureCall(bindings, adapter.access_token, body);
		expect(await again.json()).toEqual(created);
	});

	it("refuses recall and vault tokens, and malformed or oversized bodies", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		const recall = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{ scope: "memory:recall", remote, project: "new" },
		);
		const epoch = await epochOf(bindings);
		const denied = await captureCall(
			bindings,
			recall.access_token,
			captureBody(epoch),
		);
		expect(denied.status).toBe(403);
		expect(((await denied.json()) as { error: string }).error).toBe(
			"forbidden_scope",
		);
		const vault = await issueVaultToken(
			bindings,
			await registerClient(bindings),
			ORIGIN,
		);
		expect(
			(await captureCall(bindings, vault.access_token, captureBody(epoch)))
				.status,
		).toBe(401);
		const adapter = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall memory:capture",
				remote,
				project: await projectIdOf(bindings, "github.com/org/repo"),
			},
		);
		const { session: _session, ...noSession } = captureBody(epoch);
		const malformed = await captureCall(
			bindings,
			adapter.access_token,
			noSession,
		);
		expect(malformed.status).toBe(400);
		const body = captureBody(epoch);
		const badCandidate = await captureCall(bindings, adapter.access_token, {
			...body,
			candidate: { ...(body.candidate as object), extra: "x" },
		});
		expect(badCandidate.status).toBe(422);
		expect(((await badCandidate.json()) as { error: string }).error).toBe(
			"invalid_candidate",
		);
		const oversized = await captureCall(
			bindings,
			adapter.access_token,
			JSON.stringify({ ...body, padding: "x".repeat(16_384) }),
		);
		expect(oversized.status).toBe(400);
	});

	it("is absent when memory is disabled", async () => {
		const response = await call(memoryEnv(false), "/memory/v1/capture", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
		});
		expect(response.status).toBe(404);
	});
});

describe("owner memory reconcile alarm", () => {
	it("requests an alarm within 60 s after a console resume or deletion and never delays an earlier one", async () => {
		const bindings = memoryEnv();
		const remote = "git@github.com:org/repo.git";
		await issueMemoryToken(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote,
			project: "new",
		});
		const vault = vaultOf(bindings);
		const projectId = await projectIdOf(bindings, "github.com/org/repo");
		/** Apply one project state at the current owner revision. */
		const setState = async (state: "active" | "suspended") => {
			const current = await vault.readMemoryOwnerState("synthetic-owner");
			return vault.applyMemoryOwnerAction("synthetic-owner", {
				action: "set_project_state",
				project_id: projectId,
				state,
				expected_owner_revision: current?.owner_revision ?? 0,
			});
		};
		/** Set or read the native alarm of the test Vault. */
		const alarm = (value?: number) =>
			runInDurableObject(vault, async (_instance, state) => {
				if (value !== undefined) await state.storage.setAlarm(value);
				return state.storage.getAlarm();
			});
		expect((await setState("suspended")).ok).toBe(true);
		await alarm(Date.now() + 3_600_000);
		expect((await setState("active")).ok).toBe(true);
		const resumed = (await alarm()) ?? Number.POSITIVE_INFINITY;
		expect(resumed).toBeLessThanOrEqual(Date.now() + 60_000);
		expect((await setState("suspended")).ok).toBe(true);
		const early = Date.now() + 5_000;
		await alarm(early);
		expect((await setState("active")).ok).toBe(true);
		expect(await alarm()).toBe(early);
	});

	it("requests an alarm within 60 s after a console project deletion", async () => {
		const bindings = memoryEnv();
		await approveMemoryConsent(bindings, await registerClient(bindings), {
			scope: "memory:recall",
			remote: "git@github.com:org/repo.git",
			project: "new",
		});
		const vault = vaultOf(bindings);
		const projectId = await projectIdOf(bindings, "github.com/org/repo");
		await runInDurableObject(vault, (_instance, state) =>
			state.storage.setAlarm(Date.now() + 3_600_000),
		);
		const current = await vault.readMemoryOwnerState("synthetic-owner");
		const deleted = await vault.applyMemoryOwnerAction("synthetic-owner", {
			action: "delete_project",
			project_id: projectId,
			expected_owner_revision: current?.owner_revision ?? 0,
		});
		expect(deleted.ok).toBe(true);
		const alarm = await runInDurableObject(vault, (_instance, state) =>
			state.storage.getAlarm(),
		);
		expect(alarm ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(
			Date.now() + 60_000,
		);
	});
});
