/**
 * Appearance preferences of the owner: theme, language and device view. They stay in the
 * browser. The theme and the language are cookies, so the Worker applies them to the document
 * before the first paint. The device view is local storage, because only the application reads it.
 * @packageDocumentation
 */
import {
	DEFAULT_LOCALE_ID,
	isLocaleId,
	isThemeId,
	LOCALE_COOKIE,
	type LocaleId,
	THEME_COOKIE,
} from "@vaultwire/ui";

/** The three views of the device indicators. */
export const SYNC_VIEWS = ["bars", "compact", "large"] as const;

/** One view of the device indicators. */
export type SyncView = (typeof SYNC_VIEWS)[number];

/** View of the reference look. */
export const DEFAULT_SYNC_VIEW: SyncView = "compact";

/** Local storage key of the device view. */
export const SYNC_VIEW_KEY = "vw-sync-view";

/** Lifetime of a preference cookie in seconds: one year. */
const COOKIE_SECONDS = 31_536_000;

/** Appearance preferences. */
export interface Preferences {
	/** Id of the selected theme. `null` follows the color scheme of the system. */
	readonly theme: string | null;
	/** Interface language. */
	readonly locale: LocaleId;
	/** View of the device indicators. */
	readonly view: SyncView;
}

/** Tell if a value is a device view. */
function isSyncView(value: unknown): value is SyncView {
	return SYNC_VIEWS.some((view) => view === value);
}

/** Read from storage. A browser that blocks storage gives `null`. */
function readStored(storage: Storage | null, key: string): string | null {
	try {
		return storage?.getItem(key) ?? null;
	} catch {
		return null;
	}
}

/**
 * Read the preferences that the document shows. The Worker set the theme and the language on
 * the root element from validated cookies, so the document is the source. A value that is not
 * registered gives the default.
 */
export function readPreferences(
	document: Document,
	storage: Storage | null,
): Preferences {
	const root = document.documentElement;
	const theme = root.getAttribute("data-vw-theme");
	const stored = readStored(storage, SYNC_VIEW_KEY);
	return {
		theme: isThemeId(theme) ? theme : null,
		locale: isLocaleId(root.lang) ? (root.lang as LocaleId) : DEFAULT_LOCALE_ID,
		view: isSyncView(stored) ? stored : DEFAULT_SYNC_VIEW,
	};
}

/** Write or remove one preference cookie for every page of the service. */
function writeCookie(
	document: Document,
	name: string,
	value: string | null,
): void {
	const life =
		value === null
			? "Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT"
			: `Max-Age=${COOKIE_SECONDS}`;
	document.cookie = `${name}=${value ?? ""}; Path=/; ${life}; SameSite=Lax; Secure`;
}

/**
 * Apply preferences to the document and keep them for the next visit. The values must come from
 * the registries. A browser that blocks storage keeps the view for this visit only.
 */
export function savePreferences(
	document: Document,
	storage: Storage | null,
	preferences: Preferences,
): void {
	const root = document.documentElement;
	if (preferences.theme === null) root.removeAttribute("data-vw-theme");
	else root.setAttribute("data-vw-theme", preferences.theme);
	root.lang = preferences.locale;
	writeCookie(document, THEME_COOKIE, preferences.theme);
	writeCookie(document, LOCALE_COOKIE, preferences.locale);
	try {
		storage?.setItem(SYNC_VIEW_KEY, preferences.view);
	} catch {
		// The view stays in memory for this visit.
	}
}
