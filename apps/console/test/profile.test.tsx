import {
	PREFERENCES_CACHE_KEY,
	PREFERENCES_MIGRATED_KEY,
} from "@console/preferences";
import { STYLESHEET } from "@console/stylesheet";
import {
	allByRole,
	blocked,
	byRole,
	click,
	focus,
	keyIn,
	mainText,
	mount,
	pointerClick,
	press,
	rowOf,
	settle,
	textOf,
	type,
} from "@console/test-fixtures/mount";
import {
	failed,
	fakeServer,
	gate,
	refused,
	servePreferences,
} from "@console/test-fixtures/server";
import { TEXTS } from "@console/texts";
import type { OwnerPreferences } from "@vaultwire/protocol";
import { catalogProblems, THEMES } from "@vaultwire/ui";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it } from "vitest";

/** Remove the preferences that a test saved. */
function clearPreferences(): void {
	for (const name of ["vw-theme", "vw-locale"])
		document.cookie = `${name}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure`;
	localStorage.clear();
	document.documentElement.lang = "";
	document.documentElement.removeAttribute("data-vw-theme");
}

afterEach(() => {
	document.body.innerHTML = "";
	clearPreferences();
});

/** Synthetic preferences that the owner saved on another device. */
const STORED: OwnerPreferences = {
	revision: 4,
	theme: "argus",
	language: "en",
	time_zone: "Asia/Kolkata",
};

/** Mount the Profile on a fake service that holds `stored`. */
async function profile(stored: OwnerPreferences = STORED) {
	const server = fakeServer();
	const service = servePreferences(server, stored);
	const mounted = await mount("/owner/profile", { server });
	return { ...mounted, service };
}

/** The pressed button of a named group. */
function pressed(group: string): string[] {
	return Array.from(
		document.querySelectorAll(
			`[role="group"][aria-label="${group}"] [aria-pressed="true"]`,
		),
		(button) => textOf(button),
	);
}

/** The part of the screen with this heading of the second or third level. */
function part(title: string): HTMLElement {
	const heading = byRole("heading", title);
	return (heading.closest(".vw-pref") ??
		heading.closest("section")) as HTMLElement;
}

/** The save state that shows for one control. */
function note(title: string): string {
	const status = part(title).querySelector(".vw-pref-note");
	return status ? textOf(status) : "";
}

/** The input of the time zone, which shows the current choice while its list is closed. */
function zoneInput(name = "Time zone"): HTMLInputElement {
	return byRole("combobox", name) as HTMLInputElement;
}

/**
 * What the time zone input shows: its text, or the choice that it shows as its placeholder
 * while it has the focus and no search text.
 */
function zoneText(name = "Time zone"): string {
	const input = zoneInput(name);
	return input.value || input.placeholder;
}

/** Text of each option that the open list of the time zone shows, in order. */
function zoneOptions(): string[] {
	return allByRole("option").map(textOf);
}

/** The option of the open list whose text starts with `name`. */
function zoneOption(name: string): HTMLElement {
	const found = allByRole("option").filter((option) =>
		textOf(option).startsWith(name),
	);
	if (found.length !== 1)
		throw new Error(`Expected one option ${name}, found ${found.length}`);
	return found[0] as HTMLElement;
}

/** The option that the keyboard is on, from `aria-activedescendant` of the input. */
function activeOption(): string {
	const id = zoneInput().getAttribute("aria-activedescendant");
	const option = id ? document.getElementById(id) : null;
	return option ? textOf(option) : "";
}

/** Type `text` in the time zone input and press Enter on the first match. */
async function pickZone(text: string, name = "Time zone"): Promise<void> {
	await type(zoneInput(name), text);
	await press("Enter", zoneInput(name));
}

/**
 * Send one step of a text composition, as an Android keyboard or an input method does: the
 * input holds the text of before the composition and the composing text, and the input event
 * says that a composition runs.
 */
async function compose(
	input: HTMLInputElement,
	before: string,
	composing: string,
): Promise<void> {
	await act(async () => {
		input.value = `${before}${composing}`;
		input.dispatchEvent(
			new InputEvent("input", {
				bubbles: true,
				data: composing,
				inputType: "insertCompositionText",
				isComposing: true,
			}),
		);
	});
	await settle();
}

/** Press a key while a text composition runs, as a browser reports it. */
async function composingKey(input: HTMLInputElement, key: string) {
	const event = new KeyboardEvent("keydown", {
		key,
		bubbles: true,
		cancelable: true,
		isComposing: true,
	});
	await act(async () => {
		input.dispatchEvent(event);
	});
	await settle();
	return event;
}

/** Text of each polite live region of the time zone control. */
function zoneSaid(): string[] {
	return Array.from(
		part("Time zone").querySelectorAll('.vw-zone [role="status"]'),
		textOf,
	);
}

/** Time zone of this test process. */
const DEVICE_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

