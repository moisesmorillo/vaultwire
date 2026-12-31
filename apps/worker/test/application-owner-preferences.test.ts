import {
	DEFAULT_OWNER_PREFERENCES,
	OWNER_LANGUAGES,
	OWNER_THEME_IDS,
	type OwnerPreferences,
} from "@vaultwire/protocol";
import { LOCALES, THEMES } from "@vaultwire/ui";
import {
	createOwnerPreferences,
	isSupportedTimeZone,
	type OwnerPreferencesStore,
} from "@worker/application/owner-preferences";
import { describe, expect, it } from "vitest";

/** Build a store in memory that starts with `initial`. `writes` counts the stored changes. */
function memoryStore(
	initial: OwnerPreferences = DEFAULT_OWNER_PREFERENCES,
): OwnerPreferencesStore & { writes: number } {
	let current = initial;
	const store = {
		writes: 0,
		/** Give the current value. */
		read: () => current,
		/** Apply `change` and count a stored value. */
		update(change: (value: OwnerPreferences) => OwnerPreferences | null) {
			const next = change(current);
			if (next === null) return;
			current = next;
			store.writes += 1;
		},
	};
	return store;
}

describe("owner preference lists", () => {
	it("match the themes and the languages of the design system", () => {
		expect([...OWNER_THEME_IDS]).toEqual(THEMES.map((theme) => theme.id));
		expect([...OWNER_LANGUAGES]).toEqual([
			"auto",
			...LOCALES.map((locale) => locale.id),
		]);
	});
});

describe("time zone check", () => {
	it("accepts UTC and the names that the runtime knows", () => {
		for (const name of [
			"UTC",
			"Europe/Madrid",
			"America/Bogota",
			"America/Argentina/Buenos_Aires",
			"Asia/Kolkata",
			"Etc/GMT+5",
		])
			expect(isSupportedTimeZone(name), name).toBe(true);
	});

	it("refuses a name that the runtime does not know and a value that is not a name", () => {
		for (const name of [
			"",
			"Mars/Olympus_Mons",
			"Europe/Atlantis",
			"+01:00",
			"Europe/Madrid ",
			"Europe/Madrid;x",
			`Europe/${"a".repeat(64)}`,
		])
			expect(isSupportedTimeZone(name), name).toBe(false);
	});
});

describe("owner preferences", () => {
	it("gives the defaults at revision 0 before the first save", () => {
		expect(createOwnerPreferences(memoryStore()).read()).toEqual(
			DEFAULT_OWNER_PREFERENCES,
		);
	});

	it("saves a change at the observed revision and adds 1 to the revision", () => {
		const store = memoryStore();
		const preferences = createOwnerPreferences(store);
		const first = preferences.write({
			revision: 0,
			theme: "nova",
			language: "es",
			time_zone: "Europe/Madrid",
		});
		expect(first).toEqual({
			status: "saved",
			preferences: {
				revision: 1,
				theme: "nova",
				language: "es",
				time_zone: "Europe/Madrid",
			},
		});
		const second = preferences.write({
			revision: 1,
			theme: null,
			language: "auto",
			time_zone: null,
		});
		expect(second).toEqual({
			status: "saved",
			preferences: { ...DEFAULT_OWNER_PREFERENCES, revision: 2 },
		});
		expect(preferences.read()).toEqual({
			...DEFAULT_OWNER_PREFERENCES,
			revision: 2,
		});
		expect(store.writes).toBe(2);
	});

	it("refuses a stale revision with the current value and stores nothing", () => {
		const saved = {
			revision: 2,
			theme: "argus",
			language: "en",
			time_zone: "UTC",
		} as const;
		const store = memoryStore(saved);
		const preferences = createOwnerPreferences(store);
		for (const revision of [0, 1, 3])
			expect(
				preferences.write({
					revision,
					theme: "alba",
					language: "es",
					time_zone: null,
				}),
			).toEqual({ status: "stale", preferences: saved });
		expect(store.writes).toBe(0);
		expect(preferences.read()).toEqual(saved);
	});

	it("refuses an unknown time zone before the store", () => {
		const store = memoryStore();
		const preferences = createOwnerPreferences(store);
		expect(
			preferences.write({
				revision: 0,
				theme: "nox",
				language: "en",
				time_zone: "Europe/Atlantis",
			}),
		).toEqual({ status: "invalid_time_zone" });
		expect(store.writes).toBe(0);
	});

	it("reads a stored time zone that the runtime no longer knows as the device time zone", () => {
		const preferences = createOwnerPreferences(
			memoryStore({
				revision: 5,
				theme: "nox",
				language: "en",
				time_zone: "Europe/Atlantis",
			}),
		);
		expect(preferences.read()).toEqual({
			revision: 5,
			theme: "nox",
			language: "en",
			time_zone: null,
		});
	});
});
