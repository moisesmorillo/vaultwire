---
id: OAB-89
title: Support MCP protocol 2026-07-28 while keeping older protocol versions
status: To Do
assignee: []
created_date: '2026-12-12T21:44:17Z'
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
