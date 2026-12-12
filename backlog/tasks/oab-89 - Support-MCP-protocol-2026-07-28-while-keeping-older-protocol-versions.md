---
id: OAB-89
title: Support MCP protocol 2026-07-28 while keeping older protocol versions
status: In Progress
assignee: []
created_date: '2026-12-12T21:44:17Z'
updated_date: '2026-12-12T21:54:57Z'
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
- [ ] #1 A 2026-07-28 client can call server/discover and every tool without initialize. discover returns supportedVersions, capabilities, instructions, ttlMs and cacheScope, and results carry io.modelcontextprotocol/serverInfo in _meta with the same branding rules as spec section 8.
- [ ] #2 Backward compatibility: tests prove that initialize with 2025-11-25, 2025-06-18 and 2025-03-26 still works, with the same serverInfo fields per negotiated version as today, and that existing tool calls, errors and receipts do not change for those versions.
- [ ] #3 Auth, epoch, scope checks, read slots, mutation scopes, tool error text and the mcp_initialize log (or an equivalent per-request log for 2026-07-28 with the same sanitizing) keep working for both protocol eras. Bearer token rules and 401 challenges do not change.
- [ ] #4 Header rules follow the 2026-07-28 transport: Mcp-Method and Mcp-Name validation with -32020 HeaderMismatch, -32022 for an unsupported version with supported versions in data, and the documented status codes for GET, DELETE and unknown methods.
- [ ] #5 Spec section 8 and docs/api/worker.md describe both protocol eras. bun run check exits 0, and a dependency bump, if any, is stated in the task notes with the reason.
- [ ] #6 After deploy, wrangler tail shows Claude and ChatGPT use 2026-07-28 or still fall back cleanly, Claude Code and the Obsidian plugin keep working, and the task notes record the result.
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
