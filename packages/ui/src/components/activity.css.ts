/**
 * Activity timeline, the note-change detail panel and its diff lines.
 * @packageDocumentation
 */

/** Styles of the timeline and the change detail. `--vw-actor` colors one event's client. */
export const ACTIVITY_CSS = `.vw-split{display:grid;grid-template-columns:1fr 1fr;gap:4%;border-top:1px solid var(--vw-hair);margin-top:30px;padding-top:26px}
.vw-split>div{min-width:0}
.vw-split--full{display:block}
.vw-split-title{margin-bottom:14px}
.vw-event{width:100%;justify-content:start;text-align:left;padding:14px 12px;gap:14px;position:relative;border:1px solid transparent;font-size:var(--vw-text-md);min-height:56px}
.vw-event time{color:var(--vw-muted);font:var(--vw-text-sm)/1.55 var(--vw-font-mono);min-width:8ch}
.vw-event.is-selected{background:linear-gradient(125deg,var(--vw-light-6),transparent),var(--vw-wash);box-shadow:inset 0 1px 0 var(--vw-light-6)}
.vw-event strong{margin-right:4px;color:var(--vw-actor,var(--vw-fg))}
.vw-event span{overflow-wrap:anywhere;min-width:0}
.vw-event .vw-icon{color:var(--vw-actor,var(--vw-muted));width:19px}
.vw-event:not(:last-child):after{content:'';position:absolute;background:var(--vw-hair);height:calc(100% - 20px);width:1px;left:98px;top:calc(50% + 11px)}
.vw-detail{padding:21px 24px;background:linear-gradient(135deg,color-mix(in srgb,var(--vw-highlight) 10%,transparent),transparent 42%,color-mix(in srgb,var(--vw-success) 9%,transparent)),var(--vw-wash);overflow-wrap:anywhere;animation:vw-appear .25s ease-out}
.vw-detail .vw-h3,.vw-detail h3{margin:16px 0 4px}
.vw-diff{border-block:1px solid var(--vw-hair);margin:13px 0;padding:12px 0;font:var(--vw-text-sm)/1.55 var(--vw-font-mono);white-space:pre-wrap;overflow-wrap:anywhere}
.vw-diff-minus,.vw-diff-plus{display:block;margin:4px 0;padding:3px 8px}
.vw-diff-minus{background:color-mix(in srgb,var(--vw-danger) 15%,transparent)}
.vw-diff-plus{background:color-mix(in srgb,var(--vw-success) 15%,transparent)}
.vw-split--full .vw-event{display:grid;grid-template-columns:24px 95px 1fr auto;border-bottom:1px solid var(--vw-hair);border-radius:0}
.vw-split--full .vw-event:after{display:none}
.vw-split--full .vw-event time{order:4}
.vw-split--full .vw-event strong{color:var(--vw-fg)}
.vw-split--full .vw-event span{font-family:var(--vw-font-mono)}
@media (max-width:1180px){.vw-split{gap:2%}
.vw-event{gap:8px;padding-inline:6px}
.vw-event:not(:last-child):after{left:86px}
.vw-detail{padding:18px}
.vw-event time{font-size:var(--vw-text-xs)}}
@media (max-width:1050px){.vw-event{min-height:58px}}
@media (max-width:860px){.vw-split{grid-template-columns:1.04fr 1fr}
.vw-split-title{gap:0}
.vw-detail{padding:16px}
.vw-event time{font-size:11px}
.vw-event:not(:last-child):after{left:81px}
.vw-btn--link{padding:9px 5px}}
@media (max-width:700px){.vw-split{display:block;padding-top:16px;margin-top:19px}
.vw-split>.vw-detail{display:none}
.vw-split-title{margin-bottom:3px}
.vw-event{padding-block:11px;min-height:55px}
.vw-split--full .vw-event{grid-template-columns:20px 1fr auto;gap:5px}
.vw-split--full .vw-event span{grid-column:2/-1;grid-row:2;font-size:var(--vw-text-xs)}
.vw-split--full .vw-event time{grid-column:3;grid-row:1}
.vw-split--full .vw-event strong{grid-column:2}
.vw-split--full .vw-event .vw-icon{grid-column:1}
.vw-detail{padding:14px}}`;
