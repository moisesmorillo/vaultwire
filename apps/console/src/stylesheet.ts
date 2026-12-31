/**
 * Complete stylesheet of the owner console: the design system sheet, the colors of each theme
 * preview, then the application rules.
 * @packageDocumentation
 */
import { APP_CSS } from "@console/app.css";
import { CONSOLE_CSS, THEMES } from "@vaultwire/ui";

/**
 * One rule for each theme preview. A preview shows the two colors of its own theme, whatever
 * theme the document has, so the registry gives the colors and no component sheet declares them.
 */
export const SWATCH_CSS = THEMES.map(
	(theme) =>
		`.vw-swatch[data-vw-theme="${theme.id}"]{--vw-swatch-a:${theme.swatch[0]};--vw-swatch-b:${theme.swatch[1]}}`,
).join("\n");

/** Stylesheet text that the build writes and the Worker serves. */
export const STYLESHEET = `${CONSOLE_CSS}\n${SWATCH_CSS}\n${APP_CSS}`;
