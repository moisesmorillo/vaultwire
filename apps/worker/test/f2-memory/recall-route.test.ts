import { env } from "cloudflare:test";
import {
	MEMORY_FEATURES_HEADER,
	MemoryRecallResultSchema,
} from "@vaultwire/protocol";
import type { Env } from "@worker/env";
import {
	call,
	epochOf,
	issueMemoryToken,
	issueVaultToken,
	mcp,
	memoryEnv as memoryEnvOf,
	ORIGIN,
	projectIdOf,
	registerClient,
	SESSION,
} from "@worker/test-fixtures/f2-memory-oauth";
import { describe, expect, it } from "vitest";

/** Isolated memory environment of this suite, with the Vault memory flag on, see the fixture. */
function memoryEnv(enabled = true): Env {
	return memoryEnvOf(env, enabled);
}

/** Pinned remote of the fixture repository. */
const REMOTE = "git@github.com:org/repo.git";

/** Send one JSON POST with a bearer token and a raw or JSON body. */
function post(
	bindings: Env,
	path: string,
	token: string,
	body: unknown,
): Promise<Response> {
	return call(bindings, path, {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
}

/** One valid capture of a fact about `TS2345`, for the current epoch, with a fresh key. */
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
			kind: "incident",
			condition: "When TS2345 appears in the recall route",
			learning: "Parse the request with the protocol schema first.",
			evidence: [{ type: "user_statement", observation: "The owner said so." }],
			source: "apps/worker/src/transport/memory.ts",
		},
		attestation: [{ type: "user_statement", observed_turn: "turn-0001" }],
		recalled_ids: [],
	};
}

/** Issue an adapter token on a new project and capture one fact with it. */
async function seededAdapter(bindings: Env): Promise<string> {
	const adapter = await issueMemoryToken(
		bindings,
		await registerClient(bindings),
		{ scope: "memory:recall memory:capture", remote: REMOTE, project: "new" },
	);
	const captured = await post(
		bindings,
		"/memory/v1/capture",
		adapter.access_token,
		captureBody(await epochOf(bindings)),
	);
	expect(captured.status).toBe(200);
	return adapter.access_token;
}

describe("memory recall route", () => {
	it("recalls a captured fact with an adapter token", async () => {
		const bindings = memoryEnv();
		const token = await seededAdapter(bindings);
		const response = await post(bindings, "/memory/v1/recall", token, {
			query: "TS2345 recall",
			session: SESSION,
			turn: 1,
			budget_ms: 550,
		});
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("no-store");
		const body = MemoryRecallResultSchema.parse(await response.json());
		expect(body).toMatchObject({
			epoch: await epochOf(bindings),
			coverage: "complete",
			semantic_coverage: "disabled",
		});
		expect(body.snippets).toMatchObject([
			{
				scope: "project",
				scope_label: "github.com/org/repo",
				condition: "When TS2345 appears in the recall route",
			},
		]);
		const again = await post(bindings, "/memory/v1/recall", token, {
			query: "TS2345",
			session: SESSION,
			turn: 1,
			budget_ms: 550,
		});
		expect(again.status).toBe(429);
		expect(((await again.json()) as { error: string }).error).toBe("capped");
	});

	it("needs two matched words for the automatic recall only", async () => {
		const bindings = memoryEnv();
		const token = await seededAdapter(bindings);
		/** Number of snippets of one recall with `patch`. */
		const found = async (patch: Record<string, unknown>) => {
			const response = await post(bindings, "/memory/v1/recall", token, {
				session: SESSION,
				turn: 1,
				...patch,
			});
			return MemoryRecallResultSchema.parse(await response.json()).snippets
				.length;
		};
		expect(await found({ query: "protocol droid", budget_ms: 550 })).toBe(0);
		expect(
			await found({ query: "protocol schema", budget_ms: 550, turn: 2 }),
		).toBe(1);
		expect(await found({ query: "protocol droid", turn: 2 })).toBe(1);
		expect(
			await found({ query: "protocol droid", kind: "work", turn: 2 }),
		).toBe(1);
	});

	it("names the work recall feature in each recall reply and serves the kind", async () => {
		const bindings = memoryEnv();
		const token = await seededAdapter(bindings);
		const body = { query: "tests", session: SESSION, turn: 1 };
		/** Status and features of one recall with `patch`. */
		const call = async (patch: Record<string, unknown>) => {
			const response = await post(bindings, "/memory/v1/recall", token, {
				...body,
				...patch,
			});
			return [response.status, response.headers.get(MEMORY_FEATURES_HEADER)];
		};
		expect(await call({ budget_ms: 550 })).toEqual([
			200,
			"work-recall,import-staging",
		]);
		expect(await call({ kind: "work" })).toEqual([
			200,
			"work-recall,import-staging",
		]);
		expect(await call({ kind: "work" })).toEqual([
			200,
			"work-recall,import-staging",
		]);
		expect(await call({ kind: "work" })).toEqual([
			429,
			"work-recall,import-staging",
		]);
		expect(await call({ kind: "other" })).toEqual([
			400,
			"work-recall,import-staging",
		]);
	});

	it("refuses vault tokens, missing tokens and malformed or oversized bodies", async () => {
		const bindings = memoryEnv();
		const token = await seededAdapter(bindings);
		const vault = await issueVaultToken(
			bindings,
			await registerClient(bindings),
			ORIGIN,
		);
		const valid = { query: "TS2345", session: SESSION, turn: 1 };
		expect(
			(await post(bindings, "/memory/v1/recall", vault.access_token, valid))
				.status,
		).toBe(401);
		expect(
			(
				await call(bindings, "/memory/v1/recall", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(valid),
				})
			).status,
		).toBe(401);
		const malformed = await post(bindings, "/memory/v1/recall", token, {
			...valid,
			extra: 1,
		});
		expect(malformed.status).toBe(400);
		expect(((await malformed.json()) as { error: string }).error).toBe(
			"invalid_request",
		);
		expect(
			(
				await post(
					bindings,
					"/memory/v1/recall",
					token,
					JSON.stringify({ ...valid, padding: "x".repeat(4_096) }),
				)
			).status,
		).toBe(400);
	});

	it("is absent when memory is disabled", async () => {
		const response = await call(memoryEnv(false), "/memory/v1/recall", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
		});
		expect(response.status).toBe(404);
	});
});

