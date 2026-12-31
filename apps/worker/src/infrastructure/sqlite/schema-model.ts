/**
 * Defines the frozen relational storage format from specification section 5.2.
 * Timestamp fields use Unix milliseconds. Size fields count bytes, not characters.
 *
 * Text primary keys retain physical SQLite nullability. Application writers must supply canonical non-null identities.
 * @packageDocumentation
 */
import { sql } from "drizzle-orm";
import {
	check,
	customType,
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";

/** Native SQL statement ceilings applied to export snapshot writes. */
export const SQLITE_BOUND_PARAMETER_LIMIT = 100;
/** Logical per-row limit accepted by the Worker SQLite capacity contract. */
export const SQLITE_ROW_BYTE_LIMIT = 2_000_000;
/** Payload limit for one export checkpoint or manifest chunk. */
export const PACKED_EXPORT_CHUNK_DATA_BYTES = 1_000_000;
/** Conservative fixed bytes reserved for chunk-row identifiers and SQLite record encoding. */
export const PACKED_EXPORT_CHUNK_ROW_OVERHEAD_BYTES = 256;

/** Stores bootstrap identity and counters as canonical strings. Existing-store validation owns their meaning and rejects malformed values without repair. */
export const meta = sqliteTable(
	"meta",
	{
		key: text("key"),
		value: text("value").notNull(),
	},
	(table) => [primaryKey({ columns: [table.key] })],
);

/** Defines current rows, including tombstones. Live rows have unique lowercase NFC keys. Application writes must preserve exact revision conditions. */
export const files = sqliteTable(
	"files",
	{
		path: text("path"),
		/** Unicode lowercase of the NFC path. Only non-deleted rows reserve this key. */
		pathKey: text("path_key").notNull(),
		/** Per-path revision that continues across delete and recreate operations. */
		rev: integer("rev").notNull(),
		/** Sequence of the vault-global change that produced this current row. */
		seq: integer("seq").notNull(),
		/** SHA-256 content hash, or an empty string for a tombstone. */
		hash: text("hash").notNull(),
		size: integer("size").notNull(),
		kind: text("kind").notNull(),
		/** Inline text payload. Application writes use the blob reference instead for blob rows. */
		content: text("content"),
		/** Content-addressed reference for blob rows. The reference alone does not prove external-byte integrity. */
		blobHash: text("blob_hash"),
		/** Immediate destination retained on rename tombstones for stale-write diagnostics. */
		renamedTo: text("renamed_to"),
		deleted: integer("deleted").notNull().default(0),
		updatedAt: integer("updated_at").notNull(),
		origin: text("origin").notNull(),
	},
	(table) => [
		check("files_kind_check", sql`${table.kind} IN ('text', 'blob')`),
		uniqueIndex("files_live_key")
			.on(table.pathKey)
			.where(sql`${table.deleted} = 0`),
		index("files_key").on(table.pathKey),
		primaryKey({ columns: [table.path] }),
	],
);

/** Stores retained path revisions under a composite identity. Retention must preserve export-pinned revisions. Bootstrap creates structure but does not prune history. */
export const revisions = sqliteTable(
	"revisions",
	{
		path: text("path").notNull(),
		rev: integer("rev").notNull(),
		hash: text("hash").notNull(),
		size: integer("size").notNull(),
		kind: text("kind").notNull(),
		/** Historical inline payload. Null does not authorize replacement with newer content. */
		content: text("content"),
		/** Historical content reference. Readers must use this revision, not a current-row substitute. */
		blobHash: text("blob_hash"),
		deleted: integer("deleted").notNull(),
		origin: text("origin").notNull(),
		at: integer("at").notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.path, table.rev] }),
		/**
		 * Retention selects the oldest revisions in the order `(at, path, rev)`. The index holds
		 * the complete order and identity, so one batch reads only the entries that it selects.
		 */
		index("revisions_at").on(table.at, table.path, table.rev),
	],
);

/** Stores the vault-global feed sequence. Rename fields describe the source tombstone, not a second pending operation. */
export const changes = sqliteTable(
	"changes",
	{
		seq: integer("seq").primaryKey({ autoIncrement: true }).notNull(),
		op: text("op").notNull(),
		path: text("path").notNull(),
		rev: integer("rev").notNull(),
		hash: text("hash").notNull(),
		fromPath: text("from_path"),
		/** Source tombstone revision for a rename. Other operations have no source revision. */
		fromRev: integer("from_rev"),
		origin: text("origin").notNull(),
		at: integer("at").notNull(),
	},
	(table) => [
		check("changes_op_check", sql`${table.op} IN ('put', 'delete', 'rename')`),
		/** Feed reads and retention find the rows older than the 30-day cutoff by this index. */
		index("changes_at").on(table.at),
	],
);

