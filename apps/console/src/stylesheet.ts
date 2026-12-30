/**
 * Complete stylesheet of the owner console: the design system sheet, then the application rules.
 * @packageDocumentation
 */
import { APP_CSS } from "@console/app.css";
import { CONSOLE_CSS } from "@vaultwire/ui";

/** Stylesheet text that the build writes and the Worker serves. */
export const STYLESHEET = `${CONSOLE_CSS}\n${APP_CSS}`;
