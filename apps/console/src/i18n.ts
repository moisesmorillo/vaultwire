/**
 * Translation of console texts: one translator for each language and the context that gives the
 * current one to each component.
 * @packageDocumentation
 */
import { TEXTS, type TextKey } from "@console/texts";
import {
	DEFAULT_LOCALE_ID,
	type LocaleId,
	selectPlural,
	translate,
} from "@vaultwire/ui";
import { createContext } from "preact";
import { useContext } from "preact/hooks";

/** Values for the placeholders of one text. */
export type TextValues = Readonly<Record<string, string | number>>;

/** Base of a counted text: the key without its `.one` or `.other` end. */
export type PluralKey = {
	[Key in TextKey]: Key extends `${infer Base}.other` ? Base : never;
}[TextKey];

/** Gives console texts in one language. The results are plain text for text nodes. */
export interface Translator {
	/** Language of the texts. */
	readonly locale: LocaleId;
	/** Give the text of `key` with each placeholder replaced by its value. */
	t(key: TextKey, values?: TextValues): string;
	/** Give the form of a counted text for `count`. The text gets `count` as a placeholder. */
	plural(base: PluralKey, count: number, values?: TextValues): string;
	/** Tell if the catalog has `key`. Use it before a key made from server data. */
	has(key: string): key is TextKey;
}

/** Make the translator of one language. */
export function createTranslator(locale: LocaleId): Translator {
	return {
		locale,
		t: (key, values) => translate(TEXTS, locale, key, values),
		plural: (base, count, values) => {
			const key = selectPlural(locale, count, {
				one: `${base}.one`,
				other: `${base}.other`,
			}) as TextKey;
			return translate(TEXTS, locale, key, { count, ...values });
		},
		has: (key): key is TextKey => Object.hasOwn(TEXTS[locale], key),
	};
}

/** Context of the current translator. The default is English. */
export const TranslatorContext = createContext<Translator>(
	createTranslator(DEFAULT_LOCALE_ID),
);

/** Give the translator of the current language. */
export function useTranslator(): Translator {
	return useContext(TranslatorContext);
}
