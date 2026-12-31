import { env, runInDurableObject } from "cloudflare:test";
import { DEFAULT_OWNER_PREFERENCES } from "@vaultwire/protocol";
import {
	OWNER_PREFERENCES_META_KEY,
	SqliteOwnerPreferencesStore,
} from "@worker/infrastructure/sqlite/owner-preferences";
import { describe, expect, it } from "vitest";

/** Synthetic owner subject of the Vault under test. */
const OWNER = "synthetic-owner";

/** One valid change at revision 0. */
const CHANGE = {
	owner_subject: OWNER,
	revision: 0,
	theme: "rose-pine-dawn",
	language: "es",
	time_zone: "America/Bogota",
} as const;

/** Read the stored JSON text of the preferences, or `null` when the key is absent. */
function storedText(storage: DurableObjectStorage): string | null {
	const rows = storage.sql
		.exec<{ value: string }>(
			"SELECT value FROM meta WHERE key = ?",
			OWNER_PREFERENCES_META_KEY,
		)
		.toArray();
	return rows[0]?.value ?? null;
}

/** Replace the stored text of the preferences with `value`. */
function storeText(storage: DurableObjectStorage, value: string): void {
	storage.sql.exec(
		"INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
		OWNER_PREFERENCES_META_KEY,
		value,
	);
}

describe("native Vault owner preferences", () => {
	it("reads the defaults at revision 0 and stores nothing for a read", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
			expect(
				await instance.readOwnerPreferences({ owner_subject: OWNER }),
			).toEqual(DEFAULT_OWNER_PREFERENCES);
			expect(storedText(state.storage)).toBeNull();
		});
	});

	it("stores one JSON value and gives it to the next read", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
			const saved = {
				revision: 1,
				theme: "rose-pine-dawn",
				language: "es",
				time_zone: "America/Bogota",
			};
			expect(await instance.writeOwnerPreferences(CHANGE)).toEqual({
				status: "saved",
				preferences: saved,
			});
			expect(JSON.parse(storedText(state.storage) ?? "null")).toEqual(saved);
			expect(
				await instance.readOwnerPreferences({ owner_subject: OWNER }),
			).toEqual(saved);
			// A new adapter on the same storage reads the same durable value.
			expect(new SqliteOwnerPreferencesStore(state.storage).read()).toEqual(
				saved,
			);
		});
	});

	it("refuses a stale revision and an unknown time zone without a write", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
			await instance.writeOwnerPreferences(CHANGE);
			const before = storedText(state.storage);
			const stale = await instance.writeOwnerPreferences({
				...CHANGE,
				theme: "nox",
			});
			expect(stale).toEqual({
				status: "stale",
				preferences: {
					revision: 1,
					theme: "rose-pine-dawn",
					language: "es",
					time_zone: "America/Bogota",
				},
			});
			expect(
				await instance.writeOwnerPreferences({
					...CHANGE,
					revision: 1,
					time_zone: "Europe/Atlantis",
				}),
			).toEqual({ status: "invalid_time_zone" });
			expect(storedText(state.storage)).toBe(before);
		});
	});

	it("gives null to another subject before a read or a write", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
			expect(
				await instance.readOwnerPreferences({ owner_subject: "other" }),
			).toBeNull();
			expect(
				await instance.writeOwnerPreferences({
					...CHANGE,
					owner_subject: "other",
				}),
			).toBeNull();
			expect(storedText(state.storage)).toBeNull();
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: undefined });
			expect(
				await instance.readOwnerPreferences({ owner_subject: OWNER }),
			).toBeNull();
			expect(await instance.writeOwnerPreferences(CHANGE)).toBeNull();
			expect(storedText(state.storage)).toBeNull();
		});
	});

	it("throws for a malformed Vault request and stores nothing", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
			for (const input of [
				{ ...CHANGE, theme: "solarized" },
				{ ...CHANGE, language: "fr" },
				{ ...CHANGE, density: "compact" },
				{ owner_subject: OWNER, revision: 0, theme: "nox", language: "en" },
			])
				await expect(instance.writeOwnerPreferences(input)).rejects.toThrow();
			expect(storedText(state.storage)).toBeNull();
		});
	});

	it("reads a corrupt stored value as the defaults and never throws", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
			await instance.readOwnerPreferences({ owner_subject: OWNER });
			for (const corrupt of [
				"",
				"{",
				"null",
				"[]",
				'"text"',
				"{}",
				'{"revision":-1,"theme":"nox","language":"en","time_zone":null}',
				'{"revision":"7","theme":"nox","language":"en","time_zone":null}',
			]) {
				storeText(state.storage, corrupt);
				expect(
					await instance.readOwnerPreferences({ owner_subject: OWNER }),
					corrupt,
				).toEqual(DEFAULT_OWNER_PREFERENCES);
				// The read repairs nothing: the stored text stays.
				expect(storedText(state.storage)).toBe(corrupt);
			}
		});
	});

	it("keeps the revision and the valid members of a value with one bad member", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
			await instance.readOwnerPreferences({ owner_subject: OWNER });
			storeText(
				state.storage,
				'{"revision":4,"theme":"retired","language":"es","time_zone":"Europe/Atlantis","extra":1}',
			);
			expect(
				await instance.readOwnerPreferences({ owner_subject: OWNER }),
			).toEqual({ revision: 4, theme: null, language: "es", time_zone: null });
			// The next change must name revision 4, and it replaces the whole value.
			expect(
				(await instance.writeOwnerPreferences({ ...CHANGE, revision: 0 }))
					?.status,
			).toBe("stale");
			expect(
				await instance.writeOwnerPreferences({ ...CHANGE, revision: 4 }),
			).toEqual({
				status: "saved",
				preferences: {
					revision: 5,
					theme: "rose-pine-dawn",
					language: "es",
					time_zone: "America/Bogota",
				},
			});
		});
	});

	it("replaces a corrupt value by a change at revision 0", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
			await instance.readOwnerPreferences({ owner_subject: OWNER });
			storeText(state.storage, "{");
			expect((await instance.writeOwnerPreferences(CHANGE))?.status).toBe(
				"saved",
			);
			expect(
				(await instance.readOwnerPreferences({ owner_subject: OWNER }))
					?.revision,
			).toBe(1);
		});
	});
});
