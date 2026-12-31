/**
 * Text of the `styles.css` file that ships with the plugin. The build writes it. The script
 * bundle does not import this module, so the stylesheet text stays out of `main.js`.
 * @packageDocumentation
 */
import { PLUGIN_SCOPE, renderPluginCss, scopeCss } from "@vaultwire/ui";

/**
 * "Match Obsidian" mapping: each color token reads an Obsidian theme variable. It applies while
 * the scope root has no `data-vw-theme` attribute, so the tab follows the Obsidian theme, also a
 * community theme. Each value reads variables that Obsidian defines for light and dark schemes.
 * The accent and the error color are the Obsidian colors mixed with the text color. The default
 * Obsidian colors have less than the 4.5 to 1 contrast that text needs. The mix adds contrast
 * in each scheme.
 */
export const OBSIDIAN_HOST_TOKENS = [
	"--vw-bg:var(--background-primary)",
	"--vw-side:var(--background-secondary)",
	"--vw-panel:var(--background-secondary)",
	"--vw-fg:var(--text-normal)",
	"--vw-muted:var(--text-muted)",
	"--vw-accent:color-mix(in srgb,var(--text-accent) 70%,var(--text-normal))",
	"--vw-info:color-mix(in srgb,var(--text-accent) 70%,var(--text-normal))",
	"--vw-highlight:var(--color-purple)",
	"--vw-success:var(--text-success)",
	"--vw-warning:var(--text-warning)",
	"--vw-danger:color-mix(in srgb,var(--text-error) 70%,var(--text-normal))",
].join(";");

/**
 * Rules of the parts that only the plugin has: tab panels, the sync sections, the capacity
 * lines, the file lists and the item rows. A capacity value and a time never wrap, so no line
 * break falls inside a number. A capacity bar is a `progress` element. Its fill takes the text
 * color of the bar, so one rule for each state colors it in each engine. They hold no selector of the scope. {@link renderPluginStylesheet} scopes them.
 * They read colors only through the tokens.
 *
 * The version of the plugin is quiet secondary text at the end of the title line. When the line
 * has no room, it goes below the title, and the title stays on one line. The owner can select
 * the visible version. The name for a screen reader is not a part of a selection.
 *
 * A settings tab is a `button`, so the button rules of Obsidian and of a theme also select it.
 * Obsidian styles a pressed button with `button:not(.clickable-icon).mobile-tap` and a focused
 * one with `button:focus-visible`. A theme styles `:hover` the same way, also below
 * `body.theme-dark` or below the classes of the settings window. Such a selector is stronger
 * than the tab rule of the design system. The shape rule of a tab here repeats a class and
 * names the roles of the row and of the tab, so its selector has eight classes and attributes.
 * It sets each property of the shape of a cell: background, shadow, border, radius, corner
 * shape, height, least height, padding, margin, opacity, outline, transform and filter. It has
 * no state in its selector, so it holds in the rest, hover, pressed, focus and selected states
 * against each rule without `!important` whose selector has fewer than eight classes and
 * attributes. It does not hold against a stronger selector or against `!important`. No rule
 * here uses `!important`. The states reach the cell only through variables: the design system
 * sets `--vw-tab-bg` for hover and pressed, `mobile-tap` (the class that Obsidian sets on a
 * touched button) sets it here, and the selected tab sets `--vw-tab-line`. The rule does not
 * set the text of a tab, so a theme can still change it, for example to capitals. The radius,
 * the background and the inline padding repeat the values of the design system rule, and a
 * test keeps them equal.
 */
