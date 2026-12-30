/**
 * Console frame: glass sidebar with the silk artwork, header, page heading and the drawer
 * that replaces the sidebar on a narrow window.
 * @packageDocumentation
 */

/** Styles of the console frame and its narrow-window drawer. */
export const SHELL_CSS = `.vw-side{width:var(--vw-side-width);position:fixed;inset:0 auto 0 0;z-index:4;background:linear-gradient(115deg,var(--vw-ice),transparent 42%),linear-gradient(165deg,var(--vw-side),var(--vw-bg) 53%,var(--vw-side));border:1px solid color-mix(in srgb,var(--vw-accent) 32%,transparent);border-left:0;box-shadow:inset -2px 0 5px var(--vw-light-9),inset -1px 0 1px var(--vw-light-26),6px 0 26px var(--vw-dark-7);border-radius:0 var(--vw-radius-side) var(--vw-radius-side) 0;overflow:auto;isolation:isolate}
.vw-silk{position:absolute;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none;color:var(--vw-accent)}
.vw-rail{padding:26px 15px 18px;display:flex;flex-direction:column;min-height:100%;gap:7px}
.vw-rail .vw-brand{margin:0 12px 30px}
.vw-nav-item{width:100%;justify-content:start;gap:14px;padding:12px 14px;font-weight:500;border:1px solid transparent}
.vw-nav-item.is-selected,.vw-nav-item[aria-current=page]{background:linear-gradient(125deg,var(--vw-light-6),transparent),var(--vw-wash);border-color:var(--vw-hair);box-shadow:inset 0 1px 0 var(--vw-light-6)}
.vw-spacer{flex:1;min-height:56px}
.vw-theme-button{border-block:1px solid var(--vw-hair);border-radius:0;padding-block:18px;margin-bottom:4px;gap:9px;font-size:var(--vw-text-md)}
.vw-service{padding:10px 14px 0;font-size:var(--vw-text-xs);color:var(--vw-muted);display:grid;gap:2px;overflow-wrap:anywhere}
.vw-main{margin-left:var(--vw-side-width);padding:0 clamp(24px,3vw,58px) 24px}
.vw-content{max-width:1550px;margin:auto}
.vw-header{height:70px;border-bottom:1px solid var(--vw-hair);display:flex;align-items:center;justify-content:space-between;gap:10px}
.vw-search{width:clamp(230px,28vw,410px);justify-content:flex-start;gap:10px;border:1px solid var(--vw-hair);color:var(--vw-muted);font-size:var(--vw-text-md);background:var(--vw-wash)}
.vw-only-mobile,.vw-only-tablet{display:none}
.vw-heading{margin:26px 0 20px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.vw-live{display:flex;align-items:center;gap:6px;font-size:var(--vw-text-xs);color:var(--vw-muted)}
.vw-live:before{content:'';width:6px;height:6px;background:var(--vw-success);border-radius:50%}
.vw-live.is-stale:before{background:var(--vw-warning)}
.vw-live.is-offline:before{background:var(--vw-danger)}
.vw-banner{display:flex;align-items:center;padding:12px 18px;gap:16px;border-radius:13px;background:linear-gradient(100deg,color-mix(in srgb,var(--vw-warning) 11%,transparent),var(--vw-wash) 40%,var(--vw-ice))}
.vw-banner>.vw-icon{color:var(--vw-warning)}
.vw-banner+.vw-banner{margin-top:10px}
.vw-section{margin-top:28px;margin-bottom:16px;display:flex;align-items:center;justify-content:space-between;gap:10px}
.vw-shade{display:none;position:fixed;inset:0;z-index:3;background:var(--vw-dark-45);backdrop-filter:blur(7px);-webkit-backdrop-filter:blur(7px)}
@media (max-width:1050px){.vw-only-tablet{display:inline-flex}
.vw-side{width:265px;display:none}
.is-drawer .vw-side,.is-drawer .vw-shade{display:block}
.vw-main{margin:0;padding:0 24px 24px}
.vw-rail .vw-only-mobile{display:inline-flex;width:auto;padding:6px}
.vw-heading{margin:20px 0}
.vw-search{width:auto}}
@media (max-width:700px){.vw-main{padding:0 16px 32px}
.vw-only-mobile{display:inline-flex}
.vw-only-wide,.vw-search span,.vw-search .vw-kbd,.vw-live:before{display:none}
.vw-header{height:56px;gap:4px}
.vw-header .vw-row{gap:3px}
.vw-header .vw-btn,.vw-search{padding:10px;min-height:43px;min-width:43px;border:0;background:none;color:var(--vw-fg)}
.vw-heading{margin:17px 0 14px}
.vw-heading .vw-h1,.vw-heading h1{font-size:27px}
.vw-live{font-size:11px}
.vw-banner{padding:10px;gap:9px;font-size:var(--vw-text-sm)}
.vw-banner>.vw-icon{width:17px}
.vw-banner .vw-btn{font-size:var(--vw-text-sm);padding:10px}
.vw-section{margin:21px 0 12px;gap:5px}
.vw-section .vw-h2,.vw-section h2,.vw-h2{font-size:18px}}
@media (max-width:370px){.vw-section .vw-h2,.vw-section h2{font-size:16px}
.vw-banner>.vw-icon{display:none}
.vw-heading .vw-h1,.vw-heading h1{font-size:24px}}`;
