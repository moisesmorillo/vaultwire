import type {
	MemoryCandidateSchema,
	MemoryEvidenceSchema,
} from "@protocol/schemas/memory-candidate";
import type { z } from "zod";

/** Candidate schema version 1 that the model passes to `memory_propose`. */
export type MemoryCandidate = z.infer<typeof MemoryCandidateSchema>;
/** One proposed evidence item of a candidate, before adapter attestation. */
export type MemoryEvidence = z.infer<typeof MemoryEvidenceSchema>;
