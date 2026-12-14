import type {
	AdmissionRoute,
	AuthorizationContext,
	BlobAuthorizationResult,
	IdempotencyKey,
	MutationReceipt,
	OperationDescriptor,
	RenameReservation,
	TextMutationBeginResult,
	TextMutationIntent,
	TextMutationResult,
} from "@vaultwire/protocol";
import {
	IdempotencyKeySchema,
	MutationReceiptSchema,
} from "@vaultwire/protocol";
import {
	AdmissionDenied,
	type PreparedDescriptor,
	type PreparedOperation,
	prepareDescriptor,
	prepareOperation,
} from "@worker/application/admission";
import { FileOperationDenied } from "@worker/application/files";
import {
	type GuideWriteGate,
	isDefinitiveGuideRefusal,
} from "@worker/application/folder-guides";
import {
	type PreparedRenameSourceReservation,
	prepareRenameSourceReservation,
} from "@worker/application/history";
import { assertIdempotencyWindow } from "@worker/application/idempotency";
import {
	assertPolicyInTransaction,
	type SqliteAdmissionAuthority,
	type VaultTransaction,
} from "@worker/infrastructure/sqlite/admission";
import {
	addLogicalPayload,
	receiptLogicalPayloadBytes,
	type SqliteCapacityLimits,
	SqliteCapacityPolicy,
} from "@worker/infrastructure/sqlite/capacity";
import { checkGuideGateInTransaction } from "@worker/infrastructure/sqlite/folder-guides";
import type {
	MemoryFileChange,
	MemoryProjection,
} from "@worker/infrastructure/sqlite/memory-projection";
import {
	mutationClaims,
	operationAdmissions,
	receipts,
	vaultSchema,
} from "@worker/infrastructure/sqlite/schema-model";
import type { Logger } from "drizzle-orm";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

/** Stores the native dependencies for atomic mutation coordination. */
export class SqliteMutationCoordinator {
	/**
	 * Create a synchronous Drizzle session for durable mutation claims, receipts, and publication.
	 * `ports.memory` projects each committed file change into the memory tables in the same
	 * transaction.
	 */
	constructor(
		storage: DurableObjectStorage,
		private readonly admissions: SqliteAdmissionAuthority,
		private readonly ports: {
			now: () => number;
			logger?: Logger;
			memory: MemoryProjection;
		},
		capacityLimits?: SqliteCapacityLimits,
	) {
		this.db = drizzle(storage, { schema: vaultSchema, logger: ports.logger });
		this.capacity = new SqliteCapacityPolicy(storage, capacityLimits);
	}

	private readonly db;
	private readonly capacity: SqliteCapacityPolicy;
	/** Set after a committed write whose memory projection threw. Cleared by the Vault. */
	private memoryRepairRequested = false;

