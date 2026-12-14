/**
 * Outbox indexer of the semantic memory index (agent-memory spec, "Recall when needed"). It reads
 * open `memory_vector_state` rows, which the memory projection writes in the commit transaction,
 * and makes Vectorize match them. It runs one external call at a time from the Vault alarm.
 * @packageDocumentation
 */
import type { MemorySemanticPorts } from "@worker/application/memory-semantic";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import {
	isMemoryVectorEligible,
	type MemoryProjection,
} from "@worker/infrastructure/sqlite/memory-projection";
import {
	type MemoryExternalCallKind,
	SqliteMemoryExternalCalls,
	SqliteMemorySemanticBudget,
} from "@worker/infrastructure/sqlite/memory-semantic";
import {
	memoryRegistry,
	memoryVectorState,
	vaultSchema,
} from "@worker/infrastructure/sqlite/schema-model";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

/** Most open rows that one batch handles. */
const INDEX_BATCH_ROWS = 8;

/** Default wait for one external call of the indexer, in milliseconds. */
const INDEX_CALL_TIMEOUT_MS = 10_000;

/**
 * Wait after the last change of a row with uncertain operations before the sweep checks the
 * index, in milliseconds. A timed-out upsert can still land in this time.
 */
export const MEMORY_UNCERTAIN_SETTLE_MS = 10 * 60_000;

/** One open outbox row. */
type VectorRow = typeof memoryVectorState.$inferSelect;

/**
 * Result of one batch: `more` when open rows remain that the next alarm can handle now, `idle`
 * when no open row remains or every remaining row waits, and `blocked` when the budget, the
 * external-call ledger or a missing binding stops the work.
 */
export type MemoryIndexBatch = "more" | "idle" | "blocked";

/** Outcome of one external call: settled in time with a value, failed, or not settled in time. */
type CallOutcome<T> =
	| { state: "done"; value: T }
	| { state: "failed" }
	| { state: "late" };

/** Outbox indexer of one Vault instance. */
export class SqliteMemoryIndexer {
	/** Drizzle view of the Vault storage. */
	private readonly db;

	/** Semantic budget of the Vault. Deletes do not use it. */
	private readonly budget: SqliteMemorySemanticBudget;

	/** External-call ledger of this Vault instance. */
	private readonly calls: SqliteMemoryExternalCalls;

	/**
	 * Bind the indexer to one Vault storage. It writes nothing until a batch runs.
	 *
	 * @param storage - Vault storage. The indexer writes the outbox state, the semantic use and the
	 *   external-call ledger.
	 * @param ports - The memory projection (flag), the semantic ports (`null` turns indexing off),
	 *   the clock in Unix milliseconds, the ID of this Vault instance, and an optional shorter wait
	 *   per external call for tests.
	 */
	constructor(
		storage: DurableObjectStorage,
		private readonly ports: {
			projection: MemoryProjection;
			semantic: MemorySemanticPorts | null;
			now: () => number;
			instanceId: string;
			callTimeoutMs?: number;
		},
	) {
		this.db = drizzle(storage, { schema: vaultSchema });
		this.budget = new SqliteMemorySemanticBudget({ now: ports.now });
		this.calls = new SqliteMemoryExternalCalls({
			now: ports.now,
			instanceId: ports.instanceId,
		});
	}

	/**
	 * Handle at most {@link INDEX_BATCH_ROWS} open rows, oldest change first, one external call at
	 * a time.
	 *
	 * - `present`: embed the live registry row of the same scope, memory ID, epoch and revision,
	 *   then upsert it with identity metadata only. The row closes only when it still carries the
	 *   starting obligation generation. If the row became `absent` during the upsert, the indexer
	 *   deletes the vector in the same batch.
	 * - `absent`: delete the vector by ID. The delete is verified only when no upsert of the row is
	 *   in flight or uncertain. A row with uncertain upserts waits
	 *   {@link MEMORY_UNCERTAIN_SETTLE_MS}, then the sweep reads the index, deletes a found vector
	 *   again, and closes the row when the index no longer holds it.
	 *
	 * A failed or late call leaves the row open for a later batch. A late upsert counts as
	 * uncertain.
	 */
	async runBatch(): Promise<MemoryIndexBatch> {
		const semantic = this.ports.semantic;
		if (!semantic || !this.ports.projection.canProject) return "blocked";
		const rows = this.db.transaction((tx) =>
			tx
				.select()
				.from(memoryVectorState)
				.where(eq(memoryVectorState.reconcileState, "open"))
				.orderBy(
					asc(memoryVectorState.updatedAt),
					asc(memoryVectorState.vectorId),
				)
				.limit(INDEX_BATCH_ROWS)
				.all(),
		);
		if (rows.length === 0) return "idle";
		let worked = false;
		for (const row of rows) {
			const step =
				row.desired === "present"
					? await this.publish(row, semantic)
					: await this.retire(row, semantic);
			if (step === "blocked") return "blocked";
			if (step === "worked") worked = true;
		}
		return worked ? "more" : "idle";
	}

