import type {
	AuthorizationContext,
	SearchRequest,
	SearchResponse,
	SearchResult,
} from "@vaultwire/protocol";
import { SearchRequestSchema } from "@vaultwire/protocol";
import type { ReadOutcome, ReadVaultGateway } from "@worker/application/reads";
import { readWithBodyFreeTicket } from "@worker/application/reads";

/** Native search gateway operations that extend the shared read authority. */
export interface SearchVaultGateway
	extends Pick<ReadVaultGateway, "authorize" | "finishAdmission"> {
	/** Select bounded literal search results under the active read ticket. */
	search(
		context: AuthorizationContext,
		request: SearchRequest,
		admissionId: string,
	): Promise<SearchResponse>;
}

/** Authorize search with a body-free read ticket and return response ownership. */
export async function readSearch(
	gateway: SearchVaultGateway,
	context: AuthorizationContext,
	request: SearchRequest,
	signal?: AbortSignal,
): Promise<ReadOutcome<SearchResult>> {
	const parsed = SearchRequestSchema.parse(request);
	return readWithBodyFreeTicket(gateway, context, signal, (ticketId) =>
		gateway.search(context, parsed, ticketId),
	);
}
