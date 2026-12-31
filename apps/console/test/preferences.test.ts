import type { ApiResult, ConsoleApi } from "@console/api";
import {
	PREFERENCES_CACHE_KEY,
	PreferenceStore,
	SYNC_VIEW_KEY,
} from "@console/preferences";
import type { OwnerPreferences } from "@vaultwire/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/** Synthetic stored preferences. */
const STORED: OwnerPreferences = {
	revision: 4,
	theme: "argus",
	language: "en",
	time_zone: "Asia/Kolkata",
};

/** A fake API whose test gives each answer of the preferences by hand. */
function handApi() {
	const reads: ((result: ApiResult<OwnerPreferences>) => void)[] = [];
	const changes: {
		body: OwnerPreferences;
		/** End the change with this result. */
		end(result: ApiResult<OwnerPreferences>): void;
	}[] = [];
	const api = {
		/** Keep the read open until the test ends it. */
		read: () => new Promise((resolve) => reads.push(resolve)),
		/** Keep the change open until the test ends it. */
		change: (_path: string, body: unknown) =>
			new Promise((resolve) =>
				changes.push({ body: body as OwnerPreferences, end: resolve }),
			),
	} as unknown as ConsoleApi;
	return { api, reads, changes };
}

/** Let the promise handlers of the store run. */
async function turn(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Make a started store on a hand API. `languages` are the languages of the browser. */
function started(storage: Storage | null, languages: string[] = ["en-US"]) {
	const hand = handApi();
	const store = new PreferenceStore({
		api: hand.api,
		document,
		storage,
		interval: 0,
		languages: () => languages,
	});
	store.start();
	return { ...hand, store };
}

describe("owner preferences store", () => {
	let store: PreferenceStore | null = null;
	beforeEach(() => {
		for (const name of ["vw-theme", "vw-locale"])
			document.cookie = `${name}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure`;
		document.documentElement.removeAttribute("data-vw-theme");
		document.documentElement.lang = "";
		localStorage.clear();
	});
	afterEach(() => {
		store?.stop();
		store = null;
	});

	it("shows the theme and the language of the document until the service answers", () => {
		document.documentElement.setAttribute("data-vw-theme", "argus");
		document.documentElement.lang = "es";
		localStorage.setItem(SYNC_VIEW_KEY, "large");
		const made = started(localStorage);
		store = made.store;
		expect(store.state).toMatchObject({
			loaded: false,
			locale: "es",
			view: "large",
			shared: { theme: "argus", time_zone: null },
		});
		expect(made.reads).toHaveLength(1);
		expect(made.changes).toHaveLength(0);
	});

	it("gives the defaults for values that are not registered", () => {
		document.documentElement.setAttribute("data-vw-theme", "neon");
		document.documentElement.lang = "fr";
		localStorage.setItem(SYNC_VIEW_KEY, "pie");
		localStorage.setItem(PREFERENCES_CACHE_KEY, '{"theme":"neon"}');
		store = started(localStorage).store;
		expect(store.state).toMatchObject({
			locale: "en",
			view: "compact",
			shared: { theme: null },
		});
	});

	it("uses the language of the browser for the automatic language, and removes the cookies of absent choices", async () => {
		document.cookie = "vw-theme=nova; Path=/; Secure";
		document.cookie = "vw-locale=en; Path=/; Secure";
		localStorage.setItem("vw-preferences-migrated", "1");
		const made = started(localStorage, ["es-CO", "en"]);
		store = made.store;
		let told = 0;
		store.subscribe(() => {
			told += 1;
		});
		made.reads[0]?.({
			ok: true,
			data: { revision: 2, theme: null, language: "auto", time_zone: null },
		});
		await turn();
		expect(store.state).toMatchObject({ loaded: true, locale: "es" });
		expect(document.documentElement.lang).toBe("es");
		expect(document.documentElement.hasAttribute("data-vw-theme")).toBe(false);
		expect(document.cookie).not.toContain("vw-theme");
		expect(document.cookie).not.toContain("vw-locale");
		expect(told).toBeGreaterThan(0);
	});

	it("works when the browser blocks storage", async () => {
		const refusing = {
			/** Refuse the read, as a browser with blocked storage does. */
			getItem() {
				throw new Error("blocked");
			},
			/** Refuse the write, as a browser with blocked storage does. */
			setItem() {
				throw new Error("blocked");
			},
		} as unknown as Storage;
		const made = started(refusing);
		store = made.store;
		expect(store.state.view).toBe("compact");
		made.reads[0]?.({ ok: true, data: STORED });
		await turn();
		expect(store.state.shared).toEqual(STORED);
		store.setView("large");
		expect(store.state.view).toBe("large");
		const none = started(null);
		expect(none.store.state.view).toBe("compact");
		none.store.stop();
	});

	it("does not show a read that started before a save ended", async () => {
		const made = started(localStorage);
		store = made.store;
		made.reads[0]?.({ ok: true, data: STORED });
		await turn();
		// A read is open while the owner saves.
		void store.refresh();
		await turn();
		expect(made.reads).toHaveLength(2);
		void store.change("theme", "nova");
		await turn();
		expect(made.changes[0]?.body).toEqual({ ...STORED, theme: "nova" });
		made.changes[0]?.end({
			ok: true,
			data: { ...STORED, revision: 5, theme: "nova" },
		});
		await turn();
		// The open read holds the value from before the save.
		made.reads[1]?.({ ok: true, data: STORED });
		await turn();
		expect(store.state.shared).toEqual({
			...STORED,
			revision: 5,
			theme: "nova",
		});
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe("nova");
	});

	it("never puts a choice that waits for its answer where the first save reads, also with storage blocked", async () => {
		const refusing = {
			/** Refuse the read, as a browser with blocked storage does. */
			getItem() {
				throw new Error("blocked");
			},
			/** Refuse the write, as a browser with blocked storage does. */
			setItem() {
				throw new Error("blocked");
			},
		} as unknown as Storage;
		const never: OwnerPreferences = {
			revision: 0,
			theme: null,
			language: "auto",
			time_zone: null,
		};
		const made = started(refusing);
		made.reads[0]?.({ ok: true, data: never });
		await turn();
		void made.store.change("theme", "nova");
		await turn();
		expect(made.changes).toHaveLength(1);
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe("nova");
		// The answer did not arrive. The choice is in no cookie.
		expect(document.cookie).not.toContain("vw-theme");
		made.store.stop();
		// The owner loads the page again before the answer. The service still has no value.
		const again = started(refusing);
		store = again.store;
		again.reads[0]?.({ ok: true, data: never });
		await turn();
		expect(again.changes).toHaveLength(0);
	});

	it("shows the cached theme and language on the document before it starts", () => {
		localStorage.setItem(
			PREFERENCES_CACHE_KEY,
			JSON.stringify({ ...STORED, language: "es" }),
		);
		const hand = handApi();
		// The application makes the store during its first render, before the first paint.
		const made = new PreferenceStore({
			api: hand.api,
			document,
			storage: localStorage,
			interval: 0,
		});
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe(
			"argus",
		);
		expect(document.documentElement.lang).toBe("es");
		expect(made.state).toMatchObject({ loaded: false, locale: "es" });
		expect(hand.reads).toHaveLength(0);
	});

	it("follows a new time zone of the device when the window gets the focus", async () => {
		const earlier = process.env.TZ;
		const made = started(localStorage);
		store = made.store;
		let told = 0;
		store.subscribe(() => {
			told += 1;
		});
		expect(store.state.deviceZone).toBe("UTC");
		process.env.TZ = "Europe/Madrid";
		void store.refresh();
		expect(store.state.deviceZone).toBe("Europe/Madrid");
		expect(told).toBe(1);
		process.env.TZ = earlier;
	});

	it("sends no change before the service gave the preferences", async () => {
		const made = started(localStorage);
		store = made.store;
		await store.change("theme", "nova");
		expect(made.changes).toHaveLength(0);
		expect(store.state.shared.theme).toBeNull();
	});

	it("shows nothing more after it stops", async () => {
		const made = started(localStorage);
		made.store.stop();
		made.reads[0]?.({ ok: true, data: STORED });
		await turn();
		expect(made.store.state.loaded).toBe(false);
		expect(document.documentElement.hasAttribute("data-vw-theme")).toBe(false);
	});
});
