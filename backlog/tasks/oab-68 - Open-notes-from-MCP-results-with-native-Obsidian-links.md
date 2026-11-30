---
id: OAB-68
title: Open notes from MCP results with native Obsidian links
status: Done
assignee:
  - '@pi'
created_date: '2026-11-29T04:38:00Z'
updated_date: '2026-11-30T12:40:00Z'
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
- [x] #1 Authorized callers receive native links by default for eligible live note reads, lists, and searches. Explicit true also includes links.
- [x] #2 Explicit include_obsidian_uri:false preserves legacy read, list, and search response fields. Mutation receipts and Base/HTTP contracts stay unchanged.
- [x] #3 Tests cover path encoding, ambiguous targets, denied access, unchanged ETags, and list byte-budget failures.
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

Final branch review note 1: readMcpNote now derives the URI option from input.include_obsidian_uri; the public read_note transport passes the parsed input without a duplicate flag. A direct test with include_obsidian_uri:false first failed because it returned a URI, then passed after the change. readMcpBase supplies false in its input, and the MCP Base integration test still parses the read result against McpReadBaseResultSchema without a link field. Final branch review note 2: docs/spec.md now states stale ETag tombstone reads keep their successful current-ETag, no-content receipt and omit obsidian_uri. It includes a clickable Markdown link and the exact synthetic URI obsidian://open?file=Agents%2FExamples%2FRelease%20Plan.md. docs:check passed. bun run check passed with lint warnings and informational findings only, all type checks, tests, and builds passed.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Eligible note tools return native Obsidian links by default. Explicit false keeps the legacy fields. The project check passed at 2987198. The final review confirmed both corrections. The owner approved the branch diff. Device evidence covers one link on Mac and iPhone.
<!-- SECTION:FINAL_SUMMARY:END -->
