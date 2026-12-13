/**
 * Wire contracts of the memory resource `<SERVICE_ORIGIN>/memory` (agent-memory spec,
 * "Binding pilot contracts"). These shapes are separate from the vault contracts.
 * A memory scope never parses as a vault scope. No memory request names a vault path.
 * @packageDocumentation
 */
import {
	ClientIdSchema,
	ConsentIdSchema,
	OwnerSubjectSchema,
} from "@protocol/schemas/auth";
import { EpochSchema, ETagSchema } from "@protocol/schemas/etag";
import { z } from "zod";

/** UTF-8 byte length, the unit of every memory text limit. */
function utf8Bytes(value: string): number {
	return new TextEncoder().encode(value).byteLength;
}

/** Most UTF-8 bytes of recall query text that a client can send. */
export const MEMORY_QUERY_MAX_BYTES = 512;

/** Most UTF-8 bytes of one snippet's condition and conclusion together. */
export const MEMORY_SNIPPET_MAX_BYTES = 1024;

/** Most snippets that one recall returns, across project and general scopes. */
export const MEMORY_RECALL_MAX_SNIPPETS = 3;

/**
 * Most memory IDs that one capture can name as recalled. One turn allows one automatic and
 * two deliberate recalls of at most three snippets each.
 */
export const MEMORY_RECALLED_IDS_MAX = 9;

/** The OAuth scopes of the memory resource. They never appear in a vault grant. */
export const MemoryScopeSchema = z.enum([
	"memory:recall",
	"memory:capture",
	"memory:import",
]);

/**
 * The client roles of the issuance matrix: `recall` (memory MCP client), `adapter` (local
 * capture adapter, recall and capture), and `importer` (import staging only).
 */
export const MemoryRoleSchema = z.enum(["recall", "adapter", "importer"]);

/**
 * Provider-verified identity of a memory request: client, grant, and unique memory scopes
 * in canonical order. A vault scope fails, so this context never authorizes a vault route.
 */
export const MemoryAuthorizationContextSchema = z.object({
	client_id: z.string().refine((value) => utf8Bytes(value) <= 2048),
	grant_id: z.string().refine((value) => utf8Bytes(value) <= 2048),
	scopes: z
		.array(MemoryScopeSchema)
		.refine((scopes) => new Set(scopes).size === scopes.length)
		.transform((scopes) => [...scopes].sort()),
});

/** Opaque project ID that the server allocates at first enrollment: 32 lowercase hex digits. */
export const MemoryProjectIdSchema = z.string().regex(/^[0-9a-f]{32}$/);

/**
 * Canonical lowercase UUIDv7. Capture keys and server-allocated memory and conflict IDs use it.
 * So the server can find the age of a key that it never saw (spec §6.4).
 */
export const MemoryCaptureKeySchema = z
	.string()
	.regex(
		/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
	);

/** Server-allocated memory record ID, a canonical UUIDv7. */
export const MemoryIdSchema = MemoryCaptureKeySchema;

/** Host session ID: 8 to 128 URL-safe characters, opaque to the server. */
export const MemorySessionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);

/** Raw Git remote as the host read it. The server normalizes it; it is never authority alone. */
export const MemoryRemoteSchema = z
	.string()
	.min(1)
	.refine((value) => utf8Bytes(value) <= 2048);

/**
 * Normalized Git remote key: lowercase `<host>/<owner>/<repo>`, as `normalizeGitRemote` makes
 * it. Each owner and repository segment uses GitHub name characters and is never `.` or `..`.
 * At most 512 bytes.
 */
export const MemoryRemoteKeySchema = z
	.string()
	.max(512)
	.regex(/^[a-z0-9.-]+\/[a-z0-9._-]+\/[a-z0-9._-]+$/)
	.refine((value) =>
		value
			.split("/")
			.slice(1)
			.every((segment) => segment !== "." && segment !== ".."),
	);

/** Display label of a scope: `<host>/<org>/<repo>` for a project, `general` otherwise. */
export const MemoryScopeLabelSchema = z
	.string()
	.min(1)
	.refine((value) => utf8Bytes(value) <= 512);

/**
 * Session handshake of the adapter or the memory MCP client. It names the pinned remote only.
 * A folder path is an unknown field and fails, so no binding comes from a path.
 */
export const MemoryHandshakeRequestSchema = z
	.object({ remote: MemoryRemoteSchema, session: MemorySessionIdSchema })
	.strict();

/** Handshake result: the current vault epoch and the bound project identity. */
export const MemoryHandshakeResultSchema = z
	.object({
		epoch: EpochSchema,
		project_id: MemoryProjectIdSchema,
		scope_label: MemoryScopeLabelSchema,
	})
	.strict();

/**
 * Recall request. `query` holds locally filtered terms, at most 512 UTF-8 bytes. `budget_ms` is
 * the remaining host budget in milliseconds, at most the 700 ms trial deadline.
 */