	/** Upsert the vector of one `present` row, then delete it if the row became `absent`. */
	private async publish(
		start: VectorRow,
		semantic: MemorySemanticPorts,
	): Promise<"worked" | "waiting" | "blocked"> {
		const opened = this.db.transaction((tx) => {
			const row = this.read(tx, start.vectorId);
			if (row?.desired !== "present" || row.reconcileState !== "open")
				return "waiting" as const;
			const registry = tx
				.select()
				.from(memoryRegistry)
				.where(
					and(
						eq(memoryRegistry.scope, row.scope),
						eq(memoryRegistry.memoryId, row.memoryId),
						eq(memoryRegistry.epoch, row.epoch),
						eq(memoryRegistry.rev, row.rev),
					),
				)
				.all()[0];
			if (
				!registry ||
				!isMemoryVectorEligible(registry.condition, registry.conclusion)
			)
				return "waiting" as const;
			if (!this.calls.hasRoom(tx)) return "blocked" as const;
			const use =
				row.uncertainOps > 0 ||
				this.ports.now() - row.updatedAt >= MEMORY_UNCERTAIN_SETTLE_MS
					? "recovery"
					: "normal";
			if (this.budget.reserveIndexing(tx, use) !== "reserved")
				return "blocked" as const;
			this.changeOps(tx, row.vectorId, 1, 0);
			return {
				row,
				text: `${registry.condition}\n${registry.conclusion}`,
			};
		});
		if (typeof opened === "string") return opened;
		const { row } = opened;
		const embedded = await this.call("embed", null, () =>
			semantic.embedder.embed([opened.text]),
		);
		const values = embedded.state === "done" ? embedded.value[0] : undefined;
		if (values === undefined) {
			this.inTx((tx) => this.changeOps(tx, row.vectorId, -1, 0));
			return "worked";
		}
		const upserted = await this.call("upsert", row.vectorId, () =>
			semantic.index.upsert([
				{
					vectorId: row.vectorId,
					namespace: row.scope,
					values,
					metadata: { memory_id: row.memoryId, rev: row.rev, epoch: row.epoch },
				},
			]),
		);
		const after = this.db.transaction((tx) => {
			this.changeOps(tx, row.vectorId, -1, upserted.state === "done" ? 0 : 1);
			const current = this.read(tx, row.vectorId);
			if (upserted.state !== "done" || !current) return current;
			if (
				current.desired === "present" &&
				current.obligationGeneration === row.obligationGeneration
			)
				this.close(tx, row.vectorId, "present");
			return this.read(tx, row.vectorId);
		});
		if (after?.desired === "absent" && after.reconcileState === "open")
			await this.retire(after, semantic);
		return "worked";
	}

