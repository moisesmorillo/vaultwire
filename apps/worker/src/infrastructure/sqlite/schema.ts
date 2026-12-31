import { EpochSchema } from "@vaultwire/protocol";
import { MEMORY_RETIRED_PILOT_ROOT } from "@worker/application/memory-notes";
import { isBlobGcRunId } from "@worker/infrastructure/sqlite/blob-gc-id";
import { RELATIONAL_SCHEMA_STATEMENTS } from "@worker/infrastructure/sqlite/schema.generated";
import { meta, vaultSchema } from "@worker/infrastructure/sqlite/schema-model";
import { sql } from "drizzle-orm";
import {
	type DrizzleSqliteDODatabase,
	drizzle,
} from "drizzle-orm/durable-sqlite";

/**
 * Persisted schema version. Version 10 adds the nullable client kind to `client_generations`.
 * Version 11 adds the agent-memory tables (`memory_*`). Version 12 adds the owner memory
 * controls: owner state, grant kill switches, owner grants and deletion receipts. Version 13
 * adds the capture session counts (`memory_capture_sessions`). Version 14 adds the signed
 * attachment transfer grants (`transfer_grants`). Version 15 adds the nullable admission route
 * to `operation_admissions`. Version 16 adds the recall counts (`memory_recall_sessions` and
 * `memory_recall_window`). Version 17 adds the nullable folder-guide records to
 * `transfer_grants`. Version 18 adds the semantic budget use and the external call ledger
 * (`memory_semantic_use` and `memory_external_calls`). Version 19 adds the semantic budget that
 * the owner set (`memory_semantic_budget`). Version 20 adds the local vectors of current memory
 * records (`memory_local_vectors`). Version 21 adds unpublished imports (`memory_import_items`).
 * Version 22 retires the pilot projection without a DDL change. Version 23 adds the hourly
 * measurement history (`measurement_hours`). Version 24 adds the history indexes
 * (`revisions_at`, `changes_at`, `export_pins_revision`).
 */
export const SCHEMA_VERSION = 24;

/** Narrow FTS5 DDL unsupported by the relational model and kept at its engine-specific seam. */
const FTS_SCHEMA = `CREATE VIRTUAL TABLE files_fts USING fts5(
 path UNINDEXED, content, tokenize = 'trigram case_sensitive 0 remove_diacritics 1'
);`;

/**
 * Schema-10 column definition for the client kind derived at consent. `NULL` means unknown:
 * a mixed or unclassified registration, or a row written before schema 10.
 */
const CLIENT_KIND_COLUMN = `kind TEXT CHECK (kind IN ('device','agent','app'))`;

/** Schema-7 through schema-9 client table, frozen to validate older upgrade sources. */
const CLIENT_GENERATIONS_SCHEMA_7 = `CREATE TABLE client_generations (client_id TEXT PRIMARY KEY NOT NULL, owner_subject TEXT NOT NULL, generation INTEGER NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER);`;

/**
 * Current client table. SQLite stores `ALTER TABLE ... ADD COLUMN` by appending the column
 * definition to the original text, so this exact spelling equals an upgraded schema-9 catalog.
 */
const CLIENT_GENERATIONS_SCHEMA = `CREATE TABLE client_generations (client_id TEXT PRIMARY KEY NOT NULL, owner_subject TEXT NOT NULL, generation INTEGER NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER, ${CLIENT_KIND_COLUMN});`;

/** Owner registry tables other than `client_generations`; unchanged since schema 7. */
const OWNER_REGISTRY_TABLES = [
	`CREATE TABLE client_consents (consent_id TEXT PRIMARY KEY NOT NULL, client_id TEXT NOT NULL, owner_subject TEXT NOT NULL, generation INTEGER NOT NULL, created_at INTEGER NOT NULL);`,
	`CREATE TABLE client_grants (client_id TEXT NOT NULL, grant_id TEXT NOT NULL UNIQUE, owner_subject TEXT NOT NULL, generation INTEGER NOT NULL, consent_id TEXT NOT NULL, created_at INTEGER NOT NULL, cleanup_pending INTEGER NOT NULL, PRIMARY KEY(client_id, grant_id));`,
	`CREATE TABLE owner_csrf_states (state TEXT PRIMARY KEY NOT NULL, owner_subject TEXT NOT NULL, browser_id TEXT NOT NULL, expires_at INTEGER NOT NULL);`,
] as const;

/** Frozen schema-7 owner registry DDL. Schema 6 gains exactly these tables in one transaction. */
const OWNER_REGISTRY_SCHEMA_7 = [
	CLIENT_GENERATIONS_SCHEMA_7,
	...OWNER_REGISTRY_TABLES,
] as const;

/** Current owner registry DDL for fresh vaults and catalog validation. */
const OWNER_REGISTRY_SCHEMA = [
	CLIENT_GENERATIONS_SCHEMA,
	...OWNER_REGISTRY_TABLES,
] as const;

/**
 * The generated chain's statement that adds the admission route. The runtime never runs it: it
 * runs {@link ADMISSION_ROUTE_COLUMN} instead, which also carries the value check.
 */
const GENERATED_ROUTE_STATEMENT =
	"ALTER TABLE `operation_admissions` ADD `route` text;";

/**
 * The generated chain's statement that adds the grant guide records. The runtime never runs it:
 * it runs {@link GUIDE_RECORDS_COLUMN} instead, with the same column type.
 */
const GENERATED_GUIDE_RECORDS_STATEMENT =
	"ALTER TABLE `transfer_grants` ADD `guide_records` text;";

/** Generated `ALTER` statements that the runtime replaces with its own column definitions. */
const GENERATED_ALTER_STATEMENTS: readonly string[] = [
	GENERATED_ROUTE_STATEMENT,
	GENERATED_GUIDE_RECORDS_STATEMENT,
];

/**
 * Generated `CREATE` statements in chain order, without the two `ALTER` statements. Schemas 6
 * to 16 derive from these, so they keep the exact pre-15 `operation_admissions` DDL and the
 * exact pre-17 `transfer_grants` DDL.
 *
 * @throws At module load when the chain holds any other non-`CREATE` statement, so a new
 * migration cannot be dropped silently.
 */
const RELATIONAL_CREATE_STATEMENTS: readonly string[] = (() => {
	const statements = RELATIONAL_SCHEMA_STATEMENTS.filter(
		(statement) => !GENERATED_ALTER_STATEMENTS.includes(statement),
	);
	if (
		statements.length !==
			RELATIONAL_SCHEMA_STATEMENTS.length - GENERATED_ALTER_STATEMENTS.length ||
		statements.some((statement) => !/^CREATE\s/.test(statement))
	)
		throw new Error("Unexpected relational migration statement");
	return statements;
})();

/**
 * Schema-15 column definition of the admission route. `NULL` marks a legacy row from before
 * schema 15, with an unknown route.
 */
const ADMISSION_ROUTE_COLUMN = "route TEXT CHECK (route IN ('mcp','rest'))";

/** Frozen schema-6 through schema-14 admission ledger table, as generated. */
const OPERATION_ADMISSIONS_SCHEMA_14 = RELATIONAL_CREATE_STATEMENTS.find(
	(statement) => statement.startsWith("CREATE TABLE `operation_admissions`"),
);

/** Text in the frozen admission table after which SQLite places an added column. */
const ADMISSION_COLUMNS_END = "`state` text NOT NULL,\n\tCONSTRAINT";

/**
 * Current admission ledger table. SQLite stores `ALTER TABLE ... ADD COLUMN` by inserting the
 * column definition before the first table constraint, so this exact spelling equals an
 * upgraded schema-14 catalog.
 *
 * @throws At module load when the generated table no longer has the expected shape.
 */
const OPERATION_ADMISSIONS_SCHEMA = (() => {
	if (
		OPERATION_ADMISSIONS_SCHEMA_14 === undefined ||
		OPERATION_ADMISSIONS_SCHEMA_14.split(ADMISSION_COLUMNS_END).length !== 2
	)
		throw new Error("Unexpected admission ledger DDL");
	return OPERATION_ADMISSIONS_SCHEMA_14.replace(
		ADMISSION_COLUMNS_END,
		`\`state\` text NOT NULL, ${ADMISSION_ROUTE_COLUMN},\n\tCONSTRAINT`,
	);
})();

/**
 * Schema 24 creates only three indexes over existing tables: `revisions_at`, `changes_at` and
 * `export_pins_revision`. Retention and the feed floor read by them, so their work does not grow
 * with the database.
 */
const HISTORY_INDEX_SCHEMA = RELATIONAL_CREATE_STATEMENTS.filter(
	(statement) =>
		statement.startsWith("CREATE INDEX `revisions_at`") ||
		statement.startsWith("CREATE INDEX `changes_at`") ||
		statement.startsWith("CREATE INDEX `export_pins_revision`"),
);

