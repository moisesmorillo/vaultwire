import {
	type AdmissionCompletion,
	type AppendUnderHeadingRequest,
	type AuthorizationContext,
	decodeStrictBase64,
	type EditChanges,
	type FileCommand,
	type FileFailure,
	MAX_NOTE_EDIT_IDENTITY_BYTES,
	type McpAppendToNoteInput,
	type McpCreateNoteInput,
	type McpDeleteNoteInput,
	type McpReplaceInNoteInput,
	type McpRestoreNoteInput,
	type McpSetTaskInput,
	type McpUpdateNoteInput,
	type McpUploadAttachmentInput,
	type NoteEdit,
	noteEditIdentityBytes,
	OperationDescriptorSchema,
	parseETag,
	TextMutationDescriptorSchema,
} from "@vaultwire/protocol";
import type { AdmissionByteReservation } from "@worker/application/admission-budget";
import { type BlobStore, executeBlobPut } from "@worker/application/blobs";
import type { HistoryVaultGateway } from "@worker/application/history";
import {
	executeFileCommand,
	prepareAppendUnderHeadingIdentity,
} from "@worker/application/history";
import type { McpReadOwner } from "@worker/application/mcp-notes";
import type { TextVaultGateway } from "@worker/application/text-files";
import { executeTextMutation } from "@worker/application/text-files";
import { prepareTextPayload } from "@worker/application/text-payload";
import { unexpectedFailure } from "@worker/application/vault-overload";

/** Mutation gateway limited to the existing text and history authorities. */
export type McpMutationGateway = TextVaultGateway & HistoryVaultGateway;

/** Stored identity of uploaded attachment bytes, added to the upload receipt. */
export interface McpAttachmentIdentity {
	/** Decoded byte count. */
	size: number;
	/** Lowercase hexadecimal SHA-256 digest of the decoded bytes. */
	hash: string;
}

/**
 * Result of one MCP write with its operation-specific epoch and response owner.
 * A successful attachment upload also carries the stored byte identity. `replayed` marks a
 * receipt of an earlier commit with the same key, and `changes` is the bounded evidence of a new
 * partial-edit commit. The transport decides which tools show these two members.
 */
export type McpMutationOutcome =
	| {
			ok: true;
			epoch: string;
			etag: string;
			owner: McpReadOwner;
			attachment?: McpAttachmentIdentity;
			replayed?: true;
			changes?: EditChanges;
	  }
	| {
			ok: false;
			failure: FileFailure | { kind: "internal_error" };
			epoch?: string;
			owner: McpReadOwner;
	  };

/** Create the response owner after the authoritative operation has settled. */
function settledMutationOwner(): McpReadOwner {
	return {
		completion: "settled",
		/** The underlying operation settled before the tool result was built. */
		async cancel() {},
		/** Keep one successful finish result for the transferred response owner. */
		async finish() {
			return { ok: true };
		},
	};
}

/**
 * Run one mutation only after its own scope, epoch, and revocation checks pass.
 * `guideTokens` are the `guide_tokens` input of the tool. The per-call gateway passes them to
 * every commit RPC and to the blob authorization, so the Vault can run the folder-guide write
 * gate. They never choose the
 * route; the gateway carries the route of the matched Worker route.
 */
