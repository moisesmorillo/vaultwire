import type {
	AdmissionCompletion,
	AdmissionFinishResult,
	AdmissionResult,
	AuthorizationContext,
	BlobDeclaration,
	CurrentEpochOperation,
	CurrentEpochResult,
	EditChanges,
	GuideReadOptions,
	IdempotencyKey,
	OperationDescriptor,
	OperationIntent,
	TextMutationBeginResult,
	TextMutationDescriptor,
	TextMutationIntent,
	TextMutationResult,
	TextPayload,
	TextReadRequest,
	TextReadResult,
} from "@vaultwire/protocol";
import { EMPTY_PAYLOAD_HASH } from "@vaultwire/protocol";
import {
	type AdmissionByteReservation,
	LOCAL_ADMISSION_RETRY_SECONDS,
	REST_BODY_BYTE_ALLOWANCE,
} from "@worker/application/admission-budget";
import type { BlobVaultGateway } from "@worker/application/blobs";
import { tryAcquireBodySlot } from "@worker/application/body-budget";
import { singleRegionChanges } from "@worker/application/edit-evidence";
import { FileOperationDenied } from "@worker/application/files";
import {
	matchingHeadingLines,
	outlineMarkdown,
	sectionEndOffset,
} from "@worker/application/markdown-sections";

/** Promise-based boundary to the Durable Object text authority. */
export interface TextVaultGateway extends BlobVaultGateway {
	/** Return authoritative epoch metadata after revocation and scope checks without an admission. */
	getCurrentEpoch(
		context: AuthorizationContext,
		operation: CurrentEpochOperation,
	): Promise<CurrentEpochResult>;
	/** Reserve durable ownership before the Worker reads request bytes. */
	beginMutation(
		context: AuthorizationContext,
		descriptor: OperationDescriptor,
		key?: IdempotencyKey,
	): Promise<TextMutationBeginResult>;
	/** Bind the observed body identity to the reservation and recheck current policy. */
	authorize(
		context: AuthorizationContext,
		intent: OperationIntent,
		admissionId?: string,
	): Promise<AdmissionResult>;
	/**
	 * Commit the authorized bytes or return a canonical domain failure. `guideTokens` are the MCP
	 * `guide_tokens` of the call. Only an MCP gateway forwards them; the REST route ignores them.
	 */
	commitText(
		context: AuthorizationContext,
		intent: TextMutationIntent,
		ticketId: string,
		content: string | undefined,
		key?: IdempotencyKey,
		guideTokens?: readonly string[],
	): Promise<TextMutationResult>;
	/** Settle known work or retain uncertain work until its original deadline. */
	finishAdmission(
		context: AuthorizationContext,
		ticketId: string,
		completion: AdmissionCompletion,
	): Promise<AdmissionFinishResult>;
	/**
	 * Select current or retained text under the active response ticket and current read policy.
	 * `guide` comes only from MCP reads. It asks for the guide chain and, when allowed, a token.
	 */
	readText(
		context: AuthorizationContext,
		request: TextReadRequest,
		admissionId: string,
		guide?: GuideReadOptions,
	): Promise<TextReadResult>;
}

/**
 * Insert text at the end of the first matching heading section without normalizing source bytes.
 * The trimmed heading must match a body ATX heading outside fenced code exactly. The scan starts
 * after leading YAML frontmatter, so frontmatter lines never match and never open a fence, and
 * the frontmatter bytes stay unchanged. When none matches and the request starts with one to six
 * `#` and whitespace, the lookup retries once without that prefix. Returns undefined when
 * neither lookup matches. Otherwise returns the new content and `offset`, the UTF-16 position
 * of `text` in it.
 */
export function appendTextUnderHeadingAt(
	content: string,
	heading: string,
	text: string,
): { content: string; offset: number } | undefined {
	const outline = outlineMarkdown(content, { skipFrontmatter: true });
	const { lines } = outline;
	const first = matchingHeadingLines(outline, heading)[0] ?? -1;
	if (first < 0) return undefined;
	const insertion = sectionEndOffset(outline, first, true, content.length);
	let lineEnding = "\n";
	const boundaryIndex =
		insertion === content.length
			? lines.length
			: lines.findIndex((line) => line.start === insertion);
	for (let index = boundaryIndex - 1; index >= first; index -= 1) {
		const ending = lines[index]?.ending;
		if (ending) {
			lineEnding = ending;
			break;
		}
	}
	if (insertion < content.length)
		return {
			content: `${content.slice(0, insertion)}${text}${lineEnding}${content.slice(insertion)}`,
			offset: insertion,
		};
	const prefix = /(?:\r\n|\n|\r)$/.test(content) ? "" : lineEnding;
	return {
		content: `${content}${prefix}${text}`,
		offset: content.length + prefix.length,
	};
}