/** Schema 23 creates only the hourly measurement history table. */
const MEASUREMENT_HISTORY_SCHEMA = RELATIONAL_CREATE_STATEMENTS.filter(
	(statement) => statement.startsWith("CREATE TABLE `measurement_hours`"),
);

/** Schema 21 creates only the staging table and its two indexes. */
const IMPORT_SCHEMA = RELATIONAL_CREATE_STATEMENTS.filter((statement) =>
	statement.includes("`memory_import_items`"),
);

/** Relational DDL introduced by schema 20 for the local vectors of current memory records. */
const LOCAL_VECTOR_SCHEMA = RELATIONAL_CREATE_STATEMENTS.filter((statement) =>
	statement.startsWith("CREATE TABLE `memory_local_vectors`"),
);

/** Relational DDL introduced by schema 19 for the semantic budget that the owner set. */
const BUDGET_SCHEMA = RELATIONAL_CREATE_STATEMENTS.filter((statement) =>
	statement.startsWith("CREATE TABLE `memory_semantic_budget`"),
);

/** Relational DDL introduced by schema 18 for the semantic budget use and external calls. */
const SEMANTIC_SCHEMA = RELATIONAL_CREATE_STATEMENTS.filter((statement) =>
	/^CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\s+[`"]?memory_(?:external_calls|semantic_use)/.test(
		statement,
	),
);

/**
 * Schema-16 relational DDL: every generated table and index except the schema-18 semantic
 * objects, budget, local vectors, import staging and measurement history, with the schema-15
 * admission table and the pre-17 transfer grant table. Schema 15 is this list without the recall
 * objects.
 */
const RELATIONAL_SCHEMA_16 = RELATIONAL_CREATE_STATEMENTS.filter(
	(statement) =>
		!SEMANTIC_SCHEMA.includes(statement) &&
		!BUDGET_SCHEMA.includes(statement) &&
		!LOCAL_VECTOR_SCHEMA.includes(statement) &&
		!IMPORT_SCHEMA.includes(statement) &&
		!MEASUREMENT_HISTORY_SCHEMA.includes(statement) &&
		!HISTORY_INDEX_SCHEMA.includes(statement),
).map((statement) =>
	statement === OPERATION_ADMISSIONS_SCHEMA_14
		? OPERATION_ADMISSIONS_SCHEMA
		: statement,
);

/**
 * Schema-17 column definition of the folder-guide records of a transfer grant. `NULL` marks a
 * download grant or a legacy upload grant from before schema 17.
 */
const GUIDE_RECORDS_COLUMN = "guide_records TEXT";

/** Frozen schema-14 through schema-16 transfer grant table, as generated. */
const TRANSFER_GRANTS_SCHEMA_16 = RELATIONAL_CREATE_STATEMENTS.find(
	(statement) => statement.startsWith("CREATE TABLE `transfer_grants`"),
);

/** Text in the frozen transfer grant table after which SQLite places an added column. */
const GRANT_COLUMNS_END = "`used_at` integer,\n\tCONSTRAINT";

/**
 * Current transfer grant table. SQLite stores `ALTER TABLE ... ADD COLUMN` by inserting the
 * column definition before the first table constraint, so this exact spelling equals an
 * upgraded schema-16 catalog.
 *
 * @throws At module load when the generated table no longer has the expected shape.
 */
const TRANSFER_GRANTS_SCHEMA = (() => {
	if (
		TRANSFER_GRANTS_SCHEMA_16 === undefined ||
		TRANSFER_GRANTS_SCHEMA_16.split(GRANT_COLUMNS_END).length !== 2
	)
		throw new Error("Unexpected transfer grant DDL");
	return TRANSFER_GRANTS_SCHEMA_16.replace(
		GRANT_COLUMNS_END,
		`\`used_at\` integer, ${GUIDE_RECORDS_COLUMN},\n\tCONSTRAINT`,
	);
})();

/** Schema-17 relational DDL: the schema-16 DDL with the schema-17 transfer grant table. */
const RELATIONAL_SCHEMA_17 = RELATIONAL_SCHEMA_16.map((statement) =>
	statement === TRANSFER_GRANTS_SCHEMA_16 ? TRANSFER_GRANTS_SCHEMA : statement,
);

/** Schema-18 relational DDL: the schema-17 DDL and the semantic use and call objects. */
const RELATIONAL_SCHEMA_18 = [...RELATIONAL_SCHEMA_17, ...SEMANTIC_SCHEMA];

/** Schema-19 relational DDL: the schema-18 DDL and the owner budget table. */
const RELATIONAL_SCHEMA_19 = [...RELATIONAL_SCHEMA_18, ...BUDGET_SCHEMA];

/** Schema 20 adds the local vector table. */
const RELATIONAL_SCHEMA_20 = [...RELATIONAL_SCHEMA_19, ...LOCAL_VECTOR_SCHEMA];

/** Schema 21 adds the unpublished staging rows. Schema 22 has the same DDL. */
const RELATIONAL_SCHEMA_21 = [...RELATIONAL_SCHEMA_20, ...IMPORT_SCHEMA];

/** Schema 23 adds the hourly measurement history. */
const RELATIONAL_SCHEMA_23 = [
	...RELATIONAL_SCHEMA_21,
	...MEASUREMENT_HISTORY_SCHEMA,
];

/** Current relational DDL includes the history indexes. */
const RELATIONAL_SCHEMA = [...RELATIONAL_SCHEMA_23, ...HISTORY_INDEX_SCHEMA];