	/** Validate a descriptor and reserve its admission on `route` with an optional durable key claim. */
	async beginMutation(
		context: AuthorizationContext,
		descriptor: OperationDescriptor,
		route: AdmissionRoute,
		key?: IdempotencyKey,
	): Promise<TextMutationBeginResult> {
		if (key === undefined)
			return this.admissions.reserve(context, descriptor, route);
		if (!IdempotencyKeySchema.safeParse(key).success)
			return { ok: false, failure: { kind: "invalid_request" } };

		let prepared: PreparedDescriptor;
		try {
			prepared = await prepareDescriptor(context, descriptor);
		} catch (error) {
			if (error instanceof AdmissionDenied)
				return { ok: false, failure: error.failure };
			throw error;
		}

		try {
			return this.db.transaction((tx) => {
				try {
					assertPolicyInTransaction(tx, context, prepared);
				} catch (error) {
					if (error instanceof AdmissionDenied)
						return { ok: false, failure: error.failure };
					throw error;
				}

				const now = this.ports.now();
				if (!Number.isSafeInteger(now))
					return { ok: false, failure: { kind: "invalid_request" } };
				const priorReceipt = tx
					.select({ key: receipts.key })
					.from(receipts)
					.where(
						and(
							eq(receipts.clientId, context.client_id),
							eq(receipts.key, key),
						),
					)
					.all()[0];
				if (!priorReceipt) {
					try {
						assertIdempotencyWindow(key, now);
					} catch (error) {
						if (error instanceof FileOperationDenied)
							return { ok: false, failure: error.failure };
						throw error;
					}
				}

				const priorClaim = tx
					.select()
					.from(mutationClaims)
					.where(
						and(
							eq(mutationClaims.clientId, context.client_id),
							eq(mutationClaims.key, key),
						),
					)
					.all()[0];
				if (priorClaim) {
					const owner = tx
						.select()
						.from(operationAdmissions)
						.where(eq(operationAdmissions.id, priorClaim.admissionId))
						.all()[0];
					if (
						!owner ||
						owner.clientId !== context.client_id ||
						owner.grantId !== context.grant_id
					)
						return {
							ok: false,
							failure: { kind: "invalid_ticket" },
						};
					if (owner.expiresAt > now)
						return {
							ok: false,
							failure: { kind: "idempotency_in_progress" },
						};
				}

				const reservation = this.admissions.reserveInTransaction(
					tx,
					context,
					prepared,
					route,
				);
				if (!reservation.ok) return reservation;
				tx.insert(mutationClaims)
					.values({
						clientId: context.client_id,
						key,
						admissionId: reservation.lease.admission_id,
					})
					.run();
				return reservation;
			});
		} catch (error) {
			if (error instanceof AdmissionDenied)
				return { ok: false, failure: error.failure };
			throw error;
		}
	}

	/** Reserve a source-only rename lease on `route` and an optional key claim before reading the destination body. */
	async beginRenameSource(
		context: AuthorizationContext,
		reservation: RenameReservation,
		route: AdmissionRoute,
		key?: IdempotencyKey,
	): Promise<TextMutationBeginResult> {
		let prepared: PreparedRenameSourceReservation;
		try {
			prepared = await prepareRenameSourceReservation(context, reservation);
		} catch (error) {
			if (error instanceof AdmissionDenied)
				return { ok: false, failure: error.failure };
			throw error;
		}
		if (key === undefined)
			return this.admissions.reserveRenameSource(context, prepared, route);
		if (!IdempotencyKeySchema.safeParse(key).success)
			return { ok: false, failure: { kind: "invalid_request" } };
		return this.db.transaction((tx) => {
			try {
				this.admissions.assertRenameSourcePolicyInTransaction(
					tx,
					context,
					prepared,
				);
			} catch (error) {
				if (error instanceof AdmissionDenied)
					return { ok: false, failure: error.failure };
				throw error;
			}
			const now = this.ports.now();
			if (!Number.isSafeInteger(now))
				return { ok: false, failure: { kind: "invalid_request" } };
			const priorReceipt = tx
				.select({ key: receipts.key })
				.from(receipts)
				.where(
					and(eq(receipts.clientId, context.client_id), eq(receipts.key, key)),
				)
				.all()[0];
			if (!priorReceipt) {
				try {
					assertIdempotencyWindow(key, now);
				} catch (error) {
					if (error instanceof FileOperationDenied)
						return { ok: false, failure: error.failure };
					throw error;
				}
			}
			const priorClaim = tx
				.select()
				.from(mutationClaims)
				.where(
					and(
						eq(mutationClaims.clientId, context.client_id),
						eq(mutationClaims.key, key),
					),
				)
				.all()[0];
			if (priorClaim) {
				const owner = tx
					.select()
					.from(operationAdmissions)
					.where(eq(operationAdmissions.id, priorClaim.admissionId))
					.all()[0];
				if (
					!owner ||
					owner.clientId !== context.client_id ||
					owner.grantId !== context.grant_id
				)
					return { ok: false, failure: { kind: "invalid_ticket" } };
				if (owner.expiresAt > now)
					return { ok: false, failure: { kind: "idempotency_in_progress" } };
			}
			const result = this.admissions.reserveRenameSourceInTransaction(
				tx,
				context,
				prepared,
				route,
				priorReceipt !== undefined,
			);
			if (!result.ok) return result;
			tx.insert(mutationClaims)
				.values({
					clientId: context.client_id,
					key,
					admissionId: result.lease.admission_id,
				})
				.run();
			return result;
		});
	}

