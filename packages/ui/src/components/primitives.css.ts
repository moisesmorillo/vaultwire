/**
 * Small shared parts: icon, text helpers, buttons, glass, fields, switch, segmented control,
 * tabs, notices and the focus and motion rules.
 * @packageDocumentation
 */

/** Styles of the small parts that every surface uses. */
export const PRIMITIVES_CSS = `[class*="vw-"][hidden]{display:none!important}
.vw-icon{width:20px;height:20px;flex:none;vertical-align:middle}
.vw-h1{margin:0;padding:0;font-size:var(--vw-text-h1);font-weight:700;letter-spacing:-.048em;line-height:1.15;color:var(--vw-fg)}
.vw-h2{margin:0;padding:0;font-size:var(--vw-text-h2);font-weight:700;letter-spacing:-.035em;color:var(--vw-fg)}
.vw-h3{margin:0;padding:0;font-size:var(--vw-text-lg);font-weight:700;letter-spacing:-.02em;color:var(--vw-fg)}
.vw-muted{color:var(--vw-muted);font-size:var(--vw-text-sm)}
.vw-mono{font:var(--vw-text-sm)/1.55 var(--vw-font-mono)}
.vw-row,.vw-between{display:flex;align-items:center;gap:10px}
.vw-between{justify-content:space-between}
.vw-push{margin-left:auto}
.vw-wrap{overflow-wrap:anywhere;min-width:0}
.vw-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.vw-btn{cursor:pointer;background:none;border:0;height:auto;display:inline-flex;align-items:center;justify-content:center;gap:9px;padding:9px 12px;border-radius:var(--vw-radius-md);transition:background var(--vw-ease);touch-action:manipulation;font:inherit;color:inherit;letter-spacing:inherit;text-decoration:none;box-shadow:none}
.vw-btn:hover{background:var(--vw-wash)}
.vw-btn:active{transform:translateY(1px)}
.vw-btn:disabled,.vw-btn[aria-disabled=true]{cursor:default;opacity:.42}
.vw-btn--primary{background:var(--vw-fg);color:var(--vw-bg);font-weight:600;padding:8px 16px}
.vw-btn--primary:hover{background:var(--vw-accent)}
.vw-btn--primary:disabled:hover{background:var(--vw-fg)}
.vw-btn--outline{border:1px solid var(--vw-hair);background:var(--vw-wash)}
.vw-btn--outline:hover{background:var(--vw-ice)}
.vw-btn--danger{border:1px solid color-mix(in srgb,var(--vw-danger) 45%,transparent);background:color-mix(in srgb,var(--vw-danger) 5%,transparent);color:var(--vw-danger)}
.vw-btn--danger:hover{background:color-mix(in srgb,var(--vw-danger) 10%,transparent)}
.vw-btn--link{color:var(--vw-accent);font-size:var(--vw-text-sm)}
.vw-btn--icon{padding:10px;min-width:var(--vw-tap);min-height:var(--vw-tap)}
.vw-btn:focus-visible,.vw-input:focus-visible,.vw-select:focus-visible,.vw-switch:focus-visible,.vw-check:focus-visible,.vw-tab:focus-visible,.vw-focusable:focus-visible{outline:2px solid var(--vw-accent);outline-offset:2px}
.vw-glass{border:1px solid var(--vw-hair);background:linear-gradient(112deg,var(--vw-wash),transparent 65%),var(--vw-ice);box-shadow:inset 0 1px 0 var(--vw-light-9),0 8px 28px var(--vw-dark-3);border-radius:var(--vw-radius-lg);backdrop-filter:blur(var(--vw-blur));-webkit-backdrop-filter:blur(var(--vw-blur))}
.vw-kbd{font:var(--vw-text-xs) system-ui;border:1px solid var(--vw-hair);padding:1px 5px;border-radius:5px}
.vw-swatch{display:inline-block;width:26px;height:26px;border-radius:var(--vw-radius-sm);background:linear-gradient(145deg,var(--vw-swatch-a) 26%,var(--vw-swatch-b) 68%,var(--vw-swatch-a) 76%);box-shadow:inset 0 0 0 1px var(--vw-light-40),inset 0 -5px 12px var(--vw-light-13);flex:none}
.vw-count{font-style:normal;margin-left:auto;font-size:var(--vw-text-xs);border-radius:20px;background:var(--vw-warning);color:var(--vw-bg);padding:1px 7px}
.vw-badge{font-size:var(--vw-text-xs);color:var(--vw-accent);padding:4px 9px;border-radius:var(--vw-radius-sm);background:var(--vw-ice);white-space:nowrap}
.vw-chip{display:inline-flex;align-items:center;gap:6px;font-size:var(--vw-text-xs);color:var(--vw-muted);padding:3px 9px;border-radius:20px;border:1px solid var(--vw-hair);white-space:nowrap}
.vw-chip:before{content:'';width:6px;height:6px;border-radius:50%;background:currentColor}
.vw-chip--success{color:var(--vw-success)}
.vw-chip--warning{color:var(--vw-warning)}
.vw-chip--danger{color:var(--vw-danger)}
.vw-chip--accent{color:var(--vw-accent)}
.vw-input,.vw-select{width:100%;padding:12px;border-radius:var(--vw-radius-md);border:1px solid var(--vw-edge);background:var(--vw-wash);color:var(--vw-fg);font:inherit;font-size:16px}
.vw-select{width:auto;padding:9px 10px;background:var(--vw-panel);font-size:var(--vw-text-md)}
.vw-input::placeholder{color:var(--vw-muted)}
.vw-field{display:grid;gap:6px}
.vw-field>span{font-size:var(--vw-text-sm);color:var(--vw-muted)}
.vw-check{accent-color:var(--vw-accent);width:19px;height:19px;flex:none;margin:0}
.vw-switch{cursor:pointer;width:44px;height:25px;border:0;border-radius:22px;background:var(--vw-hair);padding:3px;flex:none;display:block;box-shadow:inset 0 0 0 1px var(--vw-edge);touch-action:manipulation}
.vw-switch:after{content:'';display:block;width:19px;height:19px;border-radius:50%;background:var(--vw-fg);transition:transform .18s}
.vw-switch[aria-checked=true]{background:var(--vw-accent)}
.vw-switch[aria-checked=true]:after{transform:translateX(19px);background:var(--vw-bg)}
.vw-switch:disabled{cursor:default;opacity:.42}
.vw-segmented{display:flex;padding:3px;gap:2px;border:1px solid var(--vw-hair);border-radius:12px;background:var(--vw-wash)}
.vw-segmented .vw-btn{padding:6px 10px;color:var(--vw-muted);font-size:var(--vw-text-sm);gap:6px;border-radius:var(--vw-radius-sm)}
.vw-segmented .vw-btn[aria-pressed=true]{background:var(--vw-panel);box-shadow:0 1px 4px var(--vw-dark-13),inset 0 0 0 1px var(--vw-hair);color:var(--vw-accent)}
.vw-segmented .vw-icon{width:17px}
.vw-tabs{border-bottom:1px solid var(--vw-hair);display:flex;gap:21px;margin-bottom:10px;overflow:auto}
.vw-tab{cursor:pointer;background:none;border:0;height:auto;border-radius:0;border-bottom:2px solid transparent;color:var(--vw-muted);padding:12px 2px;white-space:nowrap;font:inherit;font-size:var(--vw-text-md);box-shadow:none;text-decoration:none}
.vw-tab:focus-visible,.vw-table tr.vw-focusable:focus-visible{outline-offset:-2px}
.vw-tab.is-chosen,.vw-tab[aria-selected=true]{border-color:var(--vw-accent);color:var(--vw-fg);font-weight:600}
.vw-notice{padding:13px 15px;margin:10px 0;background:var(--vw-wash);border-radius:var(--vw-radius-md);font-size:var(--vw-text-sm);overflow-wrap:anywhere}
.vw-notice--warning{color:var(--vw-warning);background:color-mix(in srgb,var(--vw-warning) 8%,transparent)}
.vw-notice--danger{color:var(--vw-danger);background:color-mix(in srgb,var(--vw-danger) 8%,transparent)}
.vw-notice--success{color:var(--vw-success);background:color-mix(in srgb,var(--vw-success) 8%,transparent)}
.vw-actions{display:flex;gap:12px;justify-content:end;margin-top:22px}
.vw-actions--start{justify-content:start;margin-top:10px;flex-wrap:wrap}
.vw-mark{display:inline-block;width:26px;height:20px;transform:skew(-26deg);background:repeating-linear-gradient(90deg,currentColor 0 3px,transparent 3px 10px);flex:none}
.vw-brand{display:flex;align-items:center;gap:10px;font-size:23px;font-weight:650;letter-spacing:-.04em;color:var(--vw-fg)}
.vw-footnote{text-align:center;padding:14px 0 0;font-size:var(--vw-text-xs);color:var(--vw-muted)}
@keyframes vw-appear{from{opacity:.4;transform:translateY(3px)}}
@keyframes vw-turn{to{transform:rotate(1turn)}}
@keyframes vw-pulse{50%{opacity:.45}}
.vw-skeleton{border-radius:var(--vw-radius-sm);background:var(--vw-wash);color:transparent;animation:vw-pulse 1.4s ease-in-out infinite}`;

/**
 * Rules that must come after every component: the surfaces without backdrop blur and the
 * reduced-motion override.
 */
export const FALLBACKS_CSS = `@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))){.vw-glass{background:linear-gradient(112deg,var(--vw-wash),transparent 65%),var(--vw-panel)}.vw-dialog{background:var(--vw-panel)}.vw-side{background:linear-gradient(165deg,var(--vw-side),var(--vw-bg) 53%,var(--vw-side))}}
@media (prefers-reduced-motion: reduce){[class*="vw-"],[class*="vw-"]:before,[class*="vw-"]:after{animation:none!important;transition:none!important}}`;
