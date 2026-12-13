import type {
	MemoryAttestationSchema,
	MemoryCaptureCandidateSchema,
	MemoryCaptureRequestSchema,
} from "@protocol/schemas/memory-capture";
import type { z } from "zod";

/** Model-supplied candidate fields of one capture request. */
export type MemoryCaptureCandidate = z.infer<
	typeof MemoryCaptureCandidateSchema
>;
/** Adapter attestation of one evidence item. */
export type MemoryAttestation = z.infer<typeof MemoryAttestationSchema>;
/** Capture request of the trusted adapter. */
export type MemoryCaptureRequest = z.infer<typeof MemoryCaptureRequestSchema>;