	/**
	 * Bind the upload ticket on `route` and check receipts in one RPC, before external content
	 * effects. `gate` is the write gate of the upload. It runs in the preflight transaction after
	 * any receipt replay and the ticket check, so a refusal stores no bytes.
	 */
	async authorizeBlob(
		context: AuthorizationContext,
		intent: TextMutationIntent,
		admissionId: string,
		route: AdmissionRoute,
		key?: IdempotencyKey,
		gate?: GuideWriteGate,
	): Promise<BlobAuthorizationResult> {
		if (intent.op !== "put")
			return { ok: false, failure: { kind: "invalid_request" } };
		const authorized = await this.admissions.authorize(
			context,
			intent,
			route,
			admissionId,
		);
		if (!authorized.ok) return authorized;
		try {
			const operation = await prepareOperation(context, intent);
			return (
				this.preflight(
					context,
					operation,
					authorized.ticket.id,
					route,
					key,
					gate,
				) ?? authorized
			);
		} catch (error) {
			if (error instanceof AdmissionDenied)
				return { ok: false, failure: error.failure };
			throw error;
		}
	}

	/** Return an existing same-key receipt before append reads current file state. */
	replayIfPresent(
		context: AuthorizationContext,
		operation: PreparedOperation,
		ticketId: string,
		key: IdempotencyKey,
	): TextMutationResult | undefined {
		return this.db.transaction((tx) => {
			try {
				assertPolicyInTransaction(tx, context, operation);
			} catch (error) {
				if (error instanceof AdmissionDenied)
					return { ok: false, failure: error.failure };
				throw error;
			}
			return this.replayReceiptInTransaction(
				tx,
				context,
				operation,
				ticketId,
				key,
			);
		});
	}

	/**
	 * Replay one canonical receipt and settle only its matching current ticket claim.
	 * The result has `replayed: true`. The flag is not stored, so the receipt row and its byte
	 * accounting stay as the first commit wrote them.
	 */
	private replayReceiptInTransaction(
		tx: VaultTransaction,
		context: AuthorizationContext,
		operation: PreparedOperation,
		ticketId: string,
		key: IdempotencyKey,
	): TextMutationResult | undefined {
		const stored = tx
			.select()
			.from(receipts)
			.where(
				and(eq(receipts.clientId, context.client_id), eq(receipts.key, key)),
			)
			.all()[0];
		if (!stored) return undefined;
		const response = MutationReceiptSchema.parse({
			status: stored.status,
			body: JSON.parse(stored.body),
		});
		if (stored.fingerprint !== operation.fingerprint)
			return { ok: false, failure: { kind: "idempotency_mismatch" } };
		const claim = tx
			.select()
			.from(mutationClaims)
			.where(
				and(
					eq(mutationClaims.clientId, context.client_id),
					eq(mutationClaims.key, key),
				),
			)
			.all()[0];
		if (claim?.admissionId === ticketId)
			this.admissions.settleMatchingInTransaction(
				tx,
				context,
				operation,
				ticketId,
			);
		return { ok: true, response, replayed: true };
	}

	/** Recheck active ticket, route, and key ownership before a bounded append reads current text. */
	assertActiveTicketInTransaction(
		tx: VaultTransaction,
		context: AuthorizationContext,
		operation: PreparedOperation,
		ticketId: string,
		route: AdmissionRoute,
		key?: IdempotencyKey,
	): void {
		this.admissions.assertMutationTicketInTransaction(
			tx,
			context,
			operation,
			ticketId,
			route,
			key,
		);
	}

