---
id: OAB-69
title: Open a local note from an HTTPS Worker page
status: In Progress
assignee:
  - '@pi'
created_date: '2026-11-30T13:34:00Z'
updated_date: '2026-11-30T13:47:00Z'
labels: []
dependencies: []
ordinal: 111000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
ChatGPT web and Mac omit native links. The owner wants to test an HTTPS page on the existing Worker.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 The public page accepts one validated file fragment and opens only the fixed native Obsidian action.
- [ ] #2 The page offers a manual open link and a copy fallback without storage or telemetry.
- [ ] #3 Invalid targets fail closed. MCP results stay unchanged.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Serve a public static Worker page at /open. Validate one file fragment in the browser. Test automatic handoff, manual open, copy, and invalid input. Keep MCP unchanged until device validation.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented the public `/open` page and browser fragment validation. Added route and shipped-script tests for malformed escapes, double-encoded traversal, duplicate and unknown keys, canonical nested Unicode/space/percent paths, automatic handoff, manual link, clipboard fallback, CSP hash, and fragment privacy.

RED: `cd apps/worker && ../../node_modules/.bin/vitest run --config vitest.config.ts test/open-page.test.ts` failed before implementation with 11 failing tests. GREEN: the focused suite passed with 13 tests. `bun run docs:check` passed. `bun run check` passed after one import-order correction. Biome reports existing warnings in unrelated plugin/worker/tooling tests.

No MCP result, vault access, deployment, live service, or dependency changed. Device handoff remains unvalidated. Parent review remains pending.

Final validation after the canonical URI contract assertion: `bun run check` passed. It ran Biome, documentation checks, type checks, all workspace tests, and build. Workspace tests passed 2,577 cases and skipped 1. Existing unrelated Biome warnings remain in plugin, worker, and tooling tests. `bun install --frozen-lockfile` completed with no dependency changes.
<!-- SECTION:NOTES:END -->
