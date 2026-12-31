/**
 * Data views of the console that the prototype did not draw: tables, fact grids, step lists,
 * forms in a panel, the inspector column and the empty and error states. A table cell breaks
 * between words. Only an identifier breaks at any character, so a column is never narrower
 * than a word of its text.
 * @packageDocumentation
 */

/** Styles of tables, fact grids, steps, the inspector and screen states. */
export const DATA_CSS = `.vw-table-wrap{overflow-x:auto;border-top:1px solid var(--vw-hair)}
.vw-table{width:100%;border-collapse:collapse;font-size:var(--vw-text-md)}
.vw-table th{text-align:left;font-weight:500;font-size:var(--vw-text-sm);color:var(--vw-muted);padding:11px 12px;white-space:nowrap}
.vw-table td{padding:13px 12px;border-top:1px solid var(--vw-hair);vertical-align:middle;overflow-wrap:break-word}
.vw-table :is(code,.vw-wrap,.vw-cell-main small){overflow-wrap:anywhere}
.vw-table .vw-btn{white-space:nowrap}
.vw-table tr.is-selected td{background:var(--vw-wash)}
.vw-table tbody tr.vw-focusable{cursor:pointer}
.vw-table tbody tr.vw-focusable:hover td{background:var(--vw-wash)}
.vw-table .vw-num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.vw-cell-main{display:grid;gap:2px;min-width:0}
.vw-cell-main small{color:var(--vw-muted);font:var(--vw-text-xs)/1.5 var(--vw-font-mono)}
.vw-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));border-block:1px solid var(--vw-hair);margin:0}
.vw-stat{padding:16px 18px 16px 0;display:grid;gap:4px;align-content:start;min-width:0}
.vw-stat dt{color:var(--vw-muted);font-size:var(--vw-text-sm)}
.vw-stat dd{margin:0;font-size:22px;font-weight:600;letter-spacing:-.03em;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.vw-stat small{color:var(--vw-muted);font-size:var(--vw-text-xs)}
.vw-columns{display:grid;grid-template-columns:minmax(0,1fr) minmax(300px,420px);gap:clamp(18px,3%,44px);align-items:start}
.vw-inspector{padding:21px 24px;position:sticky;top:18px;overflow-wrap:anywhere;animation:vw-appear .25s ease-out;border:1px solid var(--vw-hair);border-radius:var(--vw-radius-lg);background:linear-gradient(135deg,var(--vw-wash),transparent 42%),var(--vw-panel)}
.vw-steps{display:flex;gap:8px;margin:14px 0;padding:0;list-style:none;flex-wrap:wrap}
.vw-step{flex:1;min-width:110px;padding:10px 12px;border-top:2px solid var(--vw-hair);color:var(--vw-muted);font-size:var(--vw-text-sm)}
.vw-step[aria-current=step]{border-color:var(--vw-accent);color:var(--vw-fg);font-weight:600}
.vw-meter{display:flex;gap:3px;height:10px;margin-top:6px}
.vw-meter i{flex:1;border-radius:2px;background:var(--vw-hair)}
.vw-meter i.is-held{background:var(--vw-accent)}
.vw-form{display:grid;gap:14px;max-width:460px}
.vw-form-row{display:flex;gap:12px;flex-wrap:wrap;align-items:end}
.vw-record{display:flex;gap:13px;padding:14px 0;align-items:start}
.vw-record+.vw-record{border-top:1px solid var(--vw-hair)}
.vw-record-copy{display:grid;gap:5px;min-width:0;overflow-wrap:anywhere}
.vw-record-copy small{color:var(--vw-muted);font-size:var(--vw-text-xs)}
.vw-prose{max-width:72ch;display:grid;gap:10px;color:var(--vw-muted);font-size:var(--vw-text-md);line-height:1.55}
.vw-state{display:grid;justify-items:center;gap:10px;text-align:center;padding:clamp(28px,7vw,70px) 16px;color:var(--vw-muted)}
.vw-state .vw-tile{margin-bottom:6px}
.vw-state .vw-h3,.vw-state h3{color:var(--vw-fg)}
.vw-state p{max-width:46ch}
.vw-empty{padding:22px 12px;color:var(--vw-muted);font-size:var(--vw-text-md)}
.vw-subnav{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 6px}
@media (max-width:1050px){.vw-columns{grid-template-columns:minmax(0,1fr)}
.vw-inspector{position:static}}
@media (max-width:700px){.vw-stats{grid-template-columns:repeat(2,minmax(0,1fr))}
.vw-stat dd{font-size:18px}
.vw-table th,.vw-table td{padding:10px 8px}
.vw-table .vw-hide-narrow{display:none}
.vw-inspector{padding:16px}}`;
