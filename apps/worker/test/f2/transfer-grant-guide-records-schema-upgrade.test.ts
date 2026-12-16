import { env, runInDurableObject } from "cloudflare:test";
import {
	initializeVaultStorage,
	SCHEMA_VERSION,
} from "@worker/infrastructure/sqlite/schema";
import { dropTransferGrantGuideRecords } from "@worker/test-fixtures/admission";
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

/** Read the stored catalog DDL of the transfer grant table. */
function grantsSql(storage: DurableObjectStorage): unknown {
	return storage.sql
		.exec("SELECT sql FROM sqlite_master WHERE name = 'transfer_grants'")
		.toArray()[0]?.sql;
}

/** Read one metadata value. */
function metaValue(storage: DurableObjectStorage, key: string): unknown {
	return storage.sql
		.exec("SELECT value FROM meta WHERE key = ?", key)
		.toArray()[0]?.value;
}

/**
 * Turn an initialized vault into an exact schema-16 store by removing the schema-18 semantic
 * tables and the record column.
 */
function downgradeToSchema16(storage: DurableObjectStorage): void {
	dropSemanticTables(storage);
	dropTransferGrantGuideRecords(storage);
	storage.sql.exec("UPDATE meta SET value = '16' WHERE key = 'schema_version'");
}

/** Insert one schema-16 upload grant and one download grant, with no record column. */
function seedSchema16Grants(storage: DurableObjectStorage): void {
	storage.sql.exec(
		`INSERT INTO transfer_grants (token_hash, kind, client_id, grant_id, scopes, path, epoch, hash, size, etag, state, created_at, expires_at, used_at) VALUES ('${"a".repeat(64)}', 'upload', 'client', 'grant', 'vault:write', 'a/file.png', '${"0".repeat(31)}a', '${"b".repeat(64)}', 3, NULL, 'open', 1, 600001, NULL)`,
	);
	storage.sql.exec(
		`INSERT INTO transfer_grants (token_hash, kind, client_id, grant_id, scopes, path, epoch, hash, size, etag, state, created_at, expires_at, used_at) VALUES ('${"c".repeat(64)}', 'download', 'client', 'grant', 'vault:read', 'a/file.png', '${"0".repeat(31)}a', '${"b".repeat(64)}', 3, '"${"0".repeat(31)}a.1"', 'open', 1, 600001, NULL)`,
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

/** Open a new isolated Vault object for one test. */
function freshVault(label: string) {
	return env.VAULTS.get(
		env.VAULTS.idFromName(`${label}-${crypto.randomUUID()}`),
	);
}

describe("schema-17 transfer grant guide records", () => {
	it("creates a fresh vault with a nullable guide_records column", async () => {
		expect(SCHEMA_VERSION).toBe(20);
		await runInDurableObject(
			freshVault("records-fresh"),
			(_instance, state) => {
				const storage = state.storage;
				expect(metaValue(storage, "schema_version")).toBe("20");
				expect(grantsSql(storage)).toContain("guide_records TEXT");
				seedSchema16Grants(storage);
				expect(
					storage.sql
						.exec("SELECT guide_records FROM transfer_grants")
						.toArray(),
				).toEqual([{ guide_records: null }, { guide_records: null }]);
			},
		);
	});

	it("upgrades an exact schema-16 vault without changing identity or rows", async () => {
		const expected = await runInDurableObject(
			freshVault("records-catalog"),
			(_instance, state) => catalog(state.storage),
		);
		await runInDurableObject(
			freshVault("records-upgrade"),
			(_instance, state) => {
				const storage = state.storage;
				downgradeToSchema16(storage);
				seedSchema16Grants(storage);
				const before = {
					metadata: storage.sql
						.exec("SELECT key, value FROM meta ORDER BY key")
						.toArray(),
					grants: storage.sql
						.exec("SELECT * FROM transfer_grants ORDER BY token_hash")
						.toArray(),
				};
				initializeVaultStorage(storage, ...keepIdentity);
				expect(
					storage.sql
						.exec("SELECT key, value FROM meta ORDER BY key")
						.toArray(),
				).toEqual(
					before.metadata.map((row) =>
						row.key === "schema_version" ? { ...row, value: "20" } : row,
					),
				);
				expect(
					storage.sql
						.exec("SELECT * FROM transfer_grants ORDER BY token_hash")
						.toArray(),
				).toEqual(
					before.grants.map((row) => ({ ...row, guide_records: null })),
				);
				expect(catalog(storage)).toEqual(expected);
			},
		);
	});

	it("rolls back the record column when the schema-16 upgrade fails", async () => {
		await runInDurableObject(
			freshVault("records-rollback"),
			(_instance, state) => {
				const storage = state.storage;
				downgradeToSchema16(storage);
				const legacySql = grantsSql(storage);
				const execute = storage.sql.exec.bind(storage.sql);
				const failOnVersion = vi
					.spyOn(storage.sql, "exec")
					.mockImplementation((statement, ...parameters) => {
						if (statement.includes("SET value = '17'"))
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
				expect(metaValue(storage, "schema_version")).toBe("16");
				expect(grantsSql(storage)).toBe(legacySql);
			},
		);
	});

	it("rejects a schema-16 store that already holds the record column", async () => {
		await runInDurableObject(
			freshVault("records-unexpected"),
			(_instance, state) => {
				const storage = state.storage;
				dropSemanticTables(storage);
				storage.sql.exec(
					"UPDATE meta SET value = '16' WHERE key = 'schema_version'",
				);
				expect(() => initializeVaultStorage(storage, ...keepIdentity)).toThrow(
					/Incompatible vault table: transfer_grants/,
				);
				expect(metaValue(storage, "schema_version")).toBe("16");
			},
		);
	});

	it("rejects a schema-17 store whose grant table lacks the record column", async () => {
		await runInDurableObject(
			freshVault("records-missing"),
			(_instance, state) => {
				const storage = state.storage;
				dropSemanticTables(storage);
				dropTransferGrantGuideRecords(storage);
				storage.sql.exec(
					"UPDATE meta SET value = '17' WHERE key = 'schema_version'",
				);
				expect(() => initializeVaultStorage(storage, ...keepIdentity)).toThrow(
					/Incompatible vault table: transfer_grants/,
				);
				expect(metaValue(storage, "schema_version")).toBe("17");
			},
		);
	});
});