async function runMutation(
	gateway: McpMutationGateway,
	identity: AuthorizationContext,
	scope: "vault:write" | "vault:delete",
	op: "put" | "delete" | "append" | "restore" | "edit",
	expectedEpoch: string,
	_operationProduction: Promise<void>,
	operation: (
		ownedGateway: McpMutationGateway,
	) => Promise<Awaited<ReturnType<typeof executeTextMutation>>>,
	guideTokens?: readonly string[],
): Promise<McpMutationOutcome> {
	const settlements = new Map<string, AdmissionCompletion>();
	const owner: McpReadOwner = {
		completion: "settled",
		/** All mutation work settles before the response transfers ownership. */
		async cancel() {},
		/** Keep known durable admissions until response EOF or cancellation cleanup. */
		async finish(completion) {
			for (const [ticket, known] of settlements) {
				const result = await gateway.finishAdmission(
					identity,
					ticket,
					completion === "uncertain" ? completion : known,
				);
				if (!result.ok) return result;
				settlements.delete(ticket);
			}
			return { ok: true };
		},
	};
	const ownedGateway: McpMutationGateway = {
		...gateway,
		/** Commit text with the tool's guide tokens. */
		commitText: (context, intent, ticketId, content, key) =>
			gateway.commitText(context, intent, ticketId, content, key, guideTokens),
		/** Authorize blob bytes with the tool's guide tokens, so a refusal stores no bytes. */
		authorizeBlob: (context, intent, admissionId, key) =>
			gateway.authorizeBlob(context, intent, admissionId, key, guideTokens),
		/** Commit blob bytes with the tool's guide tokens. */
		commitBlob: (context, intent, ticketId, key) =>
			gateway.commitBlob(context, intent, ticketId, key, guideTokens),
		/** Commit a history command with the tool's guide tokens. */
		commitFileCommand: (context, intent, ticketId, command, key) =>
			gateway.commitFileCommand(
				context,
				intent,
				ticketId,
				command,
				key,
				guideTokens,
			),
		/** Retain known cleanup for the response owner. Unknown work keeps its original durable deadline. */
		async finishAdmission(context, ticket, completion) {
			if (completion === "uncertain")
				return gateway.finishAdmission(context, ticket, completion);
			settlements.set(ticket, completion);
			return { ok: true };
		},
	};
	if (!identity.scopes.includes(scope))
		return { ok: false, failure: { kind: "forbidden_scope" }, owner };
	const current = await gateway.getCurrentEpoch(identity, op);
	if (!current.ok) return { ok: false, failure: current.failure, owner };
	if (current.current_epoch !== expectedEpoch)
		return {
			ok: false,
			failure: { kind: "epoch_mismatch", current_epoch: current.current_epoch },
			epoch: current.current_epoch,
			owner,
		};
	const result = await operation(ownedGateway).catch((error: unknown) => ({
		ok: false as const,
		failure: unexpectedFailure(error),
	}));
	if (result.ok)
		return {
			ok: true,
			epoch: current.current_epoch,
			etag: result.response.body.etag,
			owner,
			...(result.replayed === true ? { replayed: true as const } : {}),
			...(result.changes === undefined ? {} : { changes: result.changes }),
		};
	const refreshed = await gateway.getCurrentEpoch(identity, op);
	if (!refreshed.ok) return { ok: false, failure: refreshed.failure, owner };
	return {
		ok: false,
		failure: result.failure,
		epoch: refreshed.current_epoch,
		owner,
	};
}

/** Create a note only when its path is absent in the supplied vault epoch. */
export function createMcpNote(
	gateway: McpMutationGateway,
	identity: AuthorizationContext,
	input: McpCreateNoteInput,
	responseProduction: Promise<void>,
	byteReservation?: AdmissionByteReservation,
) {
	const descriptor = TextMutationDescriptorSchema.parse({
		op: "put",
		paths: [input.path],
		precondition: { kind: "absent" },
		epoch: input.epoch,
	});
	return runMutation(
		gateway,
		identity,
		"vault:write",
		"put",
		input.epoch,
		responseProduction,
		(ownedGateway) =>
			executeTextMutation(
				ownedGateway,
				identity,
				descriptor,
				input.idempotency_key,
				async () => prepareTextPayload(new TextEncoder().encode(input.content)),
				undefined,
				responseProduction,
				byteReservation,
			),
		input.guide_tokens,
	);
}

/** Return the lowercase hexadecimal SHA-256 digest of bytes. */
async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

/**
 * Create one attachment only when its path is absent in the supplied vault epoch.
 * The precondition, epoch check, tombstone handling, and path collision are the `create_note`
 * ones. After the scope and epoch checks, the function decodes the strict base64 input and
 * computes the SHA-256 digest. A supplied `sha256` that differs returns
 * `blob_integrity_mismatch` before the body slot, durable admission, and storage. The bytes then take the REST blob path
 * (`executeBlobPut`): reservation, authorization, verified immutable storage, and the durable
 * commit. The MCP envelope reservation covers the body bytes. `signal` cancels the upload
 * before publication.
 */
