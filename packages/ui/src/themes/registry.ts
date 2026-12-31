/**
 * The theme registry. To add a theme, add one file beside this one, import it here and add it
 * to {@link THEMES}. Components read only the tokens, so they need no change.
 * @packageDocumentation
 */
import { ALBA } from "@ui/themes/alba";
import { ARGUS } from "@ui/themes/argus";
import { NOVA } from "@ui/themes/nova";
import { NOX } from "@ui/themes/nox";
import { ROSE_PINE } from "@ui/themes/rose-pine";
import { ROSE_PINE_DAWN } from "@ui/themes/rose-pine-dawn";

/**
 * Color roles that every theme defines. Each becomes the custom property `--vw-<role>`.
 * `bg` is the page, `side` the sidebar tint, `panel` a raised surface. `fg` and `muted` are
 * text. `accent` marks focus and selection. `info`, `highlight`, `success`, `warning` and
 * `danger` are state colors that also serve as text on `bg` and `panel`.
 */
export const THEME_COLOR_ROLES = [
	"bg",
	"side",
	"panel",
	"fg",
	"muted",
	"accent",
	"info",
	"highlight",
	"success",
	"warning",
	"danger",
] as const;

/** One color role name of {@link THEME_COLOR_ROLES}. */
export type ThemeColorRole = (typeof THEME_COLOR_ROLES)[number];

/** One selectable palette. Colors are lowercase `#rrggbb`, which the contrast gate needs. */
export interface ThemeDefinition {
	/** Stable kebab-case identifier, stored in preferences and in `data-vw-theme`. */
	readonly id: string;
	/** Name shown in the appearance menu. */
	readonly label: string;
	/** Value of the CSS `color-scheme` property, which also styles native controls. */
	readonly scheme: "dark" | "light";
	/** One value for each color role. */
	readonly colors: Readonly<Record<ThemeColorRole, string>>;
	/**
	 * Colors of the parts of a divided bar, in the order of the parts. Each becomes the custom
	 * property `--vw-category-N`, from 1. See `@ui/themes/categories` for the rule.
	 */
	readonly categories: readonly string[];
	/** Two colors of the menu preview swatch: base, then highlight. */
	readonly swatch: readonly [string, string];
}

/** Every theme, in appearance-menu order. */
export const THEMES: readonly ThemeDefinition[] = [
	NOX,
	NOVA,
	ARGUS,
	ALBA,
	ROSE_PINE,
	ROSE_PINE_DAWN,
];

/** Cookie that holds the theme that the owner selected. Its value is a theme id. */
export const THEME_COOKIE = "vw-theme";

/** Theme used when the system prefers a dark scheme and the user selected none. */
export const DEFAULT_DARK_THEME_ID = "nox";

/** Theme used when the system prefers a light scheme and the user selected none. */
export const DEFAULT_LIGHT_THEME_ID = "alba";

/** Find a registered theme by identifier. Returns undefined for any other value. */
export function findTheme(id: unknown): ThemeDefinition | undefined {
	return THEMES.find((theme) => theme.id === id);
}

/**
 * True only for the identifier of a registered theme. Use it before a stored or
 * request-supplied value reaches markup, a cookie or a selector. The result is a plain boolean:
 * an identifier is a string, so a type guard would wrongly exclude every string when false.
 */
export function isThemeId(id: unknown): boolean {
	return findTheme(id) !== undefined;
}
