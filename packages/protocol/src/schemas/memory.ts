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
import * as z from "zod";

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
 * Most memory IDs that one capture can name as recalled. One automatic and two deliberate recalls
 * give at most nine. A turn with work recalls can give more, and the adapter then sends nine,
 * because a released Worker refuses a longer list.
 */
export const MEMORY_RECALLED_IDS_MAX = 9;

/** Most automatic recalls in one host turn. An automatic recall sends `budget_ms`. */
export const MEMORY_RECALL_AUTOMATIC_PER_TURN = 1;

/** Most deliberate recalls in one host turn. A deliberate recall sends no `budget_ms`. */
export const MEMORY_RECALL_DELIBERATE_PER_TURN = 2;

/**
 * Most work recalls in one host turn. A work recall sends `kind: "work"`. The host makes it after
 * a failed command, apart from the automatic and the deliberate recalls.
 */
export const MEMORY_RECALL_WORK_PER_TURN = 2;

/**
 * Recall places of one grant and host session. Each recall uses one place, and one place comes
 * back every {@link MEMORY_RECALL_SESSION_REFILL_MS}. The age of a session never ends its recall.
 */
export const MEMORY_RECALL_SESSION_MAX = 60;

/** Time in milliseconds after which one used recall place of a host session comes back. */
export const MEMORY_RECALL_SESSION_REFILL_MS = 30_000;

/**
 * Response header of `POST /memory/v1/recall` with the optional request features of the Worker,
 * separated by commas. The request schema is strict, so a client sends a new field only after a
 * reply of the same Worker named its feature. An older Worker sends no header.
 */
export const MEMORY_FEATURES_HEADER = "Vaultwire-Memory-Features";

/** Feature name: the Worker accepts `kind: "work"` in a recall request. */
export const MEMORY_FEATURE_WORK_RECALL = "work-recall";

/** The service accepts unpublished facts from a project adapter. */
export const MEMORY_FEATURE_IMPORT_STAGING = "import-staging";

/** The adapter can read its project count without access to the staged facts. */
export const MEMORY_FEATURE_IMPORT_COUNT = "import-count";

/** Most recalls of one grant in 60 seconds, across sessions. */
export const MEMORY_RECALL_GRANT_PER_MINUTE = 60;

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
 * it. Owner and repository names use ASCII letters, digits, dots, underscores and hyphens, but never `.` or `..` alone.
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
 * the remaining host budget in milliseconds. A host deadline can be longer than the maximum of
 * 700. The adapter then sends 700, because a released Worker refuses a larger number.
 *
 * `kind: "work"` marks the recall that a host makes after a failed command. It excludes
 * `budget_ms`. An older Worker refuses the field, so a client sends it only after a reply with
 * {@link MEMORY_FEATURE_WORK_RECALL} in {@link MEMORY_FEATURES_HEADER}.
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
		kind: z.literal("work").optional(),
	})
	.strict()
	.refine(
		(request) => request.kind === undefined || request.budget_ms === undefined,
	);

/**
 * Arguments of the model-facing `memory_recall` tool: one short query of identifiers, paths or
 * error codes, at most 512 UTF-8 bytes. The host and the memory MCP endpoint both check it.
 */
export const MemoryRecallToolInputSchema = z
	.object({
		query: z
			.string()
			.min(1)
			.max(MEMORY_QUERY_MAX_BYTES)
			.refine((value) => utf8Bytes(value) <= MEMORY_QUERY_MAX_BYTES),
	})
	.strict();

/** JSON Schema projection of {@link MemoryRecallToolInputSchema}, for MCP tool listings. */
export const MemoryRecallToolJsonSchema = z.toJSONSchema(
	MemoryRecallToolInputSchema,
	{ target: "draft-7" },
);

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
	"memory_unavailable",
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

/** Maximum number of projects in one owner listing, independent of the enrollment limit. */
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
 * (the chosen project is absent or suspended), `project_limit` (the vault is at its project limit),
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
