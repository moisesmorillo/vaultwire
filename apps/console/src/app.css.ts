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
.vw-heading h1[data-quiet]:focus-visible{outline:none}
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
.vw-table tr.vw-focusable .vw-row-link:hover{text-decoration:none}
.vw-row-link:focus-visible{outline:2px solid var(--vw-accent);outline-offset:3px}
.vw-row-link[aria-current]{color:var(--vw-accent)}
button.vw-row-link{padding:0;border:0;background:none;font:inherit;font-weight:600;text-align:left;cursor:pointer}
.vw-row--wrap{flex-wrap:wrap}
.vw-pager{display:flex;gap:10px;margin:14px 0;flex-wrap:wrap}
.vw-chip--icon:before{content:none}
.vw-chip--icon .vw-icon{width:13px;height:13px;flex:none}
.vw-progress{display:block;width:100%;max-width:220px;height:6px;margin-top:6px;accent-color:var(--vw-accent)}
.vw-list{display:grid;gap:12px;margin:6px 0;font-size:var(--vw-text-md);overflow-wrap:anywhere}
.vw-list li{min-width:0}
.vw-list small{display:block}
.vw-list--marks{padding-left:18px;list-style:disc;color:var(--vw-muted)}
.vw-links{display:flex;gap:9px;flex-wrap:wrap;margin:6px 0}
.vw-links .vw-btn{max-width:100%;overflow-wrap:anywhere;text-align:left}
.vw-tabs--section{margin-top:30px;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none}
.vw-tabs--section::-webkit-scrollbar{display:none}
.vw-tabs--section .vw-tab{flex:none}
.vw-tabs--section.is-more-end{mask-image:linear-gradient(to left,transparent,black 44px)}
.vw-tabs--section.is-more-start{mask-image:linear-gradient(to right,transparent,black 44px)}
.vw-tabs--section.is-more-start.is-more-end{mask-image:linear-gradient(to right,transparent,black 44px,black calc(100% - 44px),transparent)}
.vw-idline{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;margin:0 0 14px;font-size:var(--vw-text-sm)}
.vw-idline code{overflow-wrap:anywhere;user-select:all}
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
.vw-pref{max-width:560px;margin-top:16px}
.vw-pref .vw-btn,.vw-pref :is(.vw-select,.vw-input){min-height:var(--vw-tap)}
.vw-pref>.vw-btn{margin-top:8px}
.vw-zone-unknown{display:flex;gap:6px;color:var(--vw-warning)}
.vw-zone-unknown .vw-icon{flex:none;width:15px;height:15px;margin-top:3px}
@media (min-width:1051px){.vw-pref:has(.vw-palette){max-width:780px}
.vw-pref .vw-palette{grid-template-columns:repeat(3,1fr)}}
.vw-pref>.vw-h3{margin:0 0 10px}
.vw-pref>.vw-note{margin:-4px 0 10px}
.vw-pref .vw-palette{margin:0}
.vw-pref-note{display:flex;align-items:start;gap:6px;min-height:21px;margin:8px 0 0;color:var(--vw-muted);font-size:var(--vw-text-sm);overflow-wrap:anywhere}
.vw-pref-note.is-urgent{color:var(--vw-warning)}
.vw-pref-note .vw-icon{flex:none;width:15px;height:15px;margin-top:3px;color:var(--vw-success)}
.vw-pref-note.is-urgent .vw-icon{color:inherit}
.vw-segmented .vw-btn[aria-disabled=true],.vw-palette .vw-btn[aria-disabled=true],.vw-select[aria-disabled=true]{cursor:default}
.vw-select[aria-disabled=true]{opacity:.6}
.vw-zone-box{position:relative}
.vw-zone-box>.vw-icon{position:absolute;top:14px;left:13px;width:16px;height:16px;color:var(--vw-muted);pointer-events:none}
.vw-zone .vw-input{box-sizing:border-box;width:100%;min-width:0;height:44px;margin:0;padding:0 12px 0 38px;font-size:16px;text-overflow:ellipsis}
.vw-zone .vw-input[aria-disabled=true]{opacity:.6;cursor:default}
.vw-zone .vw-input::placeholder{color:var(--vw-fg);opacity:1}
.vw-zone .vw-input[aria-expanded=true]::placeholder{color:var(--vw-muted)}
.vw-zone>.vw-note{margin:8px 0 0}
.vw-zone-pop{position:absolute;z-index:5;top:48px;left:0;right:0;box-sizing:border-box;max-height:min(340px,45vh);overflow-y:auto;overscroll-behavior:contain;scroll-margin:12px;padding:6px;border:1px solid var(--vw-edge);border-radius:var(--vw-radius-md);background:var(--vw-panel);box-shadow:0 8px 28px var(--vw-dark-27)}
.vw-zone-region{padding:12px 10px 4px;color:var(--vw-muted);font-size:var(--vw-text-sm)}
.vw-zone-opt{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:36px;padding:0 10px;border-radius:var(--vw-radius-sm);cursor:pointer}
.vw-zone-opt>span{min-width:0;overflow-wrap:anywhere}
.vw-zone-opt>small{flex:none;color:var(--vw-muted);font-size:var(--vw-text-sm);font-variant-numeric:tabular-nums}
.vw-zone-opt:hover,.vw-zone-opt.is-active{background:var(--vw-wash)}
.vw-zone-opt.is-active{box-shadow:inset 0 0 0 2px var(--vw-accent)}
.vw-zone-opt[aria-selected=true]>span{font-weight:600;color:var(--vw-accent)}
.vw-zone-none{margin:0;padding:9px 10px;color:var(--vw-muted);overflow-wrap:anywhere}
.vw-device{text-decoration:none}
.vw-devices--bars .vw-device .vw-icon{color:var(--vw-muted)}
.vw-devices--compact .vw-device,.vw-devices--large .vw-device{justify-content:flex-start}
.vw-devices--compact .vw-device{flex-direction:column;gap:9px}
.vw-devices .vw-caption{width:100%;text-align:center}
.vw-devices .vw-caption b{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;white-space:normal;overflow-wrap:anywhere}
.vw-devices .vw-device-id{white-space:normal;overflow:visible;overflow-wrap:anywhere;font:var(--vw-text-xs)/1.5 var(--vw-font-mono)}
.vw-devices time{font:inherit}
@media (min-width:701px){.vw-devices--compact{grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}
.vw-devices--large{grid-template-columns:repeat(auto-fit,minmax(180px,1fr))}}
@media (min-width:701px){.vw-devices--bars .vw-device{grid-template-columns:26px minmax(0,180px) minmax(60px,1fr) 270px}
.vw-devices--bars .vw-device :is(b,small){white-space:normal;overflow:visible;overflow-wrap:anywhere}}
.vw-kinds-bar{display:block;width:100%;height:12px;margin:4px 0 12px}
.vw-kinds-part{stroke:var(--vw-bg);stroke-width:2}
.vw-kinds-part--0{fill:var(--vw-category-1)}
.vw-kinds-part--1{fill:var(--vw-category-2)}
.vw-kinds-part--2{fill:var(--vw-category-3)}
.vw-kinds-part--3{fill:var(--vw-category-4)}
.vw-kinds-part--4{fill:var(--vw-category-5)}
.vw-kinds-part--5{fill:var(--vw-category-6)}
.vw-kinds-part--6{fill:var(--vw-category-7)}
.vw-kinds{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px 24px;margin:0;padding:0;list-style:none;font-size:var(--vw-text-md)}
.vw-kinds li{display:flex;align-items:center;gap:7px;min-width:0}
.vw-kinds span{min-width:0;overflow-wrap:break-word}
.vw-kinds-key{flex:none;width:12px;height:12px}
.vw-kinds-key .vw-kinds-part{stroke:none}
.vw-kinds .vw-icon{flex:none;width:17px;height:17px;color:var(--vw-muted)}
.vw-kinds b{font-weight:600;font-variant-numeric:tabular-nums}
@media (forced-colors:active){.vw-kinds-part{fill:CanvasText;stroke:Canvas}}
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
.vw-path{overflow-wrap:anywhere;min-width:0}
.vw-path-mark{display:inline-flex;align-items:center;gap:5px;color:var(--vw-warning);font:var(--vw-text-xs)/1.5 var(--vw-font-body,inherit)}
.vw-cell-main small.vw-path-mark{color:var(--vw-warning);font-family:inherit}
.vw-path-mark .vw-icon{flex:none;width:14px;height:14px}
.vw-table th.vw-change{width:40%;min-width:13rem}
.vw-table td.vw-who{min-width:8.5rem}
.vw-table td.vw-when{white-space:nowrap;font-variant-numeric:tabular-nums}
.vw-filters{display:grid;grid-template-columns:repeat(3,minmax(0,15rem)) minmax(8rem,1fr);gap:8px 14px;align-items:end;margin:4px 0 16px}
.vw-filter-panel{display:contents}
.vw-filter-toggle{display:none}
.vw-filter-toggle .vw-icon{width:16px;height:16px}
.vw-filter-toggle[aria-expanded=true] .vw-icon{transform:rotate(90deg)}
.vw-filter-tools{display:flex;flex-direction:column;align-items:start;justify-content:end;min-width:0}
.vw-filter-tools .vw-btn{padding-inline:0}
@media (min-width:1280px){.vw-filter-tools{flex-direction:row;align-items:center;justify-content:start;gap:12px;min-height:40px}}
.vw-filter-count{color:var(--vw-muted);font-size:var(--vw-text-sm);white-space:nowrap}
.vw-filters .vw-field label{font-size:var(--vw-text-sm);color:var(--vw-muted)}
.vw-filters .vw-select{width:100%;min-width:0;padding:0 12px;font-size:16px}
.vw-filters :is(.vw-select,.vw-input){box-sizing:border-box;height:40px;margin:0}
.vw-feed{position:relative}
.vw-section:has(.vw-history-tools){flex-wrap:wrap}
.vw-history-tools{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-left:auto}
.vw-hours-tools{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 16px;padding-inline:var(--vw-cell-x)}
.vw-hours-filter{display:inline-flex;align-items:center;gap:10px;min-height:var(--vw-tap);cursor:pointer}
.vw-hours-note{padding-inline:var(--vw-cell-x)}
.vw-hours-help{display:inline-flex;justify-content:flex-end}
.vw-dialog--detail:has(.vw-hours-detail) .vw-dialog-head .vw-h3{font-size:21px;letter-spacing:-.02em}
.vw-hours-subhead{margin:24px 0 8px;font-size:var(--vw-text-md);font-weight:600}
.vw-hours-count{margin:0;color:var(--vw-muted);font-size:var(--vw-text-sm);font-variant-numeric:tabular-nums}
.vw-feed[aria-busy=true]:before{content:'';position:absolute;z-index:1;top:0;left:0;right:0;height:2px;background:var(--vw-accent);transform-origin:left;animation:vw-feed-busy 1.1s ease-out infinite}
@keyframes vw-feed-busy{from{transform:scaleX(0)}to{transform:scaleX(1)}}
.vw-table--rows tr[aria-disabled=true]{cursor:default}
.vw-empty p{margin:0 0 12px}
.vw-changes{border-block:1px solid var(--vw-hair);font-size:var(--vw-text-md)}
.vw-changes li{display:grid;gap:2px;padding:10px 0;min-width:0}
.vw-changes li+li{border-top:1px solid var(--vw-hair)}
.vw-changes small{color:var(--vw-muted);font-size:var(--vw-text-sm);overflow-wrap:break-word}
.vw-changes .vw-row-link{justify-self:start;max-width:100%}
.vw-changes small.vw-path-mark{color:var(--vw-warning)}
.vw-filters .vw-filter-mark{grid-column:1/-1;margin:0;overflow-wrap:anywhere}
.vw-keyfacts{margin:6px 0;color:var(--vw-muted);font-size:var(--vw-text-md);overflow-wrap:break-word}
.vw-more{margin-top:8px;border-block:1px solid var(--vw-hair)}
.vw-more summary{padding:12px 2px;cursor:pointer;font-size:var(--vw-text-md);border-radius:var(--vw-radius-md)}
.vw-more summary:focus-visible{outline:2px solid var(--vw-accent);outline-offset:2px}
.vw-more .vw-pairs{margin-top:4px}
.vw-diff{list-style:none;padding:8px 0;margin:10px 0}
.vw-diff .vw-diff-line{display:grid;grid-template-columns:5ch 5ch 2ch minmax(0,1fr);gap:0 6px;margin:0;padding:4px 6px;border-radius:0}
.vw-diff-no{color:var(--vw-muted);text-align:right;font-variant-numeric:tabular-nums;user-select:none}
.vw-diff-sign{text-align:center;font-weight:700}
.vw-diff-text{min-width:0;white-space:pre-wrap;overflow-wrap:anywhere;tab-size:4}
.vw-diff-gap{margin:4px 0;padding:4px 6px;color:var(--vw-muted);text-align:center;white-space:normal}
.vw-table-wrap--open{overflow:visible}
.vw-menu-wrap{position:relative;display:inline-flex}
.vw-menu{position:fixed;z-index:10;top:0;left:0;box-sizing:border-box;max-height:calc(100vh - 16px);overflow-y:auto;display:grid;width:max-content;min-width:180px;max-width:min(320px,calc(100vw - 32px));padding:6px;border:1px solid var(--vw-hair);border-radius:var(--vw-radius-md);background:var(--vw-panel);box-shadow:0 8px 28px var(--vw-dark-27)}
.vw-menu-item{min-height:var(--vw-tap);padding:9px 12px;border:0;border-radius:var(--vw-radius-sm);background:none;color:var(--vw-fg);font:inherit;font-size:var(--vw-text-md);text-align:left;white-space:normal;overflow-wrap:break-word;cursor:pointer}
.vw-menu-item:hover,.vw-menu-item:focus-visible{background:var(--vw-wash)}
.vw-menu-item:focus-visible{outline:2px solid var(--vw-accent);outline-offset:-2px}
.vw-menu-item.is-danger{color:var(--vw-danger)}
.vw-term{position:relative;display:inline-flex;align-items:center;gap:2px}
.vw-term .vw-tip-text{top:100%;left:0}
.vw-find{max-width:420px;margin:16px 0 10px;padding-inline:var(--vw-cell-x)}
.vw-find .vw-input{box-sizing:border-box;width:100%;margin:0}
.vw-fold{display:inline-block;vertical-align:top}
.vw-fold summary{position:relative;width:fit-content;cursor:pointer;border-radius:4px;white-space:nowrap}
.vw-fold summary:focus-visible{outline:2px solid var(--vw-accent);outline-offset:2px}
.vw-fold ul{display:grid;gap:4px;margin:6px 0 2px;font-size:var(--vw-text-sm);white-space:normal;overflow-wrap:break-word}
.vw-record-text{max-width:70ch;margin:14px 0 6px;font-size:var(--vw-text-md);white-space:pre-wrap;overflow-wrap:anywhere}
.vw-cell-title--top{align-items:start}
.vw-pick{display:flex;flex:none;margin:-11px;padding:13px 12px 12px;cursor:pointer}
@media (min-width:701px){.vw-clamp{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;color:var(--vw-muted);font-size:var(--vw-text-sm)}}
.vw-free{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 24px;align-items:center;margin:24px 0 4px;padding:22px 24px;border:1px solid var(--vw-hair);border-radius:var(--vw-radius-lg);background:var(--vw-wash)}
.vw-free-copy{display:grid;gap:5px;min-width:0}
.vw-free-copy h2{overflow-wrap:break-word;font-variant-numeric:tabular-nums}
.vw-free-copy p{margin:0;overflow-wrap:break-word}
.vw-free-sub{font-size:var(--vw-text-base);font-weight:600}
.vw-free-help{max-width:62ch;color:var(--vw-muted);font-size:var(--vw-text-sm);text-wrap:pretty}
.vw-free .vw-btn{white-space:nowrap}
.vw-free>.vw-notice{grid-column:1/-1;margin:8px 0 0}
.vw-bar{display:block;height:6px;border-radius:3px;overflow:hidden;background:color-mix(in srgb,var(--vw-muted) 26%,transparent)}
.vw-bar i{display:block;height:100%;width:var(--vw-progress,0%);border-radius:3px;background:var(--vw-accent)}
.vw-bar.is-high i{background:var(--vw-warning)}
.vw-free .vw-bar{max-width:420px;margin:6px 0 4px}
.vw-uses{margin:0;border-block:1px solid var(--vw-hair)}
.vw-use{position:relative;display:grid;grid-template-columns:minmax(0,220px) minmax(0,1fr);gap:4px 24px;align-items:center;padding:12px 0}
.vw-use+.vw-use{border-top:1px solid var(--vw-hair)}
.vw-use dt{display:flex;align-items:center;gap:2px;min-height:26px;font-size:var(--vw-text-md);font-weight:500}
.vw-use dd{margin:0;display:grid;gap:6px;min-width:0;font-size:var(--vw-text-md)}
.vw-use-size{display:flex;flex-wrap:wrap;gap:2px 8px;align-items:baseline;font-variant-numeric:tabular-nums}
.vw-use-size b{font-weight:600}
.vw-use-size span{color:var(--vw-muted);font-size:var(--vw-text-sm)}
.vw-use .vw-tip-text{top:40px;left:0}
.vw-more--page{margin-top:30px}
.vw-more--page>:last-child{margin-bottom:14px}
.vw-main{min-width:0}
.vw-content{min-width:0}
@media (pointer:coarse),(max-width:1050px){.vw-header .vw-btn,.vw-content .vw-btn,.vw-dialog .vw-btn,.vw-nav-item{min-height:var(--vw-tap);min-width:var(--vw-tap)}
.vw-content :is(.vw-select,.vw-input),.vw-dialog :is(.vw-select,.vw-input){min-height:var(--vw-tap)}
.vw-zone-opt{min-height:var(--vw-tap)}
.vw-switch{margin:10px 0}
.vw-row-link.vw-path{display:flex;align-items:center;min-height:var(--vw-tap)}
.vw-table--rows .vw-row-link.vw-path{display:inline;min-height:0}
.vw-fold summary:after{content:'';position:absolute;inset:-12px -10px}}
@media (max-width:700px){.vw-heading-tools{justify-content:start}
.vw-history-tools{flex:1 0 100%;justify-content:flex-start;margin-left:0}
.vw-filters{grid-template-columns:auto minmax(0,1fr);align-items:center;gap:10px 12px;margin:-6px 0 12px}
.vw-filter-toggle{display:inline-flex}
.vw-fact .vw-progress{display:none}
.vw-filter-panel{display:grid;gap:10px;grid-column:1/-1;grid-row:2}
.vw-filter-panel[data-open=false]{display:none}
.vw-filter-tools{grid-column:2;grid-row:1;flex-direction:row;align-items:center;justify-content:end;gap:4px 12px;flex-wrap:wrap}
.vw-filter-panel[data-open=true]~.vw-filter-tools{grid-column:1/-1;grid-row:3;justify-content:start}
.vw-free{grid-template-columns:minmax(0,1fr);padding:18px 16px;gap:12px}
.vw-free .vw-btn{justify-self:start}
.vw-use{grid-template-columns:minmax(0,1fr);gap:2px}
.vw-use dt{min-height:var(--vw-tap)}
.vw-use .vw-tip-btn.vw-focusable{width:var(--vw-tap);height:var(--vw-tap);margin-left:-4px}
.vw-use .vw-tip-btn.vw-focusable:after{inset:0}
.vw-use .vw-tip-text{top:46px;right:0;width:auto;max-width:none}
.vw-table--stack td.vw-when{white-space:normal}
.vw-table--stack :is(th.vw-change,td.vw-who){width:auto;min-width:0}
.vw-diff .vw-diff-line{grid-template-columns:4ch 4ch 2ch minmax(0,1fr);gap:0 4px;padding-inline:2px}
.vw-pairs{grid-template-columns:minmax(0,1fr)}
.vw-pairs dt{margin-top:6px}
.vw-record--stack .vw-record-choice{flex-basis:100%}
.vw-record-side{margin-left:32px}
.vw-devices--bars .vw-device{grid-template-columns:20px minmax(0,1fr)}
.vw-devices--bars .vw-device :is(b,small){grid-column:2;grid-row:auto;white-space:normal;overflow:visible;overflow-wrap:anywhere}
.vw-devices--bars .vw-track{grid-column:2;grid-row:auto}
.vw-devices--compact,.vw-devices--large{grid-template-columns:repeat(2,minmax(0,1fr))}
.vw-table--stack thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.vw-table--stack,.vw-table--stack :is(tbody,tr,td,th.vw-cell-head){display:block}
.vw-table--stack tr{padding:10px 0;border-top:1px solid var(--vw-hair)}
.vw-table--stack :is(td,th.vw-cell-head){border-top:0;padding:4px 2px;text-align:left}
.vw-table--stack td[data-label]::before{content:attr(data-label);display:block;color:var(--vw-muted);font-size:var(--vw-text-xs)}
.vw-table--stack .vw-num{text-align:left;white-space:normal}
.vw-table--stack tr.is-selected{background:var(--vw-wash)}
.vw-table--rows :is(th.vw-change,td.vw-who){width:auto;min-width:0}
.vw-table--rows td.vw-when{white-space:nowrap}
.vw-fact-id{font:var(--vw-text-xs)/1.5 var(--vw-font-mono)}
.vw-fact-id:before{content:'·';margin:0 6px}
.vw-table--rows .vw-cell-head{flex-basis:1px}
.vw-table--rows .vw-fact--fold{flex:0 0 100%;box-sizing:border-box;padding-left:28px;white-space:normal}
.vw-table--rows .vw-fact~.vw-fact--fold:before{content:none}}`;
