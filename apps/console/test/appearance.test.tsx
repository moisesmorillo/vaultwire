import { STYLESHEET } from "@console/stylesheet";
import {
	allByRole,
	byRole,
	click,
	mainText,
	mount,
} from "@console/test-fixtures/mount";
import { TEXTS } from "@console/texts";
import { catalogProblems, THEMES } from "@vaultwire/ui";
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

/** The pressed button of a named group. */
function pressed(group: string): string[] {
	return Array.from(
		document.querySelectorAll(
			`[role="group"][aria-label="${group}"] [aria-pressed="true"]`,
		),
		(button) => button.textContent ?? "",
	);
}

describe("appearance screen", () => {
	it("offers the six themes, the system match, the three device views and the two languages", async () => {
		await mount("/owner/appearance");
		expect(byRole("heading", "Appearance").tagName).toBe("H1");
		expect(mainText()).toContain(
			"The theme, the device view and the language stay in this browser.",
		);
		const themes = byRole("heading", "Theme").closest("section") as HTMLElement;
		expect(
			allByRole("button", undefined, themes).map((button) =>
				button.textContent?.trim(),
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
		expect(pressed("Device view")).toEqual(["Compact rings"]);
		expect(pressed("Language")).toEqual(["English"]);
	});

	it("shows the system match as selected when no theme is saved", async () => {
		await mount("/owner/appearance");
		expect(
			byRole("button", /^Match the system/).getAttribute("aria-pressed"),
		).toBe("true");
		expect(byRole("button", "Nox").getAttribute("aria-pressed")).toBe("false");
	});

	it.each(THEMES.map((theme) => [theme.id, theme.label] as const))(
		"applies the theme %s at once and keeps it in a cookie",
		async (id, label) => {
			await mount("/owner/appearance");
			await click(byRole("button", label));
			expect(document.documentElement.getAttribute("data-vw-theme")).toBe(id);
			expect(document.cookie).toContain(`vw-theme=${id}`);
			expect(byRole("button", label).getAttribute("aria-pressed")).toBe("true");
			expect(byRole("status").textContent).toBe(
				"The appearance is saved in this browser.",
			);
		},
	);

	it("returns to the system match and removes the theme cookie", async () => {
		await mount("/owner/appearance");
		await click(byRole("button", "Argus"));
		await click(byRole("button", /^Match the system/));
		expect(document.documentElement.hasAttribute("data-vw-theme")).toBe(false);
		expect(document.cookie).not.toContain("vw-theme=");
	});

	it("shows each theme with its own two colors", async () => {
		await mount("/owner/appearance");
		expect(
			Array.from(document.querySelectorAll(".vw-swatch"), (swatch) =>
				swatch.getAttribute("data-vw-theme"),
			),
		).toEqual(THEMES.map((theme) => theme.id));
	});

	it("changes the language at once, on the document and in each text", async () => {
		await mount("/owner/appearance");
		await click(byRole("button", "Español"));
		expect(document.documentElement.lang).toBe("es");
		expect(document.cookie).toContain("vw-locale=es");
		expect(byRole("heading", "Apariencia").tagName).toBe("H1");
		expect(byRole("link", "Resumen")).toBeTruthy();
		expect(byRole("status").textContent).toBe(
			"La apariencia se guardó en este navegador.",
		);
		expect(document.title).toBe(
			"Apariencia · Vaultwire · Consola del propietario",
		);
		await click(byRole("button", "English"));
		expect(document.documentElement.lang).toBe("en");
		expect(byRole("heading", "Appearance")).toBeTruthy();
	});

	it("keeps the device view for the Overview", async () => {
		await mount("/owner/appearance");
		await click(byRole("button", "Large rings"));
		expect(localStorage.getItem("vw-sync-view")).toBe("large");
		await click(byRole("link", "Overview"));
		expect(document.querySelector(".vw-devices")?.className).toBe(
			"vw-devices vw-devices--large",
		);
	});

	it("starts with the theme and the language that the Worker set on the document", async () => {
		document.documentElement.lang = "es";
		document.documentElement.setAttribute("data-vw-theme", "rose-pine");
		await mount("/owner/appearance");
		expect(byRole("button", "Rosé Pine").getAttribute("aria-pressed")).toBe(
			"true",
		);
		expect(pressed("Idioma")).toEqual(["Español"]);
	});

	it("sends no request other than the session", async () => {
		const { server } = await mount("/owner/appearance");
		await click(byRole("button", "Nova"));
		expect(server.reads).toEqual(["/session"]);
		expect(server.changes).toEqual([]);
	});

	it("has each text in English and in Spanish", () => {
		expect(catalogProblems(TEXTS)).toEqual([]);
	});

	it("gives each theme preview the two colors of its theme as computed values", async () => {
		const sheet = document.createElement("style");
		sheet.textContent = STYLESHEET;
		document.head.append(sheet);
		await mount("/owner/appearance");
		const previews = Array.from(
			document.querySelectorAll<HTMLElement>("#vw-main .vw-swatch"),
		);
		expect(previews).toHaveLength(THEMES.length);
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
});
