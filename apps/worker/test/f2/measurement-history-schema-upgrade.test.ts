import { env, runInDurableObject } from "cloudflare:test";
import {
	initializeVaultStorage,
	SCHEMA_VERSION,
} from "@worker/infrastructure/sqlite/schema";
import { dropHistoryIndexes } from "@worker/test-fixtures/memory-schema";
import { expect, it, vi } from "vitest";

it("creates the same empty hour table on fresh and upgraded vaults and rolls back interruptions", async () => {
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
				storage.sql.exec("SELECT * FROM measurement_hours").toArray(),
			).toEqual([]);
			// The daily aggregate of schema 22 is a meta value. The upgrade must keep it.
			storage.sql.exec(
				"INSERT INTO meta (key, value) VALUES ('service_measurements_v1', 'synthetic')",
			);
			const withDaily = metadata();
			storage.sql.exec("UPDATE meta SET value='22' WHERE key='schema_version'");
			// Schema 22 also lacks the schema-24 history indexes.
			dropHistoryIndexes(storage);
			expect(() => initializeVaultStorage(storage, fail, fail)).toThrow(
				/Unexpected vault table: measurement_hours/,
			);
			storage.sql.exec("DROP TABLE measurement_hours");
			const old = catalog();
			const execute = storage.sql.exec.bind(storage.sql);
			const interrupt = vi
				.spyOn(storage.sql, "exec")
				.mockImplementation((statement, ...args) => {
					if (statement.includes("SET value = '23'"))
						throw new Error("interruption");
					return execute(statement, ...args);
				});
			try {
				expect(() => initializeVaultStorage(storage, fail, fail)).toThrow();
			} finally {
				interrupt.mockRestore();
			}
			expect(catalog()).toEqual(old);
			expect(
				storage.sql
					.exec("SELECT value FROM meta WHERE key='schema_version'")
					.toArray(),
			).toEqual([{ value: "22" }]);
			initializeVaultStorage(storage, fail, fail);
			expect(metadata()).toEqual(withDaily);
			expect(catalog()).toEqual(fresh);
			expect(
				storage.sql.exec("SELECT * FROM measurement_hours").toArray(),
			).toEqual([]);
		},
	);
});
