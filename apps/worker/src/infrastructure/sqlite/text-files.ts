import type {
	AdmissionRoute,
	AuthorizationContext,
	HistoryRequest,
	IdempotencyKey,
	MutationReceipt,
	OperationDescriptor,
	OperationIntent,
	RenameReservation,
	TextMutationBeginResult,
	TextMutationIntent,
	TextMutationResult,
	TextReadRequest,
	TextReadResponse,
	TextReadResult,
} from "@vaultwire/protocol";
import {
	BlobDeclarationSchema,
	BlobMetadataSchema,
	classifyFilePath,
	EMPTY_PAYLOAD_HASH,
	EpochSchema,
	formatETag,
	OperationDescriptorSchema,
	pathKey,
	TextMutationDescriptorSchema,
	TextMutationIntentSchema,
	TextReadRequestSchema,
	TextReadResponseSchema,
} from "@vaultwire/protocol";
import {
	AdmissionDenied,
	type PreparedOperation,
	prepareOperation,
} from "@worker/application/admission";
import {
	BLOB_GC_HELD_RETRY_SECONDS,
	type BlobHolds,
} from "@worker/application/blob-gc-guard";
import type {
	BlobEvidence,
	BlobMetadataReadResult,
	BlobStore,
} from "@worker/application/blobs";
import { FileOperationDenied } from "@worker/application/files";
import {
	describeGuideChain,
	type GuideDelivery,
	type GuideReadSelection,
	type GuideWriteGate,
	isGuidePath,
	isUsableGuideSize,
	requestsGuideToken,
} from "@worker/application/folder-guides";
import type { DeliveredRead } from "@worker/application/guide-tokens";
import type { ImmutableFileCommand } from "@worker/application/history";
import {
	bodyReadWindow,
	FRONTMATTER_LOOKAHEAD_UNITS,
	FRONTMATTER_PREFIX_UNITS,
	frontmatterBodyOffset,
} from "@worker/application/markdown-sections";
import { prepareTextPayload } from "@worker/application/text-payload";
import {
	assertPolicyInTransaction,
	type SqliteAdmissionAuthority,
	type VaultTransaction,
} from "@worker/infrastructure/sqlite/admission";
import {
	addLogicalPayload,
	changeLogicalPayloadBytes,
	revisionLogicalPayloadBytes,
} from "@worker/infrastructure/sqlite/capacity";
import {
	ensureGuideTokenKey,
	readGuideChain,
} from "@worker/infrastructure/sqlite/folder-guides";
import { SqliteHistoryStore } from "@worker/infrastructure/sqlite/history";
import type { SqliteMutationCoordinator } from "@worker/infrastructure/sqlite/mutations";
import {
	blobGc,
	blobRefs,
	changes,
	files,
	meta,
	revisions,
	vaultSchema,
} from "@worker/infrastructure/sqlite/schema-model";
import { publishTombstoneAt } from "@worker/infrastructure/sqlite/text-publication";
import type { Logger } from "drizzle-orm";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

/** Stores and reads exact inline text through native SQLite transactions. */
export class SqliteTextStore {
	private readonly db;
	private readonly history: SqliteHistoryStore;

	/** Bind the native store, atomic coordinator, and Unix-millisecond clock. */
	constructor(
		storage: DurableObjectStorage,
		private readonly coordinator: SqliteMutationCoordinator,
		private readonly ports: {
			now: () => number;
			logger?: Logger;
			blobStore?: BlobStore;
			/**
			 * The holds of the blob cleanup, which live in the bucket guard. A held content is
			 * never published. Absent for direct native callers that publish no blob.
			 */
			blobHolds?: BlobHolds;
			/** Optional for direct native callers. Public response reads always supply the shared authority and a ticket. */
			admissions?: SqliteAdmissionAuthority;
		},
	) {
		this.db = drizzle(storage, { schema: vaultSchema, logger: ports.logger });
		this.history = new SqliteHistoryStore(storage, coordinator, ports);
	}

