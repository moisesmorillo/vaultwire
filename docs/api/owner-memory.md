# Owner memory administration

The owner administers memory on the Memory screens of the owner console, at `/owner/memory`. The console uses the routes `/owner/api/v1/memory*` below. The `/console` API applies the same actions for a bearer client. All exist only when `MEMORY_ENABLED` is `true`. Every response has `Cache-Control: no-store`. The Zod schemas in `packages/protocol/src/schemas/memory-owner.ts` define every action. The schemas in `packages/protocol/src/schemas/owner-api.ts` define the bodies of the browser API.

## Browser API

The routes sit behind Cloudflare Access and follow the rules of [Owner console](owner-console.md): JSON, the service origin, and one CSRF state from `POST /owner/api/v1/csrf` for each change. The page URLs `/owner/memory`, `/owner/memory/records` and `/owner/memory/import` serve the console document, which holds no stored text. With memory off, the page URLs and the routes give `404`.

`GET /owner/api/v1/memory` gives the facts of the Memory screen from one transaction:

| Field | Content | Controls of the screen |
| --- | --- | --- |
| `state.projects` | Up to 32 projects per vault, including suspended projects. At this limit, consent for a new project returns `400` with `project_limit`. State, live grants and aliases | Suspend or resume a project, withdraw an alias, delete a project without live grants. A link to the records of each project and of general memory |
| `state.grants` | Live memory grants with their last use | Turn capture or recall on or off, revoke the client |
| `state.budget`, `budget_source`, `issues.budget_use` | The semantic budget, its origin (`default` or `owner`) and its use | Save a budget |
| `imports` | The count of unexpired staged items by project. A project without items has no entry | A link to the import list of the project |
| `issues.issues` | The open issues. The server closes an issue when a later check or capture passes | None |
| `conflicts` | At most 64 open conflicts, newest first, with the path of the conflict note | Mark a conflict as resolved |
| `quarantine` | At most 64 live files under the quarantine folder, by path, and `more` | None |

`POST /owner/api/v1/memory/actions` applies one owner action. The body is `{ "action": { "action": <name>, ..., "expected_owner_revision": N }, "confirm_zero": false }`. The actions are those of the table in "Actions" below.

- An applied action answers `200` with the new `owner_revision`.
- A request from another origin gets `403`. A request without an Access assertion gets `401`. A missing browser cookie or CSRF header gets `400 invalid_form`. A used CSRF state gets `403 csrf_rejected`. None of them changes the memory state.
- A refused action answers with a code and a message: `400 invalid_action` or `invalid_budget` for a body that is not valid, `404` (`alias_gone`, `project_gone`, `grant_gone`, `conflict_gone`) for an absent target, `409 project_in_use`, and `412 stale_revision` when the owner revision changed. The console then reads the state again.
- `set_semantic_budget` needs both `daily_recalls` and `monthly_recalls` in `budget`. An absent value gets `400 invalid_budget`. It is never read as zero, because zero stops semantic recall.
- A budget that changes semantic recall from on to off needs `confirm_zero: true`. Without it the answer is `400 confirm_zero_required`.
- The console sends the owner revision that the owner read when a confirmation opened. It does not replace it with a newer revision.
- Promotion has no action, because the server answers `501` for it. Record deletion is on the record routes.

### Records

`GET /owner/api/v1/memory/records?scope=<project_id|general>` gives the current memory records of one scope, newest first. Four memory routes give memory text: this one, `POST /memory/records/preview`, `GET /memory/import` and `POST /memory/import/preview`. Each of them, and `GET /memory` with its vault paths, answers with `Cache-Control: no-store, no-transform`. They are not the only owner routes with note text: the Activity routes of the [Owner console](owner-console.md) give the paths of all vault changes and the text of one change.

- Each record has its condition, its learning, its kind, the time of its first capture and the client that wrote the live revision. A client without a name shows its client ID. The server does not store the host program of a client. The owner can name a client in `/owner/clients`.
- The list holds only records that recall can serve: the registry, the ledger and the live file name the same revision. `suppressed` is the number of suppressed records. Their issues are on `/owner/memory`.
- While a reconcile is open, `complete` is `false` and the console says that the list is not complete.
- The server does not count the recalls of one record, so the list has no count.
- All stored text is JSON data. The console writes it as text nodes, so a URL or Markdown in it makes no link and markup in it does not run.
- An unknown scope gets `404`. A request without an Access assertion gets `401`.

