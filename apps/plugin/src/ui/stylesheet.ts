/**
 * Text of the `styles.css` file that ships with the plugin. The build writes it. The script
 * bundle does not import this module, so the stylesheet text stays out of `main.js`.
 * @packageDocumentation
 */
import { PLUGIN_SCOPE, renderPluginCss, scopeCss } from "@vaultwire/ui";

/**
 * "Match Obsidian" mapping: each color token reads an Obsidian theme variable. It applies while
 * the scope root has no `data-vw-theme` attribute, so the tab follows the Obsidian theme, also a
 * community theme. Each value is a variable that Obsidian defines for light and dark schemes.
 */
export const OBSIDIAN_HOST_TOKENS = [
	"--vw-bg:var(--background-primary)",
	"--vw-side:var(--background-secondary)",
	"--vw-panel:var(--background-secondary)",
	"--vw-fg:var(--text-normal)",
	"--vw-muted:var(--text-muted)",
	"--vw-accent:var(--text-accent)",
	"--vw-info:var(--text-accent)",
	"--vw-highlight:var(--color-purple)",
	"--vw-success:var(--text-success)",
	"--vw-warning:var(--text-warning)",
	"--vw-danger:var(--text-error)",
].join(";");

/**
 * Rules of the parts that only the plugin has: tab panels, the sync sections, the file lists and
 * the item rows. They hold no selector of the scope. {@link renderPluginStylesheet} scopes them.
 * They read colors only through the tokens.
 */
const PLUGIN_PARTS_CSS = `.vw-plug-title{margin:0 0 4px}
.vw-tabpanel{padding-top:4px}
.vw-hero-copy{min-width:0;overflow-wrap:anywhere;display:grid;gap:3px}
.vw-hero-copy small{color:var(--vw-muted);font-size:var(--vw-text-sm)}
.vw-hero .vw-actions .vw-btn{min-height:var(--input-height,32px)}
.vw-group{margin:22px 0 0}
.vw-group-title{margin:0 0 6px;font-size:var(--vw-text-md);font-weight:600;letter-spacing:-.01em;color:var(--vw-fg)}
.vw-item{display:flex;align-items:center;gap:12px;padding:11px 0;flex-wrap:wrap}
.vw-item+.vw-item{border-top:1px solid var(--vw-hair)}
.vw-item-copy{flex:1;min-width:min(220px,100%);overflow-wrap:anywhere;display:grid;gap:2px}
.vw-item-copy b{font-weight:600;font-size:var(--vw-text-md);color:var(--vw-fg)}
.vw-item-copy span{color:var(--vw-muted);font-size:var(--vw-text-sm);line-height:1.5}
.vw-item .vw-actions{margin:0;gap:8px;flex-wrap:wrap}
.vw-plug .vw-facts{margin:8px 0 0}
.vw-plug .vw-facts dd{font-variant-numeric:tabular-nums}
.vw-plug .vw-notice{color:var(--vw-fg)}
.vw-plug .vw-notice--warning{color:var(--vw-warning)}
.vw-plug .vw-notice--danger{color:var(--vw-danger)}
.vw-disclosure{display:grid;justify-items:start}
.vw-disclosure .vw-btn--link{padding-inline:0;gap:6px}
.vw-disclosure .vw-btn--link:hover{background:none;text-decoration:underline}
.vw-disclosure .vw-icon{width:15px;height:15px;transition:transform var(--vw-ease)}
.vw-disclosure .vw-btn[aria-expanded=true] .vw-icon{transform:rotate(90deg)}
.vw-disclosure .vw-panel-list{margin:2px 0 8px;max-height:260px;overflow:auto;width:100%}
.vw-link{color:var(--vw-accent);font-size:var(--vw-text-md);overflow-wrap:anywhere}
.vw-connection-state{margin:10px 0 0;display:grid;gap:6px;justify-items:start}
.vw-connection-state p{margin:0}
.vw-status-message:empty{display:none}
.vw-status-message.is-pending{color:var(--vw-muted)}
@media (pointer:coarse){.vw-btn,.vw-tab,.vw-hero .vw-actions .vw-btn,.vw-setting .vw-btn{min-height:var(--vw-tap)}
.vw-disclosure .vw-btn--link{min-height:var(--vw-tap)}}`;

/**
 * Rules that name the scope root itself, so `scopeCss` cannot make them.
 *
 * Without a selected theme the primary button uses the Obsidian accent, as a native call to
 * action does. With a selected theme the surface gets its own background, and the Obsidian
 * variables that the native setting rows read are set from the theme tokens. The variables
 * change only inside the scope, so Obsidian and other plugins keep their look.
 */
const HOST_ROOT_CSS = `${PLUGIN_SCOPE}:not([data-vw-theme]) .vw-btn--primary{background:var(--interactive-accent);color:var(--text-on-accent)}
${PLUGIN_SCOPE}:not([data-vw-theme]) .vw-btn--primary:hover{background:var(--interactive-accent-hover)}
${PLUGIN_SCOPE}:not([data-vw-theme]) .vw-btn--primary:disabled:hover{background:var(--interactive-accent)}
${PLUGIN_SCOPE}[data-vw-theme]{--text-normal:var(--vw-fg);--text-muted:var(--vw-muted);--text-faint:var(--vw-muted);--text-accent:var(--vw-accent);--text-accent-hover:var(--vw-accent);--text-on-accent:var(--vw-bg);--text-success:var(--vw-success);--text-warning:var(--vw-warning);--text-error:var(--vw-danger);--background-primary:var(--vw-bg);--background-secondary:var(--vw-panel);--background-modifier-border:var(--vw-hair);--background-modifier-border-hover:var(--vw-edge);--background-modifier-border-focus:var(--vw-accent);--background-modifier-form-field:var(--vw-wash);--background-modifier-hover:var(--vw-wash);--interactive-normal:var(--vw-panel);--interactive-hover:var(--vw-ice);--interactive-accent:var(--vw-accent);--interactive-accent-hover:var(--vw-accent);--setting-item-name-color:var(--vw-fg);--setting-items-background:var(--vw-wash);--setting-items-border-color:var(--vw-hair);--toggle-thumb-color:var(--vw-fg);--dropdown-background:var(--vw-panel);--dropdown-background-hover:var(--vw-ice)}
${PLUGIN_SCOPE}[data-vw-theme] .vw-plug{background:var(--vw-bg);color:var(--vw-fg);padding:clamp(14px,3cqi,24px);border-radius:var(--vw-radius-lg)}
${PLUGIN_SCOPE}[data-vw-theme] .checkbox-container.is-enabled{--toggle-thumb-color:var(--vw-bg)}`;

/**
 * Complete text of `styles.css`: the design system sheet with the Obsidian mapping, then the
 * plugin parts, then the scope-root rules. Each style rule starts with the plugin scope class.
 * The result is the same for each call, so a release can compare published bytes.
 */
export function renderPluginStylesheet(): string {
	return [
		renderPluginCss(OBSIDIAN_HOST_TOKENS),
		scopeCss(PLUGIN_PARTS_CSS, PLUGIN_SCOPE),
		HOST_ROOT_CSS,
		"",
	].join("\n");
}