	/** Reserve a ticket on `route` and an optional idempotency claim for a text mutation. */
	async beginMutation(
		context: AuthorizationContext,
		descriptor: OperationDescriptor,
		route: AdmissionRoute,
		key?: IdempotencyKey,
	): Promise<TextMutationBeginResult> {
		const parsed = OperationDescriptorSchema.safeParse(descriptor);
		if (!parsed.success)
			return { ok: false, failure: { kind: "invalid_request" } };
		const path = parsed.data.paths[0];
		if (path === undefined)
			return { ok: false, failure: { kind: "invalid_request" } };
		if (parsed.data.op === "append" || parsed.data.op === "edit") {
			if (parsed.data.epoch === undefined)
				return { ok: false, failure: { kind: "invalid_request" } };
			if (key === undefined)
				return { ok: false, failure: { kind: "idempotency_key_required" } };
			return this.coordinator.beginMutation(context, parsed.data, route, key);
		}
		if (parsed.data.op === "restore")
			return this.coordinator.beginMutation(context, parsed.data, route, key);
		const textDescriptor = TextMutationDescriptorSchema.safeParse(parsed.data);
		if (!textDescriptor.success)
			return { ok: false, failure: { kind: "invalid_request" } };
		if (
			classifyFilePath(path) === "other" &&
			parsed.data.op !== "put" &&
			parsed.data.op !== "delete"
		)
			return { ok: false, failure: { kind: "not_implemented" } };
		return this.coordinator.beginMutation(
			context,
			textDescriptor.data,
			route,
			key,
		);
	}

	/**
	 * Recompute payload identity, consume the ticket on `route`, and publish text plus receipt
	 * atomically. `gate` is the MCP write gate of the publication transaction.
	 */
	async commitText(
		context: AuthorizationContext,
		intent: TextMutationIntent,
		ticketId: string,
		content: string | undefined,
		route: AdmissionRoute,
		key?: IdempotencyKey,
		gate?: GuideWriteGate,
	): Promise<TextMutationResult> {
		const parsed = TextMutationIntentSchema.safeParse(intent);
		if (!parsed.success)
			return { ok: false, failure: { kind: "invalid_request" } };
		const operationIntent = parsed.data;
		if (
			operationIntent.op !== "delete" &&
			classifyFilePath(operationIntent.paths[0] ?? "") === "other"
		)
			return { ok: false, failure: { kind: "not_implemented" } };
		if (operationIntent.op === "delete") {
			if (
				content !== undefined ||
				operationIntent.payload_hash !== EMPTY_PAYLOAD_HASH ||
				operationIntent.size !== 0
			)
				return { ok: false, failure: { kind: "invalid_request" } };
		} else {
			if (content === undefined)
				return { ok: false, failure: { kind: "invalid_request" } };
			try {
				const payload = await prepareTextPayload(
					new TextEncoder().encode(content),
				);
				if (
					payload.content !== content ||
					payload.payload_hash !== operationIntent.payload_hash ||
					payload.size !== operationIntent.size
				)
					return { ok: false, failure: { kind: "invalid_request" } };
			} catch (error) {
				if (error instanceof FileOperationDenied)
					return { ok: false, failure: error.failure };
				throw error;
			}
		}
		let operation: PreparedOperation;
		try {
			operation = await prepareOperation(context, operationIntent);
		} catch (error) {
			if (error instanceof AdmissionDenied)
				return { ok: false, failure: error.failure };
			throw error;
		}
		const now = this.ports.now();
		if (!Number.isSafeInteger(now))
			return { ok: false, failure: { kind: "invalid_request" } };
		try {
			return this.coordinator.commit(
				context,
				operation,
				ticketId,
				route,
				key,
				(tx) => publishText(tx, context, operationIntent, content, now),
				gate,
			);
		} catch (error) {
			if (error instanceof FileOperationDenied)
				return { ok: false, failure: error.failure };
			throw error;
		}
	}