export function uploadMcpAttachment(
	gateway: McpMutationGateway,
	store: BlobStore,
	identity: AuthorizationContext,
	input: McpUploadAttachmentInput,
	responseProduction: Promise<void>,
	signal: AbortSignal,
	byteReservation?: AdmissionByteReservation,
): Promise<McpMutationOutcome> {
	const descriptor = TextMutationDescriptorSchema.parse({
		op: "put",
		paths: [input.path],
		precondition: { kind: "absent" },
		epoch: input.epoch,
	});
	let attachment: McpAttachmentIdentity | undefined;
	return runMutation(
		gateway,
		identity,
		"vault:write",
		"put",
		input.epoch,
		responseProduction,
		async (ownedGateway) => {
			const bytes = decodeStrictBase64(input.content_base64);
			const hash = await sha256Hex(bytes);
			if (input.sha256 !== undefined && input.sha256 !== hash)
				return { ok: false, failure: { kind: "blob_integrity_mismatch" } };
			attachment = { size: bytes.byteLength, hash };
			return executeBlobPut(
				ownedGateway,
				store,
				identity,
				descriptor,
				input.idempotency_key,
				{ payload_hash: hash, size: bytes.byteLength },
				// Storage reads with a BYOB reader, so the body must be a byte stream. A byte
				// stream refuses an empty chunk, so an empty file only closes the stream.
				new ReadableStream({
					type: "bytes",
					/** Enqueue the whole decoded file once and close the stream. */
					start(controller) {
						if (bytes.byteLength > 0) controller.enqueue(bytes);
						controller.close();
					},
				}),
				signal,
				responseProduction,
				byteReservation,
			);
		},
		input.guide_tokens,
	).then((outcome) =>
		outcome.ok && attachment !== undefined
			? { ...outcome, attachment }
			: outcome,
	);
}

/** Replace a note only at the exact ETag supplied by the caller. */
export function updateMcpNote(
	gateway: McpMutationGateway,
	identity: AuthorizationContext,
	input: McpUpdateNoteInput,
	responseProduction: Promise<void>,
	byteReservation?: AdmissionByteReservation,
) {
	const epoch = parseETag(input.etag).epoch;
	const descriptor = TextMutationDescriptorSchema.parse({
		op: "put",
		paths: [input.path],
		precondition: { kind: "match", etag: input.etag },
		epoch,
	});
	return runMutation(
		gateway,
		identity,
		"vault:write",
		"put",
		epoch,
		responseProduction,
		(ownedGateway) =>
			executeTextMutation(
				ownedGateway,
				identity,
				descriptor,
				input.idempotency_key,
				async () => prepareTextPayload(new TextEncoder().encode(input.content)),
				undefined,
				responseProduction,
				byteReservation,
			),
		input.guide_tokens,
	);
}

/** Append text below a heading only at the exact ETag and retain the shared mutation receipt. */
export function appendUnderHeadingMcpNote(
	gateway: McpMutationGateway,
	identity: AuthorizationContext,
	input: AppendUnderHeadingRequest,
	responseProduction: Promise<void>,
	byteReservation?: AdmissionByteReservation,
) {
	const epoch = parseETag(input.etag).epoch;
	const descriptor = OperationDescriptorSchema.parse({
		op: "append",
		paths: [input.path],
		precondition: { kind: "match", etag: input.etag },
		epoch,
	});
	return runMutation(
		gateway,
		identity,
		"vault:write",
		"append",
		epoch,
		responseProduction,
		async (ownedGateway) => {
			const payloadIdentity = await prepareAppendUnderHeadingIdentity(
				input.heading,
				input.text,
			);
			const command: FileCommand = {
				op: "append",
				intent: {
					op: "append",
					epoch,
					paths: [input.path],
					precondition: { kind: "match", etag: input.etag },
					payload_hash: payloadIdentity.payload_hash,
					size: payloadIdentity.size,
				},
				content: input.text,
				heading: input.heading,
				key: input.idempotency_key,
			};
			return executeFileCommand(
				ownedGateway,
				identity,
				descriptor,
				input.idempotency_key,
				async () => command,
				responseProduction,
				byteReservation,
			);
		},
		input.guide_tokens,
	);
}

