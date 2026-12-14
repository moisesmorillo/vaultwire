import { env, runInDurableObject } from "cloudflare:test";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import { dropAdmissionRoute } from "@worker/test-fixtures/admission";
import { dropRecallTables } from "@worker/test-fixtures/memory-schema";
import { describe, expect, it, vi } from "vitest";

/** Catalog rows of application objects, ordered, for exact comparison with a fresh vault. */
function catalog(storage: DurableObjectStorage) {
	return storage.sql
		.exec(
			"SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE '__miniflare_%' ORDER BY type, name",
		)
		.toArray();
}

/** Whether the schema-13 capture session table is in the catalog. */
function hasSessionTable(storage: DurableObjectStorage): boolean {
	return (
		storage.sql
			.exec(
				"SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memory_capture_sessions'",
			)
			.toArray().length === 1
	);
}

/** Read one metadata value. */
function metaValue(storage: DurableObjectStorage, key: string): unknown {
	return storage.sql
		.exec("SELECT value FROM meta WHERE key = ?", key)
		.toArray()[0]?.value;
}

/** Turn an initialized vault into an exact schema-12 store by removing the schema-13 and 14 tables and the schema-15 route column. */
function downgradeToSchema12(storage: DurableObjectStorage): void {
	dropAdmissionRoute(storage);
	dropRecallTables(storage);
	storage.sql.exec("DROP TABLE IF EXISTS transfer_grants");
	storage.sql.exec("DROP TABLE IF EXISTS memory_capture_sessions");
	storage.sql.exec("UPDATE meta SET value = '12' WHERE key = 'schema_version'");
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

describe("schema-13 capture session table", () => {
	it("creates the table in a fresh vault at schema 16", async () => {
		await runInDurableObject(
			freshVault("capture-fresh"),
			(_instance, state) => {
				expect(metaValue(state.storage, "schema_version")).toBe("16");
				expect(hasSessionTable(state.storage)).toBe(true);
			},
		);
	});

	it("upgrades an exact schema-12 vault without changing identity or memory rows", async () => {
		const expected = await runInDurableObject(
			freshVault("capture-catalog"),
			(_instance, state) => catalog(state.storage),
		);
		await runInDurableObject(
			freshVault("capture-upgrade"),
			(_instance, state) => {
				const storage = state.storage;
				downgradeToSchema12(storage);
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
						row.key === "schema_version" ? { ...row, value: "16" } : row,
					),
				);
				expect(
					storage.sql.exec("SELECT * FROM memory_projects").toArray(),
				).toEqual(before.projects);
				expect(catalog(storage)).toEqual(expected);
			},
		);
	});

	it("rolls back the table when the schema-12 upgrade fails", async () => {
		await runInDurableObject(
			freshVault("capture-rollback"),
			(_instance, state) => {
				const storage = state.storage;
				downgradeToSchema12(storage);
				const execute = storage.sql.exec.bind(storage.sql);
				const failOnVersion = vi
					.spyOn(storage.sql, "exec")
					.mockImplementation((statement, ...parameters) => {
						if (statement.includes("SET value = '13'"))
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
				expect(metaValue(storage, "schema_version")).toBe("12");
				expect(hasSessionTable(storage)).toBe(false);
			},
		);
	});

	it("rejects a schema-12 store that already holds the capture session table", async () => {
		await runInDurableObject(
			freshVault("capture-unexpected"),
			(_instance, state) => {
				const storage = state.storage;
				storage.sql.exec("DROP TABLE transfer_grants");
				storage.sql.exec(
					"UPDATE meta SET value = '12' WHERE key = 'schema_version'",
				);
				expect(() => initializeVaultStorage(storage, ...keepIdentity)).toThrow(
					/Unexpected vault table: memory_capture_sessions/,
				);
				expect(metaValue(storage, "schema_version")).toBe("12");
			},
		);
	});

	it("refuses a negative admitted count", async () => {
		await runInDurableObject(
			freshVault("capture-check"),
			(_instance, state) => {
				expect(() =>
					state.storage.sql.exec(
						"INSERT INTO memory_capture_sessions VALUES ('g', 's', -1, 1)",
					),
				).toThrow(/CHECK constraint/);
			},
		);
	});
});
