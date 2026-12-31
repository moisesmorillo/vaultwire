/**
 * Component stylesheet of the design system. Every class starts with `vw-`, and every state
 * class with `is-`, so the rules cannot collide with a host application.
 * @packageDocumentation
 */
import { ACTIVITY_CSS } from "@ui/components/activity.css";
import { AUTH_CSS } from "@ui/components/auth.css";
import { CHART_CSS } from "@ui/components/chart.css";
import { DATA_CSS } from "@ui/components/data.css";
import { LISTS_CSS } from "@ui/components/lists.css";
import { OVERLAY_CSS } from "@ui/components/overlay.css";
import { FALLBACKS_CSS, PRIMITIVES_CSS } from "@ui/components/primitives.css";
import { SETTINGS_CSS } from "@ui/components/settings.css";
import { SHELL_CSS } from "@ui/components/shell.css";
import { SYNC_CSS } from "@ui/components/sync.css";

/**
 * All component rules. They read colors only through the tokens. The primitives come first, so
 * a component can adjust a primitive with one class. The fallback rules come last.
 */
export const COMPONENTS_CSS = [
	PRIMITIVES_CSS,
	SHELL_CSS,
	SYNC_CSS,
	ACTIVITY_CSS,
	OVERLAY_CSS,
	AUTH_CSS,
	SETTINGS_CSS,
	DATA_CSS,
	LISTS_CSS,
	CHART_CSS,
	FALLBACKS_CSS,
].join("\n");