	/**
	 * Verify immutable R2 evidence, then atomically publish one blob reference under the ticket on
	 * `route`. `gate` is the MCP write gate of the publication transaction. The upload bytes are
	 * already stored when it runs, so a refused upload leaves them unreferenced, as any refused
	 * blob commit does.
	 */
	async commitBlob(
		context: AuthorizationContext,
		intent: TextMutationIntent,
		ticketId: string,
		route: AdmissionRoute,
		key?: IdempotencyKey,
		gate?: GuideWriteGate,
	): Promise<TextMutationResult> {
		const parsed = TextMutationIntentSchema.safeParse(intent);
		if (!parsed.success || parsed.data.op !== "put")
			return { ok: false, failure: { kind: "invalid_request" } };
		const operationIntent = parsed.data;
		const path = operationIntent.paths[0] ?? "";
		if (operationIntent.size <= 1_000_000 && classifyFilePath(path) !== "other")
			return { ok: false, failure: { kind: "invalid_request" } };
		if (!this.ports.blobStore)
			return {
				ok: false,
				failure: { kind: "blob_storage_unavailable", retry_after_seconds: 1 },
			};
		let operation: PreparedOperation;
		try {
			operation = await prepareOperation(context, operationIntent);
		} catch (error) {
			if (error instanceof AdmissionDenied)
				return { ok: false, failure: error.failure };
			throw error;
		}
		const preflight = this.coordinator.preflight(
			context,
			operation,
			ticketId,
			route,
			key,
		);
		if (preflight) return preflight;
		const declaration = BlobDeclarationSchema.parse({
			payload_hash: operationIntent.payload_hash,
			size: operationIntent.size,
		});
		// The guard state is in memory after the first read of this instance, so this makes no
		// bucket request for an upload. Without the state, no content is published.
		try {
			await this.ports.blobHolds?.ready();
		} catch {
			return {
				ok: false,
				failure: { kind: "blob_storage_unavailable", retry_after_seconds: 1 },
			};
		}
		const gcGeneration = this.capturePublicationFence(declaration.payload_hash);
		if (typeof gcGeneration !== "number")
			return {
				ok: false,
				failure: {
					kind: "blob_gc_in_progress",
					retry_after_seconds: gcGeneration.retry,
				},
			};
		let evidence: BlobEvidence | undefined;
		try {
			evidence = await this.ports.blobStore.head(declaration.payload_hash);
		} catch {
			return {
				ok: false,
				failure: { kind: "blob_storage_unavailable", retry_after_seconds: 1 },
			};
		}
		if (!evidence)
			return {
				ok: false,
				failure: { kind: "blob_storage_unavailable", retry_after_seconds: 1 },
			};
		if (
			evidence.hash !== declaration.payload_hash ||
			evidence.size !== declaration.size
		)
			return { ok: false, failure: { kind: "blob_integrity_mismatch" } };
		const now = this.ports.now();
		if (!Number.isSafeInteger(now))
			return { ok: false, failure: { kind: "invalid_request" } };
		try {
			return this.coordinator.commit(
				context,
				operation,
				ticketId,
				route,
				key,
				(tx) => {
					assertBlobGcPublicationFence(
						tx,
						declaration.payload_hash,
						gcGeneration,
						this.ports.blobHolds,
					);
					return publishBlob(tx, context, operationIntent, now);
				},
				gate,
			);
		} catch (error) {
			if (error instanceof FileOperationDenied)
				return { ok: false, failure: error.failure };
			throw error;
		}
	}

	/**
	 * Capture the generation fence before R2 metadata I/O. Instead of the generation, it gives
	 * the seconds before a next try for a hash that a cleanup marked, and for a hash that the
	 * bucket guard holds because the result of a delete request for it is not known.
	 */
	private capturePublicationFence(hash: string): number | { retry: number } {
		return this.db.transaction((tx) => {
			if (this.ports.blobHolds?.held(hash))
				return { retry: BLOB_GC_HELD_RETRY_SECONDS };
			const marked = tx
				.select({ hash: blobGc.hash })
				.from(blobGc)
				.where(eq(blobGc.hash, hash))
				.all()[0];
			if (marked) return { retry: 1 };
			return parseBlobGcGeneration(
				tx
					.select({ value: meta.value })
					.from(meta)
					.where(eq(meta.key, "blob_gc_generation"))
					.all()[0]?.value,
			);
		});
	}

	/** Reserve rename source capacity on `route` before the body reveals its destination. */
	beginRenameSource(
		context: AuthorizationContext,
		reservation: RenameReservation,
		route: AdmissionRoute,
		key?: IdempotencyKey,
	) {
		return this.coordinator.beginRenameSource(context, reservation, route, key);
	}

