---
id: OAB-69
title: Open a local note from an HTTPS Worker page
status: Done
assignee:
  - '@pi'
created_date: '2026-11-30T13:34:00Z'
updated_date: '2026-11-30T16:14:00Z'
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
- [x] #1 The public /open page validates one file fragment, tracks hashchange updates, clears stale actions, and opens only the fixed Obsidian URI.
- [x] #2 MCP read_note, list_notes, and search_notes return one optional HTTPS url built from trusted SERVICE_ORIGIN and the canonical path. include_url:false omits it.
- [x] #3 Invalid targets fail closed. Existing authorization, ETag, blob, tombstone, Base, mutation receipt, and budget contracts stay intact.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Keep the public /open page fragment-driven, sync active targets on hashchange, clear stale actions on invalid input, cancel old timers, guard clipboard completion, and limit automatic handoff once per target.
2. Keep unsupported methods on the existing Worker route. Verify this with configured test bindings.
3. Replace native MCP note links with optional HTTPS url values for read_note, list_notes, and search_notes. Use configured SERVICE_ORIGIN only. Support include_url false and omit url when a path cannot use the bridge. Measure emitted row budgets.
4. Update protocol schemas, tool descriptions, specification, plan, tests, and task notes. Preserve auth, ETags, tombstones, blobs, Base tools, mutation receipts, and response budgets.
5. Run focused tests, bun run docs:check, and bun run check. Commit the task, plan, implementation, and tests. Do not deploy or publish.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implemented the public `/open` page and browser fragment validation. Added route and shipped-script tests for malformed escapes, double-encoded traversal, duplicate and unknown keys, canonical nested Unicode/space/percent paths, automatic handoff, manual link, clipboard fallback, CSP hash, and fragment privacy.

RED: `cd apps/worker && ../../node_modules/.bin/vitest run --config vitest.config.ts test/open-page.test.ts` failed before implementation with 11 failing tests. GREEN: the focused suite passed with 13 tests. `bun run docs:check` passed. `bun run check` passed after one import-order correction. Biome reports existing warnings in unrelated plugin/worker/tooling tests.

No MCP result, vault access, deployment, live service, or dependency changed. Device handoff remains unvalidated. Parent review remains pending.

Final validation after the canonical URI contract assertion: `bun run check` passed. It ran Biome, documentation checks, type checks, all workspace tests, and build. Workspace tests passed 2,577 cases and skipped 1. Existing unrelated Biome warnings remain in plugin, worker, and tooling tests. `bun install --frozen-lockfile` completed with no dependency changes.

Owner amendment during corrective work: ship HTTPS bridge URLs in MCP read_note, list_notes, and search_notes in this task. Replace obsidian_uri with optional url. Use trusted configured SERVICE_ORIGIN plus /open#file=<encoded canonical path>. The bridge retains the native Obsidian URI. Accept include_url:false as the only omission option. No backwards compatibility for include_obsidian_uri. Preserve MCP auth, ETags, tombstone/blob semantics, Base tools, mutation receipts, and response budgets. No deploy or publication.

Corrective review dispositions:
- Fragment/hash, stale timer, invalidation, clipboard completion, and per-target handoff findings: fixed in the page script. The open-page suite passes 20 tests, including hash changes, stale callbacks, invalidation, and bounded automatic attempts.
- Unsupported `/open` methods: fixed by preserving Worker route fallthrough. The configured-binding test compares the response with the existing unknown-route behavior.
- CSP hash: fixed for the current shipped script. The test derives the response script hash and checks the CSP.
- Missing TSDoc finding: rejected because the declaration contract already exists in the source.

HTTPS MCP URL amendment: schemas and all three read tools use `url` and `include_url`; `include_obsidian_uri` is rejected. The application builds links only from configured `SERVICE_ORIGIN`, checks path eligibility, and counts emitted list rows with URLs in the existing byte budget. Base reads still omit URLs. F2 tests cover default, true, false, configured origin, tool descriptions, list budget behavior, read, and search.

RED evidence: protocol schema tests failed on `include_url` and `url` before the schema and application changes. F2 read tests failed on the old native result, the new omission option, and related admission behavior before implementation. GREEN evidence: focused protocol tests passed 7/7; focused worker unit tests passed 28/28; F2 MCP read tests passed 18/18; `bun run docs:check` passed; `bun run check` passed. The full check passed all workspace tests: 2,584 passed and 1 skipped. It also passed typecheck and build. Biome reported existing warnings in unrelated files. No deployment, publication, live service, personal vault, or dependency change occurred.

Final review findings and dispositions:
- Finding 1 (MAJOR), bridge eligibility mismatch: fixed. `formatObsidianUri` rejects literal percent sequences encoding dot, slash, or backslash, as the shipped page does. The list retains the row and omits `url`. Protocol and MCP tests cover `Report%2Efinal.md`; the benign `%25` result URL is passed into the shipped page parser and opens the same path.
- Finding 2 (MAJOR), stale target before `hashchange`: fixed. Automatic navigation, manual anchor activation, copy, and clipboard completion verify `location.hash` before acting. Tests change the fragment without dispatching the queued event and verify no action uses the previous note.
- Finding 3 (MINOR), stale approved plan: fixed. The plan records the earlier native-result decision as superseded and states the same-PR HTTPS field decision. Device validation remains outside this offline scope.
- Finding 4 (MINOR), missing-origin test masking: fixed. Opt-out and both stale-tombstone tests pass `https://service.test`; the direct read test also proves a live-note URL positive control.
- Finding 5 (MINOR), broad output URL schema: fixed. One exported `McpNoteBridgeUrlSchema` validates HTTPS, `/open`, one canonical `file` fragment, and bridge-eligible paths. All three note result schemas reuse it. Tests reject native URI, HTTP, wrong route, and query-based shapes. The producer still uses only configured `SERVICE_ORIGIN`.

Previous review dispositions: unsupported `/open` method fallthrough and clipboard fallback remain fixed. The prior missing-TSDoc finding remains rejected because the declaration contract exists.

RED: protocol tests failed 2 cases for unsafe path eligibility and broad URL acceptance. Focused Worker tests failed 5 cases for stale target actions and emitted unsafe URLs. GREEN: protocol tests passed 8/8; Worker unit tests passed 35/35; F2 MCP tests passed 19/19. `bun run docs:check` passed. `bun run check` passed type checks, all workspace tests (2,593 passed, 1 skipped), and dry-run builds. Biome reported pre-existing warnings. Tests used only synthetic Worker test bindings. No live service, personal vault, deployment, or publication was used.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
The Worker serves the note bridge. MCP note tools return one trusted HTTPS URL for eligible paths. The project check passed at e7a7d47. Independent review verified all five corrections. The owner approved the diff. Handoff on real devices remains unverified until deployment.
<!-- SECTION:FINAL_SUMMARY:END -->
