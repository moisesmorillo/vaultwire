---
id: OAB-74
title: Preserve explicit local deletes during active sync
status: Done
assignee: []
created_date: '2026-12-01T16:17:53Z'
updated_date: '2026-12-12T18:09:30Z'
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

6. Address review findings. Keep event-time authority across composition replacement. Fence the final host create after parent preparation. Test text and binary restore races during parent preparation and pending create. Wait until the origin-proof wait starts before unload.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Validation: `bun run check` passed. Plugin tests passed 944 tests and skipped 1. Worker tests passed 1,220 tests. Protocol tests passed 348 tests. Tooling tests passed 108 tests. The focused race cases passed 10 tests. `bun run docs:check`, plugin build, Biome on changed files, and `git diff --check` passed. Full Biome reported 16 existing warnings outside changed files.
Limits: tests use in-memory controllers and a fake remote. They do not establish event order on an Obsidian device.

Review follow-up started. Keep the fix in the existing worktree. Do not access a vault or device. Do not push, deploy, or open a PR.

Review follow-up disposition:
- Event-time authority across composition replacement: fixed. Shared queue authority retains the captured epoch and revision. The regression advances the base from revision 6 to 7 after event receipt, replaces composition, and confirms that no delete uses revision 7.
- Restore admission through parent preparation: fixed. Text and binary tests pause parent creation, deliver a delete, and confirm that the host creates no local file. The admitted delete uses the exact revision 6 condition.
- Delete during an already-started host create: intentionally conservative. The host create cannot be canceled, and matching bytes cannot distinguish its result from genuine recreation. Text and binary tests preserve local bytes and remote revision, send no delete, clear expected-write markers, and record attention. No ambiguous data is deleted.
- Unload during origin proof: fixed. The test waits until Promise.race begins the actual proof wait before it closes the controller.

Validation: bun run check passed. Plugin tests passed 951 tests with 1 skipped. Worker tests passed 1,220 tests. Protocol tests passed 348 tests. Tooling tests passed 108 tests. bun run docs:check, the plugin build, changed-file Biome checks, and git diff --check passed. Repository lint reported 16 existing warnings and 3 infos. The task remains In Progress for independent parent review.

Limits: fake fixtures prove controller behavior, not device event order. Device-level confirmation needs an authorized runtime trace.

Reconciled 2026-12-12: merged in PR #200 and released in plugin 1.2.2 (#201).
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Fence scans and restores while an explicit delete waits for admission. Preserve the event-time epoch and revision. Tests cover the exact remote tombstone, recreation, stale revisions, plugin origin, and lifecycle cleanup. Full checks passed. Device event order remains unverified.

Review findings were addressed with queue-lifetime event authority and final restore admission checks. Tests cover text and binary parent-preparation races, pending host creates, exact revision safety, expected-write cleanup, recreation, and unload proof timing. An already-started host create remains non-cancellable. The safe response preserves local and remote state and records attention. Full checks and builds passed. Device event order remains unverified. The task remains In Progress for independent parent review.
<!-- SECTION:FINAL_SUMMARY:END -->
