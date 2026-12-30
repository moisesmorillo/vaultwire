/**
 * Theme and language of a page without script. Both come from the request, so a response
 * that uses them must send {@link PREFERENCE_VARY}.
 * @packageDocumentation
 */
import {
	isLocaleId,
	isThemeId,
	LOCALE_COOKIE,
	type LocaleId,
	negotiateLocale,
	THEME_COOKIE,
} from "@vaultwire/ui";

/** Theme and language that one request selects. */
export interface PagePreferences {
	/** Language of the page texts and of `<html lang>`. */
	locale: LocaleId;
	/**
	 * Identifier of a registered theme, or null. Null sets no theme attribute, so the system
	 * color scheme selects the default pair.
	 */
	theme: string | null;
}

/** `Vary` value of a response that depends on {@link readPagePreferences}. */
export const PREFERENCE_VARY = "Accept-Language, Cookie";

/** Number of characters of a `Cookie` header that the page reads. */
const COOKIE_LIMIT = 4096;

/**
 * Value of the first cookie with `name`, or null. The value is not trusted and not decoded.
 * The function reads a bounded prefix of the header.
 */
function readCookie(header: string | null, name: string): string | null {
	for (const pair of (header ?? "").slice(0, COOKIE_LIMIT).split(";")) {
		const separator = pair.indexOf("=");
		if (separator < 0) continue;
		if (pair.slice(0, separator).trim() === name)
			return pair.slice(separator + 1).trim();
	}
	return null;
}

/**
 * Read the theme and the language of one request. The `vw-theme` cookie selects the theme only
 * when it is the identifier of a registered theme. The `vw-locale` cookie selects the language
 * only when it is a registered language. Otherwise `Accept-Language` selects it. No value of
 * the request reaches the result without a match in a registry.
 */
export function readPagePreferences(headers: Headers): PagePreferences {
	const cookie = headers.get("cookie");
	const theme = readCookie(cookie, THEME_COOKIE);
	const locale = readCookie(cookie, LOCALE_COOKIE);
	return {
		locale: isLocaleId(locale)
			? (locale as LocaleId)
			: negotiateLocale(headers.get("accept-language")),
		theme: isThemeId(theme) ? theme : null,
	};
}
