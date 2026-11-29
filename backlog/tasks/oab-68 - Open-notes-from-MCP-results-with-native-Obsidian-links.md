---
id: OAB-68
title: Open notes from MCP results with native Obsidian links
status: In Progress
assignee:
  - '@pi'
created_date: '2026-11-29T04:38:00Z'
updated_date: '2026-11-29T05:10:00Z'
labels: []
dependencies: []
type: feature
ordinal: 110000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The owner confirmed the native briefing link works on Mac and iPhone. Callers need links without a new service or vault rename.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 Authorized callers receive native links by default for eligible live note reads, lists, and searches. Explicit true also includes links.
- [ ] #2 Explicit include_obsidian_uri:false preserves legacy read, list, and search response fields. Mutation receipts and Base/HTTP contracts stay unchanged.
- [ ] #3 Tests cover path encoding, ambiguous targets, denied access, unchanged ETags, and list byte-budget failures.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Include native Obsidian path links by default in note read, list, and search results. Accept include_obsidian_uri as an optional boolean; explicit false preserves legacy fields. Keep Base, HTTP, and mutation contracts unchanged. Validate paths before encoding; omit literal # targets. Count linked list JSON against the existing entry and byte limits; return result_too_large rather than truncate.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Owner amendment: include obsidian_uri by default for eligible successful read_note, list_notes, and search_notes results. include_obsidian_uri:true also includes links. Explicit false preserves legacy output. Omit links for literal # and unpaired UTF-16 surrogates. Keep mutation receipts, Base/HTTP contracts, and byte/count limits unchanged. If links exceed the list byte budget, return result_too_large so callers can retry with false.

RED/GREEN evidence: corrective RED tests failed on the wrong URI query key and found links on stale inline and blob tombstone receipts. The protocol test passed 7 tests after the fix. The MCP read suite passed 18 tests. The MCP notes suite passed 7 tests. Tests cover an exact synthetic nested URI, both lone surrogate halves, a valid pair, successful blob reads with default and false modes, and stale tombstone ETag behavior with both modes.

Validation: bun run docs:check passed. bun run check passed. Lint reported existing warnings and informational findings without errors. Type checks passed for tooling, protocol, plugin, and worker. Tests passed: tooling 108, protocol 347, plugin 921 with 1 skipped, worker 1,187. Builds passed for protocol, plugin, and Worker dry-run. No personal vault data or Cloudflare deployment was used.

Parent review and publication remain pending. The plan records the exact native file query key and omission rules. The task and approved plan remain included in the change.
<!-- SECTION:NOTES:END -->