const PLUGIN_PARTS_CSS = `.vw-plug-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:0 16px;margin:0 0 4px}
.vw-plug-title{margin:0;white-space:nowrap}
.vw-version{position:relative;min-width:0;overflow-wrap:anywhere;color:var(--vw-muted);font-size:var(--vw-text-sm);font-variant-numeric:tabular-nums;user-select:text;-webkit-user-select:text;cursor:text}
.vw-version .vw-sr{user-select:none;-webkit-user-select:none}
.vw-tabpanel{padding-top:4px}
.vw-plug.vw-plug.vw-plug .vw-tabs[role=tablist] .vw-tab[role=tab]{background:var(--vw-tab-bg,none);box-shadow:none;border:0 solid transparent;border-bottom:2px solid var(--vw-tab-line,transparent);border-radius:var(--vw-radius-sm) var(--vw-radius-sm) 0 0;corner-shape:round;height:auto;min-height:0;padding:12px var(--vw-tab-pad,6px);margin:0;opacity:1;outline:none;outline-offset:0;transform:none;filter:none}
.vw-plug.vw-plug.vw-plug .vw-tabs[role=tablist] .vw-tab[role=tab][aria-selected=true]{--vw-tab-line:var(--vw-accent)}
.vw-plug.vw-plug.vw-plug .vw-tabs[role=tablist] .vw-tab[role=tab].mobile-tap{--vw-tab-bg:var(--vw-ice)}
.vw-plug.vw-plug.vw-plug .vw-tabs[role=tablist] .vw-tab[role=tab]:focus-visible{outline:2px solid var(--vw-accent);outline-offset:-2px}
.vw-hero-copy{min-width:0;overflow-wrap:anywhere;display:grid;gap:3px}
.vw-hero-copy small{color:var(--vw-muted);font-size:var(--vw-text-sm)}
.vw-plug .vw-btn{min-height:var(--input-height,30px);padding:var(--size-4-1,4px) var(--size-4-3,12px);font-size:var(--font-ui-small,13px);border-radius:var(--button-radius,var(--vw-radius-md))}
.vw-group{margin:22px 0 0}
.vw-group-title{margin:0 0 6px;padding:0;font-size:var(--vw-text-md);font-weight:600;letter-spacing:-.01em;color:var(--vw-fg)}
.vw-item{display:flex;align-items:center;gap:12px;padding:11px 0;flex-wrap:wrap}
.vw-item+.vw-item{border-top:1px solid var(--vw-hair)}
.vw-item-copy{flex:1;min-width:min(220px,100%);overflow-wrap:anywhere;display:grid;gap:2px}
.vw-item-copy b{font-weight:600;font-size:var(--vw-text-md);color:var(--vw-fg)}
.vw-item-copy span{color:var(--vw-muted);font-size:var(--vw-text-sm);line-height:1.5}
.vw-item .vw-actions{margin:0;gap:8px;flex-wrap:wrap}
.vw-plug .vw-facts{margin:8px 0 0}
.vw-plug .vw-facts dd{font-variant-numeric:tabular-nums}
.vw-capacity{list-style:none;margin:8px 0 0;padding:0;display:grid;gap:14px}
.vw-capacity-line{display:grid;gap:6px;margin:0;padding:0}
.vw-capacity-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:2px 16px;font-size:var(--vw-text-sm)}
.vw-capacity-name{display:inline-flex;align-items:center;gap:6px;min-width:0;color:var(--vw-fg)}
.vw-capacity-mark{display:inline-flex;color:var(--vw-warning)}
.vw-capacity-mark .vw-icon{width:15px;height:15px}
.vw-capacity-line.is-danger .vw-capacity-mark{color:var(--vw-danger)}
.vw-capacity-line.is-warning .vw-capacity-value,.vw-capacity-line.is-danger .vw-capacity-value{color:var(--vw-fg);font-weight:600}
.vw-capacity-value{color:var(--vw-muted);white-space:nowrap;font-variant-numeric:tabular-nums}
.vw-capacity-bar{appearance:none;-webkit-appearance:none;display:block;width:100%;height:6px;border:0;border-radius:3px;background:var(--vw-hair);color:var(--vw-accent);overflow:hidden}
.vw-capacity-bar::-webkit-progress-bar{background:transparent}
.vw-capacity-bar::-webkit-progress-value{background:currentColor;border-radius:3px}
.vw-capacity-bar::-moz-progress-bar{background:currentColor;border-radius:3px}
.vw-capacity-line.is-warning .vw-capacity-bar{color:var(--vw-warning)}
.vw-capacity-line.is-danger .vw-capacity-bar{color:var(--vw-danger)}
.vw-capacity-note{color:var(--vw-fg);font-size:var(--vw-text-sm);line-height:1.5}
.vw-time,.vw-time-exact{white-space:nowrap}
.vw-time-exact{display:block;color:var(--vw-muted);font-size:var(--vw-text-xs)}
.vw-plug .vw-notice{color:var(--vw-fg)}
.vw-plug .vw-notice--warning{color:var(--vw-warning)}
.vw-plug .vw-notice--danger{color:var(--vw-danger)}
.vw-disclosure{display:grid;justify-items:start}
.vw-plug .vw-btn--link{padding-inline:0;gap:6px}
.vw-plug .vw-btn--link:hover{background:none;text-decoration:underline}
.vw-disclosure .vw-icon{width:15px;height:15px;transition:transform var(--vw-ease)}
.vw-disclosure .vw-btn[aria-expanded=true] .vw-icon{transform:rotate(90deg)}
.vw-disclosure .vw-panel-list{margin:2px 0 8px;max-height:260px;overflow:auto;width:100%}
.vw-link{color:var(--vw-accent);font-size:var(--vw-text-md);overflow-wrap:anywhere;display:inline-flex;align-items:center;min-height:24px}
.vw-link:focus-visible{outline:2px solid var(--vw-accent);outline-offset:2px;border-radius:var(--vw-radius-sm)}
.vw-connection-state{margin:12px 0 18px;display:grid;gap:6px;justify-items:start}
.vw-connection-state p{margin:0}
.vw-status-message:empty{display:none}
.vw-status-message.is-pending{color:var(--vw-muted)}
@container (min-width:521px){.setting-item-control input[type="text"]{flex:0 0 auto;width:min(24em,45cqi)}}
@container (max-width:520px){.vw-item{flex-direction:column;align-items:stretch;gap:8px}
.vw-item .vw-actions{justify-content:flex-start}
.vw-plug .vw-facts{grid-template-columns:minmax(0,1fr);gap:2px}
.vw-plug .vw-facts dd{margin-bottom:8px}}
@media (any-pointer:coarse){.vw-plug .vw-btn,.vw-plug .vw-tab,.vw-plug .vw-link,.vw-plug .vw-hero .vw-actions .vw-btn{min-height:var(--vw-tap)}}
@media (any-pointer:coarse){.vw-plug.vw-plug.vw-plug .vw-tabs[role=tablist] .vw-tab[role=tab]{min-height:var(--vw-tap)}}`;

