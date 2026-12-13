import type {
	AuthorizationContext,
	VaultSearchRequest,
	VaultSearchResponse,
	VaultSearchResult,
} from "@vaultwire/protocol";
import { VaultSearchRequestSchema } from "@vaultwire/protocol";
import type { ReadOutcome, ReadVaultGateway } from "@worker/application/reads";
import { readWithBodyFreeTicket } from "@worker/application/reads";

/** Native search gateway operations that extend the shared read authority. */
export interface SearchVaultGateway
	extends Pick<ReadVaultGateway, "authorize" | "finishAdmission"> {
	/** Select bounded literal search results for one query or a query list under the active read ticket. */
	search(
		context: AuthorizationContext,
		request: VaultSearchRequest,
		admissionId: string,
	): Promise<VaultSearchResponse>;
}

/**
 * Authorize search with a body-free read ticket and return response ownership.
 * Both `/v1/search` and MCP use it; only MCP sends a query list.
 */
export async function readSearch(
	gateway: SearchVaultGateway,
	context: AuthorizationContext,
	request: VaultSearchRequest,
	signal?: AbortSignal,
): Promise<ReadOutcome<VaultSearchResult>> {
	const parsed = VaultSearchRequestSchema.parse(request);
	return readWithBodyFreeTicket(gateway, context, signal, (ticketId) =>
		gateway.search(context, parsed, ticketId),
	);
}
