import type {
	MemoryAliasSummarySchema,
	MemoryAuthorizationContextSchema,
	MemoryBindingChoicesSchema,
	MemoryCandidatePlaceholderSchema,
	MemoryCaptureOutcomeSchema,
	MemoryCaptureRequestSchema,
	MemoryEnrollmentRequestSchema,
	MemoryEnrollmentResultSchema,
	MemoryErrorCodeSchema,
	MemoryErrorSchema,
	MemoryHandshakeRequestSchema,
	MemoryHandshakeResultSchema,
	MemoryOwnerOverviewSchema,
	MemoryProjectChoiceSchema,
	MemoryProjectSummarySchema,
	MemoryRecallRequestSchema,
	MemoryRecallResultSchema,
	MemoryRoleSchema,
	MemoryScopeSchema,
	MemorySnippetSchema,
	RegisterMemoryGrantRequestSchema,
} from "@protocol/schemas/memory";
import type { z } from "zod";

/** One memory OAuth scope. */
export type MemoryScope = z.infer<typeof MemoryScopeSchema>;
/** One client role of the memory issuance matrix. */
export type MemoryRole = z.infer<typeof MemoryRoleSchema>;
/** Verified client, grant, and memory scopes of one memory request. */
export type MemoryAuthorizationContext = z.infer<
	typeof MemoryAuthorizationContextSchema
>;
/** Handshake request: pinned remote and host session. */
export type MemoryHandshakeRequest = z.infer<
	typeof MemoryHandshakeRequestSchema
>;
/** Handshake result: epoch and bound project identity. */
export type MemoryHandshakeResult = z.infer<typeof MemoryHandshakeResultSchema>;
/** Recall request with filtered query terms. */
export type MemoryRecallRequest = z.infer<typeof MemoryRecallRequestSchema>;
/** One recalled record with provenance. */
export type MemorySnippet = z.infer<typeof MemorySnippetSchema>;
/** Recall result with registry and semantic coverage. */
export type MemoryRecallResult = z.infer<typeof MemoryRecallResultSchema>;
/** Placeholder candidate until OAB-76.1 sets schema version 1. */
export type MemoryCandidatePlaceholder = z.infer<
	typeof MemoryCandidatePlaceholderSchema
>;
/** Capture request of the trusted adapter. */
export type MemoryCaptureRequest = z.infer<typeof MemoryCaptureRequestSchema>;
/** Successful capture result of the transition table. */
export type MemoryCaptureOutcome = z.infer<typeof MemoryCaptureOutcomeSchema>;
/** Memory refusal code other than `conflict`. */
export type MemoryErrorCode = z.infer<typeof MemoryErrorCodeSchema>;
/** Memory error body. */
export type MemoryError = z.infer<typeof MemoryErrorSchema>;
/** One project with its stable display folder and state. */
export type MemoryProjectSummary = z.infer<typeof MemoryProjectSummarySchema>;
/** Consent-page binding choices for one normalized remote. */
export type MemoryBindingChoices = z.infer<typeof MemoryBindingChoicesSchema>;
/** The owner's project choice at consent. */
export type MemoryProjectChoice = z.infer<typeof MemoryProjectChoiceSchema>;
/** Owner-approved enrollment written at consent. */
export type MemoryEnrollmentRequest = z.infer<
	typeof MemoryEnrollmentRequestSchema
>;
/** Enrollment result or refusal reason. */
export type MemoryEnrollmentResult = z.infer<
	typeof MemoryEnrollmentResultSchema
>;
/** Grant-to-enrollment link written at token exchange. */
export type RegisterMemoryGrantRequest = z.infer<
	typeof RegisterMemoryGrantRequestSchema
>;
/** One alias in the owner overview. */
export type MemoryAliasSummary = z.infer<typeof MemoryAliasSummarySchema>;
/** Owner overview of memory bindings. */
export type MemoryOwnerOverview = z.infer<typeof MemoryOwnerOverviewSchema>;

/** One normalized repository identity. `key` binds; `display` labels the stable folder. */
export interface NormalizedGitRemote {
	/** Lowercase host from the allowlist. */
	host: string;
	/** Owner or organization in its original case. */
	owner: string;
	/** Repository name in its original case, without `.git`. */
	repo: string;
	/** Case-folded `<host>/<owner>/<repo>`; equal for every equivalent remote spelling. */
	key: string;
	/** `<host>/<owner>/<repo>` in original case, for the display folder. */
	display: string;
}

/** Why a remote cannot bind. Every refusal disables automatic memory for that checkout. */
export type GitRemoteRefusal =
	| "malformed"
	| "local_path"
	| "unsupported_scheme"
	| "unknown_host";

/** Result of {@link normalizeGitRemote}: one identity or one refusal reason, never credentials. */
export type NormalizedGitRemoteResult =
	| { ok: true; remote: NormalizedGitRemote }
	| { ok: false; reason: GitRemoteRefusal };