/** Stores idempotency evidence under a client-scoped key. Application commits must publish the receipt with the corresponding authoritative mutation. */
export const receipts = sqliteTable(
	"receipts",
	{
		clientId: text("client_id").notNull(),
		key: text("key").notNull(),
		/** Hash of operation identity, precondition, and payload identity, not a content hash alone. */
		fingerprint: text("fingerprint").notNull(),
		status: integer("status").notNull(),
		body: text("body").notNull(),
		at: integer("at").notNull(),
	},
	(table) => [primaryKey({ columns: [table.clientId, table.key] })],
);

/** Identifies revisions protected by an export. Retention must consult these rows before removing history. Bootstrap does not run exports or retention. */
export const exportPins = sqliteTable(
	"export_pins",
	{
		exportId: text("export_id").notNull(),
		path: text("path").notNull(),
		rev: integer("rev").notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.exportId, table.path, table.rev] }),
		/** Retention asks whether any export pins one revision. The primary key starts with the export. */
		index("export_pins_revision").on(table.path, table.rev),
	],
);

/** Stores client identities independently of transport tokens. Client kinds use the frozen persisted spelling. */
export const clients = sqliteTable(
	"clients",
	{
		id: text("id"),
		name: text("name").notNull(),
		kind: text("kind").notNull(),
		createdAt: integer("created_at").notNull(),
		/** Nullable observation time. Absence is not evidence that a client is inactive. */
		lastSeenAt: integer("last_seen_at"),
	},
	(table) => [
		check(
			"clients_kind_check",
			sql`${table.kind} IN ('device', 'agent', 'app')`,
		),
		primaryKey({ columns: [table.id] }),
	],
);

/** Stores grant revocation evidence for authoritative authorization checks. The timestamp uses Unix milliseconds, not token expiry units. */
export const revokedGrants = sqliteTable(
	"revoked_grants",
	{
		grantId: text("grant_id"),
		at: integer("at").notNull(),
	},
	(table) => [primaryKey({ columns: [table.grantId] })],
);

/** Persist admission ownership across reserved, active, and uncertain states. Deadlines use original Unix milliseconds. Expired rows still count until bounded cleanup removes them. */
export const operationAdmissions = sqliteTable(
	"operation_admissions",
	{
		id: text("id").primaryKey().notNull(),
		clientId: text("client_id").notNull(),
		grantId: text("grant_id").notNull(),
		epoch: text("epoch").notNull(),
		fingerprint: text("fingerprint").notNull(),
		admittedAt: integer("admitted_at").notNull(),
		expiresAt: integer("expires_at").notNull(),
		state: text("state").notNull(),
		/**
		 * Authenticated Worker route that created the row (schema 15). `NULL` marks a legacy row
		 * from before the migration, with an unknown route. The runtime DDL adds the
		 * `IN ('mcp','rest')` check, which Drizzle Kit cannot express in an added column.
		 */
		route: text("route", { enum: ["mcp", "rest"] }),
	},
	(table) => [
		check(
			"operation_admissions_state_check",
			sql`${table.state} IN ('reserved', 'active', 'uncertain')`,
		),
		index("operation_admissions_client_expiry").on(
			table.clientId,
			table.expiresAt,
		),
		index("operation_admissions_expiry").on(table.expiresAt),
	],
);

/** Links each client-scoped idempotency key to its exact retained admission owner. Admission deletion cascades claim removal. */
export const mutationClaims = sqliteTable(
	"mutation_claims",
	{
		clientId: text("client_id").notNull(),
		key: text("key").notNull(),
		admissionId: text("admission_id")
			.notNull()
			.references(() => operationAdmissions.id, { onDelete: "cascade" }),
	},
	(table) => [
		primaryKey({ columns: [table.clientId, table.key] }),
		uniqueIndex("mutation_claims_admission").on(table.admissionId),
	],
);

/** Stores referenced content hashes and byte sizes. These rows describe references, not proof that external bytes exist or match their hash. */
export const blobRefs = sqliteTable(
	"blob_refs",
	{
		hash: text("hash"),
		size: integer("size").notNull(),
		firstRefAt: integer("first_ref_at").notNull(),
	},
	(table) => [primaryKey({ columns: [table.hash] })],
);

/** Holds hashes fenced from publication until their exact R2 delete succeeds. */
export const blobGc = sqliteTable(
	"blob_gc",
	{
		hash: text("hash").notNull(),
		size: integer("size").notNull(),
		markedAt: integer("marked_at").notNull(),
	},
	(table) => [primaryKey({ columns: [table.hash] })],
);

