---
id: OAB-71
title: Probe iPhone Obsidian action link delivery
status: In Progress
assignee: []
created_date: '2026-12-01T11:19:00Z'
updated_date: '2026-12-01T11:30:00Z'
labels: []
dependencies: []
references:
  - /tmp/vaultwire-iphone-link-probe-plan.md
type: task
ordinal: 113000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Measure whether Obsidian on iPhone delivers a Vaultwire diagnostic action after a cold start. Use the real plugin and open only the existing test note `Prueba Deep Link iPhone.md`. Do not use the personal vault, real credentials, or device writes. A cold-start conclusion needs owner evidence from a physical iPhone.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 Default stable bundles do not include the diagnostic action probe.
- [x] #2 The diagnostic action uses Obsidian's documented protocol action form and opens only the exact existing test note after the workspace is ready.
- [x] #3 Tests cover action receipt, readiness, successful note open, missing note, and safe plugin unload without credentials or personal vault access.
- [x] #4 A diagnostic ZIP contains the expected installable assets, and its checksum and local durable path are reported.
- [x] #5 Validation reports actual build contents and does not claim cold-start success.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Add a failing lifecycle test for Obsidian's documented protocol action form, register receipt before asynchronous session restoration, and cover readiness, open success, missing note, and unload behavior. 2. Implement a diagnostic-only build flag that defaults off, displays a receipt notice, ignores external paths, and opens only the exact existing test note after readiness. 3. Run focused tests, bun run docs:check, bun run check, build production and diagnostic artifacts, inspect ZIP contents, and run the required code review. 4. Create a separate installable ZIP outside the worktree, report its checksum, link, install and rollback instructions, and remote-delivery boundary. 5. Commit the scoped changes without push, release, deploy, PR, or merge.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
TDD RED: bun run --cwd apps/plugin test -- lifecycle.test.ts failed because the diagnostic action was not registered and missing-note behavior was absent. GREEN: focused artifact and lifecycle tests passed 63 tests, including receipt before asynchronous restore, readiness, exact-note open, missing-note notice, duplicate suppression, obsolete callback after reload, and unload fencing. bun run docs:check passed. bun run check passed: Biome, documentation, all workspace typechecks, 2,461 tests passed and 1 skipped, and all builds completed. Biome reported 16 pre-existing warnings and 3 informational diagnostics outside this change. The Worker build used Wrangler --dry-run only. The stable bundle contains no diagnostic action or target-note marker. Diagnostic bundle contains the action and exact target and includes only main.js and manifest.json. ZIP: ~/Downloads/vaultwire-iphone-link-probe/vaultwire-iphone-link-probe.zip. SHA-256: 48889cbb99f7a704493471556fa6ea738557788b5089c997a52d183d55ea9526. No personal vault, device, release, deployment, push, PR, or merge operation occurred. A remote owner download was not published. Parent must deliver the prepared ZIP through an approved separate channel and obtain physical-device results. Cold-start success is not claimed. Code review found no blockers. The required independent reviewer gate remains with the parent.

Correction: bun run check recorded 2,599 passed tests and 1 skipped test. This replaces the earlier total of 2,461.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added a diagnostic-only Obsidian action probe with early registration, fixed-note open after workspace readiness, and unload/reload fencing. Stable bundles omit the probe. Full checks and real bundle inspection passed. Prepared a separate installable ZIP and recorded its checksum. Device cold-start results and remote owner delivery remain pending.
<!-- SECTION:FINAL_SUMMARY:END -->
