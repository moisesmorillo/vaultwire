---
id: OAB-72
title: Retire temporary iPhone action probe after measurement
status: Deferred
assignee: []
created_date: '2026-12-01T11:43:15Z'
labels: []
dependencies: []
references:
  - /tmp/vaultwire-iphone-link-probe-plan.md
type: task
ordinal: 114000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The iPhone action is a temporary physical dispatch probe. Keep it until the owner records open-app and force-quit results. Then remove the temporary handler and its probe-specific tests without changing the established OAuth callback or sync behavior.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 The temporary iPhone action handler and its receipt and note-opening behavior are removed.
- [ ] #2 Tests no longer expect the temporary iPhone action, and the ordinary plugin artifact contains no probe action.
- [ ] #3 The existing OAuth callback, sync behavior, and plugin settings remain unchanged.
<!-- AC:END -->
