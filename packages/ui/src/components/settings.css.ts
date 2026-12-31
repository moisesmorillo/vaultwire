/**
 * Settings surface of the plugin: status hero, tab panels and setting rows. Its narrow layout
 * follows the width of its own container, because Obsidian decides the width of the pane.
 *
 * The tab row has one layout for each width: the tabs share the row in equal parts, and the
 * label is in the center. No width condition changes that layout. A narrow container only makes
 * the label smaller. A cell is never narrower than its label, so in a row that is too narrow for
 * equal parts a long label gets more width and does not cover the next tab. The hover, pressed and selected states fill the whole cell. The top corners
 * take a radius token, and the bottom stays square, so the selected line spans the cell. Only a
 * device with a real pointer gets the hover state, because a touch screen keeps it after a tap.
 * @packageDocumentation
 */

/** Styles of the settings surface. `vw-plug` is its container-query root. */
export const SETTINGS_CSS = `.vw-plug{container-type:inline-size;min-width:0;color:var(--vw-fg);font-size:var(--vw-text-md)}
:where(.vw-plug) p{color:var(--vw-muted);font-size:var(--vw-text-md)}
:where(.vw-plug) small{display:block}
.vw-plug .vw-btn{font-size:var(--vw-text-md)}
.vw-plug .vw-btn--primary{flex-shrink:0}
.vw-plug .vw-between{flex-wrap:wrap}
.vw-plug .vw-h1{font-size:clamp(23px,2vw,30px);line-height:1.2;letter-spacing:-.035em}
.vw-plug .vw-tabs{gap:0}
.vw-plug .vw-tab{flex:1 1 0;text-align:center;padding-inline:6px;background:none;border-radius:var(--vw-radius-sm) var(--vw-radius-sm) 0 0;transition:background-color var(--vw-ease),color var(--vw-ease)}
@media (hover:hover){.vw-plug .vw-tab:hover{background:var(--vw-wash);color:var(--vw-fg)}}
.vw-plug .vw-tab:active{background:var(--vw-ice);color:var(--vw-fg)}
.vw-hero{padding:20px;margin:22px 0 15px;position:relative;overflow:hidden;background:linear-gradient(118deg,var(--vw-side),var(--vw-ice) 65%,var(--vw-wash));border-radius:18px}
.vw-hero .vw-dial{width:68px}
.vw-hero .vw-row{gap:17px;min-width:0}
.vw-hero .vw-h3{font-size:19px}
.vw-hero .vw-between{gap:18px}
.vw-hero .vw-actions{margin:0;flex-wrap:wrap;gap:8px}
.vw-setting{display:flex;align-items:center;gap:13px;padding:13px 0}
.vw-setting+.vw-setting{border-top:1px solid var(--vw-hair)}
.vw-setting>div:first-child{flex:1;min-width:0;overflow-wrap:anywhere}
.vw-setting b{font-size:var(--vw-text-md)}
.vw-setting small{margin-top:3px;max-width:54ch;color:var(--vw-muted);font-size:var(--vw-text-sm)}
.vw-setting--sub{padding-left:22px}
.vw-info{line-height:1.55;font-size:var(--vw-text-sm);margin:13px 0;color:var(--vw-muted)}
.vw-status-message{color:var(--vw-success);margin-top:8px;font-size:var(--vw-text-sm)}
.vw-status-message.is-error{color:var(--vw-danger)}
.vw-panel-list{margin:8px 0;padding:0;list-style:none;display:grid;gap:4px;font:var(--vw-text-sm)/1.55 var(--vw-font-mono);color:var(--vw-muted);overflow-wrap:anywhere}
@container (max-width:640px){.vw-hero .vw-dial{width:54px}
.vw-hero{padding:15px}
.vw-setting{flex-wrap:wrap}
.vw-setting>div:first-child{min-width:min(230px,100%)}}
@container (max-width:480px){.vw-tab{font-size:var(--vw-text-sm)}
.vw-setting{gap:8px}
.vw-setting>div:first-child{min-width:min(165px,100%)}
.vw-setting small{font-size:var(--vw-text-xs)}
.vw-setting .vw-btn{padding:10px;font-size:var(--vw-text-sm)}
.vw-setting--sub{padding-left:10px}
.vw-hero .vw-actions{width:100%;justify-content:start}
.vw-hero .vw-actions .vw-btn{flex:1;min-height:40px}
.vw-hero .vw-row{gap:10px}
.vw-hero .vw-h3{font-size:16px}
.vw-hero{margin-top:16px}}
@container (max-width:340px){.vw-setting>div:first-child{min-width:min(125px,100%)}
.vw-tab{font-size:var(--vw-text-xs)}}`;
