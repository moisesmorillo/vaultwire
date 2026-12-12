---
id: OAB-78
title: Return MCP tool errors as text content
status: Done
assignee: []
created_date: '2026-12-11T22:59:59Z'
updated_date: '2026-12-12T21:34:43Z'
labels: []
dependencies: []
documentation:
  - docs/spec.md
priority: high
type: bug
ordinal: 120000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
### Observed problem

Claude Code shows `Unknown error` when a Vaultwire MCP tool fails. The agent cannot tell a wrong heading from a stale ETag or a missing note. A production reproduction on 2026-12-09 (commit 474b817) called `append_under_heading` with `## Heading` and got `Unknown error`. The same heading without `## ` succeeded. The real code was `heading_not_found`. `wrangler tail` showed HTTP 200 for all calls, no Worker log, and no `beginMutation` for the failed calls.

### Root cause

`toolFailure()` in `apps/worker/src/transport/mcp.ts` returns `content: []` with `isError: true`. The code and message are only in `structuredContent`. With `isError: true`, Claude Code shows only the text of `content`. Success results (`mcp.ts` near lines 213 and 259) also return empty `content`. The MCP 2025-11-25 tools specification says a tool that returns structured content should also return the serialized JSON in a `TextContent` block for compatibility. Errors raised with `throw`, such as `forbidden_scope`, already reach the client as text.

Failure path: `apps/worker/src/infrastructure/sqlite/history.ts` returns `{ kind: "heading_not_found" }`, then `encodeFileFailure()` in `packages/protocol/src/schemas/files.ts`, then `toolFailure()`.

### Proposed changes

- Add a text block with the serialized error to every `toolFailure()` result. A readable first line such as `heading_not_found: <message>` is optional.
- Add the same text block to success results. Do not change `structuredContent`.
- State in the `append_under_heading` description that `heading` is the heading text without `#`. Evaluate whether to strip leading `^#{1,6}\s+` before the lookup. If accepted, document it in `docs/spec.md`.
- Log one structured warning per tool error with the code, tool name, and path. Never log note content.

### References

- https://modelcontextprotocol.io/specification/2025-11-25/server/tools#structured-content
- https://modelcontextprotocol.io/specification/2025-11-25/server/tools#error-handling
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A test in apps/worker/test/f2/mcp-mutations.test.ts calls append_under_heading with an absent heading and gets isError true, structuredContent.code heading_not_found, and a text block in content that contains heading_not_found.
- [x] #2 One test per error family (precondition_failed, not_found, result_too_large) shows that content is not empty.
- [x] #3 Mutation receipts still pass McpMutationOutputSchema and also carry the serialized JSON in content. Read, list, and search results keep empty content (owner decision D1, 2026-12-11).
- [x] #4 The append_under_heading description states the heading format, and docs/spec.md records any leading-hash normalization.
- [x] #5 Each tool error writes one structured log line with the event, code, and tool, and no note path or note content (path removed after review finding F1).
- [x] #6 A manual Claude Code call with an absent heading shows heading_not_found instead of Unknown error.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. RED: tests in apps/worker/test/f2/mcp-mutations.test.ts for heading_not_found text content, and one test each for precondition_failed, not_found, result_too_large.
2. GREEN: toolFailure() in apps/worker/src/transport/mcp.ts returns one text block: first line `code: message`, then the JSON of structuredContent. structuredContent does not change.
3. Mutation receipts also carry their JSON as text (D1). Reads, lists, searches keep empty content because of the read byte budgets (OAB-58/62).
4. append_under_heading heading match (D2): exact match first. If no match and the text starts with #{1,6} and whitespace, retry once without that prefix. Update the tool description and docs/spec.md section 8.
5. One console.warn per tool error with code, tool, path. Test that no note content is logged.
6. Correct the toolFailure TSDoc. bun run check, independent review, code-review skill, PR.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Owner approved the plan on 2026-12-11 with D1 (text for errors and mutation receipts only) and D2 (exact heading match, then one retry without a leading Markdown heading marker).

Implemented. RED: new/updated tests failed with 'expected [] to have a length of 1' (content was empty) before the fix. Changes: toolFailure() and the mcp-http SDK-validation error path return one text block (<code>: <message> then the structuredContent JSON); mutation receipts carry their JSON as one text block; read/list/search/history/validate keep empty content (D1). D2: appendTextUnderHeading (application/text-files.ts) tries exact match first, then one retry without ^#{1,6}\s+; tool description and spec.md section 8 updated. One console.warn JSON line per tool error (event mcp_tool_error, code, tool, path) in transport; test proves no note content is logged. Exception: no failing-first unit test for the log inside mcp-http validation path beyond the existing invalid_request assertion. AC6 (manual Claude Code call) stays open until deploy.

Review round 1. F1 closed: log has event, code, tool only; path removed from log, helper and spec; test asserts no path and no content. F2 closed: invalid_request is logged only for inputFailure or SDK text starting 'Input validation error'; thrown errors log nothing; client output unchanged. The thrown-error test passed before the fix too (weak control); it guards the behavior but did not fail first. F3 closed: text block omits note content and adds content_omitted true; structuredContent unchanged; 412 test added. F4 closed: spec states the rule covers REST heading append; REST test added. F5 closed: finally restore, negative and duplicate cases, empty content asserted for search, history, validate_base. F6 closed: toolErrorText takes McpToolError, no fallback.

Reconciled 2026-12-12: PR #207 merged and released in worker 2.2.1. AC 1-5 verified by tests in apps/worker/test/f2/mcp-mutations.test.ts and the mcp_tool_error log in apps/worker/src/transport/mcp.ts. AC 5 text updated to match review finding F1. AC 6 stays open: it needs an owner-requested Claude Code call to a vault note. The last local Unknown error (2026-12-12 00:10 UTC) came before the 2.2.1 deploy (02:11 UTC).

AC 6 proof 2026-12-12 (worker 2.5.0, owner-authorized call): Claude Code called append_under_heading on an existing agent log note with an absent heading. The tool returned heading_not_found with the structured error JSON, not Unknown error. The note ETag and size did not change.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
MCP tool errors now return one text block with the error code, message and structured JSON, so clients such as Claude Code show heading_not_found and similar codes instead of Unknown error. Mutation receipts also carry their JSON as text, and read results keep empty content (owner decision D1). append_under_heading tolerates one leading Markdown heading marker (D2). Each tool error writes one mcp_tool_error log line with the event, code and tool only. Shipped in PR #207 (worker 2.2.1) and proven with a real Claude Code call on 2026-12-12.
<!-- SECTION:FINAL_SUMMARY:END -->
