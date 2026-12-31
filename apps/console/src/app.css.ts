/**
 * Styles that only the console application needs. They use the tokens of the design system and
 * add no color of their own.
 * @packageDocumentation
 */

/** Rules of the application, after the design system sheet. */
export const APP_CSS = `.vw-skip{position:fixed;top:8px;left:8px;z-index:9;transform:translateY(-200%);min-height:var(--vw-tap)}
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
.vw-table th.vw-cell-head{text-align:left;font-weight:500;font-size:var(--vw-text-md);color:var(--vw-fg);white-space:normal;padding:13px 12px;border-top:1px solid var(--vw-hair);overflow-wrap:break-word}
.vw-table .vw-btn{padding:7px 11px;font-size:var(--vw-text-sm)}
.vw-row-link{color:var(--vw-fg);font-weight:600;text-decoration:none;border-radius:4px;overflow-wrap:break-word}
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
@media (max-width:480px){.vw-tabs--section{gap:4px 12px;flex-wrap:wrap;overflow:visible}}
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
@media (min-width:701px){.vw-devices--bars .vw-device{grid-template-columns:26px minmax(0,180px) minmax(60px,1fr) 270px}
.vw-devices--bars .vw-device small{white-space:normal;overflow:visible}}
.vw-meter{max-width:260px}
.vw-prose{max-width:58ch}
.vw-prose p,.vw-note,.vw-lead{text-wrap:pretty}
.vw-dialog{overflow:auto}
.vw-dialog .vw-table-wrap{margin-top:6px}
.vw-toast{font-size:var(--vw-text-sm)}
.vw-toast--dialog{position:sticky;bottom:0;left:auto;transform:none;width:auto;max-width:none;margin-top:14px}
.vw-table tr.is-selected th.vw-cell-head{background:var(--vw-wash)}
.vw-switch[aria-disabled=true]{cursor:default;opacity:.6}
.vw-btn[aria-disabled=true]{opacity:.6}
.vw-table-wrap.vw-focusable:focus-visible{outline:2px solid var(--vw-accent);outline-offset:2px}
.vw-stat dd small{display:block;font-weight:400;letter-spacing:0;margin-top:4px}
.vw-main{min-width:0}
.vw-content{min-width:0}
@media (pointer:coarse),(max-width:1050px){.vw-header .vw-btn,.vw-content .vw-btn,.vw-dialog .vw-btn,.vw-nav-item{min-height:var(--vw-tap);min-width:var(--vw-tap)}
.vw-content :is(.vw-select,.vw-input),.vw-dialog :is(.vw-select,.vw-input){min-height:var(--vw-tap)}
.vw-switch{margin:10px 0}}
@media (max-width:700px){.vw-heading-tools{justify-content:start}
.vw-pairs{grid-template-columns:minmax(0,1fr)}
.vw-pairs dt{margin-top:6px}
.vw-record-side{margin-left:32px}
.vw-devices--bars .vw-device{grid-template-columns:20px minmax(0,1fr)}
.vw-devices--bars .vw-device :is(b,small){grid-column:2;grid-row:auto;white-space:normal;overflow:visible;overflow-wrap:anywhere}
.vw-devices--bars .vw-track{grid-column:2;grid-row:auto}
.vw-table--stack thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.vw-table--stack,.vw-table--stack :is(tbody,tr,td,th.vw-cell-head){display:block}
.vw-table--stack tr{padding:10px 0;border-top:1px solid var(--vw-hair)}
.vw-table--stack :is(td,th.vw-cell-head){border-top:0;padding:4px 2px;text-align:left}
.vw-table--stack td[data-label]::before{content:attr(data-label);display:block;color:var(--vw-muted);font-size:var(--vw-text-xs)}
.vw-table--stack .vw-num{text-align:left;white-space:normal}
.vw-table--stack tr.is-selected{background:var(--vw-wash)}}`;
