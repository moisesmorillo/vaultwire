import { env, runInDurableObject } from "cloudflare:test";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import { dropAdmissionRoute } from "@worker/test-fixtures/admission";
import { dropRecallTables } from "@worker/test-fixtures/memory-schema";
import { describe, expect, it, vi } from "vitest";

/** Every catalog table that schema 11 adds for agent memory, in name order. */
const MEMORY_TABLES = [
	"memory_aliases",
	"memory_archive",
	"memory_conflicts",
	"memory_enrollments",
	"memory_grants",
	"memory_issues",
	"memory_ledger",
	"memory_projects",
	"memory_receipts",
	"memory_registry",
	"memory_vector_state",
];

/** Catalog tables that schema 12 adds for owner memory controls. */
const OWNER_MEMORY_TABLES = [
	"memory_deletion_receipts",
	"memory_grant_controls",
	"memory_owner_grants",
	"memory_owner_state",
];

/** Catalog table that schema 13 adds for capture session counts. */
const CAPTURE_SESSION_TABLES = ["memory_capture_sessions"];
/** Schema-16 recall count tables. */
const RECALL_TABLES = ["memory_recall_sessions", "memory_recall_window"];

/**
 * Catalog tables that schema 18 adds for the semantic use and external calls, the owner budget
 * table of schema 19 and the local vector table of schema 20.
 */
const SEMANTIC_TABLES = [
	"memory_external_calls",
	"memory_local_vectors",
	"memory_semantic_budget",
	"memory_semantic_use",
];

/** Catalog table that schema 14 adds for transfer grants; not a memory table. */
const TRANSFER_GRANT_TABLES = ["transfer_grants"];

/** Catalog rows of application objects, ordered, for exact comparison with a fresh vault. */
function catalog(storage: DurableObjectStorage) {
	return storage.sql
		.exec(
			"SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE '__miniflare_%' ORDER BY type, name",
		)
		.toArray();
}

