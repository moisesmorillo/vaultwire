---
id: OAB-89
title: Support MCP protocol 2026-07-28 while keeping older protocol versions
status: Done
assignee: []
created_date: '2026-12-12T21:44:17Z'
updated_date: '2026-12-12T22:34:30Z'
labels:
  - worker
  - mcp
dependencies: []
priority: medium
type: feature
ordinal: 131000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
MCP 2026-07-28 removes initialize and protocol sessions and requires server/discover. Claude (User-Agent Claude-User) and ChatGPT (openai-mcp) now probe /mcp with Mcp-Method server/discover and MCP-Protocol-Version 2026-07-28. The Worker answers 400, and the clients fall back to initialize with 2025-11-25. ChatGPT repeats initialize before each tool call. The SDK in use (@modelcontextprotocol/server 2.4.0, current 2.5.0) supports 2026-07-28 through createMcpHandler, whose legacy 'stateless' mode also serves 2025-era initialize traffic. References: https://modelcontextprotocol.io/specification/2026-07-28/changelog, https://modelcontextprotocol.io/specification/2026-07-28/server/discover, https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http, https://ts.sdk.modelcontextprotocol.io/v2/migration/support-2026-07-28.md. Owner requirement 2026-12-12: older protocol versions keep working.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A 2026-07-28 client can call server/discover and every tool without initialize. discover returns supportedVersions, capabilities, instructions, ttlMs and cacheScope, and results carry io.modelcontextprotocol/serverInfo in _meta with the same branding rules as spec section 8.
- [x] #2 Backward compatibility: tests prove that initialize with 2025-11-25, 2025-06-18 and 2025-03-26 still works, with the same serverInfo fields per negotiated version as today, and that existing tool calls, errors and receipts do not change for those versions.
- [x] #3 Auth, epoch, scope checks, read slots, mutation scopes, tool error text and the mcp_initialize log (or an equivalent per-request log for 2026-07-28 with the same sanitizing) keep working for both protocol eras. Bearer token rules and 401 challenges do not change.
- [x] #4 Header rules follow the 2026-07-28 transport: Mcp-Method and Mcp-Name validation with -32020 HeaderMismatch, -32022 for an unsupported version with supported versions in data, and the documented status codes for GET, DELETE and unknown methods.
- [x] #5 Spec section 8 and docs/api/worker.md describe both protocol eras. bun run check exits 0, and a dependency bump, if any, is stated in the task notes with the reason.
- [x] #6 After deploy, wrangler tail shows Claude and ChatGPT use 2026-07-28 or still fall back cleanly, Claude Code and the Obsidian plugin keep working, and the task notes record the result.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Characterization tests pin today's 2025-11-25, 2025-06-18 and 2025-03-26 behavior on /mcp (green before and after).
2. RED tests for 2026-07-28: server/discover, tools without initialize, -32020, -32022, 404 -32601, auth, scopes, read slots, mcp_discover log, subscriptions/listen.
3. handleMcpHttp: after the bounded body read, route with classifyInboundRequest. Legacy route keeps the current code. Reject route returns the SDK ladder error. Modern route serves through createMcpHandler(legacy: reject) with the same Worker gates, epoch rewrite and response ownership.
4. Docs: spec section 8 and docs/api/worker.md describe both eras.
5. docs:check, check, code-review (TypeScript), PR. No deploy.
Owner decisions D1-D5 in the plan presented in the conversation.

Owner decisions (supervisor approval 2026-12-12): D1 stay on @modelcontextprotocol/server 2.4.0, no lockfile change. D2 one mcp_discover log line per authorized server/discover with the mcp_initialize sanitizing. D3 the modern instance advertises tools.listChanged false, and subscriptions/listen gets 404 with -32601. D4 a claim-less request with an unknown header keeps 400 {"error":"unsupported_protocol_version"}; a modern claim gets the SDK -32022; a claim-less request with header 2026-07-28 gets the SDK 400 -32602. D5 keep the SDK cache defaults ttlMs 0 and cacheScope private.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implementation: mcp-http.ts routes on the SDK classifyInboundRequest after the bounded body read. Requests without the _meta envelope claim keep the 2025 path. Claimed requests go through createMcpHandler(legacy: reject) behind the same Worker gates, epoch rewrite and response ownership. mcp.ts gives the modern server tools.listChanged false and 2026-07-28 in supportedProtocolVersions, and adds the mcp_discover log.

