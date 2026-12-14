# Owner memory console API

The owner Memory panel of the Obsidian plugin uses these routes. They exist only when `MEMORY_ENABLED` is `true`. Every response has `Cache-Control: no-store`. The Zod schemas in `packages/protocol/src/schemas/memory-owner.ts` define every body.

## Credential

The owner console is the OAuth protected resource `<SERVICE_ORIGIN>/console`, with one scope, `owner:memory`. Its metadata is at `/.well-known/oauth-protected-resource/console`.

- The plugin starts a separate PKCE authorization with `resource=<SERVICE_ORIGIN>/console` and `scope=owner:memory`. The consent page is behind Cloudflare Access, like every consent page.
- The Worker refuses the request with `400` unless the request redirect and every registered redirect of the client are the plugin callback. Any client can register that callback, so this check is not authority by itself. Cloudflare Access, the owner approval and PKCE stay the authority.
- Only a request for the `/console` resource gets the owner consent page. A request for another resource (`<SERVICE_ORIGIN>`, `/mcp` or `/memory`) that also asks for `owner:memory`, for example from a client that asks for every advertised scope, is not refused. Its consent page and its grant leave `owner:memory` out.
- The access token lives 900 seconds. The grant has no refresh token. After expiry, the owner approves again. The plugin keeps the token in memory only.
- Each client keeps at most one owner grant. A new approval makes the new grant the current owner grant, and the console refuses every older token with `401`. In the same transaction, the Worker removes the grant record of the previous owner grant, so repeated approvals do not fill the OAuth grant limit. A previous record that waits for provider cleanup stays until that cleanup ends.
- The console accepts a token only while the Vault holds no revocation for its grant. When the owner revokes the plugin client, the owner token stops at once. It does not wait for the provider KV cleanup.
- The consent does not change the client generation, name or kind. The device vault grant of the same plugin client stays valid, and the device keeps its name.
- The owner token fails with `401` on `/v1`, `/mcp` and `/memory`. A vault or memory token fails with `401` on `/console`.
- The routes live under `/console/`, not `/owner/`. Cloudflare Access protects `/owner/*` and would answer a bearer request with a login.

## Plugin client

The Obsidian plugin opens the owner Memory view from the command "Open memory panel" or from the settings tab.

- The view needs a connected device. The owner consent uses the client ID of the device credential. It registers no new client.
- Device enrollment and the owner consent use the same callback URI. The plugin sends a callback to the owner session only when its `state` equals the state of the pending owner consent. The plugin keeps the states of its recent owner consents in memory, at most 8, each until its consent expires. A late callback with one of these states (a replaced approval, a closed view, another server URL) gets an owner notice and never reaches the device session. After an owner callback completes, the plugin drops a duplicate of it without a notice. Every other callback goes to the device session, so a pending owner consent never blocks device enrollment.
- The plugin keeps the owner token in memory only. It never writes the token to plugin data, local storage or the device credential store. The plugin uses at most 900 seconds of token life, even when `expires_in` is larger. A timer drops the token at expiry, and the view asks for approval again. Closing the last memory view, a server URL change, a plugin unload or a `401` also drops the token. After a server URL change, the view says that the server changed.
- Each action sends the owner revision of the last state that the view showed. A `412 stale_revision` reloads the state, and the owner acts again. The view never retries an action by itself. It runs one owner call at a time, and a late state read never replaces a newer one.
- The view reads `GET /console/v1/memory/issues` after each state read. Its Issues section gives one plain sentence per open issue and the semantic use line ("not counted yet" while `budget_use` is `null`). A failed issue read keeps the state and shows a note. A `401` on the issue read drops the state and asks for approval again. A Reload button reads the state and the issues again. It does nothing while another owner call or a confirmation runs.
- An action result `404 not_found` names the target that is gone: the alias, the project or the grant. A `400 invalid_request` for the budget names the budget values.
- Destructive actions open a confirmation that names the target. The `revoke_client` confirmation says that every grant of the client stops, its vault grants included.

## Owner revision

One integer, the owner revision, covers the owner-visible memory state: projects, aliases, live memory grants, grant kill switches and the semantic budget. Every change of that state adds 1 to it in the same transaction as the change. This includes the console actions, the forms of the Access-protected page `/owner/memory`, each accepted memory enrollment (a new project or an alias that is active again), and the first token exchange of each memory grant. A client revoke or remove in `/owner/clients` adds 1 only when the client holds a memory grant or an owner grant. A token refresh and a handshake do not change the revision, so `last_used_at` can change without it. Every console action names the revision that the owner observed. A different current revision returns `412 stale_revision` with the current revision and changes nothing. The panel then reads the state again.

