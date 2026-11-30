# OAB-70: Match the note bridge to the dashboard

**Goal:** Make `/open` look like Vaultwire while keeping its single purpose clear. The owner confirmed that the existing handoff works on iPhone, web, and the Mac app.

## Owner decisions

Use a compact centered card rather than the dashboard shell. Share its Rosé Pine colors, system font, wave mark, controls and panel shape. No sidebar, admin links, metrics, or remote assets. Keep UI copy in English.

## Layout

```text
[wave] Vaultwire

Open in Obsidian
If the note does not open, use the button below.

[ Open in Obsidian ]   [ Copy link ]

Note link and selectable URI (secondary detail)
```

Use one short status line for invalid links, blocked navigation, and copy feedback. Do not claim success when the browser requests a handoff. Keep the URI selectable when clipboard access fails. Let the actions stack on small screens. Preserve visible keyboard focus and useful touch targets.

## Implementation and verification

- [ ] Start with failing shipped-page tests for the brand, action hierarchy, and stylesheet policy. Use `apps/worker/src/transport/owner-pages/tokens.css.ts` and `shell.ts` as the design source. Share the small reusable pieces. Do not import dashboard navigation or duplicate its entire stylesheet.
- [ ] Update the static markup in `apps/worker/src/transport/open-page.ts`. Keep fragment validation, current-target checks, navigation, clipboard fallback and live status intact. Preserve disabled and hidden states in CSS.
- [ ] Authorize only the exact static stylesheet by CSP hash. Keep external resources, connections and framing blocked. Check the served bytes against the hash and preserve the script policy.
- [ ] Inspect the real page locally at 390px and desktop widths with synthetic fragments. Check valid and invalid links, keyboard focus, long URIs, and manual selection. Distinguish visual inspection from markup tests. Do not access a personal vault.
- [ ] Run focused tests, `bun run docs:check`, and `bun run check`. Review the branch before publication. No change to MCP, URLs, or deployment settings.
