---
id: OAB-72
title: Retire temporary iPhone action probe after measurement
status: Done
assignee: []
created_date: '2026-12-01T11:43:15Z'
updated_date: '2026-12-01T12:44:57Z'
labels: []
dependencies: []
references:
  - /tmp/vaultwire-iphone-link-probe-plan.md
type: task
ordinal: 114000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
The temporary iPhone action probe is retired as part of OAB-71. The production exact-target action replaces it. Physical iPhone acceptance remains pending and does not block retiring the fixed-note probe.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 The fixed-note probe action and receipt behavior are removed from production code.
- [x] #2 Tests cover the production action and no longer require the fixed-note probe artifact.
- [x] #3 The existing OAuth callback, sync behavior, and plugin settings remain unchanged.
<!-- AC:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
Removed the temporary fixed-note action and artifact expectations. The production vaultwire/open action now supports validated exact-target opening after sync. Lifecycle and artifact tests pass. Physical iPhone acceptance remains pending. No release, publication, deployment, push, merge, pull request, or vault access occurred.
<!-- SECTION:FINAL_SUMMARY:END -->
