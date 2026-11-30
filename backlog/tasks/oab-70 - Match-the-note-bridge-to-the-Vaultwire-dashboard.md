---
id: OAB-70
title: Match the note bridge to the Vaultwire dashboard
status: Done
assignee:
  - '@pi'
created_date: '2026-11-30T16:32:00Z'
updated_date: '2026-11-30T17:16:00Z'
labels: []
dependencies: []
ordinal: 112000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The owner confirmed the handoff works on web, iPhone, and the Mac app. The public page still shows unstyled browser controls.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 The public bridge uses the dashboard brand, palette, typography, and action hierarchy without owner navigation.
- [x] #2 Mobile and desktop layouts keep open, copy, and manual selection accessible.
- [x] #3 The existing handoff and privacy tests pass with a strict stylesheet hash policy.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Use a compact branded card, shared design values, one primary button, and a secondary copy action. Check the shipped page at phone and desktop widths with synthetic paths.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented the bridge card with shared Rosé Pine tokens and the dashboard wave mark. Added brand and exact stylesheet-hash tests. Focused open-page tests pass (28/28). docs:check passes. bun run check passes. Markup tests exercised synthetic valid and invalid fragments, keyboard-target state, long URI constraints, blocked handoff, and clipboard selection fallback. Visual browser inspection and screenshots were not available because this environment has no browser executable.

Visual checks used local Chrome 158 at 390x844 and 1440x1000 with synthetic fragments and an isolated temporary profile. Screenshots outside the repository: /tmp/vaultwire-oab70/mobile-valid.png, /tmp/vaultwire-oab70/desktop-valid.png, /tmp/vaultwire-oab70/mobile-invalid.png, /tmp/vaultwire-oab70/mobile-long-uri.png, /tmp/vaultwire-oab70/mobile-keyboard-focus.png, and /tmp/vaultwire-oab70/mobile-copy-fallback.png. Mobile actions stacked, desktop actions stayed in one row, and neither viewport had horizontal page overflow. Invalid input hid Copy and disabled Open. Keyboard focus showed a 3px foam outline. Clipboard failure selected the full URI and showed fallback status. A 460-character URI stayed in a one-line field, so the screenshot showed only its leading text. The full URI remained selectable. Chrome blocked the obsidian scheme because the page had no user gesture. No app or vault opened. CSP blocked remote page resources.

Correction: the earlier note said visual browser checks were unavailable. The later Chrome screenshots and measurements above complete those local checks.

Review correction: automated tests assert the visible action names in recovery and copy messages, exact script and stylesheet hash directives, and every restrictive CSP directive. Existing fixture tests verify URI validation, disabled and hidden controls, and clipboard fallback calls. Those checks do not prove layout or visual focus. Local Chrome 158 screenshots now show the actual bridge at 390x844 and 1440x1000. The long 460-character URI appears clipped in its one-line field, although the full value is selectable. The Open control shows a 3px foam focus outline. Updated screenshots: /tmp/vaultwire-oab70/mobile-valid.png, /tmp/vaultwire-oab70/desktop-valid.png, /tmp/vaultwire-oab70/mobile-invalid.png, /tmp/vaultwire-oab70/mobile-long-uri.png, /tmp/vaultwire-oab70/mobile-keyboard-focus.png, and /tmp/vaultwire-oab70/mobile-copy-fallback.png.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
The public note bridge uses the dashboard palette, brand mark, and action styles. Chrome checks covered phone and desktop layouts with synthetic paths. The 28 focused tests and project check passed. The owner approved the final diff at 9a7d365.
<!-- SECTION:FINAL_SUMMARY:END -->
