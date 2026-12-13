import type {
	TransferGrantIssueRequestSchema,
	TransferGrantIssueResultSchema,
	TransferGrantKindSchema,
	TransferGrantLookupResultSchema,
	TransferGrantSchema,
} from "@protocol/schemas/transfers";
import type { z } from "zod";

/** Direction of one capability transfer grant. */
export type TransferGrantKind = z.infer<typeof TransferGrantKindSchema>;
/** Internal request that stores one upload or download grant under its token hash. */
export type TransferGrantIssueRequest = z.infer<
	typeof TransferGrantIssueRequestSchema
>;
/** Grant expiry in Unix milliseconds, or a canonical refusal. */
export type TransferGrantIssueResult = z.infer<
	typeof TransferGrantIssueResultSchema
>;
/** One stored grant with the issuing authorization context. */
export type TransferGrant = z.infer<typeof TransferGrantSchema>;
/** Live grant, or a canonical refusal of the capability token. */
export type TransferGrantLookupResult = z.infer<
	typeof TransferGrantLookupResultSchema
>;
