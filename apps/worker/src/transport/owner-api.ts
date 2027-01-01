/**
 * Owner console API `/owner/api/v1/*`: JSON routes for the browser application of the owner
 * console. This file holds the guards that every route shares and the routes of clients,
 * measurements, backups and blob collection. `owner-api-memory.ts` holds the memory routes, and
 * `owner-api-preferences.ts` holds the preference routes.
 *
 * Guards of every route: a verified Cloudflare Access owner (`401`) and the canonical service
 * origin (`404`). A change is a `POST` with a JSON object body. It also needs the service origin
 * in the `Origin` header (`403`), and one CSRF state from `POST /csrf` in the
 * `x-vaultwire-csrf` header. A read never writes CSRF state.
 * @packageDocumentation
 */
import {
	BlobGcOperationFailureSchema,
	BlobGcPreviewSchema,
	BlobGcReportConfirmationSchema,
	BlobGcStatusSchema,
	type ExportFailure,
	type ExportListPageRequest,
	ExportListPageSchema,
	type ExportOperationResult,
	ExportOperationResultSchema,
	LEGACY_EXPORT_FAILURE_KINDS,
	ListClientsResultSchema,
	MeasurementResponseSchema,
	OWNER_API_CSRF_HEADER,
	OWNER_API_PREFIX,
	type OwnerActivityDetailRequest,
	OwnerActivityDetailSchema,
	type OwnerActivityPageRequest,
	OwnerActivityPageSchema,
	OwnerActivityQuerySchema,
	OwnerApiBlobGcRequestSchema,
	OwnerApiBlobGcSchema,
	OwnerApiClientChangeRequestSchema,
	OwnerApiClientGrantsSchema,
	OwnerApiCsrfSchema,
	OwnerApiDoneSchema,
	OwnerApiEmptyRequestSchema,
	type OwnerApiErrorCode,
	OwnerApiErrorSchema,
	OwnerApiExportStartedSchema,
	OwnerApiExportsSchema,
	OwnerApiListQuerySchema,
	OwnerApiPageQuerySchema,
	OwnerApiRenameRequestSchema,
	OwnerApiSessionSchema,
	type OwnerClientSchema,
	OwnerExportRequestSchema,
} from "@vaultwire/protocol";
import type {
	ClientRegistryGateway,
	OwnerCleanupExternalCallBudget,
} from "@worker/application/clients";
import {
	clientMovedFrom,
	consumeOwnerCsrf,
	listClientGrants,
	listClients,
	removeClient,
	renameClient,
	revokeClient,
	storeOwnerCsrf,
} from "@worker/application/clients";
import { exportAttention, nextExportSlot } from "@worker/application/export";
import { readSlotCapacitySnapshot } from "@worker/application/read-budget";
import type { Env } from "@worker/env";
import { verifyOwnerAccess } from "@worker/infrastructure/auth/access";
import { createProviderGrantCleanup } from "@worker/infrastructure/auth/oauth";
import {
	isCanonicalOwnerOrigin,
	isSameOrigin,
	isUuid,
	OWNER_BROWSER_COOKIE,
	OWNER_STATE_TTL_MS,
	ownerServiceMetadata,
	readCookie,
} from "@worker/transport/owner-http";
import type { Context, Hono } from "hono";
import type { z } from "zod";

/** Cap provider KV calls and registry RPCs of one revoke request, including its CSRF call. */
const CLEANUP_EXTERNAL_CALL_LIMIT = 48;

/** Largest JSON body of an ordinary change, in bytes. */
const API_BODY_LIMIT = 4_096;

/** Headers of every API response. No response can be stored or read as another type. */
const API_HEADERS = {
	"content-type": "application/json; charset=utf-8",
	"cache-control": "no-store",
	"x-content-type-options": "nosniff",
} as const;

/**
 * Cache rule of an answer that holds note paths or note text. `no-transform` stops an edge
 * feature that rewrites a body, for example an e-mail address in a note.
 */
const NOTE_ANSWER = { "cache-control": "no-store, no-transform" } as const;

/** A feed sequence in a URL path: a positive whole number without a sign or a leading zero. */
const SEQ_PATTERN = /^[1-9]\d{0,15}$/;

/** Hono context of an owner route. */
export type OwnerApiContext = Context<{ Bindings: Env }>;

/**
 * Reads a parameter that the path of the matched route declares. The shared handler type does not
 * hold the path, so the type of the router says that the value can be absent. Throws when the
 * route does not declare the parameter, which is an error in this file and not in the request.
 */
function routeParameter(
	context: OwnerApiContext,
	name: "clientId" | "seq",
): string {
	const value = context.req.param(name);
	if (value === undefined)
		throw new Error(`The route declares no parameter ${name}`);
	return value;
}

