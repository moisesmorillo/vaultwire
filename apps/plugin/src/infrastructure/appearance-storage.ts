import { isThemeId } from "@vaultwire/ui";
import type { App } from "obsidian";

/**
 * Device-only key of the selected theme. It is in vault local storage, not in data.json, so a
 * theme selection does not sync to other devices.
 */
const THEME_STORAGE_KEY = "vaultwire:theme:v1";

/**
 * Reads the theme that the owner selected on this device. Returns the id of a registered theme,
 * or null for "Match Obsidian". An absent, removed or unknown value also gives null, and so does
 * a host whose storage read fails, because a theme is never a reason to break the settings tab.
 */
export function readThemePreference(app: App): string | null {
	try {
		const value: unknown = app.loadLocalStorage(THEME_STORAGE_KEY);
		return typeof value === "string" && isThemeId(value) ? value : null;
	} catch {
		return null;
	}
}

/**
 * Saves the theme of this device, or removes the selection when `theme` is null. Throws when
 * `theme` is not a registered theme id, before it writes, and when the host write fails.
 */
export async function saveThemePreference(
	app: App,
	theme: string | null,
): Promise<void> {
	if (theme !== null && !isThemeId(theme))
		throw new Error("Theme is not registered");
	await app.saveLocalStorage(THEME_STORAGE_KEY, theme);
}
