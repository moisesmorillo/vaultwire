import { env, runInDurableObject } from "cloudflare:test";
import {
	initializeVaultStorage,
	SCHEMA_VERSION,
} from "@worker/infrastructure/sqlite/schema";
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

/** Whether the schema-14 transfer grant table is in the catalog. */
function hasGrantTable(storage: DurableObjectStorage): boolean {
	return (
		storage.sql
			.exec(
				"SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'transfer_grants'",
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

/** Turn an initialized vault into an exact schema-13 store by removing the schema-14 table and the schema-15 route column. */
function downgradeToSchema13(storage: DurableObjectStorage): void {
	dropAdmissionRoute(storage);
	dropRecallTables(storage);
	storage.sql.exec("DROP TABLE IF EXISTS transfer_grants");
	storage.sql.exec("UPDATE meta SET value = '13' WHERE key = 'schema_version'");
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

/** One valid upload grant row, for constraint checks. */
const GRANT_ROW = [
	"a".repeat(64),
	"upload",
	"client",
	"grant",
	"vault:write",
	"Agents/a.bin",
	"b".repeat(32),
	"c".repeat(64),
	1,
	null,
	"open",
	1,
	2,
	null,
] as const;

/** Insert a grant row with column overrides by position. */
function insertGrant(
	storage: DurableObjectStorage,
	overrides: Record<number, unknown> = {},
) {
	const values = GRANT_ROW.map((value, index) =>
		index in overrides ? overrides[index] : value,
	);
	storage.sql.exec(
		"INSERT INTO transfer_grants (token_hash, kind, client_id, grant_id, scopes, path, epoch, hash, size, etag, state, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
		...values,
	);
}

describe("schema-14 transfer grant table", () => {
	it("creates the table in a fresh vault at schema 17", async () => {
		expect(SCHEMA_VERSION).toBe(18);
		await runInDurableObject(
			freshVault("transfer-fresh"),
			(_instance, state) => {
				expect(metaValue(state.storage, "schema_version")).toBe("18");
				expect(hasGrantTable(state.storage)).toBe(true);
			},
		);
	});

	it("upgrades an exact schema-13 vault without changing identity or rows", async () => {
		const expected = await runInDurableObject(
			freshVault("transfer-catalog"),
			(_instance, state) => catalog(state.storage),
		);
		await runInDurableObject(
			freshVault("transfer-upgrade"),
			(_instance, state) => {
				const storage = state.storage;
				downgradeToSchema13(storage);
				storage.sql.exec(
					"INSERT INTO memory_capture_sessions VALUES ('g', 's', 1, 1)",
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
						row.key === "schema_version" ? { ...row, value: "18" } : row,
					),
				);
				expect(
					storage.sql.exec("SELECT * FROM memory_capture_sessions").toArray(),
				).toEqual(before.sessions);
				expect(catalog(storage)).toEqual(expected);
			},
		);
	});

	it("rolls back the table when the schema-13 upgrade fails", async () => {
		await runInDurableObject(
			freshVault("transfer-rollback"),
			(_instance, state) => {
				const storage = state.storage;
				downgradeToSchema13(storage);
				const execute = storage.sql.exec.bind(storage.sql);
				const failOnVersion = vi
					.spyOn(storage.sql, "exec")
					.mockImplementation((statement, ...parameters) => {
						if (statement.includes("SET value = '14'"))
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
				expect(metaValue(storage, "schema_version")).toBe("13");
				expect(hasGrantTable(storage)).toBe(false);
			},
		);
	});

	it("rejects a schema-13 store that already holds the transfer grant table", async () => {
		await runInDurableObject(
			freshVault("transfer-unexpected"),
			(_instance, state) => {
				const storage = state.storage;
				storage.sql.exec(
					"UPDATE meta SET value = '13' WHERE key = 'schema_version'",
				);
				expect(() => initializeVaultStorage(storage, ...keepIdentity)).toThrow(
					/Unexpected vault table: transfer_grants/,
				);
				expect(metaValue(storage, "schema_version")).toBe("13");
			},
		);
	});

	it("rejects a store from a later schema version", async () => {
		await runInDurableObject(
			freshVault("transfer-later"),
			(_instance, state) => {
				const storage = state.storage;
				storage.sql.exec(
					"UPDATE meta SET value = '19' WHERE key = 'schema_version'",
				);
				expect(() =>
					initializeVaultStorage(storage, ...keepIdentity),
				).toThrow();
				expect(metaValue(storage, "schema_version")).toBe("19");
			},
		);
	});

	it("refuses rows outside the grant kind, state, and size rules", async () => {
		await runInDurableObject(
			freshVault("transfer-check"),
			(_instance, state) => {
				const storage = state.storage;
				insertGrant(storage);
				for (const [index, value] of [
					[1, "other"],
					[10, "spent"],
					[8, 0],
				] as const)
					expect(() =>
						insertGrant(storage, { 0: `${index}`.repeat(64), [index]: value }),
					).toThrow(/CHECK constraint/);
			},
		);
	});
});
