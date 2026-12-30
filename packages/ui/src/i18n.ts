/**
 * Interface languages: the registry, the selection from a browser header, and typed text
 * catalogs. Each surface owns its catalog. This module has no text of a surface.
 * @packageDocumentation
 */

/** One interface language. `id` is a lower-case primary language tag. `label` is its own name. */
export interface LocaleDefinition {
	readonly id: string;
	readonly label: string;
}

/**
 * Registered languages. To add one, add a line here and one text object to each catalog.
 * The type check then names each catalog that does not have the new language.
 */
export const LOCALES = [
	{ id: "en", label: "English" },
	{ id: "es", label: "Español" },
] as const satisfies readonly LocaleDefinition[];

/** Id of a registered language. */
export type LocaleId = (typeof LOCALES)[number]["id"];

/** Language of a visitor without a preference that the registry has. Each catalog starts from it. */
export const DEFAULT_LOCALE_ID = "en" satisfies LocaleId;

/** Cookie that holds the language that the owner selected. Its value is a `LocaleId`. */
export const LOCALE_COOKIE = "vw-locale";

/** Number of characters of an `Accept-Language` header that the selection reads. */
const HEADER_LIMIT = 512;

/** Tell if `id` is the id of a registered language. A value from a cookie or a header is not trusted. */
export function isLocaleId(id: unknown): boolean {
	return LOCALES.some((locale) => locale.id === id);
}

/** Find a registered language by id. */
export function findLocale(id: unknown): LocaleDefinition | undefined {
	return LOCALES.find((locale) => locale.id === id);
}

/**
 * Select the language for an `Accept-Language` header. The match uses the primary subtag and
 * has no regard to case. The highest quality wins, and the first of two equal qualities wins.
 * A quality of zero, a bad quality and an unknown language do not count. The header is not
 * trusted, so the function reads only its first 512 characters. No match gives the default.
 */
export function negotiateLocale(header: string | null | undefined): LocaleId {
	let best: LocaleId = DEFAULT_LOCALE_ID;
	let bestQuality = 0;
	for (const part of (header ?? "").slice(0, HEADER_LIMIT).split(",")) {
		const [range = "", ...parameters] = part.trim().split(";");
		const primary = range.trim().toLowerCase().split("-")[0];
		const locale = LOCALES.find((item) => item.id === primary);
		if (!locale) continue;
		const quality = qualityOf(parameters);
		if (quality > bestQuality) {
			best = locale.id;
			bestQuality = quality;
		}
	}
	return best;
}

/** Quality of one language range, from 0 to 1. No `q` parameter gives 1. A bad value gives 0. */
function qualityOf(parameters: readonly string[]): number {
	const parameter = parameters
		.map((item) => item.trim())
		.find((item) => item.toLowerCase().startsWith("q="));
	if (parameter === undefined) return 1;
	const text = parameter.slice(2);
	if (!/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(text)) return 0;
	return Number(text);
}

/** Texts of one surface in each registered language, with the same keys in each language. */
export type Catalog<Key extends string = string> = Readonly<
	Record<LocaleId, Readonly<Record<Key, string>>>
>;

/**
 * Make a catalog from the default-language texts and the other languages. The type check
 * refuses a language with a missing or an unknown key. `catalogProblems` checks the rest.
 */
export function defineCatalog<const Texts extends Record<string, string>>(
	defaults: Texts,
	others: {
		readonly [Locale in Exclude<LocaleId, typeof DEFAULT_LOCALE_ID>]: {
			readonly [Key in keyof Texts]: string;
		};
	},
): Catalog<keyof Texts & string> {
	return { [DEFAULT_LOCALE_ID]: defaults, ...others } as Catalog<
		keyof Texts & string
	>;
}

/** Pattern of a placeholder such as `{name}` in a catalog text. */
const PLACEHOLDER = /\{([a-zA-Z][a-zA-Z0-9]*)\}/g;

/**
 * Give the text of `key` in `locale`, with each `{name}` replaced by its value. A placeholder
 * without a value stays as it is. A placeholder inside a value is not read. The result is plain
 * text: the caller must escape it for HTML or use it as a text node.
 */
export function translate<Key extends string>(
	catalog: Catalog<Key>,
	locale: LocaleId,
	key: Key,
	values: Readonly<Record<string, string | number>> = {},
): string {
	return catalog[locale][key].replace(PLACEHOLDER, (match, name: string) =>
		Object.hasOwn(values, name) ? String(values[name]) : match,
	);
}

/**
 * Select the text for a count by the plural rule of the language. `other` is the fallback of
 * each category that `forms` does not have.
 */
export function selectPlural(
	locale: LocaleId,
	count: number,
	forms: Readonly<
		{ other: string } & Partial<Record<Intl.LDMLPluralRule, string>>
	>,
): string {
	return forms[new Intl.PluralRules(locale).select(count)] ?? forms.other;
}

/** Placeholders of a text, in order and without repeats. */
function placeholdersOf(text: string): string {
	return [...new Set([...text.matchAll(PLACEHOLDER)].map((match) => match[1]))]
		.sort()
		.join(",");
}

/**
 * List the problems of a catalog, as `locale.key: problem`. The problems are: a key that a
 * language does not have, a key that the default language does not have, an empty text, and
 * placeholders that differ from the default language. A test of each surface must get `[]`.
 */
export function catalogProblems(catalog: Catalog): string[] {
	const defaults = catalog[DEFAULT_LOCALE_ID];
	const problems: string[] = [];
	for (const { id } of LOCALES) {
		const texts: Readonly<Record<string, string>> | undefined = catalog[id];
		const keys = new Set([
			...Object.keys(defaults),
			...Object.keys(texts ?? {}),
		]);
		for (const key of [...keys].sort()) {
			const text = texts?.[key];
			const base = defaults[key];
			if (base === undefined) problems.push(`${id}.${key}: not in en`);
			else if (text === undefined) problems.push(`${id}.${key}: missing`);
			else if (text.trim() === "") problems.push(`${id}.${key}: empty text`);
			else if (placeholdersOf(text) !== placeholdersOf(base)) {
				problems.push(`${id}.${key}: placeholders differ from en`);
			}
		}
	}
	return problems;
}
