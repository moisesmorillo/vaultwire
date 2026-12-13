/** One numbered relational migration, ordered by its four-digit filename prefix. */
export interface RelationalMigration {
	name: string;
	sql: string;
}

/** Split sequential migration files into the exact DDL statements used for bootstrap. */
export function mergeRelationalMigrations(
	migrations: readonly RelationalMigration[],
): string[] {
	const statements: string[] = [];
	for (const [index, migration] of migrations.entries()) {
		const expectedPrefix = String(index).padStart(4, "0");
		if (
			!migration.name.startsWith(`${expectedPrefix}_`) ||
			!migration.name.endsWith(".sql")
		)
			throw new Error("Expected sequential relational migration files");
		for (const statement of migration.sql
			.split("--> statement-breakpoint")
			.map((item) => item.trim())
			.filter(Boolean))
			statements.push(statement);
	}
	if (migrations.length === 0 || statements.length === 0)
		throw new Error("Generated vault DDL contains no statements");
	return statements;
}

/**
 * Map relational objects to normalized catalog SQL by object name. A `CREATE` statement defines
 * an object. An `ALTER TABLE ... ADD` statement folds its column into the earlier table
 * definition, before any table constraint, so the result equals the `CREATE` statement that
 * Drizzle Kit generates for the final model after whitespace normalization.
 *
 * @throws If a statement is neither form, an object repeats, or an added column names an
 * unknown table.
 */
export function relationalSchemaDefinitions(
	migrations: readonly RelationalMigration[],
): Map<string, string> {
	const definitions = new Map<string, string>();
	for (const statement of mergeRelationalMigrations(migrations)) {
		const normalized = statement
			.trim()
			.replace(/;\s*$/, "")
			.replace(/\s+/g, " ");
		const added =
			/^ALTER\s+TABLE\s+[`"]?([A-Za-z_][A-Za-z_0-9]*)[`"]?\s+ADD\s+(?:COLUMN\s+)?(.+)$/i.exec(
				normalized,
			);
		if (added?.[1] && added[2]) {
			const table = definitions.get(added[1]);
			if (table === undefined)
				throw new Error(`Unknown relational table: ${added[1]}`);
			definitions.set(added[1], foldAddedColumn(table, added[2]));
			continue;
		}
		const header =
			/^CREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX)\s+[`"]?([A-Za-z_][A-Za-z_0-9]*)\b[`"]?/i.exec(
				statement,
			);
		const name = header?.[2];
		if (!name) throw new Error("Invalid relational migration statement");
		if (definitions.has(name))
			throw new Error(`Duplicate relational schema object: ${name}`);
		definitions.set(name, normalized);
	}
	return definitions;
}

/** Table constraint keywords that end the column list of a `CREATE TABLE` statement. */
const TABLE_CONSTRAINT =
	/^\s*(?:CONSTRAINT|PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK)\b/i;

/**
 * Insert one column definition after the last column of a normalized `CREATE TABLE` statement:
 * before the first top-level table constraint, or before the closing parenthesis.
 *
 * @param table - Whitespace-normalized `CREATE TABLE` statement from the controlled chain.
 * @param column - Whitespace-normalized column definition of the `ADD` clause.
 * @throws If the statement has no balanced column list.
 */
function foldAddedColumn(table: string, column: string): string {
	let depth = 0;
	for (let index = 0; index < table.length; index += 1) {
		const character = table[index];
		if (character === "(") depth += 1;
		else if (character === ")") {
			depth -= 1;
			if (depth === 0) {
				const end = table.slice(0, index).trimEnd().length;
				return `${table.slice(0, end)}, ${column}${table.slice(end)}`;
			}
		} else if (
			character === "," &&
			depth === 1 &&
			TABLE_CONSTRAINT.test(table.slice(index + 1))
		)
			return `${table.slice(0, index)}, ${column}${table.slice(index)}`;
	}
	throw new Error("Invalid relational table definition");
}
