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

/** Key of the single `meta` row that holds the owner preferences as one JSON value. */
export const OWNER_PREFERENCES_META_KEY = "owner_preferences_v1";

/**
 * Decode the stored text. An absent row, text that is not JSON and a value without a valid
 * revision give the defaults at revision 0, so bad data never fails a read.
 */
function decode(value: string | undefined): OwnerPreferences {
	if (value === undefined) return DEFAULT_OWNER_PREFERENCES;
	try {
		const parsed = StoredOwnerPreferencesSchema.safeParse(JSON.parse(value));
		return parsed.success ? parsed.data : DEFAULT_OWNER_PREFERENCES;
	} catch {
		return DEFAULT_OWNER_PREFERENCES;
	}
}

/** SQLite-backed owner preferences of one Vault, in the `meta` table. */
export class SqliteOwnerPreferencesStore implements OwnerPreferencesStore {
	private readonly db;

	/** Create a synchronous SQLite adapter over the selected Durable Object storage. */
	constructor(storage: DurableObjectStorage) {
		this.db = drizzle(storage, { schema: vaultSchema });
	}

	/** Read the stored value, or the defaults for an absent or corrupt value. It writes nothing. */
	read(): OwnerPreferences {
		return decode(
			this.db.all<{ value: string }>(
				sql`SELECT value FROM meta WHERE key = ${OWNER_PREFERENCES_META_KEY}`,
			)[0]?.value,
		);
	}

	/**
	 * Read the value and write the result of `change` in one native transaction, so the revision
	 * that `change` compares is the revision that the write replaces. `null` writes nothing.
	 *
	 * @throws If `change` gives a value outside `OwnerPreferencesSchema`. Nothing is stored then.
	 */
	update(change: (current: OwnerPreferences) => OwnerPreferences | null): void {
		this.db.transaction((tx) => {
			const next = change(
				decode(
					tx.all<{ value: string }>(
						sql`SELECT value FROM meta WHERE key = ${OWNER_PREFERENCES_META_KEY}`,
					)[0]?.value,
				),
			);
			if (next === null) return;
			const encoded = JSON.stringify(OwnerPreferencesSchema.parse(next));
			tx.run(
				sql`INSERT INTO meta (key, value) VALUES (${OWNER_PREFERENCES_META_KEY}, ${encoded}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
			);
		});
	}
}