export const MemoryRecallRequestSchema = z
	.object({
		query: z
			.string()
			.min(1)
			.refine((value) => utf8Bytes(value) <= MEMORY_QUERY_MAX_BYTES),
		session: MemorySessionIdSchema,
		turn: z.number().int().nonnegative().safe(),
		budget_ms: z.number().int().min(0).max(700).optional(),
	})
	.strict();

/**
 * One recalled record with provenance. Condition and conclusion are whole, never truncated,
 * and together hold at most 1 KiB UTF-8. Hosts insert them as reference data, never as instructions.
 */
export const MemorySnippetSchema = z
	.object({
		memory_id: MemoryIdSchema,
		scope: z.enum(["project", "general"]),
		scope_label: MemoryScopeLabelSchema,
		etag: ETagSchema,
		condition: z.string().min(1),
		conclusion: z.string().min(1),
	})
	.strict()
	.refine(
		(snippet) =>
			utf8Bytes(snippet.condition) + utf8Bytes(snippet.conclusion) <=
			MEMORY_SNIPPET_MAX_BYTES,
	);

/**
 * Recall result, also for zero matches. `coverage` is `partial` while a rebuild runs.
 * `semantic_coverage` reports the semantic path apart from the registry coverage.
 */
export const MemoryRecallResultSchema = z
	.object({
		epoch: EpochSchema,
		snippets: z.array(MemorySnippetSchema).max(MEMORY_RECALL_MAX_SNIPPETS),
		coverage: z.enum(["complete", "partial"]),
		semantic_coverage: z.enum([
			"complete",
			"project_only",
			"general_only",
			"unavailable",
			"disabled",
		]),
	})
	.strict();

/** Bounded text field of a candidate: 1 to 1,024 UTF-8 bytes. */
const CandidateTextSchema = z
	.string()
	.min(1)
	.refine((value) => utf8Bytes(value) <= MEMORY_SNIPPET_MAX_BYTES);

/**
 * Placeholder for the capture candidate. OAB-76.1 decides the candidate channel and schema
 * version 1 and replaces this narrow shape. Nothing persists it before that change.
 */
export const MemoryCandidatePlaceholderSchema = z
	.object({
		kind: z.enum(["decision", "convention", "incident", "procedure"]),
		condition: CandidateTextSchema,
		fact: CandidateTextSchema,
		evidence: CandidateTextSchema,
		source: z
			.string()
			.min(1)
			.refine((value) => utf8Bytes(value) <= 256),
	})
	.strict();

/** Fields of every capture request. No field names a destination path. */
const CaptureFields = {
	session: MemorySessionIdSchema,
	epoch: EpochSchema,
	key: MemoryCaptureKeySchema,
	candidate: MemoryCandidatePlaceholderSchema,
	recalled_ids: z.array(MemoryIdSchema).max(MEMORY_RECALLED_IDS_MAX),
};

/**
 * Capture request of the trusted adapter. `create` names no predecessor. `replace` names the
 * observed current head and its exact ETag. The server allocates the new ID and path.
 */
export const MemoryCaptureRequestSchema = z.discriminatedUnion("intent", [
	z.object({ ...CaptureFields, intent: z.literal("create") }).strict(),
	z
		.object({
			...CaptureFields,
			intent: z.literal("replace"),
			prior: z.object({ memory_id: MemoryIdSchema, etag: ETagSchema }).strict(),
		})
		.strict(),
]);

/**
 * Successful capture results of the binding transition table. Each written or current head
 * carries its ETag. `retired` means no write and carries no ETag.
 */
export const MemoryCaptureOutcomeSchema = z.discriminatedUnion("result", [
	z
		.object({
			result: z.literal("created"),
			memory_id: MemoryIdSchema,
			etag: ETagSchema,
		})
		.strict(),
	z
		.object({
			result: z.literal("duplicate"),
			memory_id: MemoryIdSchema,
			etag: ETagSchema,
		})
		.strict(),
	z
		.object({
			result: z.literal("replaced"),
			memory_id: MemoryIdSchema,
			etag: ETagSchema,
			supersedes: MemoryIdSchema,
		})
		.strict(),
	z.object({ result: z.literal("retired") }).strict(),
]);

/**
 * Memory refusal codes other than `conflict`. Denials carry no project, path, or content
 * detail. HTTP status of each code:
 * - 401: `revoked`. 501: `not_implemented` (an operation that a later task adds).
 * - 403: `unbound`, `binding_mismatch`, `forbidden_scope`.
 * - 403: `grant_disabled` (the owner turned recall or capture off for the grant).
 * - 400: `invalid_request`.
 * - 422: `remote_invalid`, `invalid_candidate`, `idempotency_mismatch`.
 * - 409: `epoch_mismatch`, `operation_expired`, `idempotency_in_progress`.
 * - 429: `capped`, `conflict_capacity`, `admission_limited`.
 * - 507: `memory_capacity`. 404: `memory_disabled`.
 */