/** One request that passed the guards of its route. */
export interface OwnerApiCall {
	/** Worker environment. */
	env: Env;
	/** Original request. */
	request: Request;
	/** Verified owner subject. */
	owner: string;
}

/** Resolve the registry that stores clients and CSRF states. */
export type OwnerApiRegistryResolver = (
	env: Env,
	request: Request,
) => ClientRegistryGateway;

/** Owner operations that the routes of this file call. An absent gateway answers `503`. */
export interface OwnerApiGateways {
	/** Registry of clients, grants and CSRF states. */
	registry: OwnerApiRegistryResolver;
	/** Daily measurements of the configured Vault. `null` when the subject is not the owner. */
	measurements?: (
		env: Env,
		request: Request,
	) => {
		/** Read the measurements of the current UTC day after the Vault checks the subject. */
		readMeasurements(ownerSubject: string): Promise<unknown | null>;
	};
	/** Packed exports of the configured Vault. */
	exports?: (
		env: Env,
		request: Request,
	) => {
		/** Start or replay the export with the identity `createdAt`. `null` for another subject. */
		start(ownerSubject: string, createdAt: string): Promise<unknown | null>;
		/** List the completed and the failed exports, newest first. `null` for another subject. */
		list(ownerSubject: string): Promise<readonly unknown[] | null>;
		/**
		 * Give one page of export runs in each state with each failed export and the totals of
		 * each completed export. `null` for another subject.
		 */
		listPage(
			ownerSubject: string,
			request: ExportListPageRequest,
		): Promise<unknown | null>;
	};
	/**
	 * Vault changes of the configured Vault. Each read gives `null` when the Vault refuses the
	 * subject. The results hold note paths and note text.
	 */
	activity?: (
		env: Env,
		request: Request,
	) => {
		/** Read one newest-first page of changes. It changes no row. */
		readPage(
			ownerSubject: string,
			request: OwnerActivityPageRequest,
		): Promise<unknown | null>;
		/** Read one change with the texts of its diff. Also `null` for an absent sequence. */
		readDetail(
			ownerSubject: string,
			request: OwnerActivityDetailRequest,
		): Promise<unknown | null>;
	};
	/** Blob collection of the configured Vault. */
	blobGc?: (
		env: Env,
		request: Request,
	) => {
		/** Measure the unreferenced blobs. It changes no mark. It throws when the inventory fails. */
		preview(ownerSubject: string): Promise<unknown | null>;
		/** Read the durable phase and the mark totals. */
		status(ownerSubject: string): Promise<unknown | null>;
		/**
		 * Start or continue one bounded collection batch. With `continueOnly` it starts no run.
		 * `confirm` holds the numbers of the unused files that the owner confirmed. It throws
		 * when the batch fails.
		 */
		collect(
			ownerSubject: string,
			continueOnly?: boolean,
			confirm?: { count: number; bytes: number },
		): Promise<unknown | null>;
		/** Accept the current database after the cleanup guard refused it. It starts no run. */
		accept?(ownerSubject: string): Promise<unknown | null>;
		/**
		 * Store that the owner confirmed the report of the automatic cleanup with the time and
		 * the totals of `observed`. It starts no run.
		 */
		confirmReport?(
			ownerSubject: string,
			observed: { at: number; count: number; bytes: number },
		): Promise<unknown | null>;
		/**
		 * Read the cleanup facts and the storage use, as `{ cleanup, usage }`. `null` for another
		 * subject. A gateway without it gives a read without these two members.
		 */
		facts?(ownerSubject: string): Promise<unknown | null>;
	};
}

/** Build a JSON response. `schema` checks the body, so a route cannot send an unknown shape. */
export function apiJson<Schema extends z.ZodType>(
	schema: Schema,
	body: z.input<Schema>,
	status = 200,
	headers: Record<string, string> = {},
): Response {
	return new Response(JSON.stringify(schema.parse(body)), {
		status,
		headers: { ...API_HEADERS, ...headers },
	});
}

/** Build the error response of one code. `message` is fixed English text, never request data. */
export function apiError(
	status: number,
	code: OwnerApiErrorCode,
	message: string,
	limit?: string,
): Response {
	return apiJson(
		OwnerApiErrorSchema,
		limit === undefined ? { code, message } : { code, message, limit },
		status,
	);
}

/** Shared error responses, by name. Each call makes a new response. */
export const apiRefusal = {
	/** No verified Access owner. */
	unauthorized: () => apiError(401, "unauthorized", "Unauthorized"),
	/** Another origin, or a subject that the Vault refused. */
	forbidden: () => apiError(403, "forbidden", "Forbidden"),
	/** Another host, an unknown target or a feature that is off. */
	notFound: () => apiError(404, "not_found", "Not found"),
	/** A gateway is absent or failed. */
	unavailable: () => apiError(503, "unavailable", "Unavailable"),
	/** The body, the CSRF header or the browser cookie is absent or malformed. */
	invalidForm: () => apiError(400, "invalid_form", "Invalid owner form"),
	/** The CSRF state is unknown, used or expired. */
	csrfRejected: () => apiError(403, "csrf_rejected", "Invalid owner form"),
} as const;