describe("profile screen", () => {
	it("has three groups, and says where each one is saved", async () => {
		await profile();
		expect(byRole("heading", "Profile").tagName).toBe("H1");
		expect(
			allByRole("heading")
				.filter((heading) => heading.tagName === "H2")
				.map(textOf),
		).toEqual(["Account preferences", "This device"]);
		expect(textOf(part("Account preferences"))).toContain(
			"Saved in your account, the same on each device.",
		);
		expect(textOf(part("This device"))).toContain(
			"Saved in this browser only.",
		);
		expect(
			allByRole("heading")
				.filter((heading) => heading.tagName === "H3")
				.map(textOf),
		).toEqual(["Theme", "Language", "Time zone", "Device view"]);
		expect(document.title).toBe("Profile · Vaultwire · Owner console");
	});

	it("offers the six themes and the system match, the languages and the browser language", async () => {
		await profile({ ...STORED, theme: null, language: "auto" });
		expect(
			allByRole("button", undefined, part("Theme")).map((button) =>
				textOf(button),
			),
		).toEqual([
			"Nox",
			"Nova",
			"Argus",
			"Alba",
			"Rosé Pine",
			"Rosé Pine Dawn",
			"Match the system Nox on a dark system, Alba on a light system.",
		]);
		expect(THEMES).toHaveLength(6);
		expect(
			byRole("button", /^Match the system/).getAttribute("aria-pressed"),
		).toBe("true");
		expect(
			allByRole("button", undefined, part("Language")).map((button) =>
				textOf(button),
			),
		).toEqual(["Browser language", "English", "Español"]);
		expect(pressed("Language")).toEqual(["Browser language"]);
		expect(pressed("Device view")).toEqual(["Compact rings"]);
	});

	it.each(THEMES.map((theme) => [theme.id, theme.label] as const))(
		"applies the theme %s at once and saves it",
		async (id, label) => {
			const { server } = await profile({ ...STORED, theme: null });
			await click(byRole("button", label));
			expect(document.documentElement.getAttribute("data-vw-theme")).toBe(id);
			expect(byRole("button", label).getAttribute("aria-pressed")).toBe("true");
			expect(server.changes[0]?.body).toMatchObject({ revision: 4, theme: id });
			expect(note("Theme")).toBe("Saved");
			expect(document.cookie).toContain(`vw-theme=${id}`);
		},
	);

	it("returns to the system match and removes the theme cookie", async () => {
		const { server } = await profile();
		await click(byRole("button", /^Match the system/));
		expect(document.documentElement.hasAttribute("data-vw-theme")).toBe(false);
		expect(document.cookie).not.toContain("vw-theme=");
		expect(server.changes[0]?.body).toMatchObject({ theme: null });
	});

	it("shows the document and refuses a change until the service answers, without a cache", async () => {
		document.documentElement.setAttribute("data-vw-theme", "rose-pine");
		document.documentElement.lang = "es";
		const server = fakeServer();
		const held = gate();
		server.onRead("/preferences", held.answer);
		await mount("/owner/profile", { server });
		expect(byRole("heading", "Perfil").tagName).toBe("H1");
		expect(byRole("button", "Rosé Pine").getAttribute("aria-pressed")).toBe(
			"true",
		);
		expect(zoneText("Zona horaria")).toBe("Igual que este dispositivo (UTC)");
		expect(blocked(zoneInput("Zona horaria"))).toBe(true);
		expect(blocked(byRole("button", "Nova"))).toBe(true);
		expect(blocked(byRole("button", "English"))).toBe(true);
		await click(byRole("button", "Nova"));
		// A blocked time zone input opens no list and sends nothing.
		await focus(zoneInput("Zona horaria"));
		await pickZone("UTC", "Zona horaria");
		expect(allByRole("option")).toEqual([]);
		expect(zoneText("Zona horaria")).toBe("Igual que este dispositivo (UTC)");
		expect(server.changes).toEqual([]);
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe(
			"rose-pine",
		);
		await act(async () => held.open(STORED));
		await settle();
		expect(byRole("button", "Argus").getAttribute("aria-pressed")).toBe("true");
		expect(blocked(byRole("button", "Nova"))).toBe(false);
	});

	it("reads the preferences of the service and applies them", async () => {
		const { server } = await profile({ ...STORED, language: "es" });
		expect(server.preferenceReads).toEqual(["/preferences"]);
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe(
			"argus",
		);
		expect(document.documentElement.lang).toBe("es");
		expect(byRole("heading", "Perfil").tagName).toBe("H1");
		expect(byRole("button", "Argus").getAttribute("aria-pressed")).toBe("true");
		expect(pressed("Idioma")).toEqual(["Español"]);
		expect(zoneText("Zona horaria")).toBe("Asia/Kolkata (UTC+5:30)");
		// The next load of the page starts with these values, before the service answers.
		expect(document.cookie).toContain("vw-theme=argus");
		expect(document.cookie).toContain("vw-locale=es");
		expect(
			JSON.parse(localStorage.getItem(PREFERENCES_CACHE_KEY) ?? "{}"),
		).toEqual({ ...STORED, language: "es" });
		// The read changed nothing in the service.
		expect(server.changes).toEqual([]);
	});

	it("starts with the last known preferences, and the answer of the service replaces them", async () => {
		localStorage.setItem(
			PREFERENCES_CACHE_KEY,
			JSON.stringify({ ...STORED, theme: "nova", language: "es" }),
		);
		const server = fakeServer();
		const held = gate();
		server.onRead("/preferences", held.answer);
		await mount("/owner/profile", { server, keepPreferences: true });
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe("nova");
		expect(byRole("heading", "Perfil")).toBeTruthy();
		// The service did not answer: the controls show the last known value and refuse a change.
		expect(byRole("button", "Nova").getAttribute("aria-pressed")).toBe("true");
		expect(blocked(byRole("button", "Alba"))).toBe(true);
		await click(byRole("button", "Alba"));
		expect(server.changes).toEqual([]);
		await act(async () => held.open(STORED));
		await settle();
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe(
			"argus",
		);
		expect(byRole("heading", "Profile")).toBeTruthy();
		expect(blocked(byRole("button", "Alba"))).toBe(false);
	});

	it("ignores a cache that is not preferences", async () => {
		localStorage.setItem(PREFERENCES_CACHE_KEY, '{"theme":"neon"');
		const server = fakeServer();
		const held = gate();
		server.onRead("/preferences", held.answer);
		await mount("/owner/profile", { server, keepPreferences: true });
		// The start state is the document, not the bad entry.
		expect(document.documentElement.hasAttribute("data-vw-theme")).toBe(false);
		expect(
			byRole("button", /^Match the system/).getAttribute("aria-pressed"),
		).toBe("true");
		expect(blocked(byRole("button", "Argus"))).toBe(true);
		await act(async () => held.open(STORED));
		await settle();
		expect(byRole("button", "Argus").getAttribute("aria-pressed")).toBe("true");
	});

	it("saves a change at once with the stored revision, and shows that it is saved", async () => {
		const { server, service } = await profile();
		expect(allByRole("button", /^Save/)).toEqual([]);
		await click(byRole("button", "Nova"));
		expect(server.changes).toEqual([
			{
				path: "/preferences",
				body: {
					revision: 4,
					theme: "nova",
					language: "en",
					time_zone: "Asia/Kolkata",
				},
			},
		]);
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe("nova");
		expect(byRole("button", "Nova").getAttribute("aria-pressed")).toBe("true");
		expect(note("Theme")).toBe("Saved");
		expect(note("Language")).toBe("");
		// The next change names the revision that the save gave.
		await click(byRole("button", "Español"));
		expect(server.changes[1]?.body).toEqual({
			revision: 5,
			theme: "nova",
			language: "es",
			time_zone: "Asia/Kolkata",
		});
		expect(service.value.revision).toBe(6);
		expect(document.documentElement.lang).toBe("es");
		expect(byRole("heading", "Perfil").tagName).toBe("H1");
		expect(note("Idioma")).toBe("Guardado");
		expect(document.title).toBe("Perfil · Vaultwire · Consola del propietario");
	});

	it("sends nothing for the value that is already selected", async () => {
		const { server } = await profile();
		await click(byRole("button", "Argus"));
		expect(server.changes).toEqual([]);
	});

	it("keeps a choice that the owner makes while a change runs, and sends it after the answer at the new revision", async () => {
		const server = fakeServer();
		const service = servePreferences(server, STORED);
		const held = gate();
		let sent = 0;
		// The first change stays open. Each later one answers as the service does.
		server.onChange("/preferences", (body) => {
			sent += 1;
			if (sent === 1) return held.answer();
			service.value = {
				...(body as OwnerPreferences),
				revision: (body as OwnerPreferences).revision + 1,
			};
			return service.value;
		});
		await mount("/owner/profile", { server });
		await click(byRole("button", "Nova"));
		expect(note("Theme")).toBe("Saving…");
		// The choice shows at once, and it is not a cookie or a cache entry before the answer.
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe("nova");
		expect(document.cookie).toContain("vw-theme=argus");
		expect(localStorage.getItem(PREFERENCES_CACHE_KEY)).toContain("argus");
		// No control refuses a choice while the change runs.
		expect(blocked(byRole("button", "Alba"))).toBe(false);
		await click(byRole("button", "Alba"));
		await click(byRole("button", "Rosé Pine"));
		await click(byRole("button", "Español"));
		expect(server.changes).toHaveLength(1);
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe(
			"rose-pine",
		);
		await act(async () => held.open({ ...STORED, revision: 5, theme: "nova" }));
		await settle();
		// One more change holds the latest choice of each field, at the revision of the answer.
		expect(server.changes).toHaveLength(2);
		expect(server.changes[1]?.body).toEqual({
			revision: 5,
			theme: "rose-pine",
			language: "es",
			time_zone: "Asia/Kolkata",
		});
		expect(service.value.revision).toBe(6);
		expect(byRole("button", "Rosé Pine").getAttribute("aria-pressed")).toBe(
			"true",
		);
		expect(byRole("heading", "Perfil")).toBeTruthy();
		expect(document.cookie).toContain("vw-theme=rose-pine");
	});

	it("drops the waiting choice when the change that runs is not saved", async () => {
		const server = fakeServer();
		servePreferences(server, STORED);
		const held = gate();
		server.onChange("/preferences", held.answer);
		await mount("/owner/profile", { server });
		await click(byRole("button", "Nova"));
		await click(byRole("button", "Español"));
		await act(async () => held.open(refused("forbidden", 403)));
		await settle();
		expect(server.changes).toHaveLength(1);
		expect(byRole("button", "Argus").getAttribute("aria-pressed")).toBe("true");
		expect(pressed("Language")).toEqual(["English"]);
	});

	it("takes the current value when another device saved first, says so and sends no second change", async () => {
		const { server, service } = await profile();
		// Another device saved the theme and the time zone after this console read revision 4.
		service.value = {
			revision: 7,
			theme: "rose-pine",
			language: "en",
			time_zone: "Europe/Madrid",
		};
		await click(byRole("button", "Nova"));
		expect(server.changes).toHaveLength(1);
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe(
			"rose-pine",
		);
		expect(byRole("button", "Rosé Pine").getAttribute("aria-pressed")).toBe(
			"true",
		);
		expect(zoneText()).toBe("Europe/Madrid (UTC+1)");
		expect(note("Theme")).toBe(
			"Another device changed your preferences first. Your change was not saved, and this shows the current value.",
		);
		expect(
			part("Theme").querySelector('[role="alert"]')?.textContent,
		).toBeTruthy();
		await settle();
		expect(server.changes).toHaveLength(1);
		expect(service.value.revision).toBe(7);
		// The next change of the owner names the current revision.
		await click(byRole("button", "Nova"));
		expect(server.changes[1]?.body).toMatchObject({
			revision: 7,
			theme: "nova",
			time_zone: "Europe/Madrid",
		});
		expect(note("Theme")).toBe("Saved");
	});

	it("reads again after a change with an unknown result, and sends no second change", async () => {
		const { server, service } = await profile();
		const held = gate();
		// The change ran in the service, and its answer did not arrive.
		server.onChange("/preferences", () => {
			service.value = { ...STORED, revision: 5, theme: "nova" };
			return failed({ kind: "unknown" });
		});
		server.onRead("/preferences", held.answer);
		await click(byRole("button", "Nova"));
		expect(server.preferenceReads).toHaveLength(2);
		expect(note("Theme")).toBe(
			"The service did not confirm the save. The console reads the stored value now.",
		);
		// Until that read gives data, no control sends a change.
		expect(blocked(byRole("button", "Alba"))).toBe(true);
		await click(byRole("button", "Alba"));
		await pickZone("UTC");
		expect(server.changes).toHaveLength(1);
		await act(async () => held.open(service.value));
		await settle();
		expect(byRole("button", "Nova").getAttribute("aria-pressed")).toBe("true");
		expect(note("Theme")).toBe("Saved");
		expect(blocked(byRole("button", "Alba"))).toBe(false);
		expect(server.changes).toHaveLength(1);
	});

	it("shows the stored value when a change with an unknown result did not run", async () => {
		const { server } = await profile();
		server.onChange("/preferences", () => failed({ kind: "unknown" }));
		await click(byRole("button", "Nova"));
		expect(server.changes).toHaveLength(1);
		expect(server.preferenceReads).toHaveLength(2);
		expect(byRole("button", "Argus").getAttribute("aria-pressed")).toBe("true");
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe(
			"argus",
		);
		expect(note("Theme")).toBe(
			"The service did not confirm the save. This shows the stored value.",
		);
		expect(blocked(byRole("button", "Nova"))).toBe(false);
	});

	it("says that the read failed after a change with an unknown result, and reads again on request", async () => {
		const { server, service } = await profile();
		server.onChange("/preferences", () => {
			service.value = { ...STORED, revision: 5, theme: "nova" };
			return failed({ kind: "unknown" });
		});
		server.onRead("/preferences", () => failed({ kind: "offline" }));
		await click(byRole("button", "Nova"));
		expect(note("Theme")).toBe(
			"The console could not read the stored value. You are offline. Nothing changed. Try again when you have a connection.",
		);
		expect(blocked(byRole("button", "Alba"))).toBe(true);
		const again = byRole("button", "Read again", part("Theme"));
		server.onRead("/preferences", () => service.value);
		await click(again);
		expect(allByRole("button", "Read again")).toEqual([]);
		expect(note("Theme")).toBe("Saved");
		expect(blocked(byRole("button", "Alba"))).toBe(false);
		expect(server.changes).toHaveLength(1);
	});

	it("offers a new sign-in when the session ended after a change with an unknown result", async () => {
		const { server } = await profile();
		server.onChange("/preferences", () => failed({ kind: "unknown" }));
		server.onRead("/preferences", () => failed({ kind: "session" }));
		await click(byRole("button", "Nova"));
		expect(note("Theme")).toMatch(
			/^The console could not read the stored value\. /,
		);
		expect(byRole("button", "Reload and sign in", part("Theme"))).toBeTruthy();
		expect(blocked(byRole("button", "Alba"))).toBe(true);
	});

	it("keeps the controls blocked and reads again after a stale revision refusal without the current value", async () => {
		const { server, service } = await profile();
		const held = gate();
		service.value = { ...STORED, revision: 9, theme: "alba" };
		server.onChange("/preferences", () => refused("stale_revision", 412));
		server.onRead("/preferences", held.answer);
		await click(byRole("button", "Nova"));
		expect(server.preferenceReads).toHaveLength(2);
		expect(note("Theme")).toBe(
			"Another device changed your preferences first. Your change was not saved. The console reads the current value now.",
		);
		expect(blocked(byRole("button", "Rosé Pine"))).toBe(true);
		await click(byRole("button", "Rosé Pine"));
		expect(server.changes).toHaveLength(1);
		await act(async () => held.open(service.value));
		await settle();
		expect(byRole("button", "Alba").getAttribute("aria-pressed")).toBe("true");
		expect(note("Theme")).toBe(
			"Another device changed your preferences first. Your change was not saved, and this shows the current value.",
		);
		// The next change names the revision of the read, not the old one.
		server.onChange("/preferences", (body) => body as object);
		await click(byRole("button", "Rosé Pine"));
		expect(server.changes[1]?.body).toMatchObject({ revision: 9 });
	});

	it("returns to the stored value and says why when a change is not sent", async () => {
		const { server } = await profile();
		server.failAll({ kind: "offline" });
		await click(byRole("button", "Español"));
		expect(document.documentElement.lang).toBe("en");
		expect(pressed("Language")).toEqual(["English"]);
		expect(note("Language")).toBe(
			"Not saved. You are offline. Nothing changed. Try again when you have a connection.",
		);
		expect(server.changes).toHaveLength(1);
		server.failAll(null);
		await click(byRole("button", "Español"));
		expect(note("Idioma")).toBe("Guardado");
	});

	it("says why a refused change is not saved", async () => {
		const { server } = await profile();
		server.onChange("/preferences", () => refused("forbidden", 403));
		await click(byRole("button", "Nova"));
		expect(byRole("button", "Argus").getAttribute("aria-pressed")).toBe("true");
		expect(note("Theme")).toMatch(/^Not saved\. /);
		expect(server.changes).toHaveLength(1);
	});

	it("says that the preferences did not load, keeps the device options and reads again on request", async () => {
		const server = fakeServer();
		servePreferences(server, STORED);
		server.failAll({ kind: "offline" });
		await mount("/owner/profile", { server });
		const alert = byRole("alert");
		expect(textOf(alert)).toContain("Your account preferences did not load.");
		expect(blocked(byRole("button", "Nova"))).toBe(true);
		await click(byRole("button", "Large rings"));
		expect(localStorage.getItem("vw-sync-view")).toBe("large");
		server.failAll(null);
		await click(byRole("button", "Try again", alert));
		expect(allByRole("alert")).toEqual([]);
		expect(byRole("button", "Argus").getAttribute("aria-pressed")).toBe("true");
	});
});

