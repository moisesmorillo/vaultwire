/**
 * Remove every memory table of schemas 11, 12 and 13 (and with it its indexes) from an initialized
 * vault, so a test can form an exact schema-10 or older upgrade fixture.
 */
export function dropMemoryTables(storage: DurableObjectStorage): void {
	const tables = storage.sql
		.exec<{ name: string }>(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'memory\\_%' ESCAPE '\\'",
		)
		.toArray();
	for (const { name } of tables) storage.sql.exec(`DROP TABLE ${name}`);
}