## Routes

### `GET /console/v1/memory`

Returns the owner state:

| Field | Meaning |
| --- | --- |
| `owner_revision` | Current owner revision. `0` before the first owner change |
| `projects` | Projects with their aliases and their count of live grants |
| `grants` | Live memory grants, newest first, at most 256: grant and client IDs, stored client name, role, project, creation and last handshake times, `capture_enabled`, `recall_enabled` |
| `budget` | `daily_recalls` and `monthly_recalls`. Both are `0` until the owner sets a number. `0` means no semantic work |

### `GET /console/v1/memory/issues`

Returns the open memory issues and the semantic budget use. The owner state does not hold them, so a plugin that reads only `GET /console/v1/memory` keeps working.

| Field | Meaning |
| --- | --- |
| `issues` | Open issues, newest first, at most 513 (512 open issues and one `issue_overflow` marker). Each has `kind`, `scope` (a project ID, `general` or `null`), `subject` and `first_seen` (opening time in Unix milliseconds) |
| `budget_use` | `today_recalls` and `month_recalls`: semantic recalls reserved in the current UTC day and month. `recovery_reserve`: recalls of the monthly value that stay back for the recovery sweep (10 %). The schema also allows `null`, which this server no longer sends |

A `capacity` issue has the subject `<project_id>:<limit>`. The limits are `database`, `vault_files`, `pilot_files`, `active_entries`, `archive`, `conflicts` and `reconcile`. The server opens it when it refuses a capture at that limit, and resolves it after a capture that passes the same limit. A `429 conflict_capacity` refusal opens `<project_id>:conflicts`. Only a later `replaced` write of that project resolves it. A repeat of an open issue changes nothing, so the server keeps no repeat count.

An issue is a server observation, not an owner change. Opening or resolving an issue does not change the owner revision.

### `POST /console/v1/memory/actions`

Body: one action with `expected_owner_revision`.

| `action` | Fields | Effect |
| --- | --- | --- |
| `withdraw_alias` | `remote_key` | Withdraw one active alias. Grants pinned to it stop |
| `set_project_state` | `project_id`, `state` | Suspend or resume one project |
| `delete_project` | `project_id` | Delete a project that holds no live grant and no memory record. `409 in_use` otherwise. The kill switches of its deleted grants go too |
| `revoke_client` | `grant_id` | Revoke the whole OAuth client that holds the live memory grant, as `/owner/clients` does. Every grant of that client stops, its vault grants included. The Vault revocation and the new owner revision commit in one transaction. Provider cleanup runs after it. A cleanup failure does not change the result: the grants keep their pending cleanup, and `/owner/clients` can run it again |
| `set_grant_controls` | `grant_id`, `capture_enabled`, `recall_enabled` | Set the kill switches of one live grant |
| `set_semantic_budget` | `budget` | Set the daily and monthly recall budget, each from 0 through 1,000,000. The daily value cannot exceed the monthly value |

Results: `200 {owner_revision}` with the new revision, `412 stale_revision`, `404 not_found`, `409 in_use`, `400 invalid_request`, `503 unavailable`. Every result other than `200` leaves the owner revision and the state as they were.

When the owner removes a client in `/owner/clients`, the Worker also deletes the kill switches and the owner grant record of its grants in the same transaction.

Semantic recall and indexing enforce the budget (see `docs/api/memory-recall.md`). A zero value turns semantic recall and indexing off. Vector deletes still run.

### Record deletion and promotion

`POST /console/v1/memory/records/deletions/preview`, `/console/v1/memory/records/deletions`, `/console/v1/memory/records/promotions/preview` and `/console/v1/memory/records/promotions` return `501 not_implemented` until memory record writers exist. The protocol already defines their contracts:

- A selection names one project and all its records, one kind, or at most 64 records, each at its observed `ledger_rev`.
- A deletion preview lists every record and counts notes, revisions, vector outbox rows, receipts, conflicts and archive rows. It carries a SHA-256 `preview_hash` and the epoch.
- A deletion request names the preview hash, the epoch and every observed `ledger_rev`. The server deletes nothing if any of them changed.
- A deletion receipt gives the erasure state per destination: `verified`, `pending` (for example a vector delete without confirmation), `retained_until` a UTC date (for example the history floor), or `unverified`. Device copies are never `verified`.
- A promotion copies chosen project records to general before a project offboarding. The owner reviews the proposed general text. The server creates independent general notes and keeps the project notes.
