/**
 * Owner memory administration contracts (OAB-76.6). The owner reaches them through the web page
 * `/owner/memory` behind Cloudflare Access, or through the owner console resource
 * `<SERVICE_ORIGIN>/console` with the `owner:memory` scope. A vault token or a memory token never
 * reaches them. Every owner change names the exact revision that
 * the owner observed.
 * @packageDocumentation
 */
import { EpochSchema } from "@protocol/schemas/etag";
import {
	MemoryIdSchema,
	MemoryOwnerOverviewSchema,
	MemoryProjectIdSchema,
	MemoryRemoteKeySchema,
	MemoryRoleSchema,
} from "@protocol/schemas/memory";
import { MemoryCandidateFields } from "@protocol/schemas/memory-candidate";
import * as z from "zod";

/** The only scope of the owner console resource. It never appears in a vault or memory grant. */
export const OwnerScopeSchema = z.enum(["owner:memory"]);

/**
 * Life of an owner console access token, in seconds. The server issues no refresh token, so
 * the owner approves again in the browser after this time.
 */
export const MEMORY_OWNER_TOKEN_TTL_SECONDS = 900;

/** Largest semantic budget value that the owner can set, per period. */
export const MEMORY_SEMANTIC_BUDGET_MAX = 1_000_000;

/** Most live memory grants that one owner state lists. */
export const MEMORY_OWNER_GRANT_LIST_MAX = 256;

/** Most records that one explicit selection or promotion names. */
export const MEMORY_RECORD_SELECTION_MAX = 64;

/**
 * Most records that one deletion preview or request covers. It holds one pilot project:
 * 128 active entries, 512 archived notes, 32 conflicts, with room to spare.
 */
export const MEMORY_DELETION_ITEMS_MAX = 1_024;

/**
 * Provider-verified identity of an owner console request: client, grant, and the owner scope.
 * A vault or memory scope fails, so this context never authorizes another resource.
 */
export const MemoryOwnerAuthorizationContextSchema = z
	.object({
		client_id: z.string().min(1).max(2048),
		grant_id: z.string().min(1).max(2048),
		scopes: z.tuple([z.literal("owner:memory")]),
	})
	.strict();

/** Owner revision of the memory authority: projects, aliases, grant controls and budget. */
export const MemoryOwnerRevisionSchema = z.number().int().nonnegative().safe();

/** Count of semantic recalls for one period. `0` turns semantic work off for that period. */
const BudgetValueSchema = z
	.number()
	.int()
	.min(0)
	.max(MEMORY_SEMANTIC_BUDGET_MAX)
	.default(0);

/**
 * Global semantic budget in recalls per UTC day and per UTC month. The server applies its default
 * until the owner sets a number. Zero means no semantic work: recall is
 * literal-only and indexing pauses. The daily value cannot exceed the monthly value.
 */
export const MemorySemanticBudgetSchema = z
	.object({
		daily_recalls: BudgetValueSchema,
		monthly_recalls: BudgetValueSchema,
	})
	.strict()
	.refine((budget) => budget.daily_recalls <= budget.monthly_recalls, {
		message: "The daily budget cannot exceed the monthly budget",
	});

/**
 * Server-side kill switches of one memory grant. A grant without a stored row has both on.
 * Recall off refuses the handshake. Capture off refuses capture.
 */
export const MemoryGrantControlsSchema = z
	.object({
		capture_enabled: z.boolean(),
		recall_enabled: z.boolean(),
	})
	.strict();

/** One live memory grant in the owner state. */
export const MemoryOwnerGrantSchema = MemoryGrantControlsSchema.safeExtend({
	grant_id: z.string().min(1).max(2048),
	client_id: z.string().min(1).max(2048),
	/** Stored client name, unescaped. A client must render it as text. */
	client_name: z.string().max(80),
	role: MemoryRoleSchema,
	/** Bound project, `null` for an importer. */
	project_id: MemoryProjectIdSchema.nullable(),
	/** Grant creation time in Unix milliseconds. */
	created_at: z.number().int().nonnegative().safe(),
	/** Last successful handshake in Unix milliseconds, `null` when the grant never connected. */
	last_used_at: z.number().int().nonnegative().safe().nullable(),
}).strict();

/**
 * Owner state of memory: the binding overview, every live grant with its controls, and the
 * semantic budget. It also holds the owner revision. Every owner action names that revision.
 */
export const MemoryOwnerStateSchema = MemoryOwnerOverviewSchema.safeExtend({
	owner_revision: MemoryOwnerRevisionSchema,
	grants: z.array(MemoryOwnerGrantSchema).max(MEMORY_OWNER_GRANT_LIST_MAX),
	budget: MemorySemanticBudgetSchema,
}).strict();

