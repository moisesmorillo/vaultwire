/**
 * Durable ledgers of the semantic memory path (agent-memory spec, "Resource and release gates"):
 * the semantic budget use per UTC day and month, and the external calls to Workers AI and
 * Vectorize. Both work inside the caller's transaction, so a reservation commits with the work
 * that needs it.
 * @packageDocumentation
 */
import type { MemoryBudgetUse } from "@vaultwire/protocol";
import {
	MEMORY_EMBEDDING_DIMENSIONS,
	MEMORY_SEMANTIC_BUDGET_DEFAULT,
} from "@worker/application/memory-semantic";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import {
	memoryExternalCalls,
	memorySemanticBudget,
	memorySemanticUse,
} from "@worker/infrastructure/sqlite/schema-model";
import { and, count, eq, lte, ne, sql } from "drizzle-orm";

/** Share of the monthly budget, in percent, that only recovery indexing may use. */
export const MEMORY_RECOVERY_RESERVE_PERCENT = 10;

/**
 * Count of `unconfirmed` external calls per vault that turns the semantic path off, until calls
 * settle. One such call is a provider that did not answer in time. Four of them show a provider
 * that hangs, and each more call would only add open work.
 *
 * Only `unconfirmed` calls count. A running step is not a sign of trouble, so eight parallel
 * recalls keep the path while the provider answers, and they never stop the indexer. When the
 * provider hangs, the steps that already run can pass this count. Their number is bounded: with 3
 * `unconfirmed` calls, eight recalls can add two late queries each and the indexer one call. So at
 * most 20 calls are `unconfirmed`. Usually a recall adds one, its late embedding.
 */
export const MEMORY_UNCONFIRMED_CALL_LIMIT = 4;

/** Age in milliseconds after which a call row of an older Vault instance is gone. */
export const MEMORY_FOREIGN_CALL_GRACE_MS = 60_000;

/**
 * Result of one budget reservation: `reserved` (the use counts grew), `disabled` (the owner
 * budget of a period is zero, the owner switch of the semantic index) or `spent` (a limit has no
 * room). Only `reserved` writes.
 */
export type MemorySemanticGate = "reserved" | "disabled" | "spent";

/** Use counts of one period row. An absent row counts zero. */
type PeriodUse = Readonly<{
	recalls: number;
	embeddings: number;
}>;

/** Kind of an external call. */
export type MemoryExternalCallKind =
	| "embed"
	| "query"
	| "upsert"
	| "delete"
	| "get";

/**
 * Semantic budget of one Vault in recalls per UTC day and per UTC month. The default applies
 * until the owner sets a value. The other
 * limits derive from them: each recall unit covers one query embedding and at most two queries of
 * {@link MEMORY_EMBEDDING_DIMENSIONS} dimensions, and indexing may use as many record embeddings
 * per period as recalls. {@link MEMORY_RECOVERY_RESERVE_PERCENT} of the monthly value stays back
 * for recovery indexing. Deletes use no budget.
 */
export class SqliteMemorySemanticBudget {
	/** @param ports - Clock in Unix milliseconds. Periods follow UTC calendar days and months. */
	constructor(private readonly ports: { now: () => number }) {}

	/**
	 * Reserve one semantic recall: one recall unit in the day and the month. The unit covers the
	 * embedding and both queries. A reservation is never given back.
	 */
	reserveRecall(tx: VaultTransaction): MemorySemanticGate {
		const limits = this.limits(tx);
		if (limits.daily === 0 || limits.monthly === 0) return "disabled";
		const { day, month } = this.periods();
		if (
			this.read(tx, day).recalls >= limits.daily ||
			this.read(tx, month).recalls >= limits.monthly
		)
			return "spent";
		for (const period of [day, month])
			this.add(tx, period, {
				recalls: 1,
				embeddings: 0,
				queried: 0,
				stored: 0,
			});
		return "reserved";
	}

	/**
	 * Count the queried dimensions of `queries` index queries in the day and the month. The caller
	 * runs it in the transaction that records the calls, before they start. It checks no limit,
	 * because the recall unit of {@link reserveRecall} already covers the queries.
	 */
	countQueries(tx: VaultTransaction, queries: number): void {
		const { day, month } = this.periods();
		for (const period of [day, month])
			this.add(tx, period, {
				recalls: 0,
				embeddings: 0,
				queried: queries * MEMORY_EMBEDDING_DIMENSIONS,
				stored: 0,
			});
	}

	/**
	 * Reserve one record embedding and its stored dimensions. `normal` indexing stops at the day
	 * limit and at the monthly value less the recovery reserve. `recovery` (the sweep) may use the
	 * reserve up to the monthly value.
	 */
	reserveIndexing(
		tx: VaultTransaction,
		use: "normal" | "recovery",
	): MemorySemanticGate {
		const limits = this.limits(tx);
		if (limits.daily === 0 || limits.monthly === 0) return "disabled";
		const { day, month } = this.periods();
		const monthly =
			use === "normal"
				? limits.monthly - recoveryReserve(limits.monthly)
				: limits.monthly;
		if (
			(use === "normal" && this.read(tx, day).embeddings >= limits.daily) ||
			this.read(tx, month).embeddings >= monthly
		)
			return "spent";
		for (const period of [day, month])
			this.add(tx, period, {
				recalls: 0,
				embeddings: 1,
				queried: 0,
				stored: MEMORY_EMBEDDING_DIMENSIONS,
			});
		return "reserved";
	}

	/** Use of the current day and month, and the recovery reserve, for the owner console. */
	use(tx: VaultTransaction): MemoryBudgetUse {
		const { day, month } = this.periods();
		return {
			today_recalls: this.read(tx, day).recalls,
			month_recalls: this.read(tx, month).recalls,
			recovery_reserve: recoveryReserve(this.limits(tx).monthly),
		};
	}

