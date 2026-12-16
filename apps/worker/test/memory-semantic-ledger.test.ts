import {
	MEMORY_UNCONFIRMED_CALL_MAX,
	SqliteMemoryExternalCalls,
	SqliteMemorySemanticBudget,
} from "@worker/infrastructure/sqlite/memory-semantic";
import { vaultSchema } from "@worker/infrastructure/sqlite/schema-model";
import {
	type TextStoreFixture,
	withTextStore,
} from "@worker/test-fixtures/text-files";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it } from "vitest";

/** Fixed clock: 2026-12-13 12:00 UTC. */
const NOW = Date.UTC(2026, 11, 13, 12);

/** Set the owner budget in recalls per UTC day and month. */
function setBudget(
	fixture: TextStoreFixture,
	daily: number,
	monthly: number,
): void {
	fixture.storage.sql.exec(
		"INSERT INTO memory_semantic_budget VALUES (1, ?, ?, 1) ON CONFLICT(singleton) DO UPDATE SET daily_recalls = excluded.daily_recalls, monthly_recalls = excluded.monthly_recalls",
		daily,
		monthly,
	);
}

/** Run `body` in one Drizzle transaction of the fixture storage. */
function inTx<T>(
	fixture: TextStoreFixture,
	body: (
		tx: Parameters<Parameters<ReturnType<typeof db>["transaction"]>[0]>[0],
	) => T,
): T {
	return db(fixture).transaction(body);
}

/** Drizzle view of the fixture storage. */
function db(fixture: TextStoreFixture) {
	return drizzle(fixture.storage, { schema: vaultSchema });
}

/** Use rows as `[period, recalls, embeddings, queried, stored]`. */
function useRows(fixture: TextStoreFixture) {
	return fixture.storage.sql
		.exec<{
			period: string;
			recalls: number;
			embeddings: number;
			queried_dimensions: number;
			stored_dimensions: number;
		}>("SELECT * FROM memory_semantic_use ORDER BY period")
		.toArray()
		.map((row) => [
			row.period,
			row.recalls,
			row.embeddings,
			row.queried_dimensions,
			row.stored_dimensions,
		]);
}

describe("SqliteMemorySemanticBudget", () => {
	it("uses the default budget as a cap when the owner never set one", async () => {
		await withTextStore(async (fixture) => {
			const budget = new SqliteMemorySemanticBudget({ now: () => NOW });
			expect(inTx(fixture, (tx) => budget.reserveRecall(tx))).toBe("reserved");
			expect(inTx(fixture, (tx) => budget.reserveIndexing(tx, "normal"))).toBe(
				"reserved",
			);
			expect(inTx(fixture, (tx) => budget.use(tx)).recovery_reserve).toBe(
				2_500,
			);
			fixture.storage.sql.exec(
				"UPDATE memory_semantic_use SET recalls = 1000 WHERE period = 'day:2026-12-13'",
			);
			expect(inTx(fixture, (tx) => budget.reserveRecall(tx))).toBe("spent");
		});
	});

	it("is off while the owner budget is zero, and writes nothing", async () => {
		await withTextStore(async (fixture) => {
			const budget = new SqliteMemorySemanticBudget({ now: () => NOW });
			setBudget(fixture, 0, 0);
			expect(inTx(fixture, (tx) => budget.reserveRecall(tx))).toBe("disabled");
			setBudget(fixture, 0, 10);
			expect(inTx(fixture, (tx) => budget.reserveRecall(tx))).toBe("disabled");
			expect(inTx(fixture, (tx) => budget.reserveIndexing(tx, "normal"))).toBe(
				"disabled",
			);
			expect(useRows(fixture)).toEqual([]);
		});
	});

	it("reserves one recall, and counts the queries that run, in the day and the month", async () => {
		await withTextStore(async (fixture) => {
			setBudget(fixture, 2, 10);
			const budget = new SqliteMemorySemanticBudget({ now: () => NOW });
			expect(inTx(fixture, (tx) => budget.reserveRecall(tx))).toBe("reserved");
			expect(useRows(fixture)).toEqual([
				["day:2026-12-13", 1, 0, 0, 0],
				["month:2026-12", 1, 0, 0, 0],
			]);
			inTx(fixture, (tx) => budget.countQueries(tx, 2));
			expect(useRows(fixture)).toEqual([
				["day:2026-12-13", 1, 0, 2048, 0],
				["month:2026-12", 1, 0, 2048, 0],
			]);
			expect(inTx(fixture, (tx) => budget.reserveRecall(tx))).toBe("reserved");
			expect(inTx(fixture, (tx) => budget.reserveRecall(tx))).toBe("spent");
			expect(useRows(fixture)[0]).toEqual(["day:2026-12-13", 2, 0, 2048, 0]);
		});
	});

	it("starts a new UTC day at zero and keeps the month count", async () => {
		await withTextStore(async (fixture) => {
			setBudget(fixture, 1, 2);
			const clock = { now: NOW };
			const budget = new SqliteMemorySemanticBudget({ now: () => clock.now });
			inTx(fixture, (tx) => budget.reserveRecall(tx));
			clock.now = NOW + 24 * 3_600_000;
			expect(inTx(fixture, (tx) => budget.reserveRecall(tx))).toBe("reserved");
			clock.now = NOW + 2 * 24 * 3_600_000;
			expect(inTx(fixture, (tx) => budget.reserveRecall(tx))).toBe("spent");
			expect(inTx(fixture, (tx) => budget.use(tx))).toEqual({
				today_recalls: 0,
				month_recalls: 2,
				recovery_reserve: 0,
			});
		});
	});

	it("stops normal indexing at the recovery reserve, and recovery uses it", async () => {
		await withTextStore(async (fixture) => {
			setBudget(fixture, 20, 20);
			const budget = new SqliteMemorySemanticBudget({ now: () => NOW });
			for (let n = 0; n < 18; n += 1)
				expect(
					inTx(fixture, (tx) => budget.reserveIndexing(tx, "normal")),
				).toBe("reserved");
			expect(inTx(fixture, (tx) => budget.reserveIndexing(tx, "normal"))).toBe(
				"spent",
			);
			expect(
				inTx(fixture, (tx) => budget.reserveIndexing(tx, "recovery")),
			).toBe("reserved");
			expect(useRows(fixture)[1]).toEqual(["month:2026-12", 0, 19, 0, 19456]);
			expect(inTx(fixture, (tx) => budget.use(tx)).recovery_reserve).toBe(2);
		});
	});
});

