---
id: OAB-84
title: Complete provider grant cleanup after an owner revoke
status: Done
assignee:
  - '@claude'
created_date: '2026-12-12T17:48:04Z'
updated_date: '2026-12-12T20:47:40Z'
labels: []
dependencies: []
priority: medium
type: bug
ordinal: 126000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
### Observed (production, Worker 2.3.0, 2026-12-12)

The owner revoked one MCP client in /owner/clients. The client had one grant from one OAuth consent with a loopback redirect. The revoke works: the client token now fails with invalid_grant ("Client consent is no longer current"). But the client row stays at "Complete provider cleanup before removal" and "Cleanup pending on listed page" stays at 1. Five more Revoke clicks, the last one minutes later, did not complete the cleanup. So the owner cannot remove the client.

### Relevant code

- apps/worker/src/application/clients.ts revokeClient: budget loop over durable.grants, calls provider.cleanupStep, marks complete with registry.markGrantCleanupComplete. Any exception sets cleanupPending silently.
- apps/worker/src/infrastructure/auth/oauth.ts createProviderGrantCleanup.cleanupStep: lists token:<userId>:<grantId>: in OAUTH_KV, deletes one token per step, then deletes grant:<userId>:<grantId>.
- apps/worker/src/infrastructure/sqlite/clients.ts revokeClient: selects grants with cleanup_pending = 1.
- apps/worker/src/transport/owner.ts POST /owner/clients/:clientId/revoke: budget 48 calls.

### Hypotheses to test

KV list returning deleted keys (eventual consistency), a key layout that differs from the provider library, a thrown error in the catch, or a budget path that never reaches markGrantCleanupComplete.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 A failing test reproduces the stuck cleanup before the fix.
- [x] #2 After one or more owner revokes, a revoked client with tokens in OAUTH_KV reaches cleanup complete and the Remove action is enabled.
- [x] #3 A cleanup failure is not silent: the Worker logs a sanitized failure class without tokens, grant IDs or owner data.
- [x] #4 Revocation still invalidates tokens at once. After cleanup completes, both grant records are gone, and any access token that a stale listing did not show stays unusable through revoked_grants until its TTL ends.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. RED: keep the stale-list repro, add an expired-key case and sanitized log assertions.
2. GREEN: cleanupStep does one pass per request: list each user-ID prefix within the budget, delete each listed key once (track names deleted in this request), then delete both grant records and return true. revoked_grants already denies late or leftover tokens, and access tokens expire by TTL.
3. revokeClient logs console.warn('provider grant cleanup incomplete', { reason }) with reason exception:<Error.name>, budget_exhausted or no_progress. No message, key, grant ID, owner subject or client ID.
4. Update the exact call counts in test/f2/oauth.test.ts; keep the budget bound, end state and immediate 401.
5. bun run check, review, PR. After deploy, revoke the Inspector client again and Remove it.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Diagnosis 2026-12-12: cleanupStep (oauth.ts:427-443) completes only after an empty token list for both user IDs. Production KV list is eventually consistent and can keep returning deleted or expired keys, so each step deletes the same key again until the budget ends. markGrantCleanupComplete never runs and the grant record stays in KV. The silent catch is not reached. Key formats and user IDs match workers-oauth-provider 1.2.4. Miniflare list is strongly consistent, so existing tests pass. Repro: apps/worker/test/oab-84-stale-list.test.ts with a fake KV whose list keeps deleted keys.

Implementation 2026-12-12:
- RED: apps/worker/test/provider-grant-cleanup-stale-list.test.ts (renamed from oab-84-stale-list.test.ts) failed 4/4 before the fix: stale-listed deleted token and expired listed token (get null) left the grant pending with grant:oab1_...:<grant> in KV; budget-exhaustion and thrown-error cases logged nothing.
- GREEN: infrastructure/auth/oauth.ts cleanupStep now runs one pass per request: per user ID it lists the token prefix (follows cursors), deletes each listed name once per call, re-lists until a listing has no new name, then deletes both grant records. The token phase keeps 2 calls for the grant deletes and returns false when the budget ends (a later revoke starts a new pass). application/clients.ts revokeClient runs one pass per grant via cleanupGrant, reserves 1 call for markGrantCleanupComplete during the pass, and logs console.warn('provider grant cleanup incomplete', { reason }) once per unfinished grant with reason exception:<Error.name> | budget_exhausted | no_progress. Application already logs sanitized events (application/export.ts, reads.ts), so no layer change.
- test/f2/oauth.test.ts: seeds 50 opaque tokens (was 25) so the first request is still budget-bounded; first request list 27->3, delete 16->40, total 45 unchanged; interrupted request list 6->2, total 11->7; recovery <= 48, end state and immediate 401 unchanged. application-clients-cleanup.test.ts asserts budget_exhausted and no_progress logs.
- bun run docs:check and bun run check exit 0. docs/spec.md does not describe the cleanup algorithm; no spec change.
- Risk: under long stale listings with more tokens than one request budget, each request re-deletes stale names first; revoked_grants and access-token TTL keep them unusable.

Branch review fixes 2026-12-12:
- AC #4 reworded: both grant records are gone after cleanup; a token that a stale listing did not show stays unusable through revoked_grants until its TTL ends.
- The stale-list fake KV now honors limit and cursor (list_complete false until the last page; pageSize models KV returning fewer keys than limit). New tests: cursor paging across 3 pages (7 lists, 7 deletes) and a key that appears only on the second listing of the same pass (4 lists, 4 deletes). Both passed against the existing code; mutation checks (ignore cursor, drop the deleted-name set) made them fail.
- Accepted risk (m4): if a stale listing holds more names than one request budget, each revoke re-spends calls on stale names and may never finish until KV converges; revoked_grants and the access-token TTL keep those tokens unusable meanwhile.

Production proof 2026-12-12 (worker 2.3.1): one Revoke click on the MCP Inspector client brought Cleanup pending to 0, Remove became enabled, and the client was removed. Later the owner revoked and removed every client on worker 2.4.0 with no stuck cleanup.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Revoke cleanup no longer waits for an empty KV listing. cleanupStep deletes each listed token name once per pass, follows cursors, then deletes both grant records, so eventually consistent KV listings cannot keep a grant pending. Unfinished cleanup logs a sanitized reason (budget_exhausted, no_progress, exception:<Name>). Shipped in PR #213, released as worker 2.3.1 (#214), and proven in production with one Revoke click and a successful Remove. Accepted risk: a stale listing larger than one request budget can need more revokes; revoked_grants and the token TTL keep those tokens unusable.
<!-- SECTION:FINAL_SUMMARY:END -->