	/**
	 * Commit one native history command through the shared admission coordinator, under the ticket
	 * on `route`, with the optional MCP write `gate`.
	 */
	commitFileCommand(
		context: AuthorizationContext,
		intent: OperationIntent,
		ticketId: string,
		command: ImmutableFileCommand,
		route: AdmissionRoute,
		key?: IdempotencyKey,
		gate?: GuideWriteGate,
	): Promise<TextMutationResult> {
		return this.history.commitFileCommand(
			context,
			intent,
			ticketId,
			command,
			route,
			key,
			gate,
		);
	}

	/**
	 * Return the guide token key text in its own short transaction, creating it on first use, or
	 * `undefined` when the stored value is not a valid key. The Vault calls it before an MCP write
	 * with the feature on, then verifies the tokens outside any transaction.
	 */
	guideTokenKey(): string | undefined {
		return this.db.transaction((tx) => ensureGuideTokenKey(tx));
	}

	/** Read retained content-free history metadata after native policy checks. */
	readHistory(context: AuthorizationContext, request: HistoryRequest) {
		return this.history.readHistory(context, request);
	}

	/**
	 * Select blob metadata under current policy. A supplied response ticket also fences selection
	 * in the same transaction. With `guide`, the same transaction also looks up the guide chain of
	 * the path and returns it as `guide` when it is not empty. A blob read never records a guide
	 * delivery.
	 */
	async readBlobMetadata(
		context: AuthorizationContext,
		request: TextReadRequest,
		admissionId?: string,
		guide?: GuideReadSelection,
	): Promise<BlobMetadataReadResult> {
		const parsed = TextReadRequestSchema.safeParse(request);
		if (!parsed.success)
			return { ok: false, failure: { kind: "invalid_request" } };
		const value = parsed.data;
		const descriptor: OperationDescriptor = {
			op: "read",
			paths: [value.path],
			precondition: { kind: "none" },
			...(value.epoch === undefined ? {} : { epoch: value.epoch }),
		};
		const operation =
			admissionId === undefined
				? undefined
				: await prepareOperation(context, {
						op: "read",
						paths: [value.path],
						precondition: { kind: "none" },
						payload_hash: EMPTY_PAYLOAD_HASH,
						size: 0,
					});

		try {
			return await this.db.transaction((tx) => {
				const epoch = assertPolicyInTransaction(tx, context, {
					client_id: context.client_id,
					descriptor,
					descriptorFingerprint: "",
				});
				if (operation !== undefined && admissionId !== undefined) {
					if (!this.ports.admissions)
						throw new Error("Content read admission authority is absent");
					this.ports.admissions.assertReadTicketInTransaction(
						tx,
						context,
						operation,
						admissionId,
					);
				}
				const row =
					value.rev === undefined
						? tx.select().from(files).where(eq(files.path, value.path)).all()[0]
						: tx
								.select()
								.from(revisions)
								.where(
									and(
										eq(revisions.path, value.path),
										eq(revisions.rev, value.rev),
									),
								)
								.all()[0];
				if (!row)
					return {
						ok: false,
						failure: {
							kind: value.rev === undefined ? "not_found" : "revision_pruned",
						},
					};
				if (row.kind !== "blob")
					return { ok: false, failure: { kind: "not_implemented" } };
				const deleted = row.deleted === 1;
				const body = BlobMetadataSchema.parse({
					path: row.path,
					etag: formatETag(epoch, row.rev),
					hash: deleted ? "" : row.hash,
					size: deleted ? 0 : row.size,
					kind: "blob",
					deleted,
					origin: row.origin,
					updated_at: "at" in row ? row.at : row.updatedAt,
					large:
						!deleted &&
						(classifyFilePath(row.path ?? "") === "markdown" ||
							classifyFilePath(row.path ?? "") === "canvas") &&
						row.size > 1_000_000,
				});
				const chain =
					guide === undefined
						? undefined
						: describeGuideChain(readGuideChain(tx, value.path, guide.config));
				return chain === undefined
					? { ok: true, body }
					: { ok: true, body, guide: chain };
			});
		} catch (error) {
			if (error instanceof AdmissionDenied)
				return { ok: false, failure: error.failure };
			throw error;
		}
	}