/** Relational DDL introduced only by schema 8. */
const PACKED_EXPORT_SCHEMA = RELATIONAL_CREATE_STATEMENTS.filter((statement) =>
	/^CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\s+[`"]?packed_export/.test(
		statement,
	),
);

/** Relational DDL introduced by schema 9 for durable blob-GC marks. */
const BLOB_GC_SCHEMA = RELATIONAL_CREATE_STATEMENTS.filter((statement) =>
	/^CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\s+[`"]?blob_gc/.test(statement),
);

/** Relational DDL introduced by schema 12 for owner memory controls. */
const OWNER_MEMORY_SCHEMA = RELATIONAL_CREATE_STATEMENTS.filter((statement) =>
	/^CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\s+[`"]?memory_(?:owner_state|grant_controls|owner_grants|deletion_receipts)/.test(
		statement,
	),
);

/** Relational DDL introduced by schema 13 for capture session counts. */
const CAPTURE_SESSION_SCHEMA = RELATIONAL_CREATE_STATEMENTS.filter(
	(statement) =>
		/^CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\s+[`"]?memory_capture_sessions/.test(
			statement,
		),
);

/** Relational DDL introduced by schema 14 for signed attachment transfer grants. */
const TRANSFER_GRANT_SCHEMA = RELATIONAL_CREATE_STATEMENTS.filter((statement) =>
	/^CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\s+[`"]?transfer_grants/.test(
		statement,
	),
);

/** Relational DDL introduced by schema 16 for recall counts. */
const RECALL_SCHEMA = RELATIONAL_CREATE_STATEMENTS.filter((statement) =>
	/^CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\s+[`"]?memory_recall_/.test(
		statement,
	),
);

/**
 * Relational DDL introduced by schema 11 for agent memory: every `memory_*` table and index
 * except the schema-12 owner memory objects, the schema-13 capture session objects, the
 * schema-16 recall objects, the schema-18 semantic objects, the schema-19 budget table and the
 * schema-20 local vector table. It also excludes schema-21 import staging.
 */
const MEMORY_SCHEMA = RELATIONAL_CREATE_STATEMENTS.filter(
	(statement) =>
		/^CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\s+[`"]?memory_/.test(statement) &&
		!OWNER_MEMORY_SCHEMA.includes(statement) &&
		!CAPTURE_SESSION_SCHEMA.includes(statement) &&
		!RECALL_SCHEMA.includes(statement) &&
		!SEMANTIC_SCHEMA.includes(statement) &&
		!BUDGET_SCHEMA.includes(statement) &&
		!LOCAL_VECTOR_SCHEMA.includes(statement) &&
		!IMPORT_SCHEMA.includes(statement) &&
		!MEASUREMENT_HISTORY_SCHEMA.includes(statement) &&
		!HISTORY_INDEX_SCHEMA.includes(statement),
);

/**
 * Relational DDL of schemas 9 and 10: every relational object except the memory objects and
 * the schema-14 transfer grants.
 */
const RELATIONAL_SCHEMA_10 = RELATIONAL_CREATE_STATEMENTS.filter(
	(statement) =>
		!MEMORY_SCHEMA.includes(statement) &&
		!OWNER_MEMORY_SCHEMA.includes(statement) &&
		!CAPTURE_SESSION_SCHEMA.includes(statement) &&
		!TRANSFER_GRANT_SCHEMA.includes(statement) &&
		!RECALL_SCHEMA.includes(statement) &&
		!SEMANTIC_SCHEMA.includes(statement) &&
		!BUDGET_SCHEMA.includes(statement) &&
		!LOCAL_VECTOR_SCHEMA.includes(statement) &&
		!IMPORT_SCHEMA.includes(statement) &&
		!MEASUREMENT_HISTORY_SCHEMA.includes(statement) &&
		!HISTORY_INDEX_SCHEMA.includes(statement),
);

/** Schema-7 DDL excludes the later packed-export, blob-GC, and memory objects. */
const RELATIONAL_SCHEMA_7 = RELATIONAL_SCHEMA_10.filter(
	(statement) =>
		!PACKED_EXPORT_SCHEMA.includes(statement) &&
		!BLOB_GC_SCHEMA.includes(statement),
);

/** Frozen schema-7 bootstrap DDL, including F2 owner tables. */
const SCHEMA_7 = [
	...RELATIONAL_SCHEMA_7,
	FTS_SCHEMA,
	...OWNER_REGISTRY_SCHEMA_7,
].join("\n");

/** Exact schema-8 catalog before the additive blob-GC table. */
const SCHEMA_8 = [
	...RELATIONAL_SCHEMA_7,
	...PACKED_EXPORT_SCHEMA,
	FTS_SCHEMA,
	...OWNER_REGISTRY_SCHEMA_7,
].join("\n");

/**
 * Exact schema-9 catalog before the client kind column. It excludes the schema-11 memory
 * objects. The next relational migration must also exclude its new objects from
 * `RELATIONAL_SCHEMA_10`, as `RELATIONAL_SCHEMA_7` excludes the packed-export and blob-GC objects.
 */
const SCHEMA_9 = [
	...RELATIONAL_SCHEMA_10,
	FTS_SCHEMA,
	...OWNER_REGISTRY_SCHEMA_7,
].join("\n");

/** Exact schema-10 catalog before the memory tables. */
const SCHEMA_10 = [
	...RELATIONAL_SCHEMA_10,
	FTS_SCHEMA,
	...OWNER_REGISTRY_SCHEMA,
].join("\n");

/** Exact schema-11 catalog before the owner memory controls. */
const SCHEMA_11 = [
	...RELATIONAL_SCHEMA_10,
	...MEMORY_SCHEMA,
	FTS_SCHEMA,
	...OWNER_REGISTRY_SCHEMA,
].join("\n");

/** Exact schema-12 catalog before the capture session counts. */
const SCHEMA_12 = [
	...RELATIONAL_SCHEMA_10,
	...MEMORY_SCHEMA,
	...OWNER_MEMORY_SCHEMA,
	FTS_SCHEMA,
	...OWNER_REGISTRY_SCHEMA,
].join("\n");

/** Exact schema-13 catalog before the transfer grants. */
const SCHEMA_13 = [
	...RELATIONAL_SCHEMA_10,
	...MEMORY_SCHEMA,
	...OWNER_MEMORY_SCHEMA,
	...CAPTURE_SESSION_SCHEMA,
	FTS_SCHEMA,
	...OWNER_REGISTRY_SCHEMA,
].join("\n");

/** Exact schema-14 catalog before the admission route column. */
const SCHEMA_14 = [
	...RELATIONAL_CREATE_STATEMENTS.filter(
		(statement) =>
			!RECALL_SCHEMA.includes(statement) &&
			!SEMANTIC_SCHEMA.includes(statement) &&
			!BUDGET_SCHEMA.includes(statement) &&
			!LOCAL_VECTOR_SCHEMA.includes(statement) &&
			!IMPORT_SCHEMA.includes(statement) &&
			!MEASUREMENT_HISTORY_SCHEMA.includes(statement) &&
			!HISTORY_INDEX_SCHEMA.includes(statement),
	),
	FTS_SCHEMA,
	...OWNER_REGISTRY_SCHEMA,
].join("\n");

/** Exact schema-15 catalog before the recall tables. */
const SCHEMA_15 = [
	...RELATIONAL_SCHEMA_16.filter(
		(statement) => !RECALL_SCHEMA.includes(statement),
	),
	FTS_SCHEMA,
	...OWNER_REGISTRY_SCHEMA,
].join("\n");

/** Exact schema-16 catalog before the transfer grant guide records. */
const SCHEMA_16 = [
	...RELATIONAL_SCHEMA_16,
	FTS_SCHEMA,
	...OWNER_REGISTRY_SCHEMA,
].join("\n");

/** Exact schema-17 catalog before the semantic budget use and external call tables. */
const SCHEMA_17 = [
	...RELATIONAL_SCHEMA_17,
	FTS_SCHEMA,
	...OWNER_REGISTRY_SCHEMA,
].join("\n");

/** Exact schema-18 catalog before the owner budget table. */
const SCHEMA_18 = [
	...RELATIONAL_SCHEMA_18,
	FTS_SCHEMA,
	...OWNER_REGISTRY_SCHEMA,
].join("\n");

/** Exact schema-19 catalog before the local vector table. */
const SCHEMA_19 = [
	...RELATIONAL_SCHEMA_19,
	FTS_SCHEMA,
	...OWNER_REGISTRY_SCHEMA,
].join("\n");

/** Exact schema-20 catalog before import staging. */
const SCHEMA_20 = [
	...RELATIONAL_SCHEMA_20,
	FTS_SCHEMA,
	...OWNER_REGISTRY_SCHEMA,
].join("\n");

/** Frozen schema-6 DDL used only to validate an exact supported upgrade source. */
const SCHEMA_6 = [...RELATIONAL_SCHEMA_7, FTS_SCHEMA].join("\n");

/** Schema 21 includes the staging table and its indexes. */
const SCHEMA_21 = [
	...RELATIONAL_SCHEMA_21,
	FTS_SCHEMA,
	...OWNER_REGISTRY_SCHEMA,
].join("\n");

/** Schema 22 changes only the data under the retired memory root. */
const SCHEMA_22 = SCHEMA_21;

/** Schema 23 includes the hourly measurement history table. */
const SCHEMA_23 = [
	...RELATIONAL_SCHEMA_23,
	FTS_SCHEMA,
	...OWNER_REGISTRY_SCHEMA,
].join("\n");

/** Schema 24 includes the history indexes. */
const SCHEMA_24 = [
	...RELATIONAL_SCHEMA,
	FTS_SCHEMA,
	...OWNER_REGISTRY_SCHEMA,
].join("\n");

/** Bootstrap DDL for new vaults. */
export const SCHEMA = SCHEMA_24;

/** Platform catalog table used to persist native Durable Object alarm state. */
const ALARM_METADATA_TABLE = "_cf_METADATA";

/**
 * Local-only table that Miniflare's Durable Object wrapper creates to remember the instance name.
 * Only this exact name with this exact stored DDL is treated as platform-owned; any other table,
 * including a lookalike name or definition, still fails the startup check. Production storage never
 * contains it.
 */
const MINIFLARE_NAME_TABLE = {
	name: "__miniflare_do_name",
	sql: "CREATE TABLE __miniflare_do_name (id INTEGER PRIMARY KEY, name TEXT)",
} as const;

/** True for platform-owned catalog rows: SQLite internals, alarm metadata, and the exact Miniflare name table. */
function isPlatformCatalogObject({ type, name, sql }: CatalogObject): boolean {
	if (name.startsWith("sqlite_")) return true;
	if (type !== "table") return false;
	if (name === ALARM_METADATA_TABLE) return true;
	return (
		name === MINIFLARE_NAME_TABLE.name &&
		sql !== null &&
		normalizeSchemaSql(sql) === MINIFLARE_NAME_TABLE.sql
	);
}

/** SQLite catalog kinds used by this module's private frozen-DDL compatibility check. */
type SchemaObjectKind = "table" | "index";

/** Native synchronous transaction argument for this module's Drizzle schema. */
type VaultTransaction = Parameters<
	Parameters<DrizzleSqliteDODatabase<typeof vaultSchema>["transaction"]>[0]
>[0];

/** One private `sqlite_master` row used to inspect catalog objects. */
type CatalogObject = { type: string; name: string; sql: string | null };

/** Associates one statement from {@link SCHEMA} with its catalog name, kind, and SQL. */
interface FrozenSchemaObject {
	name: string;
	kind: SchemaObjectKind;
	sql: string;
}

/**
 * Trims outer whitespace, removes a terminal semicolon, and collapses whitespace,
 * including inside quoted literals.
 * This is sufficient only for the current frozen DDL (including tokenizer argument separators);
 * it is not a general SQL-equivalence normalizer.
 */
function normalizeSchemaSql(sql: string): string {
	return sql.trim().replace(/;\s*$/, "").replace(/\s+/g, " ");
}

/** Generates a canonical 128-bit epoch, resampling at most eight invalid entropy samples.
 * @param fillRandom - Fills and returns a 16-byte buffer; other lengths fail, while invalid epochs retry.
 * @returns A lowercase 32-character epoch accepted by the published `EpochSchema`.
 * @throws When the entropy source returns an invalid-length buffer or all eight samples are invalid.
 */
export function generateEpoch(
	fillRandom: (bytes: Uint8Array) => Uint8Array,
): string {
	for (let attempt = 0; attempt < 8; attempt += 1) {
		const bytes = fillRandom(new Uint8Array(16));
		if (bytes.length !== 16)
			throw new Error("Entropy source returned an invalid byte count");
		const epoch = Array.from(bytes, (byte) =>
			byte.toString(16).padStart(2, "0"),
		).join("");
		if (EpochSchema.safeParse(epoch).success) return epoch;
	}
	throw new Error("Unable to generate a canonical vault epoch");
}

/**
 * Accepts only the canonical decimal spelling of a safe integer; counters pass true to
 * require nonnegative values, while creation timestamps pass false to retain signed values.
 */
function isCanonicalSafeInteger(value: string, nonNegative: boolean): boolean {
	const parsed = Number(value);
	return (
		Number.isSafeInteger(parsed) &&
		String(parsed) === value &&
		(!nonNegative || parsed >= 0)
	);
}

/**
 * Creates a fresh schema-24 vault, upgrades exact schema-6 through schema-23 stores, or validates schema 24.
 * Older and unsupported stores fail without repair, replacement, or epoch changes.
 * All DDL and initial metadata writes run synchronously in one Durable SQLite transaction.
 * @param storage - The native storage belonging to this vault Durable Object.
 * @param createEpoch - Called only during fresh initialization; an invalid result aborts the transaction.
 * @param now - Called only during fresh initialization; returns the creation timestamp in milliseconds.
 * @throws If storage is partial, unknown, incompatible, unsupported, or its bootstrap inputs are invalid.
 */
export function initializeVaultStorage(
	storage: DurableObjectStorage,
	createEpoch: () => string,
	now: () => number,
): void {
	storage.sql.exec("PRAGMA foreign_keys = ON");
	const foreignKeys = storage.sql
		.exec<{ foreign_keys: number }>("PRAGMA foreign_keys")
		.toArray()[0]?.foreign_keys;
	if (foreignKeys !== 1)
		throw new Error("SQLite foreign-key enforcement is unavailable");

	const db = drizzle(storage, { schema: vaultSchema });
	db.transaction((tx) => {
		const catalogObjects = tx.all<CatalogObject>(
			"SELECT type, name, sql FROM sqlite_master",
		);
		const applicationObjects = catalogObjects.filter(
			(object) => !isPlatformCatalogObject(object),
		);
		if (applicationObjects.length === 0) {
			createFreshVault(tx, createEpoch, now);
			return;
		}

		const actualObjects = new Map(
			catalogObjects.map((object) => [object.name, object]),
		);
		const tableKinds = new Map(
			tx
				.all<{ name: string; type: string }>("PRAGMA table_list")
				.map(({ name, type }) => [name, type]),
		);
		rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA);
		if (!actualObjects.has("meta"))
			throw new Error("Missing vault metadata table");
		const version = readSchemaVersion(tx);
		if (version === "6") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_6);
			readAndValidateMetadata(tx, "6");
			validateExpectedObjects(actualObjects, SCHEMA_6);
			upgradeSchema6(tx);
			validateCurrentSchema(tx, SCHEMA_7, "7");
			upgradeSchema7(tx);
			validateCurrentSchema(tx, SCHEMA_8, "8");
			upgradeSchema8(tx);
			validateCurrentSchema(tx, SCHEMA_9, "9");
			upgradeSchema9(tx);
			validateCurrentSchema(tx, SCHEMA_10, "10");
			upgradeSchema10(tx);
			validateCurrentSchema(tx, SCHEMA_11, "11");
			upgradeSchema11(tx);
			validateCurrentSchema(tx, SCHEMA_12, "12");
			upgradeSchema12(tx);
			validateCurrentSchema(tx, SCHEMA_13, "13");
			upgradeSchema13(tx);
			validateCurrentSchema(tx, SCHEMA_14, "14");
			upgradeSchema14(tx);
			validateCurrentSchema(tx, SCHEMA_15, "15");
			upgradeSchema15(tx);
			validateCurrentSchema(tx, SCHEMA_16, "16");
			upgradeSchema16(tx);
			validateCurrentSchema(tx, SCHEMA_17, "17");
			upgradeSchema17(tx);
			validateCurrentSchema(tx, SCHEMA_18, "18");
			upgradeSchema18(tx);
			validateCurrentSchema(tx, SCHEMA_19, "19");
			upgradeSchema19(tx);
			validateCurrentSchema(tx, SCHEMA_20, "20");
			upgradeSchema20(tx);
			validateCurrentSchema(tx, SCHEMA_21, "21");
			upgradeSchema21(tx, now);
			validateCurrentSchema(tx, SCHEMA_22, "22");
			upgradeSchema22(tx);
			validateCurrentSchema(tx, SCHEMA_23, "23");
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		if (version === "7") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_7);
			readAndValidateMetadata(tx, "7");
			validateExpectedObjects(actualObjects, SCHEMA_7);
			upgradeSchema7(tx);
			validateCurrentSchema(tx, SCHEMA_8, "8");
			upgradeSchema8(tx);
			validateCurrentSchema(tx, SCHEMA_9, "9");
			upgradeSchema9(tx);
			validateCurrentSchema(tx, SCHEMA_10, "10");
			upgradeSchema10(tx);
			validateCurrentSchema(tx, SCHEMA_11, "11");
			upgradeSchema11(tx);
			validateCurrentSchema(tx, SCHEMA_12, "12");
			upgradeSchema12(tx);
			validateCurrentSchema(tx, SCHEMA_13, "13");
			upgradeSchema13(tx);
			validateCurrentSchema(tx, SCHEMA_14, "14");
			upgradeSchema14(tx);
			validateCurrentSchema(tx, SCHEMA_15, "15");
			upgradeSchema15(tx);
			validateCurrentSchema(tx, SCHEMA_16, "16");
			upgradeSchema16(tx);
			validateCurrentSchema(tx, SCHEMA_17, "17");
			upgradeSchema17(tx);
			validateCurrentSchema(tx, SCHEMA_18, "18");
			upgradeSchema18(tx);
			validateCurrentSchema(tx, SCHEMA_19, "19");
			upgradeSchema19(tx);
			validateCurrentSchema(tx, SCHEMA_20, "20");
			upgradeSchema20(tx);
			validateCurrentSchema(tx, SCHEMA_21, "21");
			upgradeSchema21(tx, now);
			validateCurrentSchema(tx, SCHEMA_22, "22");
			upgradeSchema22(tx);
			validateCurrentSchema(tx, SCHEMA_23, "23");
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		if (version === "8") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_8);
			readAndValidateMetadata(tx, "8");
			validateExpectedObjects(actualObjects, SCHEMA_8);
			upgradeSchema8(tx);
			validateCurrentSchema(tx, SCHEMA_9, "9");
			upgradeSchema9(tx);
			validateCurrentSchema(tx, SCHEMA_10, "10");
			upgradeSchema10(tx);
			validateCurrentSchema(tx, SCHEMA_11, "11");
			upgradeSchema11(tx);
			validateCurrentSchema(tx, SCHEMA_12, "12");
			upgradeSchema12(tx);
			validateCurrentSchema(tx, SCHEMA_13, "13");
			upgradeSchema13(tx);
			validateCurrentSchema(tx, SCHEMA_14, "14");
			upgradeSchema14(tx);
			validateCurrentSchema(tx, SCHEMA_15, "15");
			upgradeSchema15(tx);
			validateCurrentSchema(tx, SCHEMA_16, "16");
			upgradeSchema16(tx);
			validateCurrentSchema(tx, SCHEMA_17, "17");
			upgradeSchema17(tx);
			validateCurrentSchema(tx, SCHEMA_18, "18");
			upgradeSchema18(tx);
			validateCurrentSchema(tx, SCHEMA_19, "19");
			upgradeSchema19(tx);
			validateCurrentSchema(tx, SCHEMA_20, "20");
			upgradeSchema20(tx);
			validateCurrentSchema(tx, SCHEMA_21, "21");
			upgradeSchema21(tx, now);
			validateCurrentSchema(tx, SCHEMA_22, "22");
			upgradeSchema22(tx);
			validateCurrentSchema(tx, SCHEMA_23, "23");
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		if (version === "9") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_9);
			readAndValidateMetadata(tx, "9");
			validateExpectedObjects(actualObjects, SCHEMA_9);
			upgradeSchema9(tx);
			validateCurrentSchema(tx, SCHEMA_10, "10");
			upgradeSchema10(tx);
			validateCurrentSchema(tx, SCHEMA_11, "11");
			upgradeSchema11(tx);
			validateCurrentSchema(tx, SCHEMA_12, "12");
			upgradeSchema12(tx);
			validateCurrentSchema(tx, SCHEMA_13, "13");
			upgradeSchema13(tx);
			validateCurrentSchema(tx, SCHEMA_14, "14");
			upgradeSchema14(tx);
			validateCurrentSchema(tx, SCHEMA_15, "15");
			upgradeSchema15(tx);
			validateCurrentSchema(tx, SCHEMA_16, "16");
			upgradeSchema16(tx);
			validateCurrentSchema(tx, SCHEMA_17, "17");
			upgradeSchema17(tx);
			validateCurrentSchema(tx, SCHEMA_18, "18");
			upgradeSchema18(tx);
			validateCurrentSchema(tx, SCHEMA_19, "19");
			upgradeSchema19(tx);
			validateCurrentSchema(tx, SCHEMA_20, "20");
			upgradeSchema20(tx);
			validateCurrentSchema(tx, SCHEMA_21, "21");
			upgradeSchema21(tx, now);
			validateCurrentSchema(tx, SCHEMA_22, "22");
			upgradeSchema22(tx);
			validateCurrentSchema(tx, SCHEMA_23, "23");
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		if (version === "10") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_10);
			readAndValidateMetadata(tx, "10");
			validateExpectedObjects(actualObjects, SCHEMA_10);
			upgradeSchema10(tx);
			validateCurrentSchema(tx, SCHEMA_11, "11");
			upgradeSchema11(tx);
			validateCurrentSchema(tx, SCHEMA_12, "12");
			upgradeSchema12(tx);
			validateCurrentSchema(tx, SCHEMA_13, "13");
			upgradeSchema13(tx);
			validateCurrentSchema(tx, SCHEMA_14, "14");
			upgradeSchema14(tx);
			validateCurrentSchema(tx, SCHEMA_15, "15");
			upgradeSchema15(tx);
			validateCurrentSchema(tx, SCHEMA_16, "16");
			upgradeSchema16(tx);
			validateCurrentSchema(tx, SCHEMA_17, "17");
			upgradeSchema17(tx);
			validateCurrentSchema(tx, SCHEMA_18, "18");
			upgradeSchema18(tx);
			validateCurrentSchema(tx, SCHEMA_19, "19");
			upgradeSchema19(tx);
			validateCurrentSchema(tx, SCHEMA_20, "20");
			upgradeSchema20(tx);
			validateCurrentSchema(tx, SCHEMA_21, "21");
			upgradeSchema21(tx, now);
			validateCurrentSchema(tx, SCHEMA_22, "22");
			upgradeSchema22(tx);
			validateCurrentSchema(tx, SCHEMA_23, "23");
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		if (version === "11") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_11);
			readAndValidateMetadata(tx, "11");
			validateExpectedObjects(actualObjects, SCHEMA_11);
			upgradeSchema11(tx);
			validateCurrentSchema(tx, SCHEMA_12, "12");
			upgradeSchema12(tx);
			validateCurrentSchema(tx, SCHEMA_13, "13");
			upgradeSchema13(tx);
			validateCurrentSchema(tx, SCHEMA_14, "14");
			upgradeSchema14(tx);
			validateCurrentSchema(tx, SCHEMA_15, "15");
			upgradeSchema15(tx);
			validateCurrentSchema(tx, SCHEMA_16, "16");
			upgradeSchema16(tx);
			validateCurrentSchema(tx, SCHEMA_17, "17");
			upgradeSchema17(tx);
			validateCurrentSchema(tx, SCHEMA_18, "18");
			upgradeSchema18(tx);
			validateCurrentSchema(tx, SCHEMA_19, "19");
			upgradeSchema19(tx);
			validateCurrentSchema(tx, SCHEMA_20, "20");
			upgradeSchema20(tx);
			validateCurrentSchema(tx, SCHEMA_21, "21");
			upgradeSchema21(tx, now);
			validateCurrentSchema(tx, SCHEMA_22, "22");
			upgradeSchema22(tx);
			validateCurrentSchema(tx, SCHEMA_23, "23");
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		if (version === "12") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_12);
			readAndValidateMetadata(tx, "12");
			validateExpectedObjects(actualObjects, SCHEMA_12);
			upgradeSchema12(tx);
			validateCurrentSchema(tx, SCHEMA_13, "13");
			upgradeSchema13(tx);
			validateCurrentSchema(tx, SCHEMA_14, "14");
			upgradeSchema14(tx);
			validateCurrentSchema(tx, SCHEMA_15, "15");
			upgradeSchema15(tx);
			validateCurrentSchema(tx, SCHEMA_16, "16");
			upgradeSchema16(tx);
			validateCurrentSchema(tx, SCHEMA_17, "17");
			upgradeSchema17(tx);
			validateCurrentSchema(tx, SCHEMA_18, "18");
			upgradeSchema18(tx);
			validateCurrentSchema(tx, SCHEMA_19, "19");
			upgradeSchema19(tx);
			validateCurrentSchema(tx, SCHEMA_20, "20");
			upgradeSchema20(tx);
			validateCurrentSchema(tx, SCHEMA_21, "21");
			upgradeSchema21(tx, now);
			validateCurrentSchema(tx, SCHEMA_22, "22");
			upgradeSchema22(tx);
			validateCurrentSchema(tx, SCHEMA_23, "23");
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		if (version === "13") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_13);
			readAndValidateMetadata(tx, "13");
			validateExpectedObjects(actualObjects, SCHEMA_13);
			upgradeSchema13(tx);
			validateCurrentSchema(tx, SCHEMA_14, "14");
			upgradeSchema14(tx);
			validateCurrentSchema(tx, SCHEMA_15, "15");
			upgradeSchema15(tx);
			validateCurrentSchema(tx, SCHEMA_16, "16");
			upgradeSchema16(tx);
			validateCurrentSchema(tx, SCHEMA_17, "17");
			upgradeSchema17(tx);
			validateCurrentSchema(tx, SCHEMA_18, "18");
			upgradeSchema18(tx);
			validateCurrentSchema(tx, SCHEMA_19, "19");
			upgradeSchema19(tx);
			validateCurrentSchema(tx, SCHEMA_20, "20");
			upgradeSchema20(tx);
			validateCurrentSchema(tx, SCHEMA_21, "21");
			upgradeSchema21(tx, now);
			validateCurrentSchema(tx, SCHEMA_22, "22");
			upgradeSchema22(tx);
			validateCurrentSchema(tx, SCHEMA_23, "23");
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		if (version === "14") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_14);
			readAndValidateMetadata(tx, "14");
			validateExpectedObjects(actualObjects, SCHEMA_14);
			upgradeSchema14(tx);
			validateCurrentSchema(tx, SCHEMA_15, "15");
			upgradeSchema15(tx);
			validateCurrentSchema(tx, SCHEMA_16, "16");
			upgradeSchema16(tx);
			validateCurrentSchema(tx, SCHEMA_17, "17");
			upgradeSchema17(tx);
			validateCurrentSchema(tx, SCHEMA_18, "18");
			upgradeSchema18(tx);
			validateCurrentSchema(tx, SCHEMA_19, "19");
			upgradeSchema19(tx);
			validateCurrentSchema(tx, SCHEMA_20, "20");
			upgradeSchema20(tx);
			validateCurrentSchema(tx, SCHEMA_21, "21");
			upgradeSchema21(tx, now);
			validateCurrentSchema(tx, SCHEMA_22, "22");
			upgradeSchema22(tx);
			validateCurrentSchema(tx, SCHEMA_23, "23");
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		if (version === "15") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_15);
			readAndValidateMetadata(tx, "15");
			validateExpectedObjects(actualObjects, SCHEMA_15);
			upgradeSchema15(tx);
			validateCurrentSchema(tx, SCHEMA_16, "16");
			upgradeSchema16(tx);
			validateCurrentSchema(tx, SCHEMA_17, "17");
			upgradeSchema17(tx);
			validateCurrentSchema(tx, SCHEMA_18, "18");
			upgradeSchema18(tx);
			validateCurrentSchema(tx, SCHEMA_19, "19");
			upgradeSchema19(tx);
			validateCurrentSchema(tx, SCHEMA_20, "20");
			upgradeSchema20(tx);
			validateCurrentSchema(tx, SCHEMA_21, "21");
			upgradeSchema21(tx, now);
			validateCurrentSchema(tx, SCHEMA_22, "22");
			upgradeSchema22(tx);
			validateCurrentSchema(tx, SCHEMA_23, "23");
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		if (version === "16") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_16);
			readAndValidateMetadata(tx, "16");
			validateExpectedObjects(actualObjects, SCHEMA_16);
			upgradeSchema16(tx);
			validateCurrentSchema(tx, SCHEMA_17, "17");
			upgradeSchema17(tx);
			validateCurrentSchema(tx, SCHEMA_18, "18");
			upgradeSchema18(tx);
			validateCurrentSchema(tx, SCHEMA_19, "19");
			upgradeSchema19(tx);
			validateCurrentSchema(tx, SCHEMA_20, "20");
			upgradeSchema20(tx);
			validateCurrentSchema(tx, SCHEMA_21, "21");
			upgradeSchema21(tx, now);
			validateCurrentSchema(tx, SCHEMA_22, "22");
			upgradeSchema22(tx);
			validateCurrentSchema(tx, SCHEMA_23, "23");
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		if (version === "17") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_17);
			readAndValidateMetadata(tx, "17");
			validateExpectedObjects(actualObjects, SCHEMA_17);
			upgradeSchema17(tx);
			validateCurrentSchema(tx, SCHEMA_18, "18");
			upgradeSchema18(tx);
			validateCurrentSchema(tx, SCHEMA_19, "19");
			upgradeSchema19(tx);
			validateCurrentSchema(tx, SCHEMA_20, "20");
			upgradeSchema20(tx);
			validateCurrentSchema(tx, SCHEMA_21, "21");
			upgradeSchema21(tx, now);
			validateCurrentSchema(tx, SCHEMA_22, "22");
			upgradeSchema22(tx);
			validateCurrentSchema(tx, SCHEMA_23, "23");
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		if (version === "18") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_18);
			readAndValidateMetadata(tx, "18");
			validateExpectedObjects(actualObjects, SCHEMA_18);
			upgradeSchema18(tx);
			validateCurrentSchema(tx, SCHEMA_19, "19");
			upgradeSchema19(tx);
			validateCurrentSchema(tx, SCHEMA_20, "20");
			upgradeSchema20(tx);
			validateCurrentSchema(tx, SCHEMA_21, "21");
			upgradeSchema21(tx, now);
			validateCurrentSchema(tx, SCHEMA_22, "22");
			upgradeSchema22(tx);
			validateCurrentSchema(tx, SCHEMA_23, "23");
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		if (version === "19") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_19);
			readAndValidateMetadata(tx, "19");
			validateExpectedObjects(actualObjects, SCHEMA_19);
			upgradeSchema19(tx);
			validateCurrentSchema(tx, SCHEMA_20, "20");
			upgradeSchema20(tx);
			validateCurrentSchema(tx, SCHEMA_21, "21");
			upgradeSchema21(tx, now);
			validateCurrentSchema(tx, SCHEMA_22, "22");
			upgradeSchema22(tx);
			validateCurrentSchema(tx, SCHEMA_23, "23");
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		if (version === "20") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_20);
			readAndValidateMetadata(tx, "20");
			validateExpectedObjects(actualObjects, SCHEMA_20);
			upgradeSchema20(tx);
			validateCurrentSchema(tx, SCHEMA_21, "21");
			upgradeSchema21(tx, now);
			validateCurrentSchema(tx, SCHEMA_22, "22");
			upgradeSchema22(tx);
			validateCurrentSchema(tx, SCHEMA_23, "23");
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		if (version === "21") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_21);
			readAndValidateMetadata(tx, "21");
			validateExpectedObjects(actualObjects, SCHEMA_21);
			upgradeSchema21(tx, now);
			validateCurrentSchema(tx, SCHEMA_22, "22");
			upgradeSchema22(tx);
			validateCurrentSchema(tx, SCHEMA_23, "23");
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		if (version === "22") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_22);
			readAndValidateMetadata(tx, "22");
			validateExpectedObjects(actualObjects, SCHEMA_22);
			upgradeSchema22(tx);
			validateCurrentSchema(tx, SCHEMA_23, "23");
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		if (version === "23") {
			rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA_23);
			readAndValidateMetadata(tx, "23");
			validateExpectedObjects(actualObjects, SCHEMA_23);
			upgradeSchema23(tx);
			validateCurrentSchema(tx, SCHEMA, String(SCHEMA_VERSION));
			return;
		}
		rejectUnexpectedCatalogObjects(catalogObjects, tableKinds, SCHEMA);
		readAndValidateMetadata(tx, String(SCHEMA_VERSION));
		validateExpectedObjects(actualObjects, SCHEMA);
	});
}

/**
 * Create the schema and canonical metadata in the caller's active transaction.
 * The caller owns commit and rollback.
 *
 * @param tx - Active transaction for all schema and metadata writes.
 * @param createEpoch - Runs after schema DDL. Its result must pass epoch validation.
 * @param now - Runs after epoch validation. Its result must be a safe integer timestamp.
 *
 * @throws If SQL or a factory fails, or a factory result is invalid.
 */
function createFreshVault(
	tx: VaultTransaction,
	createEpoch: () => string,
	now: () => number,
): void {
	for (const statement of RELATIONAL_SCHEMA) tx.run(sql.raw(statement));
	tx.run(sql.raw(FTS_SCHEMA));
	for (const statement of OWNER_REGISTRY_SCHEMA) tx.run(sql.raw(statement));
	const epoch = createEpoch();
	if (!EpochSchema.safeParse(epoch).success)
		throw new Error("Invalid vault epoch");
	const createdAt = now();
	if (!Number.isSafeInteger(createdAt))
		throw new Error("Invalid vault creation time");
	tx.insert(meta)
		.values([
			{ key: "schema_version", value: String(SCHEMA_VERSION) },
			{ key: "blob_gc_generation", value: "0" },
			{ key: "blob_gc_run_id", value: "" },
			{ key: "blob_gc_phase", value: "idle" },
			{ key: "blob_gc_cursor", value: "" },
			{ key: "blob_gc_delete_owner", value: "" },
			{ key: "blob_gc_delete_state", value: "" },
			{ key: "blob_gc_failure", value: "" },
			{ key: "epoch", value: epoch },
			{ key: "head_seq", value: "0" },
			{ key: "created_at", value: String(createdAt) },
			{ key: "live_file_count", value: "0" },
			{ key: "history_revisions_bytes", value: "0" },
			{ key: "history_receipts_bytes", value: "0" },
			{ key: "history_changes_bytes", value: "0" },
			{ key: "history_pressure_bytes", value: "0" },
			{ key: "history_reduced", value: "0" },
			{ key: "retention_category", value: "changes" },
			{ key: "retention_pruned_feed_seq", value: "0" },
		])
		.run();
}

/**
 * Reject unexpected catalog rows while allowing reserved names and native shadow tables.
 * Reserved objects can have non-null DDL. Shadow exceptions need native PRAGMA classification.
 *
 * @param catalogObjects - Complete rows from the initial `sqlite_master` query.
 * @param tableKinds - Complete name-to-kind map from `PRAGMA table_list`.
 *
 * @throws If a row is not expected, reserved, or classified as a shadow table.
 */
function rejectUnexpectedCatalogObjects(
	catalogObjects: CatalogObject[],
	tableKinds: Map<string, string>,
	schema = SCHEMA,
): void {
	const expectedNames = new Set(schemaObjects(schema).map(({ name }) => name));
	for (const actual of catalogObjects) {
		if (expectedNames.has(actual.name)) continue;
		if (isPlatformCatalogObject(actual)) continue;
		if (actual.type === "table" && tableKinds.get(actual.name) === "shadow")
			continue;
		throw new Error(`Unexpected vault ${actual.type}: ${actual.name}`);
	}
}

/**
 * Read canonical ORM metadata rows and validate version, identity, counters, and time.
 * This helper only reads metadata. It never writes or replaces vault identity.
 *
 * @param tx - Active transaction used to select rows from the canonical metadata table.
 *
 * @throws If metadata lacks a field, uses an unsupported version, or contains malformed or invalid values.
 */
function readSchemaVersion(tx: VaultTransaction): string {
	const row = tx
		.select()
		.from(meta)
		.all()
		.find(({ key }) => key === "schema_version");
	if (!row || typeof row.value !== "string")
		throw new Error("Missing vault schema version");
	return row.value;
}

/** Upgrade one exact schema-6 store without changing its epoch or existing rows. */
function upgradeSchema6(tx: VaultTransaction): void {
	for (const statement of OWNER_REGISTRY_SCHEMA_7) tx.run(sql.raw(statement));
	tx.run(sql`UPDATE meta SET value = '7' WHERE key = 'schema_version'`);
}

/** Upgrade one exact schema-7 store with packed-export tables and no identity changes. */
function upgradeSchema7(tx: VaultTransaction): void {
	for (const statement of PACKED_EXPORT_SCHEMA) tx.run(sql.raw(statement));
	tx.run(sql`UPDATE meta SET value = '8' WHERE key = 'schema_version'`);
}

/** Add blob-GC marks and their generation fence to one exact schema-8 vault. */
function upgradeSchema8(tx: VaultTransaction): void {
	for (const statement of BLOB_GC_SCHEMA) tx.run(sql.raw(statement));
	tx.insert(meta)
		.values([
			{ key: "blob_gc_generation", value: "0" },
			{ key: "blob_gc_run_id", value: "" },
			{ key: "blob_gc_phase", value: "idle" },
			{ key: "blob_gc_cursor", value: "" },
			{ key: "blob_gc_delete_owner", value: "" },
			{ key: "blob_gc_delete_state", value: "" },
			{ key: "blob_gc_failure", value: "" },
		])
		.run();
	tx.run(sql`UPDATE meta SET value = '9' WHERE key = 'schema_version'`);
}

/**
 * Add the nullable client kind to one exact schema-9 vault. Existing rows read `NULL`
 * (unknown) until their next consent; no row, epoch, or other metadata changes.
 */
function upgradeSchema9(tx: VaultTransaction): void {
	tx.run(
		sql.raw(`ALTER TABLE client_generations ADD COLUMN ${CLIENT_KIND_COLUMN}`),
	);
	tx.run(sql`UPDATE meta SET value = '10' WHERE key = 'schema_version'`);
}

/**
 * Add the agent-memory tables and indexes to one exact schema-10 vault. All tables start empty.
 * No existing row, epoch, or metadata value other than the version changes. A Worker built
 * before schema 11 rejects the upgraded store, so recovery after deployment is roll-forward only.
 */
function upgradeSchema10(tx: VaultTransaction): void {
	for (const statement of MEMORY_SCHEMA) tx.run(sql.raw(statement));
	tx.run(sql`UPDATE meta SET value = '11' WHERE key = 'schema_version'`);
}

/**
 * Upgrade one exact schema-11 store to schema 12: add the owner memory tables and change no
 * existing table or row. The caller's transaction rolls back every table on failure.
 */
function upgradeSchema11(tx: VaultTransaction): void {
	for (const statement of OWNER_MEMORY_SCHEMA) tx.run(sql.raw(statement));
	tx.run(sql`UPDATE meta SET value = '12' WHERE key = 'schema_version'`);
}

/**
 * Add the schema-13 capture session table and index to an exact schema-12 store, in the
 * caller's transaction. No existing row changes. A Worker built before schema 13 rejects the
 * upgraded store, so recovery rolls forward.
 */
function upgradeSchema12(tx: VaultTransaction): void {
	for (const statement of CAPTURE_SESSION_SCHEMA) tx.run(sql.raw(statement));
	tx.run(sql`UPDATE meta SET value = '13' WHERE key = 'schema_version'`);
}

/**
 * Add the schema-14 transfer grant table and its indexes to an exact schema-13 store, in the
 * caller's transaction. No existing row changes. A Worker built before schema 14 rejects the
 * upgraded store, so recovery rolls forward.
 */
function upgradeSchema13(tx: VaultTransaction): void {
	for (const statement of TRANSFER_GRANT_SCHEMA) tx.run(sql.raw(statement));
	tx.run(sql`UPDATE meta SET value = '14' WHERE key = 'schema_version'`);
}

/**
 * Upgrade one exact schema-14 store to schema 15: add the nullable admission route. Existing
 * admission rows read `NULL` (legacy, unknown route); no row, epoch, or other metadata changes.
 * A Worker built before schema 15 rejects the upgraded store, so recovery after deployment is
 * roll-forward only.
 */
function upgradeSchema14(tx: VaultTransaction): void {
	tx.run(
		sql.raw(
			`ALTER TABLE operation_admissions ADD COLUMN ${ADMISSION_ROUTE_COLUMN}`,
		),
	);
	tx.run(sql`UPDATE meta SET value = '15' WHERE key = 'schema_version'`);
}

/**
 * Upgrade one exact schema-15 store to schema 16: add the recall count tables and their
 * indexes. No row, epoch, or other metadata changes. A Worker built before schema 16 rejects the
 * upgraded store, so recovery after deployment is roll-forward only.
 */
function upgradeSchema15(tx: VaultTransaction): void {
	for (const statement of RECALL_SCHEMA) tx.run(sql.raw(statement));
	tx.run(sql`UPDATE meta SET value = '16' WHERE key = 'schema_version'`);
}

/**
 * Upgrade one exact schema-16 store to schema 17: add the nullable folder-guide records of a
 * transfer grant. Existing grant rows read `NULL`. An upload grant with `NULL` reads as an empty
 * record set, so it publishes only under an empty guide chain. No row, epoch, or other metadata
 * changes. A Worker built before schema 17 rejects the upgraded store, so recovery after
 * deployment is roll-forward only.
 */
function upgradeSchema16(tx: VaultTransaction): void {
	tx.run(
		sql.raw(`ALTER TABLE transfer_grants ADD COLUMN ${GUIDE_RECORDS_COLUMN}`),
	);
	tx.run(sql`UPDATE meta SET value = '17' WHERE key = 'schema_version'`);
}

/**
 * Upgrade schema 17 to 18: create the semantic budget use and external call tables with their
 * indexes and set the version. It changes no existing table or row. A Worker built for schema 17
 * rejects the upgraded store, so recovery after deployment is roll-forward only.
 */
function upgradeSchema17(tx: VaultTransaction): void {
	for (const statement of SEMANTIC_SCHEMA) tx.run(sql.raw(statement));
	tx.run(sql`UPDATE meta SET value = '18' WHERE key = 'schema_version'`);
}

/**
 * Upgrade schema 18 to 19: create the owner budget table and copy the budget that the owner
 * set. An older store cannot tell a zero that the owner saved from the zero of a row that only
 * counts owner changes. So a zero budget is copied only when semantic use exists, because that
 * use proves an earlier budget above zero. Every other zero counts as never set and gets the
 * default. No existing row changes. A Worker built for schema 18 rejects the upgraded store, so
 * recovery after deployment is roll-forward only.
 */
function upgradeSchema18(tx: VaultTransaction): void {
	for (const statement of BUDGET_SCHEMA) tx.run(sql.raw(statement));
	tx.run(
		sql`INSERT INTO memory_semantic_budget (singleton, daily_recalls, monthly_recalls, updated_at)
			SELECT singleton, daily_recalls, monthly_recalls, updated_at FROM memory_owner_state
			WHERE monthly_recalls > 0 OR EXISTS (SELECT 1 FROM memory_semantic_use)`,
	);
	tx.run(sql`UPDATE meta SET value = '19' WHERE key = 'schema_version'`);
}

/**
 * Upgrade schema 19 to 20: create the empty local vector table and set the version. It changes
 * no existing table or row. The table gets no rows for older records, because the index already
 * serves their vectors. A Worker built for schema 19 rejects the upgraded store, so recovery
 * after deployment is roll-forward only.
 */
function upgradeSchema19(tx: VaultTransaction): void {
	for (const statement of LOCAL_VECTOR_SCHEMA) tx.run(sql.raw(statement));
	tx.run(sql`UPDATE meta SET value = '20' WHERE key = 'schema_version'`);
}

/** Add the empty staging table and indexes. Older Workers reject version 21, so recovery is roll-forward only. */
function upgradeSchema20(tx: VaultTransaction): void {
	for (const statement of IMPORT_SCHEMA) tx.run(sql.raw(statement));
	tx.run(sql`UPDATE meta SET value = '21' WHERE key = 'schema_version'`);
}

/**
 * Retire pilot notes in the version transaction. Preserve vault files and enrollment state.
 * Keep the ledger until both vector keys and issue subjects resolve. Recovery is roll-forward only.
 */
function upgradeSchema21(tx: VaultTransaction, now: () => number): void {
	const start = MEMORY_RETIRED_PILOT_ROOT;
	const end = `${start.slice(0, -1)}0`;
	const paths = sql`path >= ${start} AND path < ${end}`;
	const memories = sql`(scope, memory_id) IN (SELECT scope, memory_id FROM memory_ledger WHERE ${paths})`;
	if (tx.all(sql`SELECT 1 FROM memory_ledger WHERE ${paths} LIMIT 1`).length) {
		tx.run(sql`UPDATE memory_vector_state SET desired = 'absent',
			obligation_generation = obligation_generation + 1, reconcile_state = 'open', updated_at = ${now()}
			WHERE desired = 'present' AND ${memories}`);
		tx.run(sql`DELETE FROM memory_local_vectors WHERE ${memories}`);
		tx.run(sql`DELETE FROM memory_registry WHERE ${memories}`);
	}
	tx.run(sql`DELETE FROM memory_issues WHERE (subject >= ${start} AND subject < ${end})
		OR subject IN (SELECT memory_id FROM memory_ledger WHERE ${paths})`);
	tx.run(sql`DELETE FROM memory_ledger WHERE ${paths}`);
	tx.run(sql`DELETE FROM memory_archive WHERE ${paths}`);
	tx.run(sql`DELETE FROM memory_conflicts WHERE ${paths}`);
	tx.run(sql`DELETE FROM meta WHERE key = 'memory_projection'`);
	tx.run(sql`UPDATE meta SET value = '22' WHERE key = 'schema_version'`);
}

/**
 * Add the empty hourly measurement history table. The daily aggregate in `meta` stays as it is.
 * Older Workers reject version 23, so recovery is roll-forward only.
 */
function upgradeSchema22(tx: VaultTransaction): void {
	for (const statement of MEASUREMENT_HISTORY_SCHEMA)
		tx.run(sql.raw(statement));
	tx.run(sql`UPDATE meta SET value = '23' WHERE key = 'schema_version'`);
}

/**
 * Add the three history indexes. SQLite builds each index with one read of its table inside the
 * version transaction, so the work grows with the stored history. A database that this upgrade
 * meets was written under the earlier 2 GB limit, which bounds that read. `revisions_at` reads
 * the whole `revisions` table with its text. Older Workers reject version 24, so recovery is
 * roll-forward only.
 */
function upgradeSchema23(tx: VaultTransaction): void {
	for (const statement of HISTORY_INDEX_SCHEMA) tx.run(sql.raw(statement));
	tx.run(sql`UPDATE meta SET value = '24' WHERE key = 'schema_version'`);
}

/** Validate catalog objects and metadata after one atomic version upgrade. */
function validateCurrentSchema(
	tx: VaultTransaction,
	schema: string,
	version: string,
): void {
	readAndValidateMetadata(tx, version);
	const actualObjects = new Map(
		tx
			.all<CatalogObject>("SELECT type, name, sql FROM sqlite_master")
			.map((object) => [object.name, object]),
	);
	validateExpectedObjects(actualObjects, schema);
}

/** Parse controlled frozen DDL to compare exact catalog names, kinds, and definitions. */
function schemaObjects(schema: string): FrozenSchemaObject[] {
	return schema
		.split(";")
		.map((statement) => statement.trim())
		.filter(Boolean)
		.map((sql) => {
			const header =
				/^CREATE\s+(?:UNIQUE\s+|VIRTUAL\s+)?(TABLE|INDEX)\s+[`"]?([A-Za-z_][A-Za-z_0-9]*)\b[`"]?/i.exec(
					sql,
				);
			const [, kind, name] = header ?? [];
			if (!kind || !name)
				throw new Error("Invalid frozen vault schema statement");
			return {
				name,
				kind: kind.toLowerCase() as SchemaObjectKind,
				sql: normalizeSchemaSql(sql),
			};
		});
}