	/**
	 * Budget in recalls per day and month: the owner value, or
	 * {@link MEMORY_SEMANTIC_BUDGET_DEFAULT} when the owner never set one.
	 */
	private limits(tx: VaultTransaction): { daily: number; monthly: number } {
		const row = tx
			.select({
				daily: memorySemanticBudget.dailyRecalls,
				monthly: memorySemanticBudget.monthlyRecalls,
			})
			.from(memorySemanticBudget)
			.all()[0];
		return (
			row ?? {
				daily: MEMORY_SEMANTIC_BUDGET_DEFAULT.daily_recalls,
				monthly: MEMORY_SEMANTIC_BUDGET_DEFAULT.monthly_recalls,
			}
		);
	}

	/** Period keys of the current UTC day and month. */
	private periods(): { day: string; month: string } {
		const iso = new Date(this.ports.now()).toISOString();
		return {
			day: `day:${iso.slice(0, 10)}`,
			month: `month:${iso.slice(0, 7)}`,
		};
	}

	/** Use counts of one period. */
	private read(tx: VaultTransaction, period: string): PeriodUse {
		const row = tx
			.select({
				recalls: memorySemanticUse.recalls,
				embeddings: memorySemanticUse.embeddings,
			})
			.from(memorySemanticUse)
			.where(eq(memorySemanticUse.period, period))
			.all()[0];
		return { recalls: row?.recalls ?? 0, embeddings: row?.embeddings ?? 0 };
	}

	/** Add use to one period row, and create the row at zero first when it is absent. */
	private add(
		tx: VaultTransaction,
		period: string,
		delta: {
			recalls: number;
			embeddings: number;
			queried: number;
			stored: number;
		},
	): void {
		const updatedAt = this.ports.now();
		tx.insert(memorySemanticUse)
			.values({
				period,
				recalls: delta.recalls,
				embeddings: delta.embeddings,
				queriedDimensions: delta.queried,
				storedDimensions: delta.stored,
				updatedAt,
			})
			.onConflictDoUpdate({
				target: memorySemanticUse.period,
				set: {
					recalls: sql`${memorySemanticUse.recalls} + ${delta.recalls}`,
					embeddings: sql`${memorySemanticUse.embeddings} + ${delta.embeddings}`,
					queriedDimensions: sql`${memorySemanticUse.queriedDimensions} + ${delta.queried}`,
					storedDimensions: sql`${memorySemanticUse.storedDimensions} + ${delta.stored}`,
					updatedAt,
				},
			})
			.run();
	}
}

/** Recovery reserve of a monthly budget, rounded down. */
function recoveryReserve(monthly: number): number {
	return Math.floor((monthly * MEMORY_RECOVERY_RESERVE_PERCENT) / 100);
}

/**
 * External-call ledger of one Vault instance. A row exists from before a call starts until the
 * call settles. A row is `active` while the Vault waits and `unconfirmed` after the Vault stopped
 * waiting. At {@link MEMORY_UNCONFIRMED_CALL_LIMIT} `unconfirmed` rows no new step starts.
 */
export class SqliteMemoryExternalCalls {
	/**
	 * Bind the ledger to one Vault instance. It writes nothing until a call starts.
	 *
	 * @param ports - Clock in Unix milliseconds and the ID of this Vault instance. A row of another
	 *   instance can never settle, so the ledger deletes it {@link MEMORY_FOREIGN_CALL_GRACE_MS}
	 *   after it started.
	 */
	constructor(
		private readonly ports: { now: () => number; instanceId: string },
	) {}

	/**
	 * Whether a new step may start external calls: fewer than
	 * {@link MEMORY_UNCONFIRMED_CALL_LIMIT} calls are `unconfirmed`. First it deletes the rows of
	 * older instances past the grace time.
	 */
	mayStart(tx: VaultTransaction): boolean {
		tx.delete(memoryExternalCalls)
			.where(
				and(
					ne(memoryExternalCalls.instanceId, this.ports.instanceId),
					lte(
						memoryExternalCalls.startedAt,
						this.ports.now() - MEMORY_FOREIGN_CALL_GRACE_MS,
					),
				),
			)
			.run();
		const unconfirmed =
			tx
				.select({ n: count() })
				.from(memoryExternalCalls)
				.where(eq(memoryExternalCalls.state, "unconfirmed"))
				.all()[0]?.n ?? 0;
		return unconfirmed < MEMORY_UNCONFIRMED_CALL_LIMIT;
	}

	/** Record one `active` call before it starts. Returns its call ID. */
	start(
		tx: VaultTransaction,
		kind: MemoryExternalCallKind,
		vectorId: string | null = null,
	): string {
		const callId = crypto.randomUUID();
		tx.insert(memoryExternalCalls)
			.values({
				callId,
				kind,
				vectorId,
				instanceId: this.ports.instanceId,
				state: "active",
				startedAt: this.ports.now(),
			})
			.run();
		return callId;
	}

	/** Mark calls that the Vault stopped waiting for as `unconfirmed`. A settled call is gone. */
	abandon(tx: VaultTransaction, callIds: readonly string[]): void {
		for (const callId of callIds)
			tx.update(memoryExternalCalls)
				.set({ state: "unconfirmed" })
				.where(eq(memoryExternalCalls.callId, callId))
				.run();
	}

	/** Delete the row of a call that settled, in time or late. */
	settle(tx: VaultTransaction, callId: string): void {
		tx.delete(memoryExternalCalls)
			.where(eq(memoryExternalCalls.callId, callId))
			.run();
	}
}
