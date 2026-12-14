import { env, runInDurableObject } from "cloudflare:test";
import {
	initializeVaultStorage,
	SCHEMA_VERSION,
} from "@worker/infrastructure/sqlite/schema";
import {
	dropAdmissionRoute,
	dropTransferGrantGuideRecords,
} from "@worker/test-fixtures/admission";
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

/** Read the stored catalog DDL of the admission ledger table. */
function admissionsSql(storage: DurableObjectStorage): unknown {
	return storage.sql
		.exec("SELECT sql FROM sqlite_master WHERE name = 'operation_admissions'")
		.toArray()[0]?.sql;
}

/** Read one metadata value. */
function metaValue(storage: DurableObjectStorage, key: string): unknown {
	return storage.sql
		.exec("SELECT value FROM meta WHERE key = ?", key)
		.toArray()[0]?.value;
}

/**
 * Turn an initialized vault into an exact schema-14 store by removing the route column, the
 * schema-16 recall tables, and the schema-17 grant guide records column.
 */
function downgradeToSchema14(storage: DurableObjectStorage): void {
	dropAdmissionRoute(storage);
	dropRecallTables(storage);
	dropTransferGrantGuideRecords(storage);
	storage.sql.exec("UPDATE meta SET value = '14' WHERE key = 'schema_version'");
}

/** Insert one schema-14 admission row and its idempotency claim, with no route column. */
function seedLegacyAdmission(storage: DurableObjectStorage): void {
	storage.sql.exec(
		"INSERT INTO operation_admissions (id, client_id, grant_id, epoch, fingerprint, admitted_at, expires_at, state) VALUES ('0123456789abcdef0123456789abcdef', 'client', 'grant', '0123456789abcdef0123456789abcdef', 'fingerprint', 10, 60010, 'reserved')",
	);
	storage.sql.exec(
		"INSERT INTO mutation_claims (client_id, key, admission_id) VALUES ('client', 'key', '0123456789abcdef0123456789abcdef')",
	);
	storage.sql.exec(
		"INSERT INTO receipts (client_id, key, fingerprint, status, body, at) VALUES ('client', 'old-key', 'fingerprint', 201, '{}', 5)",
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

describe("schema-15 admission route", () => {
	it("creates a fresh vault with a nullable, checked route column", async () => {
		expect(SCHEMA_VERSION).toBe(18);
		await runInDurableObject(freshVault("route-fresh"), (_instance, state) => {
			const storage = state.storage;
			expect(metaValue(storage, "schema_version")).toBe("18");
			expect(admissionsSql(storage)).toContain(
				"route TEXT CHECK (route IN ('mcp','rest'))",
			);
			for (const [id, route] of [
				["00000000000000000000000000000001", "mcp"],
				["00000000000000000000000000000002", "rest"],
				["00000000000000000000000000000003", null],
			] as const)
				storage.sql.exec(
					"INSERT INTO operation_admissions (id, client_id, grant_id, epoch, fingerprint, admitted_at, expires_at, state, route) VALUES (?, 'c', 'g', 'e', 'f', 1, 2, 'active', ?)",
					id,
					route,
				);
			for (const route of ["MCP", "plugin", ""])
				expect(() =>
					storage.sql.exec(
						"INSERT INTO operation_admissions (id, client_id, grant_id, epoch, fingerprint, admitted_at, expires_at, state, route) VALUES ('00000000000000000000000000000004', 'c', 'g', 'e', 'f', 1, 2, 'active', ?)",
						route,
					),
				).toThrow(/CHECK constraint/);
		});
	});

	it("upgrades an exact schema-14 vault without changing identity or rows", async () => {
		const expected = await runInDurableObject(
			freshVault("route-catalog"),
			(_instance, state) => catalog(state.storage),
		);
		await runInDurableObject(
			freshVault("route-upgrade"),
			(_instance, state) => {
				const storage = state.storage;
				downgradeToSchema14(storage);
				seedLegacyAdmission(storage);
				const before = {
					metadata: storage.sql
						.exec("SELECT key, value FROM meta ORDER BY key")
						.toArray(),
					admissions: storage.sql
						.exec("SELECT * FROM operation_admissions")
						.toArray(),
					claims: storage.sql.exec("SELECT * FROM mutation_claims").toArray(),
					receipts: storage.sql.exec("SELECT * FROM receipts").toArray(),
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
					storage.sql.exec("SELECT * FROM operation_admissions").toArray(),
				).toEqual(before.admissions.map((row) => ({ ...row, route: null })));
				expect(
					storage.sql.exec("SELECT * FROM mutation_claims").toArray(),
				).toEqual(before.claims);
				expect(storage.sql.exec("SELECT * FROM receipts").toArray()).toEqual(
					before.receipts,
				);
				expect(catalog(storage)).toEqual(expected);
				expect(() =>
					storage.sql.exec("UPDATE operation_admissions SET route = 'other'"),
				).toThrow(/CHECK constraint/);
			},
		);
	});

	it("rolls back the route column when the schema-14 upgrade fails", async () => {
		await runInDurableObject(
			freshVault("route-rollback"),
			(_instance, state) => {
				const storage = state.storage;
				downgradeToSchema14(storage);
				const legacySql = admissionsSql(storage);
				const execute = storage.sql.exec.bind(storage.sql);
				const failOnVersion = vi
					.spyOn(storage.sql, "exec")
					.mockImplementation((statement, ...parameters) => {
						if (statement.includes("SET value = '15'"))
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
				expect(metaValue(storage, "schema_version")).toBe("14");
				expect(admissionsSql(storage)).toBe(legacySql);
			},
		);
	});

	it("rejects a schema-14 store that already holds the route column", async () => {
		await runInDurableObject(
			freshVault("route-unexpected"),
			(_instance, state) => {
				const storage = state.storage;
				dropRecallTables(storage);
				dropTransferGrantGuideRecords(storage);
				storage.sql.exec(
					"UPDATE meta SET value = '14' WHERE key = 'schema_version'",
				);
				expect(() => initializeVaultStorage(storage, ...keepIdentity)).toThrow(
					/Incompatible vault table: operation_admissions/,
				);
				expect(metaValue(storage, "schema_version")).toBe("14");
			},
		);
	});

	it("rejects a current store whose admission table lacks the route column", async () => {
		await runInDurableObject(
			freshVault("route-missing"),
			(_instance, state) => {
				const storage = state.storage;
				dropAdmissionRoute(storage);
				expect(() => initializeVaultStorage(storage, ...keepIdentity)).toThrow(
					/Incompatible vault table: operation_admissions/,
				);
				expect(metaValue(storage, "schema_version")).toBe("18");
			},
		);
	});
});