The owner selects memories on the records screen and deletes them in two steps:

| Route | Body | Effect |
| --- | --- | --- |
| `POST /owner/api/v1/memory/records/preview` | `scope`, `epoch`, 1 to 64 `items` | Gives the selected memories again, with their condition and learning text. It changes no record. The console shows them with the effects and one confirm button |
| `POST /owner/api/v1/memory/records/delete` | The same body | Deletes all selected memories or none. `200` with `{ "deleted": N }` |

- Each item is `{ "memory_id", "ledger_rev" }`, with the ledger revision that the list showed. A new revision of the note always changes the ledger revision.
- The deletion takes the path of an ordinary note delete in one transaction: the file tombstone, the `retired` ledger state, the removal from the registry and from the local vectors, and the open vector delete. If one step fails, nothing changes and the answer is `503`.
- Devices receive a normal `delete` feed row with the origin `owner-console`.
- The history keeps the old text under the retention rule of `docs/spec.md` section 12, so the owner can restore the note. A restored note does not return to recall, and an `inactive` issue names it.
- A capture of the same fact with the same words then answers `retired`. No operation reinstates a retired record.
- The deletion does not change the owner revision, because that revision does not cover records. The ledger row stays, so a project with deleted memories still answers `409` to `delete_project`.
- A refusal has a code and a message: `400 invalid_selection`, `409 project_suspended`, and `412 records_changed` when a memory changed or is already deleted. A repeated confirm gets this `412`. The console then reads the list again.
- The record routes do not use `csrf_rejected`. The order of the checks is: the selection (`400 invalid_selection`), then the records (`412 records_changed`), then the CSRF state (`403 form_used`), then the project state (`409 project_suspended`). So a repeated confirm says what is true for the memories.
- A used, unknown, expired or absent CSRF state, or an absent browser cookie, with memories that are still current, gets `403 form_used`. The message tells the owner to select the memories again. Nothing is deleted.
- A body larger than 16 KiB gets `400 invalid_form`.

### Import

The adapter stages one fact with `POST /memory/v1/import`. `GET /memory/v1/import` accepts no query and reads no body. Both methods need the bound adapter role and `memory:capture`.

The GET returns `200` with `{ "staged": N }` for all unexpired items in the grant's project across grants. It returns no facts and deletes no expired rows. Both methods advertise `import-count` in `Vaultwire-Memory-Features` and use the same refusals for disabled memory, missing credentials, scope, revocation and grant controls.

`GET /owner/api/v1/memory/import?project=<project_id>` lists up to 25 unexpired items, oldest first, and `more`, the number that wait. Each item has the kind, condition, learning, origin, agent hint, client ID and expiry time, as JSON data. Only the Access owner can use these routes. No bearer route publishes imports.

| Route | Body | Effect |
| --- | --- | --- |
| `POST /owner/api/v1/memory/import/preview` | `project`, `epoch`, 1 to 25 `items` | Gives the selected facts with the destination and the effect of each, and the `binding` of the selection. It changes no item or note |
| `POST /owner/api/v1/memory/import/publish` | The same body, `binding`, and `confirm_general: true` for general memory | Applies all choices in one transaction. `200` with counts only |

