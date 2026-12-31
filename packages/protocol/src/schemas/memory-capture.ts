/**
 * Wire request of `POST /memory/v1/capture` (agent-memory spec, "Wire operations and revision
 * rules" and "Candidate channel and schema"). The trusted adapter builds it from one staged
 * candidate. The model supplies the fields of candidate schema version 1. Only the adapter
 * supplies the session, epoch, key, turn, recalled IDs, predecessor and attestation. No field
 * names a destination path.
 * @packageDocumentation
 */
import { EpochSchema, ETagSchema } from "@protocol/schemas/etag";
import {
	MEMORY_RECALLED_IDS_MAX,
	MemoryCaptureKeySchema,
	MemoryIdSchema,
	MemorySessionIdSchema,
} from "@protocol/schemas/memory";
import {
	fitsMemoryCandidateSize,
	fitsMemoryCandidateText,
	MEMORY_CANDIDATE_EVIDENCE_MAX_ITEMS,
	MemoryCandidateFields,
} from "@protocol/schemas/memory-candidate";
import * as z from "zod";

/** Most capture operations that the server admits for one authenticated session. */
export const MEMORY_CAPTURE_SESSION_MAX = 32;

/** Most capture operations that the server admits for one grant in 60 seconds. */
export const MEMORY_CAPTURE_GRANT_PER_MINUTE = 32;

/** Adapter turn ID: 1 to 128 URL-safe characters, opaque to the server. */
export const MemoryTurnIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

/**
 * The model-supplied part of a capture: candidate schema version 1 without `recalled_ids` and
 * `replaces`, which the adapter supplies at the top level. A strict object, with the same field
 * limits and total size limit as the staging candidate.
 */
export const MemoryCaptureCandidateSchema = z
	.object(MemoryCandidateFields)
	.strict()
	.refine(fitsMemoryCandidateText, {
		message: "Condition and learning are too long.",
		path: ["learning"],
	})
	.refine(fitsMemoryCandidateSize, "Candidate is too long.");

/**
 * Adapter attestation of one evidence item: its type and the adapter turn in which the adapter
 * observed it. The server checks that the type matches the evidence item and that a user
 * statement belongs to the request turn. The server cannot reach the repository, so it cannot
 * verify a commit by itself.
 */
export const MemoryAttestationSchema = z
	.object({
		type: z.enum(["test", "commit", "user_statement"]),
		observed_turn: MemoryTurnIdSchema,
	})
	.strict();

/** Fields of every capture request. */
const CaptureFields = {
	session: MemorySessionIdSchema,
	epoch: EpochSchema,
	key: MemoryCaptureKeySchema,
	turn: MemoryTurnIdSchema,
	candidate: MemoryCaptureCandidateSchema,
	attestation: z
		.array(MemoryAttestationSchema)
		.min(1)
		.max(MEMORY_CANDIDATE_EVIDENCE_MAX_ITEMS),
	recalled_ids: z
		.array(MemoryIdSchema)
		.max(MEMORY_RECALLED_IDS_MAX)
		.refine((ids) => new Set(ids).size === ids.length, "Duplicate IDs."),
};

/** Whether each evidence item has the attestation of the same type at the same index. */
function attestsEachEvidence(request: {
	candidate: { evidence: ReadonlyArray<{ type: string }> };
	attestation: ReadonlyArray<{ type: string }>;
}): boolean {
	const { evidence } = request.candidate;
	return (
		evidence.length === request.attestation.length &&
		evidence.every(
			(item, index) => request.attestation[index]?.type === item.type,
		)
	);
}

/**
 * Capture request of the trusted adapter. `create` names no predecessor. `replace` names the
 * observed current head and its exact ETag, and that head must be one of `recalled_ids`. The
 * server allocates the new memory ID and path.
 */
export const MemoryCaptureRequestSchema = z
	.discriminatedUnion("intent", [
		z.object({ ...CaptureFields, intent: z.literal("create") }).strict(),
		z
			.object({
				...CaptureFields,
				intent: z.literal("replace"),
				prior: z
					.object({ memory_id: MemoryIdSchema, etag: ETagSchema })
					.strict(),
			})
			.strict(),
	])
	.refine(attestsEachEvidence, {
		message: "Each evidence item needs its attestation.",
		path: ["attestation"],
	})
	.refine(
		(request) =>
			request.intent === "create" ||
			request.recalled_ids.includes(request.prior.memory_id),
		{ message: "The prior head must be a recalled ID.", path: ["prior"] },
	);
