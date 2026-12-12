---
id: OAB-80
title: Advertise Vaultwire branding to MCP clients
status: Done
assignee:
  - '@claude'
created_date: '2026-12-11T23:00:03Z'
updated_date: '2026-12-12T22:32:37Z'
labels: []
dependencies: []
documentation:
  - docs/spec.md
priority: low
type: feature
ordinal: 122000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
### Need

In the Claude connector list, another remote MCP connector shows an icon and Vaultwire shows a placeholder. Vaultwire MCP works for reads, writes, and scheduled runs. Nobody knows how Claude selects the icon of the other connector. Nobody checked the production `initialize` response or whether the current favicons are reachable. `docs/spec.md` §8 does not describe branding.

### Supported hypothesis

MCP 2025-11-25 (SEP-973) allows `serverInfo.icons` in `initialize`, together with `title`, `description`, and `websiteUrl`. Clients can ignore icons. Open issue anthropics/claude-ai-mcp#152 reports that Claude.ai does not render them even with valid metadata. Issue #474 reports connection problems after icons were added in some cases. Reports of a fallback to the parent-domain favicon and of caching are not an official contract.

### Proposed contract

- Inspect how the Worker builds the MCP server, the negotiated version, the SDK support, and the authenticated `initialize` result with MCP Inspector. Reuse `docs/assets/vaultwire-icon.png` after you confirm its size and format.
- Serve an optimized square PNG at an exact public same-origin path, for example `/favicon.png`. Optionally serve a real ICO at `/favicon.ico`. Allow only these exact static asset paths, without cookies, credentials, vault content, or login redirects. Do not widen Cloudflare Access or OAuth for any private resource. Use the correct MIME type, reasonable cache control, and a version when the logo changes.
- Advertise `title: "Vaultwire"`, a short description, a public URL, and `icons` built from the configured `SERVICE_ORIGIN`. Do not change `name`, OAuth discovery, scopes, or tool schemas. If the change breaks a connection, do not deploy. Gate or revert the metadata after a reproducible test.
- If Claude still shows a placeholder with a correct payload and assets, record a client limitation. Branding never blocks function and never relaxes authorization.

### References

- https://modelcontextprotocol.io/specification/2025-11-25/basic#icons
- https://github.com/anthropics/claude-ai-mcp/issues/152
- https://github.com/anthropics/claude-ai-mcp/issues/474
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 MCP Inspector shows serverInfo title, description, and icons in the format of the negotiated version.
- [x] #2 The icon PNG returns HTTP 200 without authentication, with the correct MIME type and dimensions.
- [x] #3 Route tests show that only the intended static assets are public and that /mcp, /owner/*, and vault data stay closed to anonymous requests. OAuth, reads, and writes keep working.
- [x] #4 New and existing connectors work. The task notes record the icon result in Claude web and mobile and in ChatGPT, cache behavior, any reconnection, and any client limitation.
- [x] #5 The branding uses the configured service origin, stays portable to other deployments, and publishes no secrets.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. RED: entry tests: GET and HEAD /favicon.png and /favicon.svg return 200 anonymously with image/png (512x512 IHDR) or image/svg+xml, Cache-Control public max-age=86400, X-Content-Type-Options nosniff, no Set-Cookie. Other methods, /favicon.png?x, /favicon.ico, foreign origin stay closed. /mcp, /owner/*, /v1/* stay 401/Access for anonymous requests.
2. RED: MCP initialize test: serverInfo has name vaultwire (unchanged), title Vaultwire, description, websiteUrl = SERVICE_ORIGIN, icons [{src: <origin>/favicon.png, mimeType image/png, sizes [512x512]}, {src: <origin>/favicon.svg, mimeType image/svg+xml, sizes [any]}]. Without SERVICE_ORIGIN the server sends title and description only.
3. GREEN: new transport module brand-assets.ts serves the exact paths before OAuth, like /open. PNG from docs/assets/vaultwire-icon.png (6.5 KB, 512x512) as a bundled Data module through a wrangler rule, SVG as a text constant. createMcpServer gets the branding from the public origin it already receives.
4. Spec §8: one paragraph on serverInfo branding and the two public asset paths.
5. bun run check, code-review skill with the TypeScript profile, branch review, PR. Deploy happens on merge (owner).
6. After deploy: curl the assets, MCP Inspector initialize, then Claude web, mobile and ChatGPT with existing and new connectors. Record the result or the client limitation in the notes.

7. Owner change 2026-12-12: optional vars MCP_SERVER_TITLE and MCP_SERVER_DESCRIPTION, with defaults in code. An empty or too-long value uses the default. websiteUrl and icons come from SERVICE_ORIGIN. A deployer replaces the bundled icon file to change the icon.

