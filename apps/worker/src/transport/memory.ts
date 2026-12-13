/**
 * HTTP routes of the memory resource `<SERVICE_ORIGIN>/memory`. Only the memory resource
 * server reaches this router, after token validation for that resource. It never calls a vault
 * route or tool, and vault routes never call it.
 * @packageDocumentation
 */
import {
	type MemoryAuthorizationContext,
	type MemoryError,
	type MemoryErrorCode,
	MemoryHandshakeRequestSchema,
} from "@vaultwire/protocol";
import type { MemoryVaultGateway } from "@worker/application/memory";
import type { Env } from "@worker/env";
import { Hono } from "hono";

/** Largest JSON body, in bytes, that a memory route reads. A handshake needs far less. */
const MEMORY_JSON_BODY_LIMIT = 4_096;

/** HTTP status and fixed safe message of each memory refusal. Messages carry no detail. */
const FAILURES: Readonly<
	Partial<Record<MemoryErrorCode, { status: number; message: string }>>
> = {
	revoked: { status: 401, message: "The grant is revoked." },
	unbound: { status: 403, message: "No active memory binding." },
	binding_mismatch: {
		status: 403,
		message: "The repository does not match the binding.",
	},
	forbidden_scope: {
		status: 403,
		message: "The grant does not allow this operation.",
	},
	grant_disabled: {
		status: 403,
		message: "The owner turned this memory operation off for the grant.",
	},
	invalid_request: { status: 400, message: "Invalid request." },
	remote_invalid: { status: 422, message: "The remote is not supported." },
	not_implemented: {
		status: 501,
		message: "This memory operation is not available yet.",
	},
};

/** Plain `401` for a request that reaches the router without a verified memory context. */
function unauthorized(): Response {
	return new Response("Unauthorized", {
		status: 401,
		headers: { "cache-control": "no-store" },
	});
}

/** Return one memory refusal as `no-store` JSON with its fixed status and message. */
function memoryFailure(code: MemoryErrorCode): Response {
	const failure = FAILURES[code] ?? { status: 500, message: "Internal error." };
	const body: MemoryError = { error: code, message: failure.message };
	return Response.json(body, {
		status: failure.status,
		headers: { "cache-control": "no-store" },
	});
}

/**
 * Read one JSON body of at most {@link MEMORY_JSON_BODY_LIMIT} bytes. Returns `undefined` for a
 * wrong content type, an oversized or unreadable body, or invalid JSON. Stops reading at the
 * limit, so a large body never fills memory.
 */
async function readBoundedJson(request: Request): Promise<unknown> {
	const type = (request.headers.get("content-type") ?? "")
		.split(";", 1)[0]
		?.trim()
		.toLowerCase();
	if (type !== "application/json") return undefined;
	const declared = request.headers.get("content-length");
	if (
		declared !== null &&
		(!/^\d+$/.test(declared) || Number(declared) > MEMORY_JSON_BODY_LIMIT)
	)
		return undefined;
	const reader = request.body?.getReader();
	if (!reader) return undefined;
	const chunks: Uint8Array[] = [];
	let length = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			length += value.byteLength;
			if (length > MEMORY_JSON_BODY_LIMIT) {
				await reader.cancel();
				return undefined;
			}
			chunks.push(value);
		}
		const bytes = new Uint8Array(length);
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.byteLength;
		}
		return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
	} catch {
		return undefined;
	} finally {
		reader.releaseLock();
	}
}

/**
 * Build the memory router.
 *
 * - `POST /memory/v1/handshake`: checks grant, enrollment, project and pinned remote in the
 *   Vault and returns `{epoch, project_id, scope_label}`.
 * - `POST /memory/mcp`: the model-facing endpoint. A token with `memory:capture` or
 *   `memory:import` gets `403 forbidden_scope`, so a model connection never holds capture.
 *   A recall token gets `501 not_implemented` until `memory_recall` exists (OAB-76.4).
 * - Every other memory path returns `404`.
 *
 * @param resolveIdentity - Reads the provider-verified memory context, or `null`.
 * @param resolveMemory - Selects the Vault memory operations for the request.
 */
export function createMemoryWorker(
	resolveIdentity: (
		request: Request,
	) => Promise<MemoryAuthorizationContext | null>,
	resolveMemory: (env: Env, request: Request) => MemoryVaultGateway,
): Hono<{ Bindings: Env }> {
	const app = new Hono<{ Bindings: Env }>();
	app.post("/memory/v1/handshake", async (context) => {
		const identity = await resolveIdentity(context.req.raw);
		if (identity === null) return unauthorized();
		const parsed = MemoryHandshakeRequestSchema.safeParse(
			await readBoundedJson(context.req.raw),
		);
		if (!parsed.success) return memoryFailure("invalid_request");
		const outcome = await resolveMemory(
			context.env,
			context.req.raw,
		).memoryHandshake(identity, parsed.data);
		if (!outcome.ok) return memoryFailure(outcome.code);
		return Response.json(outcome.result, {
			headers: { "cache-control": "no-store" },
		});
	});
	app.all("/memory/mcp", async (context) => {
		if (context.req.method !== "POST")
			return new Response(null, { status: 405, headers: { allow: "POST" } });
		const identity = await resolveIdentity(context.req.raw);
		if (identity === null) return unauthorized();
		if (
			await resolveMemory(context.env, context.req.raw).memoryGrantRevoked(
				identity,
			)
		)
			return memoryFailure("revoked");
		if (
			identity.scopes.includes("memory:capture") ||
			identity.scopes.includes("memory:import") ||
			!identity.scopes.includes("memory:recall")
		)
			return memoryFailure("forbidden_scope");
		await context.req.raw.body?.cancel();
		return memoryFailure("not_implemented");
	});
	app.all(
		"*",
		() =>
			new Response("Not found", {
				status: 404,
				headers: { "cache-control": "no-store" },
			}),
	);
	return app;
}
