---
id: OAB-86
title: Store and show the client kind in the owner console
status: Done
assignee:
  - '@claude'
created_date: '2026-12-12T19:07:28Z'
updated_date: '2026-12-12T20:47:40Z'
labels: []
dependencies: []
priority: medium
type: feature
ordinal: 128000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
### Need

The owner console Kind column shows Unknown for every client. The Worker writes Unknown as a fixed string (apps/worker/src/transport/owner-pages/clients.ts:44, apps/worker/src/transport/owner.ts:625). The spec defines device, agent and app. OAB-85 already classifies each registration at consent.

### Contract

- Derive the kind at consent from the same classification as the derived name: every redirect is the plugin callback -> device; every redirect is loopback -> agent; a web brand or other remote https registration -> app; mixed or unclassified -> null (shown as Unknown).
- Store the kind in the client registry with the name, through a forward SQLite migration. Existing rows get null.
- Show the kind in the clients table and on the grants page with the existing kind styles.
- A re-consent updates the kind like the name.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 deriveClientName (or a sibling pure function) returns the kind with the name, and unit tests cover device, agent, app and unknown, including mixed redirects.
- [x] #2 A forward migration adds the kind to the registry, existing rows read as unknown, and the migration chain test passes.
- [x] #3 The consent POST stores the kind, and the clients table and grants page show it escaped, with Unknown for null.
- [x] #4 Spec and console docs describe the kind values and rules.
<!-- AC:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implementation (2026-12-12):
- Application: deriveClientKind(redirectUris) and deriveClientIdentity(signals) in apps/worker/src/application/client-names.ts. Each redirect is classed plugin / loopback / remote https / other; all plugin -> device, all loopback -> agent, all remote https (any web brand or other https host) -> app; no redirect, a mix, plain remote http, another custom scheme or an unparsable URI -> null. deriveClientName is unchanged.
- Protocol: ClientKindSchema (device|agent|app) and ClientKind; OwnerClientSchema.kind and BeginClientConsentRequestSchema.kind are nullable and required.
- Migration: the owner registry is hand DDL in infrastructure/sqlite/schema.ts (not Drizzle; schema-model and the drizzle chain only cover relational tables, so no drizzle migration and no schema.generated.ts change). SCHEMA_VERSION 9 -> 10. upgradeSchema9 runs ALTER TABLE client_generations ADD COLUMN kind TEXT CHECK (kind IN ('device','agent','app')) in the same transaction as the version bump; rows read NULL. Schema 6, 7, 8 chain through 9 to 10. SQLite appends the column text to the stored CREATE TABLE, so the upgraded catalog equals the fresh one (tested).
- Registry: beginClientConsent(owner, client, name, kind) inserts and updates name and kind together, so a re-consent replaces the kind (null clears it). The DO RPC validates kind with Zod before any write. listClients returns kind.
- Consent POST (oauth.ts) stores deriveClientIdentity name and kind.
- Pages: owner.ts maps kind ?? "Unknown" through escapeHtml for the clients Kind column and the grants page (existing kind-agent / kind-device classes).
- Spec: legacy clients table kept and marked unused; client_generations and the other owner registry tables documented; schema version 10; kind rules in the consent paragraph. docs/api/worker.md updated.

RED evidence: application-client-names.test.ts 17 failed (deriveClientKind/deriveClientIdentity not exported); f2 registry kind test and the two schema-9 upgrade tests failed before the migration; owner-pages Kind column test failed (<td>Unknown</td> hard-coded) and f2/owner.test.ts expected <td>device</td>; consent e2e with the kind argument reverted failed "expected null to be 'agent'".
Validation: bun run docs:check exit 0; bun run check exit 0 (worker 1025 + 139 + 210, protocol 349, plugin 951, tooling 111); apps/worker bun run preflight exit 0.
Risk: a Worker rollback below this version rejects a schema-10 store (Unsupported vault schema version), as for earlier schema bumps.

Review fixes (2026-12-12):
- clientKindLabel in transport/owner.ts is exported for a direct unit test (test/owner-client-kind.test.ts): each kind, null and undefined to Unknown, and HTML escaping. RED: 5 failed before the export; with escapeHtml removed, the escaping test failed.
- Spec: after schema 10 deploys, an older Worker rejects the store, so the only recovery is roll forward. Section 9.2: the kind is a display hint from registered redirects, never authority; any client can register the plugin callback.
- schema.ts: the SCHEMA_9 TSDoc says it is built from the live relational DDL and the next relational migration must freeze it. Not frozen now: RELATIONAL_SCHEMA_7 is also derived from the live list by excluding named prefixes, so a true freeze is a separate change.
- Validation: bun run docs:check exit 0; bun run check exit 0; apps/worker bun run preflight exit 0.

Production proof 2026-12-12 (worker 2.4.0): the console loaded after the schema 10 upgrade. A client registered before 2.4.0 showed Unknown as expected. After re-registration the owner confirmed the kinds in the console.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
The registry stores a client kind (device, agent, app, or null) derived at consent from the redirect URIs, and the clients and grants pages show it escaped, with Unknown for null. Schema 9 to 10 adds a nullable checked column, so existing rows read as Unknown and the deploy is roll-forward only. Shipped in PR #215, released as worker 2.4.0 (#216), and confirmed by the owner after re-registration.
<!-- SECTION:FINAL_SUMMARY:END -->
