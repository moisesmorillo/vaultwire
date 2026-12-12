---
id: OAB-88
title: Let favicon crawlers and clients find the Vaultwire icon
status: Done
assignee: []
created_date: '2026-12-12T20:59:55Z'
updated_date: '2026-12-12T22:32:37Z'
labels:
  - worker
  - branding
dependencies: []
priority: medium
type: feature
ordinal: 130000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Claude custom connectors do not read MCP serverInfo.icons. Public reports in anthropics/claude-ai-mcp#152 say Claude uses the Google favicon service for the connector domain. That service returns 404 for the deployment origin, because the Worker answers 404 for GET / and for plain http requests. serverInfo.websiteUrl also points to that 404 root. ChatGPT developer-mode apps show a placeholder icon, and we cannot see which protocol version ChatGPT negotiates. Category is not an MCP field and stays out of scope. The http to https redirect is a zone rule in the separate cloudflare-infra repository, not Worker code.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 GET and HEAD / on the configured service origin return 200 text/html with the service title, description and link rel=icon tags for /favicon.ico, /favicon.png and /favicon.svg. The page sets no cookies, loads no script, holds no vault or owner data, and sends a restrictive CSP.
- [x] #2 Other methods on / and any other unknown path keep their current responses. /mcp, /owner/* and OAuth routes do not change.
- [x] #3 The Worker logs each MCP initialize with the negotiated protocol version and a sanitized client name and version, without tokens, grant IDs, client IDs or vault data.
- [x] #4 Spec and API docs describe the home page and the initialize log.
- [x] #5 After deploy, curl shows the home page, http requests redirect to https through the zone rule, and the task notes record the Google favicon service result and the Claude and ChatGPT icon result.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. RED: route tests for GET/HEAD / (200 html, icon links, CSP, no cookie), POST / and unknown paths unchanged; unit test for the initialize log fields and sanitization.
2. GREEN: serve the home page next to brand-assets.ts, after the SERVICE_ORIGIN check and before OAuth. Use the configured title and description, HTML-escaped.
3. Log initialize in the MCP transport: negotiated protocol version, sanitized clientInfo name and version.
4. Docs: spec section 8 and docs/api/worker.md.
5. Redirect http to https with a mmorillo.dev zone redirect rule in cloudflare-infra (owner decision 2026-12-12), GET and HEAD only.
6. Owner approved the plan on 2026-12-12.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implementation (commit 96822d7, branch feat/oab-88-public-home).
RED: new tests apps/worker/test/f2/home-page.test.ts and apps/worker/test/mcp-initialize-log.test.ts written first. vitest.config.ts run: 10 of 10 failed (logMcpInitialize and mcpInitializeEvent not exported). vitest.f2.config.ts run: 5 failed, 10 passed. GET, HEAD, query and escaped-branding home page tests got 404 instead of 200. The production initialize log test got 0 mcp_initialize lines instead of 1. The unchanged-route tests passed before the change; they pin the current Hono 404 (text/plain, body '404 Not Found') for POST, PUT, DELETE and PATCH on / and for GET /index.html, //, /home and /favicon.
GREEN: apps/worker/src/transport/home-page.ts serves GET and HEAD / after the SERVICE_ORIGIN check and the brand assets in index.ts. effectiveMcpBranding in transport/mcp.ts is shared by serverInfo and the page. CSP default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'. Cache-Control public, max-age=3600, so a branding change reaches visitors within one hour. mcp-http.ts logs one console.info JSON line (event mcp_initialize, protocol_version, requested_protocol_version, client_name, client_version) per authorized initialize. Client strings drop Cc, Cf, Zl and Zp characters, are trimmed, and are capped at 80 code points; a missing, non-string or empty value is null.
Docs: docs/spec.md section 8 and docs/api/worker.md (public route table, initialize log).
Commands: bun run docs:check exit 0; bun run check exit 0 (worker 1040 + 139 + 227 tests, plugin 951, protocol 349, tooling 112 passed; build dry-run ok).
Risks: the log runs before the SDK processes initialize, so a request that the SDK later rejects is still logged. The page also shows a 64 px SVG mark. AC #5 (deploy, zone redirect, favicon service and client icon results) stays open.

Review 2026-12-12 (96822d7, inline review on Opus because code-review-sol is not available in Claude Code): no correctness or security findings. Nit fixed: spec §8 now says the Claude favicon behavior comes from public reports. Zone rule: cloudflare-infra PR #38 added a 301 rule for vaultwire.mmorillo.dev over http with GET or HEAD to the same https path with the query string. OpenTofu plan showed 1 update (cloudflare_ruleset.mmorillo_dev_redirect) and the apply after merge succeeded. Live curl: http GET and HEAD return 301 to https, http POST returns 404.

Production proof 2026-12-12 (worker 2.5.0): GET / returns 200 text/html with the title, icon links, CSP and no cookie. http GET and HEAD return 301 to https (cloudflare-infra PR #38), http POST returns 404, /mcp returns 401 and /owner/clients returns 302. The mcp_initialize log showed Claude Code, Claude web (backend) and ChatGPT negotiate 2025-11-25. The Google favicon service still returned 404 at 22:21 UTC, and the owner chose to stop the icon work. Claude and ChatGPT show no Vaultwire icon.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
The Worker serves a public home page at / with the serverInfo title, description and icon links, so serverInfo.websiteUrl no longer points to a 404 and favicon crawlers can find the icon. A zone rule redirects http GET and HEAD to https. Each authorized initialize writes a sanitized mcp_initialize log line. Shipped in PR #218 (worker 2.5.0) and cloudflare-infra PR #38. The log showed which protocol each client negotiates and led to OAB-89. The Google favicon service had not picked up the icon when the owner stopped the icon work.
<!-- SECTION:FINAL_SUMMARY:END -->