/**
 * Apply the `appendTextUnderHeadingAt` rule and return the new content with its change evidence:
 * one entry whose region is the appended text in the new content. Returns undefined when no
 * heading matches.
 */
export function appendUnderHeadingWithChanges(
	content: string,
	heading: string,
	text: string,
): { content: string; changes: EditChanges } | undefined {
	const appended = appendTextUnderHeadingAt(content, heading, text);
	if (appended === undefined) return undefined;
	return {
		content: appended.content,
		changes: singleRegionChanges(
			appended.content,
			appended.offset,
			text.length,
		),
	};
}

/**
 * Reserve PUT capacity before body demand, then authorize and publish the exact mutation.
 * Optional response production retains that capacity after operation cleanup. DELETE does not acquire a body slot.
 */
export async function executeTextMutation(
	gateway: TextVaultGateway,
	context: AuthorizationContext,
	descriptor: TextMutationDescriptor,
	key: IdempotencyKey | undefined,
	readPayload: () => Promise<TextPayload>,
	declaration?: BlobDeclaration,
	responseProduction?: Promise<void>,
	byteReservation?: AdmissionByteReservation,
): Promise<TextMutationResult> {
	if (descriptor.op === "put") {
		const release = tryAcquireBodySlot(
			responseProduction,
			REST_BODY_BYTE_ALLOWANCE,
			byteReservation,
		);
		if (release === undefined)
			return {
				ok: false,
				failure: {
					kind: "admission_limited",
					retry_after_seconds: LOCAL_ADMISSION_RETRY_SECONDS,
				},
			};
		try {
			return await executeTextMutationWithSlot(
				gateway,
				context,
				descriptor,
				key,
				readPayload,
				declaration,
			);
		} finally {
			release();
		}
	}
	return executeTextMutationWithSlot(
		gateway,
		context,
		descriptor,
		key,
		readPayload,
		declaration,
	);
}

/** Run the complete reservation and body lifetime after the caller acquires capacity. */
async function executeTextMutationWithSlot(
	gateway: TextVaultGateway,
	context: AuthorizationContext,
	descriptor: TextMutationDescriptor,
	key: IdempotencyKey | undefined,
	readPayload: () => Promise<TextPayload>,
	declaration?: BlobDeclaration,
): Promise<TextMutationResult> {
	const reservation = await gateway.beginMutation(context, descriptor, key);
	if (!reservation.ok) return reservation;
	let payload: TextPayload | undefined;
	try {
		payload =
			descriptor.op === "delete"
				? { content: "", payload_hash: EMPTY_PAYLOAD_HASH, size: 0 }
				: await readPayload();
		if (
			declaration !== undefined &&
			(payload.payload_hash !== declaration.payload_hash ||
				payload.size !== declaration.size)
		)
			throw new FileOperationDenied({ kind: "blob_integrity_mismatch" });
	} catch (error) {
		try {
			await gateway.finishAdmission(
				context,
				reservation.lease.admission_id,
				"settled",
			);
		} catch {
			// Keep the client-facing body failure even if settlement is unknown.
		}
		return {
			ok: false,
			failure:
				error instanceof FileOperationDenied
					? declaration !== undefined && error.failure.kind === "text_too_large"
						? { kind: "blob_integrity_mismatch" }
						: error.failure
					: { kind: "invalid_request" },
		};
	}
	const intent: TextMutationIntent = {
		...descriptor,
		payload_hash: payload.payload_hash,
		size: payload.size,
	};
	let authorized: AdmissionResult;
	try {
		authorized = await gateway.authorize(
			context,
			intent,
			reservation.lease.admission_id,
		);
	} catch (error) {
		try {
			await gateway.finishAdmission(
				context,
				reservation.lease.admission_id,
				"uncertain",
			);
		} catch {
			// Preserve the original RPC failure and the original admission deadline.
		}
		throw error;
	}
	if (!authorized.ok) {
		try {
			await gateway.finishAdmission(
				context,
				reservation.lease.admission_id,
				"settled",
			);
		} catch {
			// Preserve the canonical authorization failure if settlement is unknown.
		}
		return { ok: false, failure: authorized.failure };
	}
	let result: TextMutationResult;
	try {
		result = await gateway.commitText(
			context,
			intent,
			authorized.ticket.id,
			descriptor.op === "delete" ? undefined : payload.content,
			key,
		);
	} catch (error) {
		try {
			await gateway.finishAdmission(context, authorized.ticket.id, "uncertain");
		} catch {
			// Keep the original failure and let the original deadline release ownership.
		}
		throw error;
	}
	try {
		await gateway.finishAdmission(context, authorized.ticket.id, "settled");
	} catch {
		// The confirmed commit result takes precedence over a failed cleanup RPC.
	}
	return result;
}
