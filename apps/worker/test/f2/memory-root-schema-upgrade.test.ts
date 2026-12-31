import { env, runInDurableObject } from "cloudflare:test";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import { dropHistoryIndexes } from "@worker/test-fixtures/memory-schema";
import { expect, it, vi } from "vitest";

it.each([false, true])(
	"retires only pilot state from schema 21 (interrupt: %s)",
	async (interrupt) => {
		await runInDurableObject(
			env.VAULTS.get(env.VAULTS.newUniqueId()),
			(_instance, { storage }) => {
				const db = storage.sql;
				const path = "Agents/Memory/_pilot/general/m.md";
				const other = "Agents/Memory/_pilot0/general/m.md";
				db.exec("UPDATE meta SET value='21' WHERE key='schema_version'");
				db.exec("DROP TABLE measurement_hours");
				dropHistoryIndexes(storage);
				db.exec(
					"INSERT OR REPLACE INTO meta VALUES ('memory_projection','old')",
				);
				db.exec(
					"INSERT INTO memory_enrollments VALUES ('c','agent','owner','adapter','p','remote',1,1)",
				);
				for (const [scope, file] of [
					["p", path],
					["other", other],
				] as const) {
					db.exec(
						"INSERT INTO memory_ledger VALUES (?, 'm', ?, 1, 'current', NULL, 'fact', 1, 1, 1)",
						scope,
						file,
					);
					db.exec(
						"INSERT INTO memory_registry VALUES (?, 'm', ?, 'e', 1, 'decision', 'condition', 'text', 1)",
						scope,
						file,
					);
					db.exec(
						"INSERT INTO memory_vector_state VALUES (?, ?, 'm', 'e', 1, 1, 'present', 3, 0, 0, 'present', 'settled', 1)",
						scope,
						scope,
					);
					db.exec(
						"INSERT INTO memory_local_vectors VALUES (?, 'm', ?, 'e', 1, 1, zeroblob(4096))",
						scope,
						scope,
					);
					db.exec(
						"INSERT INTO memory_archive VALUES (?, 'a', ?, 1)",
						scope,
						file,
					);
					db.exec(
						"INSERT INTO memory_conflicts VALUES (?, ?, ?, 'open', 'agent', 'key', 1, NULL)",
						scope,
						scope,
						file,
					);
					db.exec(
						"INSERT INTO memory_issues VALUES (?, 'invalid', NULL, ?, 'open', 1, NULL)",
						scope,
						file,
					);
				}
				db.exec(
					"INSERT INTO memory_issues VALUES ('id','index_debt','p','m','open',1,NULL)",
				);
				/** Compare all affected rows, including state that a failed migration must restore. */
				const snapshot = () =>
					Object.fromEntries(
						[
							"meta",
							"memory_enrollments",
							"memory_ledger",
							"memory_registry",
							"memory_local_vectors",
							"memory_vector_state",
							"memory_archive",
							"memory_conflicts",
							"memory_issues",
						].map((table) => [
							table,
							db.exec(`SELECT * FROM ${table} ORDER BY rowid`).toArray(),
						]),
					);
				const before = snapshot();
				/** An existing vault keeps its epoch. */
				const upgrade = () =>
					initializeVaultStorage(
						storage,
						() => {
							throw new Error("bootstrap");
						},
						() => 42,
					);
				if (interrupt) {
					const execute = db.exec.bind(db);
					const spy = vi
						.spyOn(db, "exec")
						.mockImplementation((statement, ...args) => {
							if (statement.includes("DELETE FROM memory_ledger"))
								throw new Error("interrupted");
							return execute(statement, ...args);
						});
					try {
						expect(upgrade).toThrow(
							expect.objectContaining({
								message: expect.stringContaining("DELETE FROM memory_ledger"),
								cause: expect.objectContaining({ message: "interrupted" }),
							}),
						);
					} finally {
						spy.mockRestore();
					}
					expect(snapshot()).toEqual(before);
					return;
				}
				upgrade();
				const after = snapshot();
				expect(after.meta).toEqual(
					before.meta
						?.filter((row) => row.key !== "memory_projection")
						.map((row) =>
							row.key === "schema_version" ? { ...row, value: "24" } : row,
						),
				);
				expect(after.memory_enrollments).toEqual(before.memory_enrollments);
				for (const table of [
					"memory_ledger",
					"memory_registry",
					"memory_local_vectors",
					"memory_archive",
					"memory_conflicts",
					"memory_issues",
				])
					expect(after[table]).toEqual([before[table]?.[1]]);
				expect(after.memory_vector_state).toEqual([
					{
						...before.memory_vector_state?.[0],
						desired: "absent",
						obligation_generation: 4,
						reconcile_state: "open",
						updated_at: 42,
					},
					before.memory_vector_state?.[1],
				]);
			},
		);
	},
);
