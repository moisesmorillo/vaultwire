/**
 * Remove every table that schemas 11 to 16 added (the memory tables and the transfer grants,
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
	dropMeasurementHistoryTable(storage);
}

/**
 * Drop the schema-24 history indexes from an initialized vault, so a test can form an exact
 * schema-23 or older fixture.
 */
export function dropHistoryIndexes(storage: DurableObjectStorage): void {
	storage.sql.exec("DROP INDEX IF EXISTS revisions_at");
	storage.sql.exec("DROP INDEX IF EXISTS changes_at");
	storage.sql.exec("DROP INDEX IF EXISTS export_pins_revision");
}

/**
 * Drop the schema-23 hourly measurement history table and the schema-24 history indexes from an
 * initialized vault, so a test can form an exact schema-22 or older fixture.
 */
export function dropMeasurementHistoryTable(
	storage: DurableObjectStorage,
): void {
	dropHistoryIndexes(storage);
	storage.sql.exec("DROP TABLE IF EXISTS measurement_hours");
}

/**
 * Drop the schema-20, schema-21 and schema-23 tables from an initialized vault, so a test can
 * form an exact schema-19 fixture.
 */
export function dropLocalVectorTable(storage: DurableObjectStorage): void {
	dropMeasurementHistoryTable(storage);
	storage.sql.exec("DROP TABLE IF EXISTS memory_import_items");
	storage.sql.exec("DROP TABLE IF EXISTS memory_local_vectors");
}

/**
 * Drop the schema-19 owner budget table and the later tables from an initialized vault,
 * so a test can form an exact schema-18 fixture.
 */
export function dropBudgetTable(storage: DurableObjectStorage): void {
	dropLocalVectorTable(storage);
	storage.sql.exec("DROP TABLE IF EXISTS memory_semantic_budget");
}

/**
 * Drop the schema-18 semantic use and external call tables (and with them their indexes) and
 * the later tables from an initialized vault. A test that forms an exact schema-16 fixture calls
 * it before it lowers the stored version.
 */
export function dropSemanticTables(storage: DurableObjectStorage): void {
	storage.sql.exec("DROP TABLE IF EXISTS memory_external_calls");
	storage.sql.exec("DROP TABLE IF EXISTS memory_semantic_use");
	dropBudgetTable(storage);
}

/**
 * Remove the schema-16 recall tables (`memory_recall_sessions` and `memory_recall_window`, and
 * with them their indexes) and the later tables from an initialized vault. A test that
 * forms an exact schema-15 or older fixture calls it before it lowers the stored version.
 */
export function dropRecallTables(storage: DurableObjectStorage): void {
	storage.sql.exec("DROP TABLE IF EXISTS memory_recall_sessions");
	storage.sql.exec("DROP TABLE IF EXISTS memory_recall_window");
	dropSemanticTables(storage);
}