Dependency: none. @modelcontextprotocol/server stays 2.4.0 (D1). No bun.lock change.

RED evidence (unchanged source, commit f71630a): test/f2/mcp-protocol-eras.test.ts gave 15 failed, 7 passed. Every 2026-07-28 case got the old 400 refusal. The 2025-era cases passed and recorded the wire snapshot that must still match after the change.

Test-after exception: the unit tests for mcpDiscoverEvent (test/mcp-initialize-log.test.ts) and the 2026-07-28 serverInfo case (test/mcp-branding.test.ts) were written after the implementation and passed on their first run. The end-to-end mcp_discover test failed first in the RED run.

Review: code-review-sol is not available in Claude Code (Agent type not found), as on earlier branches. With supervisor approval, the implementer ran the code-review skill with its TypeScript profile on the full branch at 6c556c1. Findings and closure:
- R1 MAJOR: the 428 idempotency status replaced an SDK refusal status (append without key plus wrong Mcp-Name gave -32020 with 428). Fixed: the 428 applies only to a 200 tool result. RED then GREEN test added.
- R2 MINOR: the era came from classification.revision instead of route.kind. Fixed: route.kind selects the era, and a missing revision falls to the SDK -32022 refusal.
- R3 MINOR: mcp_discover was written before SDK validation, so refused probes logged a version that was not negotiated. Fixed: the line is written only after a 200 answer. RED then GREEN test added. Spec and worker doc updated.
- R4 MINOR: test gap for a claim without MCP-Protocol-Version and for resultType/_meta on the rewritten idempotency result. Fixed: tests added. Behavior was already correct.
- R5 NIT: isModernProtocolVersion was exported without consumers. Fixed: module-private.
Structural candidate mcp-http.ts: mixed but low risk. Era selection is one decision point. Status ownership: ladder refusal and listen 404 take their fixed status, the 2025 path is 200 or 428, and the 2026 path takes the SDK status with 428 only for a 200 tool result. Response ownership stays in the existing encodedResponse and ownedHttpFailure owners.
Limits: an SDK SSE answer (only if a tool emits a notification before its result) gives 500. No tool does this today.

Validation after fixes: bun run docs:check exit 0. bun run check exit 0 (tooling 112, protocol 349, plugin 951 plus 1 skipped, worker 1046, http 139, f2 252).

Known differences for 2025-era traffic: a claim-less request with an unknown header now has its body read first, so an oversized or invalid body gets 413 or 400 invalid_json instead of 400 unsupported_protocol_version. A claim-less request with header 2026-07-28 gets the SDK 400 -32602 body (D4). Bundle grows from 2414 to 2497 KiB (476 to 494 KiB gzip).

AC #6 stays open: it needs a deploy and wrangler tail by the owner.

AC 6 proof 2026-12-12 (worker 2.6.0, wrangler tail): ChatGPT (openai-mcp) and Claude web (Anthropic/ClaudeAI through the Claude-User backend) call server/discover with 2026-07-28 and get 200, then tools/list and tools/call 200, with no initialize. mcp_discover lines name both clients. The Claude Code CLI kept working on 2025-11-25 (one 200 at 22:21 UTC), which proves the legacy path after deploy. After the owner moved Claude Code to the claude.ai connector, a new Claude Code process used 2026-07-28 through the connector. An Obsidian plugin re-registered (register 201, token 200) and synced /v1 with 200 and expected 410 tombstones.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
/mcp serves MCP 2026-07-28 (server/discover, per-request _meta envelope, Mcp-Method and Mcp-Name header checks, resultType and serverInfo in _meta) next to the 2025 versions, which keep their exact behavior under characterization tests. Both eras pass the same auth, epoch, scope and read slot gates. The modern instance advertises tools.listChanged false and refuses subscriptions/listen. Shipped in PR #221 (worker 2.6.0, SDK 2.4.0 unchanged). In production, Claude and ChatGPT moved from a 400 probe plus initialize fallback to 2026-07-28, and 2025 clients and the plugin keep working. Risk: a future tool that streams SSE gets 500 on the modern path.
<!-- SECTION:FINAL_SUMMARY:END -->
