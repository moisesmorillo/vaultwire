/**
 * Ready stylesheets for each host: the console, the script-free pages and the Obsidian plugin.
 * @packageDocumentation
 */
import { WEB_BASE_CSS } from "@ui/components/base.css";
import { COMPONENTS_CSS } from "@ui/components/index";
import { scopeCss } from "@ui/scope";
import { DEFAULT_DARK_THEME_ID, findTheme, THEMES } from "@ui/themes/registry";
import {
	BASE_TOKENS_CSS,
	renderDefaultThemeCss,
	renderThemeCss,
} from "@ui/tokens.css";

/** Class of the element that holds every plugin rule and the plugin's theme attribute. */
export const PLUGIN_SCOPE = ".vaultwire-ui";

/**
 * Token rules for a web document. The theme lives on the root element as `data-vw-theme`.
 * Without the attribute, the system color scheme selects the default pair.
 */
const WEB_TOKENS_CSS = [
	renderDefaultThemeCss(":root"),
	...THEMES.map((theme) =>
		renderThemeCss(theme, `[data-vw-theme="${theme.id}"]`),
	),
	`:root{${BASE_TOKENS_CSS}}`,
].join("\n");

/** Stylesheet of the owner console application. */
export const CONSOLE_CSS = [WEB_TOKENS_CSS, WEB_BASE_CSS, COMPONENTS_CSS].join(
	"\n",
);

/**
 * Stylesheet of the script-free pages: consent, home, note bridge and the message page.
 * Today it equals the console sheet. It is a separate export so the pages can get a smaller
 * sheet later without a change in their imports.
 */
export const PAGES_CSS = CONSOLE_CSS;

/**
 * Shape of the host tokens: `--vw-name:value` declarations with `;` between them. A value holds
 * no brace, semicolon, comment or at-rule, so it cannot close the scope rule.
 */
const HOST_TOKENS =
	/^(?:--vw-[a-z0-9-]+:[^{};@]+)(?:;--vw-[a-z0-9-]+:[^{};@]+)*;?$/;

/**
 * Stylesheet of the plugin. Every rule is under {@link PLUGIN_SCOPE}, and no rule names a bare
 * element, so Obsidian and other plugins keep their own look. `hostTokens` are declarations for
 * the scope root when no theme attribute is set; the plugin passes its Obsidian mapping there.
 * Without them the root gets the dark default theme. Throws when they are not plain `--vw-*`
 * declarations.
 */
export function renderPluginCss(hostTokens = ""): string {
	if (
		hostTokens &&
		(hostTokens.includes("/*") || !HOST_TOKENS.test(hostTokens))
	)
		throw new Error(
			"Host tokens must be --vw-* declarations without braces, comments or at-rules",
		);
	const root = hostTokens
		? `${PLUGIN_SCOPE}{${hostTokens}}`
		: renderThemeCss(
				findTheme(DEFAULT_DARK_THEME_ID) ?? missingTheme(),
				PLUGIN_SCOPE,
			);
	return [
		root,
		...THEMES.map((theme) =>
			renderThemeCss(theme, `${PLUGIN_SCOPE}[data-vw-theme="${theme.id}"]`),
		),
		`${PLUGIN_SCOPE}{${BASE_TOKENS_CSS}}`,
		scopeCss(COMPONENTS_CSS, PLUGIN_SCOPE),
	].join("\n");
}

/** Fail loudly when the registry is empty. A registry test prevents this state. */
function missingTheme(): never {
	throw new Error("The theme registry is empty");
}
