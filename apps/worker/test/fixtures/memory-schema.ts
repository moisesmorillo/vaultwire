/**
 * Remove every table that schemas 11 to 14 added (the memory tables and the transfer grants,
 * and with them their indexes) from an initialized vault, so a test can form an exact schema-10
 * or older upgrade fixture.
 */
export function dropTablesAfterSchema10(storage: DurableObjectStorage): void {
	const tables = storage.sql
		.exec<{ name: string }>(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'memory\\_%' ESCAPE '\\' OR name = 'transfer_grants')",
		)
		.toArray();
	for (const { name } of tables) storage.sql.exec(`DROP TABLE ${name}`);
}
