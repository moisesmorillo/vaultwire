---
id: OAB-73
title: Activate sync links on the HTTPS bridge
status: Done
assignee: []
created_date: '2026-12-01T14:11:27Z'
updated_date: '2026-12-01T14:24:04Z'
labels: []
dependencies: []
references:
  - /tmp/vaultwire-activate-sync-links-plan.md
  - OAB-71
documentation:
  - docs/spec.md
  - docs/open-after-sync-rollout.md
type: feature
ordinal: 115000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The plugin release baseline now registers the production vaultwire/open action, but the public /open page still sends the native URI automatically. The owner authorized the Worker bridge rollout after confirming plugin 1.2.1 and a physical iPhone cold-start test. Keep the HTTPS URL and native user-selected fallback unchanged. This branch covers local source, documentation and tests only. Parent handles PR and release follow-up. Physical acceptance needs separate approval to create one exact note.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 The default served page sends exactly one vaultwire/open action for a valid encoded target and keeps the native user-selected fallback.
- [x] #2 The served inline script matches its CSP hash and the CSP blocks all unapproved resources.
- [x] #3 The spec and rollout instructions describe activation and rollback for the prior flag and hash.
- [x] #4 Focused Worker page tests and bun run check pass.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Change the default-page regression test and record its failing result before changing the flag.
2. Enable the Worker plugin action and validate automatic and user-selected native actions for encoded paths.
3. Recalculate and verify the CSP script hash against the exact served script.
4. Update the spec, rollout instructions and scoped Backlog task. Preserve rollback steps and note that deployment and physical acceptance remain parent follow-up.
5. Run focused page tests, documentation checks, bun run check and branch review. Commit the implementation without push, merge, deployment, release, PR or personal vault access.

6. Correct the branch-review rollback documentation finding. Name the exact source, spec, and test paths. Document rollback behavior and tests before release, then define deployed device acceptance and fallback evidence.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
TDD RED: `cd apps/worker && ../../node_modules/.bin/vitest run --config vitest.config.ts test/open-page.test.ts` failed as expected. The new default-page regression found PLUGIN_ACTION_ENABLED was false. One test failed and 29 passed. Dependencies were installed with `bun install --frozen-lockfile`.

GREEN: `cd apps/worker && ../../node_modules/.bin/vitest run --config vitest.config.ts test/open-page.test.ts` passed all 30 tests. The default page now sends the encoded plugin action once, retains the native manual target, and derives the exact CSP hash from the served markup.

Full `bun run check` reached Worker tests and found one expected contract update: the MCP HTTPS-link test expected the disabled native automatic handoff. The enabled page now correctly sends vaultwire/open. Other observed messages came from existing intentional worker and lint diagnostics; typechecks and plugin, protocol, tooling tests passed before the Worker test failure.

Final validation: `bun run docs:check` passed. `bun run check` passed with typechecks and builds for all workspaces. Test totals were tooling 108, protocol 348, plugin 934 passed and 1 skipped, Worker unit 918, Worker HTTP 138, and Worker F2 164. The Worker build used Wrangler dry-run. `git diff --check` passed. The Worker page test derives the served inline script and stylesheet hashes and asserts the complete CSP. No deployment or physical iPhone test occurred. Physical acceptance remains pending separate note creation approval.

Branch-review correction reopened this task. Scope is documentation only. Keep PLUGIN_ACTION_ENABLED true and do not change runtime behavior.

Branch-review documentation finding fixed. Rollback guidance now names `apps/worker/src/transport/open-page.ts`, `docs/spec.md` section 4.3, `apps/worker/test/open-page.test.ts`, and `apps/worker/test/mcp-notes.test.ts`. It gives the native encoded URI expectation, CSP check, focused tests, full checks before release, and deployed device acceptance including first tap, second tap, and native fallback. Verified path and hash expectations against the pre-activation baseline and `HEAD^..HEAD`. `bun run docs:check` and `git diff --check` passed. Runtime activation remains true. No tests, release, deployment, device test, or vault access occurred in this documentation-only correction.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Enabled the Worker page to send exactly one automatic vaultwire/open action for valid encoded targets. Kept the HTTPS URL and fragment contract unchanged and preserved native obsidian://open as the user-selected fallback. Updated the CSP hash from the served inline script, the spec, rollout and rollback instructions, and the MCP link test. Focused page tests passed 30/30 and the page plus MCP tests passed 39/39. bun run docs:check and bun run check passed. No deployment, vault access, note creation, or physical iPhone test occurred. Parent handles PR and authorized release follow-up. Physical acceptance remains pending separate note creation approval.

Fixed the branch-review rollback documentation finding. The rollout guide now gives exact source, spec, and test paths, disabled-mode native URI expectations, encoded-path and CSP validation, pre-release checks, and deployed iPhone acceptance criteria. Verified the instructions against the pre-activation baseline and activation diff. `bun run docs:check` and `git diff --check` passed. Runtime activation remains true. No test, release, deployment, device test, or vault access occurred.
<!-- SECTION:FINAL_SUMMARY:END -->
