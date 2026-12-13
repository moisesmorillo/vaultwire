import type {
	MemoryBudgetUseSchema,
	MemoryDeletionPreviewRequestSchema,
	MemoryDeletionPreviewSchema,
	MemoryDeletionReceiptSchema,
	MemoryDeletionRequestSchema,
	MemoryGrantControlsSchema,
	MemoryIssueKindSchema,
	MemoryOwnerActionResultSchema,
	MemoryOwnerActionSchema,
	MemoryOwnerAuthorizationContextSchema,
	MemoryOwnerErrorCodeSchema,
	MemoryOwnerErrorSchema,
	MemoryOwnerGrantSchema,
	MemoryOwnerIssueSchema,
	MemoryOwnerIssuesSchema,
	MemoryOwnerStateSchema,
	MemoryPromotionPreviewRequestSchema,
	MemoryPromotionPreviewSchema,
	MemoryPromotionRequestSchema,
	MemoryPromotionResultSchema,
	MemoryRecordRefSchema,
	MemoryRecordSelectionSchema,
	MemorySemanticBudgetSchema,
	OwnerScopeSchema,
} from "@protocol/schemas/memory-owner";
import type { z } from "zod";

/** The owner console scope. */
export type OwnerScope = z.infer<typeof OwnerScopeSchema>;
/** Verified client, grant and owner scope of one owner console request. */
export type MemoryOwnerAuthorizationContext = z.infer<
	typeof MemoryOwnerAuthorizationContextSchema
>;
/** Semantic budget in recalls per UTC day and per UTC month. */
export type MemorySemanticBudget = z.infer<typeof MemorySemanticBudgetSchema>;
/** Capture and recall kill switches of one memory grant. */
export type MemoryGrantControls = z.infer<typeof MemoryGrantControlsSchema>;
/** One live memory grant in the owner state. */
export type MemoryOwnerGrant = z.infer<typeof MemoryOwnerGrantSchema>;
/** One owner issue kind. */
export type MemoryIssueKind = z.infer<typeof MemoryIssueKindSchema>;
/** One open memory issue in the owner issue list. */
export type MemoryOwnerIssue = z.infer<typeof MemoryOwnerIssueSchema>;
/** Semantic budget use per period and the recovery reserve. */
export type MemoryBudgetUse = z.infer<typeof MemoryBudgetUseSchema>;
/** Open memory issues and the semantic budget use. */
export type MemoryOwnerIssues = z.infer<typeof MemoryOwnerIssuesSchema>;
/** Owner state of memory with its owner revision. */
export type MemoryOwnerState = z.infer<typeof MemoryOwnerStateSchema>;
/** One owner action at an observed owner revision. */
export type MemoryOwnerAction = z.infer<typeof MemoryOwnerActionSchema>;
/** New owner revision after an applied action. */
export type MemoryOwnerActionResult = z.infer<
	typeof MemoryOwnerActionResultSchema
>;
/** One owner console error code. */
export type MemoryOwnerErrorCode = z.infer<typeof MemoryOwnerErrorCodeSchema>;
/** Owner console error body. */
export type MemoryOwnerError = z.infer<typeof MemoryOwnerErrorSchema>;
/** One memory record at an observed ledger revision. */
export type MemoryRecordRef = z.infer<typeof MemoryRecordRefSchema>;
/** Records that the owner selects in one project. */
export type MemoryRecordSelection = z.infer<typeof MemoryRecordSelectionSchema>;
/** Request for a deletion preview. */
export type MemoryDeletionPreviewRequest = z.infer<
	typeof MemoryDeletionPreviewRequestSchema
>;
/** Deletion preview with counts per destination. */
export type MemoryDeletionPreview = z.infer<typeof MemoryDeletionPreviewSchema>;
/** Confirmed deletion bound to a preview. */
export type MemoryDeletionRequest = z.infer<typeof MemoryDeletionRequestSchema>;
/** Erasure state per destination of one deletion. */
export type MemoryDeletionReceipt = z.infer<typeof MemoryDeletionReceiptSchema>;
/** Request for a promotion preview. */
export type MemoryPromotionPreviewRequest = z.infer<
	typeof MemoryPromotionPreviewRequestSchema
>;
/** Proposed general text of each promoted record. */
export type MemoryPromotionPreview = z.infer<
	typeof MemoryPromotionPreviewSchema
>;
/** Confirmed promotion with owner-reviewed text. */
export type MemoryPromotionRequest = z.infer<
	typeof MemoryPromotionRequestSchema
>;
/** New general memory IDs of a promotion. */
export type MemoryPromotionResult = z.infer<typeof MemoryPromotionResultSchema>;
