---
id: OAB-71
title: Probe iPhone Obsidian action link delivery
status: In Progress
assignee: []
created_date: '2026-12-01T11:19:00Z'
updated_date: '2026-12-01T11:45:58Z'
labels: []
dependencies: []
references:
  - /tmp/vaultwire-iphone-link-probe-plan.md
type: task
ordinal: 113000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Measure whether Obsidian on iPhone delivers the Vaultwire action after a cold start. Ship the narrow fixed-note probe through the ordinary plugin release and BRAT install path. Use only `Prueba Deep Link iPhone.md`. No personal vault, credentials, device writes, Worker changes, auth changes, or production-link changes. Owner device results remain pending and do not block this code task.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 The ordinary plugin build includes the fixed iPhone action, with no opt-in flag or separate diagnostic build.
- [x] #2 The action registers before async startup, displays a receipt, ignores external paths, and opens only the existing named note after workspace readiness.
- [x] #3 Lifecycle tests cover readiness, successful and missing-note behavior, duplicate delivery, reload, and unload safety without credentials or vault access.
- [x] #4 The standard plugin build emits main.js and manifest.json with the probe, for the normal Release Please and BRAT install path.
- [x] #5 The task records physical-device testing as pending and non-blocking, and records a follow-up to retire the temporary probe.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Change artifact tests to require the action in the ordinary plugin bundle and run them to record TDD RED. 2. Remove diagnostic-only build options and test defines. Keep the action registered before async startup, with the fixed existing-note target and lifecycle guards. 3. Verify the standard plugin build emits main.js and manifest.json with the action. Run bun run check and source review. 4. Record BRAT and standard Release Please delivery, pending owner device results, and a deferred follow-up to retire the temporary probe. 5. Commit on feature/iphone-link-probe without push, merge, release, deployment, or vault access.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Owner changed the delivery method to the normal plugin release path through BRAT. TDD RED: bun run --cwd apps/plugin test -- artifact.test.ts failed because the standard bundle lacked the probe action and fixed-note text. GREEN: the same artifact and lifecycle tests passed after the build became a single ordinary bundle. The prior diagnostic-only build code and ZIP were removed. Standard Release Please configuration releases the apps/plugin package. The existing release workflow runs bun run check and uploads exactly apps/plugin/dist/manifest.json and apps/plugin/dist/main.js. Physical testing remains pending and does not block this implementation. Deferred follow-up OAB-72 removes the temporary action after the owner records open-app and force-quit results. No vault or device access occurred.

Validation on the updated branch: focused artifact and lifecycle tests passed 63/63. bun run check passed. It covered 108 tooling, 348 protocol, 925 plugin with 1 skipped, and 1,218 Worker tests. All workspace typechecks and builds passed. The standard bun run --cwd apps/plugin build emitted apps/plugin/dist/main.js and manifest.json. Inspection found the registered action and fixed note in main.js. The Release Please workflow uploads those exact files. The old ZIP and diagnostic output directory are absent. Physical device results remain pending and are not a completion gate. No release, deployment, push, merge, or vault access occurred.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Updated the probe for the ordinary plugin build and existing Release Please to BRAT asset path. Tests cover early action receipt, fixed-note opening, missing note, duplicate action, reload, and unload. Full checks and standard build passed. Physical results remain pending without blocking implementation. Deferred OAB-72 tracks removal after the owner records both device results.
<!-- SECTION:FINAL_SUMMARY:END -->