/**
 * Rules that name the scope root itself, so `scopeCss` cannot make them.
 *
 * Without a selected theme a warning uses the normal text color on its tinted background,
 * because the Obsidian warning color does not have enough contrast as text in a light scheme.
 * With a selected theme the surface gets its own background, and the Obsidian
 * variables that the native setting rows read are set from the theme tokens. The variables
 * change only inside the scope, so Obsidian and other plugins keep their look. Each secondary
 * control, native or not, gets the same edge, and a native control keeps a visible focus ring.
 */
const HOST_ROOT_CSS = `${PLUGIN_SCOPE}:not([data-vw-theme]) .vw-notice--warning,${PLUGIN_SCOPE}:not([data-vw-theme]) .vw-notice--danger{color:var(--text-normal)}
${PLUGIN_SCOPE}[data-vw-theme]{--text-normal:var(--vw-fg);--text-muted:var(--vw-muted);--text-faint:var(--vw-muted);--text-accent:var(--vw-accent);--text-accent-hover:var(--vw-accent);--text-on-accent:var(--vw-bg);--text-success:var(--vw-success);--text-warning:var(--vw-warning);--text-error:var(--vw-danger);--background-primary:var(--vw-bg);--background-secondary:var(--vw-panel);--background-modifier-border:var(--vw-hair);--background-modifier-border-hover:var(--vw-edge);--background-modifier-border-focus:var(--vw-accent);--background-modifier-form-field:var(--vw-wash);--background-modifier-hover:var(--vw-wash);--interactive-normal:var(--vw-panel);--interactive-hover:var(--vw-ice);--interactive-accent:var(--vw-accent);--interactive-accent-hover:var(--vw-accent);--setting-item-name-color:var(--vw-fg);--setting-items-background:var(--vw-wash);--setting-items-border-color:var(--vw-hair);--toggle-thumb-color:var(--vw-bg);--dropdown-background:var(--vw-panel);--dropdown-background-hover:var(--vw-ice)}
${PLUGIN_SCOPE}[data-vw-theme] .vw-plug{background:var(--vw-bg);color:var(--vw-fg);padding:clamp(14px,3cqi,24px);border-radius:var(--vw-radius-lg)}
${PLUGIN_SCOPE}[data-vw-theme] .checkbox-container{background-color:var(--vw-muted)}
${PLUGIN_SCOPE}[data-vw-theme] .checkbox-container.is-enabled{background-color:var(--vw-accent)}
${PLUGIN_SCOPE}[data-vw-theme] .setting-item-control button,${PLUGIN_SCOPE}[data-vw-theme] .setting-item-control select,${PLUGIN_SCOPE}[data-vw-theme] .setting-item-control input[type="text"],${PLUGIN_SCOPE}[data-vw-theme] .vw-plug .vw-btn--outline{border-color:transparent;box-shadow:inset 0 0 0 1px var(--vw-edge)}
${PLUGIN_SCOPE}[data-vw-theme] .setting-item-control :is(button,select,input):focus-visible{outline:2px solid var(--vw-accent);outline-offset:2px}`;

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
