/**
 * Styles that only the console application needs. They use the tokens of the design system and
 * add no color of their own.
 * @packageDocumentation
 */

/** Rules of the application, after the design system sheet. */
export const APP_CSS = `.vw-skip{position:fixed;top:8px;left:8px;z-index:9;transform:translateY(-200%)}
.vw-skip:focus{transform:none}
#vw-main:focus{outline:none}
.vw-crumb{color:var(--vw-muted);font-size:var(--vw-text-sm);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vw-crumb b{color:var(--vw-fg)}
.vw-crumbs{margin:14px 0 -14px -12px}
.vw-heading{align-items:start}
.vw-heading-copy{min-width:0;flex:1 1 320px}
.vw-heading h1{outline-offset:6px;border-radius:var(--vw-radius-sm);overflow-wrap:anywhere}
.vw-heading-tools{flex-wrap:wrap;justify-content:end;padding-top:6px}
.vw-lead{margin-top:8px;max-width:60ch;color:var(--vw-muted);font-size:var(--vw-text-md);overflow-wrap:anywhere}
.vw-note{margin:8px 0 12px;max-width:62ch;color:var(--vw-muted);font-size:var(--vw-text-sm);overflow-wrap:anywhere}
.vw-section h2{min-width:0;overflow-wrap:anywhere}
.vw-subhead{margin:22px 0 10px}
.vw-loading{display:grid;gap:14px;padding:26px 0}
.vw-loading .vw-skeleton{height:20px;max-width:560px}
.vw-loading .vw-skeleton--wide{max-width:none;height:64px}
.vw-loading .vw-skeleton--short{max-width:280px}
.vw-state>.vw-icon{width:30px;height:30px;color:var(--vw-muted)}
.vw-notice p{margin:0}
.vw-notice .vw-btn{margin-top:10px}
.vw-banner{margin-bottom:10px}
.vw-attention{border-block:1px solid var(--vw-hair);font-size:var(--vw-text-md)}
.vw-attention li{display:flex;align-items:center;gap:12px;padding:10px 0;min-width:0}
.vw-attention li+li{border-top:1px solid var(--vw-hair)}
.vw-attention .vw-icon{flex:none;width:18px;height:18px;color:var(--vw-warning)}
.vw-attention .vw-wrap{flex:1;min-width:0;overflow-wrap:anywhere}
.vw-stats+.vw-stats{border-top:0}
.vw-stat small{display:grid;gap:6px;overflow-wrap:anywhere}
.vw-pairs{display:grid;grid-template-columns:minmax(0,auto) minmax(0,1fr);gap:8px 16px;margin:16px 0;font-size:var(--vw-text-md)}
.vw-pairs dt{color:var(--vw-muted)}
.vw-pairs dd{margin:0;overflow-wrap:anywhere}
.vw-table-wrap--plain{border-top:0;margin-top:14px}
.vw-table th.vw-cell-head{text-align:left;font-weight:500;font-size:var(--vw-text-md);color:var(--vw-fg);white-space:normal;padding:13px 12px;border-top:1px solid var(--vw-hair);overflow-wrap:anywhere}
.vw-table .vw-btn{padding:7px 11px;font-size:var(--vw-text-sm)}
.vw-row-link{color:var(--vw-fg);font-weight:600;text-decoration:none;border-radius:4px;overflow-wrap:anywhere}
.vw-row-link:hover{text-decoration:underline;text-underline-offset:3px}
.vw-row-link:focus-visible{outline:2px solid var(--vw-accent);outline-offset:3px}
.vw-row-link[aria-current]{color:var(--vw-accent)}
.vw-row--wrap{flex-wrap:wrap}
.vw-pager{display:flex;gap:10px;margin:14px 0;flex-wrap:wrap}
.vw-list{display:grid;gap:12px;margin:6px 0;font-size:var(--vw-text-md);overflow-wrap:anywhere}
.vw-list li{min-width:0}
.vw-list small{display:block}
.vw-list--marks{padding-left:18px;list-style:disc;color:var(--vw-muted)}
.vw-links{display:flex;gap:9px;flex-wrap:wrap;margin:6px 0}
.vw-links .vw-btn{max-width:100%;overflow-wrap:anywhere;text-align:left}
.vw-tabs--section{margin-top:30px}
.vw-records{border-block:1px solid var(--vw-hair)}
.vw-record-choice{display:flex;gap:13px;align-items:start;cursor:pointer;min-width:0;flex:1}
.vw-record-choice .vw-check{margin-top:3px}
.vw-record--stack{flex-wrap:wrap;align-items:center}
.vw-record--stack>p{flex-basis:100%;font-size:var(--vw-text-md)}
.vw-record-side{margin-left:auto}
.vw-actionbar{position:sticky;bottom:0;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 0 calc(12px + env(safe-area-inset-bottom));background:var(--vw-bg);border-top:1px solid var(--vw-hair);font-size:var(--vw-text-sm);color:var(--vw-muted)}
.vw-confirm{margin:16px 0;align-items:start}
.vw-theme-name{display:block;font-weight:400}
.vw-theme-button{text-align:left}
.vw-service div{display:flex;gap:6px}
.vw-service dd{margin:0}
.vw-palette{max-width:560px}
.vw-palette .vw-btn{min-height:var(--vw-tap)}
.vw-palette .vw-btn[aria-pressed=true]{box-shadow:inset 0 0 0 1px var(--vw-accent)}
.vw-segmented{width:fit-content;max-width:100%;flex-wrap:wrap}
.vw-device{text-decoration:none}
.vw-devices--bars .vw-device .vw-icon{color:var(--vw-muted)}
@media (min-width:701px){.vw-devices--bars .vw-device{grid-template-columns:26px minmax(0,160px) minmax(60px,1fr) max-content}
.vw-devices--bars .vw-device small{overflow:visible}}
.vw-meter{max-width:260px}
.vw-prose{max-width:58ch}
.vw-prose p,.vw-note,.vw-lead{text-wrap:pretty}
.vw-dialog{overflow:auto}
.vw-dialog .vw-table-wrap{margin-top:6px}
.vw-toast{font-size:var(--vw-text-sm)}
.vw-main{min-width:0}
.vw-content{min-width:0}
@media (pointer:coarse){.vw-table .vw-btn,.vw-links .vw-btn,.vw-pager .vw-btn,.vw-actions .vw-btn,.vw-nav-item,.vw-segmented .vw-btn{min-height:var(--vw-tap)}
.vw-switch{margin:10px 0}}
@media (max-width:700px){.vw-heading-tools{justify-content:start}
.vw-pairs{grid-template-columns:minmax(0,1fr)}
.vw-pairs dt{margin-top:6px}
.vw-record-side{margin-left:32px}
.vw-devices--bars .vw-device b{grid-column:2}}`;