	/**
	 * Select text under current policy. A supplied response ticket also fences selection in the same transaction.
	 * With `exclude_frontmatter`, a live revision finds its body start on the stored text and returns only the
	 * body part of the window, with `body_offset`. A frontmatter that does not end in the first 65,536 UTF-16
	 * units gives `body_offset: null` and an empty fragment. Tombstones carry no `body_offset`.
	 * `truncated` keeps the plain rule of the requested window, and `body_truncated` follows the body window.
	 *
	 * With `guide`, the same transaction looks up the guide chain of the path and returns it as
	 * `guide` when it is not empty, on a body-only read too. It also records `delivery` from the
	 * selected row when `guide.token` is true and the read is a full read of a usable guide: a
	 * current, live, inline row whose name is the guide name, at most 65,536 UTF-8 bytes, read with
	 * no offset, no length, and no `exclude_frontmatter`, and with no `guide.etag` or a matching
	 * one. The record needs the guide token key. The first such read creates it. A stored key that
	 * does not decode fails the read with `guide_config_invalid`. The caller signs the record after
	 * the transaction commits.
	 */
	async readText(
		context: AuthorizationContext,
		request: TextReadRequest,
		admissionId?: string,
		guide?: GuideReadSelection,
	): Promise<DeliveredRead<TextReadResult>> {
		const parsed = TextReadRequestSchema.safeParse(request);
		if (!parsed.success)
			return { ok: false, failure: { kind: "invalid_request" } };
		const value = parsed.data;
		const descriptor: OperationDescriptor = {
			op: "read",
			paths: [value.path],
			precondition: { kind: "none" },
			...(value.epoch === undefined ? {} : { epoch: value.epoch }),
		};
		const operation =
			admissionId === undefined
				? undefined
				: await prepareOperation(context, {
						op: "read",
						paths: [value.path],
						precondition: { kind: "none" },
						payload_hash: EMPTY_PAYLOAD_HASH,
						size: 0,
					});

		try {
			const result = await this.db.transaction((tx) => {
				const epoch = assertPolicyInTransaction(tx, context, {
					client_id: context.client_id,
					descriptor,
					descriptorFingerprint: "",
				});
				if (operation !== undefined && admissionId !== undefined) {
					if (!this.ports.admissions)
						throw new Error("Content read admission authority is absent");
					this.ports.admissions.assertReadTicketInTransaction(
						tx,
						context,
						operation,
						admissionId,
					);
				}
				const revision = value.rev;
				const row =
					revision === undefined
						? tx
								.select({
									path: files.path,
									rev: files.rev,
									hash: files.hash,
									size: files.size,
									kind: files.kind,
									content: files.content,
									deleted: files.deleted,
									origin: files.origin,
									at: files.updatedAt,
								})
								.from(files)
								.where(eq(files.path, value.path))
								.all()[0]
						: tx
								.select({
									path: revisions.path,
									rev: revisions.rev,
									hash: revisions.hash,
									size: revisions.size,
									kind: revisions.kind,
									content: revisions.content,
									deleted: revisions.deleted,
									origin: revisions.origin,
									at: revisions.at,
								})
								.from(revisions)
								.where(
									and(
										eq(revisions.path, value.path),
										eq(revisions.rev, revision),
									),
								)
								.all()[0];
				if (!row)
					return {
						ok: false as const,
						failure: {
							kind:
								revision === undefined
									? ("not_found" as const)
									: ("revision_pruned" as const),
						},
					};
				if (row.kind !== "text")
					return {
						ok: false as const,
						failure: { kind: "not_implemented" as const },
					};
				const deleted = row.deleted === 1;
				const fullText = deleted ? "" : row.content;
				if (fullText === null)
					return {
						ok: false as const,
						failure: { kind: "not_implemented" as const },
					};
				/**
				 * Add the guide chain of the path and, for a full read of a usable guide, the
				 * delivery record of the selected row. A body-only read gets the chain only,
				 * because `requestsGuideToken` refuses it.
				 */
				const withGuide = (body: TextReadResponse) => {
					if (guide === undefined) return { ok: true as const, body };
					const chain = describeGuideChain(
						readGuideChain(tx, value.path, guide.config),
					);
					let delivery: GuideDelivery | undefined;
					if (
						guide.token &&
						revision === undefined &&
						!deleted &&
						!body.truncated &&
						requestsGuideToken(value) &&
						(guide.etag === undefined || guide.etag === body.etag) &&
						isGuidePath(body.path, guide.config) &&
						isUsableGuideSize(row.size)
					) {
						const key = ensureGuideTokenKey(tx);
						if (key === undefined)
							return {
								ok: false as const,
								failure: { kind: "guide_config_invalid" as const },
							};
						delivery = {
							record: { epoch, path: body.path, rev: row.rev },
							key,
						};
					}
					return {
						ok: true as const,
						body,
						...(chain === undefined ? {} : { guide: chain }),
						...(delivery === undefined ? {} : { delivery }),
					};
				};
				if (value.exclude_frontmatter === true && !deleted) {
					const window = FRONTMATTER_PREFIX_UNITS + FRONTMATTER_LOOKAHEAD_UNITS;
					const bodyOffset = frontmatterBodyOffset(
						fullText.slice(0, window),
						fullText.length <= window,
					);
					const selection =
						bodyOffset === null
							? {
									start: value.offset ?? 0,
									end: value.offset ?? 0,
									truncated: true,
								}
							: bodyReadWindow(
									fullText.length,
									bodyOffset,
									value.offset ?? 0,
									value.length,
								);
					const content = fullText.slice(selection.start, selection.end);
					const requestedOffset = value.offset ?? 0;
					const requested = fullText.slice(
						requestedOffset,
						requestedOffset + (value.length ?? fullText.length),
					);
					const body: TextReadResponse = TextReadResponseSchema.parse({
						path: row.path,
						etag: formatETag(epoch, row.rev),
						hash: row.hash,
						size: row.size,
						kind: "text",
						deleted,
						origin: row.origin,
						updated_at: row.at,
						content,
						offset: selection.start,
						length: content.length,
						truncated:
							requestedOffset !== 0 || requested.length !== fullText.length,
						body_offset: bodyOffset,
						body_truncated: selection.truncated,
					});
					return withGuide(body);
				}
				const offset = value.offset ?? 0;
				const selected = fullText.slice(
					offset,
					offset + (value.length ?? fullText.length),
				);
				const body: TextReadResponse = TextReadResponseSchema.parse({
					path: row.path,
					etag: formatETag(epoch, row.rev),
					hash: deleted ? "" : row.hash,
					size: deleted ? 0 : row.size,
					kind: "text",
					deleted,
					origin: row.origin,
					updated_at: row.at,
					content: deleted ? null : selected,
					offset,
					length: deleted ? 0 : selected.length,
					truncated:
						!deleted && (offset !== 0 || selected.length !== fullText.length),
				});
				return withGuide(body);
			});
			return result;
		} catch (error) {
			if (error instanceof AdmissionDenied)
				return { ok: false, failure: error.failure };
			throw error;
		}
	}
}

