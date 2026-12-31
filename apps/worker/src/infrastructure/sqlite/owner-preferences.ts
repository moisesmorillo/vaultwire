import {
	DEFAULT_OWNER_PREFERENCES,
	type OwnerPreferences,
	OwnerPreferencesSchema,
	StoredOwnerPreferencesSchema,
} from "@vaultwire/protocol";
import type { OwnerPreferencesStore } from "@worker/application/owner-preferences";
import { vaultSchema } from "@worker/infrastructure/sqlite/schema-model";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";

/** Key of the `meta` row that holds the three preference values as one JSON object. */
export const OWNER_PREFERENCES_META_KEY = "owner_preferences_v1";

/**
 * Key of the `meta` row that holds the revision counter as decimal digits. The counter is apart
 * from the values, so a value that does not decode never moves the revision back. Each saved
 * change writes both rows in one transaction.
 */
export const OWNER_PREFERENCES_REVISION_META_KEY =
	"owner_preferences_revision_v1";

/** Fixed log text of a refused change. It holds no stored data. */
const UNREADABLE_REVISION_LOG = "owner preferences revision unreadable";

/** A stored counter: decimal digits without a sign, a space or a leading zero. */
const REVISION_PATTERN = /^(?:0|[1-9]\d{0,15})$/;

/** The stored text of the two rows. An absent row is `undefined`. */
interface StoredRows {
	/** JSON text of the values. */
	value: string | undefined;
	/** Decimal text of the revision counter. */
	revision: string | undefined;
}

/** The decoded state of the two rows. */
interface StoredState {
	/** Preferences that a read gives. */
	preferences: OwnerPreferences;
	/**
	 * `false` while the counter is unreadable: its row holds no valid counter, or its row is
	 * absent while a value row exists. A change must not run then.
	 */
	writable: boolean;
}

/** Decode the counter text. `null` for text that is not a safe whole number from 0. */
function decodeRevision(text: string): number | null {
	if (!REVISION_PATTERN.test(text)) return null;
	const revision = Number(text);
	return Number.isSafeInteger(revision) ? revision : null;
}

/**
 * Decode the value text. An absent row, text that is not JSON and a value that is not an object
 * give the three defaults, so bad data never fails a read.
 */
function decodeValues(
	value: string | undefined,
): Omit<OwnerPreferences, "revision"> {
	const { revision: _revision, ...defaults } = DEFAULT_OWNER_PREFERENCES;
	if (value === undefined) return defaults;
	try {
		const parsed = StoredOwnerPreferencesSchema.safeParse(JSON.parse(value));
		return parsed.success ? parsed.data : defaults;
	} catch {
		return defaults;
	}
}

/**
 * Decode the two rows. No row gives the defaults at revision 0. A valid counter gives its
 * revision with the decoded values, also when the value does not decode. An unreadable counter
 * gives the defaults at revision 0 and a state that refuses each change.
 */
function decode(rows: StoredRows): StoredState {
	if (rows.revision === undefined && rows.value === undefined)
		return { preferences: DEFAULT_OWNER_PREFERENCES, writable: true };
	const revision =
		rows.revision === undefined ? null : decodeRevision(rows.revision);
	if (revision === null)
		return { preferences: DEFAULT_OWNER_PREFERENCES, writable: false };
	return {
		preferences: { revision, ...decodeValues(rows.value) },
		writable: true,
	};
}

/** SQLite-backed owner preferences of one Vault, in two rows of the `meta` table. */
export class SqliteOwnerPreferencesStore implements OwnerPreferencesStore {
	private readonly db;

	/** Create a synchronous SQLite adapter over the selected Durable Object storage. */
	constructor(storage: DurableObjectStorage) {
		this.db = drizzle(storage, { schema: vaultSchema });
	}

	/**
	 * Read the stored preferences. A corrupt value gives the defaults at the stored revision. An
	 * unreadable counter gives the defaults at revision 0. It writes nothing and does not throw
	 * for bad data.
	 */
	read(): OwnerPreferences {
		return decode(readRows(this.db)).preferences;
	}

	/**
	 * Read the two rows and write the result of `change` in one native transaction, so the
	 * revision that `change` compares is the revision that the write replaces. `null` writes
	 * nothing.
	 *
	 * @throws If the counter is unreadable. It logs a fixed text first, `change` does not run and
	 * nothing is stored. Also if `change` gives a value outside `OwnerPreferencesSchema`.
	 */
	update(change: (current: OwnerPreferences) => OwnerPreferences | null): void {
		this.db.transaction((tx) => {
			const state = decode(readRows(tx));
			if (!state.writable) {
				console.warn(UNREADABLE_REVISION_LOG);
				throw new Error("The owner preferences revision is unreadable");
			}
			const next = change(state.preferences);
			if (next === null) return;
			const { revision, ...values } = OwnerPreferencesSchema.parse(next);
			for (const [key, text] of [
				[OWNER_PREFERENCES_META_KEY, JSON.stringify(values)],
				[OWNER_PREFERENCES_REVISION_META_KEY, String(revision)],
			] as const)
				tx.run(
					sql`INSERT INTO meta (key, value) VALUES (${key}, ${text}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
				);
		});
	}
}

/** Read the text of the two rows through a database or a transaction of it. */
function readRows(runner: {
	/** Run one read and give each row. */
	all<Row>(query: ReturnType<typeof sql>): Row[];
}): StoredRows {
	const rows = runner.all<{ key: string; value: string }>(
		sql`SELECT key, value FROM meta WHERE key IN (${OWNER_PREFERENCES_META_KEY}, ${OWNER_PREFERENCES_REVISION_META_KEY})`,
	);
	/** Text of one key, or `undefined` for an absent row. */
	const textOf = (key: string) => rows.find((row) => row.key === key)?.value;
	return {
		value: textOf(OWNER_PREFERENCES_META_KEY),
		revision: textOf(OWNER_PREFERENCES_REVISION_META_KEY),
	};
}
