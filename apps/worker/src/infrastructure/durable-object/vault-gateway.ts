import type { AdmissionRoute } from "@vaultwire/protocol";
import type { AttachmentTransferGateway } from "@worker/application/attachment-transfers";
import type { HistoryVaultGateway } from "@worker/application/history";
import type { NoteQueryVaultGateway } from "@worker/application/note-query";
import type { ReadVaultGateway } from "@worker/application/reads";
import type { SearchVaultGateway } from "@worker/application/search";
import type { TextVaultGateway } from "@worker/application/text-files";
import type { Vault } from "@worker/infrastructure/durable-object/vault";

/** Every Vault operation that the REST and MCP routers use, without an admission route. */
export type VaultGateway = TextVaultGateway &
	HistoryVaultGateway &
	ReadVaultGateway &
	SearchVaultGateway &
	NoteQueryVaultGateway &
	AttachmentTransferGateway;

/**
 * Adapt one Vault stub to the route-free application gateway. The adapter binds `route` into every
 * RPC that creates, activates, or publishes an admission, and into the content reads. The route comes
 * from the matched Worker route, so no request or tool argument can set it. Other calls pass
 * through unchanged.
 *
 * The three commit RPCs, `authorizeBlob`, and `issueTransferGrant` also carry the MCP
 * `guide_tokens` that the application passes, but only on the `mcp` route. A REST gateway drops
 * them, so `/v1` never sends tokens to the Vault. The two blob RPCs carry the token hash of a
 * signed upload grant only on the `rest` route, where the capability upload runs; an MCP gateway
 * drops it.
 *
 * @param stub - Vault Durable Object stub, or an object with the same RPC methods.
 * @param route - Authenticated Worker route of every call made through the returned gateway.
 */
export function bindVaultRoute(
	stub: DurableObjectStub<Vault>,
	route: AdmissionRoute,
): VaultGateway {
	return {
		getCurrentEpoch: async (...args: Parameters<typeof stub.getCurrentEpoch>) =>
			await stub.getCurrentEpoch(...args),
		beginMutation: async (context, descriptor, key) =>
			await stub.beginMutation(context, descriptor, route, key),
		authorize: async (context, intent, admissionId?: string) =>
			await stub.authorize(context, intent, route, admissionId),
		commitText: async (context, intent, ticketId, content, key, guideTokens) =>
			route === "mcp" && guideTokens !== undefined
				? await stub.commitText(
						context,
						intent,
						ticketId,
						content,
						route,
						key,
						guideTokens,
					)
				: await stub.commitText(context, intent, ticketId, content, route, key),
		authorizeBlob: async (
			context,
			intent,
			admissionId,
			key,
			guideTokens,
			uploadGrant,
		) =>
			route === "mcp" && guideTokens !== undefined
				? await stub.authorizeBlob(
						context,
						intent,
						admissionId,
						route,
						key,
						guideTokens,
					)
				: route === "rest" && uploadGrant !== undefined
					? await stub.authorizeBlob(
							context,
							intent,
							admissionId,
							route,
							key,
							undefined,
							uploadGrant,
						)
					: await stub.authorizeBlob(context, intent, admissionId, route, key),
		commitBlob: async (
			context,
			intent,
			ticketId,
			key,
			guideTokens,
			uploadGrant,
		) =>
			route === "mcp" && guideTokens !== undefined
				? await stub.commitBlob(
						context,
						intent,
						ticketId,
						route,
						key,
						guideTokens,
					)
				: route === "rest" && uploadGrant !== undefined
					? await stub.commitBlob(
							context,
							intent,
							ticketId,
							route,
							key,
							undefined,
							uploadGrant,
						)
					: await stub.commitBlob(context, intent, ticketId, route, key),
		readBlobMetadata: async (context, request, admissionId, guide) =>
			await stub.readBlobMetadata(context, request, route, admissionId, guide),
		finishAdmission: async (...args: Parameters<typeof stub.finishAdmission>) =>
			await stub.finishAdmission(...args),
		readText: async (context, request, admissionId, guide) =>
			await stub.readText(context, request, route, admissionId, guide),
		beginRenameSource: async (context, reservation, key) =>
			await stub.beginRenameSource(context, reservation, route, key),
		authorizeRenameSource: async (context, intent, admissionId, key) =>
			await stub.authorizeRenameSource(
				context,
				intent,
				admissionId,
				route,
				key,
			),
		commitFileCommand: async (
			context,
			intent,
			ticketId,
			command,
			key,
			guideTokens,
		) =>
			route === "mcp" && guideTokens !== undefined
				? await stub.commitFileCommand(
						context,
						intent,
						ticketId,
						command,
						route,
						key,
						guideTokens,
					)
				: await stub.commitFileCommand(
						context,
						intent,
						ticketId,
						command,
						route,
						key,
					),
		readHistory: async (...args: Parameters<typeof stub.readHistory>) =>
			await stub.readHistory(...args),
		readVault: async (...args: Parameters<typeof stub.readVault>) =>
			await stub.readVault(...args),
		readHistoryUpper: async (
			...args: Parameters<typeof stub.readHistoryUpper>
		) => await stub.readHistoryUpper(...args),
		readBatch: async (...args: Parameters<typeof stub.readBatch>) =>
			await stub.readBatch(...args),
		search: async (...args: Parameters<typeof stub.search>) =>
			await stub.search(...args),
		queryNotes: async (...args: Parameters<typeof stub.queryNotes>) =>
			await stub.queryNotes(...args),
		issueTransferGrant: async (context, request, guideTokens) =>
			route === "mcp" && guideTokens !== undefined
				? await stub.issueTransferGrant(context, request, route, guideTokens)
				: await stub.issueTransferGrant(context, request, route),
		findTransferGrant: async (
			...args: Parameters<typeof stub.findTransferGrant>
		) => await stub.findTransferGrant(...args),
		markTransferGrantUsed: async (
			...args: Parameters<typeof stub.markTransferGrantUsed>
		) => await stub.markTransferGrantUsed(...args),
	};
}