/**
 * Most open memory issues that the server records. At this cap it opens no other issue, only
 * one `issue_overflow` marker, so the open range of the issue index stays bounded.
 */
export const MEMORY_ISSUES_OPEN_MAX = 512;

/** Most issues that one owner issue list holds: the open cap plus the overflow marker. */
export const MEMORY_OWNER_ISSUE_LIST_MAX = MEMORY_ISSUES_OPEN_MAX + 1;

/**
 * Closed set of owner issue kinds that the memory projection and capture open.
 * - `oversized`: a bound note has more than 4,096 bytes, or is not text. It was not parsed.
 * - `invalid`: a bound note does not parse as a memory note.
 * - `mismatch`: an authority field (memory ID, scope, status, supersedes) differs from the ledger.
 * - `misnamed`: the file name of a bound note is not `<memory_id>.md`.
 * - `duplicate`: the fingerprint equals another current head in the same scope.
 * - `unbound`: a live file at a head location, or a move destination, has no ledger binding.
 * - `inactive`: a live file is at the path of a retired, superseded or withdrawn record.
 * - `index_debt`: the publication part of the outbox was full, so a head has no new vector row.
 * - `projection_error`: the projection failed. The vault write committed without memory rows.
 * - `configuration`: `SERVICE_ORIGIN` is unset, so the projection cannot form vector IDs.
 * - `issue_overflow`: the open issue cap was reached. Other issues are not recorded.
 * - `capacity`: a capture was refused at a memory capacity limit. The subject is
 *   `<project_id>:<limit>`.
 */
export const MemoryIssueKindSchema = z.enum([
	"oversized",
	"invalid",
	"mismatch",
	"misnamed",
	"duplicate",
	"unbound",
	"inactive",
	"index_debt",
	"projection_error",
	"configuration",
	"issue_overflow",
	"capacity",
]);

/**
 * One open memory issue. `scope` is a project ID, `general`, or `null` when no enrolled scope
 * owns the subject. `subject` is a path, a memory ID, `<project_id>:<limit>`, or a fixed name.
 * `first_seen` is the opening time in Unix milliseconds. A repeat of an open issue changes
 * nothing, so the server keeps no repeat count.
 */
export const MemoryOwnerIssueSchema = z
	.object({
		kind: MemoryIssueKindSchema,
		scope: z.union([MemoryProjectIdSchema, z.literal("general")]).nullable(),
		subject: z.string().min(1).max(1024),
		first_seen: z.number().int().nonnegative().safe(),
	})
	.strict();

/** Count of semantic recalls in one period. */
const UseCountSchema = z.number().int().nonnegative().safe();

/**
 * Semantic budget use: recalls in the current UTC day and month, and the recovery reserve
 * that the server holds back. The server sends `null` until it counts semantic use.
 */
export const MemoryBudgetUseSchema = z
	.object({
		today_recalls: UseCountSchema,
		month_recalls: UseCountSchema,
		recovery_reserve: UseCountSchema,
	})
	.strict();

/**
 * Body of `GET /console/v1/memory/issues`: the open memory issues, newest first, and the
 * semantic budget use. Opening or resolving an issue is not an owner change, so this read
 * carries no owner revision and no issue moves the owner revision.
 */
export const MemoryOwnerIssuesSchema = z
	.object({
		issues: z.array(MemoryOwnerIssueSchema).max(MEMORY_OWNER_ISSUE_LIST_MAX),
		budget_use: MemoryBudgetUseSchema.nullable(),
	})
	.strict();

/** Field that every owner action carries: the owner revision that the owner observed. */
const Expected = { expected_owner_revision: MemoryOwnerRevisionSchema };

/**
 * One owner action on the memory authority. The server applies it only at the current owner
 * revision (`expected_owner_revision`). It adds 1 to that revision in the same transaction.
 */
export const MemoryOwnerActionSchema = z.discriminatedUnion("action", [
	z
		.object({
			action: z.literal("withdraw_alias"),
			remote_key: MemoryRemoteKeySchema,
			...Expected,
		})
		.strict(),
	z
		.object({
			action: z.literal("set_project_state"),
			project_id: MemoryProjectIdSchema,
			state: z.enum(["active", "suspended"]),
			...Expected,
		})
		.strict(),
	z
		.object({
			action: z.literal("delete_project"),
			project_id: MemoryProjectIdSchema,
			...Expected,
		})
		.strict(),
	// `revoke_client` names a live memory grant, but it revokes the whole OAuth client that holds
	// it. Every grant of that client stops, the vault grants included.
	z
		.object({
			action: z.literal("revoke_client"),
			grant_id: z.string().min(1).max(2048),
			...Expected,
		})
		.strict(),
	z
		.object({
			action: z.literal("set_grant_controls"),
			grant_id: z.string().min(1).max(2048),
			capture_enabled: z.boolean(),
			recall_enabled: z.boolean(),
			...Expected,
		})
		.strict(),
	z
		.object({
			action: z.literal("set_semantic_budget"),
			budget: MemorySemanticBudgetSchema,
			...Expected,
		})
		.strict(),
	// `resolve_conflict` closes the record of one open conflict and frees its slot. It changes no
	// note, so both versions stay in the vault.
	z
		.object({
			action: z.literal("resolve_conflict"),
			conflict_id: MemoryIdSchema,
			...Expected,
		})
		.strict(),
]);