describe("first save of the preferences of this browser", () => {
	/** A service whose owner never saved preferences. */
	const NEVER: OwnerPreferences = {
		revision: 0,
		theme: null,
		language: "auto",
		time_zone: null,
	};

	it("sends the theme and the language of this browser one time when the service has none", async () => {
		document.cookie = "vw-theme=nova; Path=/; Secure";
		document.cookie = "vw-locale=es; Path=/; Secure";
		document.documentElement.setAttribute("data-vw-theme", "nova");
		document.documentElement.lang = "es";
		const first = await profile(NEVER);
		expect(first.server.changes).toEqual([
			{
				path: "/preferences",
				body: { revision: 0, theme: "nova", language: "es", time_zone: null },
			},
		]);
		expect(first.service.value).toEqual({
			revision: 1,
			theme: "nova",
			language: "es",
			time_zone: null,
		});
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe("nova");
		expect(byRole("heading", "Perfil")).toBeTruthy();
		expect(localStorage.getItem(PREFERENCES_MIGRATED_KEY)).toBe("1");
		// A later visit sends nothing, also when the service again has no saved value.
		const second = await profile(NEVER);
		expect(second.server.changes).toEqual([]);
		// The service is the source now: the old cookie values do not return.
		expect(document.documentElement.hasAttribute("data-vw-theme")).toBe(false);
		expect(document.cookie).not.toContain("vw-theme=");
	});

	it("sends nothing when this browser holds no theme and no language", async () => {
		const { server } = await profile(NEVER);
		expect(server.changes).toEqual([]);
	});

	it("sends nothing when the service has saved preferences", async () => {
		document.cookie = "vw-theme=nova; Path=/; Secure";
		const { server } = await profile();
		expect(server.changes).toEqual([]);
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe(
			"argus",
		);
	});

	it("takes the value of the service when another device saved before the first save", async () => {
		document.cookie = "vw-theme=nova; Path=/; Secure";
		const server = fakeServer();
		const service = servePreferences(server, NEVER);
		let reads = 0;
		// The read gives revision 0, and another device saves before the first save arrives.
		server.onRead("/preferences", () => {
			reads += 1;
			if (reads === 1) {
				service.value = { ...STORED, revision: 1 };
				return NEVER;
			}
			return service.value;
		});
		await mount("/owner/profile", { server });
		expect(server.changes).toHaveLength(1);
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe(
			"argus",
		);
		expect(service.value).toEqual({ ...STORED, revision: 1 });
	});

	it.each([
		["a refusal of the subject", () => refused("forbidden", 403)],
		["a service failure", () => refused("unavailable", 503)],
		["an ended session", () => failed({ kind: "session" })],
		["an unknown result", () => failed({ kind: "unknown" })],
	] as const)(
		"keeps the theme and the language of this browser after %s of the first save",
		async (_name, answer) => {
			document.cookie = "vw-theme=nova; Path=/; Secure";
			document.cookie = "vw-locale=es; Path=/; Secure";
			document.documentElement.setAttribute("data-vw-theme", "nova");
			document.documentElement.lang = "es";
			const server = fakeServer();
			const service = servePreferences(server, NEVER);
			server.onChange("/preferences", answer);
			await mount("/owner/profile", { server });
			await settle();
			expect(server.changes).toHaveLength(1);
			// The old values stay on the screen and in the cookies, and the browser is not done.
			expect(document.documentElement.getAttribute("data-vw-theme")).toBe(
				"nova",
			);
			expect(byRole("heading", "Perfil")).toBeTruthy();
			expect(document.cookie).toContain("vw-theme=nova");
			expect(document.cookie).toContain("vw-locale=es");
			expect(localStorage.getItem(PREFERENCES_MIGRATED_KEY)).toBeNull();
			// This page sends nothing more. A later visit sends the first save one time.
			await act(async () => {
				window.dispatchEvent(new Event("focus"));
			});
			await settle();
			expect(server.changes).toHaveLength(1);
			const later = fakeServer();
			const saved = servePreferences(later, service.value);
			await mount("/owner/profile", { server: later });
			expect(later.changes).toEqual([
				{
					path: "/preferences",
					body: { revision: 0, theme: "nova", language: "es", time_zone: null },
				},
			]);
			expect(saved.value.revision).toBe(1);
			expect(localStorage.getItem(PREFERENCES_MIGRATED_KEY)).toBe("1");
		},
	);

	it("tries the first save again on a later visit when it was not sent", async () => {
		document.cookie = "vw-theme=nova; Path=/; Secure";
		document.documentElement.setAttribute("data-vw-theme", "nova");
		const server = fakeServer();
		servePreferences(server, NEVER);
		// The change is recorded and fails before it leaves the browser.
		const send = server.api.change;
		server.api.change = async (path, body) => {
			server.changes.push({ path, body });
			return failed({ kind: "offline" });
		};
		await mount("/owner/profile", { server });
		expect(server.changes).toHaveLength(1);
		expect(localStorage.getItem(PREFERENCES_MIGRATED_KEY)).toBeNull();
		// The theme of this browser stays, because the service did not get it.
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe("nova");
		server.api.change = send;
		server.changes.length = 0;
		await mount("/owner/profile", { server });
		expect(server.changes).toHaveLength(1);
		expect(localStorage.getItem(PREFERENCES_MIGRATED_KEY)).toBe("1");
	});
});

