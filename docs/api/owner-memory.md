# Owner memory console API

The owner Memory panel of the Obsidian plugin uses these routes. They exist only when `MEMORY_ENABLED` is `true`. Every response has `Cache-Control: no-store`. The Zod schemas in `packages/protocol/src/schemas/memory-owner.ts` define every body.

## Credential

The owner console is the OAuth protected resource `<SERVICE_ORIGIN>/console`, with one scope, `owner:memory`. Its metadata is at `/.well-known/oauth-protected-resource/console`.

- The plugin starts a separate PKCE authorization with `resource=<SERVICE_ORIGIN>/console` and `scope=owner:memory`. The consent page is behind Cloudflare Access, like every consent page.
- The Worker refuses the request with `400` unless the request redirect and every registered redirect of the client are the plugin callback. Any client can register that callback, so this check is not authority by itself. Cloudflare Access, the owner approval and PKCE stay the authority.
- The access token lives 900 seconds. The grant has no refresh token. After expiry, the owner approves again. The plugin keeps the token in memory only.
- Each client keeps at most one owner grant. A new approval removes the grant record of the previous owner grant in the same transaction. The console then refuses the older token with `401`. So repeated approvals do not fill the OAuth grant limit.
- The consent does not change the client generation. The device vault grant of the same plugin client stays valid.
- The owner token fails with `401` on `/v1`, `/mcp` and `/memory`. A vault or memory token fails with `401` on `/console`.
- The routes live under `/console/`, not `/owner/`. Cloudflare Access protects `/owner/*` and would answer a bearer request with a login.

## Owner revision

One integer, the owner revision, covers the owner-controlled memory authority: projects, aliases, grant kill switches and the semantic budget. Every owner change adds 1 to it in the same transaction as the change. This includes the forms of the Access-protected page `/owner/memory`. Every console action names the revision that the owner observed. A different current revision returns `412 stale_revision` with the current revision and changes nothing. The panel then reads the state again.

## Routes

### `GET /console/v1/memory`

Returns the owner state:

| Field | Meaning |
| --- | --- |
| `owner_revision` | Current owner revision. `0` before the first owner change |
| `projects` | Projects with their aliases and their count of live grants |
| `grants` | Live memory grants, newest first, at most 256: grant and client IDs, stored client name, role, project, creation and last handshake times, `capture_enabled`, `recall_enabled` |
| `budget` | `daily_recalls` and `monthly_recalls`. Both are `0` until the owner sets a number. `0` means no semantic work |

### `POST /console/v1/memory/actions`

Body: one action with `expected_owner_revision`.

| `action` | Fields | Effect |
| --- | --- | --- |
| `withdraw_alias` | `remote_key` | Withdraw one active alias. Grants pinned to it stop |
| `set_project_state` | `project_id`, `state` | Suspend or resume one project |
| `delete_project` | `project_id` | Delete a project that holds no live grant and no memory record. `409 in_use` otherwise |
| `revoke_grant` | `grant_id` | Revoke the OAuth client that holds the live memory grant, as `/owner/clients` does: Vault revocation first, then provider cleanup. Every grant of that client stops |
| `set_grant_controls` | `grant_id`, `capture_enabled`, `recall_enabled` | Set the kill switches of one live grant |
| `set_semantic_budget` | `budget` | Set the daily and monthly recall budget, each from 0 through 1,000,000. The daily value cannot exceed the monthly value |

Results: `200 {owner_revision}` with the new revision, `412 stale_revision`, `404 not_found`, `409 in_use`, `400 invalid_request`, `503 unavailable`.

The budget is stored and shown only. Semantic recall and indexing enforce it when they exist.

### Record deletion and promotion

`POST /console/v1/memory/records/deletions/preview`, `/console/v1/memory/records/deletions`, `/console/v1/memory/records/promotions/preview` and `/console/v1/memory/records/promotions` return `501 not_implemented` until memory record writers exist. The protocol already defines their contracts:

- A selection names one project and all its records, one kind, or at most 64 records, each at its observed `ledger_rev`.
- A deletion preview lists every record and counts notes, revisions, vector outbox rows, receipts, conflicts and archive rows. It carries a SHA-256 `preview_hash` and the epoch.
- A deletion request names the preview hash, the epoch and every observed `ledger_rev`. The server deletes nothing if any of them changed.
- A deletion receipt gives the erasure state per destination: `verified`, `pending` (for example a vector delete without confirmation), `retained_until` a UTC date (for example the history floor), or `unverified`. Device copies are never `verified`.
- A promotion copies chosen project records to general before a project offboarding. The owner reviews the proposed general text. The server creates independent general notes and keeps the project notes.