/** Result of an applied owner action: the new owner revision. */
export const MemoryOwnerActionResultSchema = z
	.object({ owner_revision: MemoryOwnerRevisionSchema })
	.strict();

/**
 * Owner console error codes and their HTTP status:
 * - 412 `stale_revision`: the owner revision changed. The body carries the current revision.
 * - 404 `not_found`: no such project, alias, live grant or open conflict. Also 404 `memory_disabled`.
 * - 409 `in_use`: the project still holds a live grant, an open conflict or memory records.
 * - 400 `invalid_request`. 501 `not_implemented`. 503 `unavailable`.
 */
export const MemoryOwnerErrorCodeSchema = z.enum([
	"stale_revision",
	"not_found",
	"in_use",
	"invalid_request",
	"not_implemented",
	"memory_disabled",
	"unavailable",
]);

/** Owner console error body. Only `stale_revision` carries the current owner revision. */
export const MemoryOwnerErrorSchema = z.union([
	z
		.object({
			error: z.literal("stale_revision"),
			message: z.string(),
			owner_revision: MemoryOwnerRevisionSchema,
		})
		.strict(),
	z
		.object({
			error: MemoryOwnerErrorCodeSchema.exclude(["stale_revision"]),
			message: z.string(),
		})
		.strict(),
]);

/** Most staged items that the owner can review and confirm together. */
export const MEMORY_IMPORT_SELECTION_MAX = 25;

/** One selection per staged ID. Only a confirmation carries the preview digest and general approval. */
export const MemoryImportSelectionSchema = z.strictObject({
	project: MemoryProjectIdSchema,
	epoch: EpochSchema,
	items: z
		.array(
			z.strictObject({
				id: MemoryIdSchema,
				destination: z.enum(["project", "general", "discard"]),
			}),
		)
		.min(1)
		.max(MEMORY_IMPORT_SELECTION_MAX)
		.refine(
			(items) => new Set(items.map((item) => item.id)).size === items.length,
		),
	binding: z
		.string()
		.regex(/^[0-9a-f]{64}$/)
		.optional(),
	confirm_general: z.boolean().optional(),
});

/** Checked owner form data. An absent binding never authorizes publication. */
export type MemoryImportSelection = z.infer<typeof MemoryImportSelectionSchema>;

/** Kind of a memory record. */
export const MemoryRecordKindSchema = MemoryCandidateFields.kind;

/** One memory record at the ledger revision that the owner observed. */
export const MemoryRecordRefSchema = z
	.object({
		memory_id: MemoryIdSchema,
		ledger_rev: z.number().int().nonnegative().safe(),
	})
	.strict();

/** Records of one project that the owner selects: all, one kind, or listed items. */
export const MemoryRecordSelectionSchema = z.discriminatedUnion("by", [
	z
		.object({ by: z.literal("project"), project_id: MemoryProjectIdSchema })
		.strict(),
	z
		.object({
			by: z.literal("kind"),
			project_id: MemoryProjectIdSchema,
			kind: MemoryRecordKindSchema,
		})
		.strict(),
	z
		.object({
			by: z.literal("items"),
			project_id: MemoryProjectIdSchema,
			items: z
				.array(MemoryRecordRefSchema)
				.min(1)
				.max(MEMORY_RECORD_SELECTION_MAX),
		})
		.strict(),
]);

/** Request for a deletion preview of one selection. It changes nothing. */
export const MemoryDeletionPreviewRequestSchema = z
	.object({ selection: MemoryRecordSelectionSchema })
	.strict();

/** SHA-256 hex hash of a canonical preview, which binds the confirmation to what the owner saw. */
const PreviewHashSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** Count of objects of one kind. */
const CountSchema = z.number().int().nonnegative().safe();

/**
 * Deletion preview: every selected record at its current ledger revision, and the count of
 * each object that the deletion removes or retires. Vectors are outbox rows that the deletion
 * sets to `absent`.
 */