- Each item is `{ "id", "destination" }`. The console offers one destination control for each item, which defaults to the hint. The choices are `project`, `general` and `discard`.
- The preview binds the choices with lowercase hex SHA-256 of UTF-8 JSON `[epoch,project,[id,destination,fingerprint],...]` in item ID order. Confirmation checks the stored rows again. General memory needs its own approval.
- Publication uses the capture writer with feed origin `owner-console`. A current match counts as duplicate. A past match counts as retired. Neither writes a note. All confirmed rows leave staging, including discards.
- The result counts `published_project`, `published_general`, `duplicate`, `retired` and `discarded`. It contains no item text.
- An invalid selection, a preview with a `binding`, a publication without one, and missing general approval get `400 import_invalid`. Another origin gets `403`. An unknown project gets `404` and a suspended project gets `409 import_suspended`, also on the list read.
- The import routes do not use `csrf_rejected`. A used, unknown or expired CSRF state gets `403 import_form_used`. An absent state header or browser cookie gets `400 invalid_form`. A publication with a used state and a binding that no longer matches gets `412 import_changed` first.
- The preview returns the condition and learning text of each selected item. The list and the preview give `expires_at` in Unix milliseconds.
- A changed epoch or binding, expiry or a missing item gets `412 import_changed`, including a repeated confirmation after success. A capture limit gets `507 import_capacity` with the limit name. A storage failure gets `503`. No refusal changes staging or memory.

## Console credential

The owner console is the OAuth protected resource `<SERVICE_ORIGIN>/console`, with one scope, `owner:memory`. Its metadata is at `/.well-known/oauth-protected-resource/console`.

- The client starts a separate PKCE authorization with `resource=<SERVICE_ORIGIN>/console` and `scope=owner:memory`. The consent page is behind Cloudflare Access, like every consent page.
- The Worker refuses the request with `400` unless the request redirect and every registered redirect of the client are the plugin callback. Any client can register that callback, so this check is not authority by itself. Cloudflare Access, the owner approval and PKCE stay the authority.
- Only a request for the `/console` resource gets the owner consent page. A request for another resource (`<SERVICE_ORIGIN>`, `/mcp` or `/memory`) that also asks for `owner:memory`, for example from a client that asks for every advertised scope, is not refused. Its consent page and its grant leave `owner:memory` out.
- The access token lives 900 seconds. The grant has no refresh token. After expiry, the owner approves again.
- Each client keeps at most one owner grant. A new approval makes the new grant the current owner grant, and the console refuses every older token with `401`. In the same transaction, the Worker removes the grant record of the previous owner grant, so repeated approvals do not fill the OAuth grant limit. A previous record that waits for provider cleanup stays until that cleanup ends.
- The console accepts a token only while the Vault holds no revocation for its grant. When the owner revokes the plugin client, the owner token stops at once. It does not wait for the provider KV cleanup.
- The consent does not change the client generation, name or kind. The device vault grant of the same plugin client stays valid, and the device keeps its name.
- The owner token fails with `401` on `/v1`, `/mcp` and `/memory`. A vault or memory token fails with `401` on `/console`.
- The routes live under `/console/`, not `/owner/`. Cloudflare Access protects `/owner/*` and would answer a bearer request with a login.

## Owner revision

One integer, the owner revision, covers the owner-visible memory state: projects, aliases, live memory grants, grant kill switches and the semantic budget. Every change of that state adds 1 to it in the same transaction as the change. This includes the console actions, the forms of the Access-protected page `/owner/memory`, each accepted memory enrollment (a new project or an alias that is active again), and the first token exchange of each memory grant. A client revoke or remove in `/owner/clients` adds 1 only when the client holds a memory grant or an owner grant. A token refresh and a handshake do not change the revision, so `last_used_at` can change without it. A resolved conflict adds 1. A new conflict from a capture does not. Every action names the revision that the owner observed. A different current revision returns `412 stale_revision` with the current revision and changes nothing. The client then reads the state again.

## Routes

### `GET /console/v1/memory`

Returns the owner state:

| Field | Meaning |
| --- | --- |
| `owner_revision` | Current owner revision. `0` before the first owner change |
| `projects` | Projects with their aliases and their count of live grants |
| `grants` | Live memory grants, newest first, at most 256: grant and client IDs, stored client name, role, project, creation and last handshake times, `capture_enabled`, `recall_enabled` |
| `budget` | `daily_recalls` and `monthly_recalls`. The default is 1,000 and 25,000 until the owner sets a number. `0` means no semantic work |

### `GET /console/v1/memory/issues`

Returns the open memory issues and the semantic budget use. The owner state does not hold them, so a client that reads only `GET /console/v1/memory` keeps working.

