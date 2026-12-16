import { env, runInDurableObject } from "cloudflare:test";
import { MEMORY_SEMANTIC_BUDGET_DEFAULT } from "@worker/application/memory-semantic";
import { SqliteMemoryOwner } from "@worker/infrastructure/sqlite/memory-owner";
import {
	initializeVaultStorage,
	SCHEMA_VERSION,
} from "@worker/infrastructure/sqlite/schema";
import { dropBudgetTable } from "@worker/test-fixtures/memory-schema";
import { describe, expect, it, vi } from "vitest";

/** Catalog rows of application objects, ordered, for exact comparison with a fresh vault. */
function catalog(storage: DurableObjectStorage) {
	return storage.sql
		.exec(
			"SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE '__miniflare_%' ORDER BY type, name",
		)
		.toArray();
}

/** Whether the schema-19 budget table is in the catalog. */
function hasBudgetTable(storage: DurableObjectStorage): boolean {
	return catalog(storage).some((row) => row.name === "memory_semantic_budget");
}

/** Read every metadata row in key order. */
function metadata(storage: DurableObjectStorage) {
	return storage.sql.exec("SELECT key, value FROM meta ORDER BY key").toArray();
}

/** Turn an initialized vault into an exact schema-18 store. */
function downgradeToSchema18(storage: DurableObjectStorage): void {
	dropBudgetTable(storage);
	storage.sql.exec("UPDATE meta SET value = '18' WHERE key = 'schema_version'");
}

/** Initialization callbacks that fail if an upgrade tries to replace vault identity. */
const keepIdentity = [
	() => {
		throw new Error("upgrade must not replace epoch");
	},
	() => {
		throw new Error("upgrade must not reset creation time");
	},
] as const;

/** Run `body` on the storage of a new isolated Vault object. */
function withVault<T>(body: (storage: DurableObjectStorage) => T): Promise<T> {
	return runInDurableObject(
		env.VAULTS.get(env.VAULTS.idFromName(`budget-${crypto.randomUUID()}`)),
		(_instance, state) => body(state.storage),
	);
}

describe("schema-19 semantic budget table", () => {
	it("creates an empty table in a fresh vault, so the default budget applies", async () => {
		expect(SCHEMA_VERSION).toBe(20);
		await withVault((storage) => {
			const owner = new SqliteMemoryOwner(storage, () => 1);
			expect(MEMORY_SEMANTIC_BUDGET_DEFAULT).toEqual({
				daily_recalls: 1_000,
				monthly_recalls: 25_000,
			});
			expect(owner.budget()).toEqual(MEMORY_SEMANTIC_BUDGET_DEFAULT);
			expect(owner.budgetSource()).toBe("default");
		});
	});

	it.each([
		{ name: "no owner row", row: null, used: false, kept: null },
		{
			name: "a zero that an enrollment wrote",
			row: [3, 0, 0],
			used: false,
			kept: null,
		},
		{
			name: "a zero after semantic use",
			row: [3, 0, 0],
			used: true,
			kept: [0, 0],
		},
		{
			name: "a zero daily value only",
			row: [3, 0, 500],
			used: false,
			kept: [0, 500],
		},
		{
			name: "an owner budget",
			row: [3, 50, 500],
			used: false,
			kept: [50, 500],
		},
	])("upgrades a schema-18 store with $name", async ({ row, used, kept }) => {
		await withVault((storage) => {
			downgradeToSchema18(storage);
			if (row)
				storage.sql.exec(
					"INSERT INTO memory_owner_state VALUES (1, ?, ?, ?, 1)",
					...row,
				);
			if (used)
				storage.sql.exec(
					"INSERT INTO memory_semantic_use VALUES ('month:2026-12', 1, 0, 2048, 0, 1)",
				);
			initializeVaultStorage(storage, ...keepIdentity);
			const owner = new SqliteMemoryOwner(storage, () => 1);
			expect(owner.revision()).toBe(row?.[0] ?? 0);
			expect(owner.budgetSource()).toBe(kept ? "owner" : "default");
			expect(owner.budget()).toEqual(
				kept
					? { daily_recalls: kept[0], monthly_recalls: kept[1] }
					: MEMORY_SEMANTIC_BUDGET_DEFAULT,
			);
		});
	});

	it("gives an upgraded vault the catalog of a fresh vault and keeps its identity", async () => {
		const expected = await withVault(catalog);
		await withVault((storage) => {
			downgradeToSchema18(storage);
			const before = metadata(storage);
			initializeVaultStorage(storage, ...keepIdentity);
			expect(metadata(storage)).toEqual(
				before.map((row) =>
					row.key === "schema_version" ? { ...row, value: "20" } : row,
				),
			);
			expect(catalog(storage)).toEqual(expected);
		});
	});

	it("rolls back the table when the upgrade fails", async () => {
		await withVault((storage) => {
			downgradeToSchema18(storage);
			const before = metadata(storage);
			const execute = storage.sql.exec.bind(storage.sql);
			const failOnVersion = vi
				.spyOn(storage.sql, "exec")
				.mockImplementation((statement, ...parameters) => {
					if (statement.includes("SET value = '19'"))
						throw new Error("synthetic migration interruption");
					return execute(statement, ...parameters);
				});
			try {
				expect(() =>
					initializeVaultStorage(storage, ...keepIdentity),
				).toThrow();
				expect(failOnVersion).toHaveBeenCalled();
			} finally {
				failOnVersion.mockRestore();
			}
			expect(metadata(storage)).toEqual(before);
			expect(hasBudgetTable(storage)).toBe(false);
		});
	});

	it("rejects a schema-18 store that already holds the table", async () => {
		await withVault((storage) => {
			storage.sql.exec(
				"UPDATE meta SET value = '18' WHERE key = 'schema_version'",
			);
			expect(() => initializeVaultStorage(storage, ...keepIdentity)).toThrow(
				/Unexpected vault table: memory_semantic_budget/,
			);
		});
	});

	it("keeps an owner zero through later owner changes and refuses invalid rows", async () => {
		await withVault((storage) => {
			const owner = new SqliteMemoryOwner(storage, () => 1);
			owner.setBudget({ daily_recalls: 0, monthly_recalls: 0 });
			expect(owner.bump()).toBe(1);
			expect(owner.bump()).toBe(2);
			expect(owner.budget()).toEqual({ daily_recalls: 0, monthly_recalls: 0 });
			expect(owner.budgetSource()).toBe("owner");
			for (const values of ["(2, 0, 0, 1)", "(1, 5, 4, 1)", "(1, -1, 4, 1)"])
				expect(() =>
					storage.sql.exec(
						`INSERT OR REPLACE INTO memory_semantic_budget VALUES ${values}`,
					),
				).toThrow(/CHECK constraint/);
		});
	});
});