export const MemoryDeletionPreviewSchema = z
	.object({
		preview_hash: PreviewHashSchema,
		epoch: EpochSchema,
		items: z
			.array(
				MemoryRecordRefSchema.safeExtend({
					scope: z.union([MemoryProjectIdSchema, z.literal("general")]),
					kind: MemoryRecordKindSchema,
				}).strict(),
			)
			.max(MEMORY_DELETION_ITEMS_MAX),
		counts: z
			.object({
				notes: CountSchema,
				revisions: CountSchema,
				vectors: CountSchema,
				receipts: CountSchema,
				conflicts: CountSchema,
				archive: CountSchema,
			})
			.strict(),
	})
	.strict();

/**
 * Confirmed deletion. The server deletes only when the preview hash, the epoch and every
 * ledger revision still match. Otherwise it deletes nothing.
 */
export const MemoryDeletionRequestSchema = z
	.object({
		preview_hash: PreviewHashSchema,
		epoch: EpochSchema,
		items: z.array(MemoryRecordRefSchema).min(1).max(MEMORY_DELETION_ITEMS_MAX),
	})
	.strict();

/** A place that can hold a copy of a deleted memory record. */
export const MemoryErasureDestinationSchema = z.enum([
	"notes",
	"revisions",
	"ledger",
	"registry",
	"vectors",
	"receipts",
	"conflicts",
	"archive",
	"backups",
	"device_copies",
]);

/** Erasure state of one destination. */
const ErasureEntrySchema = z.discriminatedUnion("state", [
	z
		.object({
			destination: MemoryErasureDestinationSchema.exclude(["device_copies"]),
			state: z.literal("verified"),
			count: CountSchema,
		})
		.strict(),
	z
		.object({
			destination: MemoryErasureDestinationSchema,
			/** The server started the removal and has no confirmation yet, such as a vector delete. */
			state: z.literal("pending"),
			count: CountSchema,
		})
		.strict(),
	z
		.object({
			destination: MemoryErasureDestinationSchema,
			/** A retention rule keeps the copy until this UTC date, such as the history floor. */
			state: z.literal("retained_until"),
			count: CountSchema,
			retained_until: z.iso.date(),
		})
		.strict(),
	z
		.object({
			destination: MemoryErasureDestinationSchema,
			/** The server cannot prove removal. An unreachable device copy is never verified. */
			state: z.literal("unverified"),
			count: CountSchema,
		})
		.strict(),
]);

/** Deletion receipt that the owner can keep: the state of erasure per destination. */
export const MemoryDeletionReceiptSchema = z
	.object({
		receipt_id: MemoryIdSchema,
		preview_hash: PreviewHashSchema,
		/** Completion time in Unix milliseconds. */
		completed_at: z.number().int().nonnegative().safe(),
		destinations: z.array(ErasureEntrySchema).min(1).max(16),
	})
	.strict();

/** Record text of a general note, at most 1 KiB of condition and conclusion together. */
const RecordTextSchema = z.string().min(1).max(1024);

/**
 * Request for a promotion preview: project records to copy to general before an offboarding.
 * The server proposes general text without project-only details. It changes nothing.
 */
export const MemoryPromotionPreviewRequestSchema = z
	.object({
		project_id: MemoryProjectIdSchema,
		items: z
			.array(MemoryRecordRefSchema)
			.min(1)
			.max(MEMORY_RECORD_SELECTION_MAX),
	})
	.strict();

/** Promotion preview: the proposed general text of each source record. */
export const MemoryPromotionPreviewSchema = z
	.object({
		preview_hash: PreviewHashSchema,
		epoch: EpochSchema,
		items: z
			.array(
				z
					.object({
						source: MemoryRecordRefSchema,
						condition: RecordTextSchema,
						conclusion: RecordTextSchema,
					})
					.strict(),
			)
			.max(MEMORY_RECORD_SELECTION_MAX),
	})
	.strict();

/**
 * Confirmed promotion with the general text that the owner reviewed. The server creates one
 * independent general note per item at an absent path. It keeps the project note. It refuses
 * every item when a source revision or the epoch changed.
 */
export const MemoryPromotionRequestSchema = z
	.object({
		preview_hash: PreviewHashSchema,
		epoch: EpochSchema,
		items: MemoryPromotionPreviewSchema.shape.items.min(1),
	})
	.strict();

/** Promotion result: the new general memory ID of each source record. */
export const MemoryPromotionResultSchema = z
	.object({
		promoted: z
			.array(
				z
					.object({
						source_memory_id: MemoryIdSchema,
						general_memory_id: MemoryIdSchema,
					})
					.strict(),
			)
			.max(MEMORY_RECORD_SELECTION_MAX),
	})
	.strict();