describe("time zone of the profile", () => {
	it("is one labelled input that shows the current choice, without a list while it is closed", async () => {
		await profile();
		expect(document.querySelectorAll("#vw-main select")).toHaveLength(0);
		expect(allByRole("textbox", undefined, part("Time zone"))).toEqual([
			zoneInput(),
		]);
		expect(zoneText()).toBe("Asia/Kolkata (UTC+5:30)");
		expect(zoneInput().getAttribute("aria-expanded")).toBe("false");
		expect(zoneInput().getAttribute("aria-autocomplete")).toBe("list");
		expect(allByRole("listbox")).toEqual([]);
		await profile({ ...STORED, time_zone: null });
		expect(zoneText()).toBe(`Same as this device (${DEVICE_ZONE})`);
		await profile({ ...STORED, time_zone: "UTC" });
		expect(zoneText()).toBe("UTC");
	});

	it("opens the list on focus with the device entry first, then UTC, then the names by region with their offset now", async () => {
		await profile();
		await focus(zoneInput());
		const input = zoneInput();
		const list = byRole("listbox", "Time zone");
		expect(input.getAttribute("aria-expanded")).toBe("true");
		expect(input.getAttribute("aria-controls")).toBe(list.id);
		const options = zoneOptions();
		expect(options[0]).toBe(`Same as this device (${DEVICE_ZONE})`);
		expect(options[1]).toBe("UTC");
		const groups = Array.from(
			list.querySelectorAll('[role="group"]'),
			(group) =>
				textOf(
					document.getElementById(
						group.getAttribute("aria-labelledby") ?? "",
					) as HTMLElement,
				),
		);
		expect(groups).toEqual(
			expect.arrayContaining(["Africa", "America", "Asia", "Europe"]),
		);
		expect(groups).toEqual([...groups].sort());
		const bogota = zoneOption("America/Bogota");
		expect(textOf(bogota)).toBe("America/Bogota UTC-5");
		expect(
			textOf(
				document.getElementById(
					bogota.closest('[role="group"]')?.getAttribute("aria-labelledby") ??
						"",
				) as HTMLElement,
			),
		).toBe("America");
		// The stored choice is the selected option, and the keyboard starts on it.
		const selected = allByRole("option").filter(
			(option) => option.getAttribute("aria-selected") === "true",
		);
		expect(selected.map(textOf)).toEqual([activeOption()]);
		expect(activeOption()).toMatch(/^Asia\/(Kolkata|Calcutta) UTC\+5:30$/);
		// The focus stays in the input.
		expect(document.activeElement).toBe(input);
	});

	it("shows the match of a search in the document at once, and saves it with Enter", async () => {
		const { server } = await profile();
		await type(zoneInput(), "Madrid");
		expect(zoneOptions().map((text) => text.split(" ")[0])).toEqual([
			"Europe/Madrid",
		]);
		expect(activeOption()).toBe("Europe/Madrid UTC+1");
		expect(zoneSaid()).toEqual(["1 time zone."]);
		await press("Enter", zoneInput());
		expect(server.changes).toEqual([
			{
				path: "/preferences",
				body: {
					revision: 4,
					theme: "argus",
					language: "en",
					time_zone: "Europe/Madrid",
				},
			},
		]);
		expect(zoneText()).toBe("Europe/Madrid (UTC+1)");
		expect(zoneInput().getAttribute("aria-expanded")).toBe("false");
		expect(allByRole("option")).toEqual([]);
		expect(note("Time zone")).toBe("Saved");
	});

	it.each([["bogota"], ["BOGOTÁ"], ["utc-5"], ["america/bog"]])(
		"finds America/Bogota with the search %s",
		async (text) => {
			await profile();
			await type(zoneInput(), text);
			expect(zoneOptions()).toContain("America/Bogota UTC-5");
		},
	);

	it("finds a name with a space for its underscore, and each time zone of a region", async () => {
		await profile();
		await type(zoneInput(), "new york");
		expect(zoneOptions()).toContain("America/New_York UTC-5");
		await type(zoneInput(), "europe");
		const options = zoneOptions();
		expect(options.length).toBeGreaterThan(20);
		expect(options.every((text) => text.startsWith("Europe/"))).toBe(true);
		expect(zoneSaid()).toEqual([`${options.length} time zones.`]);
	});

	it("moves the active option with the keyboard, and the focus stays in the input", async () => {
		await profile();
		const input = zoneInput();
		await focus(input);
		await type(input, "san");
		const options = zoneOptions();
		expect(options.length).toBeGreaterThan(3);
		expect(activeOption()).toBe(options[0]);
		await press("ArrowDown", input);
		expect(activeOption()).toBe(options[1]);
		await press("End", input);
		expect(activeOption()).toBe(options.at(-1));
		// Down on the last option goes to the first one, and Up on the first one to the last one.
		await press("ArrowDown", input);
		expect(activeOption()).toBe(options[0]);
		await press("ArrowUp", input);
		expect(activeOption()).toBe(options.at(-1));
		await press("Home", input);
		expect(activeOption()).toBe(options[0]);
		expect(
			allByRole("option").filter((option) =>
				option.classList.contains("is-active"),
			),
		).toHaveLength(1);
		expect(document.activeElement).toBe(input);
	});

	it("closes with Escape and shows the earlier choice again, and Down opens the list again", async () => {
		const { server } = await profile();
		const input = zoneInput();
		await type(input, "Madrid");
		await press("Escape", input);
		expect(allByRole("option")).toEqual([]);
		expect(input.value || input.placeholder).toBe("Asia/Kolkata (UTC+5:30)");
		expect(input.getAttribute("aria-expanded")).toBe("false");
		expect(input.hasAttribute("aria-activedescendant")).toBe(false);
		// Enter on a closed list sends nothing.
		await press("Enter", input);
		expect(server.changes).toEqual([]);
		await press("ArrowDown", input);
		expect(zoneOptions().length).toBeGreaterThan(100);
		expect(activeOption()).toMatch(/^Asia\/(Kolkata|Calcutta) /);
	});

	it("closes with Tab, and when the focus leaves, without a change", async () => {
		const { server } = await profile();
		const input = zoneInput();
		await type(input, "Madrid");
		await press("Tab", input);
		expect(allByRole("option")).toEqual([]);
		expect(input.value || input.placeholder).toBe("Asia/Kolkata (UTC+5:30)");
		await focus(input);
		await type(input, "Madrid");
		expect(zoneOptions()).toHaveLength(1);
		await act(async () => {
			input.blur();
		});
		await settle();
		expect(allByRole("option")).toEqual([]);
		expect(input.value || input.placeholder).toBe("Asia/Kolkata (UTC+5:30)");
		expect(server.changes).toEqual([]);
	});

	it("selects the option that a pointer presses, and keeps the focus in the input", async () => {
		const { server } = await profile();
		await focus(zoneInput());
		await type(zoneInput(), "bogo");
		const option = zoneOption("America/Bogota");
		// The press must not take the focus from the input, or the list closes before the click.
		const down = new MouseEvent("mousedown", {
			bubbles: true,
			cancelable: true,
		});
		option.dispatchEvent(down);
		expect(down.defaultPrevented).toBe(true);
		await pointerClick(option);
		expect(server.changes[0]?.body).toMatchObject({
			revision: 4,
			time_zone: "America/Bogota",
		});
		expect(zoneText()).toBe("America/Bogota (UTC-5)");
		expect(allByRole("option")).toEqual([]);
		expect(document.activeElement).toBe(zoneInput());
	});

	it("starts a new search with the first key after a choice, and does not add it to the shown choice", async () => {
		const { server } = await profile();
		await focus(zoneInput());
		await pickZone("Madrid");
		expect(zoneText()).toBe("Europe/Madrid (UTC+1)");
		// The focus is in the input, and no new focus event selects its text.
		expect(document.activeElement).toBe(zoneInput());
		await keyIn(zoneInput(), "Tokyo");
		expect(zoneText()).toBe("Tokyo");
		expect(zoneOptions()).toEqual(["Asia/Tokyo UTC+9"]);
		await press("Enter", zoneInput());
		expect(server.changes[1]?.body).toMatchObject({
			revision: 5,
			time_zone: "Asia/Tokyo",
		});
		expect(zoneText()).toBe("Asia/Tokyo (UTC+9)");
	});

	it("starts a new search with the first key after Escape, and after a second click", async () => {
		await profile();
		const input = zoneInput();
		await focus(input);
		await keyIn(input, "Madrid");
		await press("Escape", input);
		expect(input.value || input.placeholder).toBe("Asia/Kolkata (UTC+5:30)");
		await keyIn(input, "toky");
		expect(input.value).toBe("toky");
		expect(zoneOptions()).toEqual(["Asia/Tokyo UTC+9"]);
		await press("Escape", input);
		// A click on the input that has the focus opens the complete list.
		await pointerClick(input);
		expect(zoneOptions().length).toBeGreaterThan(100);
		expect(input.value || input.placeholder).toBe("Asia/Kolkata (UTC+5:30)");
		await keyIn(input, "bog");
		expect(input.value).toBe("bog");
		expect(zoneOptions()).toEqual(["America/Bogota UTC-5"]);
		// A second click while the owner searches keeps the search.
		await pointerClick(input);
		await keyIn(input, "o");
		expect(input.value).toBe("bogo");
	});

	it("shows each time zone when the first key deletes a part of the shown choice", async () => {
		const { server } = await profile();
		const input = zoneInput();
		await focus(input);
		await act(async () => {
			input.value = input.value.slice(0, -1);
			input.dispatchEvent(
				new InputEvent("input", {
					bubbles: true,
					inputType: "deleteContentBackward",
				}),
			);
		});
		await settle();
		expect(input.value).toBe("");
		expect(zoneOptions().length).toBeGreaterThan(100);
		// Enter on an empty search keeps the current choice and sends nothing.
		expect(activeOption()).toMatch(/^Asia\/(Kolkata|Calcutta) /);
		await press("Enter", input);
		expect(server.changes).toEqual([]);
		expect(input.value || input.placeholder).toBe("Asia/Kolkata (UTC+5:30)");
		expect(allByRole("option")).toEqual([]);
	});

	it("sends the option that the owner moved to from an empty search", async () => {
		const { server } = await profile();
		const input = zoneInput();
		await focus(input);
		await type(input, "  ");
		const all = zoneOptions();
		const current = all.indexOf(activeOption());
		expect(activeOption()).toMatch(/^Asia\/(Kolkata|Calcutta) /);
		// Down moves from the current choice to the entry after it, as in each combobox.
		await press("ArrowDown", input);
		expect(activeOption()).toBe(all[current + 1]);
		const moved = activeOption().split(" ")[0];
		await press("Enter", input);
		expect(server.changes).toHaveLength(1);
		expect(server.changes[0]?.body).toMatchObject({ time_zone: moved });
	});

	it("keeps the typed text and the active option when another device changes the preferences, and sends the option that shows at the revision of the open list", async () => {
		const { server, service } = await profile();
		const input = zoneInput();
		await focus(input);
		await keyIn(input, "a");
		await press("ArrowDown", input);
		await press("ArrowDown", input);
		const seen = activeOption();
		expect(seen).toMatch(/^Africa\//);
		// Another device stores a name that this browser does not know: the list gets one more
		// entry above the regions, so each option below it has a new place.
		service.value = { ...STORED, revision: 5, time_zone: "Mars/Olympus_Mons" };
		await act(async () => {
			window.dispatchEvent(new Event("focus"));
		});
		await settle();
		expect(input.value).toBe("a");
		expect(activeOption()).toBe(seen);
		await press("Enter", input);
		// The change names the revision that the owner read, and the service refuses it.
		expect(server.changes).toEqual([
			{
				path: "/preferences",
				body: {
					revision: 4,
					theme: "argus",
					language: "en",
					time_zone: seen.split(" ")[0],
				},
			},
		]);
		expect(service.value.revision).toBe(5);
		expect(input.value || input.placeholder).toBe("Mars/Olympus_Mons");
		expect(note("Time zone")).toBe(
			"Another device changed your preferences first. Your change was not saved, and this shows the current value.",
		);
		// The next list reads the current revision.
		await pickZone("Madrid");
		expect(server.changes[1]?.body).toMatchObject({
			revision: 5,
			time_zone: "Europe/Madrid",
		});
		expect(note("Time zone")).toBe("Saved");
	});

	it("sends nothing for the option that another device stored while the list was open", async () => {
		const { server, service } = await profile();
		const input = zoneInput();
		await focus(input);
		await keyIn(input, "Madrid");
		service.value = { ...STORED, revision: 5, time_zone: "Europe/Madrid" };
		await act(async () => {
			window.dispatchEvent(new Event("focus"));
		});
		await settle();
		expect(activeOption()).toBe("Europe/Madrid UTC+1");
		await press("Enter", input);
		expect(server.changes).toEqual([]);
		expect(input.value || input.placeholder).toBe("Europe/Madrid (UTC+1)");
	});

	it("does not refuse a list that opened before a save of this console ended", async () => {
		const server = fakeServer();
		const service = servePreferences(server, STORED);
		const held = gate();
		let sent = 0;
		server.onChange("/preferences", (body) => {
			sent += 1;
			if (sent === 1) return held.answer();
			service.value = {
				...(body as OwnerPreferences),
				revision: (body as OwnerPreferences).revision + 1,
			};
			return service.value;
		});
		await mount("/owner/profile", { server });
		await pickZone("Madrid");
		// The list opens at revision 4, and the save of Madrid ends after that.
		await keyIn(zoneInput(), "bogo");
		service.value = { ...STORED, revision: 5, time_zone: "Europe/Madrid" };
		await act(async () => held.open(service.value));
		await settle();
		await press("Enter", zoneInput());
		expect(server.changes[1]?.body).toMatchObject({
			revision: 5,
			time_zone: "America/Bogota",
		});
		expect(zoneText()).toBe("America/Bogota (UTC-5)");
		expect(note("Time zone")).toBe("Saved");
	});

	it("keeps the last of two quick selections: one request at a time, the second one after the answer at the new revision", async () => {
		const server = fakeServer();
		const service = servePreferences(server, STORED);
		const held = gate();
		let sent = 0;
		server.onChange("/preferences", (body) => {
			sent += 1;
			if (sent === 1) return held.answer();
			service.value = {
				...(body as OwnerPreferences),
				revision: (body as OwnerPreferences).revision + 1,
			};
			return service.value;
		});
		await mount("/owner/profile", { server });
		await pickZone("Madrid");
		expect(note("Time zone")).toBe("Saving…");
		// The control is not blocked while the save runs, as the theme and the language.
		expect(blocked(zoneInput())).toBe(false);
		await pickZone("bogota");
		await pickZone("tokyo");
		expect(server.changes).toHaveLength(1);
		expect(zoneText()).toBe("Asia/Tokyo (UTC+9)");
		service.value = { ...STORED, revision: 5, time_zone: "Europe/Madrid" };
		await act(async () => held.open(service.value));
		await settle();
		// One more request holds the last choice only. The choice between is never sent.
		expect(server.changes.map((change) => change.body)).toEqual([
			{ ...STORED, time_zone: "Europe/Madrid" },
			{ ...STORED, revision: 5, time_zone: "Asia/Tokyo" },
		]);
		expect(service.value).toEqual({
			...STORED,
			revision: 6,
			time_zone: "Asia/Tokyo",
		});
		expect(zoneText()).toBe("Asia/Tokyo (UTC+9)");
		expect(note("Time zone")).toBe("Saved");
	});

	it("follows the composing text of a keyboard that composes Latin text, at each step", async () => {
		const { server } = await profile();
		const input = zoneInput();
		await focus(input);
		expect(zoneOptions().length).toBeGreaterThan(100);
		// The input that has the focus holds no text of the choice: a composition starts empty.
		expect(input.value).toBe("");
		expect(input.placeholder).toBe("Asia/Kolkata (UTC+5:30)");
		await act(async () => {
			input.dispatchEvent(
				new CompositionEvent("compositionstart", { bubbles: true, data: "" }),
			);
		});
		const before = input.value;
		await compose(input, before, "T");
		expect(input.value).toBe("T");
		await compose(input, before, "Tok");
		expect(zoneOptions()).toContain("Asia/Tokyo UTC+9");
		expect(zoneOptions().length).toBeLessThan(10);
		await compose(input, before, "Tokyo");
		expect(input.value).toBe("Tokyo");
		expect(zoneOptions()).toEqual(["Asia/Tokyo UTC+9"]);
		expect(zoneSaid()).toEqual(["1 time zone."]);
		// Enter and the arrows belong to the composition while it runs.
		for (const key of ["Enter", "ArrowDown", "Escape"]) {
			const event = await composingKey(input, key);
			expect(event.defaultPrevented).toBe(false);
		}
		expect(server.changes).toEqual([]);
		expect(zoneOptions()).toEqual(["Asia/Tokyo UTC+9"]);
		await act(async () => {
			input.dispatchEvent(
				new CompositionEvent("compositionend", {
					bubbles: true,
					data: "Tokyo",
				}),
			);
		});
		await settle();
		expect(input.value).toBe("Tokyo");
		expect(zoneOptions()).toEqual(["Asia/Tokyo UTC+9"]);
		// Enter after the composition selects.
		await press("Enter", input);
		expect(server.changes[0]?.body).toMatchObject({ time_zone: "Asia/Tokyo" });
	});

	it("starts a new search with a composition right after a choice", async () => {
		const { server } = await profile();
		const input = zoneInput();
		await focus(input);
		await keyIn(input, "Madrid");
		await press("Enter", input);
		expect(server.changes).toHaveLength(1);
		// The focus stays. The choice shows, and the input holds no text of it.
		expect(document.activeElement).toBe(input);
		expect(input.value).toBe("");
		expect(input.placeholder).toBe("Europe/Madrid (UTC+1)");
		await compose(input, input.value, "Li");
		await compose(input, "", "Lima");
		expect(input.value).toBe("Lima");
		expect(zoneOptions()).toEqual(["America/Lima UTC-5"]);
		// A key with the code 229 is a key of the composition, also without the flag.
		const event = new KeyboardEvent("keydown", {
			key: "Enter",
			keyCode: 229,
			bubbles: true,
			cancelable: true,
		});
		await act(async () => {
			input.dispatchEvent(event);
		});
		await settle();
		expect(server.changes).toHaveLength(1);
		expect(zoneOptions()).toEqual(["America/Lima UTC-5"]);
	});

	it("shows the choice as the text of the input again when the focus leaves", async () => {
		await profile();
		const input = zoneInput();
		await focus(input);
		await keyIn(input, "Madrid");
		await act(async () => {
			input.blur();
		});
		await settle();
		expect(input.value || input.placeholder).toBe("Asia/Kolkata (UTC+5:30)");
	});

	it("says in the list and in a live region that a search has no match", async () => {
		const { server } = await profile();
		await type(zoneInput(), "No Such Place");
		expect(allByRole("option")).toEqual([]);
		expect(
			textOf(part("Time zone").querySelector(".vw-zone-pop") as Element),
		).toBe("No time zone matches «No Such Place».");
		expect(zoneSaid()).toEqual(["No time zone matches «No Such Place»."]);
		await press("Enter", zoneInput());
		expect(server.changes).toEqual([]);
		await type(zoneInput(), "bogo");
		expect(zoneSaid()).toEqual(["1 time zone."]);
		await press("Escape", zoneInput());
		expect(zoneSaid()).toEqual([""]);
	});

	it("saves the device entry as no time zone, and UTC by its name", async () => {
		const { server } = await profile();
		await pickZone("same as");
		expect(server.changes[0]?.body).toMatchObject({
			revision: 4,
			time_zone: null,
		});
		expect(zoneText()).toBe(`Same as this device (${DEVICE_ZONE})`);
		await pickZone("utc");
		expect(server.changes[1]?.body).toMatchObject({
			revision: 5,
			time_zone: "UTC",
		});
		expect(zoneText()).toBe("UTC");
		// The selected value sends nothing.
		await pickZone("utc");
		expect(server.changes).toHaveLength(2);
	});

	it("returns to the earlier choice and says why when the save fails", async () => {
		const { server } = await profile();
		server.failAll({ kind: "offline" });
		await pickZone("Madrid");
		expect(server.changes).toHaveLength(1);
		expect(zoneText()).toBe("Asia/Kolkata (UTC+5:30)");
		expect(note("Time zone")).toBe(
			"Not saved. You are offline. Nothing changed. Try again when you have a connection.",
		);
	});

	it("closes an open list and sends nothing while the stored value is not known", async () => {
		const { server, service } = await profile();
		const held = gate();
		server.onChange("/preferences", () => failed({ kind: "unknown" }));
		server.onRead("/preferences", held.answer);
		await focus(zoneInput());
		expect(zoneOptions().length).toBeGreaterThan(100);
		await pickZone("Madrid");
		expect(server.changes).toHaveLength(1);
		// The read of the stored value runs: the input is blocked and has no list.
		expect(blocked(zoneInput())).toBe(true);
		await pickZone("bogota");
		await press("ArrowDown", zoneInput());
		expect(allByRole("option")).toEqual([]);
		expect(server.changes).toHaveLength(1);
		await act(async () => held.open(service.value));
		await settle();
		expect(blocked(zoneInput())).toBe(false);
		expect(zoneText()).toBe("Asia/Kolkata (UTC+5:30)");
		// The list that the block closed does not open again by itself.
		expect(allByRole("option")).toEqual([]);
		expect(zoneInput().getAttribute("aria-expanded")).toBe("false");
	});

	it("shows the texts of the control in Spanish", async () => {
		await profile({ ...STORED, language: "es" });
		await type(zoneInput("Zona horaria"), "Madrid");
		expect(byRole("listbox", "Zona horaria")).toBeTruthy();
		const said = () =>
			Array.from(
				part("Zona horaria").querySelectorAll('.vw-zone [role="status"]'),
				textOf,
			);
		expect(said()).toEqual(["1 zona horaria."]);
		await type(zoneInput("Zona horaria"), "zzz");
		expect(said()).toEqual(["Ninguna zona horaria coincide con «zzz»."]);
	});

	it("shows the time of an export in the time zone of the owner, below a title without UTC", async () => {
		const server = fakeServer();
		servePreferences(server, STORED);
		await mount("/owner/exports", { server });
		/** Give the titles of the columns of the table. */
		const heads = () =>
			Array.from(document.querySelectorAll("thead th"), textOf);
		const titles = heads();
		expect(titles).toContain("Created");
		expect(titles.join(" ")).not.toContain("UTC");
		// 11:00 UTC is 16:30 in India.
		expect(textOf(document.body)).toContain("2026-01-15 16:30");
		document.documentElement.lang = "es";
		const spanish = fakeServer();
		servePreferences(spanish, { ...STORED, language: "es" });
		await mount("/owner/exports", { server: spanish });
		expect(heads()).toContain("Creada");
	});

	it("says that this browser does not know a stored time zone, and shows the device time", async () => {
		const server = fakeServer();
		servePreferences(server, { ...STORED, time_zone: "Mars/Olympus_Mons" });
		await mount("/owner/activity", { server });
		expect(textOf(rowOf("40"))).toContain("2026-01-15 11:58");
		await click(byRole("link", /^Profile/, byRole("navigation")));
		expect(zoneText()).toBe("Mars/Olympus_Mons");
		// The stored name stays in the list, so the owner sees what is selected.
		await focus(zoneInput());
		expect(zoneOptions().slice(0, 3)).toEqual([
			`Same as this device (${DEVICE_ZONE})`,
			"UTC",
			"Mars/Olympus_Mons",
		]);
		expect(activeOption()).toBe("Mars/Olympus_Mons");
		expect(textOf(part("Time zone"))).toContain(
			"This browser does not know this time zone. It shows the device time.",
		);
	});

	it("shows no such message for a time zone that the browser knows", async () => {
		await profile();
		expect(textOf(part("Time zone"))).not.toContain("does not know");
	});

	it("shows each time of another screen in the time zone of the owner, and names it one time", async () => {
		const server = fakeServer();
		servePreferences(server, STORED);
		await mount("/owner/activity", { server });
		// The fixture change is at 11:58 UTC, which is 17:28 in India.
		expect(textOf(rowOf("40"))).toContain("2026-01-15 17:28");
		expect(mainText()).not.toMatch(/\d\d:\d\d UTC/);
		expect(mainText()).toMatch(/Updated \d\d:\d\d GMT\+5:30/);
		expect(mainText().match(/GMT\+5:30/g)).toHaveLength(1);
	});

	it("shows the times of the device without a time zone name", async () => {
		const server = fakeServer();
		servePreferences(server, { ...STORED, time_zone: null });
		await mount("/owner/activity", { server });
		expect(mainText()).toMatch(/Updated \d\d:\d\d(?! UTC| GMT)/);
		expect(textOf(rowOf("40"))).not.toMatch(/UTC|GMT/);
	});
});

describe("preferences that another device changed", () => {
	it("arrive when the window gets the focus, without a change of this console", async () => {
		const { server, service } = await profile();
		service.value = { ...STORED, revision: 5, theme: "alba", language: "es" };
		await act(async () => {
			window.dispatchEvent(new Event("focus"));
		});
		await settle();
		expect(server.preferenceReads).toHaveLength(2);
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe("alba");
		expect(byRole("heading", "Perfil")).toBeTruthy();
		expect(byRole("button", "Alba").getAttribute("aria-pressed")).toBe("true");
		expect(server.changes).toEqual([]);
	});

	it("arrive at the poll interval of the application, on each screen", async () => {
		const server = fakeServer();
		const service = servePreferences(server, STORED);
		await mount("/owner/exports", { server, pollInterval: 40 });
		service.value = { ...STORED, revision: 5, theme: "nova" };
		for (
			let turn = 0;
			turn < 60 &&
			document.documentElement.getAttribute("data-vw-theme") !== "nova";
			turn += 1
		)
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 20));
			});
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe("nova");
		expect(server.changes).toEqual([]);
	});
});

