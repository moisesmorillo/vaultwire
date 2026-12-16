/**
 * Outbox indexer of the semantic memory index (agent-memory spec, "Recall when needed"). It reads
 * open `memory_vector_state` rows, which the memory projection writes in the commit transaction,
 * and makes Vectorize match them. It runs one external call at a time from the Vault alarm.
 * @packageDocumentation
 */
import type { MemoryIndexBatch } from "@worker/application/memory-index-schedule";
import type { MemorySemanticPorts } from "@worker/application/memory-semantic";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import {
	FILL_ROWS_LAST,
	findLocalVectorGaps,
	reopenForLocalVector,
	storeLocalVector,
} from "@worker/infrastructure/sqlite/memory-local-vectors";
import {
	isMemoryVectorEligible,
	type MemoryProjection,
} from "@worker/infrastructure/sqlite/memory-projection";
import {
	MEMORY_FOREIGN_CALL_GRACE_MS,
	type MemoryCallRisk,
	type MemoryExternalCallKind,
	SqliteMemoryExternalCalls,
	SqliteMemorySemanticBudget,
} from "@worker/infrastructure/sqlite/memory-semantic";
import {
	memoryRegistry,
	memoryVectorState,
	vaultSchema,
} from "@worker/infrastructure/sqlite/schema-model";
import { and, asc, desc, eq, gt, not, type SQL, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

/** Most open rows that one batch handles. */
const INDEX_BATCH_ROWS = 8;

/** Default wait for one external call of the indexer, in milliseconds. */
const INDEX_CALL_TIMEOUT_MS = 10_000;

/**
 * Default time budget of one batch, in milliseconds. After it, the batch starts no new row. A row
 * already started runs to its end, so one batch can take this time plus about three call waits.
 */
const INDEX_BATCH_TIME_MS = 15_000;

/**
 * Most calls that one indexer step can leave `unconfirmed`. The calls of a step run one after
 * another, and a late call ends the step, so the worst case is one.
 */
const INDEX_STEP_AT_RISK_CALLS = 1;

/** Wait before a batch tries again after a failed or late call, in milliseconds. */
const INDEX_RETRY_MS = 60_000;

/** One UTC day in milliseconds. */
const DAY_MS = 24 * 60 * 60_000;

/**
 * Wait after the last change of a row with uncertain operations before the sweep checks the
 * index, in milliseconds. A timed-out upsert can still land in this time.
 */
export const MEMORY_UNCERTAIN_SETTLE_MS = 10 * 60_000;

/** One open outbox row. */
type VectorRow = typeof memoryVectorState.$inferSelect;

/**
 * Result of one row step: `worked` (external work that moved the row on, or a failed or late
 * call), `waiting` (the row did not move and has nothing to do now), a budget gate, or a ledger
 * gate.
 */
type RowStep = "worked" | "waiting" | "budget" | "blocked";

/** Outcome of one external call: settled in time with a value, failed, or not settled in time. */
type CallOutcome<T> =
	| { state: "done"; value: T }
	| { state: "failed" }
	| { state: "late" };

/** Eligibility check of a registry row for {@link findLocalVectorGaps}. */
const mayHaveVector = (
	row: Readonly<{ condition: string; conclusion: string }>,
): boolean => isMemoryVectorEligible(row.condition, row.conclusion);

/** Outbox indexer of one Vault instance. */
export class SqliteMemoryIndexer {
	/** Drizzle view of the Vault storage. */
	private readonly db;

	/** Semantic budget of the Vault. Deletes do not use it. */
	private readonly budget: SqliteMemorySemanticBudget;

	/** External-call ledger of this Vault instance. */
	private readonly calls: SqliteMemoryExternalCalls;

	/**
	 * Vector IDs with an operation of this indexer in flight. An `inflight_ops` count of a row not
	 * in this set comes from a stopped instance. Each batch moves it to `uncertain_ops`.
	 */
	private readonly holding = new Set<string>();

	/** True when a call of the running batch failed or was late. It starts the retry wait. */
	private callTrouble = false;

	/**
	 * Bind the indexer to one Vault storage. It writes nothing until a batch runs.
	 *
	 * @param storage - Vault storage. The indexer writes the outbox state, the semantic use and the
	 *   external-call ledger.
	 * @param ports - The memory projection (flag), the semantic ports (`null` turns indexing off),
	 *   the clock in Unix milliseconds, the ID of this Vault instance, the calls at risk that the
	 *   Vault shares with recall (own count without it), and optional shorter waits for tests: per
	 *   external call, and per batch before it starts no new row.
	 */
	constructor(
		storage: DurableObjectStorage,
		private readonly ports: {
			projection: MemoryProjection;
			semantic: MemorySemanticPorts | null;
			now: () => number;
			instanceId: string;
			callRisk?: MemoryCallRisk;
			callTimeoutMs?: number;
			batchTimeMs?: number;
		},
	) {
		this.db = drizzle(storage, { schema: vaultSchema });
		this.budget = new SqliteMemorySemanticBudget({ now: ports.now });
		this.calls = new SqliteMemoryExternalCalls({
			now: ports.now,
			instanceId: ports.instanceId,
			risk: ports.callRisk,
		});
	}

	/**
	 * Handle at most {@link INDEX_BATCH_ROWS} due open rows, one external call at a time. Returns the
	 * next due time and whether a call or the ledger gave trouble ({@link MemoryIndexBatch}). More
	 * rows are due now only when a full batch moved at least one row on.
	 *
	 * First the batch moves the in-flight operations of stopped instances to `uncertain_ops`. Then
	 * it selects `absent` rows before `present` rows, and rows with uncertain operations before the
	 * others, oldest change first. A row in its settle wait is not due, so it never blocks the rows
	 * behind it. After {@link INDEX_BATCH_TIME_MS} the batch starts no new row.
	 *
	 * Places that stay free go to current records without a local vector. The batch opens the closed
	 * row of each one time only, and these rows run last. Without a free place it opens none, so
	 * these rows never use the publication limit.
	 *
	 * - `present`: embed the live registry row of the same scope, memory ID, epoch and revision,
	 *   store the local vector, then upsert it with identity metadata only. The row closes only when
	 *   it still carries the starting obligation generation. If the row became `absent` during the
	 *   upsert, the indexer deletes the vector in the same batch. A budget gate skips only this row.
	 * - `absent`: delete the vector by ID. Deletes use no budget. A completed delete closes the row
	 *   only when no upsert of the row is in flight or uncertain. A row with uncertain upserts waits
	 *   {@link MEMORY_UNCERTAIN_SETTLE_MS}, then deletes again, reads the index, and closes when the
	 *   index no longer holds the vector. Else it waits that time again.
	 *
	 * A failed or late call leaves the row open for a later batch. A late upsert counts as
	 * uncertain. A full external-call ledger stops the batch.
	 */
	async runBatch(): Promise<MemoryIndexBatch> {
		const semantic = this.ports.semantic;
		if (!semantic || !this.ports.projection.canProject)
			return { dueAt: null, trouble: false };
		const started = this.ports.now();
		this.callTrouble = false;
		this.recoverStoppedOperations();
		const rows = this.db.transaction((tx) => {
			const open = this.dueRows(tx, started);
			const gaps = findLocalVectorGaps(
				tx,
				INDEX_BATCH_ROWS - open.length,
				mayHaveVector,
			);
			for (const vectorId of gaps) reopenForLocalVector(tx, vectorId, started);
			return gaps.length === 0 ? open : this.dueRows(tx, started);
		});
		let budgetWait = false;
		let worked = false;
		let cut = false;
		for (const [position, row] of rows.entries()) {
			if (
				position > 0 &&
				this.ports.now() - started >=
					(this.ports.batchTimeMs ?? INDEX_BATCH_TIME_MS)
			) {
				cut = true;
				break;
			}
			const step =
				row.desired === "present"
					? await this.publish(row, semantic)
					: await this.retire(row, semantic);
			if (step === "blocked")
				return {
					dueAt: Math.min(
						started + MEMORY_FOREIGN_CALL_GRACE_MS,
						this.nextDue(started) ?? Number.POSITIVE_INFINITY,
					),
					trouble: true,
				};
			if (step === "budget") budgetWait = true;
			if (step === "worked") worked = true;
		}
		const due = [
			cut || (worked && rows.length === INDEX_BATCH_ROWS) ? started : null,
			this.callTrouble ? started + INDEX_RETRY_MS : null,
			budgetWait ? Math.floor(started / DAY_MS + 1) * DAY_MS : null,
			this.nextDue(started),
		].filter((value): value is number => value !== null);
		return {
			dueAt: due.length === 0 ? null : Math.min(...due),
			trouble: this.callTrouble,
		};
	}

	/**
	 * Whether a batch now can open a row for a current record without a local vector. The Vault
	 * asks at its start, because such a record opens no work of its own. `false` when indexing is
	 * off, and after a storage failure, which must not stop the Vault start.
	 */
	hasFillWork(): boolean {
		if (!this.ports.semantic || !this.ports.projection.canProject) return false;
		try {
			return this.db.transaction(
				(tx) => findLocalVectorGaps(tx, 1, mayHaveVector).length > 0,
			);
		} catch {
			console.warn("memory local vector check failed");
			return false;
		}
	}

	/** The first {@link INDEX_BATCH_ROWS} due open rows at `now`, in the order of {@link runBatch}. */
	private dueRows(tx: VaultTransaction, now: number): VectorRow[] {
		return tx
			.select()
			.from(memoryVectorState)
			.where(
				and(
					eq(memoryVectorState.reconcileState, "open"),
					not(this.settling(now)),
				),
			)
			.orderBy(
				desc(eq(memoryVectorState.desired, "absent")),
				desc(gt(memoryVectorState.uncertainOps, 0)),
				asc(FILL_ROWS_LAST),
				asc(memoryVectorState.updatedAt),
				asc(memoryVectorState.vectorId),
			)
			.limit(INDEX_BATCH_ROWS)
			.all();
	}

	/**
	 * Earliest due time of the open rows without counting rows that wait for the budget: the end of
	 * the earliest settle wait, or `null` when no row waits.
	 */
	private nextDue(now: number): number | null {
		const row = this.db.transaction((tx) =>
			tx
				.select({ at: sql<number | null>`min(${memoryVectorState.updatedAt})` })
				.from(memoryVectorState)
				.where(
					and(eq(memoryVectorState.reconcileState, "open"), this.settling(now)),
				)
				.all(),
		)[0];
		return row?.at == null ? null : row.at + MEMORY_UNCERTAIN_SETTLE_MS;
	}

	/** SQL condition: an `absent` row with uncertain upserts inside its settle wait at `now`. */
	private settling(now: number): SQL {
		return sql`(${memoryVectorState.desired} = 'absent' AND ${memoryVectorState.uncertainOps} > 0 AND ${memoryVectorState.updatedAt} > ${now - MEMORY_UNCERTAIN_SETTLE_MS})`;
	}

	/**
	 * Move the `inflight_ops` of rows that this indexer does not hold to `uncertain_ops`. Only a
	 * stopped instance can leave such a count, and its call can still land. The row then waits
	 * {@link MEMORY_UNCERTAIN_SETTLE_MS} like after a late upsert.
	 */
	private recoverStoppedOperations(): void {
		this.inTx((tx) => {
			const stale = tx
				.select({ vectorId: memoryVectorState.vectorId })
				.from(memoryVectorState)
				.where(gt(memoryVectorState.inflightOps, 0))
				.all()
				.filter((row) => !this.holding.has(row.vectorId));
			for (const row of stale)
				tx.update(memoryVectorState)
					.set({
						uncertainOps: sql`${memoryVectorState.uncertainOps} + ${memoryVectorState.inflightOps}`,
						inflightOps: 0,
						updatedAt: this.ports.now(),
					})
					.where(eq(memoryVectorState.vectorId, row.vectorId))
					.run();
		});
	}

	/** Upsert the vector of one `present` row, then delete it if the row became `absent`. */
	private async publish(
		start: VectorRow,
		semantic: MemorySemanticPorts,
	): Promise<RowStep> {
		const risk: { release?: () => void } = {};
		const opened = this.guard(
			() => risk.release?.(),
			() =>
				this.db.transaction((tx) => {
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
					) {
						this.touch(tx, row.vectorId);
						return "waiting" as const;
					}
					const release = this.calls.reserve(tx, INDEX_STEP_AT_RISK_CALLS);
					if (!release) return "blocked" as const;
					risk.release = release;
					const use = row.uncertainOps > 0 ? "recovery" : "normal";
					if (this.budget.reserveIndexing(tx, use) !== "reserved") {
						release();
						risk.release = undefined;
						return "budget" as const;
					}
					this.changeOps(tx, row.vectorId, 1, 0);
					return {
						row,
						text: `${registry.condition}\n${registry.conclusion}`,
					};
				}),
		);
		if (typeof opened === "string") return opened;
		const { row } = opened;
		this.holding.add(row.vectorId);
		let after: VectorRow | undefined;
		try {
			const embedded = await this.call("embed", null, () =>
				semantic.embedder.embed([opened.text]),
			);
			const values = embedded.state === "done" ? embedded.value[0] : undefined;
			if (values === undefined) {
				this.inTx((tx) => this.changeOps(tx, row.vectorId, -1, 0));
				this.callTrouble = true;
				return "worked";
			}
			this.inTx((tx) => this.keepLocal(tx, row, values));
			const upserted = await this.call("upsert", row.vectorId, () =>
				semantic.index.upsert([
					{
						vectorId: row.vectorId,
						namespace: row.scope,
						values,
						metadata: {
							memory_id: row.memoryId,
							rev: row.rev,
							epoch: row.epoch,
						},
					},
				]),
			);
			after = this.db.transaction((tx) => {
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
		} finally {
			this.holding.delete(row.vectorId);
			risk.release?.();
		}
		if (after?.desired === "absent" && after.reconcileState === "open") {
			const step = await this.retire(after, semantic);
			if (step === "blocked") return step;
		}
		return "worked";
	}

	/**
	 * Store the embedding of `start` as the local vector of its record, before the upsert, so a
	 * slow or failed upsert does not hide the record from recall. It writes nothing when the row
	 * was retired or opened again during the embedding.
	 */
	private keepLocal(
		tx: VaultTransaction,
		start: VectorRow,
		values: readonly number[],
	): void {
		const row = this.read(tx, start.vectorId);
		if (
			row?.desired === "present" &&
			row.obligationGeneration === start.obligationGeneration
		)
			storeLocalVector(tx, row, values);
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
	): Promise<RowStep> {
		const row = this.db.transaction((tx) => this.read(tx, start.vectorId));
		if (row?.desired !== "absent" || row.reconcileState !== "open")
			return "waiting";
		if (row.inflightOps > 0) return "waiting";
		if (
			row.uncertainOps > 0 &&
			this.ports.now() - row.updatedAt < MEMORY_UNCERTAIN_SETTLE_MS
		)
			return "waiting";
		const risk: { release?: () => void } = {};
		const releaseRisk = this.guard(
			() => risk.release?.(),
			() =>
				this.db.transaction((tx) => {
					risk.release =
						this.calls.reserve(tx, INDEX_STEP_AT_RISK_CALLS) ?? undefined;
					return risk.release;
				}),
		);
		if (!releaseRisk) return "blocked";
		try {
			return await this.deleteAndConfirm(row, semantic);
		} finally {
			releaseRisk();
		}
	}

	/**
	 * Delete the vector of one due `absent` row, and with uncertain upserts read the index after
	 * it. The two calls run one after another under the caller's one call at risk. When the index
	 * still shows the deleted vector, the settle wait of the row starts again, because the index
	 * can apply a delete minutes later. So such rows neither loop nor block the rows behind them.
	 */
	private async deleteAndConfirm(
		row: VectorRow,
		semantic: MemorySemanticPorts,
	): Promise<RowStep> {
		const deleted = await this.call("delete", row.vectorId, () =>
			semantic.index.deleteByIds([row.vectorId]),
		);
		if (deleted.state !== "done") return "worked";
		if (row.uncertainOps > 0) {
			const found = await this.call("get", row.vectorId, () =>
				semantic.index.getByIds([row.vectorId]),
			);
			if (found.state !== "done") return "worked";
			if (found.value.length > 0) {
				this.inTx((tx) => this.touch(tx, row.vectorId));
				return "worked";
			}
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
		if (outcome.state !== "done") this.callTrouble = true;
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

	/**
	 * Set the last-change time of one row to now, so the next batches select the rows behind it
	 * first. Rows that wait for the registry use it, and rows whose deleted vector the index still
	 * shows, to start their settle wait again. A row inside its settle wait never does.
	 */
	private touch(tx: VaultTransaction, vectorId: string): void {
		tx.update(memoryVectorState)
			.set({ updatedAt: this.ports.now() })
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

	/**
	 * Run `work`. When it throws, run `onError` and throw again. It releases the calls at risk of a
	 * step whose open transaction failed.
	 */
	private guard<T>(onError: () => void, work: () => T): T {
		try {
			return work();
		} catch (error) {
			onError();
			throw error;
		}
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