/** Reserves the frozen export bookkeeping fields. Nullable fields do not prove completion or success. Bootstrap does not interpret export progress. */
export const exports = sqliteTable(
	"exports",
	{
		id: text("id"),
		startedAt: integer("started_at"),
		finishedAt: integer("finished_at"),
		status: text("status"),
		headSeq: integer("head_seq"),
		callsThisHour: integer("calls_this_hour"),
		hourStartedAt: integer("hour_started_at"),
		commitSha: text("commit_sha"),
		error: text("error"),
	},
	(table) => [primaryKey({ columns: [table.id] })],
);

/** Persists one resumable packed export and its ZIP32/multipart checkpoint. The partial part is under 5 MiB. */
export const packedExports = sqliteTable(
	"packed_exports",
	{
		id: text("id").notNull(),
		epoch: text("epoch").notNull(),
		createdAt: text("created_at").notNull(),
		headSeq: integer("head_seq").notNull(),
		status: text("status").notNull(),
		objectKey: text("object_key").notNull(),
		startedAt: integer("started_at").notNull(),
		finishedAt: integer("finished_at"),
		size: integer("size"),
		uploadId: text("upload_id"),
		zipState: text("zip_state").notNull(),
		manifestSize: integer("manifest_size").notNull(),
		completedParts: text("completed_parts").notNull(),
		error: text("error"),
	},
	(table) => [
		check(
			"packed_exports_status_check",
			sql`${table.status} IN ('queued', 'uploading', 'complete', 'failed')`,
		),
		uniqueIndex("packed_exports_identity").on(table.epoch, table.createdAt),
		primaryKey({ columns: [table.id] }),
	],
);

/** Captures current-file metadata under one export identity while export_pins preserve exact revisions. */
export const packedExportFiles = sqliteTable(
	"packed_export_files",
	{
		exportId: text("export_id").notNull(),
		ordinal: integer("ordinal").notNull(),
		path: text("path").notNull(),
		rev: integer("rev").notNull(),
		hash: text("hash").notNull(),
		size: integer("size").notNull(),
		sourceType: text("source_type").notNull(),
	},
	(table) => [
		check(
			"packed_export_files_source_type_check",
			sql`${table.sourceType} IN ('revision_text', 'revision_blob', 'snapshot_text', 'snapshot_blob')`,
		),
		primaryKey({ columns: [table.exportId, table.ordinal] }),
		uniqueIndex("packed_export_files_path").on(table.exportId, table.path),
	],
);

/** Maps SQLite blob driver bytes to Uint8Array without copying or changing the SQL type. */
const packedExportChunkData = customType<{
	data: Uint8Array;
	driverData: ArrayBuffer | Uint8Array;
}>({
	dataType: () => "blob",
	toDriver: (value) => value,
	fromDriver: (value) =>
		value instanceof ArrayBuffer ? new Uint8Array(value) : value,
});

/** Stores bounded manifest, pending multipart, and frozen fallback-source bytes. */
export const packedExportChunks = sqliteTable(
	"packed_export_chunks",
	{
		exportId: text("export_id").notNull(),
		kind: text("kind").notNull(),
		ordinal: integer("ordinal").notNull(),
		data: packedExportChunkData("data").notNull(),
	},
	(table) => [
		check(
			"packed_export_chunks_kind_check",
			sql`${table.kind} IN ('manifest', 'pending', 'source')`,
		),
		check(
			"packed_export_chunks_data_size_check",
			sql.raw(`length(data) <= ${PACKED_EXPORT_CHUNK_DATA_BYTES}`),
		),
		primaryKey({ columns: [table.exportId, table.kind, table.ordinal] }),
	],
);

/**
 * Memory projects (schema 11). `project_id` is opaque and never reused. `display_path` is the
 * `<host>/<org>/<repo>` folder label from the first enrollment. It stays stable on rename and is
 * never given to another project. `suspended` disables every memory operation of the project.
 */
