import {
	findMemoryTextHazard,
	MEMORY_CAPTURE_GRANT_PER_MINUTE,
	MEMORY_IMPORT_STAGED_MAX,
	MEMORY_IMPORT_TTL_MS,
	type MemoryAuthorizationContext,
	type MemoryImportCountAnswer,
	type MemoryImportStageOutcome,
	type MemoryImportStageRequest,
} from "@vaultwire/protocol";
import {
	decideMemoryCaptureAuthority,
	type MemoryReply,
	memoryFailureReply,
} from "@worker/application/memory";
import { captureFingerprintState } from "@worker/application/memory-capture";
import type { MemoryInFlight } from "@worker/application/memory-in-flight";
import { memoryFingerprint } from "@worker/application/memory-notes";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import { readMemoryGrantSnapshot } from "@worker/infrastructure/sqlite/memory";
import type { MemoryProjection } from "@worker/infrastructure/sqlite/memory-projection";
import {
	memoryImportItems as items,
	memoryLedger,
	meta,
	vaultSchema,
} from "@worker/infrastructure/sqlite/schema-model";
import { and, count, eq, gt, lte, min } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

/** Rolling admission window in milliseconds for new rows of one grant. */
const WINDOW_MS = 60_000;
/** The route returns only staging metadata, a ledger match or a fixed refusal. */
type StageReply = MemoryReply<MemoryImportStageOutcome>;
/** Project staging shares capture authority and slots but never writes to the memory projection. */
export class SqliteMemoryImport {
	private readonly db;
	/** Bind the Vault clock, UUIDv7 source and synchronous grant checks to the same storage. */
	constructor(
		private readonly storage: DurableObjectStorage,
		private readonly ports: {
			now: () => number;
			newMemoryId: () => string;
			projection: Pick<MemoryProjection, "canProject">;
			inFlight: MemoryInFlight;
			isRevoked: (grant: string) => boolean;
			captureEnabled: (grant: string) => boolean;
		},
	) {
		this.db = drizzle(storage, { schema: vaultSchema });
	}
	/** Both operations use the current grant and projection state, never a caller-selected project. */
	private authority(context: MemoryAuthorizationContext) {
		const authority = decideMemoryCaptureAuthority({
			revoked: this.ports.isRevoked(context.grant_id),
			grant: readMemoryGrantSnapshot(this.storage, context),
			tokenScopes: context.scopes,
			captureEnabled: this.ports.captureEnabled(context.grant_id),
		});
		if (authority.ok && !this.ports.projection.canProject)
			return { ok: false, code: "memory_disabled" } as const;
		return authority;
	}
	/** Count across grants in this project. Leave expired rows for retention or staging. */
	count(
		context: MemoryAuthorizationContext,
	): MemoryReply<MemoryImportCountAnswer> {
		const authority = this.authority(context);
		if (!authority.ok) return memoryFailureReply(authority.code);
		const row = this.db
			.select({ staged: count() })
			.from(items)
			.where(
				and(
					eq(items.projectId, authority.projectId),
					gt(items.expiresAt, this.ports.now()),
				),
			)
			.get();
		if (!row) throw new Error("Missing import count");
		return { status: 200, body: row };
	}
	/** Recheck authority and epoch before admission. A storage failure rolls back expiry and insertion together. */
	stage(
		context: MemoryAuthorizationContext,
		request: MemoryImportStageRequest,
	): StageReply {
		return this.db.transaction((tx): StageReply => {
			const authority = this.authority(context);
			if (!authority.ok) return memoryFailureReply(authority.code);
			const epoch = tx
				.select()
				.from(meta)
				.where(eq(meta.key, "epoch"))
				.get()?.value;
			if (request.epoch !== epoch) return memoryFailureReply("epoch_mismatch");
			const { item } = request;
			if (
				findMemoryTextHazard(item.condition) ||
				findMemoryTextHazard(item.learning)
			)
				return memoryFailureReply("invalid_candidate");
			const release = this.ports.inFlight.tryAcquire("capture");
			if (!release) return memoryFailureReply("admission_limited");
			try {
				return this.stageAdmitted(tx, authority.projectId, context, item);
			} finally {
				release();
			}
		});
	}
	/**
	 * Expire only this project. Replay and ledger matches precede both limits and cost no new slot in
	 * storage. The row holds the trimmed text, the same text that capture stores and fingerprints.
	 */
	private stageAdmitted(
		tx: VaultTransaction,
		projectId: string,
		context: MemoryAuthorizationContext,
		item: MemoryImportStageRequest["item"],
	): StageReply {
		const now = this.ports.now();
		const project = eq(items.projectId, projectId);
		tx.delete(items)
			.where(and(project, lte(items.expiresAt, now)))
			.run();
		const condition = item.condition.trim();
		const learning = item.learning.trim();
		const fingerprint = memoryFingerprint(
			projectId,
			item.kind,
			condition,
			learning,
		);
		const existing = tx
			.select({ item_id: items.itemId, expires_at: items.expiresAt })
			.from(items)
			.where(and(project, eq(items.fingerprint, fingerprint)))
			.get();
		if (existing)
			return { status: 200, body: { result: "staged", ...existing } };
		const matches = tx
			.select({ state: memoryLedger.state })
			.from(memoryLedger)
			.where(
				and(
					eq(memoryLedger.scope, projectId),
					eq(memoryLedger.fingerprint, fingerprint),
				),
			)
			.all();
		const state = captureFingerprintState(matches.map((row) => row.state));
		if (state !== "none")
			return {
				status: 200,
				body: { result: state === "current" ? "duplicate" : "retired" },
			};
		const [total] = tx.select({ n: count() }).from(items).where(project).all();
		if (total && total.n >= MEMORY_IMPORT_STAGED_MAX)
			return memoryFailureReply("capped");
		const [rate] = tx
			.select({ n: count(), first: min(items.createdAt) })
			.from(items)
			.where(
				and(
					eq(items.grantId, context.grant_id),
					gt(items.createdAt, now - WINDOW_MS),
				),
			)
			.all();
		if (rate && rate.n >= MEMORY_CAPTURE_GRANT_PER_MINUTE)
			return memoryFailureReply(
				"capped",
				Math.ceil(((rate.first ?? now) + WINDOW_MS - now) / 1000),
			);
		const itemId = this.ports.newMemoryId();
		const expiresAt = now + MEMORY_IMPORT_TTL_MS;
		tx.insert(items)
			.values({
				itemId,
				projectId,
				grantId: context.grant_id,
				clientId: context.client_id,
				fingerprint,
				kind: item.kind,
				condition,
				learning,
				origin: item.origin,
				scopeHint: item.scope_hint,
				createdAt: now,
				expiresAt,
			})
			.run();
		return {
			status: 200,
			body: { result: "staged", item_id: itemId, expires_at: expiresAt },
		};
	}
}
