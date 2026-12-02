---
id: OAB-75
title: Preserve the background sync decision and iPhone link result
status: Done
assignee:
  - '@pi'
created_date: '2026-12-02T00:28:07Z'
updated_date: '2026-12-02T01:53:33Z'
labels: []
dependencies: []
documentation:
  - docs/spec.md
  - docs/open-after-sync-rollout.md
  - docs/superpowers/plans/2026-11-28-native-note-links.md
type: docs
ordinal: 117000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The two vault proposals will no longer serve as engineering references.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 The repository distinguishes completed review from cancelled implementation.
- [x] #2 The rollout guide records the physical iPhone result and its limits.
- [x] #3 Current guidance needs neither private note.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Record the sync decision in docs/spec.md. Update the rollout guide and the historical plan reference. Verify links and run the project checks.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Recorded the owner decision and device result from 2026-12-01. The polling policy, deferrals, and rollback procedure stay unchanged. The historical native plan links to the current repository contract.

The focused documentation checks failed as expected before edits: 6 failed and 3 passed. After edits all 9 passed, including 6 repository links and 3 PR references checked against Git history. `bun run docs:check`, `bun run check`, and `git diff --check` passed. The project check passed 2,627 tests with 1 skipped. The Worker build used dry-run mode.

The physical result is owner evidence for one device, one version pair, and one new note. This task did not repeat the device test, access the personal vault, release, or deploy.

Independent review finding fixed in specification section 7.4. OAB-71 and `advanceOpenRequest` in `apps/plugin/src/main.ts` confirm that the action requests a normal serialized sync cycle for a missing note. `openPendingFile` opens only the file at the requested path.

The lifecycle tests cover opening once during a cold-start sync and rechecking the exact target after sync. The specification now describes this fix and links separately to the owner’s physical iPhone acceptance result.

The four focused correction checks failed before the edit and passed after it. The nine original documentation checks, `bun run docs:check`, `bun run check`, and `git diff --check` passed. The project check passed 2,627 tests with 1 skipped.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
The repository records the cancelled sync phases and the confirmed iPhone link result. The owner approved the branch review. The project check passed with 2,627 tests passed and one skipped. No new device test ran.
<!-- SECTION:FINAL_SUMMARY:END -->