/** Check the guards of a read. Gives the call, or the refusal to send. */
export async function authorizeRead(
	context: OwnerApiContext,
): Promise<OwnerApiCall | Response> {
	const request = context.req.raw;
	const identity = await verifyOwnerAccess(request, context.env);
	if (!identity) return apiRefusal.unauthorized();
	if (!isCanonicalOwnerOrigin(request, context.env))
		return apiRefusal.notFound();
	return { env: context.env, request, owner: identity.subject };
}

/**
 * Check the origin and the owner of a change. The origin check comes first, so a request from
 * another site learns nothing about the session. The CSRF state is a separate step, because some
 * routes answer a used state with the current facts.
 */
export async function authorizeChange(
	context: OwnerApiContext,
): Promise<OwnerApiCall | Response> {
	const request = context.req.raw;
	if (!isSameOrigin(request, context.env)) return apiRefusal.forbidden();
	const identity = await verifyOwnerAccess(request, context.env);
	if (!identity) return apiRefusal.unauthorized();
	return { env: context.env, request, owner: identity.subject };
}

/**
 * Tell if a JSON text names one member two times in the same object, at any depth. `JSON.parse`
 * keeps the last value of a repeated name, so the checked value could differ from the value
 * that another parser reads. `text` must be valid JSON. Two names are equal after the decoding
 * of their escapes.
 */
export function hasDuplicateMember(text: string): boolean {
	/** Member names of each open object. An open array holds `null`. */
	const open: (Set<string> | null)[] = [];
	let expectsName = false;
	for (let index = 0; index < text.length; index += 1) {
		const character = text[index];
		if (character === '"') {
			let end = index + 1;
			while (text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
			const names = open.at(-1);
			if (expectsName && names) {
				const name = JSON.parse(text.slice(index, end + 1)) as string;
				if (names.has(name)) return true;
				names.add(name);
				expectsName = false;
			}
			index = end;
		} else if (character === "{") {
			open.push(new Set());
			expectsName = true;
		} else if (character === "[") {
			open.push(null);
			expectsName = false;
		} else if (character === "}" || character === "]") {
			open.pop();
			expectsName = false;
		} else if (character === ",") {
			expectsName = open.at(-1) instanceof Set;
		}
	}
	return false;
}

/**
 * Read the JSON object body of a change, at most `limit` bytes. `null` for another content type,
 * a body past the limit, invalid UTF-8, invalid JSON, a value that is not a plain object, or an
 * object that names one member two times at any depth.
 */
export async function readJsonBody(
	request: Request,
	limit = API_BODY_LIMIT,
): Promise<Record<string, unknown> | null> {
	if (
		request.headers.get("content-type")?.split(";", 1)[0]?.trim() !==
		"application/json"
	)
		return null;
	const declared = request.headers.get("content-length");
	if (
		declared !== null &&
		(!/^\d+$/.test(declared) || Number(declared) > limit)
	)
		return null;
	const reader = request.body?.getReader();
	if (!reader) return null;
	const chunks: Uint8Array[] = [];
	let byteLength = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			byteLength += value.byteLength;
			if (byteLength > limit) {
				await reader.cancel();
				return null;
			}
			chunks.push(value);
		}
		const bytes = new Uint8Array(byteLength);
		let offset = 0;
		for (const chunk of chunks) {
			bytes.set(chunk, offset);
			offset += chunk.byteLength;
		}
		const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		const parsed: unknown = JSON.parse(text);
		return parsed !== null &&
			typeof parsed === "object" &&
			!Array.isArray(parsed) &&
			!hasDuplicateMember(text)
			? (parsed as Record<string, unknown>)
			: null;
	} catch {
		return null;
	} finally {
		reader.releaseLock();
	}
}

/**
 * The CSRF state of a change and the browser that it belongs to. `null` when the header or the
 * browser cookie is absent or is not a UUID.
 */
export function readCsrf(
	request: Request,
): { browserId: string; state: string } | null {
	const state = request.headers.get(OWNER_API_CSRF_HEADER);
	const browserId = readCookie(request, OWNER_BROWSER_COOKIE);
	return state && browserId && isUuid(state) && isUuid(browserId)
		? { browserId, state }
		: null;
}

