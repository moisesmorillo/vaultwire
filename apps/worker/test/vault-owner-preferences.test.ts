import { env, runInDurableObject } from "cloudflare:test";
import { DEFAULT_OWNER_PREFERENCES } from "@vaultwire/protocol";
import {
	OWNER_PREFERENCES_META_KEY,
	OWNER_PREFERENCES_REVISION_META_KEY,
	SqliteOwnerPreferencesStore,
} from "@worker/infrastructure/sqlite/owner-preferences";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
	vi.restoreAllMocks();
});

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

/** The three stored values of {@link CHANGE}. */
const VALUES = {
	theme: "rose-pine-dawn",
	language: "es",
	time_zone: "America/Bogota",
} as const;

/** Read the stored text of one `meta` key, or `null` when the key is absent. */
function storedText(
	storage: DurableObjectStorage,
	key = OWNER_PREFERENCES_META_KEY,
): string | null {
	const rows = storage.sql
		.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)
		.toArray();
	return rows[0]?.value ?? null;
}

/** Read the stored text of the revision counter, or `null` when the key is absent. */
function storedRevision(storage: DurableObjectStorage): string | null {
	return storedText(storage, OWNER_PREFERENCES_REVISION_META_KEY);
}

/** Replace the stored text of one `meta` key with `value`. */
function storeText(
	storage: DurableObjectStorage,
	value: string,
	key = OWNER_PREFERENCES_META_KEY,
): void {
	storage.sql.exec(
		"INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
		key,
		value,
	);
}

/** Remove one `meta` key. */
function removeText(storage: DurableObjectStorage, key: string): void {
	storage.sql.exec("DELETE FROM meta WHERE key = ?", key);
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
			expect(storedRevision(state.storage)).toBeNull();
		});
	});

	it("stores the values and the revision counter in two keys, and gives them to the next read", async () => {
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
			expect(JSON.parse(storedText(state.storage) ?? "null")).toEqual(VALUES);
			expect(storedRevision(state.storage)).toBe("1");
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
			expect(storedRevision(state.storage)).toBe("1");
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

	it("reads a corrupt stored value as the defaults at the stored revision", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
			await instance.writeOwnerPreferences(CHANGE);
			for (const corrupt of ["", "{", "null", "[]", '"text"', "7"]) {
				storeText(state.storage, corrupt);
				expect(
					await instance.readOwnerPreferences({ owner_subject: OWNER }),
					corrupt,
				).toEqual({ ...DEFAULT_OWNER_PREFERENCES, revision: 1 });
				// The read repairs nothing: the stored text stays.
				expect(storedText(state.storage)).toBe(corrupt);
				expect(storedRevision(state.storage)).toBe("1");
			}
		});
	});

	it("keeps the valid members of a value with one bad member", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
			await instance.writeOwnerPreferences(CHANGE);
			storeText(
				state.storage,
				'{"theme":"retired","language":"es","time_zone":"Europe/Atlantis","extra":1}',
			);
			expect(
				await instance.readOwnerPreferences({ owner_subject: OWNER }),
			).toEqual({ revision: 1, theme: null, language: "es", time_zone: null });
		});
	});

	it("never gives a revision two times after a corrupt value", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
			for (const revision of [0, 1, 2])
				expect(
					(await instance.writeOwnerPreferences({ ...CHANGE, revision }))
						?.status,
				).toBe("saved");
			storeText(state.storage, "{");
			const observed = await instance.readOwnerPreferences({
				owner_subject: OWNER,
			});
			expect(observed).toEqual({ ...DEFAULT_OWNER_PREFERENCES, revision: 3 });
			// A change at revision 0 does not replace the corrupt value.
			expect(
				(await instance.writeOwnerPreferences({ ...CHANGE, revision: 0 }))
					?.status,
			).toBe("stale");
			expect(
				await instance.writeOwnerPreferences({
					...CHANGE,
					revision: observed?.revision ?? -1,
					theme: "argus",
				}),
			).toEqual({
				status: "saved",
				preferences: { ...VALUES, theme: "argus", revision: 4 },
			});
			// A device that still holds revision 1 cannot overwrite the newer value.
			expect(
				await instance.writeOwnerPreferences({
					...CHANGE,
					revision: 1,
					theme: "nox",
				}),
			).toEqual({
				status: "stale",
				preferences: { ...VALUES, theme: "argus", revision: 4 },
			});
			expect(storedRevision(state.storage)).toBe("4");
		});
	});

	it("refuses a change and reads the defaults while the revision counter is unreadable", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
			await instance.writeOwnerPreferences(CHANGE);
			const value = storedText(state.storage);
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			for (const counter of [
				null,
				"",
				"x",
				"-1",
				"1.5",
				"01",
				"1e3",
				"9".repeat(17),
			]) {
				if (counter === null)
					removeText(state.storage, OWNER_PREFERENCES_REVISION_META_KEY);
				else
					storeText(
						state.storage,
						counter,
						OWNER_PREFERENCES_REVISION_META_KEY,
					);
				expect(
					await instance.readOwnerPreferences({ owner_subject: OWNER }),
					String(counter),
				).toEqual(DEFAULT_OWNER_PREFERENCES);
				warn.mockClear();
				for (const revision of [0, 1, 2])
					await expect(
						instance.writeOwnerPreferences({ ...CHANGE, revision }),
					).rejects.toThrow();
				expect(warn).toHaveBeenCalledWith(
					"owner preferences revision unreadable",
				);
				expect(storedText(state.storage)).toBe(value);
				expect(storedRevision(state.storage)).toBe(counter);
			}
		});
	});

	it("refuses a change while the counter is corrupt and no value is stored", async () => {
		const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
		await runInDurableObject(stub, async (instance, state) => {
			Reflect.set(instance, "env", { ...env, OWNER_SUBJECT: OWNER });
			await instance.readOwnerPreferences({ owner_subject: OWNER });
			vi.spyOn(console, "warn").mockImplementation(() => {});
			storeText(state.storage, "x", OWNER_PREFERENCES_REVISION_META_KEY);
			expect(
				await instance.readOwnerPreferences({ owner_subject: OWNER }),
			).toEqual(DEFAULT_OWNER_PREFERENCES);
			await expect(instance.writeOwnerPreferences(CHANGE)).rejects.toThrow();
			expect(storedText(state.storage)).toBeNull();
		});
	});
});