export const memoryProjects = sqliteTable(
	"memory_projects",
	{
		projectId: text("project_id").primaryKey().notNull(),
		displayPath: text("display_path").notNull(),
		state: text("state").notNull(),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [
		check(
			"memory_projects_state_check",
			sql`${table.state} IN ('active', 'suspended')`,
		),
		uniqueIndex("memory_projects_display_path").on(table.displayPath),
	],
);

/**
 * Owner-approved remote aliases. `remote_key` is the case-folded normalized remote. A withdrawn
 * alias keeps its row, so the key never binds silently to another project.
 */
export const memoryAliases = sqliteTable(
	"memory_aliases",
	{
		remoteKey: text("remote_key").primaryKey().notNull(),
		projectId: text("project_id").notNull(),
		display: text("display").notNull(),
		state: text("state").notNull(),
		/**
		 * Withdrawal generation. Each withdrawal adds 1. An enrollment keeps the generation it
		 * saw, so a grant from before a withdrawal never works again, even after re-approval.
		 */
		generation: integer("generation").notNull(),
		approvedAt: integer("approved_at").notNull(),
		withdrawnAt: integer("withdrawn_at"),
	},
	(table) => [
		check(
			"memory_aliases_state_check",
			sql`${table.state} IN ('active', 'withdrawn')`,
		),
		index("memory_aliases_project").on(table.projectId),
	],
);

/**
 * Consent-time memory enrollment: the issuance-matrix role and, for recall and adapter roles,
 * the bound project and pinned remote key. An importer has no project.
 */
export const memoryEnrollments = sqliteTable(
	"memory_enrollments",
	{
		consentId: text("consent_id").primaryKey().notNull(),
		clientId: text("client_id").notNull(),
		ownerSubject: text("owner_subject").notNull(),
		role: text("role").notNull(),
		projectId: text("project_id"),
		remoteKey: text("remote_key"),
		/** Alias withdrawal generation at enrollment. It must equal the alias generation now. */
		aliasGeneration: integer("alias_generation"),
		createdAt: integer("created_at").notNull(),
	},
	(table) => [
		check(
			"memory_enrollments_role_check",
			sql`(${table.role} = 'importer' AND ${table.projectId} IS NULL AND ${table.remoteKey} IS NULL AND ${table.aliasGeneration} IS NULL) OR (${table.role} IN ('recall', 'adapter') AND ${table.projectId} IS NOT NULL AND ${table.remoteKey} IS NOT NULL AND ${table.aliasGeneration} IS NOT NULL)`,
		),
	],
);

/** Links each registered memory grant to its enrollment. Revocation stays in `revoked_grants`. */
export const memoryGrants = sqliteTable(
	"memory_grants",
	{
		grantId: text("grant_id").primaryKey().notNull(),
		clientId: text("client_id").notNull(),
		consentId: text("consent_id").notNull(),
		createdAt: integer("created_at").notNull(),
		lastUsedAt: integer("last_used_at"),
	},
	(table) => [index("memory_grants_consent").on(table.consentId)],
);

/**
 * Authority ledger: enrollment-bound memory IDs, ID-to-path bindings, head transitions and
 * withdrawal markers. `scope` is a project ID or `general`. `fingerprint` is the scope-bound
 * exact-duplicate hash. Only memory transactions change it, never a frontmatter edit.
 */
export const memoryLedger = sqliteTable(
	"memory_ledger",
	{
		scope: text("scope").notNull(),
		memoryId: text("memory_id").notNull(),
		path: text("path").notNull(),
		headRev: integer("head_rev"),
		state: text("state").notNull(),
		supersedes: text("supersedes"),
		fingerprint: text("fingerprint").notNull(),
		ledgerRev: integer("ledger_rev").notNull(),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.scope, table.memoryId] }),
		check(
			"memory_ledger_state_check",
			sql`${table.state} IN ('current', 'superseded', 'retired', 'withdrawn', 'suppressed')`,
		),
		uniqueIndex("memory_ledger_path").on(table.path),
		uniqueIndex("memory_ledger_current_fingerprint")
			.on(table.scope, table.fingerprint)
			.where(sql`${table.state} = 'current'`),
		index("memory_ledger_fingerprint").on(table.scope, table.fingerprint),
	],
);

/**
 * Current-only recall projection, a disposable copy of live Markdown joined to the ledger.
 * Recall reads one scope range of the primary key. `condition` and `conclusion` hold at most
 * 1 KiB UTF-8 together. `rev` and `epoch` form the live ETag that recall checks again.
 */
export const memoryRegistry = sqliteTable(
	"memory_registry",
	{
		scope: text("scope").notNull(),
		memoryId: text("memory_id").notNull(),
		path: text("path").notNull(),
		epoch: text("epoch").notNull(),
		rev: integer("rev").notNull(),
		kind: text("kind").notNull(),
		condition: text("condition").notNull(),
		conclusion: text("conclusion").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [primaryKey({ columns: [table.scope, table.memoryId] })],
);

/**
 * Memory capture receipts, 30 days, keyed by `(client_id, key)`. `grant_id` must match the
 * caller on replay. `fingerprint` binds the payload. `body` is the stored response.
 */
export const memoryReceipts = sqliteTable(
	"memory_receipts",
	{
		clientId: text("client_id").notNull(),
		key: text("key").notNull(),
		grantId: text("grant_id").notNull(),
		fingerprint: text("fingerprint").notNull(),
		status: integer("status").notNull(),
		body: text("body").notNull(),
		at: integer("at").notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.clientId, table.key] }),
		index("memory_receipts_at").on(table.at),
	],
);