/**
 * Reject a blob publish when collection changed authority after its R2 HEAD evidence, and when
 * the bucket guard holds the hash. The guard answers from memory, in the same turn as the
 * commit, so a hold that the cleanup stored during the HEAD read refuses this publish.
 */
function assertBlobGcPublicationFence(
	tx: VaultTransaction,
	hash: string,
	observedGeneration: number,
	holds?: BlobHolds,
): void {
	if (holds?.held(hash))
		throw new FileOperationDenied({
			kind: "blob_gc_in_progress",
			retry_after_seconds: BLOB_GC_HELD_RETRY_SECONDS,
		});
	const marked = tx
		.select({ hash: blobGc.hash })
		.from(blobGc)
		.where(eq(blobGc.hash, hash))
		.all()[0];
	const current = parseBlobGcGeneration(
		tx
			.select({ value: meta.value })
			.from(meta)
			.where(eq(meta.key, "blob_gc_generation"))
			.all()[0]?.value,
	);
	if (marked || current !== observedGeneration)
		throw new FileOperationDenied({
			kind: "blob_gc_in_progress",
			retry_after_seconds: 1,
		});
}

/** Parse a canonical, nonnegative publication-fence generation from metadata. */
function parseBlobGcGeneration(value: string | undefined): number {
	const generation = Number(value);
	if (
		value === undefined ||
		!Number.isSafeInteger(generation) ||
		generation < 0 ||
		String(generation) !== value
	)
		throw new Error("Invalid blob-GC publication generation");
	return generation;
}

/** Write one blob revision only inside the exact ticket and final collection-fence transaction.
 *
 * The caller must verify the candidate hash's HEAD evidence and recheck its observed
 * collection generation here. This function retains the exact hash in current state,
 * retained history, and the historical `blob_refs` registry.
 */
