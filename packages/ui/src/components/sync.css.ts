/**
 * Device sync indicators in three views: bars, compact rings and large rings.
 * A ring or a bar shows progress only when the element sets `--vw-progress`.
 * @packageDocumentation
 */

/** Styles of the device indicators. `--vw-progress` is a percentage and defaults to complete. */
export const SYNC_CSS = `.vw-devices{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));row-gap:14px;padding:15px 0;border:1px solid var(--vw-hair);border-radius:var(--vw-radius-xl);background:linear-gradient(155deg,var(--vw-wash),transparent 62%);animation:vw-appear .25s ease-out}
.vw-device{min-width:0;gap:clamp(10px,1.5vw,25px);padding:4px 10px;border-radius:0;position:relative}
.vw-device+.vw-device{border-left:1px solid var(--vw-hair)}
.vw-device:first-child{border-radius:var(--vw-radius-lg) 0 0 var(--vw-radius-lg)}
.vw-device:last-child{border-radius:0 var(--vw-radius-lg) var(--vw-radius-lg) 0}
.vw-caption{display:grid;gap:4px;text-align:left;min-width:0}
.vw-caption b{font-size:16px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vw-caption small{color:var(--vw-muted);font-size:var(--vw-text-sm)}
.vw-dial{--vw-tone:color-mix(in srgb,var(--vw-muted) 68%,var(--vw-bg));width:clamp(72px,6.7vw,110px);aspect-ratio:1;border-radius:100%;position:relative;display:grid;place-items:center;flex:none;background:radial-gradient(circle,transparent 57%,var(--vw-light-29) 59%,transparent 61%,var(--vw-dark-27) 65%,var(--vw-light-40) 69%,transparent 71%),conic-gradient(from 32deg,var(--vw-tone),var(--vw-light-60) 12%,var(--vw-tone) 19%,var(--vw-bg) 33%,var(--vw-tone) 42%,var(--vw-light-66) 57%,var(--vw-tone) 68%,var(--vw-bg) 79%,var(--vw-tone));box-shadow:0 4px 12px var(--vw-dark-20),inset 0 0 0 1px var(--vw-light-33)}
.vw-dial:before,.vw-dial:after{content:'';position:absolute;inset:8%;border-radius:100%;background:radial-gradient(circle at 47% 85%,var(--vw-ice),transparent 70%),var(--vw-bg);box-shadow:inset 0 0 5px var(--vw-tone),0 0 0 1px var(--vw-dark-40)}
.vw-dial:after{inset:11%;background:repeating-conic-gradient(var(--vw-tone) 0 1.15deg,transparent 1.15deg 5deg);mask:radial-gradient(circle,transparent 60%,var(--vw-light-100) 61%);-webkit-mask:radial-gradient(circle,transparent 60%,var(--vw-light-100) 61%)}
.vw-dial.is-live{--vw-tone:var(--vw-accent);background:radial-gradient(circle,transparent 57%,var(--vw-light-40) 60%,transparent 62%,var(--vw-dark-13) 65%,var(--vw-light-40) 69%,transparent 71%),conic-gradient(var(--vw-tone) 28%,var(--vw-side) 40%,var(--vw-tone) 60%,var(--vw-tone) 83%,var(--vw-light-100) 98%,var(--vw-tone));box-shadow:0 0 24px var(--vw-ice),inset 0 0 0 1px var(--vw-tone)}
.vw-dial.is-measured{background:radial-gradient(circle,transparent 57%,var(--vw-light-40) 60%,transparent 62%,var(--vw-dark-13) 65%,var(--vw-light-40) 69%,transparent 71%),conic-gradient(var(--vw-tone) var(--vw-progress,100%),var(--vw-panel) var(--vw-progress,100%))}
.vw-dial.is-busy:after{animation:vw-turn 9s linear infinite}
.vw-dial.is-warning{--vw-tone:var(--vw-warning)}
.vw-dial.is-danger{--vw-tone:var(--vw-danger)}
.vw-dial>*{z-index:1}
.vw-dial .vw-icon{width:34%;height:34%}
.vw-devices--large{background:none;border:0}
.vw-devices--large .vw-dial{width:clamp(126px,13vw,205px);font-size:clamp(24px,3vw,48px);letter-spacing:-.06em}
.vw-devices--large .vw-device{flex-direction:column;gap:15px;border:0}
.vw-devices--large .vw-caption{text-align:center}
.vw-devices--bars{display:block;padding:0;border:0;background:none}
.vw-devices--bars .vw-device{display:grid;grid-template-columns:26px minmax(0,122px) 1fr minmax(0,155px);gap:12px;text-align:left;padding:12px;width:100%;border:0;border-bottom:1px solid var(--vw-hair);border-radius:0;justify-items:start}
.vw-devices--bars .vw-device small{color:var(--vw-muted);font-size:var(--vw-text-sm)}
.vw-devices--bars .vw-device :is(b,small){min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.vw-track{height:13px;width:100%;background:repeating-linear-gradient(90deg,var(--vw-muted) 0 2px,transparent 2px 7px);opacity:.55}
.vw-track.is-active{opacity:1;background:linear-gradient(to right,var(--vw-accent) var(--vw-progress,100%),var(--vw-hair) var(--vw-progress,100%));mask:repeating-linear-gradient(90deg,var(--vw-light-100) 0 2px,transparent 2px 7px);-webkit-mask:repeating-linear-gradient(90deg,var(--vw-light-100) 0 2px,transparent 2px 7px)}
@media (max-width:1180px){.vw-devices--compact .vw-device{flex-direction:column;gap:9px}
.vw-devices--compact .vw-caption{text-align:center}}
@media (max-width:1050px){.vw-devices--compact .vw-device{flex-direction:row}
.vw-devices--compact .vw-caption{text-align:left}
.vw-segmented .vw-btn{min-height:38px}}
@media (max-width:860px){.vw-devices--compact .vw-device{flex-direction:column}
.vw-devices--compact .vw-caption{text-align:center}
.vw-segmented--compact span{display:none}
.vw-segmented--compact .vw-btn{min-width:43px}
.vw-devices--bars .vw-device{grid-template-columns:25px minmax(0,110px) 1fr minmax(0,143px)}}
@media (max-width:700px){.vw-segmented--compact{gap:0;padding:2px}
.vw-segmented--compact .vw-btn{min-width:38px;padding:6px 8px}
.vw-devices--compact,.vw-devices--large{padding:12px 0}
.vw-device{padding:0 3px}
.vw-caption{gap:2px}
.vw-caption b{font-size:var(--vw-text-sm)}
.vw-caption small{font-size:11px}
.vw-dial{width:clamp(48px,14vw,70px)}
.vw-devices--large .vw-dial{width:clamp(76px,24vw,125px);font-size:20px}
.vw-devices--large .vw-device{gap:8px}
.vw-devices--bars .vw-device{grid-template-columns:20px 1fr auto;gap:7px 9px;padding:8px 3px;font-size:var(--vw-text-sm)}
.vw-devices--bars .vw-track{grid-row:2;grid-column:2/-1;height:8px}
.vw-devices--bars .vw-device small{grid-column:3;grid-row:1;font-size:var(--vw-text-xs)}}
@media (max-width:370px){.vw-segmented--compact .vw-btn{min-width:35px}
.vw-caption b{font-size:var(--vw-text-xs)}}`;
