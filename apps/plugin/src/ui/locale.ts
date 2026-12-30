/**
 * Language of the plugin interface. It follows the language of the Obsidian application.
 * @packageDocumentation
 */
import { getLanguage } from "@plugin/obsidian-api";
import { createPluginText, type PluginText } from "@plugin/ui/texts";
import { type LocaleId, negotiateLocale } from "@vaultwire/ui";

/**
 * Language for the plugin texts: the registered language that matches the Obsidian language by
 * its primary subtag, or English. Obsidian gives a code such as `es` or `pt-BR`. A host that
 * gives no usable code also gets English. The function reads the host at each call, so a
 * language change applies when the interface renders again.
 */
export function currentLocale(): LocaleId {
	let language: unknown;
	try {
		language = getLanguage();
	} catch {
		// English is the safe result when the host cannot tell its language.
		return negotiateLocale(null);
	}
	return negotiateLocale(typeof language === "string" ? language : null);
}

/** Texts of the current Obsidian language. See {@link currentLocale}. */
export function currentPluginText(): PluginText {
	return createPluginText(currentLocale());
}