function publishBlob(
	tx: VaultTransaction,
	context: AuthorizationContext,
	intent: TextMutationIntent,
	now: number,
): MutationReceipt {
	const path = intent.paths[0];
	if (path === undefined) throw new Error("Blob mutation has no path");
	const prior = tx.select().from(files).where(eq(files.path, path)).all()[0];
	const revision = (prior?.rev ?? 0) + 1;
	if (!Number.isSafeInteger(revision) || revision <= 0)
		throw new FileOperationDenied({ kind: "invalid_request" });
	const existingRef = tx
		.select()
		.from(blobRefs)
		.where(eq(blobRefs.hash, intent.payload_hash))
		.all()[0];
	if (existingRef && existingRef.size !== intent.size)
		throw new FileOperationDenied({ kind: "blob_integrity_mismatch" });
	const head = parseCounter(
		tx
			.select({ value: meta.value })
			.from(meta)
			.where(eq(meta.key, "head_seq"))
			.all()[0]?.value,
	);
	const live = parseCounter(
		tx
			.select({ value: meta.value })
			.from(meta)
			.where(eq(meta.key, "live_file_count"))
			.all()[0]?.value,
	);
	const change = tx
		.insert(changes)
		.values({
			op: "put",
			path,
			rev: revision,
			hash: intent.payload_hash,
			origin: context.client_id,
			at: now,
		})
		.returning({ seq: changes.seq })
		.all()[0];
	if (!change || !Number.isSafeInteger(change.seq) || change.seq <= head)
		throw new FileOperationDenied({ kind: "invalid_request" });
	addLogicalPayload(
		tx,
		"changes",
		changeLogicalPayloadBytes({
			seq: change.seq,
			op: "put",
			path,
			rev: revision,
			hash: intent.payload_hash,
			origin: context.client_id,
			at: now,
		}),
	);
	const values = {
		path,
		pathKey: pathKey(path),
		rev: revision,
		seq: change.seq,
		hash: intent.payload_hash,
		size: intent.size,
		kind: "blob",
		content: null,
		blobHash: intent.payload_hash,
		renamedTo: null,
		deleted: 0,
		updatedAt: now,
		origin: context.client_id,
	};
	if (prior) tx.update(files).set(values).where(eq(files.path, path)).run();
	else tx.insert(files).values(values).run();
	tx.insert(revisions)
		.values({
			path,
			rev: revision,
			hash: intent.payload_hash,
			size: intent.size,
			kind: "blob",
			content: null,
			blobHash: intent.payload_hash,
			deleted: 0,
			origin: context.client_id,
			at: now,
		})
		.run();
	addLogicalPayload(
		tx,
		"revisions",
		revisionLogicalPayloadBytes({
			path,
			rev: revision,
			hash: intent.payload_hash,
			size: intent.size,
			kind: "blob",
			content: null,
			blobHash: intent.payload_hash,
			deleted: 0,
			origin: context.client_id,
			at: now,
		}),
	);
	tx.insert(blobRefs)
		.values({ hash: intent.payload_hash, size: intent.size, firstRefAt: now })
		.onConflictDoNothing()
		.run();
	tx.run(sql`DELETE FROM files_fts WHERE path = ${path}`);
	if (prior?.deleted !== 0) {
		if (!Number.isSafeInteger(live + 1))
			throw new FileOperationDenied({ kind: "invalid_request" });
		tx.update(meta)
			.set({ value: String(live + 1) })
			.where(eq(meta.key, "live_file_count"))
			.run();
	}
	tx.update(meta)
		.set({ value: String(change.seq) })
		.where(eq(meta.key, "head_seq"))
		.run();
	const epoch = EpochSchema.parse(
		tx
			.select({ value: meta.value })
			.from(meta)
			.where(eq(meta.key, "epoch"))
			.all()[0]?.value,
	);
	return {
		status: prior && prior.deleted === 0 ? 200 : 201,
		body: {
			path,
			etag: formatETag(epoch, revision),
			seq: change.seq,
			hash: intent.payload_hash,
			size: intent.size,
			deleted: false,
		},
	};
}

/**
 * Write one revision, feed row, file head, counters, and Markdown search row in the coordinator
 * transaction. A delete goes to {@link publishTombstoneAt}.
 */