/** Unpublished adapter facts. The project controls admission, not the destination hint. Times use Unix milliseconds. */
export const memoryImportItems = sqliteTable(
	"memory_import_items",
	{
		itemId: text("item_id").primaryKey().notNull(),
		projectId: text("project_id").notNull(),
		grantId: text("grant_id").notNull(),
		clientId: text("client_id").notNull(),
		fingerprint: text("fingerprint").notNull(),
		kind: text("kind").notNull(),
		condition: text("condition").notNull(),
		learning: text("learning").notNull(),
		origin: text("origin").notNull(),
		scopeHint: text("scope_hint").notNull(),
		createdAt: integer("created_at").notNull(),
		expiresAt: integer("expires_at").notNull(),
	},
	(table) => [
		check(
			"memory_import_items_kind_check",
			sql`${table.kind} IN ('decision', 'convention', 'incident', 'procedure')`,
		),
		check(
			"memory_import_items_hint_check",
			sql`${table.scopeHint} IN ('project', 'general')`,
		),
		uniqueIndex("memory_import_items_project_fingerprint").on(
			table.projectId,
			table.fingerprint,
		),
		index("memory_import_items_grant_created").on(
			table.grantId,
			table.createdAt,
		),
	],
);

/** Project conflict records of stale replacements. At most 32 `open` rows per project. */
export const memoryConflicts = sqliteTable(
	"memory_conflicts",
	{
		conflictId: text("conflict_id").primaryKey().notNull(),
		projectId: text("project_id").notNull(),
		path: text("path").notNull(),
		state: text("state").notNull(),
		clientId: text("client_id").notNull(),
		key: text("key").notNull(),
		createdAt: integer("created_at").notNull(),
		resolvedAt: integer("resolved_at"),
	},
	(table) => [
		check(
			"memory_conflicts_state_check",
			sql`${table.state} IN ('open', 'resolved')`,
		),
		index("memory_conflicts_project_state").on(table.projectId, table.state),
	],
);

/** Superseded and retired notes per project. At most 512 rows per project. Never pruned automatically. */
export const memoryArchive = sqliteTable(
	"memory_archive",
	{
		projectId: text("project_id").notNull(),
		memoryId: text("memory_id").notNull(),
		path: text("path").notNull(),
		archivedAt: integer("archived_at").notNull(),
	},
	(table) => [primaryKey({ columns: [table.projectId, table.memoryId] })],
);

/** Owner-visible memory issues: invalid, duplicate, unbound or suppressed records and refusals. */
export const memoryIssues = sqliteTable(
	"memory_issues",
	{
		issueId: text("issue_id").primaryKey().notNull(),
		kind: text("kind").notNull(),
		scope: text("scope"),
		subject: text("subject"),
		state: text("state").notNull(),
		createdAt: integer("created_at").notNull(),
		resolvedAt: integer("resolved_at"),
	},
	(table) => [
		check(
			"memory_issues_state_check",
			sql`${table.state} IN ('open', 'resolved')`,
		),
		index("memory_issues_state_created").on(table.state, table.createdAt),
	],
);

/**
 * Transactional outbox of the semantic index: one row per external vector ID that can exist.
 * The memory commit writes `desired` in the same transaction. The indexer closes an obligation
 * only while `obligation_generation` still matches. A `present` row with an even generation was
 * opened one time again for its local vector (see `reopenForLocalVector`). Counts of in-flight
 * and uncertain external operations gate a verified delete.
 */
