import { env, runInDurableObject } from "cloudflare:test";
import {
	initializeVaultStorage,
	SCHEMA_VERSION,
} from "@worker/infrastructure/sqlite/schema";
import { dropHistoryIndexes } from "@worker/test-fixtures/memory-schema";
import { expect, it, vi } from "vitest";

it("creates the same empty staging table and indexes on fresh and upgraded vaults and rolls back interruptions", async () => {
	expect(SCHEMA_VERSION).toBe(24);
	await runInDurableObject(
		env.VAULTS.get(env.VAULTS.newUniqueId()),
		(_instance, { storage }) => {
			/** Exact application catalog including indexes. */
			const catalog = () =>
				storage.sql
					.exec("SELECT name,sql FROM sqlite_master ORDER BY name")
					.toArray();
			/** All metadata, including the original epoch and creation time. */
			const metadata = () =>
				storage.sql.exec("SELECT * FROM meta ORDER BY key").toArray();
			/** A migration must never create new vault metadata. */
			const fail = (): never => {
				throw new Error("unexpected bootstrap");
			};
			const fresh = catalog();
			const before = metadata();
			expect(before).toContainEqual({ key: "schema_version", value: "24" });
			expect(
				storage.sql.exec("SELECT * FROM memory_import_items").toArray(),
			).toEqual([]);
			storage.sql.exec("UPDATE meta SET value='20' WHERE key='schema_version'");
			expect(() => initializeVaultStorage(storage, fail, fail)).toThrow(
				/Unexpected vault table: memory_import_items/,
			);
			storage.sql.exec("DROP TABLE memory_import_items");
			storage.sql.exec("DROP TABLE measurement_hours");
			dropHistoryIndexes(storage);
			const old = catalog();
			const execute = storage.sql.exec.bind(storage.sql);
			const interrupt = vi
				.spyOn(storage.sql, "exec")
				.mockImplementation((statement, ...args) => {
					if (statement.includes("SET value = '21'"))
						throw new Error("interruption");
					return execute(statement, ...args);
				});
			try {
				expect(() => initializeVaultStorage(storage, fail, fail)).toThrow();
			} finally {
				interrupt.mockRestore();
			}
			expect(catalog()).toEqual(old);
			initializeVaultStorage(storage, fail, fail);
			expect(metadata()).toEqual(before);
			expect(catalog()).toEqual(fresh);
			expect(
				storage.sql.exec("SELECT * FROM memory_import_items").toArray(),
			).toEqual([]);
		},
	);
});