	/** Check scoped current revision details inside an existing snapshot transaction. */
	assertPreconditionsInTransaction(
		tx: VaultTransaction,
		context: AuthorizationContext,
		operation: PreparedOperation,
	): void {
		this.admissions.assertPreconditionsInTransaction(tx, context, operation);
	}

	/**
	 * Recheck current policy, active ticket, and route before a blob adapter performs asynchronous
	 * storage or metadata I/O. A matching receipt replays first. With `gate`, the write gate then
	 * runs on the first operation path after the ticket check (see
	 * {@link SqliteMutationCoordinator.guideGateInTransaction}).
	 */
	preflight(
		context: AuthorizationContext,
		operation: PreparedOperation,
		ticketId: string,
		route: AdmissionRoute,
		key?: IdempotencyKey,
		gate?: GuideWriteGate,
	): TextMutationResult | undefined {
		return this.db.transaction((tx) => {
			try {
				assertPolicyInTransaction(tx, context, operation);
			} catch (error) {
				if (error instanceof AdmissionDenied)
					return { ok: false, failure: error.failure };
				throw error;
			}
			if (key !== undefined) {
				const replay = this.replayReceiptInTransaction(
					tx,
					context,
					operation,
					ticketId,
					key,
				);
				if (replay) return replay;
			}
			try {
				this.admissions.assertMutationTicketInTransaction(
					tx,
					context,
					operation,
					ticketId,
					route,
					key,
				);
			} catch (error) {
				if (
					error instanceof AdmissionDenied ||
					error instanceof FileOperationDenied
				)
					return { ok: false, failure: error.failure };
				throw error;
			}
			return this.guideGateInTransaction(
				tx,
				context,
				ticketId,
				route,
				key,
				gate,
				operation.descriptor.paths[0],
			);
		});
	}

	/**
	 * Run the memory projection after publication, the receipt and the size check, so memory rows
	 * can never fail the ordinary write. An irrelevant change returns without a savepoint. When the
	 * database is at its limit, the projection writes nothing. Otherwise it runs in a savepoint. A
	 * projection that throws, or whose rows cross the limit, rolls back only that savepoint. A
	 * thrown error then records one `projection_error` issue in a second savepoint, when it fits.
	 * Each skip or rollback also deletes the projection marker, so a reconcile repairs the path.
	 * The vault write commits in every case. Returns whether the projection threw, so the caller
	 * requests a repair alarm after the commit.
	 */
	private projectMemory(
		tx: VaultTransaction,
		change: MemoryFileChange,
	): boolean {
		const memory = this.ports.memory;
		if (!memory.isRelevant(change)) return false;
		if (!this.capacity.hasMemoryRoom()) {
			this.invalidateMemory(tx);
			return false;
		}
		let thrown = false;
		try {
			tx.transaction((savepoint) => {
				memory.afterFileChange(savepoint, change);
				if (!this.capacity.keepsMemoryRows()) throw new MemoryBudgetExceeded();
			});
			return false;
		} catch (error) {
			thrown = !(error instanceof MemoryBudgetExceeded);
			if (thrown)
				this.inSavepoint(tx, (savepoint) => {
					memory.recordProjectionError(savepoint, change);
					if (!this.capacity.keepsMemoryRows())
						throw new MemoryBudgetExceeded();
				});
		}
		this.invalidateMemory(tx);
		return thrown;
	}

	/**
	 * Return and clear the memory repair request. A committed write sets it when its projection
	 * threw, never for a capacity skip. The Vault then asks for an alarm within 60 seconds.
	 */
	takeMemoryRepairRequest(): boolean {
		const requested = this.memoryRepairRequested;
		this.memoryRepairRequested = false;
		return requested;
	}