/** Consume the CSRF state of `call`. `false` when it is malformed, unknown, used or expired. */
export async function consumeCsrf(
	call: OwnerApiCall,
	registry: OwnerApiRegistryResolver,
): Promise<boolean> {
	const csrf = readCsrf(call.request);
	if (!csrf) return false;
	return consumeOwnerCsrf(registry(call.env, call.request), {
		owner_subject: call.owner,
		browser_id: csrf.browserId,
		state: csrf.state,
		now: Date.now(),
	});
}

/**
 * Run the common start of a change: origin, owner, JSON body of at most `limit` bytes, then the
 * CSRF state. `400` for a malformed body, header or cookie, and `403` for a rejected state.
 * `available` is `false` when the gateway of the route is absent. That check comes before the
 * body, as on the retired pages. `schema` checks the body before the state is consumed. A change
 * without parameters gives `OwnerApiEmptyRequestSchema`, so a body with a condition that the
 * route does not support never runs the change.
 */
export async function beginChange(
	context: OwnerApiContext,
	registry: OwnerApiRegistryResolver,
	available = true,
	limit = API_BODY_LIMIT,
	schema?: z.ZodType,
): Promise<{ call: OwnerApiCall; body: Record<string, unknown> } | Response> {
	const call = await authorizeChange(context);
	if (call instanceof Response) return call;
	if (!available) return apiRefusal.unavailable();
	const body = await readJsonBody(call.request, limit);
	if (!body || !readCsrf(call.request)) return apiRefusal.invalidForm();
	if (schema && !schema.safeParse(body).success)
		return apiRefusal.invalidForm();
	if (!(await consumeCsrf(call, registry))) return apiRefusal.csrfRejected();
	return { call, body };
}

/** Answer `503` when a route throws. A Vault or storage failure never becomes a bare `500`. */
export function guarded(
	handler: (context: OwnerApiContext) => Promise<Response>,
	failure: () => Response = apiRefusal.unavailable,
): (context: OwnerApiContext) => Promise<Response> {
	return async (context) => {
		try {
			return await handler(context);
		} catch {
			return failure();
		}
	};
}

/**
 * Guard a route whose answers can hold note text or note paths. Each answer, also an error, tells
 * each cache and each intermediary not to store it and not to transform it.
 */
function noteGuarded(
	handler: (context: OwnerApiContext) => Promise<Response>,
): (context: OwnerApiContext) => Promise<Response> {
	const inner = guarded(handler);
	return async (context) => {
		const response = await inner(context);
		response.headers.set("cache-control", NOTE_ANSWER["cache-control"]);
		return response;
	};
}

/**
 * Read each decoded pair of the query of a request. Gives `null` when one name occurs two times,
 * because a parser that keeps one value hides the other from the check. A query without a pair
 * gives an empty object. The result has own members only, also for a name such as `__proto__`.
 */
export function queryMembers(request: Request): Record<string, string> | null {
	const members = new Map<string, string>();
	for (const [name, value] of new URL(request.url).searchParams) {
		if (members.has(name)) return null;
		members.set(name, value);
	}
	return Object.fromEntries(members);
}

/** The refusal of a client change that names a generation that the client no longer has. */
function clientChanged(): Response {
	return apiError(
		412,
		"client_changed",
		"The client changed. Review it and try again.",
	);
}

/** The blob collection failure body of the retired page, with its retry hint. */
function blobGcFailure(): Response {
	return apiJson(
		BlobGcOperationFailureSchema,
		{ kind: "blob_gc_unavailable", retry_after_seconds: 1 },
		503,
		{ "retry-after": "1" },
	);
}

/** Give the offset of a `v1:` page cursor that the query schema accepted. No cursor gives 0. */
function pageOffset(cursor: string | undefined): number {
	return cursor === undefined ? 0 : Number(cursor.slice("v1:".length));
}

/** The two optional members of the blob collection read, both present. */
const StorageFactsSchema = OwnerApiBlobGcSchema.pick({
	cleanup: true,
	usage: true,
}).required();

/**
 * Read the cleanup facts and the storage use for the blob collection read. `null` when the
 * gateway refuses the subject. An empty object when the gateway has no such read, when the read
 * fails, or when its answer is not of the contract: the facts are an addition, so their failure
 * must not hide the inventory and the state. A failure logs a fixed text.
 */
async function readStorageFacts(
	gateway: ReturnType<NonNullable<OwnerApiGateways["blobGc"]>>,
	owner: string,
): Promise<z.infer<typeof StorageFactsSchema> | Record<string, never> | null> {
	if (!gateway.facts) return {};
	try {
		const facts = await gateway.facts(owner);
		if (facts === null) return null;
		const parsed = StorageFactsSchema.safeParse(facts);
		if (parsed.success) return parsed.data;
	} catch {
		// The fixed text below covers a thrown read and an answer outside the contract.
	}
	console.warn("storage facts unavailable");
	return {};
}

