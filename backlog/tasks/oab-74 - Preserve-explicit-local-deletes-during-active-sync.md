---
id: OAB-74
title: Preserve explicit local deletes during active sync
status: Done
assignee: []
created_date: '2026-12-01T16:17:53Z'
updated_date: '2026-12-01T16:45:18Z'
labels:
  - plugin
  - sync
dependencies: []
type: bug
ordinal: 116000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
A local delete event can wait in the debounce queue while a sync cycle scans the same path. If the cycle restores the file first, later delete admission treats it as superseded and never sends the user's delete. The event/controller diagnostic reproduced this order with real controllers and fake notes. Keep the change within plugin sync and use fake vault and remote fixtures only.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 An explicit delete received before scan prevents an in-flight or later restore from recreating that path until event admission settles.
- [x] #2 The reproduced race sends exactly one delete with the exact observed epoch and revision, and the fake remote records the tombstone.
- [x] #3 Without an explicit delete, scan restores an absent live base. A genuine recreation, including the same-byte case, is not deleted.
- [x] #4 A stale delete after a remote revision change does not publish against the newer revision.
- [x] #5 Cancellation, errors, unload, and plugin-origin event evidence do not leave a stuck restore block or turn plugin effects into user deletes.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Keep the existing three diagnostic cases. Change the race case to assert the desired end-to-end remote delete and run it red before implementation. 2. Trace scan, event admission, in-flight restore, plugin-origin proof, and lifecycle cancellation paths. 3. Implement the narrowest admission fence that blocks restore only for an explicitly received delete, without treating absence as a delete. 4. Add fake-remote coverage for exact conditional delete, tombstone state, same-byte recreation, stale remote revisions, plugin-origin safety, and fence cleanup on error or unload. 5. Run focused tests, bun run docs:check, bun run check, and plugin build. Commit the scoped change.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Validation: `bun run check` passed. Plugin tests passed 944 tests and skipped 1. Worker tests passed 1,220 tests. Protocol tests passed 348 tests. Tooling tests passed 108 tests. The focused race cases passed 10 tests. `bun run docs:check`, plugin build, Biome on changed files, and `git diff --check` passed. Full Biome reported 16 existing warnings outside changed files.
Limits: tests use in-memory controllers and a fake remote. They do not establish event order on an Obsidian device.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Fence scans and restores while an explicit delete waits for admission. Preserve the event-time epoch and revision. Tests cover the exact remote tombstone, recreation, stale revisions, plugin origin, and lifecycle cleanup. Full checks passed. Device event order remains unverified.
<!-- SECTION:FINAL_SUMMARY:END -->