	/** Delete the memory projection marker in a savepoint. A failure never fails the vault write. */
	private invalidateMemory(tx: VaultTransaction): void {
		this.inSavepoint(tx, (savepoint) =>
			this.ports.memory.invalidate(savepoint),
		);
	}

	/**
	 * Run optional memory bookkeeping in a savepoint. A throw rolls back only the savepoint and is
	 * ignored, because the vault write must still commit.
	 */
	private inSavepoint(
		tx: VaultTransaction,
		work: (savepoint: VaultTransaction) => void,
	): void {
		try {
			tx.transaction(work);
		} catch {
			// Memory bookkeeping is best effort. The next reconcile repairs it.
		}
	}

	/** Whether the memory projection needs a reconcile page. One read transaction. */
	memoryReconcilePending(): boolean {
		return this.db.transaction((tx) => this.ports.memory.needsReconcile(tx));
	}

	/**
	 * Run one memory reconcile page in its own transaction, within the database byte budget.
	 * Returns whether more pages remain now. A page that stops at the byte limit returns `false`,
	 * so the next scheduled alarm resumes it.
	 */
	reconcileMemoryBatch(): boolean {
		return this.db.transaction((tx) =>
			this.ports.memory.reconcileBatch(tx, this.capacity),
		);
	}

	/**
	 * Run the write gate for the target `path` inside `tx`, after the ticket checks and before the
	 * precondition. A `tokens` gate runs only on the `mcp` route, and an `upload_grant` gate only on
	 * the `rest` route of a signed upload. Without a gate (a disabled feature, or any other REST
	 * write) nothing runs. A definitive refusal (`guide_required`, `guide_protected`,
	 * `guide_unusable`) deletes only the claim row of this exact admission, client, and key, so an
	 * immediate retry with the same key can claim it again. The admission row stays until
	 * response settlement, and its later cleanup cannot remove a newer claim. The caller must
	 * return the refusal from the transaction, not throw it, so that the deletion commits.
	 * `guide_config_invalid` keeps the claim until its deadline.
	 *
	 * @returns The refusal, or `undefined` when the write may continue.
	 */
	guideGateInTransaction(
		tx: VaultTransaction,
		context: AuthorizationContext,
		ticketId: string,
		route: AdmissionRoute,
		key: IdempotencyKey | undefined,
		gate: GuideWriteGate | undefined,
		path: string | undefined,
	): TextMutationResult | undefined {
		if (gate === undefined || path === undefined) return undefined;
		if (route !== (gate.source === "tokens" ? "mcp" : "rest")) return undefined;
		const failure = checkGuideGateInTransaction(tx, gate, path);
		if (failure === undefined) return undefined;
		if (key !== undefined && isDefinitiveGuideRefusal(failure))
			tx.delete(mutationClaims)
				.where(
					and(
						eq(mutationClaims.admissionId, ticketId),
						eq(mutationClaims.clientId, context.client_id),
						eq(mutationClaims.key, key),
					),
				)
				.run();
		return { ok: false, failure };
	}