/** Validate identity, schema version, counters, and history consistency without repairing metadata. */
function readAndValidateMetadata(tx: VaultTransaction, version: string): void {
	const metadata = new Map<string, string>();
	for (const row of tx.select().from(meta).all()) {
		if (typeof row.key !== "string" || typeof row.value !== "string")
			throw new Error("Malformed vault metadata row");
		metadata.set(row.key, row.value);
	}
	if (metadata.get("schema_version") !== version)
		throw new Error("Unsupported vault schema version");
	for (const key of [
		"epoch",
		"head_seq",
		"created_at",
		"live_file_count",
		"history_revisions_bytes",
		"history_receipts_bytes",
		"history_changes_bytes",
		"history_pressure_bytes",
		"history_reduced",
		"retention_category",
		"retention_pruned_feed_seq",
	]) {
		if (typeof metadata.get(key) !== "string")
			throw new Error(`Missing vault metadata: ${key}`);
	}
	if (!EpochSchema.safeParse(metadata.get("epoch")).success)
		throw new Error("Invalid vault epoch");
	if (
		!isCanonicalSafeInteger(metadata.get("head_seq") ?? "", true) ||
		!isCanonicalSafeInteger(metadata.get("live_file_count") ?? "", true) ||
		!isCanonicalSafeInteger(
			metadata.get("history_revisions_bytes") ?? "",
			true,
		) ||
		!isCanonicalSafeInteger(
			metadata.get("history_receipts_bytes") ?? "",
			true,
		) ||
		!isCanonicalSafeInteger(
			metadata.get("history_changes_bytes") ?? "",
			true,
		) ||
		!isCanonicalSafeInteger(
			metadata.get("history_pressure_bytes") ?? "",
			true,
		) ||
		!isCanonicalSafeInteger(metadata.get("history_reduced") ?? "", true) ||
		!isCanonicalSafeInteger(
			metadata.get("retention_pruned_feed_seq") ?? "",
			true,
		)
	)
		throw new Error("Invalid numeric vault metadata");
	const revisionBytes = Number(metadata.get("history_revisions_bytes"));
	const receiptBytes = Number(metadata.get("history_receipts_bytes"));
	const changeBytes = Number(metadata.get("history_changes_bytes"));
	const historyBytes = Number(metadata.get("history_pressure_bytes"));
	const historyReduced = Number(metadata.get("history_reduced"));
	const headSequence = Number(metadata.get("head_seq"));
	const prunedFeedSequence = Number(metadata.get("retention_pruned_feed_seq"));
	const retentionCategory = metadata.get("retention_category");
	if (
		revisionBytes + receiptBytes + changeBytes !== historyBytes ||
		!Number.isSafeInteger(historyBytes) ||
		(historyReduced !== 0 && historyReduced !== 1) ||
		!Number.isSafeInteger(headSequence + 1) ||
		prunedFeedSequence > headSequence + 1 ||
		![
			"changes",
			"receipts",
			"ordinary_revisions",
			"pressure_revisions",
		].includes(retentionCategory ?? "")
	)
		throw new Error("Invalid logical history metadata");
	if (!isCanonicalSafeInteger(metadata.get("created_at") ?? "", false))
		throw new Error("Invalid vault creation time");
	if (Number(version) >= 9) validateBlobGcMetadata(metadata);
}