export const memoryVectorState = sqliteTable(
	"memory_vector_state",
	{
		vectorId: text("vector_id").primaryKey().notNull(),
		scope: text("scope").notNull(),
		memoryId: text("memory_id").notNull(),
		epoch: text("epoch").notNull(),
		rev: integer("rev").notNull(),
		modelGeneration: integer("model_generation").notNull(),
		desired: text("desired").notNull(),
		obligationGeneration: integer("obligation_generation").notNull(),
		inflightOps: integer("inflight_ops").notNull(),
		uncertainOps: integer("uncertain_ops").notNull(),
		confirmedState: text("confirmed_state").notNull(),
		reconcileState: text("reconcile_state").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [
		check(
			"memory_vector_state_desired_check",
			sql`${table.desired} IN ('present', 'absent')`,
		),
		check(
			"memory_vector_state_confirmed_check",
			sql`${table.confirmedState} IN ('present', 'absent', 'unknown')`,
		),
		check(
			"memory_vector_state_reconcile_check",
			sql`${table.reconcileState} IN ('open', 'settled')`,
		),
		index("memory_vector_state_reconcile").on(table.reconcileState),
		index("memory_vector_state_memory").on(table.scope, table.memoryId),
	],
);

/** Bytes of one stored local vector: 1024 dimensions of 4 bytes. */
export const MEMORY_LOCAL_VECTOR_BYTES = 4_096;

/** Maps SQLite blob driver bytes to a Float32Array in platform byte order (little-endian). */
const localVectorData = customType<{
	data: Float32Array;
	driverData: ArrayBuffer | Uint8Array;
}>({
	dataType: () => "blob",
	toDriver: (value) =>
		new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
	fromDriver: (value) =>
		new Float32Array(
			value instanceof ArrayBuffer ? value : new Uint8Array(value).buffer,
		),
});

/**
 * Local vectors of current memory records (schema 20), at most one per record. Recall compares
 * the query with them, because the index can serve an accepted vector minutes later. `vector`
 * has length one. The indexer writes a row after the embedding. The commit that retires the
 * vector `vector_id` deletes the row. `epoch`, `rev` and `model_generation` name the embedded
 * revision, so recall can refuse a row that does not match the live record.
 */
export const memoryLocalVectors = sqliteTable(
	"memory_local_vectors",
	{
		scope: text("scope").notNull(),
		memoryId: text("memory_id").notNull(),
		vectorId: text("vector_id").notNull(),
		epoch: text("epoch").notNull(),
		rev: integer("rev").notNull(),
		modelGeneration: integer("model_generation").notNull(),
		vector: localVectorData("vector").notNull(),
	},
	(table) => [
		check(
			"memory_local_vectors_size_check",
			sql.raw(`length(vector) = ${MEMORY_LOCAL_VECTOR_BYTES}`),
		),
		primaryKey({ columns: [table.scope, table.memoryId] }),
	],
);

/**
 * Admitted capture operations per memory grant and host session (schema 13). `admitted` counts
 * the operations that stored a receipt. A replay and a refusal do not count. The server refuses
 * a new operation of a session at 32. Retention deletes rows older than 30 days by `updated_at`.
 */
export const memoryCaptureSessions = sqliteTable(
	"memory_capture_sessions",
	{
		grantId: text("grant_id").notNull(),
		sessionId: text("session_id").notNull(),
		admitted: integer("admitted").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.grantId, table.sessionId] }),
		check(
			"memory_capture_sessions_admitted_check",
			sql`${table.admitted} >= 0`,
		),
		index("memory_capture_sessions_updated").on(table.updatedAt),
	],
);

/**
 * Recall counts per memory grant and host session (schema 16). `turn` is the latest host turn
 * of the session. `turn_automatic` holds the recalls that the host started in that turn: 1 for the
 * automatic recall plus 2 for each work recall. `turn_deliberate` counts the deliberate ones.
 * `total` counts the used recall places of the session, and one place comes back every 30 seconds.
 * `updated_at` is the start of the current 30 seconds, so it is at most 30 seconds before the last
 * admitted recall. A refusal does not count. The memory MCP endpoint uses one session per grant and
 * UTC hour. Retention deletes rows older than 30 days by `updated_at`.
 */
