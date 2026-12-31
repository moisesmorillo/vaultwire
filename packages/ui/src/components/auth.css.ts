/**
 * Centered single-card pages: OAuth consent, its result and refusal states, the public home
 * page, the note bridge and the styled message page.
 * @packageDocumentation
 */

/**
 * Styles of the centered card pages. `vw-stage` is the class of the page body.
 * `vw-scope-id` shows a scope identifier at each width. `vw-group` is a `fieldset` without a frame.
 * The action buttons stay in the document order, so no rule moves one on screen.
 * `vw-hide-disabled` hides a control while it has `aria-disabled="true"`.
 */
export const AUTH_CSS = `.vw-stage{background:linear-gradient(160deg,var(--vw-side),var(--vw-bg) 58%);background-attachment:fixed;display:grid;place-items:center;padding:24px;min-height:100dvh}
.vw-auth{width:min(100%,580px);min-width:0}
.vw-auth-top{margin-bottom:16px;display:flex;align-items:center;justify-content:space-between;gap:10px}
.vw-auth-top .vw-brand{font-size:21px}
.vw-auth-card{padding:clamp(20px,3vw,34px);background:linear-gradient(130deg,var(--vw-ice),transparent 24%),color-mix(in srgb,var(--vw-panel) 78%,transparent);border-radius:24px;box-shadow:inset 0 1px 1px var(--vw-light-13),0 20px 70px var(--vw-dark-13)}
:where(.vw-auth) h1{font-size:clamp(23px,2vw,30px);margin:15px 0 8px;line-height:1.2;letter-spacing:-.035em;overflow-wrap:anywhere}
:where(.vw-auth) p{color:var(--vw-muted);font-size:var(--vw-text-md)}
:where(.vw-auth) :is(h2,h3){margin:19px 0 7px;font-size:var(--vw-text-md);letter-spacing:-.02em}
:where(.vw-auth) small{display:block;color:var(--vw-muted);font-size:var(--vw-text-sm)}
.vw-connectors{display:flex;align-items:center;gap:0}
.vw-tile{display:grid;place-items:center;width:52px;height:52px;border:1px solid var(--vw-hair);border-radius:var(--vw-radius-lg);background:linear-gradient(145deg,var(--vw-ice),var(--vw-panel));box-shadow:inset 1px 1px 2px var(--vw-light-13),0 4px 8px var(--vw-dark-7);color:var(--vw-accent);flex:none}
.vw-tile .vw-icon{width:27px;height:27px}
.vw-tile .vw-mark{width:22px;height:16px}
.vw-tile--warning{color:var(--vw-warning)}
.vw-tile--danger{color:var(--vw-danger)}
.vw-bridge{width:50px;border-top:1px dashed var(--vw-muted);text-align:center;position:relative}
.vw-bridge .vw-icon{position:absolute;top:-11px;left:15px;background:var(--vw-panel);border-radius:50%;padding:3px;color:var(--vw-muted)}
.vw-facts{display:grid;grid-template-columns:auto minmax(0,1fr);gap:5px 14px;padding:13px 0;border-block:1px solid var(--vw-hair);font-size:var(--vw-text-sm);margin:18px 0}
.vw-facts dt{color:var(--vw-muted)}
.vw-auth-top .vw-select{max-width:48%;font-size:var(--vw-text-sm)}
.vw-facts dd{margin:0;overflow-wrap:anywhere}
.vw-facts code{font:var(--vw-text-xs)/1.55 var(--vw-font-mono)}
.vw-scopes{margin:0;padding:0;list-style:none}
.vw-scope{display:flex;align-items:center;gap:13px;padding:13px 0;cursor:pointer}
.vw-scopes>li+li,.vw-scope+.vw-scope{border-top:1px solid var(--vw-hair)}
.vw-scope-copy{display:grid;gap:2px;min-width:0}
.vw-scope b{font-size:var(--vw-text-md)}
.vw-scope code{font:11px/1.55 var(--vw-font-mono);color:var(--vw-muted);margin-left:auto;white-space:nowrap}
.vw-scope em{font-weight:400;color:var(--vw-muted);font-size:var(--vw-text-xs);margin-left:5px;font-style:normal}
.vw-scope-id{font:var(--vw-text-xs)/1.55 var(--vw-font-mono);color:var(--vw-muted);margin-left:auto;white-space:nowrap}
.vw-group{border:0;padding:0;margin:0;min-width:0}
.vw-group>legend{padding:0;margin:19px 0 7px;font-size:var(--vw-text-md);font-weight:700;letter-spacing:-.02em}
.vw-caution{color:var(--vw-warning);font-size:var(--vw-text-sm);background:color-mix(in srgb,var(--vw-warning) 8%,transparent);padding:10px 12px;border-radius:var(--vw-radius-md);margin:0}
.vw-alert{margin:0;font-size:var(--vw-text-sm);color:var(--vw-danger);background:color-mix(in srgb,var(--vw-danger) 8%,transparent);padding:10px 12px;border-radius:var(--vw-radius-md)}
.vw-auth .vw-actions{gap:10px;margin-top:17px}
.vw-auth .vw-actions .vw-btn{flex:1;min-height:var(--vw-tap)}
.vw-scopes .vw-caution{margin:0 0 12px}
.vw-hide-disabled[aria-disabled="true"]{display:none}
.vw-result .vw-tile{margin-bottom:18px}
.vw-result p+p{margin-top:10px}
@media (max-width:740px){.vw-stage{padding:16px 12px;align-items:start}
.vw-auth-top .vw-brand{font-size:17px}
.vw-scope code{display:none}
.vw-scope{gap:10px;padding:11px 0;flex-wrap:wrap}
.vw-scope-copy{flex:1 1 0}
.vw-scope>.vw-scope-id{flex-basis:100%;margin-left:29px;white-space:normal;overflow-wrap:anywhere}
.vw-auth-card{padding:18px;border-radius:var(--vw-radius-lg)}
.vw-auth .vw-actions .vw-btn{padding:10px 6px;font-size:var(--vw-text-md);min-width:105px}
:where(.vw-auth) p{font-size:var(--vw-text-sm)}
.vw-facts{gap:6px 10px}
.vw-facts dt{font-size:var(--vw-text-xs)}}
@media (max-width:370px){.vw-auth-top .vw-brand{gap:5px}
.vw-auth .vw-actions .vw-btn{min-width:95px}}`;