| Field | Meaning |
| --- | --- |
| `issues` | Open issues, newest first, at most 513 (512 open issues and one `issue_overflow` marker). Each has `kind`, `scope` (a project ID, `general` or `null`), `subject` and `first_seen` (opening time in Unix milliseconds) |
| `budget_use` | `today_recalls` and `month_recalls`: semantic recalls reserved in the current UTC day and month. `recovery_reserve`: recalls of the monthly value that stay back for the recovery sweep (10 %). The schema also allows `null`, which this server no longer sends |

The Memory screen lists quarantine files under `Agents/Memory/quarantine/`. The `pilot_files` limit counts live files under `Agents/Memory/` except those under `Agents/Memory/_pilot/`.

A `capacity` issue has the subject `<project_id>:<limit>`. The limits are `database`, `vault_files`, `pilot_files`, `active_entries`, `archive`, `conflicts` and `reconcile`. The server opens it when it refuses a capture at that limit, and resolves it after a capture that passes the same limit. A `429 conflict_capacity` refusal opens `<project_id>:conflicts`. Only a later `replaced` write of that project resolves the issue. A repeat of an open issue changes nothing, so the server keeps no repeat count.

An issue is a server observation, not an owner change. Opening or resolving an issue does not change the owner revision.

### `POST /console/v1/memory/actions`

Body: one action with `expected_owner_revision`.

| `action` | Fields | Effect |
| --- | --- | --- |
| `withdraw_alias` | `remote_key` | Withdraw one active alias. Grants pinned to it stop |
| `set_project_state` | `project_id`, `state` | Suspend or resume one project |
| `delete_project` | `project_id` | Delete a project that holds no live grant, no memory record and no open conflict. Its resolved conflict records go too. `409 in_use` otherwise. The kill switches of its deleted grants go too |
| `revoke_client` | `grant_id` | Revoke the whole OAuth client that holds the live memory grant, as `/owner/clients` does. Every grant of that client stops, its vault grants included. The Vault revocation and the new owner revision commit in one transaction. Provider cleanup runs after it. A cleanup failure does not change the result: the grants keep their pending cleanup, and `/owner/clients` can run it again |
| `set_grant_controls` | `grant_id`, `capture_enabled`, `recall_enabled` | Set the kill switches of one live grant |
| `set_semantic_budget` | `budget` | Set the daily and monthly recall budget, each from 0 through 1,000,000. The daily value cannot exceed the monthly value |
| `resolve_conflict` | `conflict_id` | Close the record of one open conflict. Its slot of the 32 per project is free again. No note changes: both versions stay in the vault |

Results: `200 {owner_revision}` with the new revision, `412 stale_revision`, `404 not_found`, `409 in_use`, `400 invalid_request`, `503 unavailable`. Every result other than `200` leaves the owner revision and the state as they were.

When the owner removes a client in `/owner/clients`, the Worker also deletes the kill switches and the owner grant record of its grants in the same transaction.

Semantic recall and indexing enforce the budget (see `docs/api/memory-recall.md`). A zero value turns semantic recall and indexing off. Vector deletes still run.

### Record deletion and promotion

`POST /console/v1/memory/records/deletions/preview`, `/console/v1/memory/records/deletions`, `/console/v1/memory/records/promotions/preview` and `/console/v1/memory/records/promotions` return `501 not_implemented`. Their deletion is a verified erasure with a receipt per destination, and the server does not implement it. The deletion on the record pages is different: it retires current records and keeps the history. The protocol already defines the contracts:

- A selection names one project and all its records, one kind, or at most 64 records, each at its observed `ledger_rev`.
- A deletion preview lists every record and counts notes, revisions, vector outbox rows, receipts, conflicts and archive rows. It carries a SHA-256 `preview_hash` and the epoch.
- A deletion request names the preview hash, the epoch and every observed `ledger_rev`. The server deletes nothing if any of them changed.
- A deletion receipt gives the erasure state per destination: `verified`, `pending` (for example a vector delete without confirmation), `retained_until` a UTC date (for example the history floor), or `unverified`. Device copies are never `verified`.
- A promotion copies chosen project records to general before a project offboarding. The owner reviews the proposed general text. The server creates independent general notes and keeps the project notes.
