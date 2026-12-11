---
id: OAB-81
title: Sync an Obsidian configuration profile between devices
status: To Do
assignee: []
created_date: '2026-12-11T23:00:05Z'
labels: []
dependencies: []
references:
  - backlog/tasks/oab-16 - Deferred-.obsidian-settings-categories.md
documentation:
  - docs/spec.md
priority: medium
type: feature
ordinal: 123000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
### Need

On 2026-12-10 the owner enrolled a new work Mac in the existing vault. The notes converged, but themes and plugins did not. The personal Mac keeps the wanted configuration and must be the explicit source of the first bootstrap. After deployment, the work Mac must import that profile and work after one Obsidian reload.

### Relation to OAB-16

OAB-16 (Done, plugin 0.1.4) added default-off settings categories (appearance, core, community plugins) with permanent exclusions in `docs/spec.md` §7.1. Its device proof stayed open. This proposal goes further: an isolated configuration namespace, an explicit publish and preview/apply flow, versioned plugin bundles, and per-plugin settings opt-in. Nobody audited the current filter in `main` or the local plugin inventory. Before any plan, find out why the existing OAB-16 categories did not converge on the work Mac (switch off, missing capture, or a real gap). Then decide which parts of this proposal are still needed.

### Proposed contract

- UX: a "Configuration sync" section, off by default per device and per vault. Three independent categories: Themes & CSS, Community plugins, Obsidian preferences. Controls: Publish configuration (source), Preview / Apply configuration (target), Enable ongoing sync, Pause, Restore local backup. Show the source device, profile version or hash, differences, skipped files with the reason, conflicts, and reload needs. Never show secret content in UI or logs. Target opt-in does not authorize third-party code: installing, enabling, or updating a plugin needs explicit confirmation per plugin.
- File policy (allowlist, the denylist wins): use the real Obsidian `configDir` and map logical paths per client. Themes: `themes/<id>/manifest.json`, `theme.css`, `snippets/*.css`, `appearance.json`. Plugins: `plugins/<id>/manifest.json`, `main.js`, optional `styles.css`, `community-plugins.json`, as a versioned bundle validated by ID, version, compatibility, and hash. Plugin `data.json`: excluded by default, opt-in per plugin after review, with a field allowlist when known. Preferences: `app.json`, `hotkeys.json`, `core-plugins.json` with a field allowlist and no absolute paths. Permanent exclusions: the Vaultwire plugin directory (resolved by its real ID), device identity, tokens, credentials, keys, OAuth state, journal, cursor, local base, `workspace*.json`, caches, logs, sessions, per-device UI state, temporary files, `.trash`, and `.DS_Store`. Unknown schemas stay excluded. Merge allowed fields and keep local secrets, never overwrite them with a filtered copy.
- Keep the desired plugin list separate from the effective local list. Never disable Vaultwire by importing `community-plugins.json`. Keep unselected local plugins unless removal is explicit. Respect `isDesktopOnly`, `minAppVersion`, and restricted mode.
- Server: a separate logical namespace such as `config/<category>/<relative-path>`, not indexed in FTS or exposed to MCP. Reuse the Durable Object as authority, R2 for bytes, history, ETags, epoch, idempotency, and snapshots where they fit. Only enrolled device clients with a configuration capability can read or write it. Use a server feature flag and client capability negotiation, so old clients ignore configuration without delete or block. Apply per-file, per-bundle, and per-vault size quotas and SHA-256 hashes.
- Plugin: read `configDir` through the adapter because vault events may not see hidden files. Reconcile by hash at startup, foreground, a timer, and Sync now, with debounce and echo suppression. Stage and back up before apply. Apply complete bundles only, publish the manifest only after all blobs, and use atomic replace or a recovery journal. Never reload Vaultwire or other plugins inside a transaction. Note sync keeps working when configuration sync fails.
- Conflicts and deletes: the first hydration is not a delete and does not publish local defaults. Concurrent changes freeze the item, keep both candidates outside the active paths, and ask for keep local or use remote with a revision check. No conflict copies inside the plugin directory. Absence, a disabled option, a read failure, or an old client never means delete. Uninstall or remote removal needs an explicit action, preview, revision, and backup. A remote rollback creates a new revision and never rewinds history.

### Rollout

1. Test with two disposable vaults and a test namespace. Classify the real plugin list of the personal Mac into portable and sensitive settings. Take a dated local backup of both `configDir` folders.
2. Deploy a compatible Worker and plugin to the personal Mac first. Keep the work Mac closed or with configuration sync off. Do not enroll any device again.
3. Publish from the personal Mac after a preview and explicit confirmation. Verify the manifest, hashes, and categories on the server.
4. On the work Mac, import in pull-only mode, review the diff, confirm, and reload. Verify theme, CSS, hotkeys, plugins, distinct device IDs, and note sync.
5. Enable ongoing sync only after convergence. Mobile comes later with platform filters.

Suggested delivery: PR 1 namespace, permissions, capability, and server tests. PR 2 plugin UI, backup/staging, themes/CSS, and preferences. PR 3 plugin bundles, enablement, reviewed portable settings, conflicts, and rollback. Out of scope: credentials, exact workspaces, installing Vaultwire itself, automatic execution of unapproved plugins, and a rewrite of the note sync engine. Do not copy a whole `.obsidian` folder by hand.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 The task notes explain why the OAB-16 categories did not converge on the new device and list which parts of this proposal remain after that check.
- [ ] #2 Compatibility: old and new clients sync notes and supported Bases. Configuration is never exposed to MCP and enrollment state does not change. Server migration and backups lose no notes.
- [ ] #3 Bootstrap: device A with a theme, CSS, hotkeys, plugins, and allowed data publishes, and empty device B pulls and converges without uploading B defaults or changing identity. Repeat with a customized target and an excluded local plugin.
- [ ] #4 Security: MCP access to the namespace fails. Traversal, symlinks, disallowed files, corrupt bundles, and tokens of another scope are rejected. Synthetic secrets and the Vaultwire plugin folder never appear in manifests, blobs, history, or logs. A new plugin never runs without consent.
- [ ] #5 Reliability: network loss, idempotent retry, restart during apply, stale revision, concurrent conflict, partial update, full disk, locked files, and hash mismatch never leave an inconsistent active bundle. Rollback restores the state.
- [ ] #6 Lifecycle: theme change in both directions, plugin upgrade with a revision, concurrent settings changes, category toggle, explicit delete, pause and restore, and platform filters work.
- [ ] #7 Real check: both Macs open notes with the same theme, snippets, and selected plugins, edit a test note in both directions, keep distinct device IDs, and lose no files or credentials.
<!-- AC:END -->