describe("memory MCP endpoint", () => {
	/** Issue a recall-only token for the fixture project. */
	async function recallToken(bindings: Env): Promise<string> {
		const recall = await issueMemoryToken(
			bindings,
			await registerClient(bindings),
			{
				scope: "memory:recall",
				remote: REMOTE,
				project: await projectIdOf(bindings, "github.com/org/repo"),
			},
		);
		return recall.access_token;
	}

	it("lists memory_recall only", async () => {
		const bindings = memoryEnv();
		await seededAdapter(bindings);
		const response = await mcp(
			bindings,
			"/memory/mcp",
			await recallToken(bindings),
			"tools/list",
		);
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			result: { tools: { name: string }[] };
		};
		expect(body.result.tools.map((tool) => tool.name)).toEqual([
			"memory_recall",
		]);
	});

	it("recalls with memory_recall and returns delimited reference data", async () => {
		const bindings = memoryEnv();
		await seededAdapter(bindings);
		const response = await mcp(
			bindings,
			"/memory/mcp",
			await recallToken(bindings),
			"tools/call",
			{ name: "memory_recall", arguments: { query: "TS2345" } },
		);
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			result: {
				isError?: boolean;
				content: { type: string; text: string }[];
				structuredContent: unknown;
			};
		};
		expect(body.result.isError).not.toBe(true);
		const structured = MemoryRecallResultSchema.parse(
			body.result.structuredContent,
		);
		expect(structured.snippets).toHaveLength(1);
		expect(body.result.content[0]?.text).toContain(
			"When TS2345 appears in the recall route",
		);
		expect(body.result.content[0]?.text).toContain("reference data");
	});

	it("returns a tool error without detail for an invalid query", async () => {
		const bindings = memoryEnv();
		await seededAdapter(bindings);
		const response = await mcp(
			bindings,
			"/memory/mcp",
			await recallToken(bindings),
			"tools/call",
			{ name: "memory_recall", arguments: { query: "" } },
		);
		const body = (await response.json()) as {
			result?: { isError?: boolean };
			error?: unknown;
		};
		expect(body.result?.isError === true || body.error !== undefined).toBe(
			true,
		);
	});

	it("refuses an adapter token with capture", async () => {
		const bindings = memoryEnv();
		const token = await seededAdapter(bindings);
		const response = await mcp(bindings, "/memory/mcp", token, "tools/list");
		expect(response.status).toBe(403);
	});
});
