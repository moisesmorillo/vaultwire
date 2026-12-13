import type {
	FolderGuideProblemReasonSchema,
	FolderGuideProblemSchema,
	FolderGuideSchema,
	GuideReadOptionsSchema,
	GuideTokenSchema,
	GuideTokensInputSchema,
} from "@protocol/schemas/guides";
import type { z } from "zod";

/** Reason why one guide in a chain is not usable. */
export type FolderGuideProblemReason = z.infer<
	typeof FolderGuideProblemReasonSchema
>;
/** One unusable guide path and its reason, without content, ETag, or token. */
export type FolderGuideProblem = z.infer<typeof FolderGuideProblemSchema>;
/** Guide chain and problems of the path of one MCP read. */
export type FolderGuide = z.infer<typeof FolderGuideSchema>;
/** Outer shape of a server-issued guide token. */
export type GuideToken = z.infer<typeof GuideTokenSchema>;
/** Guide options of one MCP content read RPC. */
export type GuideReadOptions = z.infer<typeof GuideReadOptionsSchema>;
/** Optional guide tokens of one MCP mutation tool call. */
export type GuideTokensInput = z.infer<typeof GuideTokensInputSchema>;
