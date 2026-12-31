import { env, runInDurableObject } from "cloudflare:test";
import {
	initializeVaultStorage,
	SCHEMA_VERSION,
} from "@worker/infrastructure/sqlite/schema";
import { MEMORY_LOCAL_VECTOR_BYTES } from "@worker/infrastructure/sqlite/schema-model";
import {
	dropHistoryIndexes,
	dropLocalVectorTable,
} from "@worker/test-fixtures/memory-schema";
import { describe, expect, it, vi } from "vitest";

/** Application tables whose rows the upgrade must keep. FTS shadow tables are not in the list. */
function rowsByTable(storage: DurableObjectStorage) {
	return storage.sql
		.exec<{ name: string }>(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE '__miniflare_%' AND name NOT LIKE 'files_fts_%' AND name NOT IN ('memory_local_vectors','memory_import_items','measurement_hours') ORDER BY name",
		)
		.toArray()
		.map(({ name }) => [
			name,
			storage.sql.exec(`SELECT * FROM ${name} ORDER BY 1, 2`).toArray(),
		]);
}

/** Catalog rows of application objects, ordered, for exact comparison with a fresh vault. */
function catalog(storage: DurableObjectStorage) {
	return storage.sql
		.exec(
			"SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE '__miniflare_%' ORDER BY type, name",
		)
		.toArray();
}

/** Turn an initialized vault into an exact schema-19 store. */
function downgradeToSchema19(storage: DurableObjectStorage): void {
	dropLocalVectorTable(storage);
	storage.sql.exec("UPDATE meta SET value = '19' WHERE key = 'schema_version'");
}

/** Stored schema version. */
function version(storage: DurableObjectStorage): unknown {
	return storage.sql
		.exec("SELECT value FROM meta WHERE key = 'schema_version'")
		.one().value;
}

/**
 * Write the rows of a used memory store: two records, one settled `present` row, one open
 * `present` row, one open `absent` row with an uncertain operation, one settled `absent` row, an
 * owner budget and semantic use.
 */
function seedMemory(storage: DurableObjectStorage): void {
	for (const [n, rev] of [
		[1, 1],
		[2, 3],
	])
		storage.sql.exec(
			"INSERT INTO memory_registry (scope, memory_id, path, epoch, rev, kind, condition, conclusion, updated_at) VALUES ('project', ?, ?, 'epoch', ?, 'convention', 'When tests run', 'Use the runtime.', 1)",
			`memory-${n}`,
			`note-${n}.md`,
			rev,
		);
	for (const [vectorId, memoryId, rev, desired, uncertain, reconcile] of [
		["v-settled", "memory-1", 1, "present", 0, "settled"],
		["v-open", "memory-2", 3, "present", 0, "open"],
		["v-uncertain", "memory-2", 2, "absent", 1, "open"],
		["v-gone", "memory-2", 1, "absent", 0, "settled"],
	] as const)
		storage.sql.exec(
			`INSERT INTO memory_vector_state (vector_id, scope, memory_id, epoch, rev, model_generation, desired, obligation_generation, inflight_ops, uncertain_ops, confirmed_state, reconcile_state, updated_at)
			VALUES (?, 'project', ?, 'epoch', ?, 1, ?, 1, 0, ?, 'unknown', ?, 7)`,
			vectorId,
			memoryId,
			rev,
			desired,
			uncertain,
			reconcile,
		);
	storage.sql.exec("INSERT INTO memory_semantic_budget VALUES (1, 50, 500, 1)");
	storage.sql.exec(
		"INSERT INTO memory_semantic_use VALUES ('day:2026-12-15', 3, 2, 6144, 2048, 1)",
	);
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
		env.VAULTS.get(env.VAULTS.idFromName(`local-${crypto.randomUUID()}`)),
		(_instance, state) => body(state.storage),
	);
}

/** Insert one local vector row with a blob of `bytes` bytes. */
function insertVector(storage: DurableObjectStorage, bytes: number): void {
	storage.sql.exec(
		"INSERT INTO memory_local_vectors VALUES ('project', 'memory-1', 'v', 'epoch', 1, 1, ?)",
		new Uint8Array(bytes),
	);
}

describe("schema-20 local vector table", () => {
	it("upgrades a schema-19 store with records and open and settled outbox rows", async () => {
		expect(SCHEMA_VERSION).toBe(24);
		const expected = await withVault(catalog);
		await withVault((storage) => {
			downgradeToSchema19(storage);
			seedMemory(storage);
			const before = rowsByTable(storage);
			initializeVaultStorage(storage, ...keepIdentity);
			expect(version(storage)).toBe("24");
			storage.sql.exec(
				"UPDATE meta SET value = '19' WHERE key = 'schema_version'",
			);
			expect(rowsByTable(storage)).toEqual(before);
			expect(catalog(storage)).toEqual(expected);
			expect(
				storage.sql.exec("SELECT * FROM memory_local_vectors").toArray(),
			).toEqual([]);
		});
	});

	it("rolls back the table when the upgrade fails", async () => {
		await withVault((storage) => {
			downgradeToSchema19(storage);
			seedMemory(storage);
			const execute = storage.sql.exec.bind(storage.sql);
			const failing = vi
				.spyOn(storage.sql, "exec")
				.mockImplementation((statement, ...parameters) => {
					if (statement.includes("SET value = '20'"))
						throw new Error("synthetic migration interruption");
					return execute(statement, ...parameters);
				});
			try {
				expect(() =>
					initializeVaultStorage(storage, ...keepIdentity),
				).toThrow();
			} finally {
				failing.mockRestore();
			}
			expect(version(storage)).toBe("19");
			expect(
				catalog(storage).some((row) => row.name === "memory_local_vectors"),
			).toBe(false);
			initializeVaultStorage(storage, ...keepIdentity);
			expect(version(storage)).toBe("24");
		});
	});

	it("rejects a schema-19 store that already holds the table", async () => {
		await withVault((storage) => {
			storage.sql.exec("DROP TABLE memory_import_items");
			storage.sql.exec("DROP TABLE measurement_hours");
			dropHistoryIndexes(storage);
			storage.sql.exec(
				"UPDATE meta SET value = '19' WHERE key = 'schema_version'",
			);
			expect(() => initializeVaultStorage(storage, ...keepIdentity)).toThrow(
				/Unexpected vault table: memory_local_vectors/,
			);
		});
	});

	it("accepts only a vector of the exact byte length", async () => {
		await withVault((storage) => {
			for (const bytes of [0, MEMORY_LOCAL_VECTOR_BYTES - 4])
				expect(() => insertVector(storage, bytes)).toThrow(/CHECK constraint/);
			insertVector(storage, MEMORY_LOCAL_VECTOR_BYTES);
		});
	});
});
