import { env, runInDurableObject } from "cloudflare:test";
import {
	initializeVaultStorage,
	SCHEMA_VERSION,
} from "@worker/infrastructure/sqlite/schema";
import { dropSemanticTables } from "@worker/test-fixtures/memory-schema";
import { describe, expect, it, vi } from "vitest";

/** Catalog rows of application objects, ordered, for exact comparison with a fresh vault. */
function catalog(storage: DurableObjectStorage) {
	return storage.sql
		.exec(
			"SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE '__miniflare_%' ORDER BY type, name",
		)
		.toArray();
}

/** Names of the schema-18 semantic tables in the catalog. */
function semanticTables(storage: DurableObjectStorage): string[] {
	return storage.sql
		.exec<{ name: string }>(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('memory_external_calls', 'memory_semantic_use') ORDER BY name",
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

/** Turn an initialized vault into an exact schema-17 store by removing the semantic tables. */
function downgradeToSchema17(storage: DurableObjectStorage): void {
	dropSemanticTables(storage);
	storage.sql.exec("UPDATE meta SET value = '17' WHERE key = 'schema_version'");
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

describe("schema-18 semantic tables", () => {
	it("creates both tables in a fresh vault at schema 21", async () => {
		expect(SCHEMA_VERSION).toBe(21);
		await runInDurableObject(
			freshVault("semantic-fresh"),
			(_instance, state) => {
				expect(metaValue(state.storage, "schema_version")).toBe("21");
				expect(semanticTables(state.storage)).toEqual([
					"memory_external_calls",
					"memory_semantic_use",
				]);
			},
		);
	});

	it("upgrades an exact schema-17 vault without changing identity or memory rows", async () => {
		const expected = await runInDurableObject(
			freshVault("semantic-catalog"),
			(_instance, state) => catalog(state.storage),
		);
		await runInDurableObject(
			freshVault("semantic-upgrade"),
			(_instance, state) => {
				const storage = state.storage;
				downgradeToSchema17(storage);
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
						row.key === "schema_version" ? { ...row, value: "21" } : row,
					),
				);
				expect(
					storage.sql.exec("SELECT * FROM memory_capture_sessions").toArray(),
				).toEqual(before.sessions);
				expect(catalog(storage)).toEqual(expected);
			},
		);
	});

	it("rolls back the tables when the schema-17 upgrade fails", async () => {
		await runInDurableObject(
			freshVault("semantic-rollback"),
			(_instance, state) => {
				const storage = state.storage;
				downgradeToSchema17(storage);
				const execute = storage.sql.exec.bind(storage.sql);
				const failOnVersion = vi
					.spyOn(storage.sql, "exec")
					.mockImplementation((statement, ...parameters) => {
						if (statement.includes("SET value = '18'"))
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
				expect(metaValue(storage, "schema_version")).toBe("17");
				expect(semanticTables(storage)).toEqual([]);
			},
		);
	});

	it("rejects a schema-17 store that already holds a semantic table", async () => {
		await runInDurableObject(
			freshVault("semantic-unexpected"),
			(_instance, state) => {
				const storage = state.storage;
				storage.sql.exec(
					"UPDATE meta SET value = '17' WHERE key = 'schema_version'",
				);
				expect(() => initializeVaultStorage(storage, ...keepIdentity)).toThrow(
					/Unexpected vault table: memory_(external_calls|semantic_use)/,
				);
				expect(metaValue(storage, "schema_version")).toBe("17");
			},
		);
	});

	it("refuses negative use counts and unknown call states", async () => {
		await runInDurableObject(
			freshVault("semantic-check"),
			(_instance, state) => {
				expect(() =>
					state.storage.sql.exec(
						"INSERT INTO memory_semantic_use VALUES ('day:2026-12-13', -1, 0, 0, 0, 1)",
					),
				).toThrow(/CHECK constraint/);
				expect(() =>
					state.storage.sql.exec(
						"INSERT INTO memory_external_calls VALUES ('c', 'embed', NULL, 'i', 'lost', 1)",
					),
				).toThrow(/CHECK constraint/);
			},
		);
	});
});
