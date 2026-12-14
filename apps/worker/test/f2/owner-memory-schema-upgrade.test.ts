import { env, runInDurableObject } from "cloudflare:test";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import { dropAdmissionRoute } from "@worker/test-fixtures/admission";
import { dropRecallTables } from "@worker/test-fixtures/memory-schema";
import { describe, expect, it, vi } from "vitest";

/** Catalog tables that schema 12 adds for owner memory controls, in name order. */
const OWNER_MEMORY_TABLES = [
	"memory_deletion_receipts",
	"memory_grant_controls",
	"memory_owner_grants",
	"memory_owner_state",
];

/** Catalog rows of application objects, ordered, for exact comparison with a fresh vault. */
function catalog(storage: DurableObjectStorage) {
	return storage.sql
		.exec(
			"SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE '__miniflare_%' ORDER BY type, name",
		)
		.toArray();
}

/** Names of the schema-12 owner memory tables present in the catalog. */
function ownerTables(storage: DurableObjectStorage): string[] {
	return storage.sql
		.exec<{ name: string }>(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('memory_deletion_receipts', 'memory_grant_controls', 'memory_owner_grants', 'memory_owner_state') ORDER BY name",
		)
		.toArray()
		.map(({ name }) => name);
}

/** Read one metadata value. */
function metaValue(storage: DurableObjectStorage, key: string): unknown {
	return storage.sql
		.exec("SELECT value FROM meta WHERE key = ?", key)
		.toArray()[0]?.value;
}

/** Turn an initialized vault into an exact schema-11 store by removing the schema-12, 13, and 14 tables and the schema-15 route column. */
function downgradeToSchema11(storage: DurableObjectStorage): void {
	dropAdmissionRoute(storage);
	dropRecallTables(storage);
	for (const table of [
		...OWNER_MEMORY_TABLES,
		"memory_capture_sessions",
		"transfer_grants",
	])
		storage.sql.exec(`DROP TABLE IF EXISTS ${table}`);
	storage.sql.exec("UPDATE meta SET value = '11' WHERE key = 'schema_version'");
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

/** Open a new isolated Vault object for one test. */
function freshVault(label: string) {
	return env.VAULTS.get(
		env.VAULTS.idFromName(`${label}-${crypto.randomUUID()}`),
	);
}

describe("schema-12 owner memory tables", () => {
	it("upgrades an exact schema-11 vault without changing identity or memory rows", async () => {
		const expected = await runInDurableObject(
			freshVault("owner-memory-catalog"),
			(_instance, state) => catalog(state.storage),
		);
		await runInDurableObject(
			freshVault("owner-memory-upgrade"),
			(_instance, state) => {
				const storage = state.storage;
				downgradeToSchema11(storage);
				storage.sql.exec(
					"INSERT INTO memory_projects VALUES ('p', 'github.com/o/r', 'active', 1, 1)",
				);
				const before = {
					metadata: storage.sql
						.exec("SELECT key, value FROM meta ORDER BY key")
						.toArray(),
					projects: storage.sql.exec("SELECT * FROM memory_projects").toArray(),
				};
				initializeVaultStorage(storage, ...keepIdentity);
				expect(
					storage.sql
						.exec("SELECT key, value FROM meta ORDER BY key")
						.toArray(),
				).toEqual(
					before.metadata.map((row) =>
						row.key === "schema_version" ? { ...row, value: "17" } : row,
					),
				);
				expect(
					storage.sql.exec("SELECT * FROM memory_projects").toArray(),
				).toEqual(before.projects);
				expect(ownerTables(storage)).toEqual(OWNER_MEMORY_TABLES);
				expect(
					storage.sql.exec("SELECT COUNT(*) AS n FROM memory_owner_state").one()
						.n,
				).toBe(0);
				expect(catalog(storage)).toEqual(expected);
			},
		);
	});

	it("rolls back every owner memory table when the schema-11 upgrade fails", async () => {
		await runInDurableObject(
			freshVault("owner-memory-rollback"),
			(_instance, state) => {
				const storage = state.storage;
				downgradeToSchema11(storage);
				const execute = storage.sql.exec.bind(storage.sql);
				const failOnVersion = vi
					.spyOn(storage.sql, "exec")
					.mockImplementation((statement, ...parameters) => {
						if (statement.includes("SET value = '12'"))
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
				expect(metaValue(storage, "schema_version")).toBe("11");
				expect(ownerTables(storage)).toEqual([]);
			},
		);
	});

	it("rejects a schema-11 store that already holds an owner memory table", async () => {
		await runInDurableObject(
			freshVault("owner-memory-unexpected"),
			(_instance, state) => {
				const storage = state.storage;
				storage.sql.exec("DROP TABLE transfer_grants");
				storage.sql.exec("DROP TABLE memory_capture_sessions");
				storage.sql.exec("DROP TABLE memory_deletion_receipts");
				storage.sql.exec("DROP TABLE memory_grant_controls");
				storage.sql.exec("DROP TABLE memory_owner_grants");
				storage.sql.exec(
					"UPDATE meta SET value = '11' WHERE key = 'schema_version'",
				);
				expect(() => initializeVaultStorage(storage, ...keepIdentity)).toThrow(
					/Unexpected vault table: memory_owner_state/,
				);
				expect(metaValue(storage, "schema_version")).toBe("11");
			},
		);
	});

	it("enforces one owner row, a daily budget within the monthly budget, and boolean switches", async () => {
		await runInDurableObject(
			freshVault("owner-memory-checks"),
			(_instance, state) => {
				const storage = state.storage;
				expect(() =>
					storage.sql.exec(
						"INSERT INTO memory_owner_state VALUES (2, 0, 0, 0, 1)",
					),
				).toThrow(/CHECK constraint/);
				expect(() =>
					storage.sql.exec(
						"INSERT INTO memory_owner_state VALUES (1, 0, 5, 4, 1)",
					),
				).toThrow(/CHECK constraint/);
				storage.sql.exec(
					"INSERT INTO memory_owner_state VALUES (1, 0, 4, 5, 1)",
				);
				expect(() =>
					storage.sql.exec(
						"INSERT INTO memory_grant_controls VALUES ('g', 2, 1, 1)",
					),
				).toThrow(/CHECK constraint/);
			},
		);
	});
});