export const memoryRecallSessions = sqliteTable(
	"memory_recall_sessions",
	{
		grantId: text("grant_id").notNull(),
		sessionId: text("session_id").notNull(),
		turn: integer("turn").notNull(),
		turnAutomatic: integer("turn_automatic").notNull(),
		turnDeliberate: integer("turn_deliberate").notNull(),
		total: integer("total").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [
		primaryKey({ columns: [table.grantId, table.sessionId] }),
		check(
			"memory_recall_sessions_counts_check",
			sql`${table.turn} >= 0 AND ${table.turnAutomatic} >= 0 AND ${table.turnDeliberate} >= 0 AND ${table.total} >= 0`,
		),
		index("memory_recall_sessions_updated").on(table.updatedAt),
	],
);

/**
 * Sliding 60-second recall window per memory grant (schema 16): one row per admitted recall,
 * `at` in Unix milliseconds. Each admission first deletes the rows of its grant older than 60
 * seconds, so the table holds at most 60 rows per grant.
 */
export const memoryRecallWindow = sqliteTable(
	"memory_recall_window",
	{
		id: integer("id").primaryKey().notNull(),
		grantId: text("grant_id").notNull(),
		at: integer("at").notNull(),
	},
	(table) => [
		index("memory_recall_window_grant_at").on(table.grantId, table.at),
	],
);

/**
 * External calls of the semantic path to Workers AI or Vectorize (schema 18): one row per call,
 * written before the call starts and deleted when the call settles, in time or late. `state` is
 * `active` while the Vault waits and `unconfirmed` after the Vault stopped waiting at a deadline.
 * A timeout frees nothing: an `unconfirmed` row stays until its call settles. At most four
 * `unconfirmed` rows per vault keep the semantic path and the indexer on. `instance_id` names the
 * Vault instance that started the call. A row of an older instance can never settle, so the Vault
 * deletes it 60 seconds after `started_at` (Unix milliseconds). `vector_id` names the vector of an
 * upsert, delete or get, and is `NULL` for an embedding or a query.
 */
export const memoryExternalCalls = sqliteTable(
	"memory_external_calls",
	{
		callId: text("call_id").primaryKey().notNull(),
		kind: text("kind").notNull(),
		vectorId: text("vector_id"),
		instanceId: text("instance_id").notNull(),
		state: text("state").notNull(),
		startedAt: integer("started_at").notNull(),
	},
	(table) => [
		check(
			"memory_external_calls_kind_check",
			sql`${table.kind} IN ('embed', 'query', 'upsert', 'delete', 'get')`,
		),
		check(
			"memory_external_calls_state_check",
			sql`${table.state} IN ('active', 'unconfirmed')`,
		),
		index("memory_external_calls_state").on(table.state),
	],
);

/**
 * Semantic budget use per UTC period (schema 18). `period` is `day:YYYY-MM-DD` or
 * `month:YYYY-MM`. `recalls` counts recalls that reserved the semantic path. `embeddings` counts
 * record embeddings of the indexer. `queried_dimensions` and `stored_dimensions` count vector
 * dimensions sent to Vectorize queries and upserts. A reservation is written before the external
 * call and never given back. Retention deletes day rows after 40 days and month rows after 400
 * days, by `updated_at` (Unix milliseconds).
 */
export const memorySemanticUse = sqliteTable(
	"memory_semantic_use",
	{
		period: text("period").primaryKey().notNull(),
		recalls: integer("recalls").notNull(),
		embeddings: integer("embeddings").notNull(),
		queriedDimensions: integer("queried_dimensions").notNull(),
		storedDimensions: integer("stored_dimensions").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [
		check(
			"memory_semantic_use_counts_check",
			sql`${table.recalls} >= 0 AND ${table.embeddings} >= 0 AND ${table.queriedDimensions} >= 0 AND ${table.storedDimensions} >= 0`,
		),
		index("memory_semantic_use_updated").on(table.updatedAt),
	],
);

/**
 * Signed one-use attachment transfer grants (schema 14). `token_hash` is the SHA-256 hex digest of
 * the capability token; the token itself is never stored. `client_id`, `grant_id`, and `scopes`
 * (space-separated, sorted) are the issuing authorization context, which every use checks again.
 * An `upload` grant binds the create-only `path`, `epoch`, declared `hash`, and `size`; `etag` is
 * the stored receipt ETag after the commit and `NULL` before. A `download` grant binds the exact
 * `etag` that the read observed. `state` moves once from `open` to `used`. Times are Unix
 * milliseconds. Rows past `expires_at` are dead and are pruned when the next grant is issued.
 */
export const transferGrants = sqliteTable(
	"transfer_grants",
	{
		tokenHash: text("token_hash").primaryKey(),
		kind: text("kind", { enum: ["upload", "download"] }).notNull(),
		clientId: text("client_id").notNull(),
		grantId: text("grant_id").notNull(),
		scopes: text("scopes").notNull(),
		path: text("path").notNull(),
		epoch: text("epoch").notNull(),
		hash: text("hash").notNull(),
		size: integer("size").notNull(),
		etag: text("etag"),
		state: text("state", { enum: ["open", "used"] }).notNull(),
		createdAt: integer("created_at").notNull(),
		expiresAt: integer("expires_at").notNull(),
		usedAt: integer("used_at"),
		/**
		 * Folder-guide records of an upload grant (schema 17), as a JSON array. It holds the
		 * `{epoch, path, rev}` of each guide in the live chain of `path` when the grant passed the
		 * write gate at issue. At most 8, nearest the root first. `[]` when no gate ran or the
		 * chain was empty.
		 * A download grant stores `NULL`. `NULL` on an upload grant marks a legacy row from before
		 * schema 17 and reads as an empty record set.
		 */
		guideRecords: text("guide_records"),
	},
	(table) => [
		check(
			"transfer_grants_kind_check",
			sql`${table.kind} IN ('upload', 'download')`,
		),
		check(
			"transfer_grants_state_check",
			sql`${table.state} IN ('open', 'used')`,
		),
		check(
			"transfer_grants_size_check",
			sql`${table.size} >= 0 AND (${table.kind} = 'download' OR ${table.size} > 0)`,
		),
		index("transfer_grants_client_expiry").on(table.clientId, table.expiresAt),
		index("transfer_grants_expiry").on(table.expiresAt),
	],
);

/**
 * Owner state of memory (schema 12): one row, `singleton` = 1. `owner_revision` covers
 * projects, aliases, grant controls and the semantic budget. Every owner change adds 1 to it in
 * the same transaction. An absent row reads as revision 0. Since schema 19, the two budget
 * columns have no effect: `memory_semantic_budget` holds the owner budget.
 */
export const memoryOwnerState = sqliteTable(
	"memory_owner_state",
	{
		singleton: integer("singleton").primaryKey().notNull(),
		ownerRevision: integer("owner_revision").notNull(),
		dailyRecalls: integer("daily_recalls").notNull(),
		monthlyRecalls: integer("monthly_recalls").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [
		check("memory_owner_state_singleton_check", sql`${table.singleton} = 1`),
		check(
			"memory_owner_state_budget_check",
			sql`${table.dailyRecalls} >= 0 AND ${table.dailyRecalls} <= ${table.monthlyRecalls}`,
		),
	],
);

/**
 * Semantic budget that the owner set (schema 19): one row, `singleton` = 1, in recalls per UTC
 * day and month. An absent row means that the owner never set a budget, so the default applies.
 * A stored `0` is an owner decision and turns semantic work off.
 */
export const memorySemanticBudget = sqliteTable(
	"memory_semantic_budget",
	{
		singleton: integer("singleton").primaryKey().notNull(),
		dailyRecalls: integer("daily_recalls").notNull(),
		monthlyRecalls: integer("monthly_recalls").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [
		check(
			"memory_semantic_budget_singleton_check",
			sql`${table.singleton} = 1`,
		),
		check(
			"memory_semantic_budget_values_check",
			sql`${table.dailyRecalls} >= 0 AND ${table.dailyRecalls} <= ${table.monthlyRecalls}`,
		),
	],
);

/**
 * Server-side kill switches per memory grant (schema 12). An absent row means both switches
 * are on. `0` is off and `1` is on.
 */
export const memoryGrantControls = sqliteTable(
	"memory_grant_controls",
	{
		grantId: text("grant_id").primaryKey().notNull(),
		captureEnabled: integer("capture_enabled").notNull(),
		recallEnabled: integer("recall_enabled").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [
		check(
			"memory_grant_controls_flags_check",
			sql`${table.captureEnabled} IN (0, 1) AND ${table.recallEnabled} IN (0, 1)`,
		),
	],
);

/**
 * Current owner console grant per OAuth client (schema 12). A new owner grant replaces the row
 * and removes the client grant record of the previous owner grant in the same transaction. So
 * repeated owner approvals keep at most one owner grant per client in `client_grants`.
 */
export const memoryOwnerGrants = sqliteTable(
	"memory_owner_grants",
	{
		clientId: text("client_id").primaryKey().notNull(),
		grantId: text("grant_id").notNull(),
		createdAt: integer("created_at").notNull(),
	},
	(table) => [uniqueIndex("memory_owner_grants_grant").on(table.grantId)],
);

/**
 * Receipts of owner record deletions (schema 12). `body` holds the canonical deletion receipt
 * JSON, with the erasure state per destination. The deletion behavior that writes these rows
 * comes after the memory record writers.
 */
export const memoryDeletionReceipts = sqliteTable("memory_deletion_receipts", {
	receiptId: text("receipt_id").primaryKey().notNull(),
	previewHash: text("preview_hash").notNull(),
	body: text("body").notNull(),
	createdAt: integer("created_at").notNull(),
});

/**
 * Defines the hourly measurement history: one row for each UTC hour that has an observation.
 * The application validates `value`, deletes a row 30 days after its hour, and never reads the
 * table for a sync decision.
 */
export const measurementHours = sqliteTable("measurement_hours", {
	/** Start of the UTC hour in Unix milliseconds. It is the row key. */
	hourStart: integer("hour_start").primaryKey().notNull(),
	/** JSON text of one `MeasurementHourSchema` value of the protocol package. */
	value: text("value").notNull(),
});

/** Gives the synchronous Drizzle adapter its canonical relational models. Engine-specific FTS remains outside this model collection. */
export const vaultSchema = {
	meta,
	files,
	revisions,
	changes,
	receipts,
	exportPins,
	clients,
	revokedGrants,
	blobRefs,
	blobGc,
	exports,
	operationAdmissions,
	mutationClaims,
	packedExports,
	packedExportFiles,
	packedExportChunks,
	memoryProjects,
	memoryAliases,
	memoryEnrollments,
	memoryGrants,
	memoryLedger,
	memoryRegistry,
	memoryReceipts,
	memoryImportItems,
	memoryConflicts,
	memoryArchive,
	memoryIssues,
	memoryVectorState,
	memoryLocalVectors,
	memoryOwnerState,
	memoryGrantControls,
	memoryOwnerGrants,
	memoryDeletionReceipts,
	memoryCaptureSessions,
	memoryRecallSessions,
	memoryRecallWindow,
	memoryExternalCalls,
	memorySemanticUse,
	memorySemanticBudget,
	transferGrants,
	measurementHours,
};
