---
id: OAB-78
title: Return MCP tool errors as text content
status: To Do
assignee: []
created_date: '2026-12-11T22:59:59Z'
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
- [ ] #1 A test in apps/worker/test/f2/mcp-mutations.test.ts calls append_under_heading with an absent heading and gets isError true, structuredContent.code heading_not_found, and a text block in content that contains heading_not_found.
- [ ] #2 One test per error family (precondition_failed, not_found, result_too_large) shows that content is not empty.
- [ ] #3 Success results still pass McpMutationOutputSchema and also carry the serialized JSON in content.
- [ ] #4 The append_under_heading description states the heading format, and docs/spec.md records any leading-hash normalization.
- [ ] #5 Each tool error writes one structured log line with code, tool, and path and no note content.
- [ ] #6 A manual Claude Code call with an absent heading shows heading_not_found instead of Unknown error.
<!-- AC:END -->
