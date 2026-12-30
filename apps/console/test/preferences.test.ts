import {
	readPreferences,
	SYNC_VIEW_KEY,
	savePreferences,
} from "@console/preferences";
import { beforeEach, describe, expect, it } from "vitest";

describe("appearance preferences", () => {
	beforeEach(() => {
		document.documentElement.removeAttribute("data-vw-theme");
		document.documentElement.lang = "";
		localStorage.clear();
	});

	it("reads the theme and the language that the Worker set on the document", () => {
		document.documentElement.setAttribute("data-vw-theme", "argus");
		document.documentElement.lang = "es";
		localStorage.setItem(SYNC_VIEW_KEY, "large");
		expect(readPreferences(document, localStorage)).toEqual({
			theme: "argus",
			locale: "es",
			view: "large",
		});
	});

	it("gives the defaults for values that are not registered", () => {
		document.documentElement.setAttribute("data-vw-theme", "neon");
		document.documentElement.lang = "fr";
		localStorage.setItem(SYNC_VIEW_KEY, "pie");
		expect(readPreferences(document, localStorage)).toEqual({
			theme: null,
			locale: "en",
			view: "compact",
		});
	});

	it("applies a change to the document and keeps it for the next visit", () => {
		savePreferences(document, localStorage, {
			theme: "nova",
			locale: "es",
			view: "bars",
		});
		expect(document.documentElement.getAttribute("data-vw-theme")).toBe("nova");
		expect(document.documentElement.lang).toBe("es");
		expect(document.cookie).toContain("vw-theme=nova");
		expect(document.cookie).toContain("vw-locale=es");
		expect(readPreferences(document, localStorage).view).toBe("bars");
	});

	it("removes the theme attribute and cookie to follow the system", () => {
		savePreferences(document, localStorage, {
			theme: "nova",
			locale: "en",
			view: "compact",
		});
		savePreferences(document, localStorage, {
			theme: null,
			locale: "en",
			view: "compact",
		});
		expect(document.documentElement.hasAttribute("data-vw-theme")).toBe(false);
		expect(document.cookie).not.toContain("vw-theme");
	});

	it("works when the browser blocks storage", () => {
		const blocked = {
			/** Refuse the read, as a browser with blocked storage does. */
			getItem() {
				throw new Error("blocked");
			},
			/** Refuse the write, as a browser with blocked storage does. */
			setItem() {
				throw new Error("blocked");
			},
		} as unknown as Storage;
		expect(readPreferences(document, blocked).view).toBe("compact");
		expect(() =>
			savePreferences(document, blocked, {
				theme: null,
				locale: "en",
				view: "large",
			}),
		).not.toThrow();
		expect(readPreferences(document, null).view).toBe("compact");
	});
});
