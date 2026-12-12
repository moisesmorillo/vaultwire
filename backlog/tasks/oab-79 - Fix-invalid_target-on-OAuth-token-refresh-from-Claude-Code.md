---
id: OAB-79
title: Fix invalid_target on OAuth token refresh from Claude Code
status: Done
assignee: []
created_date: '2026-12-11T23:00:01Z'
updated_date: '2026-12-12T22:32:36Z'
labels: []
dependencies: []
documentation:
  - docs/spec.md
priority: high
type: bug
ordinal: 121000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
### Observed problem

Claude Code calls `POST /oauth/token` and gets `400 invalid_target`. This happened 5 of 5 times in one `wrangler tail` window on 2026-12-09 (commit 474b817). The Worker logged `OAuth error response: 400 invalid_target - The resource parameter must name exactly one configured protected resource`. Each failed token call came just before an `/mcp` call that returned 200, because the old access token was still valid. All failed calls used `User-Agent: Bun/1.4.4` and a form-encoded body. The body is not in the tail, so the `grant_type` and `resource` values are unknown.

Risk: when the access token expires (`accessTokenTTL: 3600`), the refresh does not replace it, and the owner must authenticate the connector again by hand. The owner had to do this the same day. That matches this cause but does not prove it.

### Unconfirmed hypothesis

The protected resource metadata publishes `resource` as the service origin without a path (`apps/worker/src/infrastructure/auth/oauth.ts`, `resourceMetadata.resource = serviceOrigin`). The MCP transport is at `/mcp`. The MCP authorization specification asks for the canonical URI of the MCP server as `resource`, so the client may send `<origin>/mcp`. In `@cloudflare/workers-oauth-provider` 1.2.4, `findRequestedResource()` tries an exact match and then `findCoveringResource()`. That function accepts only a value with a query string and the same path, not a longer path. Refresh goes through `resolveTokenResource()` and other grants through `validateTokenRequestResourceIndicator()`. Both return this message with `reason: "resource_not_configured"`.

Other causes to exclude: a repeated `resource` with different values, a value with `#` or characters that `validateResourceUri()` rejects, or a client that mixes the URL of another connector.

### Proposed steps

1. Confirm the value first. For a `POST /oauth/token` that returns `400 invalid_target`, log only `grant_type`, `client_id`, and the `resource` values. Never log `code`, `refresh_token`, `code_verifier`, or authorization headers. Deploy only with owner authorization, reproduce with Claude Code, and read `wrangler tail`.
2. If the value is `<origin>/mcp`, choose one option:
   - A (recommended in the source note): make `<origin>/mcp` the canonical resource. Review existing grants with the library legacy grant policy (`resolveGrantBinding`). Update `WWW-Authenticate` in `apps/worker/src/transport/mcp-http.ts` and the metadata. An old grant must fail with `invalid_grant`, not `invalid_target`, so the client authorizes again by itself.
   - B: keep the origin as the resource and accept `<origin>/mcp` as an alias. The library does not allow this now. It needs an upstream change or option.
3. If the value is different, record it in this task and revise the hypothesis.
4. Remove the temporary log, or keep only `reason` without `resource`.

### References