/** Give the Access-protected download path of the archive of one export. */
function downloadUrl(epoch: string, createdAt: string): string {
	return `/owner/exports/${encodeURIComponent(epoch)}/${encodeURIComponent(createdAt)}/download`;
}

/** Give the completed exports of a result list as snapshots with their download URL. */
function snapshotsOf(
	results: readonly ExportOperationResult[],
): z.input<typeof OwnerApiExportsSchema>["snapshots"] {
	return results.flatMap((result) =>
		result.status === "complete" && result.size !== null
			? [
					{
						epoch: result.epoch,
						created_at: result.created_at,
						size: result.size,
						download_url: downloadUrl(result.epoch, result.created_at),
					},
				]
			: [],
	);
}

/** Tell if a failure kind is one that each console before OAB-127.10 accepts. */
function isLegacyKind(
	kind: string,
): kind is (typeof LEGACY_EXPORT_FAILURE_KINDS)[number] {
	return (LEGACY_EXPORT_FAILURE_KINDS as readonly string[]).includes(kind);
}

/**
 * Give one failed export for the `failed` member. `kind` is the member that a console before
 * OAB-127.10 reads: a newer kind is `unknown` there, and `reason` holds the exact kind. A kind
 * that those consoles accept has no `reason`, so the body for them stays as it was.
 */
function failedEntry(
	createdAt: string,
	kind: ExportFailure["kind"] | undefined,
): z.input<typeof OwnerApiExportsSchema>["failed"][number] {
	if (kind === undefined) return { created_at: createdAt, kind: "unknown" };
	return isLegacyKind(kind)
		? { created_at: createdAt, kind }
		: { created_at: createdAt, kind: "unknown", reason: kind };
}

/** Give the failed exports of a result list with their failure kind. */
function failedOf(
	results: readonly ExportOperationResult[],
): z.input<typeof OwnerApiExportsSchema>["failed"] {
	return results
		.filter((result) => result.status === "failed")
		.map((result) => failedEntry(result.created_at, result.failure?.kind));
}

/**
 * Give the state of a started export for `POST /exports`. A console before OAB-127.10 accepts
 * no newer kind in `failure.kind`, so a newer kind is `export_storage_unavailable` there, the
 * general kind of those consoles, and `failure.reason` holds the exact kind.
 */
function startedOf(
	result: ExportOperationResult,
): z.input<typeof OwnerApiExportStartedSchema> {
	const kind = result.failure?.kind;
	return {
		...result,
		failure:
			kind === undefined
				? null
				: isLegacyKind(kind)
					? { kind }
					: { kind: "export_storage_unavailable", reason: kind },
	};
}

/** Find one client in at most 32 bounded registry pages. `null` when no page has it. */
async function findListedClient(
	registry: ClientRegistryGateway,
	ownerSubject: string,
	clientId: string,
): Promise<z.infer<typeof OwnerClientSchema> | null> {
	let cursor: string | undefined;
	for (let pageNumber = 0; pageNumber < 32; pageNumber += 1) {
		const page = await registry.listClients(ownerSubject, cursor);
		const client = page.clients.find(
			(candidate) => candidate.client_id === clientId,
		);
		if (client) return client;
		if (page.next_cursor === null || page.next_cursor === cursor) return null;
		cursor = page.next_cursor;
	}
	return null;
}

/**
 * Register the API routes of the session, the CSRF state, clients, measurements, backups and
 * blob collection.
 *
 * - `GET /session`, `POST /csrf`.
 * - `GET /clients?cursor=&limit=`, `GET /clients/:clientId/grants?cursor=`. A `limit` of 50
 *   or 100 sets the page size and adds `previous_cursor` to the answer.
 * - `POST /clients/:clientId/rename` (`400 invalid_client_name`, `404 client_not_found`),
 *   `POST /clients/:clientId/revoke` (`503 oauth_cleanup_unavailable` before the change,
 *   `404 client_not_found`), `POST /clients/:clientId/remove` (`409 client_removal_blocked`).
 *   Both need the observed client generation and give `412 client_changed` for another one.
 * - `GET /measurements`: the body of `GET /owner/measurements?format=json`. The route
 *   `GET /measurements/history` is in `owner-api-measurements.ts`.
 * - `GET /exports?cursor=&limit=`, `POST /exports` (the state of the started export). A
 *   `limit` of 50 or 100 gives one page of export runs in each state with both cursors, the
 *   totals of each completed export, the retained copies and what needs attention. Without it
 *   the answer holds each completed export.
 * - `GET /activity?before=&limit=&client=&path_prefix=&query=` and `GET /activity/:seq`: the
 *   vault changes newest first, and one change with the texts of its diff. Both answers hold
 *   note paths, and the second holds note text, so both have `no-store, no-transform`. No
 *   handler logs a value of them.
 * - `GET /blob-gc`, `POST /blob-gc` (one bounded batch; with `continue: true` it starts no
 *   run). Both keep the `503` body
 *   `blob_gc_unavailable` with `retry-after`. On the `POST`, that body does not say if the
 *   batch ran: the failure can come after the batch committed.
 *
 * Only the codes of `OWNER_API_REFUSALS_BEFORE_EFFECT_5XX` are 5xx answers that a change gives
 * before its effect. A handler must not add a 5xx code after an effect to that list.
 */
