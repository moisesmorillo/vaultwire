/**
 * Public surface of the Vaultwire design system: themes, tokens, stylesheets and icons.
 * @packageDocumentation
 */
export {
	CONSOLE_CSS,
	PAGES_CSS,
	PLUGIN_SCOPE,
	renderPluginCss,
} from "@ui/bundles";
export { contrastRatio, relativeLuminance } from "@ui/contrast";
export {
	type Catalog,
	catalogProblems,
	DEFAULT_LOCALE_ID,
	defineCatalog,
	findLocale,
	isLocaleId,
	LOCALE_COOKIE,
	LOCALES,
	type LocaleDefinition,
	type LocaleId,
	negotiateLocale,
	selectPlural,
	translate,
} from "@ui/i18n";
export {
	type ClientFacts,
	type ClientForm,
	clientForm,
	clientIcon,
	formIcon,
	ICON_NAMES,
	ICON_PATHS,
	type IconName,
	iconSvg,
} from "@ui/icons";
export { listRules, listSelectors, scopeCss } from "@ui/scope";
export {
	DEFAULT_DARK_THEME_ID,
	DEFAULT_LIGHT_THEME_ID,
	findTheme,
	isThemeId,
	THEME_COLOR_ROLES,
	THEME_COOKIE,
	THEMES,
	type ThemeColorRole,
	type ThemeDefinition,
} from "@ui/themes/registry";
export {
	BASE_TOKENS_CSS,
	DERIVED_TOKEN_NAMES,
	INPUT_TOKEN_NAMES,
	renderDefaultThemeCss,
	renderThemeCss,
} from "@ui/tokens.css";