function publishText(
	tx: VaultTransaction,
	context: AuthorizationContext,
	intent: TextMutationIntent,
	content: string | undefined,
	now: number,
): MutationReceipt {
	const path = intent.paths[0];
	if (path === undefined) throw new Error("Text mutation has no path");
	if (intent.op === "delete") return publishTombstoneAt(tx, context, path, now);
	const prior = tx.select().from(files).where(eq(files.path, path)).all()[0];
	const priorRevision = prior?.rev ?? 0;
	const revision = priorRevision + 1;
	const headText = tx
		.select({ value: meta.value })
		.from(meta)
		.where(eq(meta.key, "head_seq"))
		.all()[0]?.value;
	const liveText = tx
		.select({ value: meta.value })
		.from(meta)
		.where(eq(meta.key, "live_file_count"))
		.all()[0]?.value;
	const head = parseCounter(headText);
	const live = parseCounter(liveText);
	if (
		!Number.isSafeInteger(revision) ||
		revision <= 0 ||
		!Number.isSafeInteger(head + 1)
	)
		throw new Error("Unsafe text revision or sequence");
	const hash = intent.payload_hash;
	const size = intent.size;
	const nextLive = live + (prior?.deleted === 0 ? 0 : 1);
	if (!Number.isSafeInteger(nextLive))
		throw new Error("Unsafe live file counter");
	const at = now;
	const change = tx
		.insert(changes)
		.values({
			op: "put",
			path,
			rev: revision,
			hash,
			origin: context.client_id,
			at,
		})
		.returning({ seq: changes.seq })
		.all()[0];
	if (!change || !Number.isSafeInteger(change.seq) || change.seq <= head)
		throw new Error("Unsafe text change sequence");
	addLogicalPayload(
		tx,
		"changes",
		changeLogicalPayloadBytes({
			seq: change.seq,
			op: "put",
			path,
			rev: revision,
			hash,
			origin: context.client_id,
			at,
		}),
	);
	const values = {
		path,
		pathKey: pathKey(path),
		rev: revision,
		seq: change.seq,
		hash,
		size,
		kind: "text",
		content: content ?? null,
		blobHash: null,
		renamedTo: null,
		deleted: 0,
		updatedAt: at,
		origin: context.client_id,
	};
	if (prior) tx.update(files).set(values).where(eq(files.path, path)).run();
	else tx.insert(files).values(values).run();
	tx.insert(revisions)
		.values({
			path,
			rev: revision,
			hash,
			size,
			kind: values.kind,
			content: values.content,
			blobHash: values.blobHash,
			deleted: values.deleted,
			origin: context.client_id,
			at,
		})
		.run();
	addLogicalPayload(
		tx,
		"revisions",
		revisionLogicalPayloadBytes({
			path,
			rev: revision,
			hash,
			size,
			kind: values.kind,
			content: values.content,
			blobHash: values.blobHash,
			deleted: values.deleted,
			origin: context.client_id,
			at,
		}),
	);
	tx.run(sql`DELETE FROM files_fts WHERE path = ${path}`);
	if (classifyFilePath(path) === "markdown")
		tx.run(
			sql`INSERT INTO files_fts(path, content) VALUES (${path}, ${content ?? ""})`,
		);
	tx.update(meta)
		.set({ value: String(change.seq) })
		.where(eq(meta.key, "head_seq"))
		.run();
	tx.update(meta)
		.set({ value: String(nextLive) })
		.where(eq(meta.key, "live_file_count"))
		.run();
	const epoch = EpochSchema.parse(
		tx
			.select({ value: meta.value })
			.from(meta)
			.where(eq(meta.key, "epoch"))
			.all()[0]?.value,
	);
	return {
		status: prior && prior.deleted === 0 ? 200 : 201,
		body: {
			path,
			etag: formatETag(epoch, revision),
			seq: change.seq,
			hash,
			size,
			deleted: false,
		},
	};
}

/** Parse canonical nonnegative metadata counters before an increment. */
function parseCounter(value: string | undefined): number {
	if (value === undefined || !/^(0|[1-9][0-9]*)$/.test(value))
		throw new Error("Invalid vault counter");
	const counter = Number(value);
	if (!Number.isSafeInteger(counter)) throw new Error("Unsafe vault counter");
	return counter;
}
