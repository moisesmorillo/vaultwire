/**
 * HTTP routes of the memory resource `<SERVICE_ORIGIN>/memory`. Only the memory resource
 * server reaches this router, after token validation for that resource. It never calls a vault
 * route or tool, and vault routes never call it.
 * @packageDocumentation
 */
import {
	createMcpHandler,
	isLegacyRequest,
	WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import {
	MEMORY_FEATURE_IMPORT_COUNT,
	MEMORY_FEATURE_IMPORT_STAGING,
	MEMORY_FEATURE_WORK_RECALL,
	MEMORY_FEATURES_HEADER,
	type MemoryAuthorizationContext,
	MemoryCaptureRequestSchema,
	type MemoryErrorCode,
	MemoryHandshakeRequestSchema,
	MemoryImportStageRequestSchema,
	MemoryRecallRequestSchema,
} from "@vaultwire/protocol";
import {
	type MemoryVaultGateway,
	memoryFailureReply,
} from "@worker/application/memory";
import type { Env } from "@worker/env";
import { createMemoryMcpServer } from "@worker/transport/memory-mcp";
import { Hono } from "hono";

/** Largest JSON body, in bytes, that a memory route reads. A handshake needs far less. */
const MEMORY_JSON_BODY_LIMIT = 4_096;

/**
 * Largest capture body, in bytes. The candidate alone can hold 4 KiB, and the envelope adds the
 * session, key, turn, attestation and recalled IDs.
 */
const MEMORY_CAPTURE_BODY_LIMIT = 16_384;

/** Most JSON bytes for one staged item and its envelope. */
const MEMORY_IMPORT_BODY_LIMIT = 8192;

/** Largest JSON-RPC body, in bytes, that the memory MCP endpoint reads. */
const MEMORY_MCP_BODY_LIMIT = 16_384;

/** Request fields whose failure is a candidate refusal (`422`), not a malformed request. */
const CANDIDATE_FIELDS = new Set<PropertyKey>(["candidate", "attestation"]);

/** Plain `401` for a request that reaches the router without a verified memory context. */
function unauthorized(): Response {
	return new Response("Unauthorized", {
		status: 401,
		headers: { "cache-control": "no-store" },
	});
}

/** Return one memory reply as `no-store` JSON with its status. */
function memoryJson(reply: { status: number; body: unknown }): Response {
	return Response.json(reply.body, {
		status: reply.status,
		headers: { "cache-control": "no-store" },
	});
}

/** Return one memory refusal as `no-store` JSON with its fixed status and message. */
function memoryFailure(code: MemoryErrorCode): Response {
	return memoryJson(memoryFailureReply(code));
}

/**
 * Read one JSON body of at most `limit` bytes ({@link MEMORY_JSON_BODY_LIMIT} by default). Returns `undefined` for a
 * wrong content type, an oversized or unreadable body, or invalid JSON. Stops reading at the
 * limit, so a large body never fills memory.
 */
async function readBoundedJson(
	request: Request,
	limit = MEMORY_JSON_BODY_LIMIT,
): Promise<unknown> {
	const type = (request.headers.get("content-type") ?? "")
		.split(";", 1)[0]
		?.trim()
		.toLowerCase();
	if (type !== "application/json") return undefined;
	const declared = request.headers.get("content-length");
	if (
		declared !== null &&
		(!/^\d+$/.test(declared) || Number(declared) > limit)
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
			if (length > limit) {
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
 * Serve one parsed JSON-RPC message of the memory MCP endpoint without session state. A
 * 2025-era message gets a fresh server on a stateless transport that answers with JSON, as the
 * vault MCP endpoint does. A 2026-07-28 message goes through the SDK handler, which rejects
 * legacy traffic. The server closes after the answer.
 */
async function serveMemoryMcp(
	request: Request,
	message: unknown,
	createServer: () => ReturnType<typeof createMemoryMcpServer>,
): Promise<Response> {
	if (!(await isLegacyRequest(request, message)))
		return createMcpHandler(createServer, { legacy: "reject" }).fetch(request, {
			parsedBody: message,
		});
	const server = createServer();
	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: undefined,
		enableJsonResponse: true,
	});
	await server.connect(transport);
	try {
		return await transport.handleRequest(request, { parsedBody: message });
	} finally {
		await server.close();
	}
}

/**
 * Build the memory router.
 *
 * - `POST /memory/v1/handshake`: checks grant, enrollment, project and pinned remote in the
 *   Vault and returns `{epoch, project_id, scope_label}`.
 * - `POST /memory/v1/capture`: one capture of the trusted adapter, at most 16 KiB of JSON. A
 *   revoked grant gets `401` and a token without `memory:capture` gets `403` before the body is
 *   read. The Vault checks the rest of the authority again in its transaction. A
 *   malformed envelope gets `400 invalid_request`, and a failing candidate or attestation gets
 *   `422 invalid_candidate`. The Vault runs every other check in one transaction. A failed
 *   write returns a plain `500`, so the adapter reports the operation as uncertain.
 * - `GET /memory/v1/import`: count unexpired items in the adapter project without a write.
 * - `POST /memory/v1/import`: stage one adapter item without a note or receipt. The envelope limit is 8 KiB.
 * - `POST /memory/v1/recall`: one recall of the adapter or a recall client, at most 4 KiB of
 *   JSON. A revoked grant gets `401` before every other refusal. A token without
 *   `memory:recall` gets `403` before the body is read, and a malformed request gets
 *   `400 invalid_request`. A valid request makes one Vault call, because the recall checks the
 *   revocation first, in its own transaction. The Vault then checks the rest of the authority,
 *   the owner switch and the admission, and runs the search. A thrown error returns a
 *   plain `500`, and the host continues without context. Each reply names the optional request
 *   features in `MEMORY_FEATURES_HEADER`, because the strict request schema of an older Worker
 *   refuses a new field.
 * - `POST /memory/mcp`: the model-facing endpoint, a stateless MCP server with the one tool
 *   `memory_recall`. A token with `memory:capture` or `memory:import` gets
 *   `403 forbidden_scope`, so a model connection never holds capture. A body over 16 KiB or
 *   not JSON gets `400 invalid_request`.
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
	for (const path of ["/memory/v1/recall", "/memory/v1/import"])
		app.use(path, async (context, next) => {
			await next();
			context.header(
				MEMORY_FEATURES_HEADER,
				`${MEMORY_FEATURE_WORK_RECALL},${MEMORY_FEATURE_IMPORT_STAGING},${MEMORY_FEATURE_IMPORT_COUNT}`,
			);
		});
	app.post("/memory/v1/capture", async (context) => {
		const identity = await resolveIdentity(context.req.raw);
		if (identity === null) return unauthorized();
		const gateway = resolveMemory(context.env, context.req.raw);
		if (await gateway.memoryGrantRevoked(identity))
			return memoryFailure("revoked");
		if (!identity.scopes.includes("memory:capture"))
			return memoryFailure("forbidden_scope");
		const parsed = MemoryCaptureRequestSchema.safeParse(
			await readBoundedJson(context.req.raw, MEMORY_CAPTURE_BODY_LIMIT),
		);
		if (!parsed.success)
			return memoryFailure(
				parsed.error.issues.length > 0 &&
					parsed.error.issues.every((issue) =>
						CANDIDATE_FIELDS.has(issue.path[0] ?? ""),
					)
					? "invalid_candidate"
					: "invalid_request",
			);
		try {
			return memoryJson(await gateway.memoryCapture(identity, parsed.data));
		} catch {
			return new Response("Internal error", {
				status: 500,
				headers: { "cache-control": "no-store" },
			});
		}
	});
	app.on(["GET", "POST"], "/memory/v1/import", async (context) => {
		const identity = await resolveIdentity(context.req.raw);
		if (identity === null) return unauthorized();
		const gateway = resolveMemory(context.env, context.req.raw);
		if (await gateway.memoryGrantRevoked(identity))
			return memoryFailure("revoked");
		if (!identity.scopes.includes("memory:capture"))
			return memoryFailure("forbidden_scope");
		try {
			if (context.req.method !== "POST") {
				if (new URL(context.req.url).search)
					return memoryFailure("invalid_request");
				return memoryJson(await gateway.memoryImportCount(identity));
			}
			const parsed = MemoryImportStageRequestSchema.safeParse(
				await readBoundedJson(context.req.raw, MEMORY_IMPORT_BODY_LIMIT),
			);
			if (!parsed.success)
				return memoryFailure(
					parsed.error.issues.every(
						(issue) =>
							issue.path[0] === "item" &&
							(issue.path.length > 1 || issue.code !== "invalid_type"),
					)
						? "invalid_candidate"
						: "invalid_request",
				);
			return memoryJson(await gateway.memoryImportStage(identity, parsed.data));
		} catch {
			return new Response("Internal error", {
				status: 500,
				headers: { "cache-control": "no-store" },
			});
		}
	});
	app.post("/memory/v1/recall", async (context) => {
		const identity = await resolveIdentity(context.req.raw);
		if (identity === null) return unauthorized();
		const gateway = resolveMemory(context.env, context.req.raw);
		/** Refusal of a request that does not reach the recall. A revoked grant goes first. */
		const refuse = async (code: MemoryErrorCode) =>
			memoryFailure(
				(await gateway.memoryGrantRevoked(identity)) ? "revoked" : code,
			);
		if (!identity.scopes.includes("memory:recall"))
			return refuse("forbidden_scope");
		const parsed = MemoryRecallRequestSchema.safeParse(
			await readBoundedJson(context.req.raw),
		);
		if (!parsed.success) return refuse("invalid_request");
		try {
			return memoryJson(await gateway.memoryRecall(identity, parsed.data));
		} catch {
			return new Response("Internal error", {
				status: 500,
				headers: { "cache-control": "no-store" },
			});
		}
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
		const message = await readBoundedJson(
			context.req.raw,
			MEMORY_MCP_BODY_LIMIT,
		);
		if (message === undefined) return memoryFailure("invalid_request");
		const gateway = resolveMemory(context.env, context.req.raw);
		const response = await serveMemoryMcp(context.req.raw, message, () =>
			createMemoryMcpServer(identity, gateway),
		);
		const headers = new Headers(response.headers);
		headers.set("cache-control", "no-store");
		return new Response(response.body, { status: response.status, headers });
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