8. Review change 2026-12-12: branding follows the negotiated protocol version. 2025-03-26 and older get name and version. 2025-06-18 adds title. 2025-11-25 adds description, websiteUrl and icons (?v=1). Rollback for a client defect is a revert of this PR.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implementation (branch feat/oab-80-mcp-branding):
- RED first: test/f2/brand-assets.test.ts failed on 'serves the PNG icon ...', 'serves the SVG icon ...', 'ignores the query string ...' (404 instead of 200) and 'advertises title, description, website, and icons ...' (serverInfo had only name and version). test/mcp-branding.test.ts failed with 'mcpServerInfo is not a function'. After the owner scope change, 'uses trimmed custom title and description ...', 'accepts values at the length bounds' and the f2 'advertises the configured title and description ...' failed before the env vars existed.
- GREEN: transport/brand-assets.ts serves exact paths /favicon.png and /favicon.svg for GET and HEAD before OAuth, right after the SERVICE_ORIGIN check. Case-sensitive path match, query ignored, other methods fall through like /open. Cache-Control public, max-age=86400, nosniff, no cookie.
- PNG copied to apps/worker/src/transport/assets/vaultwire-icon.png and bundled with a Wrangler Data module rule in wrangler.jsonc, wrangler.f2.jsonc and wrangler.production.jsonc. The Workers vitest pool, the dry-run build and the no-bundle deploy preflight load it. SVG markup is a constant equal to docs/assets/vaultwire-icon.svg.
- mcpServerInfo builds serverInfo: name vaultwire, title, description (SDK 2.4.0 Implementation supports description), websiteUrl and icons from SERVICE_ORIGIN only.
- Optional Worker vars MCP_SERVER_TITLE (max 100) and MCP_SERVER_DESCRIPTION (max 500): trimmed, blank or over-long values use the defaults, never logged. Not set in production.
- Docs: spec section 8 branding paragraph, docs/api/worker.md deployer note.
- bun run check green; bun run preflight green. Pending: post-deploy curl, MCP Inspector and client icon results (AC 1, 4).

Review fixes (second commit): serverInfo fields now follow the negotiated protocol version: 2025-03-26 and older get name and version only, 2025-06-18 adds title, 2025-11-25 and later add description, websiteUrl, icons. mcp-http.ts predicts the SDK negotiation from the initialize protocolVersion (same rule as the SDK). F2 handshakes at 2025-03-26, 2025-06-18, 2025-11-25 and an unknown version pass. Icon URLs carry ?v=1 (BRAND_ICON_VERSION). SVG has a sandbox CSP. Both assets send content-length on GET and HEAD. A tooling drift test pins the bundled PNG and SVG to docs/assets. Negative controls pinned to 404 text/plain. RED first: PNG/SVG header tests, versioned-icon and 2025-06-18/2025-03-26 initialize tests, the unit version-gating test, and the product-labels identity regex. bun run check and bun run preflight green.

Post-deploy evidence 2026-12-12 (worker 2.3.0, version 9816b27f): curl GET/HEAD /favicon.png 200 image/png 512x512 content-length 6458, /favicon.svg 200 image/svg+xml with CSP, nosniff and public max-age=86400 on both, no Set-Cookie. /favicon.ico, /FAVICON.PNG and POST /favicon.png 404, anonymous /mcp 401, /owner/clients 302 to Access. MCP Inspector 2.19.0 CLI initialize at protocol 2025-11-25 returned name vaultwire, title, description, websiteUrl and both versioned icons. The Inspector client was revoked afterwards. AC 4 waits for the owner client check after the OAB-85 re-registration.

Client result 2026-12-12: ChatGPT shows title, description and version 1.0.0 from serverInfo, but not the icon or websiteUrl (see OAB-87 notes). Claude custom connectors do not read serverInfo.icons (anthropics/claude-ai-mcp#152). Public reports in that issue say Claude uses the Google favicon service for the connector domain. A probe of that service returns 404 for this deployment origin and 200 for mcp.linear.app. The deployment returns 404 for GET / and for plain http requests, so the favicon crawler finds no icon. A follow-up task covers a public home page with icon links and an http to https redirect. AC #4 stays open until that result.

ChatGPT result 2026-12-12: mcp_initialize logs show openai-mcp 1.0.0 negotiates 2025-11-25 and gets title, description, websiteUrl and icons. ChatGPT shows the description and version, not the icon. The Claude connector backend (User-Agent Claude-User) also negotiates 2025-11-25 after a 2026-07-28 server/discover probe gets 400. AC 4 waits for the Claude icon result after the Google favicon service picks up the OAB-88 home page.

Owner decision 2026-12-12: stop the icon work and accept the client limitations. Result: Claude Code, Claude web and mobile, and ChatGPT work after re-registration. ChatGPT ignores serverInfo.icons. Claude does not read serverInfo.icons, and the Google favicon service still returned 404 for the deployment at 22:21 UTC after the OAB-88 home page. If the owner reconnects Claude later and the favicon service returns 200 by then, Claude may show the icon.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
initialize returns title, description, websiteUrl and icons per negotiated protocol version, with optional env overrides for self-hosters, and the Worker serves the brand icons publicly. Shipped in PR #211 (worker 2.3.0). Clients show the title and description. Neither Claude nor ChatGPT shows the icon from serverInfo, a client limitation that the owner accepted on 2026-12-12.
<!-- SECTION:FINAL_SUMMARY:END -->