/**
 * Publish one server-computed edit at the exact ETag under its required receipt key.
 * The Durable Object reads the current text, applies the edit, and publishes an ordinary `put`
 * revision. Only the edit crosses the Worker boundary, never the full note text. An edit identity
 * above `MAX_NOTE_EDIT_IDENTITY_BYTES` returns `text_too_large` before any reservation.
 */
function editMcpNote(
	gateway: McpMutationGateway,
	identity: AuthorizationContext,
	path: string,
	etag: string,
	edit: NoteEdit,
	key: string,
	responseProduction: Promise<void>,
	byteReservation: AdmissionByteReservation | undefined,
	guideTokens: readonly string[] | undefined,
) {
	const epoch = parseETag(etag).epoch;
	const descriptor = OperationDescriptorSchema.parse({
		op: "edit",
		paths: [path],
		precondition: { kind: "match", etag },
		epoch,
	});
	return runMutation(
		gateway,
		identity,
		"vault:write",
		"edit",
		epoch,
		responseProduction,
		async (ownedGateway) => {
			const identityBytes = noteEditIdentityBytes(edit);
			if (identityBytes.byteLength > MAX_NOTE_EDIT_IDENTITY_BYTES)
				return { ok: false, failure: { kind: "text_too_large" } };
			const prepared = await prepareTextPayload(identityBytes);
			const command: FileCommand = {
				op: "edit",
				intent: {
					op: "edit",
					epoch,
					paths: [path],
					precondition: { kind: "match", etag },
					payload_hash: prepared.payload_hash,
					size: identityBytes.byteLength,
				},
				edit,
				key,
			};
			return executeFileCommand(
				ownedGateway,
				identity,
				descriptor,
				key,
				async () => command,
				responseProduction,
				byteReservation,
			);
		},
		guideTokens,
	);
}

/** Replace exact text at the observed ETag. The single form becomes a one-item replacement list. */
export function replaceInMcpNote(
	gateway: McpMutationGateway,
	identity: AuthorizationContext,
	input: McpReplaceInNoteInput,
	responseProduction: Promise<void>,
	byteReservation?: AdmissionByteReservation,
) {
	const replacements = input.edits ?? [
		{
			old_string: input.old_string ?? "",
			new_string: input.new_string ?? "",
			...(input.replace_all === undefined
				? {}
				: { replace_all: input.replace_all }),
		},
	];
	return editMcpNote(
		gateway,
		identity,
		input.path,
		input.etag,
		{ kind: "replace", replacements },
		input.idempotency_key,
		responseProduction,
		byteReservation,
		input.guide_tokens,
	);
}

/** Set one task checkbox at the observed ETag, selected by exact text or by block id. */
export function setTaskMcpNote(
	gateway: McpMutationGateway,
	identity: AuthorizationContext,
	input: McpSetTaskInput,
	responseProduction: Promise<void>,
	byteReservation?: AdmissionByteReservation,
) {
	const selector =
		input.block_id === undefined
			? { text: input.task ?? "" }
			: { block_id: input.block_id };
	return editMcpNote(
		gateway,
		identity,
		input.path,
		input.etag,
		{
			kind: "set_task",
			selector,
			done: input.done,
			...(input.date === undefined ? {} : { date: input.date }),
		},
		input.idempotency_key,
		responseProduction,
		byteReservation,
		input.guide_tokens,
	);
}

