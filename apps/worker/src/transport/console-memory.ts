/**
 * HTTP routes of the owner console resource `<SERVICE_ORIGIN>/console` for memory (OAB-76.6).
 * Only the console resource server reaches this router, after token validation for that
 * resource and its `owner:memory` scope. Cloudflare Access protects `/owner/*`, so these
 * bearer routes live outside it. Every response is `no-store` JSON.
 * @packageDocumentation
 */
import {
	MemoryOwnerActionSchema,
	type MemoryOwnerAuthorizationContext,
	type MemoryOwnerError,
	type MemoryOwnerErrorCode,
	MemoryOwnerIssuesSchema,
	MemoryOwnerStateSchema,
} from "@vaultwire/protocol";
import {
	applyMemoryOwnerAction,
	type MemoryClientRevocation,
	type MemoryOwnerGateway,
} from "@worker/application/memory-owner";
import type { Env } from "@worker/env";
import { readBoundedJson } from "@worker/transport/bounded-json";
import { Hono } from "hono";

/** Largest JSON body, in bytes, that an owner console route reads. */
const CONSOLE_JSON_BODY_LIMIT = 4_096;

/**
 * Record routes of the published erasure and promotion contracts. The server implements neither, so
 * they answer `501`. The deletion of the owner record pages retires records and keeps the history.
 */
const RECORD_ROUTES = [
	"/console/v1/memory/records/deletions/preview",
	"/console/v1/memory/records/deletions",
	"/console/v1/memory/records/promotions/preview",
	"/console/v1/memory/records/promotions",
] as const;

/** HTTP status and fixed message of each owner console refusal. */
const FAILURES: Readonly<
	Record<
		Exclude<MemoryOwnerErrorCode, "stale_revision">,
		{ status: number; message: string }
	>
> = {
	not_found: {
		status: 404,
		message: "No such project, alias, live grant or open conflict.",
	},
	in_use: {
		status: 409,
		message:
			"The project holds a live grant, an open conflict or memory records. Revoke its clients and resolve its conflicts first.",
	},
	invalid_request: { status: 400, message: "Invalid request." },
	not_implemented: {
		status: 501,
		message: "This owner operation is not available yet.",
	},
	memory_disabled: { status: 404, message: "Memory is off." },
	unavailable: { status: 503, message: "The owner console is unavailable." },
};

/** Headers of every owner console response. */
const NO_STORE = { "cache-control": "no-store" } as const;

/** Return one owner console refusal other than `stale_revision`. */
function failure(
	code: Exclude<MemoryOwnerErrorCode, "stale_revision">,
): Response {
	const { status, message } = FAILURES[code];
	const body: MemoryOwnerError = { error: code, message };
	return Response.json(body, { status, headers: NO_STORE });
}

/** Plain `401` for a request without a verified owner context. */
function unauthorized(): Response {
	return new Response("Unauthorized", { status: 401, headers: NO_STORE });
}

/** Owner console dependencies that the composition root selects per request. */
export interface ConsoleMemoryDependencies {
	/** Reads the provider-verified owner context, or `null`. */
	resolveIdentity(request: Request): MemoryOwnerAuthorizationContext | null;
	/** Owner memory operations of the configured Vault. `null` when memory is off. */
	resolveOwnerMemory(env: Env, request: Request): MemoryOwnerGateway | null;
	/**
	 * Run the provider cleanup of one client that the Vault already revoked for a
	 * `revoke_client` action. A failure leaves the grants with `cleanup_pending`. It does not
	 * change the action result.
	 */
	cleanupRevokedGrants(
		env: Env,
		request: Request,
		revocation: MemoryClientRevocation,
	): Promise<void>;
}

/**
 * Build the owner console memory router.
 *
 * - `GET /console/v1/memory`: owner state with the owner revision.
 * - `GET /console/v1/memory/issues`: open memory issues, newest first, and the semantic budget
 *   use. It has no owner revision, because an issue is not an owner change.
 * - `POST /console/v1/memory/actions`: one owner action at its expected owner revision. `200`
 *   with the new revision, `412 stale_revision` with the current one, `404`, `409 in_use` or
 *   `400 invalid_request`.
 * - `POST` record deletion and promotion routes: `501 not_implemented`. They read no body.
 * - Every other console path: `404`.
 *
 * The owner subject is the configured `OWNER_SUBJECT`. The Vault checks it again.
 */
export function createConsoleMemoryWorker(
	dependencies: ConsoleMemoryDependencies,
): Hono<{ Bindings: Env }> {
	const app = new Hono<{ Bindings: Env }>();
	app.get("/console/v1/memory", async (context) => {
		if (dependencies.resolveIdentity(context.req.raw) === null)
			return unauthorized();
		const owner = context.env.OWNER_SUBJECT;
		const gateway = dependencies.resolveOwnerMemory(
			context.env,
			context.req.raw,
		);
		if (!gateway || !owner) return failure("memory_disabled");
		const state = await gateway.readMemoryOwnerState(owner);
		if (state === null) return unauthorized();
		return Response.json(MemoryOwnerStateSchema.parse(state), {
			headers: NO_STORE,
		});
	});
	app.get("/console/v1/memory/issues", async (context) => {
		if (dependencies.resolveIdentity(context.req.raw) === null)
			return unauthorized();
		const owner = context.env.OWNER_SUBJECT;
		const gateway = dependencies.resolveOwnerMemory(
			context.env,
			context.req.raw,
		);
		if (!gateway || !owner) return failure("memory_disabled");
		const issues = await gateway.readMemoryOwnerIssues(owner);
		if (issues === null) return unauthorized();
		return Response.json(MemoryOwnerIssuesSchema.parse(issues), {
			headers: NO_STORE,
		});
	});
	app.post("/console/v1/memory/actions", async (context) => {
		if (dependencies.resolveIdentity(context.req.raw) === null)
			return unauthorized();
		const owner = context.env.OWNER_SUBJECT;
		const gateway = dependencies.resolveOwnerMemory(
			context.env,
			context.req.raw,
		);
		if (!gateway || !owner) return failure("memory_disabled");
		const action = MemoryOwnerActionSchema.safeParse(
			await readBoundedJson(context.req.raw, CONSOLE_JSON_BODY_LIMIT),
		);
		if (!action.success) return failure("invalid_request");
		try {
			const outcome = await applyMemoryOwnerAction(
				gateway,
				(revocation) =>
					dependencies.cleanupRevokedGrants(
						context.env,
						context.req.raw,
						revocation,
					),
				owner,
				action.data,
			);
			if (outcome.ok)
				return Response.json(
					{ owner_revision: outcome.ownerRevision },
					{ headers: NO_STORE },
				);
			if (outcome.code === "stale_revision") {
				const body: MemoryOwnerError = {
					error: "stale_revision",
					message: "The owner revision changed. Reload the owner state.",
					owner_revision: outcome.ownerRevision,
				};
				return Response.json(body, { status: 412, headers: NO_STORE });
			}
			return failure(outcome.code);
		} catch {
			return failure("unavailable");
		}
	});
	for (const path of RECORD_ROUTES)
		app.post(path, async (context) => {
			if (dependencies.resolveIdentity(context.req.raw) === null)
				return unauthorized();
			await context.req.raw.body?.cancel();
			return failure("not_implemented");
		});
	app.all(
		"*",
		() => new Response("Not found", { status: 404, headers: NO_STORE }),
	);
	return app;
}
