import { EpochSchema } from "@protocol/schemas/etag";
import {
	MemoryIdSchema,
	MemorySessionIdSchema,
} from "@protocol/schemas/memory";
import {
	fitsMemoryCandidateSize,
	fitsMemoryCandidateText,
	MemoryCandidateFields,
} from "@protocol/schemas/memory-candidate";
import * as z from "zod";

/** Most unexpired items in one bound project across all grants. */
export const MEMORY_IMPORT_STAGED_MAX = 64;
/** Lifetime in milliseconds from the first insertion. A retry does not extend it. */
export const MEMORY_IMPORT_TTL_MS = 24 * 60 * 60 * 1000;

/** The host keeps only the number of unexpired items in the bound project. */
export const MemoryImportCountAnswerSchema = z.object({
	staged: z.number().int().nonnegative(),
});
/** Project count without item content or identifiers. */
export type MemoryImportCountAnswer = z.infer<
	typeof MemoryImportCountAnswerSchema
>;

/** Unpublished fact from a named store. Only the owner can select a destination. */
export const MemoryImportItemSchema = z
	.strictObject({
		schema_version: MemoryCandidateFields.schema_version,
		kind: MemoryCandidateFields.kind,
		condition: MemoryCandidateFields.condition,
		learning: MemoryCandidateFields.learning,
		origin: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/),
		scope_hint: z.enum(["project", "general"]),
	})
	.refine(fitsMemoryCandidateText, {
		path: ["learning"],
		message: "Condition and learning are too long.",
	})
	.refine(fitsMemoryCandidateSize, "Item is too long.");
/** Adapter request without an operation key. The project fingerprint identifies retries. */
export const MemoryImportStageRequestSchema = z.strictObject({
	session: MemorySessionIdSchema,
	epoch: EpochSchema,
	item: MemoryImportItemSchema,
});
/** A staging ID and expiry in Unix milliseconds, or a ledger match without a new row. */
export const MemoryImportStageOutcomeSchema = z.discriminatedUnion("result", [
	z.strictObject({
		result: z.literal("staged"),
		item_id: MemoryIdSchema,
		expires_at: z.number().int().positive(),
	}),
	z.strictObject({ result: z.literal("duplicate") }),
	z.strictObject({ result: z.literal("retired") }),
]);
/** Strict variants in wire schema order. */
const [staged, duplicate, retired] = MemoryImportStageOutcomeSchema.options;
/** Host reader that discards future fields but rejects unknown outcomes. */
export const MemoryImportStageAnswerSchema = z.discriminatedUnion("result", [
	staged.strip(),
	duplicate.strip(),
	retired.strip(),
]);
/** Validated fact without publication authority. */
export type MemoryImportItem = z.infer<typeof MemoryImportItemSchema>;
/** Parsed request for one bound project. */
export type MemoryImportStageRequest = z.infer<
	typeof MemoryImportStageRequestSchema
>;
/** Strict success body that the Worker sends. */
export type MemoryImportStageOutcome = z.infer<
	typeof MemoryImportStageOutcomeSchema
>;
/** Fields that a host understands after it discards extensions. */
export type MemoryImportStageAnswer = z.infer<
	typeof MemoryImportStageAnswerSchema
>;
