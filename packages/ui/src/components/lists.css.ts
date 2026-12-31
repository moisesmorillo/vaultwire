/**
 * The list pattern of the console: a table whose rows open a detail, the detail window, the
 * paging control and the metric cards above a table.
 *
 * The metrics above a table are a group of cards (`.vw-metric-group`). Each card has the same
 * surface, border, radius and padding. A wide window shows the cards in one row of equal
 * columns, and the grid gives them one height. A phone shows an even count of cards in two
 * columns. It shows an odd count in one column of compact cards, with the label left and the
 * value right, so each card of a group has the same size. The help text of a phone shows below the complete group,
 * so it covers no help button. The caption below the cards (`.vw-metric-caption`) says what
 * they count, and it shows at each width. The group shares no rule with the table.
 *
 * A row table (`.vw-table--rows`) is a table on a wide window. At 700 px and below each row is
 * a card of two lines: the icon, the name and the end cell on line 1, and the facts in small
 * text on line 2. Line 2 starts below the name. A table without icons adds `.vw-table--plain`, so
 * line 2 starts at the cell edge. The phone form removes no cell. The head and the cell labels stay for assistive
 * technology, and no label shows before a cell.
 * @packageDocumentation
 */

/** Styles of the row table, the detail window, the paging control and the metrics. */
export const LISTS_CSS = `.vw-table--rows .vw-cell-head{text-align:left;font-weight:500;font-size:var(--vw-text-md);color:var(--vw-fg);white-space:normal;padding:13px var(--vw-cell-x);border-top:1px solid var(--vw-hair);overflow-wrap:break-word}
.vw-table--rows tbody tr.vw-focusable:hover .vw-cell-head{background:var(--vw-wash)}
.vw-table--rows tr.is-selected .vw-cell-head{background:var(--vw-wash)}
.vw-table--rows .vw-cell-end{white-space:nowrap}
.vw-table--rows .vw-cell-end:last-child{text-align:right}
.vw-table--rows .vw-fact--id{font:var(--vw-text-sm)/1.5 var(--vw-font-mono);color:var(--vw-muted);overflow-wrap:anywhere}
.vw-cell-title{display:flex;align-items:center;gap:10px;min-width:0}
.vw-cell-title>.vw-icon{width:18px;height:18px;color:var(--vw-muted)}
.vw-cell-title .vw-cell-main{flex:1;min-width:0;grid-template-columns:minmax(0,1fr)}
.vw-cell-label{display:none}
.vw-only-phone{display:none}
.vw-dialog.vw-dialog--detail{width:min(980px,94vw);max-height:88dvh;padding:0;overflow:hidden;flex-direction:column}
.vw-dialog.vw-dialog--detail[open]{display:flex}
.vw-dialog-head{flex:none;display:flex;align-items:start;justify-content:space-between;gap:12px;padding:16px 16px 12px 28px;border-bottom:1px solid var(--vw-hair)}
.vw-dialog-head .vw-h3{padding-top:9px}
.vw-dialog-body{flex:1;min-height:0;overflow:auto;padding:6px 28px 26px;overscroll-behavior:contain}
.vw-paging{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:14px 0;padding-inline:var(--vw-cell-x)}
.vw-paging .vw-btn{white-space:nowrap}
.vw-paging-size{display:flex;align-items:center;gap:8px;margin-left:auto;color:var(--vw-muted);font-size:var(--vw-text-sm)}
.vw-metric-group{margin:0 0 24px}
.vw-metrics{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);grid-auto-rows:1fr;gap:12px;margin:0}
.vw-metric{position:relative;padding:12px 16px 14px;display:grid;gap:3px;align-content:start;min-width:0;border:1px solid var(--vw-hair);border-radius:var(--vw-radius-md);background:var(--vw-wash)}
.vw-metric dt{display:flex;align-items:center;gap:2px;min-height:26px;color:var(--vw-muted);font-size:var(--vw-text-sm)}
.vw-metric dd{margin:0;display:grid;gap:3px;min-width:0}
.vw-metric-value{color:var(--vw-fg);font-size:20px;font-weight:600;letter-spacing:-.03em;line-height:1.2;font-variant-numeric:tabular-nums;overflow-wrap:break-word}
.vw-metric-note{color:var(--vw-muted);font-size:var(--vw-text-xs);font-weight:400;letter-spacing:0;overflow-wrap:break-word}
.vw-metric-note time{font:var(--vw-text-xs)/1.5 var(--vw-font-mono)}
.vw-metric-caption{margin:8px 0 0;color:var(--vw-muted);font-size:var(--vw-text-xs)}
.vw-tip{display:inline-flex}
.vw-tip-btn.vw-focusable{position:relative;display:inline-grid;place-items:center;width:26px;height:26px;padding:0;border:0;border-radius:50%;background:none;color:var(--vw-muted);cursor:pointer;touch-action:manipulation}
.vw-tip-btn.vw-focusable:after{content:'';position:absolute;inset:-9px}
.vw-tip-btn.vw-focusable:hover{background:var(--vw-wash);color:var(--vw-fg)}
.vw-tip-btn .vw-icon{width:15px;height:15px}
.vw-tip-text{display:none;position:absolute;z-index:4;top:42px;left:var(--vw-cell-x);width:max-content;max-width:min(300px,calc(100vw - 40px));padding:10px 12px;border:1px solid var(--vw-hair);border-radius:var(--vw-radius-md);background:var(--vw-panel);color:var(--vw-fg);font-size:var(--vw-text-sm);font-weight:400;letter-spacing:0;line-height:1.45;text-align:left;box-shadow:0 8px 28px var(--vw-dark-27)}
.vw-tip-text:before{content:'';position:absolute;left:0;right:0;top:-10px;height:10px}
.vw-tip:focus-within .vw-tip-text,.vw-tip.is-open .vw-tip-text{display:block}
@media (hover:hover){.vw-tip:hover .vw-tip-text{display:block}}
.vw-tip.is-closed .vw-tip-text{display:none}
@media (min-width:701px){.vw-metric:last-child:not(:first-child) .vw-tip-text{left:auto;right:var(--vw-cell-x)}}
@media (max-width:700px){.vw-table--rows thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.vw-table--rows,.vw-table--rows tbody{display:block}
.vw-table--rows tbody tr{display:flex;flex-wrap:wrap;align-items:center;min-height:var(--vw-tap);padding:9px var(--vw-cell-x);border-top:1px solid var(--vw-hair)}
.vw-table--rows tbody tr:before{content:'';order:2;flex:0 0 100%;height:0}
.vw-table--rows tbody tr:after{content:'';order:3;flex:0 0 28px;height:0}
.vw-table--rows.vw-table--plain tbody tr:after{flex-basis:0}
.vw-table.vw-table--rows tbody :is(th,td){display:block;width:auto;min-width:0;padding:0;border:0;background:none;text-align:left}
.vw-table--rows tbody tr.vw-focusable:hover,.vw-table--rows tbody tr.is-selected{background:var(--vw-wash)}
.vw-table--rows tbody tr.vw-focusable:hover :is(th,td),.vw-table--rows tbody tr.is-selected :is(th,td){background:none}
.vw-table--rows .vw-cell-head{order:0;flex:1 1 0;min-width:0}
.vw-table--rows .vw-cell-end{order:1;flex:none;margin-left:10px;font-size:var(--vw-text-sm)}
.vw-table--rows .vw-cell-end--action{margin:-3px 0 -25px 10px}
.vw-table--rows .vw-fact{order:4;flex:none;margin-top:1px;color:var(--vw-muted);font-size:var(--vw-text-sm);white-space:nowrap}
.vw-table--rows .vw-fact~.vw-fact:before{content:'·';margin:0 6px}
.vw-table--rows .vw-fact--fill{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.vw-table--rows .vw-fact--id{font-size:var(--vw-text-xs)}
.vw-cell-label{display:block;position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.vw-only-phone{display:inline}
.vw-only-desk{display:none}
.vw-dialog.vw-dialog--detail{width:100vw;max-width:100vw;height:100dvh;max-height:100dvh;margin:0;border:0;border-radius:0}
.vw-dialog-head{padding:calc(8px + env(safe-area-inset-top)) 8px 8px 16px}
.vw-dialog-body{padding:4px 16px calc(20px + env(safe-area-inset-bottom))}
.vw-paging{gap:8px}
.vw-paging-size{flex:0 0 100%;margin-left:0;justify-content:flex-end}
.vw-metric-group{margin-bottom:16px}
.vw-metrics{position:relative;grid-auto-flow:row;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.vw-metric{position:static;gap:1px;padding:9px 12px 11px}
.vw-metrics:has(>.vw-metric:last-child:nth-child(odd)){grid-template-columns:minmax(0,1fr)}
.vw-metrics:has(>.vw-metric:last-child:nth-child(odd)) .vw-metric{grid-template-columns:minmax(0,1fr) auto;align-content:center;align-items:center;gap:2px 12px;box-sizing:border-box;min-height:56px;padding-block:8px}
.vw-metrics:has(>.vw-metric:last-child:nth-child(odd)) .vw-metric dd{align-content:center;justify-items:end;text-align:right}
.vw-metric dt{font-size:var(--vw-text-xs);line-height:1.2}
.vw-metric-value{font-size:var(--vw-text-md);letter-spacing:-.01em}
.vw-metric .vw-tip-btn.vw-focusable{width:22px;height:22px}
.vw-metric .vw-tip-btn.vw-focusable:after{inset:-11px}
.vw-metrics .vw-tip-text{top:calc(100% + 6px);left:0;right:0;width:auto;max-width:none}}`;