- https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization
- https://datatracker.ietf.org/doc/html/rfc8707
- https://datatracker.ietf.org/doc/html/rfc9728
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A temporary sanitized log identifies the grant_type and resource values that Claude Code sends, and the task notes record them.
- [x] #2 Tests in apps/worker/test show that a refresh with the canonical resource succeeds, an unknown resource fails with invalid_target, and a grant bound to the origin resource that refreshes for <origin>/mcp fails with invalid_target (resource_grant_mismatch), so each MCP connector reconnects once by hand (owner decision D4 revised 2026-12-11, option 1).
- [x] #3 In wrangler tail, Claude Code token calls return 200 during a session longer than one hour.
- [x] #4 After the access token expires, Claude Code keeps using the connector without a manual authentication.
- [x] #5 Claude web and mobile and ChatGPT still connect, and the task notes record any reconnection that the change needs.
- [x] #6 No log contains tokens, authorization codes, verifiers, or vault content.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Phase 1 (PR A, diagnostic):
1. RED: a test sends POST /oauth/token with an unknown resource and expects one oauth_invalid_target warning with grant_type, client_id, and resource values cut to 256 characters, and no code, refresh_token, code_verifier, client_secret, or Authorization value.
2. GREEN: in the Worker fetch (apps/worker/src/index.ts) copy the form body before the provider reads it. Log only when the response is 400 invalid_target. The provider response does not change.
3. PR A. Owner merge deploys it. Read wrangler tail during a Claude Code session and record the value in the notes.
Phase 2 (PR B, fix): owner picks A (canonical /mcp), B (upstream alias), or C (second resource server) after the value is known. Tests: canonical resource succeeds, unknown resource gets invalid_target, old grant gets invalid_grant. Remove the log or keep reason only.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Owner approved on 2026-12-11: D3 authorizes the production deploy of the diagnostic PR A and a wrangler tail read during a Claude Code session. D4: the owner picks the phase 2 option after the real resource value is known. Research: workers-oauth-provider 1.2.4 does not put the resource value in onError internal detail, and onError gets the request only for CIMD failures.

Phase 1 implemented (branch fix/oab-79-oauth-invalid-target). Helper observeInvalidTarget in apps/worker/src/transport/oauth-diagnostics.ts wraps provider.fetch in apps/worker/src/index.ts. It logs one console.warn JSON line {event:oauth_invalid_target, grant_type, client_id, resource:[<=4 values, 256 chars each]} for form POST /oauth/token answered 400 invalid_target. Body read is capped at 8 KiB. No token, code, verifier, secret, or header is logged. Tests: apps/worker/test/f2/oauth.test.ts 'invalid_target diagnostic' (real refresh grant and authorization_code grant; sentinel secrets absent from console). client_secret is not covered by a sentinel because the provider rejects it for public clients before the resource check. Phase 2 and tail read still open. Remove or reduce the log in phase 2.

Phase 1 review (approve with findings), closed in a follow-up commit. F1: observation now needs Content-Length <= 8 KiB; the unread clone is cancelled in finally on every path, including a thrown handler; unit tests count clone and cancel calls. F2: added negative tests (200 refresh, invalid_grant, non-form and other path, body above 8 KiB) and a byte-for-byte comparison with a direct provider instance. F3: client_secret and client_assertion sentinels cannot be added; the provider rejects them for a public client (invalid_client, or invalid_request when only one assertion field is sent) before the resource check, so no invalid_target and no log occur. F4: readBoundedText has an explicit return type and exact TSDoc; isInvalidTarget and observeInvalidTarget TSDoc updated. S1: content type now matches the provider rule (part before ;, trimmed, lowercase, whole-value compare).

Phase 1 evidence (2026-12-11, worker 2.2.1, wrangler tail): two lines {"event":"oauth_invalid_target","grant_type":"refresh_token","client_id":"EJwxqVpLbbnbJmEe","resource":["https://vaultwire.mmorillo.dev/mcp"]}. Hypothesis confirmed: Claude Code sends <origin>/mcp on refresh, and the Worker advertises only <origin>. Owner decision D4 (2026-12-11): option A, make <origin>/mcp the canonical resource.

Phase 2 (owner decision D4 revised 2026-12-11: option 1, two resources). Single-resource option A was not possible: OAuthProvider 1.2.4 throws at construction when apiRoute /v1 is not under resourceMetadata.resource (assertRouteCoveredByResource), and the plugin sends resource=<origin> for /v1. Implementation: one OAuthAuthorizationServer (issuer = origin, resources [origin, origin/mcp], legacyGrantResource = origin, defaultResource = origin/mcp) and two OAuthResourceServer instances in the same Worker (origin for /v1 and root metadata, origin/mcp for /mcp and /.well-known/oauth-protected-resource/mcp), routed by path in createOAuthWorker. defaultResource is origin/mcp, not origin: the plugin always sends resource, so a request without resource comes from an MCP client, and an origin token is refused at /mcp. mcp-http challenge now names the /mcp metadata URL. Phase 1 diagnostic removed (oauth-diagnostics.ts, index.ts wrapper, tests).