/** Append one immutable payload under its required client-scoped receipt key. */
export function appendMcpNote(
	gateway: McpMutationGateway,
	identity: AuthorizationContext,
	input: McpAppendToNoteInput,
	responseProduction: Promise<void>,
	byteReservation?: AdmissionByteReservation,
) {
	const intent = {
		op: "append" as const,
		paths: [input.path],
		precondition: { kind: "none" as const },
		epoch: input.epoch,
		payload_hash: "0".repeat(64),
		size: new TextEncoder().encode(input.text).byteLength,
	};
	const descriptor = OperationDescriptorSchema.parse({
		op: "append",
		paths: [input.path],
		precondition: { kind: "none" },
		epoch: input.epoch,
	});
	const command: FileCommand = {
		op: "append",
		intent,
		content: input.text,
		key: input.idempotency_key,
	};
	return runMutation(
		gateway,
		identity,
		"vault:write",
		"append",
		input.epoch,
		responseProduction,
		async (ownedGateway) => {
			const prepared = await prepareTextPayload(
				new TextEncoder().encode(input.text),
			);
			command.intent.payload_hash = prepared.payload_hash;
			return executeFileCommand(
				ownedGateway,
				identity,
				descriptor,
				input.idempotency_key,
				async () => ({ ...command, content: prepared.content }),
				responseProduction,
				byteReservation,
			);
		},
		input.guide_tokens,
	);
}

/** Delete a note only at the exact ETag supplied by the caller. */
export function deleteMcpNote(
	gateway: McpMutationGateway,
	identity: AuthorizationContext,
	input: McpDeleteNoteInput,
	responseProduction: Promise<void>,
) {
	const epoch = parseETag(input.etag).epoch;
	const descriptor = TextMutationDescriptorSchema.parse({
		op: "delete",
		paths: [input.path],
		precondition: { kind: "match", etag: input.etag },
		epoch,
	});
	return runMutation(
		gateway,
		identity,
		"vault:delete",
		"delete",
		epoch,
		responseProduction,
		(ownedGateway) =>
			executeTextMutation(
				ownedGateway,
				identity,
				descriptor,
				undefined,
				async () => prepareTextPayload(new Uint8Array()),
				undefined,
				responseProduction,
			),
		input.guide_tokens,
	);
}

/** Restore a retained revision in place while preserving the displaced current revision. */
export async function restoreMcpNote(
	gateway: McpMutationGateway,
	identity: AuthorizationContext,
	input: McpRestoreNoteInput,
	responseProduction: Promise<void>,
	byteReservation?: AdmissionByteReservation,
): Promise<McpMutationOutcome> {
	const current = parseETag(input.current_etag);
	const source = parseETag(input.source_etag);
	if (current.epoch !== source.epoch) {
		const owner = settledMutationOwner();
		if (!identity.scopes.includes("vault:write"))
			return { ok: false, failure: { kind: "forbidden_scope" }, owner };
		const epoch = await gateway.getCurrentEpoch(identity, "restore");
		return epoch.ok
			? {
					ok: false,
					failure: {
						kind: "epoch_mismatch",
						current_epoch: epoch.current_epoch,
					},
					epoch: epoch.current_epoch,
					owner,
				}
			: { ok: false, failure: epoch.failure, owner };
	}
	const descriptor = OperationDescriptorSchema.parse({
		op: "restore",
		paths: [input.path],
		precondition: { kind: "match", etag: input.current_etag },
		epoch: current.epoch,
	});
	const command: FileCommand = {
		op: "restore",
		intent: {
			...descriptor,
			op: "restore",
			payload_hash: "0".repeat(64),
			size: 0,
		},
		body: {
			source_rev: source.rev,
			as_conflict_copy: input.as_conflict_copy ?? false,
		},
	};
	return runMutation(
		gateway,
		identity,
		"vault:write",
		"restore",
		current.epoch,
		responseProduction,
		(ownedGateway) =>
			executeFileCommand(
				ownedGateway,
				identity,
				descriptor,
				undefined,
				async () => {
					const payload = await prepareTextPayload(
						new TextEncoder().encode(JSON.stringify(command.body)),
					);
					return {
						...command,
						intent: {
							...command.intent,
							payload_hash: payload.payload_hash,
							size: payload.size,
						},
					};
				},
				responseProduction,
				byteReservation,
			),
		input.guide_tokens,
	);
}