	/**
	 * Check policy, replay receipts, and atomically consume, publish, and store successful
	 * results. A replay returns before the ticket checks; the ticket must then carry `route`.
	 * With `gate`, the write gate runs on the first operation path after the ticket checks and
	 * before the precondition (see {@link SqliteMutationCoordinator.guideGateInTransaction}).
	 */
	commit(
		context: AuthorizationContext,
		operation: PreparedOperation,
		ticketId: string,
		route: AdmissionRoute,
		key: IdempotencyKey | undefined,
		publish: (tx: VaultTransaction) => MutationReceipt,
		gate?: GuideWriteGate,
	): TextMutationResult {
		let repair = false;
		const result: TextMutationResult = this.db.transaction((tx) => {
			let currentEpoch: string;
			try {
				currentEpoch = assertPolicyInTransaction(tx, context, operation);
			} catch (error) {
				if (error instanceof AdmissionDenied)
					return { ok: false, failure: error.failure };
				throw error;
			}

			if (key !== undefined && !IdempotencyKeySchema.safeParse(key).success)
				return { ok: false, failure: { kind: "invalid_request" } };
			const now = this.ports.now();
			if (key !== undefined) {
				const replay = this.replayReceiptInTransaction(
					tx,
					context,
					operation,
					ticketId,
					key,
				);
				if (replay) return replay;
				try {
					assertIdempotencyWindow(key, now);
				} catch (error) {
					if (error instanceof FileOperationDenied)
						return { ok: false, failure: error.failure };
					throw error;
				}
				const claim = tx
					.select()
					.from(mutationClaims)
					.where(
						and(
							eq(mutationClaims.clientId, context.client_id),
							eq(mutationClaims.key, key),
						),
					)
					.all()[0];
				if (!claim || claim.admissionId !== ticketId)
					return { ok: false, failure: { kind: "invalid_ticket" } };
				const owner = tx
					.select()
					.from(operationAdmissions)
					.where(eq(operationAdmissions.id, ticketId))
					.all()[0];
				if (
					!owner ||
					owner.clientId !== context.client_id ||
					owner.grantId !== context.grant_id ||
					owner.epoch !== currentEpoch ||
					owner.state !== "active"
				)
					return { ok: false, failure: { kind: "invalid_ticket" } };
				if (owner.fingerprint !== operation.fingerprint)
					return { ok: false, failure: { kind: "idempotency_mismatch" } };
			}

			try {
				this.admissions.assertMutationTicketInTransaction(
					tx,
					context,
					operation,
					ticketId,
					route,
					key,
				);
				const refused = this.guideGateInTransaction(
					tx,
					context,
					ticketId,
					route,
					key,
					gate,
					operation.descriptor.paths[0],
				);
				if (refused) return refused;
				this.admissions.assertPreconditionsInTransaction(
					tx,
					context,
					operation,
				);
				this.capacity.assertCanPublish(tx, operation.descriptor);
				this.admissions.consumeInTransaction(
					tx,
					context,
					operation,
					ticketId,
					route,
				);
			} catch (error) {
				if (
					error instanceof AdmissionDenied ||
					error instanceof FileOperationDenied
				)
					return { ok: false, failure: error.failure };
				throw error;
			}

			const response = MutationReceiptSchema.parse(publish(tx));
			if (key !== undefined) {
				tx.insert(receipts)
					.values({
						clientId: context.client_id,
						key,
						fingerprint: operation.fingerprint,
						status: response.status,
						body: JSON.stringify(response.body),
						at: now,
					})
					.run();
				addLogicalPayload(
					tx,
					"receipts",
					receiptLogicalPayloadBytes({
						clientId: context.client_id,
						key,
						fingerprint: operation.fingerprint,
						status: response.status,
						body: JSON.stringify(response.body),
						at: now,
					}),
				);
			}
			this.capacity.assertPublishedSize(tx, operation.descriptor);
			repair = this.projectMemory(tx, fileChangeOf(operation));
			return { ok: true, response };
		});
		if (repair) this.memoryRepairRequested = true;
		return result;
	}
}

/** Marks a projection savepoint that would cross the database limit. */
class MemoryBudgetExceeded extends Error {}

/**
 * Final file effect of one committed operation for the memory projection. PUT, append, edit and
 * restore leave a live head at the first path. A rename moves the first path to the second.
 */
function fileChangeOf(operation: PreparedOperation): MemoryFileChange {
	const [path = "", destination = ""] = operation.descriptor.paths;
	if (operation.descriptor.op === "rename")
		return { op: "rename", from: path, to: destination };
	if (operation.descriptor.op === "delete") return { op: "delete", path };
	return { op: "put", path };
}
