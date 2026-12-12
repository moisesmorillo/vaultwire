---
id: OAB-91
title: Compute a read-only device name and show the Server URL with /v1
status: In Progress
assignee:
  - '@claude'
created_date: '2026-12-12T22:46:46Z'
updated_date: '2026-12-12T22:48:59Z'
labels:
  - plugin
dependencies: []
priority: medium
ordinal: 133000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The device name is the OAuth client_name at registration (the owner console shows "Obsidian · <name>") and the label in conflict copies. Today it falls back to "Obsidian mobile" or "Obsidian desktop", so several devices get the same name, and it is a free text field. It is stored in data.json, which can sync between devices (iCloud, Obsidian Sync), so one device can take the name of another. The Server URL field stores the service origin, but the plugin calls /v1, so the field does not show the URL that the plugin uses. Owner request 2026-12-12.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 The device name resolves in this order: a hand-edited name, an existing saved name that is not "Obsidian mobile" or "Obsidian desktop", the Obsidian Sync device name, the desktop host name without ".local", the Android Capacitor name or manufacturer and model, the iOS/iPadOS Capacitor name when not generic or a marketing name from the model identifier, then a platform label with a short random suffix
- [ ] #2 Every undocumented API (Capacitor Device, internalPlugins, Node require) is guarded, and a missing or failing API moves to the next step
- [ ] #3 The name is computed once and stored per device, not in a file that syncs between devices; an existing device keeps its current custom name
- [ ] #4 The name is sanitized: no control characters, at most 80 characters
- [ ] #5 The settings page shows the device name read-only with an explicit "Edit name" action; an edited name is saved and kept
- [ ] #6 The Server URL field shows "<origin>/v1", accepts input with or without a trailing /v1 or slash, and stores only the origin
- [ ] #7 Tests cover each resolution step, the API guards, sanitizing, per-device storage, the edit action, and URL normalization
- [ ] #8 docs/spec.md describes the device name resolution, its storage, and the Server URL display
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
Findings
- deviceName is in data.json today (main.ts saveSharedSettings). The vault plugin folder syncs through iCloud or Obsidian Sync, so one device can read the name of another. Vaultwire settings sync already excludes .obsidian/plugins/vaultwire.
- The name goes into DeviceSession client_name and into conflict copy file names (text-apply conflictName).

Storage change
- New device-local record in app.saveLocalStorage under "vaultwire:device-name:v1": { name, source: "edited" | "kept" | "computed" }.
- data.json stops writing deviceName. On load, a legacy data.json deviceName is read once as a migration seed only.

Code
1. src/device-name.ts (pure): sanitizeDeviceName, resolveDeviceName(stored, legacy, probes), isLegacyDefault, iOS model table, platform label and random suffix. Probes are injected, each one guarded, so an exception or empty value moves to the next step.
2. src/infrastructure/device-name-source.ts: Obsidian probes (internalPlugins sync deviceName, window.require("os").hostname() on desktop, window.Capacitor.Plugins.Device.getInfo() on mobile) with typeof checks and try/catch, plus read/save of the local record with read-back verify.
3. main.ts onload: resolve before the session is created, save the record when it is new; the edit callback saves source "edited" to local storage, not data.json.
4. settings.ts: device name text disabled plus an "Edit name" button that enables it; blur saves through the existing callback and disables it again. Server URL shows origin + "/v1"; input is normalized (trim, drop trailing slash, then a trailing /v1, then a trailing slash) before the existing origin validation.
5. docs/spec.md: plugin storage line (§ data.json content) and a device name and Server URL paragraph.

Tests first (RED)
- test/device-name.test.ts: each chain step, guards, sanitizing, iOS table, unknown model, random suffix.
- test/device-name-source.test.ts: probe guards and local record round-trip.
- settings.test.ts: read-only field, Edit name, URL display and normalization.
- lifecycle.test.ts: data.json no longer gets deviceName; legacy seed migrates; old default recomputes.

Owner decisions (recommended defaults)
D1. Legacy name trust: a non-default name in data.json is kept even though it can come from another device through iCloud. Default: keep it (owner rule 2), and the owner uses Edit name if two devices show the same name.
D2. Path-unsafe characters: sanitizing also replaces / \\ : * ? " < > | # ^ [ ] with "-", because the name is part of conflict copy file names. Default: yes.
D3. No "Reset to computed" action in this task. Default: no; add later if needed.
D4. Desktop label for the last resort: "Mac", "Windows", "Linux"; mobile: "iPhone", "iPad", "Android". Suffix: 4 lowercase hex characters from crypto.getRandomValues.
D5. Empty Sync deviceName or empty hostname counts as absent; host names are kept as given (no case change), only a trailing ".local" is removed.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Owner decisions (supervisor approval 2026-12-12):
- D1 changed: no seed from the legacy data.json deviceName. Without a local record, compute the name from the chain (Sync name, host name or Capacitor, then last resort) and save it as computed. Stop writing deviceName to data.json and ignore the old value. No cleanup write.
- D2 yes: replace / \\ : * ? " < > | # ^ [ ] with "-".
- D3: no reset action.
- D4 and D5 as recommended.
- Record source values are "edited" and "computed" only.
- code-review-sol is not available in Claude Code. The branch review uses the code-review skill with its TypeScript profile.
<!-- SECTION:NOTES:END -->
