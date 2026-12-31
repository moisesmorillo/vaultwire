import { env, runInDurableObject } from "cloudflare:test";
import {
	initializeVaultStorage,
	SCHEMA_VERSION,
} from "@worker/infrastructure/sqlite/schema";
import { dropHistoryIndexes } from "@worker/test-fixtures/memory-schema";
import { expect, it, vi } from "vitest";

/** Names of the three indexes that schema 24 adds. */
const HISTORY_INDEXES = ["changes_at", "export_pins_revision", "revisions_at"];

it("creates the same history indexes on fresh and upgraded vaults, keeps each row, and rolls back interruptions", async () => {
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
			/** Each row of the three indexed tables. */
			const rows = () => ({
				revisions: storage.sql
					.exec("SELECT * FROM revisions ORDER BY path, rev")
					.toArray(),
				changes: storage.sql
					.exec("SELECT * FROM changes ORDER BY seq")
					.toArray(),
				pins: storage.sql
					.exec("SELECT * FROM export_pins ORDER BY export_id, path, rev")
					.toArray(),
			});
			/** A migration must never create new vault metadata. */
			const fail = (): never => {
				throw new Error("unexpected bootstrap");
			};
			const fresh = catalog();
			const before = metadata();
			expect(before).toContainEqual({ key: "schema_version", value: "24" });
			expect(
				storage.sql
					.exec<{ name: string }>(
						"SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('changes_at', 'export_pins_revision', 'revisions_at') ORDER BY name",
					)
					.toArray()
					.map(({ name }) => name),
			).toEqual(HISTORY_INDEXES);
			// Rows that the indexes must cover after the upgrade. Two revisions share one time.
			for (const [path, rev, at] of [
				["b.md", 1, 50],
				["a.md", 2, 50],
				["a.md", 1, 10],
			] as const)
				storage.sql.exec(
					"INSERT INTO revisions(path,rev,hash,size,kind,content,deleted,origin,at) VALUES (?, ?, 'hash', 4, 'text', 'text', 0, 'test', ?)",
					path,
					rev,
					at,
				);
			storage.sql.exec(
				"INSERT INTO changes(seq,op,path,rev,hash,origin,at) VALUES (1, 'put', 'a.md', 1, 'hash', 'test', 10)",
			);
			storage.sql.exec(
				"INSERT INTO export_pins(export_id,path,rev) VALUES ('export-1', 'a.md', 1)",
			);
			const stored = rows();
			storage.sql.exec("UPDATE meta SET value='23' WHERE key='schema_version'");
			expect(() => initializeVaultStorage(storage, fail, fail)).toThrow(
				/Unexpected vault index: (changes_at|export_pins_revision|revisions_at)/,
			);
			dropHistoryIndexes(storage);
			const old = catalog();
			const execute = storage.sql.exec.bind(storage.sql);
			const interrupt = vi
				.spyOn(storage.sql, "exec")
				.mockImplementation((statement, ...args) => {
					if (statement.includes("SET value = '24'"))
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
			).toEqual([{ value: "23" }]);
			initializeVaultStorage(storage, fail, fail);
			expect(metadata()).toEqual(before);
			expect(catalog()).toEqual(fresh);
			expect(rows()).toEqual(stored);
			// The new index holds the rows that existed before it, in the retention order.
			expect(
				storage.sql
					.exec(
						"SELECT path, rev FROM revisions INDEXED BY revisions_at WHERE at < 100 ORDER BY at, path, rev",
					)
					.toArray(),
			).toEqual([
				{ path: "a.md", rev: 1 },
				{ path: "a.md", rev: 2 },
				{ path: "b.md", rev: 1 },
			]);
		},
	);
});