/** Whether a step with `worstCase` calls at risk fits now. It releases the reservation at once. */
function fits(
	calls: SqliteMemoryExternalCalls,
	tx: Parameters<SqliteMemoryExternalCalls["reserve"]>[0],
	worstCase: number,
): boolean {
	const release = calls.reserve(tx, worstCase);
	release?.();
	return release !== null;
}

describe("SqliteMemoryExternalCalls", () => {
	it("counts the calls at risk of running steps until they release", async () => {
		await withTextStore(async (fixture) => {
			const calls = new SqliteMemoryExternalCalls({
				now: () => NOW,
				instanceId: "i1",
			});
			const first = inTx(fixture, (tx) => calls.reserve(tx, 2));
			const second = inTx(fixture, (tx) => calls.reserve(tx, 2));
			expect(first).not.toBeNull();
			expect(second).not.toBeNull();
			expect(inTx(fixture, (tx) => fits(calls, tx, 1))).toBe(false);
			first?.();
			first?.();
			expect(inTx(fixture, (tx) => fits(calls, tx, 2))).toBe(true);
			expect(inTx(fixture, (tx) => fits(calls, tx, 3))).toBe(false);
		});
	});

	it("counts only unconfirmed calls and the planned calls toward the limit", async () => {
		await withTextStore(async (fixture) => {
			const calls = new SqliteMemoryExternalCalls({
				now: () => NOW,
				instanceId: "i1",
			});
			const active = Array.from({ length: 6 }, () =>
				inTx(fixture, (tx) => calls.start(tx, "query")),
			);
			expect(inTx(fixture, (tx) => fits(calls, tx, 1))).toBe(true);
			inTx(fixture, (tx) => calls.abandon(tx, active.slice(0, 2)));
			expect(inTx(fixture, (tx) => fits(calls, tx, 2))).toBe(true);
			expect(inTx(fixture, (tx) => fits(calls, tx, 3))).toBe(false);
			inTx(fixture, (tx) =>
				calls.abandon(tx, active.slice(0, MEMORY_UNCONFIRMED_CALL_MAX - 1)),
			);
			expect(inTx(fixture, (tx) => fits(calls, tx, 1))).toBe(true);
			inTx(fixture, (tx) =>
				calls.abandon(tx, active.slice(MEMORY_UNCONFIRMED_CALL_MAX - 1, 4)),
			);
			expect(inTx(fixture, (tx) => fits(calls, tx, 1))).toBe(false);
			inTx(fixture, (tx) => calls.settle(tx, active[0] as string));
			expect(inTx(fixture, (tx) => fits(calls, tx, 1))).toBe(true);
		});
	});

	it("drops calls of an older instance only 60 seconds after they started", async () => {
		await withTextStore(async (fixture) => {
			const old = new SqliteMemoryExternalCalls({
				now: () => NOW,
				instanceId: "old",
			});
			const ids = Array.from({ length: 4 }, () =>
				inTx(fixture, (tx) => old.start(tx, "upsert", "v1")),
			);
			inTx(fixture, (tx) => old.abandon(tx, ids));
			const clock = { now: NOW + 59_999 };
			const current = new SqliteMemoryExternalCalls({
				now: () => clock.now,
				instanceId: "new",
			});
			expect(inTx(fixture, (tx) => fits(current, tx, 1))).toBe(false);
			clock.now = NOW + 60_000;
			expect(inTx(fixture, (tx) => fits(current, tx, 1))).toBe(true);
			expect(
				fixture.storage.sql
					.exec("SELECT COUNT(*) AS n FROM memory_external_calls")
					.one().n,
			).toBe(0);
		});
	});
});
