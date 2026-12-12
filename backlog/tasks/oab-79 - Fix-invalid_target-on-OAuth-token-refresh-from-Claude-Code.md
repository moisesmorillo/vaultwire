---
id: OAB-79
title: Fix invalid_target on OAuth token refresh from Claude Code
status: In Progress
assignee: []
created_date: '2026-12-11T23:00:01Z'
updated_date: '2026-12-12T01:08:27Z'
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
- [ ] #1 A temporary sanitized log identifies the grant_type and resource values that Claude Code sends, and the task notes record them.
- [ ] #2 Tests in apps/worker/test show that a refresh with the canonical resource succeeds, an unknown resource fails with invalid_target, and a grant bound to an old resource fails with invalid_grant.
- [ ] #3 In wrangler tail, Claude Code token calls return 200 during a session longer than one hour.
- [ ] #4 After the access token expires, Claude Code keeps using the connector without a manual authentication.
- [ ] #5 Claude web and mobile and ChatGPT still connect, and the task notes record any reconnection that the change needs.
- [ ] #6 No log contains tokens, authorization codes, verifiers, or vault content.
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
<!-- SECTION:NOTES:END -->
