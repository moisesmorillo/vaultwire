import { env, runInDurableObject } from "cloudflare:test";
import {
	initializeVaultStorage,
	SCHEMA_VERSION,
} from "@worker/infrastructure/sqlite/schema";
import { dropTransferGrantGuideRecords } from "@worker/test-fixtures/admission";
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

/** Names of the schema-16 recall tables in the catalog. */
function recallTables(storage: DurableObjectStorage): string[] {
	return storage.sql
		.exec<{ name: string }>(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'memory_recall_%' ORDER BY name",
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

/**
 * Turn an initialized vault into an exact schema-15 store by removing the recall tables and the
 * schema-17 grant guide records column.
 */
function downgradeToSchema15(storage: DurableObjectStorage): void {
	dropRecallTables(storage);
	dropTransferGrantGuideRecords(storage);
	storage.sql.exec("UPDATE meta SET value = '15' WHERE key = 'schema_version'");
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

describe("schema-16 recall tables", () => {
	it("creates both tables in a fresh vault at schema 17", async () => {
		expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(16);
		await runInDurableObject(freshVault("recall-fresh"), (_instance, state) => {
			expect(metaValue(state.storage, "schema_version")).toBe(
				String(SCHEMA_VERSION),
			);
			expect(recallTables(state.storage)).toEqual([
				"memory_recall_sessions",
				"memory_recall_window",
			]);
		});
	});

	it("upgrades an exact schema-15 vault without changing identity or memory rows", async () => {
		const expected = await runInDurableObject(
			freshVault("recall-catalog"),
			(_instance, state) => catalog(state.storage),
		);
		await runInDurableObject(
			freshVault("recall-upgrade"),
			(_instance, state) => {
				const storage = state.storage;
				downgradeToSchema15(storage);
				storage.sql.exec(
					"INSERT INTO memory_capture_sessions VALUES ('g', 'session-1', 3, 1)",
				);
				const before = {
					metadata: storage.sql
						.exec("SELECT key, value FROM meta ORDER BY key")
						.toArray(),
					sessions: storage.sql
						.exec("SELECT * FROM memory_capture_sessions")
						.toArray(),
				};
				initializeVaultStorage(storage, ...keepIdentity);
				expect(
					storage.sql
						.exec("SELECT key, value FROM meta ORDER BY key")
						.toArray(),
				).toEqual(
					before.metadata.map((row) =>
						row.key === "schema_version"
							? { ...row, value: String(SCHEMA_VERSION) }
							: row,
					),
				);
				expect(
					storage.sql.exec("SELECT * FROM memory_capture_sessions").toArray(),
				).toEqual(before.sessions);
				expect(catalog(storage)).toEqual(expected);
			},
		);
	});

	it("rolls back the tables when the schema-15 upgrade fails", async () => {
		await runInDurableObject(
			freshVault("recall-rollback"),
			(_instance, state) => {
				const storage = state.storage;
				downgradeToSchema15(storage);
				const execute = storage.sql.exec.bind(storage.sql);
				const failOnVersion = vi
					.spyOn(storage.sql, "exec")
					.mockImplementation((statement, ...parameters) => {
						if (statement.includes("SET value = '16'"))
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
				expect(metaValue(storage, "schema_version")).toBe("15");
				expect(recallTables(storage)).toEqual([]);
			},
		);
	});

	it("rejects a schema-15 store that already holds a recall table", async () => {
		await runInDurableObject(
			freshVault("recall-unexpected"),
			(_instance, state) => {
				const storage = state.storage;
				dropTransferGrantGuideRecords(storage);
				storage.sql.exec(
					"UPDATE meta SET value = '15' WHERE key = 'schema_version'",
				);
				expect(() => initializeVaultStorage(storage, ...keepIdentity)).toThrow(
					/Unexpected vault table: memory_recall_/,
				);
				expect(metaValue(storage, "schema_version")).toBe("15");
			},
		);
	});

	it("refuses negative recall counts", async () => {
		await runInDurableObject(freshVault("recall-check"), (_instance, state) => {
			expect(() =>
				state.storage.sql.exec(
					"INSERT INTO memory_recall_sessions VALUES ('g', 's', 1, -1, 0, 0, 1)",
				),
			).toThrow(/CHECK constraint/);
		});
	});
});
