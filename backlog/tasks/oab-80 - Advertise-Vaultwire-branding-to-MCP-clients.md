---
id: OAB-80
title: Advertise Vaultwire branding to MCP clients
status: To Do
assignee: []
created_date: '2026-12-11T23:00:03Z'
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
- [ ] #1 MCP Inspector shows serverInfo title, description, and icons in the format of the negotiated version.
- [ ] #2 The icon PNG returns HTTP 200 without authentication, with the correct MIME type and dimensions.
- [ ] #3 Route tests show that only the intended static assets are public and that /mcp, /owner/*, and vault data stay closed to anonymous requests. OAuth, reads, and writes keep working.
- [ ] #4 New and existing connectors work. The task notes record the icon result in Claude web and mobile and in ChatGPT, cache behavior, any reconnection, and any client limitation.
- [ ] #5 The branding uses the configured service origin, stays portable to other deployments, and publishes no secrets.
<!-- AC:END -->
