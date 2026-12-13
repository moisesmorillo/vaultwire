/**
 * Remove every schema-11 memory table (and with it its indexes) from an initialized vault, so a
 * test can form an exact older-schema upgrade fixture.
 */
export function dropMemoryTables(storage: DurableObjectStorage): void {
	const tables = storage.sql
		.exec<{ name: string }>(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'memory\\_%' ESCAPE '\\'",
		)
		.toArray();
	for (const { name } of tables) storage.sql.exec(`DROP TABLE ${name}`);
}
