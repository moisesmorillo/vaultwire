/**
 * Charts of the console: the plot of a time chart with its axis, marks, legend and value
 * readout, the list of horizontal bars, and the help button with its help text. The series
 * colors come from the series tokens. The second series also has a pattern, because some themes
 * have two series colors that are near.
 * @packageDocumentation
 */

/** Styles of the charts, the bar lists and the help button. */
export const CHART_CSS = `.vw-help-wrap{position:relative;display:inline-flex;vertical-align:middle}
.vw-help{position:relative;display:inline-grid;place-items:center;flex:none;width:24px;height:24px;margin:0;padding:0;border:0;border-radius:50%;background:none;box-shadow:none;color:var(--vw-muted);font:inherit}
.vw-help.vw-focusable{cursor:pointer}
.vw-help:after{content:'';position:absolute;inset:-10px}
.vw-help:hover,.vw-help[aria-expanded=true]{color:var(--vw-accent);background:var(--vw-ice)}
.vw-help .vw-icon{width:16px;height:16px}
.vw-help-row{display:flex;align-items:center;gap:6px;min-width:0}
.vw-help-tip{position:fixed;left:0;top:0;z-index:8;box-sizing:border-box;width:max-content;max-width:min(320px,calc(100vw - 24px));padding:10px 13px;border:1px solid var(--vw-edge);border-radius:var(--vw-radius-md);background:var(--vw-panel);color:var(--vw-fg);box-shadow:0 8px 28px var(--vw-dark-20);font-size:var(--vw-text-sm);font-weight:400;line-height:1.5;letter-spacing:0;text-align:left;text-wrap:pretty;white-space:normal}
.vw-charts{display:grid;gap:34px;margin:4px 0 10px}
.vw-chart{min-width:0}
.vw-chart-head{display:flex;align-items:center;gap:6px;margin-bottom:6px}
.vw-chart-title{margin:0;font-size:var(--vw-text-base);font-weight:600;letter-spacing:-.01em;color:var(--vw-fg)}
.vw-chart-note{margin:0 0 10px;max-width:62ch;color:var(--vw-muted);font-size:var(--vw-text-sm)}
.vw-legend{display:flex;flex-wrap:wrap;gap:4px 18px;margin:0 0 10px;padding:0;list-style:none;color:var(--vw-muted);font-size:var(--vw-text-sm)}
.vw-legend li{display:inline-flex;align-items:center;gap:7px}
.vw-legend-key{flex:none;width:20px;height:10px}
.vw-chart-plot{position:relative}
.vw-chart-svg{display:block;width:100%;overflow:visible}
.vw-chart-grid{stroke:var(--vw-hair);stroke-width:1}
.vw-chart-lane{fill:var(--vw-wash)}
.vw-chart-base{stroke:var(--vw-edge);stroke-width:1}
.vw-chart-axis{fill:var(--vw-muted);font-size:var(--vw-text-xs);font-variant-numeric:tabular-nums}
.vw-chart-s1{fill:var(--vw-series-1)}
.vw-chart-s2{fill:var(--vw-series-2)}
.vw-chart-stripe{stroke:var(--vw-bg);stroke-width:2}
.vw-chart-zero{fill:var(--vw-edge)}
.vw-chart-line{fill:none;stroke:var(--vw-series-1);stroke-width:2;stroke-linejoin:round;stroke-linecap:butt}
.vw-chart-band{fill:var(--vw-series-1);fill-opacity:.24}
.vw-bar-track{fill:var(--vw-hair)}
.vw-chart-reader{position:absolute;inset:0;border-radius:var(--vw-radius-sm);touch-action:pan-y}
.vw-chart-cursor{position:absolute;top:0;width:1px;margin-left:-.5px;background:var(--vw-muted);pointer-events:none}
.vw-chart-tip{position:absolute;top:0;z-index:2;box-sizing:border-box;width:max-content;min-width:150px;max-width:300px;padding:8px 11px;border:1px solid var(--vw-edge);border-radius:var(--vw-radius-md);background:var(--vw-panel);color:var(--vw-fg);box-shadow:0 8px 28px var(--vw-dark-20);font-size:var(--vw-text-sm);line-height:1.45;pointer-events:none}
.vw-chart-tip-hour{display:block;margin-bottom:4px;font-weight:600}
.vw-chart-tip-row{display:grid;grid-template-columns:20px minmax(0,1fr) auto;gap:8px;align-items:center}
.vw-chart-tip-row span{color:var(--vw-muted)}
.vw-chart-tip-row b{font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
.vw-chart-tip-state{color:var(--vw-muted)}
.vw-chart-empty{padding:34px 16px;border-block:1px solid var(--vw-hair)}
.vw-bars{display:grid;gap:14px;margin:0;padding:0;list-style:none}
.vw-bars li{display:grid;grid-template-columns:minmax(0,220px) minmax(60px,1fr) minmax(7ch,auto);gap:4px 16px;align-items:center;min-width:0;font-size:var(--vw-text-md)}
.vw-bar-name{display:grid;gap:1px;min-width:0}
.vw-bar-name b{font-weight:500;overflow-wrap:anywhere}
.vw-bar-name small{color:var(--vw-muted);font-size:var(--vw-text-xs);font-variant-numeric:tabular-nums}
.vw-bar{display:block;width:100%;height:12px;overflow:visible}
.vw-bar-value{font-weight:600;font-variant-numeric:tabular-nums;text-align:right;overflow-wrap:anywhere}
.vw-bars li.is-plain .vw-bar-value{grid-column:-2}
.vw-bars--plain li{grid-template-columns:minmax(0,220px) minmax(0,1fr)}
.vw-bars--plain .vw-bar-value{text-align:left}
@media (max-width:700px){.vw-charts{gap:28px}
.vw-bars li{grid-template-columns:minmax(0,1fr) minmax(7ch,auto)}
.vw-bar-name{grid-column:1/-1}
.vw-bars li.is-plain .vw-bar-name{grid-column:auto}
.vw-bars li.is-plain{grid-template-columns:auto minmax(7ch,1fr)}
.vw-bars--plain li{grid-template-columns:minmax(0,1fr)}
.vw-chart-tip{min-width:132px;max-width:232px}}
@media (forced-colors:active){.vw-chart-s1,.vw-chart-s2,.vw-chart-zero{fill:CanvasText}
.vw-chart-line{stroke:CanvasText}
.vw-chart-axis{fill:CanvasText}
.vw-chart-grid,.vw-chart-base{stroke:GrayText}
.vw-chart-band,.vw-chart-lane,.vw-bar-track{fill:GrayText}
.vw-chart-stripe{stroke:Canvas}}`;
