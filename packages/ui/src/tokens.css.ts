/**
 * Design tokens as CSS custom properties. Color tokens come from the theme registry.
 * The other tokens are the same in every theme.
 * @packageDocumentation
 */
import {
	DEFAULT_DARK_THEME_ID,
	DEFAULT_LIGHT_THEME_ID,
	findTheme,
	THEME_COLOR_ROLES,
	type ThemeDefinition,
} from "@ui/themes/registry";

/**
 * Tokens that mix theme colors. They must be declared on the element that holds the theme
 * colors, because a custom property resolves `var()` where it is declared.
 */
export const DERIVED_TOKEN_NAMES = [
	"--vw-hair",
	"--vw-edge",
	"--vw-wash",
	"--vw-ice",
	"--vw-series-1",
	"--vw-series-2",
] as const;

/**
 * Tokens that a single element sets as an input of a component. No sheet declares them.
 * `progress` is a percentage for a measured dial or track. `actor` colors one timeline event.
 * `swatch-a` and `swatch-b` are the two colors of a theme preview.
 */
export const INPUT_TOKEN_NAMES = [
	"--vw-progress",
	"--vw-actor",
	"--vw-swatch-a",
	"--vw-swatch-b",
] as const;

/**
 * Theme-independent tokens and the derived color tokens, as declarations without a selector.
 * `hair` is a hairline border. `edge` is the border of a form control, with a contrast of 3 or
 * more with the surface around it. `wash` is a faint fill and `ice` an accent-tinted fill.
 * `series-1` and `series-2` are the colors of the first and the second series of a chart.
 * `light-N` and `dark-N` are white and black at N percent opacity, for sheen and shadow.
 * `cell-x` is the inline padding of a table cell, which a metric above a table also has.
 */
export const BASE_TOKENS_CSS = [
	"--vw-hair:color-mix(in srgb,var(--vw-fg) 14%,transparent)",
	"--vw-edge:color-mix(in srgb,var(--vw-muted) 72%,transparent)",
	"--vw-wash:color-mix(in srgb,var(--vw-fg) 6%,transparent)",
	"--vw-ice:color-mix(in srgb,var(--vw-accent) 12%,transparent)",
	"--vw-series-1:var(--vw-info)",
	"--vw-series-2:var(--vw-highlight)",
	"--vw-light-6:rgb(255 255 255/.06)",
	"--vw-light-9:rgb(255 255 255/.09)",
	"--vw-light-13:rgb(255 255 255/.13)",
	"--vw-light-26:rgb(255 255 255/.26)",
	"--vw-light-29:rgb(255 255 255/.29)",
	"--vw-light-33:rgb(255 255 255/.33)",
	"--vw-light-40:rgb(255 255 255/.4)",
	"--vw-light-60:rgb(255 255 255/.6)",
	"--vw-light-66:rgb(255 255 255/.66)",
	"--vw-light-100:rgb(255 255 255)",
	"--vw-dark-3:rgb(0 0 0/.03)",
	"--vw-dark-7:rgb(0 0 0/.07)",
	"--vw-dark-13:rgb(0 0 0/.13)",
	"--vw-dark-20:rgb(0 0 0/.2)",
	"--vw-dark-27:rgb(0 0 0/.27)",
	"--vw-dark-33:rgb(0 0 0/.33)",
	"--vw-dark-40:rgb(0 0 0/.4)",
	"--vw-dark-45:rgb(0 0 0/.45)",
	'--vw-font-sans:-apple-system,BlinkMacSystemFont,"Inter","Segoe UI",Arial,sans-serif',
	"--vw-font-mono:ui-monospace,SFMono-Regular,Consolas,monospace",
	"--vw-text-xs:12px",
	"--vw-text-sm:13px",
	"--vw-text-md:14px",
	"--vw-text-base:15px",
	"--vw-text-lg:17px",
	"--vw-text-h2:clamp(20px,1.75vw,26px)",
	"--vw-text-h1:clamp(29px,2.8vw,43px)",
	"--vw-radius-sm:8px",
	"--vw-radius-md:10px",
	"--vw-radius-lg:16px",
	"--vw-radius-xl:22px",
	"--vw-radius-side:32px",
	"--vw-blur:24px",
	"--vw-ease:.15s",
	"--vw-side-width:clamp(212px,17.5vw,274px)",
	"--vw-tap:44px",
	"--vw-cell-x:12px",
].join(";");

/** Color declarations of one theme, without a selector. */
function themeDeclarations(theme: ThemeDefinition): string {
	return [
		...THEME_COLOR_ROLES.map((role) => `--vw-${role}:${theme.colors[role]}`),
		...theme.categories.map(
			(color, index) => `--vw-category-${index + 1}:${color}`,
		),
		`color-scheme:${theme.scheme}`,
	].join(";");
}

/** One rule that sets the color tokens and the color scheme of `theme` on `selector`. */
export function renderThemeCss(
	theme: ThemeDefinition,
	selector: string,
): string {
	return `${selector}{${themeDeclarations(theme)}}`;
}

/** Return a registered default theme. Throws when the registry lost it, which a test prevents. */
function defaultTheme(id: string): ThemeDefinition {
	const theme = findTheme(id);
	if (!theme) throw new Error(`Default theme is not registered: ${id}`);
	return theme;
}

/**
 * Rules for an element without a selected theme: the dark default, and the light default when
 * the system prefers a light scheme. `root` is the selector of the element that holds the tokens.
 */
export function renderDefaultThemeCss(root: string): string {
	const dark = defaultTheme(DEFAULT_DARK_THEME_ID);
	const light = defaultTheme(DEFAULT_LIGHT_THEME_ID);
	return `${renderThemeCss(dark, root)}@media (prefers-color-scheme: light){${renderThemeCss(light, `${root}:not([data-vw-theme])`)}}`;
}