export function registerOwnerApiRoutes(
	app: Hono<{ Bindings: Env }>,
	gateways: OwnerApiGateways,
): void {
	const { registry } = gateways;
	/** Full path of one API route. */
	const path = (route: string) => `${OWNER_API_PREFIX}${route}`;

	app.get(
		path("/session"),
		guarded(async (context) => {
			const call = await authorizeRead(context);
			if (call instanceof Response) return call;
			const service = ownerServiceMetadata(call.env);
			return apiJson(OwnerApiSessionSchema, {
				service: {
					host: service.serviceHost ?? null,
					worker_version: service.workerVersion ?? "unknown",
				},
				memory_enabled: service.memoryEnabled === true,
			});
		}),
	);

	app.post(
		path("/csrf"),
		guarded(async (context) => {
			const call = await authorizeChange(context);
			if (call instanceof Response) return call;
			const cookie = readCookie(call.request, OWNER_BROWSER_COOKIE);
			const browserId = cookie && isUuid(cookie) ? cookie : crypto.randomUUID();
			const csrf = crypto.randomUUID();
			await storeOwnerCsrf(registry(call.env, call.request), {
				owner_subject: call.owner,
				browser_id: browserId,
				state: csrf,
				expires_at: Date.now() + OWNER_STATE_TTL_MS,
			});
			return apiJson(OwnerApiCsrfSchema, { csrf }, 200, {
				"set-cookie": `${OWNER_BROWSER_COOKIE}=${browserId}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=600`,
			});
		}),
	);

	app.get(
		path("/clients"),
		guarded(async (context) => {
			const call = await authorizeRead(context);
			if (call instanceof Response) return call;
			const query = OwnerApiListQuerySchema.safeParse(context.req.query());
			if (!query.success) return apiRefusal.invalidForm();
			return apiJson(
				ListClientsResultSchema,
				await listClients(
					registry(call.env, call.request),
					call.owner,
					query.data.cursor,
					query.data.limit,
				),
			);
		}),
	);

	app.get(
		path("/clients/:clientId/grants"),
		guarded(async (context) => {
			const call = await authorizeRead(context);
			if (call instanceof Response) return call;
			const query = OwnerApiPageQuerySchema.safeParse(context.req.query());
			if (!query.success) return apiRefusal.invalidForm();
			const clients = registry(call.env, call.request);
			const clientId = routeParameter(context, "clientId");
			const [page, client] = await Promise.all([
				listClientGrants(clients, call.owner, clientId, query.data.cursor),
				findListedClient(clients, call.owner, clientId),
			]);
			return apiJson(OwnerApiClientGrantsSchema, { ...page, client });
		}),
	);

	app.post(
		path("/clients/:clientId/rename"),
		guarded(async (context) => {
			const begun = await beginChange(context, registry);
			if (begun instanceof Response) return begun;
			const { call, body } = begun;
			const rename = OwnerApiRenameRequestSchema.safeParse(body);
			if (!rename.success)
				return apiError(400, "invalid_client_name", "Invalid client name");
			const renamed = await renameClient(
				registry(call.env, call.request),
				call.owner,
				routeParameter(context, "clientId"),
				rename.data.name,
			);
			return renamed
				? apiJson(OwnerApiDoneSchema, { ok: true })
				: apiError(404, "client_not_found", "Client not found");
		}),
	);

	app.post(
		path("/clients/:clientId/remove"),
		guarded(async (context) => {
			const begun = await beginChange(
				context,
				registry,
				true,
				API_BODY_LIMIT,
				OwnerApiClientChangeRequestSchema,
			);
			if (begun instanceof Response) return begun;
			const { call, body } = begun;
			const { generation } = OwnerApiClientChangeRequestSchema.parse(body);
			const clients = registry(call.env, call.request);
			const clientId = routeParameter(context, "clientId");
			const removed = await removeClient(
				clients,
				call.owner,
				clientId,
				generation,
			);
			if (removed) return apiJson(OwnerApiDoneSchema, { ok: true });
			// The removal did not run. This read only selects the reason.
			return (await clientMovedFrom(clients, call.owner, clientId, generation))
				? clientChanged()
				: apiError(
						409,
						"client_removal_blocked",
						"Client removal needs revocation and complete provider cleanup",
					);
		}),
	);

	app.post(
		path("/clients/:clientId/revoke"),
		guarded(async (context) => {
			const begun = await beginChange(
				context,
				registry,
				true,
				API_BODY_LIMIT,
				OwnerApiClientChangeRequestSchema,
			);
			if (begun instanceof Response) return begun;
			const { call, body } = begun;
			const { generation } = OwnerApiClientChangeRequestSchema.parse(body);
			// The CSRF call already spent one external call of this request.
			const budget: OwnerCleanupExternalCallBudget = {
				remainingCalls: CLEANUP_EXTERNAL_CALL_LIMIT - 1,
			};
			if (!call.env.OAUTH_KV)
				return apiError(
					503,
					"oauth_cleanup_unavailable",
					"OAuth cleanup is unavailable",
				);
			const clients = registry(call.env, call.request);
			const clientId = routeParameter(context, "clientId");
			const result = await revokeClient(
				clients,
				createProviderGrantCleanup(call.env),
				call.owner,
				clientId,
				budget,
				generation,
			);
			if (result) return apiJson(OwnerApiDoneSchema, { ok: true });
			// The revocation did not run. This read only selects the reason.
			return (await clientMovedFrom(clients, call.owner, clientId, generation))
				? clientChanged()
				: apiError(404, "client_not_found", "Client not found");
		}),
	);

	app.get(
		path("/measurements"),
		guarded(async (context) => {
			const call = await authorizeRead(context);
			if (call instanceof Response) return call;
			if (!gateways.measurements) return apiRefusal.unavailable();
			const response = await gateways
				.measurements(call.env, call.request)
				.readMeasurements(call.owner);
			if (!response) return apiRefusal.forbidden();
			return apiJson(MeasurementResponseSchema, {
				...(response as z.input<typeof MeasurementResponseSchema>),
				worker_isolate: readSlotCapacitySnapshot(),
			});
		}),
	);

	app.get(
		path("/activity"),
		noteGuarded(async (context) => {
			const call = await authorizeRead(context);
			if (call instanceof Response) return call;
			if (!gateways.activity) return apiRefusal.unavailable();
			const members = queryMembers(call.request);
			if (!members) return apiRefusal.invalidForm();
			const query = OwnerActivityQuerySchema.safeParse(members);
			if (!query.success) return apiRefusal.invalidForm();
			const page = await gateways
				.activity(call.env, call.request)
				.readPage(call.owner, query.data);
			if (!page) return apiRefusal.forbidden();
			return apiJson(
				OwnerActivityPageSchema,
				page as z.input<typeof OwnerActivityPageSchema>,
				200,
				NOTE_ANSWER,
			);
		}),
	);

	app.get(
		path("/activity/:seq"),
		noteGuarded(async (context) => {
			const call = await authorizeRead(context);
			if (call instanceof Response) return call;
			if (!gateways.activity) return apiRefusal.unavailable();
			// One change has no query. A name here is an error of the caller, not a filter.
			const members = queryMembers(call.request);
			if (!members || Object.keys(members).length > 0)
				return apiRefusal.invalidForm();
			const text = routeParameter(context, "seq");
			const seq = Number(text);
			if (!SEQ_PATTERN.test(text) || !Number.isSafeInteger(seq))
				return apiRefusal.notFound();
			// The Vault gives `null` for another subject and for an absent sequence.
			const detail = await gateways
				.activity(call.env, call.request)
				.readDetail(call.owner, { seq });
			if (!detail) return apiRefusal.notFound();
			return apiJson(
				OwnerActivityDetailSchema,
				detail as z.input<typeof OwnerActivityDetailSchema>,
				200,
				NOTE_ANSWER,
			);
		}),
	);

	app.get(
		path("/exports"),
		guarded(async (context) => {
			const call = await authorizeRead(context);
			if (call instanceof Response) return call;
			if (!gateways.exports) return apiRefusal.unavailable();
			const members = queryMembers(call.request);
			if (!members) return apiRefusal.invalidForm();
			const query = OwnerApiListQuerySchema.safeParse(members);
			if (!query.success) return apiRefusal.invalidForm();
			const gateway = gateways.exports(call.env, call.request);
			const nextRun = new Date(nextExportSlot(Date.now()));
			const { limit } = query.data;
			if (limit === undefined) {
				// A cursor needs a size. The list without a size is whole.
				if (query.data.cursor !== undefined) return apiRefusal.invalidForm();
				const observed = await gateway.list(call.owner);
				if (!observed) return apiRefusal.forbidden();
				const results = ExportOperationResultSchema.array().parse(observed);
				return apiJson(OwnerApiExportsSchema, {
					next_run: nextRun.toISOString(),
					snapshots: snapshotsOf(results),
					failed: failedOf(results),
				});
			}
			const offset = pageOffset(query.data.cursor);
			const observed = await gateway.listPage(call.owner, { offset, limit });
			if (!observed) return apiRefusal.forbidden();
			const page = ExportListPageSchema.parse(observed);
			const runs = page.runs.map((run) => ({
				...run,
				download_url:
					run.state === "complete"
						? downloadUrl(run.epoch, run.created_at)
						: null,
			}));
			return apiJson(OwnerApiExportsSchema, {
				next_run: nextRun.toISOString(),
				snapshots: runs.flatMap((run) =>
					run.download_url !== null && run.size !== null
						? [
								{
									epoch: run.epoch,
									created_at: run.created_at,
									size: run.size,
									download_url: run.download_url,
								},
							]
						: [],
				),
				runs,
				// The failed runs of the page only, so the body has a bound.
				failed: page.runs
					.filter((run) => run.state === "failed")
					.map((run) => failedEntry(run.created_at, run.failure?.kind)),
				// An empty page ends the list, so a cursor never points at itself.
				next_cursor:
					page.runs.length > 0 && offset + page.runs.length < page.total
						? `v1:${offset + page.runs.length}`
						: null,
				previous_cursor:
					offset > 0 ? `v1:${Math.max(offset - limit, 0)}` : null,
				completed: {
					count: page.count,
					bytes: page.bytes,
					latest_created_at: page.latest_created_at,
				},
				retained: { count: page.retained_count, bytes: page.retained_bytes },
				attention: exportAttention(page, Date.now()),
			});
		}),
	);

	app.post(
		path("/exports"),
		guarded(async (context) => {
			const begun = await beginChange(
				context,
				registry,
				gateways.exports !== undefined,
				API_BODY_LIMIT,
				OwnerApiEmptyRequestSchema,
			);
			if (begun instanceof Response) return begun;
			const { call } = begun;
			if (!gateways.exports) return apiRefusal.unavailable();
			const identity = OwnerExportRequestSchema.parse({
				created_at: new Date().toISOString(),
			});
			const result = await gateways
				.exports(call.env, call.request)
				.start(call.owner, identity.created_at);
			if (!result) return apiRefusal.forbidden();
			return apiJson(
				OwnerApiExportStartedSchema,
				startedOf(ExportOperationResultSchema.parse(result)),
			);
		}),
	);

	app.get(
		path("/blob-gc"),
		guarded(async (context) => {
			const call = await authorizeRead(context);
			if (call instanceof Response) return call;
			if (!gateways.blobGc) return apiRefusal.unavailable();
			try {
				const gateway = gateways.blobGc(call.env, call.request);
				// The listing can fail for a long time, or have too many pages. Its failure must
				// not hide the state and the recovery actions, so it gives no preview then.
				const [preview, status, facts] = await Promise.all([
					gateway.preview(call.owner).then(
						(result) => ({ result }),
						() => {
							console.warn("blob cleanup preview unavailable");
							return { result: undefined };
						},
					),
					gateway.status(call.owner),
					readStorageFacts(gateway, call.owner),
				]);
				if (preview.result === null || !status || facts === null)
					return apiRefusal.forbidden();
				return apiJson(OwnerApiBlobGcSchema, {
					preview: preview.result ?? null,
					status,
					...facts,
				} as z.input<typeof OwnerApiBlobGcSchema>);
			} catch {
				return blobGcFailure();
			}
		}),
	);

	app.post(
		path("/blob-gc"),
		guarded(async (context) => {
			const begun = await beginChange(
				context,
				registry,
				gateways.blobGc !== undefined,
				API_BODY_LIMIT,
				OwnerApiBlobGcRequestSchema,
			);
			if (begun instanceof Response) return begun;
			const { call, body } = begun;
			if (!gateways.blobGc) return apiRefusal.unavailable();
			try {
				const gateway = gateways.blobGc(call.env, call.request);
				let status: unknown | null;
				if ("accept_database" in body) {
					if (!gateway.accept) return apiRefusal.unavailable();
					status = await gateway.accept(call.owner);
				} else if ("confirm_report" in body) {
					if (!gateway.confirmReport) return apiRefusal.unavailable();
					status = await gateway.confirmReport(
						call.owner,
						// The request schema checked the member. The parse gives it its type.
						BlobGcReportConfirmationSchema.parse(body.confirm_report),
					);
					if (status === "blob_gc_report_changed")
						return apiError(409, status, "The cleanup report changed");
				} else
					status = await gateway.collect(
						call.owner,
						"continue" in body,
						// The request schema checked the member. The parse gives it its type.
						"confirm" in body
							? BlobGcPreviewSchema.parse(body.confirm)
							: undefined,
					);
				if (!status) return apiRefusal.forbidden();
				return apiJson(
					BlobGcStatusSchema,
					status as z.input<typeof BlobGcStatusSchema>,
				);
			} catch {
				return blobGcFailure();
			}
		}),
	);
}
