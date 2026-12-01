---
id: OAB-71
title: Open exact notes after sync from HTTPS links
status: Done
assignee: []
created_date: '2026-12-01T11:19:00Z'
updated_date: '2026-12-01T12:53:29Z'
labels: []
dependencies: []
references:
  - /tmp/vaultwire-iphone-link-probe-plan.md
  - /tmp/vaultwire-open-after-sync-plan.md
  - docs/open-after-sync-rollout.md
type: task
ordinal: 113000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
Replace the temporary iPhone dispatch probe with a production Obsidian action that opens the exact note after existing sync or local apply. Keep the current HTTPS URL and native handoff active until a separate, explicitly authorized bridge rollout after the plugin release. No personal vault, device writes, release, publication, deployment, push, merge, PR, or credentials.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 The ordinary plugin artifact registers vaultwire/open before asynchronous startup and omits the fixed-note probe.
- [x] #2 Validated exact note targets open when indexed or wait for readiness and serialized sync, with race-safe timeout, supersession, pause, and unload cleanup.
- [x] #3 The HTTPS URL and current native handoff remain active while the plugin-action bridge flag is false, with an explicit native fallback and documented authorized rollout.
- [x] #4 Tests cover encoded spaces and non-ASCII paths, invalid configuration paths, credentials, sync arrival, offline, timeout, supersession, pause, and unload behavior.
- [x] #5 bun run docs:check, bun run check, and standard plugin and Worker builds pass. Physical acceptance remains recorded as pending.
- [x] #6 No release, publication, deployment, push, merge, pull request, or vault access occurs.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Replace the retired fixed-note probe with production-action artifact and lifecycle tests, and run focused tests to capture RED.
2. Validate bounded note paths, reject configuration paths and credentials, register the action before asynchronous startup, and open indexed targets immediately.
3. For absent notes, wait for workspace and sync readiness, request serialized sync, and watch only the exact path with bounded timeout, supersession, pause, and unload cleanup.
4. Keep the HTTPS URL and native open behavior unchanged until a separate bridge activation after a plugin release. Document the exact rollout.
5. Run focused tests, docs:check, bun run check, and release builds. Record physical acceptance as pending. Commit without release, publication, deployment, push, merge, PR, or vault access.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Owner changed the delivery method to the normal plugin release path through BRAT. TDD RED: bun run --cwd apps/plugin test -- artifact.test.ts failed because the standard bundle lacked the probe action and fixed-note text. GREEN: the same artifact and lifecycle tests passed after the build became a single ordinary bundle. The prior diagnostic-only build code and ZIP were removed. Standard Release Please configuration releases the apps/plugin package. The existing release workflow runs bun run check and uploads exactly apps/plugin/dist/manifest.json and apps/plugin/dist/main.js. Physical testing remains pending and does not block this implementation. Deferred follow-up OAB-72 removes the temporary action after the owner records open-app and force-quit results. No vault or device access occurred.

Validation on the updated branch: focused artifact and lifecycle tests passed 63/63. bun run check passed. It covered 108 tooling, 348 protocol, 925 plugin with 1 skipped, and 1,218 Worker tests. All workspace typechecks and builds passed. The standard bun run --cwd apps/plugin build emitted apps/plugin/dist/main.js and manifest.json. Inspection found the registered action and fixed note in main.js. The Release Please workflow uploads those exact files. The old ZIP and diagnostic output directory are absent. Physical device results remain pending and are not a completion gate. No release, deployment, push, merge, or vault access occurred.

Scope update authorized by the task request and /tmp/vaultwire-open-after-sync-plan.md. Supersedes the old fixed-note probe scope. Do not activate bridge changes at merge. Physical acceptance remains pending.

TDD RED: `bun run --cwd apps/plugin test -- artifact.test.ts lifecycle.test.ts` failed because the normal bundle lacked `vaultwire/open` and lifecycle behavior. GREEN: production artifact and lifecycle tests passed.

Focused evidence: plugin artifact and lifecycle tests passed 67/67. Worker bridge and MCP note tests passed 39/39. Protocol contract test passed 4/4. `bun run docs:check` passed. `bun run check` passed: tooling 108/108, protocol 348/348, plugin 929 passed with 1 skipped, Worker unit 918/918, Worker HTTP 138/138, and Worker F2 164/164. All typechecks and protocol, plugin, and Worker builds passed. Worker build used Wrangler dry-run. Biome reported existing warnings in untouched test files.

The artifact excludes the fixed-note probe. The production action accepts only the exact decoded note path, rejects configuration paths and extra URL credentials, waits for workspace and session readiness, requests serialized sync, and watches only exact create/modify events. It does not create placeholders or bypass pause. Timeout, supersession, pause, and unload remove watchers.

`docs/open-after-sync-rollout.md` records the release-first, separately approved bridge activation and rollback. The Worker action flag remains false, so merge does not activate it. Physical iPhone acceptance remains pending. No vault access, release, publication, deployment, push, merge, or PR occurred.

Final validation after the async session-readiness case was added: `bun run docs:check` passed. Final `bun run check` passed. Test totals were tooling 108, protocol 348, plugin 930 passed and 1 skipped, Worker unit 918, Worker HTTP 138, and Worker F2 164. Typechecks passed for all workspaces. Protocol and plugin builds passed. Wrangler Worker build passed in dry-run mode. `git diff --check` passed. No physical device, vault, release, publication, or deployment access occurred.

Historical notes above record the earlier temporary probe phase. They do not describe the final production-action scope. The final validation and summary below record the completed scope and current results.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Added the production exact-target action and replaced the temporary fixed-note probe. Validated paths wait for workspace readiness, request normal serialized sync, and open only the exact file after create or modify. Lifecycle cleanup covers timeout, supersession, pause, and unload. The Worker action stays behind a false flag, and the native fallback and HTTPS link remain unchanged. docs:check and bun run check passed. Release builds passed. Physical iPhone acceptance remains pending. No release, publication, deployment, push, merge, PR, or vault access occurred.

Final test count: 930 plugin tests passed and 1 skipped. The full check and all release builds passed. The plugin action is tested across asynchronous restore and workspace readiness. The bridge action remains disabled until a separate authorized rollout.
<!-- SECTION:FINAL_SUMMARY:END -->