	/**
	 * Delete the vector of one `absent` row. Without uncertain upserts, a completed delete closes
	 * the row. With uncertain upserts, the row waits {@link MEMORY_UNCERTAIN_SETTLE_MS} after its
	 * last change. Then the indexer deletes again, reads the index, and closes the row only when
	 * the index no longer holds the vector.
	 */
	private async retire(
		start: VectorRow,
		semantic: MemorySemanticPorts,
	): Promise<"worked" | "waiting" | "blocked"> {
		const row = this.db.transaction((tx) => this.read(tx, start.vectorId));
		if (row?.desired !== "absent" || row.reconcileState !== "open")
			return "waiting";
		if (row.inflightOps > 0) return "waiting";
		if (
			row.uncertainOps > 0 &&
			this.ports.now() - row.updatedAt < MEMORY_UNCERTAIN_SETTLE_MS
		)
			return "waiting";
		if (!this.db.transaction((tx) => this.calls.hasRoom(tx))) return "blocked";
		const deleted = await this.call("delete", row.vectorId, () =>
			semantic.index.deleteByIds([row.vectorId]),
		);
		if (deleted.state !== "done") return "worked";
		if (row.uncertainOps > 0) {
			const found = await this.call("get", row.vectorId, () =>
				semantic.index.getByIds([row.vectorId]),
			);
			if (found.state !== "done" || found.value.length > 0) return "worked";
			this.inTx((tx) => this.changeOps(tx, row.vectorId, 0, -row.uncertainOps));
		}
		this.inTx((tx) => this.closeIf(tx, row));
		return "worked";
	}

	/**
	 * Run one external call: record it, wait at most the call timeout, and delete its ledger row
	 * when it settles, also after the timeout. A call that misses the timeout becomes
	 * `unconfirmed`.
	 */
	private async call<T>(
		kind: MemoryExternalCallKind,
		vectorId: string | null,
		run: () => Promise<T>,
	): Promise<CallOutcome<T>> {
		const callId = this.db.transaction((tx) =>
			this.calls.start(tx, kind, vectorId),
		);
		const settled = run().then(
			(value) => ({ state: "done" as const, value }),
			() => ({ state: "failed" as const }),
		);
		void settled.then(() => this.inTx((tx) => this.calls.settle(tx, callId)));
		let handle: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<{ state: "late" }>((resolve) => {
			handle = setTimeout(
				() => resolve({ state: "late" }),
				this.ports.callTimeoutMs ?? INDEX_CALL_TIMEOUT_MS,
			);
		});
		const outcome = await Promise.race([settled, late]);
		clearTimeout(handle);
		if (outcome.state === "late")
			this.inTx((tx) => this.calls.abandon(tx, [callId]));
		return outcome;
	}

	/** One outbox row by vector ID. */
	private read(tx: VaultTransaction, vectorId: string): VectorRow | undefined {
		return tx
			.select()
			.from(memoryVectorState)
			.where(eq(memoryVectorState.vectorId, vectorId))
			.all()[0];
	}

	/** Add to the in-flight and uncertain operation counts of one row, never below zero. */
	private changeOps(
		tx: VaultTransaction,
		vectorId: string,
		inflight: number,
		uncertain: number,
	): void {
		tx.update(memoryVectorState)
			.set({
				inflightOps: sql`max(0, ${memoryVectorState.inflightOps} + ${inflight})`,
				uncertainOps: sql`max(0, ${memoryVectorState.uncertainOps} + ${uncertain})`,
				updatedAt: this.ports.now(),
			})
			.where(eq(memoryVectorState.vectorId, vectorId))
			.run();
	}

	/** Close one row with its confirmed external state. */
	private close(
		tx: VaultTransaction,
		vectorId: string,
		state: "present" | "absent",
	): void {
		tx.update(memoryVectorState)
			.set({
				confirmedState: state,
				reconcileState: "settled",
				updatedAt: this.ports.now(),
			})
			.where(eq(memoryVectorState.vectorId, vectorId))
			.run();
	}

	/**
	 * Close an `absent` row only when it still carries the starting obligation generation, is
	 * still `absent`, and has no in-flight or uncertain operation.
	 */
	private closeIf(tx: VaultTransaction, start: VectorRow): void {
		const row = this.read(tx, start.vectorId);
		if (
			row?.desired === "absent" &&
			row.obligationGeneration === start.obligationGeneration &&
			row.inflightOps === 0 &&
			row.uncertainOps === 0
		)
			this.close(tx, row.vectorId, "absent");
	}

	/** Run one change in its own transaction. A failure leaves the row for a later batch. */
	private inTx(change: (tx: VaultTransaction) => void): void {
		try {
			this.db.transaction(change);
		} catch {
			// The row stays open. A later batch repairs it.
		}
	}
}