Library behavior recorded in tests (apps/worker/test/f2/oauth.test.ts, describe canonical MCP resource): an origin-bound grant refreshed with resource=<origin>/mcp gets 400 invalid_target "The requested resource does not match the authorization grant" (resolveTokenResource, reason resource_grant_mismatch), not invalid_grant, because the origin is still a configured resource. An origin token at /mcp gets 401 invalid_token with the /mcp challenge, and an /mcp token at /v1 gets 401 (validateAccessToken compares the stored audience exactly). The origin resource covers /mcp by path descent in OAuthResourceServer, so path routing sends /mcp only to the /mcp resource server. A grant without a stored resource refreshes to the origin, and a refresh of it for /mcp gets invalid_target. Effect: each MCP connector (Claude Code, Claude web and mobile, ChatGPT) must reconnect once after deploy. The plugin needs no reconnection.

AC #2 amended on 2026-12-11. The original AC expected invalid_grant for an old grant. With option 1 (owner decision D4 revised 2026-12-11: two resources, origin for /v1 and <origin>/mcp for /mcp), the origin is still a configured resource. So the library answers invalid_target (resource_grant_mismatch) for an origin grant that refreshes for /mcp, not invalid_grant. The owner accepted this result and a one-time manual reconnect of each MCP connector.

Reconciled 2026-12-12: PRs #206 and #209 merged, worker 2.2.2 deployed. AC 2 verified by apps/worker/test/f2/oauth.test.ts describe canonical MCP resource. AC 1, 3, 4, 5 and 6 need production observation (wrangler tail, a Claude Code session longer than one hour, other clients) and stay open.

Reconciled 2026-12-12 (worker 2.5.0). AC 1: the Phase 1 evidence above records grant_type refresh_token and resource <origin>/mcp from Claude Code. AC 6: every Worker log statement (scheduled_export_skipped, READ_SETTLEMENT_*, packed export events, provider grant cleanup incomplete, mcp_tool_error, mcp_initialize) carries only event names, codes, reasons, IDs of export work and protocol versions. A wrangler tail sample of the live Worker had no bearer token, JWT, code_verifier or refresh token value. AC 5: Claude web and ChatGPT connected again after the owner re-registered every client on worker 2.4.0; mobile still needs a check. AC 3 and 4: an 80-minute POST tail started at 21:32 UTC after a Claude Code re-authentication at 21:30 UTC.

AC 5 proof 2026-12-12: the owner confirmed Claude mobile and ChatGPT answered vault questions after re-registration. The tail showed ChatGPT (openai-mcp/1.0.0) and the Claude connector backend (Claude-User) calling /mcp with 200. The only reconnection was the planned re-registration of every client.

AC 3 and 4 proof 2026-12-12 (worker 2.6.0, wrangler tail): at 22:29:43 UTC the claude.ai connector backend refreshed its token at /oauth/token with 200, about one hour after the owner reconnected Claude. At 22:31 UTC a new Claude Code process used the connector without manual authentication (server/discover, tools/list and tools/call 200). ChatGPT also refreshed with 200 at 22:19 UTC. Owner change on 2026-12-12: Claude Code now reaches Vaultwire only through the claude.ai connector. The local CLI entry was removed and its grant revoked, and the next CLI call got 401 as expected. So the CLI-owned refresh path no longer exists, and the connector refresh is the Claude Code refresh path.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Token refresh for MCP clients works. Vaultwire serves two protected resources: the origin for /v1 (plugin) and <origin>/mcp for MCP clients. A refresh with resource <origin>/mcp no longer fails with invalid_target. Shipped in PRs #206 and #209 (worker 2.2.2). Each MCP connector reconnected once. Production proof on 2026-12-12: connector token refreshes for Claude and ChatGPT returned 200, and Claude Code kept working without manual authentication. Logs hold no tokens, codes or vault content.
<!-- SECTION:FINAL_SUMMARY:END -->