describe("device options of the profile", () => {
	it("keeps the device view in this browser, sends nothing and shows it on the Overview", async () => {
		const { server } = await profile();
		await click(byRole("button", "Large rings"));
		expect(localStorage.getItem("vw-sync-view")).toBe("large");
		expect(pressed("Device view")).toEqual(["Large rings"]);
		expect(note("Device view")).toBe("Saved in this browser");
		expect(server.changes).toEqual([]);
		await click(byRole("link", "Overview"));
		expect(document.querySelector(".vw-devices")?.className).toBe(
			"vw-devices vw-devices--large",
		);
	});

	it("shows each theme with its own two colors", async () => {
		const sheet = document.createElement("style");
		sheet.textContent = STYLESHEET;
		document.head.append(sheet);
		await profile();
		const previews = Array.from(
			document.querySelectorAll<HTMLElement>("#vw-main .vw-swatch"),
		);
		expect(previews.map((preview) => preview.dataset.vwTheme)).toEqual(
			THEMES.map((theme) => theme.id),
		);
		for (const preview of previews) {
			const theme = THEMES.find(
				(entry) => entry.id === preview.dataset.vwTheme,
			);
			const style = getComputedStyle(preview);
			// An absent token makes the gradient not valid, and the preview has no color.
			expect([
				style.getPropertyValue("--vw-swatch-a").trim(),
				style.getPropertyValue("--vw-swatch-b").trim(),
			]).toEqual(theme?.swatch);
		}
		sheet.remove();
	});

	it("shows the themes in three columns on a wide window, and gives each control a 44 px target at each width", () => {
		expect(STYLESHEET).toContain(
			"@media (min-width:1051px){.vw-pref:has(.vw-palette){max-width:780px}\n.vw-pref .vw-palette{grid-template-columns:repeat(3,1fr)}}",
		);
		expect(STYLESHEET).toContain(
			".vw-pref .vw-btn,.vw-pref :is(.vw-select,.vw-input){min-height:var(--vw-tap)}",
		);
		// An option of the time zone list is a touch target on a phone and on a touch screen.
		expect(STYLESHEET).toMatch(
			/@media \(pointer:coarse\),\(max-width:1050px\)\{[^@]*\.vw-zone-opt\{min-height:var\(--vw-tap\)\}/,
		);
		expect(STYLESHEET).toContain("--vw-tap:44px");
	});

	it("has each text in English and in Spanish", () => {
		expect(catalogProblems(TEXTS)).toEqual([]);
	});
});

describe("retired Appearance URL", () => {
	it("opens the Profile and replaces the URL, so the old URL is not in the history", async () => {
		const entries = history.length;
		await mount("/owner/appearance");
		expect(location.pathname).toBe("/owner/profile");
		expect(history.length).toBe(entries);
		expect(byRole("heading", "Profile").tagName).toBe("H1");
		expect(
			byRole("link", /^Profile/, byRole("navigation")).getAttribute("href"),
		).toBe("/owner/profile");
	});
});
