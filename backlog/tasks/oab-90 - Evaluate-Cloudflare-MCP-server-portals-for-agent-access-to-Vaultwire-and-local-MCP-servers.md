---
id: OAB-90
title: >-
  Evaluate Cloudflare MCP server portals for agent access to Vaultwire and local
  MCP servers
status: To Do
assignee: []
created_date: '2026-12-12T22:31:09Z'
labels:
  - mcp
  - cloudflare
dependencies: []
priority: low
type: spike
ordinal: 132000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Cloudflare MCP server portals (GA since 2026-09-24) put one URL in front of several MCP servers, with Cloudflare Access login and a separate OAuth authorization for each upstream server. The owner wants to evaluate it for two cases. First, give self-hosted agents (for example a Hermes agent) controlled access to Vaultwire through Zero Trust instead of a separate OAuth client. Second, reach local MCP servers on the owner network through Zero Trust. Unknowns: whether Claude.ai, Claude Code, ChatGPT and Codex accept the portal's Access-based OAuth; how the Vaultwire owner console attributes calls that come through the portal, because every call can appear as one client; how scopes (vault:read, vault:write, vault:delete) map through the portal; cost and plan limits. Sources: https://developers.cloudflare.com/cloudflare-one/access-controls/ai-controls/mcp-portals and https://developers.cloudflare.com/changelog/post/2026-07-31-mcp-portal-manual-oauth/. Infrastructure changes go through the cloudflare-infra repository with OpenTofu.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 A written result states whether a portal can front Vaultwire with OAuth DCR or a pre-registered client, and how Vaultwire scopes and client attribution behave through it.
- [ ] #2 A test portal (no production change without owner approval) shows which of Claude.ai, Claude Code, ChatGPT and Codex can connect through it, or the notes record why the test could not run.
- [ ] #3 The notes state whether the portal can reach a local MCP server through a Cloudflare Tunnel with Zero Trust, and what that needs in cloudflare-infra.
- [ ] #4 The task ends with a recommendation (adopt, defer or reject) and a follow-up task proposal if adopted.
<!-- AC:END -->