/** Validate GC phase, cursor, and delete ownership/outcome without repairing persisted state. */
function validateBlobGcMetadata(metadata: ReadonlyMap<string, string>): void {
	const generation = metadata.get("blob_gc_generation");
	const phase = metadata.get("blob_gc_phase");
	const cursor = metadata.get("blob_gc_cursor");
	const runId = metadata.get("blob_gc_run_id");
	const deleteOwner = metadata.get("blob_gc_delete_owner");
	const deleteState = metadata.get("blob_gc_delete_state");
	const failure = metadata.get("blob_gc_failure");
	if (
		!isCanonicalSafeInteger(generation ?? "", true) ||
		(phase !== "idle" && phase !== "marking" && phase !== "deleting") ||
		(phase === "idle" ? runId !== "" : !isBlobGcRunId(runId ?? "")) ||
		cursor === undefined ||
		new TextEncoder().encode(cursor).byteLength > 16_000 ||
		(deleteOwner === ""
			? deleteState !== ""
			: phase !== "deleting" ||
				deleteOwner === undefined ||
				!isBlobGcRunId(deleteOwner) ||
				(deleteState !== "active" && deleteState !== "unknown")) ||
		(failure !== "" && failure !== "blob_gc_unavailable") ||
		(phase !== "marking" && cursor !== "")
	)
		throw new Error("Invalid blob-GC metadata");
}

/**
 * Find expected catalog objects and compare their kinds and controlled-DDL definitions.
 * Normalization handles whitespace and a terminal semicolon. This helper does not write catalog state.
 *
 * @param actualObjects - Catalog rows indexed by object name.
 *
 * @throws If an object is missing or its kind or normalized definition differs.
 */
function validateExpectedObjects(
	actualObjects: Map<string, CatalogObject>,
	schema = SCHEMA,
): void {
	for (const expected of schemaObjects(schema)) {
		const actual = actualObjects.get(expected.name);
		if (!actual)
			throw new Error(`Missing vault ${expected.kind}: ${expected.name}`);
		if (
			actual.type !== expected.kind ||
			actual.sql === null ||
			normalizeSchemaSql(actual.sql) !== expected.sql
		)
			throw new Error(`Incompatible vault ${expected.kind}: ${expected.name}`);
	}
}
