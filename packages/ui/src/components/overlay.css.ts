/**
 * Dialog, toast, the theme palette grid and the bordered list line.
 * @packageDocumentation
 */

/** Styles of the layers above the page and of the list rows that open them. */
export const OVERLAY_CSS = `.vw-dialog{padding:23px;color:var(--vw-fg);border:1px solid var(--vw-hair);background:linear-gradient(112deg,var(--vw-wash),transparent 65%),var(--vw-ice);background-color:var(--vw-panel);border-radius:var(--vw-radius-lg);width:min(490px,94vw);max-height:90dvh;box-shadow:inset 0 1px 0 var(--vw-light-9),0 30px 80px var(--vw-dark-33);backdrop-filter:blur(var(--vw-blur));-webkit-backdrop-filter:blur(var(--vw-blur))}
.vw-dialog--wide{width:min(760px,94vw)}
.vw-dialog::backdrop{background:var(--vw-dark-45);backdrop-filter:blur(7px);-webkit-backdrop-filter:blur(7px)}
.vw-dialog p{margin:12px 0}
.vw-dialog .vw-input{margin:12px 0}
.vw-palette{display:grid;grid-template-columns:repeat(2,1fr);gap:9px;margin:18px 0}
.vw-palette .vw-btn,.vw-line{justify-content:start;text-align:left;border:1px solid var(--vw-hair);padding:13px;width:100%;background:var(--vw-wash)}
.vw-palette .vw-btn{flex-wrap:wrap}
.vw-palette .vw-btn[aria-pressed=true]{border-color:var(--vw-accent);background:var(--vw-ice)}
.vw-palette .vw-swatch{width:100%;height:43px}
.vw-line{display:flex;align-items:center;gap:9px;margin:5px 0;overflow-wrap:anywhere;border-radius:var(--vw-radius-md)}
.vw-line:hover,.vw-palette .vw-btn:hover{background:var(--vw-ice)}
.vw-toast{position:fixed;bottom:calc(20px + env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);background:var(--vw-fg);color:var(--vw-bg);border-radius:15px;padding:10px 18px;z-index:8;text-align:center;width:max-content;max-width:90%}
.vw-dialog .vw-segmented span{display:inline}
.vw-dialog .vw-segmented .vw-btn{flex:1;padding:6px 3px;font-size:var(--vw-text-xs)}
.vw-dialog .vw-segmented .vw-icon{display:none}
.vw-palette .vw-btn{gap:4px}
.vw-palette .vw-btn .vw-icon{width:15px}
@media (max-width:700px){.vw-palette .vw-btn{font-size:var(--vw-text-sm);padding:8px}
.vw-palette .vw-swatch{height:32px}
.vw-dialog{padding:17px}
.vw-actions{flex-wrap:wrap}}`;