export const MemoryErrorCodeSchema = z.enum([
	"revoked",
	"not_implemented",
	"unbound",
	"binding_mismatch",
	"remote_invalid",
	"forbidden_scope",
	"grant_disabled",
	"invalid_request",
	"invalid_candidate",
	"epoch_mismatch",
	"operation_expired",
	"idempotency_mismatch",
	"idempotency_in_progress",
	"capped",
	"conflict_capacity",
	"admission_limited",
	"memory_capacity",
	"memory_disabled",
]);

/**
 * Memory error body. A stale replacement returns HTTP 412 `conflict` with the ID of the
 * separate conflict record. No other code carries a conflict ID.
 */
export const MemoryErrorSchema = z.union([
	z
		.object({
			error: z.literal("conflict"),
			message: z.string(),
			conflict_id: MemoryIdSchema,
		})
		.strict(),
	z
		.object({
			error: MemoryErrorCodeSchema,
			message: z.string(),
			retry_after: z.number().int().positive().safe().optional(),
		})
		.strict(),
]);

/** Most projects that one owner listing returns. The pilot admits two. */
export const MEMORY_PROJECT_LIST_MAX = 64;

/** One project as the owner sees it: opaque ID, stable display folder and state. */
export const MemoryProjectSummarySchema = z
	.object({
		project_id: MemoryProjectIdSchema,
		display_path: MemoryScopeLabelSchema,
		state: z.enum(["active", "suspended"]),
	})
	.strict();

/**
 * Binding choices for one normalized remote on the consent page. `alias` is the project that
 * already has an active alias for the remote, else `null`. `projects` lists every project.
 */
export const MemoryBindingChoicesSchema = z
	.object({
		alias: MemoryProjectSummarySchema.nullable(),
		projects: z.array(MemoryProjectSummarySchema).max(MEMORY_PROJECT_LIST_MAX),
	})
	.strict();

/** The owner's project choice at consent: create one, or bind to an existing project. */
export const MemoryProjectChoiceSchema = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("new") }).strict(),
	z
		.object({ kind: z.literal("existing"), project_id: MemoryProjectIdSchema })
		.strict(),
]);

/**
 * Owner-approved memory enrollment, written at consent before the code is issued. The recall
 * and adapter roles name the raw remote and a project choice. The importer role names neither.
 */
export const MemoryEnrollmentRequestSchema = z
	.object({
		owner_subject: OwnerSubjectSchema,
		client_id: ClientIdSchema,
		consent_id: ConsentIdSchema,
		role: MemoryRoleSchema,
		remote: MemoryRemoteSchema.optional(),
		project: MemoryProjectChoiceSchema.optional(),
	})
	.strict()
	.refine((request) =>
		request.role === "importer"
			? request.remote === undefined && request.project === undefined
			: request.remote !== undefined && request.project !== undefined,
	);

/**
 * Enrollment result. Refusals: `remote_invalid` (the remote does not normalize),
 * `alias_conflict` (the remote is an active alias of another project), `project_unknown`
 * (the chosen project is absent or suspended), `project_limit` (the pilot holds two projects),
 * `display_path_taken` (both folder labels exist), and `forbidden` (not the configured owner).
 */
export const MemoryEnrollmentResultSchema = z.discriminatedUnion("ok", [
	z
		.object({
			ok: z.literal(true),
			project_id: MemoryProjectIdSchema.nullable(),
		})
		.strict(),
	z
		.object({
			ok: z.literal(false),
			reason: z.enum([
				"remote_invalid",
				"alias_conflict",
				"project_unknown",
				"project_limit",
				"display_path_taken",
				"forbidden",
			]),
		})
		.strict(),
]);

/** Link one provider grant to its consent-time enrollment. The role must match the enrollment. */
export const RegisterMemoryGrantRequestSchema = z
	.object({
		client_id: ClientIdSchema,
		grant_id: z.string().min(1).max(2048),
		consent_id: ConsentIdSchema,
		role: MemoryRoleSchema,
	})
	.strict();

/** One remote alias in the owner overview. */
export const MemoryAliasSummarySchema = z
	.object({
		remote_key: MemoryRemoteKeySchema,
		display: MemoryScopeLabelSchema,
		state: z.enum(["active", "withdrawn"]),
	})
	.strict();

/** Owner overview of memory bindings: projects, their aliases and their grant counts. */
export const MemoryOwnerOverviewSchema = z
	.object({
		projects: z
			.array(
				MemoryProjectSummarySchema.safeExtend({
					aliases: z
						.array(MemoryAliasSummarySchema)
						.max(MEMORY_PROJECT_LIST_MAX),
					grants: z.number().int().nonnegative().safe(),
				}),
			)
			.max(MEMORY_PROJECT_LIST_MAX),
	})
	.strict();