/** Names of the memory tables present in the catalog. */
function memoryTables(storage: DurableObjectStorage): string[] {
	return storage.sql
		.exec<{ name: string }>(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'memory_%' ORDER BY name",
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

/** Turn an initialized vault into an exact schema-10 store by removing every memory object and the schema-15 route column, including the schema-16 recall tables. */
function downgradeToSchema10(storage: DurableObjectStorage): void {
	dropAdmissionRoute(storage);
	dropRecallTables(storage);
	for (const table of [
		...MEMORY_TABLES,
		...OWNER_MEMORY_TABLES,
		...CAPTURE_SESSION_TABLES,
		...TRANSFER_GRANT_TABLES,
	])
		storage.sql.exec(`DROP TABLE IF EXISTS ${table}`);
	storage.sql.exec("UPDATE meta SET value = '10' WHERE key = 'schema_version'");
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

describe("schema-11 memory tables", () => {
	it("creates a fresh vault at schema 21 with every memory table", async () => {
		await runInDurableObject(freshVault("memory-fresh"), (_instance, state) => {
			expect(metaValue(state.storage, "schema_version")).toBe("21");
			expect(memoryTables(state.storage)).toEqual(
				[
					...MEMORY_TABLES,
					...OWNER_MEMORY_TABLES,
					...CAPTURE_SESSION_TABLES,
					...RECALL_TABLES,
					...SEMANTIC_TABLES,
					"memory_import_items",
				].sort(),
			);
		});
	});

	it("upgrades an exact schema-10 vault without changing identity or rows", async () => {
		const expected = await runInDurableObject(
			freshVault("memory-catalog"),
			(_instance, state) => catalog(state.storage),
		);
		await runInDurableObject(
			freshVault("memory-upgrade"),
			(_instance, state) => {
				const storage = state.storage;
				storage.sql.exec(
					"INSERT INTO client_generations (client_id, owner_subject, generation, name, created_at, last_seen_at, kind) VALUES ('c', 'owner', 1, 'Client', 10, NULL, 'agent')",
				);
				downgradeToSchema10(storage);
				const before = {
					metadata: storage.sql
						.exec("SELECT key, value FROM meta ORDER BY key")
						.toArray(),
					clients: storage.sql
						.exec("SELECT * FROM client_generations")
						.toArray(),
				};
				initializeVaultStorage(storage, ...keepIdentity);
				expect(metaValue(storage, "schema_version")).toBe("21");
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
					storage.sql.exec("SELECT * FROM client_generations").toArray(),
				).toEqual(before.clients);
				expect(catalog(storage)).toEqual(expected);
			},
		);
	});

	it("rolls back every memory table when the schema-10 upgrade fails", async () => {
		await runInDurableObject(
			freshVault("memory-rollback"),
			(_instance, state) => {
				const storage = state.storage;
				downgradeToSchema10(storage);
				const execute = storage.sql.exec.bind(storage.sql);
				const failOnVersion = vi
					.spyOn(storage.sql, "exec")
					.mockImplementation((statement, ...parameters) => {
						if (statement.includes("SET value = '11'"))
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
				expect(metaValue(storage, "schema_version")).toBe("10");
				expect(memoryTables(storage)).toEqual([]);
			},
		);
	});

	it("rejects a schema-10 store that already holds a memory table", async () => {
		await runInDurableObject(
			freshVault("memory-unexpected"),
			(_instance, state) => {
				const storage = state.storage;
				downgradeToSchema10(storage);
				storage.sql.exec(
					"CREATE TABLE memory_projects (project_id TEXT PRIMARY KEY NOT NULL)",
				);
				expect(() => initializeVaultStorage(storage, ...keepIdentity)).toThrow(
					/Unexpected vault table: memory_projects/,
				);
				expect(metaValue(storage, "schema_version")).toBe("10");
			},
		);
	});

	it("rejects a current store whose memory table differs", async () => {
		await runInDurableObject(
			freshVault("memory-altered"),
			(_instance, state) => {
				const storage = state.storage;
				storage.sql.exec("DROP TABLE memory_issues");
				storage.sql.exec(
					"CREATE TABLE memory_issues (issue_id TEXT PRIMARY KEY NOT NULL)",
				);
				expect(() => initializeVaultStorage(storage, ...keepIdentity)).toThrow(
					/Incompatible vault table: memory_issues/,
				);
			},
		);
	});

	it("rejects an unknown memory table in a current store", async () => {
		await runInDurableObject(freshVault("memory-extra"), (_instance, state) => {
			const storage = state.storage;
			storage.sql.exec("CREATE TABLE memory_extra (id TEXT)");
			expect(() => initializeVaultStorage(storage, ...keepIdentity)).toThrow(
				/Unexpected vault table: memory_extra/,
			);
		});
	});

	it("enforces the closed memory state and role sets", async () => {
		await runInDurableObject(
			freshVault("memory-checks"),
			(_instance, state) => {
				const storage = state.storage;
				expect(() =>
					storage.sql.exec(
						"INSERT INTO memory_projects VALUES ('p', 'github.com/o/r', 'deleted', 1, 1)",
					),
				).toThrow(/CHECK constraint/);
				expect(() =>
					storage.sql.exec(
						"INSERT INTO memory_enrollments VALUES ('c1', 'client', 'owner', 'recall', NULL, NULL, NULL, 1)",
					),
				).toThrow(/CHECK constraint/);
				expect(() =>
					storage.sql.exec(
						"INSERT INTO memory_enrollments VALUES ('c2', 'client', 'owner', 'importer', 'p', 'k', NULL, 1)",
					),
				).toThrow(/CHECK constraint/);
				expect(() =>
					storage.sql.exec(
						"INSERT INTO memory_enrollments VALUES ('c3', 'client', 'owner', 'recall', 'p', 'k', NULL, 1)",
					),
				).toThrow(/CHECK constraint/);
				storage.sql.exec(
					"INSERT INTO memory_ledger VALUES ('p', 'm1', 'a.md', 1, 'current', NULL, 'f', 1, 1, 1)",
				);
				expect(() =>
					storage.sql.exec(
						"INSERT INTO memory_ledger VALUES ('p', 'm2', 'b.md', 1, 'current', NULL, 'f', 1, 1, 1)",
					),
				).toThrow(/UNIQUE constraint/);
				storage.sql.exec(
					"INSERT INTO memory_ledger VALUES ('p', 'm3', 'c.md', 1, 'retired', NULL, 'f', 1, 1, 1)",
				);
			},
		);
	});
});
