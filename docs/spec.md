# Vaultwire — Specification v1.3

Self-hosted vault sync and storage, with MCP tools for AI agents.

**Status:** design specification, approved for planning once the owner reviews it. It is the single current contract. Earlier documents (PRD, Rewrite Brief, Contraste de análisis §1–§11) are history; where they differ from this document, this document wins.

**Date:** 2026-10-11 (v1.3, frozen for implementation after the fourth cross-review; further findings become Backlog.md tasks against code, not spec rounds). **Authors:** Claude (Fable 5.1) with cross-review by a second agent (Amp). **Owner:** Moisés Morillo.

**How to read:** sections 1–3 say what and why. Sections 4–12 are contracts. Section 13 lists acceptance cases that every phase must pass. Sections 14–16 define delivery, repository process and deferred work. Numbers are design limits to be confirmed by measurement where marked *measure*.

---

## 1. Purpose

One Obsidian vault, usable offline on Mac, iPad and iPhone, synchronized through a private service on Cloudflare that is also reachable by authorized AI clients over MCP. The service replaces iCloud Drive as the vault's sync provider and lets agents read and write the vault from anywhere without the Mac being on.

### 1.1 Goals (v1)

1. Bidirectional sync of the vault across enrolled Obsidian installations with no designated writer.
2. MCP access for authorized agents (ChatGPT first; Claude and Claude Code use the same server) to list, read, search, create, update, append, delete and restore notes, with changes arriving in Obsidian automatically.
3. No silent data loss: exact-revision conditional writes, recoverable history, visible conflicts. iCloud Drive keeps an independent copy of the live vault until cutover (§11).
4. Cost target: Workers Paid base ($5/month); everything else inside included allowances at the measured vault size.

### 1.2 Non-goals (v1)

End-to-end encryption; sync while iOS/iPadOS suspends Obsidian; automatic text merge; multi-user collaboration or per-folder permissions; NAS or any second storage backend; sync of `.obsidian/` settings categories; semantic/embedding search; WebSocket push; Windows/Linux support; automatic blob garbage collection. Each appears in §16 with a reopening trigger.

## 2. Fixed owner decisions

| Decision | Value |
| --- | --- |
| Product | Vaultwire |
| Tagline | Self-hosted vault sync and storage, with MCP tools for AI agents |
| Worker script | `vaultwire` |
| Service hostname | `vaultwire.mmorillo.dev` |
| R2 buckets | `vaultwire-blobs` and `vaultwire-backups` |
| OAuth KV namespace | `vaultwire-oauth` |
| Deploy token | `vaultwire-github-deploy` |
| Current sync | iCloud Drive; vault at `iCloud~md~obsidian/Documents/Vault` |
| Scope of v1 | Both agent access and iCloud replacement |
| First MCP client | ChatGPT; OAuth is generic (2.1 + PKCE + discovery + DCR), nothing client-specific |
| Permissions | Per client: `vault:read`, `vault:write`, `vault:delete` over the whole vault. No path ACLs |
| Plan | Workers Paid accepted |
| Legacy | Repo and git history restarted from scratch; worker `obsidian-bridge.mmorillo.dev`, bucket `obsidian-ai-bridge` and KV wiped; nothing migrated |
| Conflict policy | **Option B**: the confirmed remote operation stands; pending local content is preserved as a conflict copy at a new path; nothing is resurrected automatically |
| Backup destination | Packed current-file snapshots every 3 hours in the dedicated `vaultwire-backups` R2 bucket. Infra deletes `backups/` objects after 15 days (§11) |
| Phase F4 | Kept: real vault on the Mac with iCloud still active, plugin only on the Mac, max two weeks, in *coexistence mode* (§7.10) |
| Tracking | Vaultwire task notes in the owner's vault since 2026-12-12 (Backlog.md before that, kept in the `backlog-archive` tag); deferred items carry the label `deferred`; no milestones, no separate roadmap |
| Agent instructions | One `AGENTS.md` at the repo root; no `CLAUDE.md`, Claude Code reads `AGENTS.md` natively |
| Agent memory convention | Default folder `Agents/`, daily log `Agents/Log/YYYY-MM-DD.md` (owner may change) |

## 3. Measured baseline (2026-10-10)

| Metric | Value |
| --- | --- |
| Markdown notes | 42 |
| Text bytes | ~288 KB (~75k tokens) |
| Attachments | 1 SVG, ~8 KB |
| Largest note | 56 KB |
| `.obsidian/` | 8.3 MB (installed plugins; out of scope) |

Design assumption: small and growing. Limits in §12 allow roughly two orders of magnitude of growth (10,000 files, 9 GB) without redesign; beyond that is a deliberate v2 question, not a v1 promise.

## 4. Architecture

```
Mac / iPad / iPhone                     ChatGPT / claude.ai / Claude Code
  Obsidian + plugin                              MCP client (OAuth)
        │ HTTPS, Bearer token                           │ Streamable HTTP, Bearer token
        └─────────────────────┬─────────────────────────┘
                              ▼
                 Cloudflare Worker (Hono, TypeScript)
     ┌─ /v1/*            sync + REST API (plugin and any authorized app)
     ├─ /mcp             MCP server (same operations, same authorization)
     ├─ /authorize /token /register   OAuth 2.1 (workers-oauth-provider, grants in KV)
     ├─ /owner/*         owner console (behind Cloudflare Access; /owner redirects to /owner/)
     └─ (a scheduled trigger starts a packed baseline every 3 hours; the owner console can also start one; Vault alarms resume work, §11)
                              ▼
            Durable Object "Vault" (SQLite) — sole authority
            files, revisions, changes, FTS, receipts, clients, revocations
                              ▼
                      R2 (private bucket)
            blobs/<sha256> (binaries, text > 1 MB)
```

### 4.1 Responsibilities

- **Durable Object (DO)**: one instance per vault. Owns path identity, revisions, tombstones, change feed, full-text index, idempotency receipts, client registry and revocation. Every mutation is one SQLite transaction. Every read of authoritative state goes through it.
- **R2**: immutable content-addressed bytes for binaries and oversized text. Never an authority for existence. Nothing in R2 is interpreted without a reference in the DO.
- **Worker**: transport, token validation, request shaping, MCP protocol, OAuth endpoints, cron. Holds no state of its own.
- **KV**: OAuth grants and tokens, managed by `@cloudflare/workers-oauth-provider`. Not used for authorization decisions that must be immediate (§9.5).
- **Plugin**: local change detection, conditional publish, conditional apply, durable per-device state, conflict copies, status UI, enrollment.

### 4.2 Trust boundaries

- Clients never receive R2 credentials; all bytes flow through the Worker.
- The Worker and the Cloudflare account operator can read plaintext. No E2E encryption is claimed.
- Note content is untrusted data: nothing in a note grants permissions, selects tools or changes synchronizer behavior.
- Logs never contain note bodies, tokens, authorization headers or OAuth codes. Paths may be logged at `debug` level only, off by default.

### 4.3 HTTPS note bridge

`GET /open` serves a static page for a browser handoff to a validated vault-relative note. `HEAD /open` returns the same headers without a body. Other methods fall through to the existing Worker routing. The page reads one `file` value from the browser fragment, validates the path, and decodes it once. The fragment stays in the browser and never reaches a Worker request. Invalid, duplicate, unknown, malformed, or ambiguous targets produce no Obsidian action. A valid fragment change updates the manual target, cancels pending old navigation, and schedules at most one automatic handoff per target. An invalid change clears the target and disables both controls.

`PLUGIN_ACTION_ENABLED` is `true` in the Worker rollout. The page tries `obsidian://vaultwire/open?file=` once after load, while the user-selected manual link retains native `obsidian://open?file=` as fallback. The copy control exposes the active automatic action. The page does not read vault data, store the path, send telemetry, or claim that Obsidian opened the note. The active content security policy is `default-src 'none'; script-src 'sha256-AHxh76dzAlPJXlRDXYChtmUObXLOzJMdsBtqfXn790o='; style-src 'sha256-<stylesheet hash>'; img-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. The script hash is a constant in the page source, so a change to the script fails the page test until a person updates the hash. The stylesheet is the shared sheet of the `@vaultwire/ui` design system. The Worker calculates the stylesheet hash from the exact inline bytes, because the sheet changes when the design system changes. The script and stylesheet hashes must match the exact inline bytes. Recalculate the script hash when the flag changes. To roll back the bridge, set the flag to `false` and set script hash `sha256-kxm0MgARmo/EPELd9Tn2SgrVzAFA4aqJhT9OtASZlGY=`. The response also has `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, and `X-Robots-Tag: noindex, nofollow, noarchive`. The page has English and Spanish texts and the six themes, as the static pages rule in section 9 gives. With an invalid link the page hides the Open in Obsidian link, because a disabled link is hard to read, and the status text says what is wrong. A stylesheet rule on `aria-disabled` hides it, so the script does not change. The script has no text of a language. It reads each status text from a `data-*` attribute of the status element, so one script and one hash serve both languages. This policy blocks unapproved scripts, styles, images, network connections, forms, base URLs, and framing. MCP note tools can return links to this page. The link keeps its target in the browser fragment, so the path never enters a Worker request.

## 5. Data model

### 5.1 Identity

- **Vault epoch** (`epoch`): a **random 128-bit generation id** (32 hex chars) assigned when a vault is created and again by every service-vault restore (§11.4). A local packed-baseline restore does not change the service epoch. It is never derived from a previous epoch, so two service restores of the same backup never share ETags. Every ETag and every feed cursor carries it. A mismatch means "re-hydrate".
- **Path**: Unicode NFC, forward slashes, no leading slash, no `.`/`..` segments, no control characters, ≤ 512 bytes, ≤ 32 segments. `path_key = toLowerCase(NFC(path))` using JavaScript Unicode case mapping. **Uniqueness is on `path_key` among non-deleted rows**, because APFS on macOS/iOS is case-insensitive by default. A rename that changes only case keeps the same `path_key` and is allowed.
- **Revision** (`rev`, integer): per-path, strictly increasing for the lifetime of the vault, **never reset** across delete/recreate. A recreated path continues from its tombstone's rev. A rename assigns the destination `to_rev = max(last rev ever recorded for to, 0) + 1`; it never inherits the source's numbering, so `(path, rev)` stays unique in `revisions`. The source gets a tombstone `from_rev = from.rev + 1`.
- **ETag**: `"<epoch>.<rev>"` (quoted string). `If-Match` and `If-None-Match` use it. **Every client-facing surface (REST, MCP, feed, manifest) exchanges ETags, never bare `rev`**, so an operation formed before a restore is rejected by epoch everywhere.
- **Change sequence** (`seq`): vault-global, strictly increasing, the feed cursor.
- **Content hash**: `sha256` hex of raw bytes.

### 5.2 SQLite schema (DO)

```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);   -- epoch, head_seq, created_at, capacity counters, owner_preferences_v1, owner_preferences_revision_v1

CREATE TABLE files (
  path        TEXT PRIMARY KEY,          -- NFC
  path_key    TEXT NOT NULL,             -- lowercase NFC
  rev         INTEGER NOT NULL,
  seq         INTEGER NOT NULL,          -- seq of the change that produced this row
  hash        TEXT NOT NULL,             -- sha256 of content ("" for tombstone)
  size        INTEGER NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('text','blob')),
  content     TEXT,                      -- kind='text' only, ≤ 1 MB
  blob_hash   TEXT,                      -- kind='blob' only → R2 key blobs/<hash>
  renamed_to  TEXT,                      -- immediate rename destination on a source tombstone only
  deleted     INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL,          -- unix ms
  origin      TEXT NOT NULL              -- client id
);
CREATE UNIQUE INDEX files_live_key ON files(path_key) WHERE deleted = 0;
CREATE INDEX files_key ON files(path_key);

CREATE TABLE revisions (                 -- retained history (§12 retention)
  path TEXT NOT NULL, rev INTEGER NOT NULL,
  hash TEXT NOT NULL, size INTEGER NOT NULL, kind TEXT NOT NULL,
  content TEXT, blob_hash TEXT, deleted INTEGER NOT NULL,
  origin TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY (path, rev)
);

CREATE TABLE changes (                   -- feed
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  op TEXT NOT NULL CHECK (op IN ('put','delete','rename')),
  path TEXT NOT NULL, rev INTEGER NOT NULL,
  hash TEXT NOT NULL,                     -- content hash after the change ("" for tombstone)
  from_path TEXT, from_rev INTEGER,      -- rename only: tombstone written at from_path
  origin TEXT NOT NULL, at INTEGER NOT NULL
);

CREATE VIRTUAL TABLE files_fts USING fts5(
  path UNINDEXED, content,
  tokenize = 'trigram case_sensitive 0 remove_diacritics 1'
);                                        -- maintained manually inside the same transaction (§10)

CREATE TABLE receipts (                   -- idempotency (§6.4)
  client_id TEXT NOT NULL,
  key TEXT NOT NULL,                      -- UUIDv7 (plugin) or opaque 8–128 chars (agents)
  fingerprint TEXT NOT NULL,              -- sha256(epoch|client|op|path|precondition|payload_hash)
  status INTEGER NOT NULL, body TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (client_id, key)
);
CREATE TABLE export_pins (export_id TEXT NOT NULL, path TEXT NOT NULL, rev INTEGER NOT NULL, PRIMARY KEY (export_id, path, rev));  -- §11.1

CREATE TABLE clients (                    -- legacy table from the first schema; no code reads or writes it
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('device','agent','app')),
  created_at INTEGER NOT NULL, last_seen_at INTEGER
);

CREATE TABLE client_generations (          -- owner client registry (§9), one row per OAuth client
  client_id TEXT PRIMARY KEY NOT NULL, owner_subject TEXT NOT NULL,
  generation INTEGER NOT NULL,            -- revocation fence, +1 per revoke
  name TEXT NOT NULL,                     -- derived at consent, owner can rename
  created_at INTEGER NOT NULL, last_seen_at INTEGER,
  kind TEXT CHECK (kind IN ('device','agent','app'))   -- version 10; NULL = Unknown
);
CREATE TABLE client_consents (consent_id TEXT PRIMARY KEY NOT NULL, client_id TEXT NOT NULL, owner_subject TEXT NOT NULL, generation INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE client_grants (client_id TEXT NOT NULL, grant_id TEXT NOT NULL UNIQUE, owner_subject TEXT NOT NULL, generation INTEGER NOT NULL, consent_id TEXT NOT NULL, created_at INTEGER NOT NULL, cleanup_pending INTEGER NOT NULL, PRIMARY KEY(client_id, grant_id));
CREATE TABLE owner_csrf_states (state TEXT PRIMARY KEY NOT NULL, owner_subject TEXT NOT NULL, browser_id TEXT NOT NULL, expires_at INTEGER NOT NULL);

CREATE TABLE revoked_grants (grant_id TEXT PRIMARY KEY, at INTEGER NOT NULL);   -- §9.5

CREATE TABLE blob_refs (hash TEXT PRIMARY KEY, size INTEGER NOT NULL, first_ref_at INTEGER NOT NULL);
CREATE TABLE exports (id TEXT PRIMARY KEY, started_at INTEGER, finished_at INTEGER, status TEXT, head_seq INTEGER, calls_this_hour INTEGER, hour_started_at INTEGER, commit_sha TEXT, error TEXT);

CREATE TABLE packed_exports (
  id TEXT PRIMARY KEY NOT NULL, epoch TEXT NOT NULL, created_at TEXT NOT NULL,
  head_seq INTEGER NOT NULL, status TEXT NOT NULL, object_key TEXT NOT NULL,
  started_at INTEGER NOT NULL, finished_at INTEGER, size INTEGER, upload_id TEXT,
  zip_state TEXT NOT NULL, manifest_size INTEGER NOT NULL,
  completed_parts TEXT NOT NULL, error TEXT,
  CHECK (status IN ('queued','uploading','complete','failed'))
);
CREATE UNIQUE INDEX packed_exports_identity ON packed_exports(epoch, created_at);
CREATE TABLE packed_export_files (
  export_id TEXT NOT NULL, ordinal INTEGER NOT NULL, path TEXT NOT NULL,
  rev INTEGER NOT NULL, hash TEXT NOT NULL, size INTEGER NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('revision_text','revision_blob','snapshot_text','snapshot_blob')),
  PRIMARY KEY (export_id, ordinal)
);
CREATE UNIQUE INDEX packed_export_files_path ON packed_export_files(export_id, path);
CREATE TABLE packed_export_chunks (
  export_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('manifest','pending','source')),
  ordinal INTEGER NOT NULL, data BLOB NOT NULL CHECK (length(data) <= 1,000,000),
  PRIMARY KEY (export_id, kind, ordinal)
);
```

The canonical schema version is 24. Versions 1 through 5 fail closed without writes. The service upgrades exact version-6, version-7, version-8, version-9, version-10, version-11, version-12, version-13, version-14, version-15, version-16, version-17, version-18, version-19, version-20, version-21, version-22, and version-23 stores in one transaction and rejects other unsupported storage without repair. Version 4 adds `history_revisions_bytes`, `history_receipts_bytes`, `history_changes_bytes`, `history_pressure_bytes`, and `history_reduced` metadata. Version 5 adds `retention_category` and `retention_pruned_feed_seq`. Version 6 adds nullable `files.renamed_to` for the immediate destination of a source rename tombstone. Version 7 adds the owner registry and one-use CSRF tables. Version 8 adds resumable packed-export tables, bounded payload chunks, and their unique indexes. Version 9 adds the `blob_gc` mark table (`hash`, `size`, `marked_at`) and the blob garbage-collection metadata `blob_gc_generation`, `blob_gc_run_id`, `blob_gc_phase`, `blob_gc_cursor`, `blob_gc_delete_owner`, `blob_gc_delete_state`, and `blob_gc_failure` (OAB-13). Version 10 adds the nullable `client_generations.kind` column with `ALTER TABLE ... ADD COLUMN` (OAB-86); existing clients read `NULL` (Unknown) until their next consent. After schema 10 deploys, a Worker built before it rejects the store as an unsupported schema version, so the only recovery is to roll forward. Version 11 adds the agent-memory tables (OAB-76.2), listed below. It adds tables and indexes only and changes no existing table. A Worker built before version 11 also rejects a version-11 store, so recovery again rolls forward. Version 12 adds the owner memory controls (OAB-76.6): `memory_owner_state`, `memory_grant_controls`, `memory_owner_grants` and `memory_deletion_receipts`. It adds tables only, and a Worker built before version 12 rejects a version-12 store, so recovery rolls forward. Version 13 adds `memory_capture_sessions` (OAB-76.2), the capture count per grant and host session. It adds one table and one index only. A Worker built before version 13 rejects a version-13 store, so recovery rolls forward. Version 14 adds `transfer_grants` (OAB-100.2), the signed attachment transfer grants. It adds one table and two indexes only. A Worker built before version 14 rejects a version-14 store, so recovery rolls forward. Version 15 adds the nullable `operation_admissions.route` column (OAB-101) with one `ALTER TABLE ... ADD COLUMN` and no row changes. A Worker built for version 14 rejects a version-15 store, so recovery rolls forward. Version 16 adds `memory_recall_sessions` and `memory_recall_window` (OAB-76.4), the recall counts. It adds two tables and two indexes only. A Worker built for version 15 rejects a version-16 store, so recovery rolls forward. Version 17 adds the nullable `transfer_grants.guide_records` column (OAB-107) with one `ALTER TABLE ... ADD COLUMN` and no row changes. A Worker built for version 16 rejects a version-17 store, so recovery rolls forward. Version 18 adds `memory_external_calls` and `memory_semantic_use` (OAB-76.4), the semantic call ledger and the semantic budget use. It adds two tables and two indexes only. A Worker built for version 17 rejects a version-18 store, so recovery rolls forward. Version 19 adds `memory_semantic_budget` (OAB-76.16), the budget that the owner set. It adds one table only and copies an owner-set budget into it. A Worker built for version 18 rejects a version-19 store, so recovery rolls forward. Version 20 adds `memory_local_vectors` (OAB-76.19), the vectors of current memory records. It adds one empty table only. A Worker built for version 19 rejects a version-20 store, so recovery rolls forward. Version 21 adds one empty table, `memory_import_items`, and two indexes. A version-20 Worker rejects this store. Recovery is roll-forward only. Fresh version-10 vaults initialize all history counters and the feed boundary to zero, and the blob garbage-collection state to generation 0 and phase `idle`. The owner registry is `client_generations`, `client_consents`, `client_grants`, and `owner_csrf_states`; the older `clients` table stays in the schema for catalog compatibility but holds no data the Worker uses.

Version 22 keeps the version-21 tables. It removes pilot ledger entries, registry rows, local vectors, archive and conflict records, and issues for pilot paths or IDs. It queues remote vector deletion and clears `memory_projection` for a full reconcile. Projects, enrollments, grants, receipts, staged imports and vault files stay in place. Recovery is roll-forward only.

Version 23 adds the hourly measurement history table `measurement_hours` (§12). Version 24 adds three indexes and no table: `revisions_at` on `revisions (at, path, rev)`, `changes_at` on `changes (at)`, and `export_pins_revision` on `export_pins (path, rev)`. Retention selects its batch by `revisions_at` and asks for a pin by `export_pins_revision`. The feed floor finds the last expired row by `changes_at`. So this work grows with the rows that one batch selects, not with the database. The upgrade builds the indexes in the version transaction with one read of each table, and the read of `revisions` includes its text. A database that this upgrade meets was written under the earlier 2 GB limit, which bounds that read. Recovery is roll-forward only.

Schema 11, 12, 13 and 16 memory tables (agent memory, `docs/superpowers/specs/2026-12-05-agent-memory.md`). The memory feature is off until `MEMORY_ENABLED` is `true`. The schema-11 tables exist in every version-11 or later store, the schema-12 tables in every version-12 or later store, the schema-13 table in every version-13 or later store, and the schema-16 tables in every version-16 store:

| Table | Holds |
| --- | --- |
| `memory_projects` | Opaque 32-hex project ID, unique display folder label, `active` or `suspended` |
| `memory_aliases` | Normalized Git remote key to project, `active` or `withdrawn`. One key names at most one project |
| `memory_enrollments` | One owner-approved consent: client, role, project and pinned remote key. An importer has no project |
| `memory_grants` | Provider grant to enrollment link, written at token exchange |
| `memory_ledger` | Authority ledger: one row per memory ID and scope, with head revision, state and fingerprint. One current row per scope and fingerprint |
| `memory_registry` | Current-only recall projection |
| `memory_receipts` | Capture receipts per client and capture key |
| `memory_import_items` | Unpublished items by project and fingerprint. The receipts sweep and the next stage call remove expired rows. Project deletion removes its rows |
| `memory_conflicts` | Open and resolved capture conflicts per project. Only the owner resolves one. A project deletion needs no open conflict and deletes the resolved rows |
| `memory_archive` | Per-project archive of retired memories |
| `memory_issues` | Owner-visible issues |
| `memory_vector_state` | Transactional outbox: per-vector desired state, obligation generation and reconcile state |
| `memory_owner_state` | Schema 12. One row: the owner revision. An absent row reads as revision 0. Since schema 19 the Worker does not read its two budget columns |
| `memory_grant_controls` | Schema 12. Capture and recall kill switches per grant. An absent row means both are on |
| `memory_owner_grants` | Schema 12. The current owner console grant of each client. A new owner grant removes the client grant record of the previous one in the same transaction, except a record that waits for provider cleanup |
| `memory_deletion_receipts` | Schema 12. Owner record deletion receipts with the erasure state per destination. No writer exists yet |
| `memory_capture_sessions` | Schema 13. Admitted capture operations per grant and host session, for the limit of 32 per session. Retention deletes a row 30 days after its last update |
| `memory_recall_sessions` | Schema 16. Recall counts per grant and host session: the latest turn, the automatic, work and deliberate recalls of that turn, and the used recall places of the session. One of the 60 places comes back every 30 seconds. Retention deletes a row about 30 days after its last recall |
| `memory_recall_window` | Schema 16. One row per admitted recall of a grant, for the limit of 60 per grant in 60 seconds. Each admission deletes the grant's rows of 60 seconds or more ago. Retention deletes rows older than 30 days |
| `memory_external_calls` | Schema 18. One row per Workers AI or Vectorize call that did not settle: the kind, the vector ID of an index call, the Vault instance, `active` or `unconfirmed`, and the start time. A recall or an indexer step starts a call only while fewer than 4 rows are `unconfirmed`. Steps that already run can pass this count, to at most 20 rows. A row of another instance is deleted 60 seconds after its start |
| `memory_semantic_use` | Schema 18. Semantic use per UTC day (`day:YYYY-MM-DD`) and month (`month:YYYY-MM`): recalls, embeddings, queried and stored dimensions. Retention deletes day rows after 40 days and month rows after 400 days |
| `memory_semantic_budget` | Schema 19. At most one row: the semantic budget that the owner set, in recalls per UTC day and month. An absent row means the default of 1,000 per day and 25,000 per month. A stored zero turns semantic work off. The upgrade copies a schema 18 budget when its monthly value is above zero, or when `memory_semantic_use` has a row. Every other old zero means that the owner never set a budget |
| `memory_local_vectors` | Schema 20. At most one row per current memory record, and at most 128 per scope: the vector ID, epoch, revision and model generation, and the embedding as 1,024 Float32 numbers of length one (4,096 bytes). The indexer writes it. The commit that retires the vector deletes it. The upgrade adds an empty table |
| `transfer_grants` | Schema 14. One signed attachment transfer grant per row, keyed by the SHA-256 hex digest of its token. The token itself is never stored. The row holds the kind (`upload` or `download`), the issuing client, grant and scopes, the path, epoch, digest and size, the ETag (bound revision of a download, receipt of a completed upload), `open` or `used`, and the creation, expiry and use times. Issuing a grant deletes expired rows |

Memory projection (OAB-76.2). Every committed file mutation (PUT, append, edit, restore, delete and rename) calls the memory projection in the same transaction. The call comes after publication, the receipt and the database size check, so memory rows never fail the write with `507`. The projection is active only when `MEMORY_ENABLED` is `"true"`. Otherwise it returns before any query and writes no memory row, issue or outbox entry. The memory root is `Agents/Memory/` except for the retired subtree `Agents/Memory/_pilot/`. A change with all paths outside this root returns after a string check and runs no memory query. Inside the root, the projection maps the path to a scope. `repos/<host>/<org>/<repo>/<memory_id>.md` is a project head location, and `general/<memory_id>.md` is the general head location. `archive/` and `conflicts/` are not head locations, and `quarantine/` is ignored. The project ID comes from `memory_projects.display_path`. The projection never rejects an ordinary write for a memory reason. It applies these rules:

- The projection runs in a savepoint. When the database is at or above its byte limit, it writes nothing. When its rows cross the limit, only the savepoint rolls back. When it throws, the savepoint rolls back and one `projection_error` issue (subject: the path) is written if it fits. A skip or a rollback also deletes the projection marker, so a reconcile repairs the path. After a throw (not a capacity skip) the Vault requests an alarm at the earlier of the pending alarm and 60 seconds from now. A later projection of the path resolves its `projection_error` issue. The vault write commits in every case.
- Without `SERVICE_ORIGIN`, the projection writes only one `configuration` issue (subject `SERVICE_ORIGIN`) and no other memory row.
- A note is at most 4,096 UTF-8 bytes, LF only, with the flat frontmatter keys `schema_version`, `memory_id`, `project_id` or `scope: general`, `kind`, `status`, `created`, `updated`, `source` and optional `supersedes`, and the sections `## Condition`, `## Learning` and `## Evidence`. Condition plus learning is at most 1,024 bytes.
- The projection evaluates each changed path from its final file and ledger state. A bound path reads `kind` and `size` first. A blob or a body over 4,096 bytes is never loaded: the record becomes `suppressed` with an `oversized` issue. An invalid note becomes `suppressed` with an `invalid` issue. A memory ID, scope, status or `supersedes` value that differs from the ledger becomes `suppressed` with a `mismatch` issue. Markdown never changes these ledger fields.
- A bound note whose file name is not `<memory_id>.md` becomes `suppressed` with a `misnamed` issue. A rename back makes it current again. A `misnamed` or `duplicate` note is valid, so the ledger also records its head revision and fingerprint.
- A valid note whose scope-bound fingerprint equals another current head becomes `suppressed` with a `duplicate` issue, so the unique fingerprint index never fails the write. Otherwise the record becomes `current`: the ledger gets the new head revision, fingerprint and `ledger_rev` when they change, the registry row is replaced, and suppression issues of the record are resolved.
- A delete of a bound head retires it. A move of a bound head to another scope or to a location that is not a head location retires it. A destination under the root stays unbound with an `unbound` issue. A rename between two head locations of the same scope keeps the binding and changes the ledger and registry path. Such a rename always changes the file name, so the record becomes `suppressed` as `misnamed`. No rule promotes a predecessor.
- A live file at the path of a retired, superseded or withdrawn record (also a per-file restore) opens an `inactive` issue (subject: the path) and changes no state. The issue resolves when the path holds no live file.
- A live file at a head location without a ledger binding, for example a copied memory ID, opens an `unbound` issue (subject: the path). The bound incumbent stays in recall. The issue resolves when the path gets a binding or holds no live file.
- The paths of a suspended project are frozen: a change to them writes no ledger, registry, outbox or issue row. A resume deletes the projection marker in the same transaction, so a reconcile applies the changes of the suspended period. An enrollment that adds a project also deletes the marker, so open issues under its folder get their scope. The deletion of an empty project deletes the marker in the same transaction, and every issue of that project loses its scope, so the next reconcile pass checks the files of the former project folder.
- Each new head revision adds a `present` row for the new vector ID and sets the older `present` vectors of the record to `absent` with a new obligation generation. The vector ID is the unpadded base64url SHA-256 of environment, scope, memory ID, epoch, revision and model generation (43 bytes). Each field is the 4-byte big-endian length of its UTF-8 bytes, then the bytes. The environment is `SERVICE_ORIGIN` and the model generation is 1. At most 256 open `present` rows exist. At that limit the projection keeps the current vector, adds no `present` row and opens an `index_debt` issue. A later publication of the record resolves it. An `absent` change always fits.
- One open issue exists per issue kind and subject. A subject is the memory ID, or the path for `unbound`, `inactive` and `projection_error`. At most 512 issues are open. At that limit the projection opens only one `issue_overflow` issue. It resolves when fewer than 512 other issues are open. A repeated issue with another scope keeps one row and gets the new scope.
- Registry reads of a scope return only rows of the current vault epoch.

Memory reconcile. The `meta` key `memory_projection` holds the JSON marker `{epoch, version, cursor, seq}`. The projection rules have version 1. `seq` is the watermark: the highest `files.seq` under the memory root that the projection covered. Each Durable Object instance checks the memory `files` range at startup. When the watermark covers every memory file, a projected memory write sets it to that write's own sequence, with no range scan. When it does not, the watermark stays until a reconcile pass completes. A flag change or a deployment starts a new instance, which scans again. When the flag is on and the marker is missing, unfinished, names another epoch or version, or has a watermark below the memory files, the Vault alarm runs reconcile in batches after the other alarm work. A new reconcile records the current memory watermark. Its first batches set at most 64 `present` vectors of another epoch to `absent` with a new obligation generation, and delete at most 64 registry rows of another epoch. Then each batch evaluates the next 16 paths in UTF-8 byte order, from the files under the root (also deleted ones) and from every ledger path, with the rules above. A rename tombstone first replays its same-scope moves through `renamed_to`, at most 16 steps. Each path runs in a savepoint. A path that throws gets a `projection_error` issue, and the cursor moves on. Such a pass does not complete: its last batch starts a new pass, and the next scheduled alarm retries. A path whose rows cross the byte limit rolls back and stops the batch until the next alarm. The batch saves its cursor in the same transaction, so an interrupted batch runs again. The last batch writes the marker with `cursor: null`. Writes during reconcile still project. The Vault requests an alarm at startup, after a project resume and after an enrollment when reconcile has work.

The startup check rejects every catalog object that the schema does not define. It ignores only platform objects: SQLite internals, native FTS shadow tables, the `_cf_METADATA` alarm table, and the local Miniflare table `__miniflare_do_name` with its exact definition `(id INTEGER PRIMARY KEY, name TEXT)`. A different definition or another `__miniflare_` name still fails.

A rename writes the immediate destination path to the source tombstone in the same transaction as the destination row and change entry. The hint survives feed pruning and remains until a later mutation replaces the source row. Recreate, restore, ordinary delete, and rename to another destination clear or replace any prior hint. Live rows and ordinary delete tombstones have no hint. The hint is diagnostic metadata, not a redirect.

Version 2 adds `operation_admissions`:

| Column | Type | Rule |
| --- | --- | --- |
| `id` | `TEXT` | Primary key |
| `client_id` | `TEXT` | `NOT NULL` |
| `grant_id` | `TEXT` | `NOT NULL` |
| `epoch` | `TEXT` | `NOT NULL` |
| `fingerprint` | `TEXT` | `NOT NULL` |
| `admitted_at` | `INTEGER` | Unix milliseconds |
| `expires_at` | `INTEGER` | Unix milliseconds |
| `state` | `TEXT` | `reserved`, `active`, or `uncertain` |

Each column needs a value. The state check uses the name `operation_admissions_state_check`.

Index `operation_admissions_client_expiry` covers `(client_id, expires_at)`. Index `operation_admissions_expiry` covers `expires_at`.

Version 15 adds `operation_admissions.route` (OAB-101): `TEXT`, nullable, with the check `route IN ('mcp','rest')`. It is the authenticated Worker route that created the admission (§9.6). New code always sets it, for mutation reservations, rename source reservations, read admissions, and direct active admissions. `NULL` marks a legacy row from before schema 15, with an unknown route. The upgrade is one `ALTER TABLE ... ADD COLUMN`, so existing rows read `NULL`. `route` is not part of the operation fingerprint, so retained receipts keep their fingerprints and replay across the upgrade. Activation and publication of a mutation fail with `invalid_ticket` when the caller route differs from a stored route. A legacy row passes while folder guides are off. While `MCP_FOLDER_GUIDE_NAME` is set, valid or not, a legacy row cannot activate or publish: it fails with `admission_limited` and `retry_after_seconds` equal to the time left until the row deadline (at least 1). The row and its claim expire at their normal deadline (§8, Folder guides).

Version 17 adds `transfer_grants.guide_records` (OAB-107): `TEXT`, nullable. It holds the folder guide records of an upload grant as a JSON array of `{epoch, path, rev}` objects: one for each guide in the live chain of the grant path when the grant passed the write gate at issue, nearest the root first, at most 8 (§8, Folder guides). New code always writes an array for an upload grant: `[]` when no gate ran or the chain was empty. A download grant stores `NULL`. The upgrade is one `ALTER TABLE ... ADD COLUMN`, so existing rows read `NULL`. An upload grant with `NULL` is a legacy row and reads as an empty record set, so its `PUT` publishes only under an empty guide chain. The Vault checks the stored value on each read. A value that is not a valid record list also reads as an empty set.

The `meta` key `guide_token_key_v1` holds the folder guide token key: 32 random bytes as 43 characters of unpadded base64url text. The Vault creates it lazily, at the first guide token delivery or write gate (an MCP write or a signed upload), and only while folder guides are on. It uses one insert that keeps an existing row, and reads it back in the same transaction. Each use decodes it and checks for exactly 32 bytes. A bad value fails closed with `guide_config_invalid`. The key does not rotate. The startup check ignores the row, and it is not part of the schema version.

Each client can hold at most 16 unexpired admission rows across grants and states. Each vault can hold at most 1,024 `operation_admissions` rows across all clients, grants, and states. Expired rows count until cleanup removes them.

Each new admission removes all expired rows for its client. It then removes at most 64 expired rows globally by selected identifiers.

At 1,024 or more retained rows, admission returns `admission_limited` with a positive retry delay. Client-limit denial takes precedence.

For global denial, the retry delay uses the earliest retained expiry across the vault. Its value is `max(1, ceil((earliest_expiry - now) / 1000))` seconds.

A record expires when `expires_at <= now`. Reservations and active tickets use a 60-second deadline. Uncertain work keeps its original deadline and charged slot.

Version 3 adds the `mutation_claims` table:

| Column | Contract |
| --- | --- |
| `client_id` | `TEXT NOT NULL` |
| `key` | `TEXT NOT NULL` |
| `admission_id` | `TEXT NOT NULL REFERENCES operation_admissions(id) ON DELETE CASCADE` |

The composite primary key is `(client_id, key)`. The unique `mutation_claims_admission` index covers `admission_id`. Claims link client keys to retained admissions.

Admission deletion cascades claim deletion. The admission owns the fingerprint, grant, epoch, state, and original deadline.

Version 4 adds the mandatory logical history counters to `meta`:

| Key | Initial value | Meaning |
| --- | --- | --- |
| `history_revisions_bytes` | `0` | UTF-8 logical payload bytes for retained revision rows |
| `history_receipts_bytes` | `0` | UTF-8 logical payload bytes for retained receipt rows |
| `history_changes_bytes` | `0` | UTF-8 logical payload bytes for retained change rows |
| `history_pressure_bytes` | `0` | Sum of the three category counters |
| `history_reduced` | `0` | Sticky history-reduced attention state |

Version 5 adds durable retention progress to `meta`:

| Key | Initial value | Meaning |
| --- | --- | --- |
| `retention_category` | `changes` | Next category to examine after interruption |
| `retention_pruned_feed_seq` | `0` | Monotonic lower cursor bound, one past the highest feed sequence removed by retention |

Versions 4 and 5 do not change relational table DDL. Versions 1 through 4 remain unsupported and receive no migration, repair, or counter backfill.

### 5.3 R2 layout

- `blobs/<sha256>`: immutable. Written **before** the DO transaction that references it (§6.3). Unreferenced blobs are harmless. The owner removes them, or the nightly automatic cleanup, when the deployment has the setting that each cleanup needs, and for the automatic cleanup also its switch (§16). The default is off for both, and the production configuration sets both. An automatic run removes nothing until the owner confirms its report in the console.
- Blob PUT requests declare both `X-Content-SHA256` and `X-Content-Size`. The digest contains exactly 64 lowercase hexadecimal characters. The size is a canonical nonnegative decimal without leading zeroes, at most 25,000,000.
- Both headers must appear together. Existing inline clients may omit both. A supplied declaration binds the exact raw bytes and is verified before publication, also for inline text.
- Missing blob declarations or malformed headers return `400 invalid_request`. Declared or measured blob overflow returns `413 blob_too_large`. Other measured length or digest mismatches return `422 blob_integrity_mismatch`.
- Blob declarations do not need transport `Content-Length`. A supplied transport length must match the declared size. Conflicting lengths return `400 invalid_request` before body demand.
- Uploads use create-only writes and stored SHA-256 evidence. They never replace or delete an immutable object. Storage failures return `503 blob_storage_unavailable` with `Retry-After`.

### 5.4 Storage rule for text vs blob

The final file extension selects Markdown, Canvas, or Base behavior. The ASCII letters in `.md`, `.canvas`, and `.base` match without case distinctions. This rule does not change path identity. Near matches such as `.md.backup`, `.canvas2`, and `.base.backup` are other file types.

- `.md`, `.canvas`, and `.base` files ≤ 1,000,000 bytes are stored inline (`kind='text'`). Only `.md` content is indexed. Canvas JSON and Base configuration text are not indexed.
- Every other file, and any `.md`, `.canvas`, or `.base` file > 1,000,000 bytes, is `kind='blob'`: bytes in R2, metadata in SQLite, **not indexed**, readable by range through the Worker. `large` is true only for Markdown or Canvas stored as a blob above 1,000,000 bytes. The plugin panel shows such a file as "synced, not searchable".
- An `update` or `append` whose resulting text would exceed 1,000,000 bytes fails with `413 text_too_large`. The note must be split by the user or agent. This keeps every text commit atomic in SQLite.
- Blob GET streams raw bytes with `Content-Type: application/octet-stream`. Successful responses expose the authoritative file `ETag`, exact `Content-Length`, `Accept-Ranges: bytes`, and `X-File-Large: true|false`.
- Whole-object GET streams without a complete application buffer. Current and retained reads select an authoritative reference before storage access. Inline GET keeps its JSON response.
- Blob range reads accept one satisfiable `bytes=start-end` selection. Multiple, malformed, unsatisfiable, or excessive explicit ranges return `416` with `Content-Range: bytes */size`.
- An open-ended `bytes=start-` selection returns at most the next 1,000,000 bytes. Successful range reads return `206` with exact `Content-Range`. A selected range never exceeds 1,000,000 bytes.

## 6. Sync API

Base `/v1`. JSON unless noted. Authentication: `Authorization: Bearer <access token>`. Authorization per §9. The two capability routes `/v1/uploads/<token>` and `/v1/downloads/<token>` are the only exception: the token in the path is the credential, and a bearer token there is ignored (§8, Attachment transfer URLs).

### 6.1 Endpoints

| Method | Path | Scope | Purpose |
| --- | --- | --- | --- |
| `GET` | `/v1/vault` | read | `{epoch, head_seq, counts, limits, capacity, attention}`. The server sends only the `attention` codes `storage_high`, `capacity_exceeded`, `history_reduced` and `blob_storage_high`. A client accepts at most 32 codes of 1 through 64 lower-case letters, digits and underscores, and shows a code that it does not know as a general warning, so a later server can add a code |
| `GET` | `/v1/manifest?page=<token>` | read | `{epoch, head_seq, entries, next_page}` with path, epoch-bound `etag`, `seq, hash, size, kind, deleted, large`; pages contain at most 256 rows and include tombstones |
| `GET` | `/v1/changes?epoch=E&since=S&limit=N` | read | `{epoch, head_seq, entries}` with immutable feed rows, `seq > S`, ascending, and at most 1,000 entries. `409 epoch_mismatch` if E ≠ epoch. `410 cursor_expired` if S is older than the oldest retained `seq` |
| `GET` | `/v1/files/*path?rev=R` | read | Content and metadata. Without `rev`: current, `ETag`, and optional `X-Vault-Epoch` observation. With `rev`: send `X-Vault-Epoch` to select that exact revision from `revisions`; without the epoch, receive `410 revision_pruned`. Range reads via `Range: bytes=` (blob) or `?offset=&length=` (text, in UTF-16 code units as Obsidian uses). Response always carries `ETag` |
| `PUT` | `/v1/files/*path` | write | Create or update. Requires `If-Match: "<etag>"` or `If-None-Match: *` **plus `X-Vault-Epoch`** (every mutation carries the epoch the client observed; `409 epoch_mismatch` otherwise). Body raw bytes; kind is decided by §5.4 (extension and size), not by `Content-Type`. Returns `201/200` with new `ETag`, `seq` |
| `DELETE` | `/v1/files/*path` | delete | Requires `If-Match`. Accepts optional `X-Vault-Epoch`; if supplied, it must match the ETag epoch. Header-free DELETE remains compatible because `If-Match` supplies the observed epoch. A stale ETag returns `412` without changing the file. Creates a tombstone |
| `POST` | `/v1/files/*path:rename` | write | Body `{to}`. Requires `If-Match` of source. Destination must be free on `path_key` (or equal, case-only rename). One `rename` change entry carrying `from_path`, `from_rev` (new tombstone of source), `path = to`, `rev = to_rev`, `hash`. Receivers never wait for a later `put`: the entry has everything needed, and bytes are fetched by `GET /v1/files/to?rev=to_rev` when the local copy cannot be reused |
| `POST` | `/v1/files/*path:append` | write | Body raw text. **`Idempotency-Key` and `X-Vault-Epoch` required** (`428 idempotency_key_required` / `409 epoch_mismatch`). Appends at end of **current** text revision inside the transaction. No `If-Match` needed. `409 tombstone` if path is deleted; `404` if never existed; `413` if result exceeds 1 MB; `415` if path is a blob |
| `GET` | `/v1/history/*path?page=<token>` | read | `{epoch, entries, next_page}` with at most 256 retained revision entries. Entries expose epoch-bound `etag`, `hash, size, deleted, origin, at`, never content or bare `rev`. |
| `POST` | `/v1/files/*path:restore` | write | Body `{source_rev}` plus optional `{as_conflict_copy: true}`. **Requires `If-Match` with the current ETag of the destination** (live or tombstone), so a retry after a lost response cannot resurrect a note someone deleted again. Creates a new revision with the bytes of `source_rev`. If path is live and `as_conflict_copy` is false → `409 path_occupied`. `as_conflict_copy: true` restores in place at the same path, with the exact current destination ETag, and retains the displaced revision |
| `GET` | `/v1/search?q=&limit=` | read | §10 |
| `PUT` | `/v1/uploads/<token>` | write (of the issuing grant) | No bearer token. Uploads the bytes of one grant from `begin_attachment_upload`. `Content-Length` must equal the granted size, and `X-Content-SHA256` and `X-Content-Size`, when sent, must equal the grant, else `400 invalid_request`. Returns `201` with the receipt and `ETag`, as `PUT /v1/files`. A retry after success returns the same receipt. Other methods return `405` |
| `GET` | `/v1/downloads/<token>` | read (of the issuing grant) | No bearer token. Streams the revision of one grant from `read_attachment` with `mode: "url"`, once. `412 precondition_failed` if the file changed, `404 not_found` if it is deleted. Other methods return `405` |

### 6.1.1 Memory endpoints

These routes exist only when `MEMORY_ENABLED` is `true`. Otherwise they return `404`. Only a token for the `<SERVICE_ORIGIN>/memory` resource reaches them (§9.1). Memory errors are `{error, message}` with `Cache-Control: no-store`.

| Method | Path | Scope | Purpose |
| --- | --- | --- | --- |
| `POST` | `/memory/v1/handshake` | `memory:recall` | Body `{remote, session}`. Checks revocation, the grant's enrollment, the project state and the pinned remote. Returns `{epoch, project_id, scope_label}` |
| `POST` | `/memory/v1/capture` | `memory:capture` | Body: one v1 capture request, at most 16 KiB of JSON (`MemoryCaptureRequestSchema`). Writes one memory note under the bound project folder. It uses the text publication and the memory projection of ordinary writes, but not the mutation coordinator, so it has its own admission and size checks. Returns `{result: "created" \| "replaced" \| "duplicate" \| "retired", ...}` or a refusal |
| `GET` | `/memory/v1/import` | `memory:capture` | No query or body. Returns `200` with `{ "staged": N }` (`MemoryImportCountAnswerSchema`) for unexpired items in the bound project. Uses staging authority and writes nothing, even at expiry |
| `POST` | `/memory/v1/import` | `memory:capture` | One `MemoryImportStageRequestSchema` request, at most 8 KiB of JSON. Returns `staged` with `item_id` and `expires_at` (Unix milliseconds), `duplicate` or `retired` |
| `POST` | `/memory/v1/recall` | `memory:recall` | Body: one recall request, at most 4 KiB of JSON (`MemoryRecallRequestSchema`). Hybrid recall over the bound project and general memory: a literal search, and a semantic search when the Worker has the `AI` and `MEMORY_VECTORS` bindings and the owner budget allows it. Returns `{epoch, snippets, coverage, semantic_coverage}` or a refusal. The `Vaultwire-Memory-Features` header names the optional request features. See [Memory recall API](api/memory-recall.md) |
| `POST` | `/memory/mcp` | `memory:recall` | Model-facing stateless MCP endpoint with the one tool `memory_recall`. A token with `memory:capture` or `memory:import` gets `403 forbidden_scope`. See [Memory recall API](api/memory-recall.md) |

Handshake failures: `revoked` (401), `grant_disabled` (403, the owner turned recall off for the grant), `unbound` (403, no enrollment or the project is suspended), `binding_mismatch` (403, the remote is not the pinned alias of the project, or the alias is withdrawn), `forbidden_scope` (403, the importer role), `remote_invalid` (422), `invalid_request` (400). A failure never names another project.

The owner controls capture and recall per grant with two server-side kill switches (§6.1.2). A grant without stored switches has both on. Recall off refuses the handshake with `grant_disabled` before any other check, except revocation. The Vault exposes `memoryCaptureEnabled(context)` for the capture path. Capture refuses with `403 grant_disabled` when it returns `false`.

Capture (OAB-76.2). Before it reads the body, the route refuses a revoked grant (`401 revoked`) and a token without `memory:capture` (`403 forbidden_scope`). Then one capture runs in one Vault transaction, in this order:

1. Authority: `revoked` (401), `unbound` (403, no enrollment), `forbidden_scope` (403, no `memory:capture` or not the adapter role), `grant_disabled` (403, the owner turned capture off), `unbound` (403, the project is suspended), `binding_mismatch` (403, the pinned alias is withdrawn).
2. Receipt: the receipt of `(client_id, key)` replays its stored reply. Another grant or another request fingerprint gets `422 idempotency_mismatch`.
3. Key window: a key whose UUIDv7 time is more than 25 days old or more than 5 minutes ahead gets `409 operation_expired`. The epoch must be current (`409 epoch_mismatch`).
4. Content: the memory-safety checks, the attestation of each evidence item, injected facts and recalled-only evidence (`422 invalid_candidate`).
5. Admission: 32 operations per grant and session, and 32 per grant in 60 seconds (`429 capped`, the grant limit with `retry_after`). A replacement then reads its prior. A general-memory prior gets `403 forbidden_scope`, and an unknown prior gets `422 invalid_candidate`. A replacement also needs a free conflict slot (`429 conflict_capacity`) and a free archive slot. A `429 conflict_capacity` opens the owner `capacity` issue `<project_id>:conflicts`. Only a later `replaced` write of that project resolves it. The file and byte limits follow. A limit refusal is `507 memory_capacity` and opens one owner `capacity` issue per project and limit (subject `<project_id>:<limit>`). A later capture of the project that writes a note (`created` or `replaced`) and passed that limit resolves it. A `duplicate`, `retired` or `412` reply resolves nothing.
6. The transition table of the memory spec. A stale replacement writes one conflict note under `conflicts/` and gets `412 conflict`. A replacement whose `archive/<prior>.md` path holds a live file also gets the conflict path.
7. After the write and its projection, the capture checks the database size again. Above the limit, it rolls back and returns `507 memory_capacity`.

A current head without a live file means that the ledger is out of step with the files. The capture then returns `503 memory_unavailable` with `retry_after: 60`, never `retired` and never a second head. It stores no receipt, deletes the projection marker and requests a reconcile alarm at the earlier of the pending alarm and 60 seconds from now. When the database has no room for the reconcile, it also opens one owner `capacity` issue with the subject `<project_id>:reconcile`.

A `200` or `412` reply is stored as the receipt. Every other refusal writes nothing except the `capacity` issue. A failed write or projection rolls back the whole capture and returns a plain `500`. The adapter then treats the operation as uncertain. A replacement supersedes the old head, renames its note to `archive/<memory_id>.md`, and writes the new head. Capture refuses with `404 memory_disabled` when the Vault has no memory projection (`MEMORY_ENABLED` or `SERVICE_ORIGIN` missing in the Vault).

The server attests evidence only by its shape. A `user_statement` must name the request turn. A `test` or `commit` item must have a matching attestation entry. The server cannot run the test or read the commit, so the adapter's host observation stays the source of that evidence.

**Import staging.** The adapter sends `session`, `epoch` and one item with candidate text, kind, store slug `origin` and `scope_hint` (`project` or `general`). Capture authority, the capture switch, epoch, text safety checks and the capture slot apply. Only the owner selects a destination and publishes from `/owner/memory/import` (§6.1.2). Staging creates no note or receipt and never supplies recall data.

The project fingerprint replays the same ID and expiry for 24 hours, regardless of the hint. A ledger match returns `duplicate` for a current head or `retired` for a past fact. Each project holds at most 64 items. Each grant can add 32 rows per 60 seconds without a session charge. Both limits return `429 capped`, with `retry_after` for the grant limit. Import and recall replies advertise `work-recall,import-staging,import-count` in `Vaultwire-Memory-Features`.

`vaultwire-memory status` separates local capture proposals from project imports that wait for owner approval. It allows three seconds for the import count. It omits the import line without a binding or when the service returns `404` or `405`.

A committed owner console resume or project deletion requests a memory reconcile alarm at the earlier of the pending alarm and 60 seconds from now, when reconcile has work. The request runs after the commit. A failure of it is logged and never changes the reply of the committed action.

### 6.1.2 Owner console endpoints

The owner administers memory on the Memory screens of the owner console at `/owner/memory`, behind Cloudflare Access (§9.2). The console is a browser application that uses the JSON API `/owner/api/v1` (see [Owner console](api/owner-console.md)). The memory screens and their routes exist only when `MEMORY_ENABLED` is `true`. Each change needs the owner origin, the Access assertion, a one-use CSRF state and the owner revision that the screen showed. The `/console` routes below apply the same actions for a bearer client. No released plugin after the panel removal (OAB-76.16) uses them.

The browser-only import routes use the epoch and staged items instead of the owner revision. Access, the owner origin and one-use CSRF still apply.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/owner/api/v1/memory/import?project=<project_id>` | List up to 25 unexpired staged items, oldest first |
| `POST` | `/owner/api/v1/memory/import/preview` | Review destinations and bind the selected facts without publication |
| `POST` | `/owner/api/v1/memory/import/publish` | Confirm the bound batch in one transaction. General memory needs separate approval |

Owner preferences (OAB-127.4): the service stores the theme, the language and the time zone of the owner, and each device of the owner reads the same value from `GET /owner/api/v1/preferences` (see [Owner console](api/owner-console.md)). The Vault keeps two rows of the `meta` table: the three values as one JSON text under `owner_preferences_v1`, and the revision as a decimal counter under `owner_preferences_revision_v1`. The revision starts at 0 and gets 1 more for each saved change. It needs no schema version. `POST /owner/api/v1/preferences` needs the three values and the revision that the owner read. The Vault checks the owner subject again, compares the revision and writes both rows in one transaction. Another revision gets `412 stale_revision` with the current value and changes nothing. An absent value, an unknown theme or language, another member, and a time zone that the runtime does not know or that is longer than 64 characters get `400 invalid_form` before the CSRF state, so absence never removes a stored value. The counter is apart from the values, so the revision never goes back: a stored value that does not decode reads as the defaults at the stored revision. While the counter is unreadable, a read gives the defaults at revision 0 and each change gets `503 unavailable` and changes nothing. A saved change also sets the `vw-theme` and `vw-locale` cookies in that browser. The document of the owner console, the consent and device authorization pages, the message pages and `/open` read them. The home page `/` reads no cookie. The console does not use these routes yet. The view options of one device stay in the browser.

Activity read (OAB-92.5): the Activity screen of the owner console at `/owner/activity` reads `GET /owner/api/v1/activity` and `GET /owner/api/v1/activity/{seq}` (see [Owner console](api/owner-console.md)). The first route gives the rows of the `changes` feed newest first: time, operation, path, rename source, revision, the size and kind of the revision, and the client. A client that the registry no longer lists shows its raw ID. The origin `owner-console` marks a change that the owner made in the console. The second route gives one change and a closed state of its texts: `text`, `created`, `deleted`, `renamed_only`, `binary`, `too_large`, `predecessor_pruned`, `revision_pruned` or `already_absent`. The predecessor of a write or a delete is the revision below it on the same path. The predecessor of a rename is the last live revision of the source path, one below the source tombstone. Limits: a page has at most 100 entries (25 without `limit`), a page request names one direction (`before` toward older rows or `after` toward newer rows), each folder or path filter has at most 512 UTF-16 code units and a client ID at most 2,048, one page request examines at most 20,000 feed rows by the `seq` primary key, and a text is whole and at most 262,144 UTF-8 bytes, else the state is `too_large`. A page can thus hold fewer entries than the limit, or none, and still give a cursor to older rows. The folder and path filters match plain text with `substr` and `instr` on `lower` values (no `LIKE`, see §10), so they ignore the case of the letters A to Z only. They also match the earlier path of a rename, and they refuse a NUL character. The routes refuse a repeated query name, and the route of one change refuses each query name. Retention: the read shows only the feed rows and the revisions that retention kept (§12), so a listed change can have no predecessor text. `floor_reached` marks the end of the feed after retention removed older rows. Privacy: the owner accepted that the console shows note paths and note text. Both routes need the verified Access owner and the service origin, the Vault checks the owner subject again, and each answer, also an error answer, has `Cache-Control: no-store, no-transform` and `X-Content-Type-Options: nosniff`. The read changes no row and no handler writes a path or a text to a log line. The console writes each path and text as a text node, and it reads the detail one time when the owner opens it.

The bearer routes below exist only when `MEMORY_ENABLED` is `true`. Only a token for the `<SERVICE_ORIGIN>/console` resource with the `owner:memory` scope reaches them (§9.1, §9.3). They sit outside `/owner/*`, because Cloudflare Access protects `/owner/*` and would meet a bearer request with a login. Every response has `Cache-Control: no-store`. See [Owner memory console API](api/owner-memory.md).

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/console/v1/memory` | Owner state: projects with aliases and live grant counts, live memory grants with their kill switches, the semantic budget and the owner revision |
| `GET` | `/console/v1/memory/issues` | Open memory issues, newest first, at most 513, and the semantic budget use of the current UTC day and month with the recovery reserve. No owner revision |
| `POST` | `/console/v1/memory/actions` | One owner action at `expected_owner_revision`: withdraw an alias, suspend or resume a project, delete an empty project, revoke the client of a grant, set grant kill switches, set the semantic budget, resolve a conflict |
| `POST` | `/console/v1/memory/records/deletions/preview`, `/console/v1/memory/records/deletions`, `/console/v1/memory/records/promotions/preview`, `/console/v1/memory/records/promotions` | Selective record deletion and promotion to general. `501 not_implemented` until memory record writers exist |

### 6.2 Status and error codes

Read ETags use the canonical quoted form `"<epoch>.<rev>"`; every read ETag carries its matching vault epoch. Manifest pages sort by SQLite binary path order. History pages sort by ascending ETag revision. Continuation tokens are versioned base64url seek hints, capped at 4,096 encoded bytes, and bind collection, epoch, captured head, and last emitted identity. History tokens also bind the exact path and first-page upper ETag. A token does not grant authorization. Read pages never materialize the full vault. Internal metadata batches contain at most 64 rows plus one lookahead row. The changes endpoint validates `limit` as an integer from 1 through 1,000, default 1,000. Query values reject duplicates, unknown names, malformed values, negative values, unsafe integers, and values above their bounds.

Errors are `{error: <code>, message, ...details}`. `precondition_failed.renamed_to` appears only with complete tombstone details for a renamed source and identifies the immediate destination. It is never a live redirect. `importing` is HTTP 503 with `Retry-After` from 1 through 300 seconds. `vault_retired` is HTTP 410 and carries a bounded `new_vault_id`. `cursor_expired` uses HTTP 410 and a fixed safe message. Codes: `epoch_mismatch`, `cursor_expired`, `revision_pruned`, `precondition_failed` (412, body includes current `etag`, `hash`, `deleted`, `renamed_to` when applicable; current text ≤ 1 MB is included **only when the client holds `vault:read`**, otherwise omitted), `path_collision` (409, includes `existing_path`), `path_occupied`, `tombstone`, `text_too_large`, `blob_too_large`, `blob_integrity_mismatch` (422), `blob_storage_unavailable` (503 with `Retry-After` from 1 through 300 seconds), `invalid_path`, `idempotency_mismatch` (422), `operation_expired` (409), `idempotency_in_progress` (409), `idempotency_key_required` (428), `forbidden_scope` (403), `revoked` (401), `importing` (503 with `Retry-After`), `vault_retired` (410, includes `new_vault_id`), `capacity_exceeded` (507), `query_too_short`, `query_too_long`. MCP partial edits and section reads add `match_not_found` (404, with `edit_index`), `match_not_unique` (409, with `edit_index` and `match_count`), `task_not_found` (404), `task_not_unique` (409, with `match_count`), `task_unchanged` (409), and `heading_not_unique` (409, with `match_count`). `edit_index` is the zero-based position in the replacement list. `match_count` is at least 2. MCP folder guides add `guide_required` (428, with `missing`), `guide_protected` (403), `guide_unusable` (409, with `path` and `reason`), and `guide_config_invalid` (503). Only the MCP route returns them (§8, Folder guides).

### 6.3 Mutation algorithm (inside the DO)

1. **Authorize before content effects.** The Worker validates the token (signature, expiry, audience). The DO then checks `revoked_grants`, scope, path validity, and declared-size limits.

   For body-bearing work, the DO may reserve admission capacity before the Worker reads or buffers the body. The DO writes admission bookkeeping only after the applicable permission checks and before it returns a lease or ticket.

   A reservation does not authorize a content effect. The Worker reads or buffers the body only after it receives the lease.

   No content bytes or content metadata may change in SQLite or R2 before full authorization returns an operation ticket. The ticket keeps the admission's original 60-second deadline.
2. If `Idempotency-Key` present: look up receipt. Found with equal fingerprint → return stored response. Found with different fingerprint → `422 idempotency_mismatch`. Not found but key timestamp outside the acceptance window → `409 operation_expired`.
3. Normalize path, compute `path_key`.
4. For blobs only: with a valid ticket, the Worker streams the body to `blobs/<hash>` in R2 (idempotent by key), then calls the DO `commit(ticket, hash, size)`. For text, the body goes straight to the DO. A ticket is single-use and bound to the fingerprint.
5. In one SQLite transaction: check precondition against `files` (`rev`, `deleted`, collision on `path_key`); write `revisions`; upsert `files`; insert `changes`; update `files_fts` (delete old row, insert new for text); insert `blob_refs` if blob; insert receipt; update `meta.head_seq`; update capacity counters.
6. Return response. A failed transaction leaves no partial state. A Worker crash between R2 write and DO commit leaves only an unreferenced blob, and only for an already authorized operation.

The Vault checks current authority again after asynchronous storage work. Revocation, expiry, epoch changes, or stale revisions block publication. A matching committed receipt replays under current policy without another upload.

Unknown storage or authority results retain admission until its original deadline. Retries do not extend that admission deadline. Authorized uploads can leave verified orphans, but no failure path deletes an object.

### 6.4 Idempotency contract

- Key: one per **operation instance**, scoped to the client id: receipts are keyed by `(client_id, key)`, so two clients may use the same string without colliding.
  - **Plugin**: UUIDv7, so the server can judge the age of a key it never saw.
  - **MCP/REST agents**: any opaque string 8–128 characters; **required** for `append` and for server-computed edits (`replace_in_note`, `set_task`), optional for other operations already protected by a precondition. The acceptance window does not apply to opaque keys; receipts still live 30 days, so a retry more than 30 days later may duplicate an append. This is documented in the tool description.
- An operation that **may have been sent** keeps its key and its immutable payload until the server answers (receipt or rejection). A later edit of the same path is a **second** operation queued behind it; it is never merged into or replaced by the in-flight one. Only operations still in state `queued` (never sent) may be replaced by a newer edit.
- Fingerprint binds `epoch`, client id, operation type, path(s), precondition (`If-Match`/`If-None-Match`), and `sha256(payload)`. Reusing a key with a different fingerprint is rejected.
- Acceptance window: key timestamp must be within `[now − 25 days, now + 5 minutes]`. Receipts are retained **30 days**. Therefore no key can be accepted as new after its receipt could have expired, and clocks up to 5 minutes fast are tolerated. Beyond that the client is told `operation_expired` and shows the operation as *attention*; it never retries with different bytes under the same key.
- Concurrency: a key seen while its first request is still in flight returns `409 idempotency_in_progress`; the DO's single-threaded transaction makes this a short window.
- MCP: `append_to_note`, `append_under_heading`, `replace_in_note`, and `set_task` **require** `idempotency_key` in their input schemas; other mutating tools may accept it optionally and use their `etag` or create-only preconditions. No server heuristic de-duplicates appends.
- Server-computed edits (`replace_in_note`, `set_task`) are the `edit` operation. The fingerprint binds the canonical JSON identity of the edit (at most 1,000,000 UTF-8 bytes), not the resulting note text. A retry with the same key and the same edit replays the stored receipt, also after a later edit of the note. The same key with a different edit returns `422 idempotency_mismatch`. Without the key, a retry after a lost response meets the new revision and returns `412`.

### 6.5 Request limits

The production Worker declares a CPU limit of 30,000 ms per invocation in its Wrangler configuration. This needs Workers Paid. On Workers Free the platform stops an invocation after 10 ms of CPU. A stop before headers returns error 1102. A stop after headers leaves a cut HTTP 200 body and an incomplete read lease until the reclaim grace. The OAB-53 production run on 2026-11-10 showed this on manifest, feed, and MCP reads.

Eight body-bearing mutations share synchronous slots across clients, vault hosts, and router instances in one Worker isolate. PUT, append, rename, and restore use this budget. A request beyond this count receives `429 admission_limited` without body demand or durable reservation.

A slot covers body handling, storage, authority calls, cleanup, and application-owned response preparation and production. Operation cleanup and response production must both settle before slot reuse. Response production ends after producer EOF or cancellation cleanup, not after the final chunk enters a stream.

This boundary does not prove client receipt or release by the last native owner. Cancellation or ticket expiry does not release a slot before started work settles. Permanently blocked request processing can exhaust slots and cause safe refusals.

Mutation response bodies (PUT, append, rename, and restore, including failure bodies with full content) use the same writer pump as read responses. The body is the readable side of an `IdentityTransformStream`. The pump reads the inner body in pieces of at most 65,536 bytes and writes one piece at a time. A rejected write is client cancellation: the pump cancels the inner reader once, joins its pending read, releases the reader, and ends response production once. Before this, a cancel across the runtime boundary never reached the JavaScript body, so 8 cancelled 412 bodies of a 1 MB note held all 64,000,000 shared bytes and every later body-bearing request got `429` (OAB-62). A cancel during a pending inner read shows at the next write. Response production has a 60,000 ms deadline after the operation finishes. At the deadline the pump errors the body, so a client that stops reading gets an error, and cancels the inner reader. If that cleanup never settles, the slot releases its count and owned bytes once at the deadline plus a 60,000 ms reclaim grace, and the Worker counts it as reclaimed unsettled. A later settlement releases nothing a second time. Body and MCP admission apply this reclaim without a timer. The request-processing phase keeps its rules above.

Mutation failure responses preserve complete authorized text through bounded JSON chunks. Encoding does not create a complete escaped content string or a complete JSON body. Response reads and encoded chunks stay at or below 65,536 bytes.

JSON read and MCP responses join encoded tokens into chunks of at most 16,384 bytes. A token part that does not fit flushes the chunk first. Feed, manifest, and history pages also flush before each storage batch request, so batch demand stays one at a time. Each response chunk crosses the runtime output pipe on its own. Token-sized chunks made a 1,000-entry feed page (219 KB) 54,017 chunks. Local reads took about 470 ms, and production reads took 5 to 15 s (OAB-53, 2026-11-10). Coalesced, the same local page takes about 33 ms.

Native body reads request at most 65,536 bytes at a time. Raw inline text bodies and decoded note text remain limited to 1,000,000 bytes. The REST heading-append JSON body has a separate 6,100,000-byte wire limit for JSON escaping. Inline readers allocate at most their per-request wire limit and do not retain borrowed chunks. Blob reads and writes use bounded native streams, without a complete blob buffer.

REST reads use four isolate-local slots and a separate 18,000,000-byte pool. Each REST read reserves 4,500,000 bytes. MCP reads use eight separate slots and cannot consume REST capacity.

Each read lease expires after 60,000 ms. Admission, completion checks, and capacity observations sweep overdue leases when request timers stop. Expiry frees logical capacity but does not prove that physical source work stopped.

Every owned read response registers its remaining work with `waitUntil`. The registration ends when response work completes. After a lease deadline it ends when the expired work settles, or at most 5,000 ms later when source or cancellation work never settles. A response without a deadline lease, such as some MCP failure bodies, has no such bound and relies on the platform `waitUntil` limit. The platform cancels every task of a request whose client disconnects unless `waitUntil` holds it. Without this registration a canceled body never sees its failed write or cancels its source. Its lease and bytes then stayed held until the reclaim deadline, about 120 s (OAB-53). With it, a canceled 25 MB blob read returns its REST slot and 4,500,000 bytes after the pending storage read and source cancellation settle. Native fixed-length framing and the OAB-36 ordering stay unchanged.

Generic read responses (feed, manifest, history, search, vault, content JSON, and MCP) are the readable side of a native `IdentityTransformStream`. Positive known-length bodies use `FixedLengthStream`. One pump drives each body and keeps one source demand at a time. A native write resolves only after the consumer reads the chunk. A generic body therefore runs at most one chunk ahead of its consumer. A known-length body holds one buffered chunk plus one unread write, because it keeps the last chunk until EOF validates the length. A native write rejects after the consumer cancels, also across the runtime boundary. The pump treats that rejection as cancellation: it cancels the source, settles the admission, and completes the lease once. A cancel during a pending storage batch shows at the next write, after that batch settles, as for fixed-length bodies (OAB-36). The earlier JavaScript byte-stream bodies never got a consumer cancel across the runtime boundary (workerd 1.20261006), so their lease and bytes stayed held until the reclaim deadline. Now a canceled 1,000-entry feed page and a canceled MCP `read_note` response return their slot and bytes within 2 s locally (OAB-62). At producer EOF a generic body settles its admission, completes its lease, and then closes. A known-length body settles, writes its buffered chunk, closes, and then completes its lease. At the lease deadline the pump aborts the writer, so the body errors and never closes cleanly. Zero-byte known-length responses keep a gated JavaScript byte stream, so status and `Content-Length: 0` stay intact until durable settlement.

Byte ownership continues until started source work and cancellation settle, or until the reclaim deadline. The reclaim deadline is the lease deadline plus a 60,000 ms grace. At that deadline the Worker releases the byte reservations of unsettled work once and counts the lease as reclaimed unsettled. A REST lease releases its REST read bytes. An MCP read lease releases its MCP envelope reservation in the shared pool, which also frees one MCP admission count. A later settlement releases nothing a second time. Admission and capacity observations apply the reclaim without a timer. Reclaim bounds the time a stalled read can fill the REST or shared pool. It does not prove that physical source work stopped. Count or byte refusal occurs before metadata or R2 demand.

Vault, manifest, changes, history, and search responses and their read failures send `Cache-Control: no-transform`. File content, blob, and history-command responses send it, and so do file failure responses. MCP JSON responses send `Cache-Control: no-store, no-transform`. The header stops edge compression, which could end a body that the Worker errors at its lease deadline as a short 200 (observed 2026-11-10). A body that a lease deadline stops errors the response stream. It never ends as a clean short body.

Each successful read keeps one durable admission through response production and cleanup. Metadata responses demand one bounded batch at a time. Response encoding never creates a complete escaped inline string or JSON page. Cancellation joins started RPC, storage reads, and cleanup before physical ownership ends. Unknown authority results keep the original admission deadline. Producer EOF does not prove client receipt or native release.

Body-bearing mutations and MCP envelopes share one 64,000,000-byte pool. Ordinary REST bodies reserve 8,000,000 bytes. Heading-append bodies reserve 32,000,000 bytes.

MCP reserves `4,000,000 + 8 × B + 128 × min(B, 65,536)` bytes, where `B` is the checked wire-byte upper bound. A maximum 6,100,000-byte envelope reserves the full 64,000,000-byte pool. An absent Content-Length uses that maximum bound.

A valid Content-Length limits streamed bytes before decoding or parsing. MCP reservations include nested read and mutation data, without a second byte charge. Body counts remain independent of byte ownership.

Eight MCP envelopes can run at the same time if their bytes fit. MCP admission waits at most 2,000 ms, with at most 30 queued requests and no queued body demand. Release wakes eligible requests in FIFO order, but a large request cannot block smaller requests that fit.

A full logical MCP read pool returns `Retry-After` from its earliest active lease deadline. The estimate uses whole seconds rounded upward, bounded from 2 through 60. This estimate does not predict physical-byte release.

Unknown physical-byte completion returns `Retry-After: 2`. Logical read expiry does not establish physical completion. Durable authority retry values stay unchanged.

A Vault Durable Object call that the platform refuses as overloaded (`overloaded === true`, for example "Durable Object is overloaded. Requests queued for too long.") returns `429 admission_limited` with `Retry-After: 5` on REST. An MCP tool result carries the `admission_limited` tool error. An overload in the MCP request epoch check returns HTTP 429 with `retry-after: 5`. The Worker does not retry the call. The platform does not promise that a refused call never reached the object. Every path therefore keeps the durable admission of an overloaded call uncertain, never settled, with its original deadline, and mutation retries stay conditional on the observed revision. Other unknown RPC failures remain `500 internal_error`. The plugin retries the refusal after the larger of its backoff and `Retry-After`.

The plugin treats a 2xx response whose body is not valid JSON as a truncated transfer. It raises the retryable network failure class, so status reports a network failure and the next cycle retries. A valid JSON body that fails its schema stays a protocol fault.

Byte ownership continues through operation cleanup and response production. Timers serve only active leases, waiters, and bounded cleanup. Completed owners leave no polling, alarms, or agent-only idle timers.

The combined application reservation ceiling is 82,000,000 bytes, including the separate 18,000,000-byte REST read pool. This leaves 46,000,000 bytes within a conservative 128,000,000-byte isolate limit. These reservations cover selected application data, not the complete runtime heap.

OAB-53 measured isolate memory on 2026-11-10. In local workerd with a 128 MB V8 heap cap and the Worker and Vault Durable Object in separate isolates, the REST, MCP, upload, slow, and cancel workloads ran at concurrency 1 through 12 without isolate failure, workerd exit, or 5xx. Admission returned 429 at some levels. The stalled-read phase held 4 REST and 8 MCP reads past the reclaim grace. Peaks were 57.7 MB heap used and 90.4 MB heap plus ArrayBuffer backing stores in the Worker isolate. In the Vault isolate they were 118.0 MB and 132.1 MB, because its heap fills to the cap before collection. After collection the heaps held at most about 33 MB (Worker) and 25 MB (Vault).

Production on Workers Paid (Worker 1.0.4, `limits.cpu_ms` 30,000) showed no memory failure up to concurrency 12. The first production limit was the single Vault Durable Object request queue, not isolate memory. Production telemetry gives only invocation outcomes. In production, native stream buffers, transport-retained RPC results, and native response fragments stay unmeasured. OAB-6.8.2 stays deferred until Cloudflare exposes isolate memory telemetry or an owner-approved workload can observe native memory categories. The 128-byte structural allowance is an estimate, not an object-size guarantee. Profile again before another concurrency increase or after an exceeded-memory event.

Body ≤ 26 MB (25 MB blob + headers). Manifest page ≤ 256 rows. Feed page ≤ 1,000 entries. Search ≤ 50 results. Range reads ≤ 1 MB per response. Concurrency per client: the plugin runs at most 4 in-flight requests; the Worker returns `429` with `Retry-After` above 16 concurrent requests per client.

## 7. Plugin

Single codebase for Desktop and mobile (`isDesktopOnly: false`, `minAppVersion: 1.13.0`). No Node or Electron APIs, except one guarded read of the desktop host name for the device name (§7.1). Network via `requestUrl`.

### 7.1 Per-device state

Device authority stays outside `data.json`, which iCloud syncs between devices:

- **Credentials**: OAuth tokens in `app.secretStorage` when available on the device (Obsidian ≥ 1.11.4); otherwise `app.saveLocalStorage` with a visible "Tokens stored unencrypted on this device" status. Verified per platform in F3 and F5. `data.json` holds only shared non-secret settings: the server URL and the coexistence flag.
- **Device name**: The plugin stores the device name in `app.saveLocalStorage` under `vaultwire:device-name:v1` as `{ name, source }`, where `source` is `edited` or `computed`. The name is the OAuth `client_name` at registration (the console shows `Obsidian · <device name>`) and the label in conflict copy names (§7.6). The plugin computes the name once and then keeps it, so a device never renames itself. Resolution order: a hand-edited name; a stored name that is not an old default (`Obsidian mobile`, `Obsidian desktop`); the Obsidian Sync device name (`app.internalPlugins.plugins.sync.instance.deviceName`) when not empty; on desktop the Node `os.hostname()` without a trailing `.local`; on Android the Capacitor `Device.getInfo()` `name`, then `manufacturer` and `model`; on iOS and iPadOS the Capacitor `name` when it is not generic (`iPhone`, `iPad`, `iPod touch`), else a marketing name from a small table of model identifiers, else `<family> (<identifier>)`; last, a platform label and four random hexadecimal characters, for example `iPad · a1b2`. Each of these APIs is undocumented and guarded: a missing API, an exception, or a Capacitor call that takes more than 2 seconds moves to the next step. The plugin ignores a `deviceName` in `data.json`, because iCloud can copy it from another device, and writes the old value back unchanged for older plugin versions. Names are sanitized: format, private-use, and unassigned code points are removed, control characters become spaces, `/ \ : * ? " < > | # ^ [ ]` become `-`, white space collapses, and the name holds at most 80 UTF-16 code units. The settings page shows the name read-only with an **Edit name** action; an edited name is stored with `source: edited`.
- **Server URL**: The setting stores the canonical HTTPS service origin, which is also the OAuth resource. The plugin adds `/v1` to each API request. The settings field shows `<origin>/v1`. Input with or without a trailing `/v1` or slash is normalized to the origin before the origin check.
- **Settings tab interface**: The tab shows a status area with the sync state, the device name and the actions Pause or Resume, Sync now and Reconnect. Three sections follow: Connection, Sync and Categories. The selected section and each open file list stay open after a status refresh. The texts follow the Obsidian language. English is the default, and Spanish is available. The engine identifiers of attention reasons stay in English in logic and in storage. The `Theme` control stores the theme of this device in `app.saveLocalStorage` under `vaultwire:theme:v1`, not in `data.json`. `Match Obsidian` is the default and follows the Obsidian theme. The plugin ships `styles.css`. Each rule of this file starts with the class `vaultwire-ui`, so the file does not change Obsidian or another plugin.
- **Settings sync**: Every device opts in separately. The master setting `Sync settings categories` defaults off. Category switches default on behind the master. These selected files sync as exact-byte blobs through adapter access, including files absent from the Vault index. Raw create and modify events capture existing selected files; missing paths never create delete intent. Settings consent and category switches use `app.saveLocalStorage`, not `data.json`. A shared `enabled: true` value never grants device consent. Scope expansion saves a full-manifest hydration duty with the local policy before new work. This duty survives Pause, disconnection, suspension, interrupted persistence, and restart. Recovery completes a fresh full-manifest pass before normal event admission, scans, publication, or feed work. An old-scope checkpoint cannot replace this pass. Incomplete traversal or failed completion persistence retains the duty. Immutable sent-operation retries can resolve traversal blockers. Queued dispatch still waits for complete hydration. This contract supersedes the historical `.obsidian/` settings non-goal in §1.2.

| Setting | Default | Included paths relative to `.obsidian/` |
| --- | --- | --- |
| Master | Off | Gates all settings categories |
| Appearance | On | `appearance.json`, `themes/**`, `snippets/**` |
| Core | On | `app.json`, `core-plugins.json`, `hotkeys.json`, `types.json` |
| Community plugins | On | `community-plugins.json`, `plugins/*/manifest.json`, `plugins/*/main.js`, `plugins/*/styles.css`, `plugins/*/data.json` |
| Always excluded | N/A | `workspace*.json`, `plugins/vaultwire/**`, `cache*`, `graph.json`, `plugins/*/node_modules/**` |

Excluded paths stay excluded under every switch combination. This selected-settings exception overrides §7.8's blanket `.obsidian/**` exclusion only for the listed included paths. Preserve different local bytes as visible conflict copies under `Vaultwire settings conflicts/`, outside `.obsidian`. Every settings conflict copy uses a sync-supported extension. Unsupported extensions gain `.txt`, including `.js`, `.css`, and `.woff2`. Extensionless files gain `.txt`. Global `.DS_Store` and `*.icloud` exclusions also apply inside selected settings trees. Vaultwire exclusion uses the canonical case-folded path identity. Enumeration prunes excluded dependency, cache, and irrelevant trees. A change to a community plugin's `data.json` needs that plugin to reload or Obsidian to restart. An enabled-plugin list change needs a vault reload or Obsidian restart. Changes to Vaultwire plugin settings need the plugin to reload or Obsidian to restart.

Automatic settings installation uses a pre-write target stat, an adapter write, and a hash-checked read-back. Observed competing versions remain visible as conflict files, with attention status. This guarded write is not atomic. A local version can appear after the last observation and disappear under the adapter write before any read observes it. The plugin cannot detect or recover that unobserved version. Creation and replacement both retain this race. This owner-approved limit overrides claims of complete collision protection for settings adapter writes. No manual-placement fallback applies.

- **Sync state** in `app.saveLocalStorage`, one JSON document, written atomically as a whole and read back after each write; a failed write puts the plugin in *attention* and stops publishing until it succeeds:
  - `device_id`, `client_id`, `epoch`, `cursor` (last applied `seq`)
  - `base[path] = {rev, hash}` — the exact server state this device last acknowledged per path
  - `pending_ops[]` — queue of outgoing operations: `{key (UUIDv7), op, path, to?, precondition, payload_hash, payload_ref, created_at, attempts, state ∈ {queued, sent, resolved}}`. **Before** an op leaves `queued`, its bytes are copied to `.vaultwire/pending/<key>` (excluded from sync) and verified by hash; `payload_ref` points there. A `sent` op is immutable: it is removed only on a receipt or an explicit rejection, and a newer edit of the same path becomes a new `queued` op behind it. Only `queued` ops can be replaced.
  - `pending_apply[]` — in-progress incoming applications (§7.5) for crash recovery: `{path, R, step, conflict_path?, conflict_hash?}`
  - `expected_writes[path] = hash` — echo suppression for writes the plugin itself is about to make (§7.5); never used as confirmed state
  - `attention[]` — items needing the owner

### 7.2 Enrollment

1. Owner opens Settings → Connect. Plugin opens the browser to `/authorize` (PKCE). Owner authenticates through Cloudflare Access, names the device, and approves all three scopes.
2. Callback via `obsidian://vaultwire/callback?code=…` (works on mobile). Plugin exchanges the code, stores tokens, registers in `clients`.
3. Plugin fetches `/v1/vault`. Three cases:
   - **Server empty, local has content** → first device: upload all in-scope files with `If-None-Match: *`; record bases; show progress per file.
   - **Server has content, local empty** → hydrate (§7.3).
   - **Both have content** → per path: equal hash → record base; local only → upload; remote only → download; both and different → Option B: write remote at path, save local as conflict copy (§7.6). No file is overwritten or deleted without its conflict copy.
4. Enrollment is resumable: every step writes state; restart continues.

### 7.3 Hydration and full reconciliation

Used on first enrollment, after `epoch_mismatch`, after `cursor_expired`, and on demand ("Rebuild local index"). **On an epoch change every `base` entry is stale**: the comparison below uses hashes only, never `rev`, and each `base[path]` is rewritten with the new epoch's `rev`; `expected_writes`, `pending_apply` and the feed cursor are discarded; `pending_ops` from the old epoch are moved to *attention* (their preconditions no longer exist). Locally changed files become conflict copies, never losses.

1. `GET /v1/manifest` page by page. Record `epoch` and `head_seq` from page 1. Rows carry their own `seq`.
2. For each row: compare `(local hash, base hash, row hash/deleted)` with the apply rules (§7.5). Content is fetched **pinned by `rev`** (`/v1/files/path?rev=R`); on `410 revision_pruned`, fetch current and treat its `rev` as the row's.
3. Rows with `seq > head_seq` are applied anyway; the feed will revisit them idempotently (same `rev` → no-op).
4. Set `cursor = head_seq`. Resume the feed.
5. Tombstones are kept forever in `files`, so a path present in `base` is always present in the manifest, live or tombstoned. A tombstoned row is a confirmed remote delete; absence is never used as evidence.

### 7.4 Triggers and polling budget

Pull and push run from one serialized loop:

| Condition | Interval |
| --- | --- |
| Window focused and a local edit in the last 5 minutes | 15 s |
| Window focused, idle | 60 s |
| Window hidden / app unfocused | 300 s |
| App suspended (mobile) | none; runs on resume |
| Local vault event (`create/modify/delete/rename`) | push after 2 s debounce |
| Plugin load, `visibilitychange` to visible, "Sync now" command | immediately |

Budget (*measure* in F4): three devices focused-active 8 h/day for 30 days → 3 × (8 × 3600 / 15) × 30 = 172,800 DO requests/month, 17% of the 1 M included. Realistic usage is far lower. Each poll is one `GET /v1/changes`.

#### Background sync proposal decision (2026-12-01)

The owner recorded two observations:

- An awake Mac with Obsidian minimized received a new MCP note after 73 seconds.
- An edit to an existing note appeared on the iPhone about one second after Obsidian resumed.

Neither observation proves that sync runs while Obsidian is suspended. These timings do not set a sync deadline.

The fresh-note failure was a link-opening race. OAB-71 fixed it in the plugin's `vaultwire/open` action.

If the note is missing, the action waits for workspace and sync readiness, then requests a normal serialized sync cycle.
It waits for the note at the exact requested path and opens it only if it appears before the request expires.

See the [owner's physical iPhone acceptance result](open-after-sync-rollout.md#physical-iphone-result) for the deployed HTTPS link.

The owner completed the proposal review and cancelled all four implementation phases under this proposal:

- A: Desktop background sync changes.
- B: Mobile lifecycle changes.
- C: WebSocket notification.
- D: Native research.

No phase shipped under this proposal. The polling and resume policy above and the WebSocket deferral in §16 stay unchanged.

### 7.5 Applying a remote change (conditional apply, R1/R3)

Entries are applied in `seq` order. **A `put`/`delete` entry whose `rev` is not greater than `base[path].rev` is ignored** (already applied or superseded: hydration may have applied a newer revision before the feed replays an older one). **A `rename` entry is resolved per side**: the source side (`from_path`, tombstone `from_rev`) is pending only if `base[from]` exists **and `base[from].rev < from_rev`** (a live or deleted base at a higher revision is newer than this rename and is left alone); the destination side (`path = to`, `to_rev`) is pending if `base[to]` is absent or has `rev < to_rev`. Hydration may have read `from` before the rename and `to` after it, leaving only the source side pending. Then:

| Pending sides | Local state | Action |
| --- | --- | --- |
| both | `from` clean, `to` absent | `vault.rename(from, to)` without link rewriting; confirm; `base[to] = {to_rev, hash}`, `base[from] = tombstone(from_rev)` |
| both | `from` dirty or `to` present | treat as the conflict rows below, then fetch `to` by `to_rev` |
| source only | `from` clean | trash `from`; `base[from] = tombstone(from_rev)` |
| source only | `from` dirty | conflict copy of `from` (§7.6), then trash `from` |
| destination only | `to` absent or clean | fetch `GET /v1/files/to?rev=to_rev`, write via `process`; `base[to] = {to_rev, hash}` |
| destination only | `to` dirty | conflict copy of `to`, then write fetched bytes |

For the remaining `put`/`delete` entries, with `L = local hash`, `B = base[path].hash`, `R = entry hash`:

| Local vs base | Remote | Action |
| --- | --- | --- |
| `L == B` (clean) | put | Apply remote bytes at path (atomic, below); `base = R` |
| `L == B` | delete | Move local file to `.trash/` (Obsidian trash, excluded from sync); `base = tombstone` |
| `L == R` (already identical) | any put | Only update `base = R`; no write, no conflict |
| `L != B` (dirty) and `L != R` | put / delete / rename | **Conflict, Option B** (§7.6) |
| path absent locally, no base | put | Create. If a local file exists with the same `path_key` but different `path` → `path_collision` locally: save remote under conflict-copy name and mark *attention* |

**Atomic apply for text** (R3): use `app.vault.process(file, current => current_hash == B ? remote_text : current)`. The hash check happens inside Obsidian's read-modify-write; if the callback sees different bytes, nothing is written and the entry is re-evaluated as dirty (its current local bytes become the conflict copy, §7.6).

**Echo suppression is separate from confirmed state.** Before writing, the plugin records `expected_writes[path] = R`. A `modify` event whose file hash equals `expected_writes[path]` is consumed as an echo and not published; any other hash is a genuine edit and is queued. `expected_writes[path]` is cleared when the apply completes or aborts. **`base[path]` advances to `R` only after the effect is confirmed** (the `process` callback returned `remote_text`, or the read-back hash equals `R`). If the callback refused, `base` is unchanged, so the entry is **not** discarded by the `rev ≤ base.rev` rule; it is re-evaluated against the dirty state.

**Blob apply** (binaries and oversized `.md`/`.canvas`): Obsidian offers no atomic read-modify-write for binaries. Procedure: `stat` (mtime, size) → read → hash check against `B` → **re-`stat` immediately before writing; any change aborts and re-evaluates the entry as dirty** → copy the bytes just read to `.vaultwire/pre-apply/<hash>` (durable, excluded from sync) → `modifyBinary` → read back and verify `R` → only then `base[path] = R`. The remaining window spans the second `stat`, the durable pre-apply copy and the write itself, up to 25 MB of I/O. A user write landing inside it is lost from disk, but the bytes we read are preserved in `pre-apply` for 7 days. **This residual window was explicitly approved by the owner (§17.1).**

**Durable ordering** (R1): for every apply, `pending_apply` records `{path, rev R, step}` before the first local effect and is cleared after `base`/`cursor` are persisted. On restart, each `pending_apply` is resumed from its step; conflict copies are checked by name and hash before being rewritten.

### 7.6 Conflict handling (Option B execution)

Trigger: a dirty local path meets a confirmed remote put/delete/rename, or a `PUT`/`DELETE`/`rename` gets `412`.

Conflict copy name: `<stem> (conflict <device-name> <YYYY-MM-DD HHmm> r<R>).<ext>`, where `R` is the remote rev that caused it. The name is **deterministic** for (path, R, device): a retry finds the existing copy, verifies its hash, and does not create another.

Order of effects, each step durable before the next:

0. Read the **current local bytes** `L` and compute `conflict_path` from (path, R, device). Record `pending_apply {path, R, conflict_path, conflict_hash: hash(L), step: 'named'}` **before any write**. All later comparisons in this conflict use `L`, never the old base.
1. Write `L` to `conflict_path` with `vault.create`. If the path already exists: hash equal to `conflict_hash` → reuse it; **any other hash → never overwrite**: the item goes to *attention* ("conflict copy was edited before the sync finished") and the apply stops for this path until the owner resolves it. Read back and verify.
2. Set `step: 'copied'`.
3. Apply the remote state at `path` (put → `process` with hash check; delete → trash; rename → see §7.5). Under rename/edit: the pending bytes are already safe in the conflict copy at step 1; `to` receives the bytes fetched by `GET /v1/files/to?rev=to_rev`, never the pending local edit; local `from` is trashed.
4. Set `base[path]` (or `base[to]`) to `R`; set `base[conflict_path]` absent so the copy is published as a new file by the normal push.
5. Clear `pending_apply` and `expected_writes[path]`; mark the original pending op (if any) as resolved with reason `conflict`. On restart at any step, the recorded `conflict_path`/`conflict_hash` make the resolution idempotent.

The conflict copy is an ordinary file. It syncs everywhere, can be edited on any device, and if edited concurrently gets its own conflict copy. No name-pattern special-casing exists in the synchronizer.

Pending `DELETE` meets remote put (412): the delete is dropped; the remote bytes are applied at `path`; *attention* item "your delete of X was cancelled by a newer edit". Pending `rename X→Y` meets remote put on X (412): the rename is dropped; remote bytes applied at X; if local Y exists with hash equal to the old base of X, Y is moved to trash (it was only the moved copy); otherwise Y stays as an ordinary new file.

Identical bytes on both sides with different `rev` never produce a conflict (§7.5 row `L == R`).

### 7.7 Publishing local changes

- Change detection: vault events plus a startup scan comparing hashes to `base`. Changes are queued as `pending_ops` with a UUIDv7 key, `payload_hash`, and a durable payload reference (§7.1). A later edit of the same path before send replaces the op with a new key.
- `put` uses `If-Match: "<epoch>.<base.rev>"` or `If-None-Match: *` when no base. `delete` and `rename` are published **only from Obsidian `delete`/`rename` events** while the plugin is running (and, in coexistence mode, only after owner confirmation, §7.10). A file found missing at startup with a known base is **restored from the server**, never published as a delete.
- On `412`: §7.6. On `409 path_collision`: *attention* with the existing path. On `413`: *attention* "note too large to sync as text". On network error: retry with the same key, exponential backoff 2 s → 5 min, honoring `Retry-After`. On `operation_expired` or `idempotency_mismatch`: *attention*, no automatic retry.
- Receipt handling: on `2xx`, `base[path] = {rev, hash}`, remove the op. The response `seq` is not used to advance the cursor; the feed does that, and re-reading our own change is a no-op by hash.

### 7.8 Scope

Included: `**/*.md`, `**/*.canvas`, `**/*.base`, and attachments with extensions `png jpg jpeg gif webp svg pdf mp3 m4a wav mp4 mov webm json csv txt` up to 25 MB. Base files use existing conditional text/blob sync. Old plugin versions exclude `.base` files, so every device needs the updated plugin to sync them. Excluded always: `.obsidian/**`, `.trash/**`, `.vaultwire/**`, `.DS_Store`, `*.icloud`, any path failing §5.1. The panel lists excluded and unsupported files on demand; the status never says "synced" while an in-scope file is pending, failed or in *attention*.

### 7.9 Status model

States shown per vault and per path in plain language: `disconnected`, `syncing`, `settled`, `pending`, `attention`, `revoked`, `paused`. The plugin does not show backup progress. The owner console lists completed packed snapshots under §11. `settled` requires: empty `pending_ops`, empty `pending_apply`, `cursor == head_seq` at last poll, state persisted. Every *attention* item has a reason code, the path, and one safe action (open, restore, keep both, dismiss). Controls are keyboard-operable, labelled, and do not rely on color alone.

### 7.10 Coexistence mode (phase F4)

A setting the owner turns on while iCloud still syncs the same live vault and the plugin runs only on the Mac:

- Local `delete` and `rename` events are **queued for owner confirmation** in the panel; never auto-published. iCloud eviction and placeholder churn therefore cannot publish destructive operations.
- `*.icloud` placeholders are excluded; a path that flips to a placeholder is treated as "unavailable", not deleted.
- Pause and exit: *Pause* stops publishing and applying but keeps queues; *Exit coexistence* requires an empty confirmation queue and either disabling the plugin or turning the mode off for cutover.
- Residual risk disclosed in the panel: iCloud and the user still write the same files; a concurrent iCloud write during an apply is handled by the hash check for text and is best-effort for binaries.

## 8. MCP server

Transport: Streamable HTTP at `/mcp`. Auth: Bearer token from §9 for the protected resource `<SERVICE_ORIGIN>/mcp` (§9.1). The resource metadata (RFC 9728) for `/mcp` is at `/.well-known/oauth-protected-resource/mcp`. A token-validation `401` from `/mcp` names that URL in `WWW-Authenticate`. A `401` for a revoked or unregistered grant has no challenge. The authorization server metadata (RFC 8414) is also published. Every tool result includes the current `epoch`; `create_note` and `append_to_note` require it as an argument because they carry no `etag`. `append_under_heading` requires the exact `etag` from the observed note revision. Server `instructions` (sent in `initialize` and in `server/discover`, the same text in both eras) describe the vault conventions and the general usage rules: default folder `Agents/` unless the user names another folder, daily log path, frontmatter minimum (`created`, `source`), "search before create", read only the notes that the task needs and prefer `read_notes` batches, "pass `etag` from `read_note` to `update_note` and `append_under_heading`", when a result has `guide` read each guide in its chain in full with `read_notes` before a change there and pass their `guide_token` values in `guide_tokens`, and when `guide.problems` is not empty do not write there and tell the user that the owner must fix the guide (see Folder guides), after a partial edit check `changes` and read the note again when `changes` is absent, replayed, truncated, superseded, or unclear, verify other writes with a new read, on `precondition_failed` read again and merge and never force, "always generate a fresh `idempotency_key` for each append and reuse that key only when retrying the same request" (a key is 8 to 128 code points, for example a UUID; receipts last 30 days), when a write result fails output schema validation read the note before a retry with the same key and arguments and then ask the user to start a new session, ask the user before a delete or a bulk move, recover with `get_history` and `restore_note` (with `as_conflict_copy: true` when the note still exists), use only the `url` that a tool returns and give the path when there is none, check Base YAML with `validate_base` before a Base write, and the `vaultwire` skill has the full workflows when the client loads skills. The text stays at most 2,048 characters (OAB-83), and a test enforces that bound.

Protocol eras (OAB-89): `/mcp` serves two protocol eras on one endpoint. The 2025 era (2025-11-25, 2025-06-18, 2025-03-26, and the older versions that the SDK accepts) uses the `initialize` handshake and keeps its earlier behavior. The 2026 era (2026-07-28) has no `initialize` and no session. Each request carries the per-request `_meta` envelope (`io.modelcontextprotocol/protocolVersion`, `clientInfo`, `clientCapabilities`) and the `MCP-Protocol-Version`, `Mcp-Method`, and `Mcp-Name` headers. The Worker routes on the envelope claim in the body, after the bounded body read. A request without the claim is 2025-era traffic. A request with the claim takes the 2026 path. Both eras pass the same gates in the same order: method, Origin, media type, Accept, bearer token and its `401` challenge, scope, envelope size, admission, epoch and revocation, body limits, mutation scope, and the MCP read slot. Tool results, tool errors, receipts, and the `epoch` member are the same in both eras. A 2026 result also has `resultType: "complete"` and the server identity in `_meta["io.modelcontextprotocol/serverInfo"]`.

2026 era rules: `server/discover` returns `supportedVersions` (`["2026-07-28"]`), `capabilities` (`tools.listChanged` is `false`, because the tool list is fixed for one deployment), `instructions`, `ttlMs`, and `cacheScope`. `server/discover`, `tools/list`, and the other cacheable results use `ttlMs: 0` and `cacheScope: "private"`. A missing or wrong `Mcp-Method`, `Mcp-Name`, or `MCP-Protocol-Version` header gets `400` with JSON-RPC `-32020` (`HeaderMismatch`). A claim that names an unsupported revision gets `400` with `-32022` and the supported versions in `error.data.supported`. A malformed envelope, or a `2026-07-28` header without the envelope, gets `400` with `-32602`. An unknown method gets `404` with `-32601`. `/mcp` does not serve `subscriptions/listen`: it gets `404` with `-32601`. A notification gets `202`. `GET` and `DELETE` get `405` with `Allow: POST` in both eras. A request without the envelope claim and with an unknown `MCP-Protocol-Version` header keeps the 2025 answer `400 {"error":"unsupported_protocol_version"}`, so a client that probes with a non-JSON-RPC body falls back to `initialize`.

Skills (OAB-83): a 2026-era server implements the MCP skills extension (SEP-2640, extension id `io.modelcontextprotocol/skills`, SDK `@modelcontextprotocol/server/ext/skills`, marked experimental). It serves one skill, `vaultwire`, with two files: `skill://vaultwire/SKILL.md` (core rules, tool map, and workflows) and `skill://vaultwire/references/failures.md` (failure codes and recovery), which `SKILL.md` links with a relative Markdown link and the client loads on demand (OAB-103). The source files are `apps/worker/skills/vaultwire/SKILL.md` and `apps/worker/skills/vaultwire/references/failures.md`. The Worker bundles their text with a Wrangler `Text` module rule and loads one strict catalog per isolate, so the served files equal the repository files. `server/discover` then declares `capabilities.extensions["io.modelcontextprotocol/skills"]` (`{directoryRead: true}`) and `capabilities.resources` with `listChanged: false`, because the skill list is fixed for one deployment. The server answers `skills/list`, `skills/get`, `resources/list`, `resources/read`, `resources/templates/list` (the `skill://{+path}` template), and `resources/directory/read`. Skill results use `ttlMs: 0` and `cacheScope: "private"`. The 2025 era gets no skills: `extensions` does not exist in the 2025 schemas, its capabilities stay `{tools: {listChanged: true}}`, and `skills/list` gets `-32601`. Skills requests are ordinary `/mcp` requests, so they pass the same gates as tools (Origin, bearer token and its `401` challenge, any vault scope, admission, epoch and revocation). There is no new route, no new scope, and no anonymous path. Skills are optional: if the catalog does not load, or if the extension attach fails, the Worker writes one `console.error` JSON line `{"event": "mcp_skills_unavailable"}` without a message, path, or content, serves tools on a server without the extension and without `resources`, and keeps that result for the isolate life. Clients that support SEP-2640 can load the skill; other clients use the tools and the server `instructions`.

Server branding (OAB-80): `initialize` returns `serverInfo` with `name` `vaultwire` and `version` `1.0.0`. The other `serverInfo` fields depend on the negotiated protocol version, so an older client never gets a field that its version does not define. Version 2025-06-18 adds `title`. Version 2025-11-25 and later also add `description`, `websiteUrl`, and `icons`. Version 2025-03-26 and older get only `name` and `version`. The 2026 era sends the 2025-11-25 field set in `_meta["io.modelcontextprotocol/serverInfo"]` with the same branding rules. The default `title` is "Vaultwire". The default `description` is "Your Obsidian vault as long-term memory for AI agents. Search, read, and write notes with revision-safe edits, history, and restore. Agents keep their memory and daily logs under Agents/." The optional Worker vars `MCP_SERVER_TITLE` and `MCP_SERVER_DESCRIPTION` replace these defaults. The Worker trims each value. An empty value, a whitespace-only value, a title longer than 100 UTF-16 code units, or a description longer than 500 UTF-16 code units uses the default, so a bad value never blocks `/mcp`. The Worker does not log these values. `name` never changes. When `SERVICE_ORIGIN` is set, `websiteUrl` is `SERVICE_ORIGIN` and `icons` has two entries: `<SERVICE_ORIGIN>/favicon.png?v=1` (`image/png`, `512x512`) and `<SERVICE_ORIGIN>/favicon.svg?v=1` (`image/svg+xml`, `any`). The `v` value changes when the icon bytes change. The server never builds these values from the request `Host`. Without `SERVICE_ORIGIN`, it omits `websiteUrl` and `icons`. The Worker serves `/favicon.png`, `/favicon.svg`, and `/favicon.ico` to `GET` and `HEAD` without authentication, after the `SERVICE_ORIGIN` check and before OAuth (OAB-87). `/favicon.ico` is an `image/x-icon` container with 16, 32, and 48 px PNG frames generated from the brand PNG, for clients that use the domain favicon instead of `serverInfo.icons`; `serverInfo.icons` does not list it. All three responses have `Cache-Control: public, max-age=86400`, `X-Content-Type-Options: nosniff`, a `Content-Length`, and no cookie. The SVG response also has `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`. Only these three exact paths are public. The path match is case-sensitive and ignores the query string. Other methods and other paths get the normal `404`. A client can ignore icons. Branding never relaxes authorization for `/mcp`, `/owner/*`, or `/v1`.

Home page (OAB-88): the Worker serves a public home page at exactly `/` to `GET` and `HEAD`, at the same routing point as the icons. Some clients do not read `serverInfo.icons`. Public reports say that Claude custom connectors ask a favicon service for the connector domain, and that service reads the domain root. `serverInfo.websiteUrl` also points to this page. The page is `text/html; charset=utf-8`. Its `<title>`, meta description, heading, and paragraph show the same title and description as `serverInfo`, HTML-escaped, so `MCP_SERVER_TITLE` and `MCP_SERVER_DESCRIPTION` apply. It links `/favicon.ico` (`16x16 32x32 48x48`), `/favicon.png?v=1` (`image/png`, `512x512`), and `/favicon.svg?v=1` (`image/svg+xml`, `any`) as `rel="icon"`, and the PNG as `rel="apple-touch-icon"`. The page has no script, no cookie, no vault or owner data, and no link to `/owner`. The response has `Content-Security-Policy: default-src 'none'; style-src 'sha256-<stylesheet hash>'; img-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`, `Cache-Control: public, max-age=3600`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and a `Content-Length`. The stylesheet hash is the hash of the one inline sheet, which is the shared sheet of the design system. The page is in a shared cache, so each visitor gets the same bytes. It reads no cookie and no `Accept-Language`, and it sends no `Vary`. It follows the system color scheme and it is in English only. Its only texts are the server title and description, which exist in one language, so a negotiated language would give a page in two languages and divide the cache. `HEAD` returns the same headers without a body. The match ignores the query string. Other methods on `/` and other unknown paths keep the normal `404`. The redirect from `http` to `https` is a zone redirect rule in the separate infrastructure repository. It is not Worker code.

Initialize log (OAB-88): for each `initialize` request that passes authorization, the Worker writes one `console.info` JSON line with `event` `mcp_initialize`, `protocol_version` (the negotiated version), `requested_protocol_version`, `client_name`, and `client_version`. The three client values come from the request. The Worker removes control, format, and line separator characters, trims the value, and keeps at most 80 code points. A missing, non-string, or empty value is `null`. The line never holds a token, grant ID, client ID, user ID, IP address, or vault data. For each 2026-era `server/discover` request that passes authorization and gets a `200` answer, the Worker writes one `console.info` JSON line with `event` `mcp_discover` and the same four fields. It reads the requested version and `clientInfo` from the request `_meta` envelope and applies the same sanitizing. A refused probe (for example `-32020` or `-32022`) and other 2026-era requests write no line.

Write log (OAB-82): for each call of a write tool (`vault:write` or `vault:delete` tool) that passes the scope check, the Worker writes one `console.info` JSON line `{"event": "mcp_write", "tool": <tool name>, "input_bytes": <n>}`. `input_bytes` is the UTF-8 length of the JSON tool arguments. The line has no path, content, ETag, key, or identity (§4.2). Operators compare full rewrites with partial edits through it. It is not a durable counter.

Partial edits (OAB-82): `replace_in_note` and `set_task` send only the edit. The Durable Object reads the current text row inside the commit, applies the pure transform, and publishes an ordinary `put` revision with the agent client id as origin, so the feed, history, and plugin see the same shape as `update_note`. A receipt lookup comes before the ETag check. Only text rows qualify; a note stored as a blob (above 1 MB) returns `415 unsupported_append_kind`.

Edit evidence (OAB-103): `append_under_heading`, `replace_in_note`, and `set_task` return `{epoch, etag, replayed?, changes?}`. A new commit adds `changes`, bounded evidence that the Durable Object builds from the exact published text. It is evidence, not full verification. `changes` is an array with one entry for each edit, in edit order: `{edit_index, match_count, regions, truncated?, superseded?}`. `set_task` and `append_under_heading` return one entry with `edit_index: 0` and `match_count: 1`; its region is the final task line without its line ending, or the appended text. A region is `{offset, length, text, before, after}`: `offset` and `length` are UTF-16 code units in the published note (the `read_note` units), `text` is the range text, and `before` and `after` are up to 64 code points of context; a deletion is a zero-length region with empty `text`, and adjacent deletions of one edit that meet at one final point share one region. `match_count` counts every match. Limits: at most 16 regions for each entry, 64 for each operation, 512 code points for each region (`before`, `text`, and `after` together; the text gets what the context leaves), and 16 KiB for the UTF-8 bytes of the serialized `changes`. An entry that loses a region, or a region text suffix, to a limit has `truncated: true`. When a later edit of the same operation overlaps a kept region of an earlier entry, or covers or touches a kept deletion point, the earlier entry has `superseded: true` and no regions. Tracking holds at most the kept regions, so a one-million-match edit uses the same tracking memory as a sixteen-match edit. A replay of an earlier commit with the same key returns `replayed: true` and no `changes`: the mutation coordinator sets a non-persisted flag on the RPC result, so stored receipts and their byte accounting do not change. Other mutation tools keep the strict `{epoch, etag}` receipt, also on a replay. `changes` is only in `structuredContent`. The text block holds the receipt JSON (`{epoch, etag, replayed?}`) on its first line, and then a summary for clients that show only text (OAB-114): one line for each edit with `match_count` and the `offset` and `length` of each returned region. The summary never holds note text. It says when only region text is cut, when regions are not listed, and when an entry is superseded. The agent reads the note again when `changes` is absent, `replayed` is true, an entry is `superseded`, a `truncated` entry has fewer regions than `match_count`, or the evidence does not show the intended result. A `truncated` entry with one region for each match only has a cut `text` (OAB-112): the server wrote the exact text, so the agent does not read again for that reason alone.

| Tool | Scope | Arguments | Returns |
| --- | --- | --- | --- |
| `list_notes` | read | `prefix?`, `glob?`, `include_large?`, `include_url?` | paths with `etag, size, updated_at, large`, and `url` unless explicitly false. `glob` (at most 256 characters and 16 wildcards) matches the full path: `*` inside one segment, `**` across segments (`a/**/b` also matches `a/b`), `?` one character except `/`, every other character literal and case-sensitive. It combines with `prefix` by AND. The matcher is linear, without backtracking |
| `read_note` | read | `path`, `etag?`, `offset?`, `length?`, `include_url?`, `exclude_frontmatter?` | `content`, `etag`, `truncated`, and `url` unless explicitly false. A supplied `etag` that no longer matches current returns the current `etag` and no content, so fragments never mix revisions. With `exclude_frontmatter: true`, the result adds `body_offset`, the UTF-16 body start in the full note. The server finds it with the frontmatter rule (`---` opening line, `---` or `...` closing line, CRLF, lone CR) in the first 65,536 UTF-16 code units plus 2 units of lookahead; in a longer note a closing line counts only when its terminator starts before unit 65,536. `offset` and `length` stay full-note coordinates: the window is `[max(offset, body_offset), offset + length)` cut to the note length, and an empty window returns `content: ""`. `truncated` is true when body text exists before or after the window. A frontmatter that does not end in that prefix returns `frontmatter_too_large`. The `etag` stays the full-note ETag, and a stale `etag` result has no `body_offset`. Never build an `update_note` from body-only content. With folder guides on: `guide` and, for a full read of a usable guide, `guide_token` (see Folder guides) |
| `read_section` | read | `path`, `heading`, `include_subheadings?` (default true), `include_url?` | `{path, etag, heading, content, range: {offset, length}, url}`. The heading rule is the `append_under_heading` rule: only body headings count. `content` starts at the heading line and ends before the next heading of the same or a higher level (any level when `include_subheadings` is false). `range` is in UTF-16 code units, so `read_note` with that `offset`, `length`, and `etag` returns the same text. `heading_not_found`, `heading_not_unique`, or `result_too_large` when the note has more than 1,000,000 UTF-16 code units (a truncated read) or is stored as a blob whose text is more than 1,000,000 UTF-8 bytes. With folder guides on: `guide`, never `guide_token` |
| `search_notes` | read | `query` (one string or a list of 1 to 5), `limit?`, `include_url?`, `prefix?`, `whole_word?`, `scope?`, `include_heading?` | `[{path, etag, snippet, score, heading?, matched_query?, url}]` unless explicitly false, and `scan_limited` with any filter. `matched_query` appears only for a query list (§10) |
| `query_notes` | read | `prefix?`, `glob?`, `where?`, `properties?`, `sort?`, `limit?`, `cursor?`, `include_url?` | `{rows: [{path, etag, size, updated_at, properties?, url?}], next_cursor?, coverage, errors, changed}`. Selects Markdown notes by typed frontmatter predicates and never returns note bodies (see "Structured queries (OAB-77)") |
| `read_notes` | read | `items: [{path, etag?, offset?, length?, exclude_frontmatter?}]` (1 to 25), `include_url?` | `{items}` in input order: `{index, path, ok: true, etag, content?, truncated, url?, body_offset?, guide?, guide_token?}`, `{index, path, ok: false, code, etag?}`, or `{index, path, duplicate_of}`. Each item follows the `read_note` rules. `batch_budget_exceeded` and `batch_stopped` are batch codes (see "Structured queries (OAB-77)") |
| `create_note` | write | `path`, `content`, `epoch`, `idempotency_key?`, `guide_tokens?` | `etag`. Create-only; `409` if exists (includes existing `etag`); `409 epoch_mismatch` if `epoch` is stale |
| `update_note` | write | `path`, `content`, `etag`, `idempotency_key?`, `guide_tokens?` | new `etag`. `412` with current `etag` (and content, since MCP agents hold `read`) on mismatch |
| `append_to_note` | write | `path`, `text`, `epoch`, **`idempotency_key` (required)**, `guide_tokens?` | new `etag`. `409` on tombstone; `409 epoch_mismatch` if stale; `413` if result > 1 MB |
| `append_under_heading` | write | `path`, `heading`, `text`, exact `etag`, **`idempotency_key` (required)**, `guide_tokens?` | new `etag`, and `changes` or `replayed` (see "Edit evidence"). First trimmed, case-sensitive body heading match outside fenced code. Only body headings count: the scan starts after the leading YAML frontmatter (a first `---` line closed by the next `---` or `...` line, an unclosed block is not frontmatter), so a frontmatter line such as a YAML `# Notes` comment never matches and the frontmatter bytes stay unchanged. `heading` is the heading text without `#` markers. If no heading matches exactly and the text starts with one to six `#` and whitespace, the lookup retries once without that prefix; an exact match always wins. The same rule applies to the REST `:append-under-heading` route, which shares the application function. Missing heading refuses with `heading_not_found` and no revision |
| `replace_in_note` | write | `path`, exact `etag`, either `old_string` + `new_string` + `replace_all?` or `edits: [{old_string, new_string, replace_all?}]` (1 to 50), **`idempotency_key` (required)**, `guide_tokens?` | new `etag`, and `changes` or `replayed` (see "Edit evidence"). The Durable Object applies the replacements in order to the current text at the exact ETag, with exact code-unit matching. `old_string` is non-empty and differs from `new_string`. An item fails with `match_not_found`, or with `match_not_unique` when it matches more than once without `replace_all`. A failure publishes nothing (all or nothing). `412` on a stale ETag, also when another revision publishes between the snapshot and the publication: an edit never applies to a newer revision |
| `set_task` | write | `path`, exact `etag`, either `task` or `block_id`, `done`, `date?` (`YYYY-MM-DD`), **`idempotency_key` (required)**, `guide_tokens?` | new `etag`, and `changes` or `replayed` (see "Edit evidence"). Selects one task list item (`-`, `*`, `+`, `1.` or `1)` with `[ ]`, `[x]` or `[X]`) outside YAML frontmatter and fenced code; fences count only after the frontmatter. `task` must equal the trimmed task text after the marker, the checkbox, every `✅ YYYY-MM-DD` token (at any position), and a trailing `^block-id` are removed (case-sensitive, exact). `block_id` is the id without `^`. `done: true` writes `[x]` and exactly one done date: the first existing `✅` token takes the new date in place and later ones go away, else ` ✅ <date>` goes before a trailing block id. `done: false` writes `[ ]` and removes every done-date token. Without `date` the server uses the UTC date of the commit; the tool description asks agents to pass the local date. `task_not_found`, `task_not_unique`, and `task_unchanged` publish nothing |
| `delete_note` | delete | `path`, `etag`, `guide_tokens?` | tombstone `etag` |
| `get_history` | read | `path` | retained revisions |
| `restore_note` | write | `path`, `source_etag`, `current_etag`, `as_conflict_copy?`, `guide_tokens?` | new `etag`. `412` if `current_etag` is stale |
| `list_bases` | read | `prefix?`, `include_large?` | Base paths with `etag, size, updated_at, large`; no Markdown or Canvas rows |
| `read_base` | read | `path`, `etag?`, `offset?`, `length?` | Raw Base text or a bounded fragment pinned to the current ETag. With folder guides on: `guide`, never `guide_token` |
| `create_base` | write | `path`, `content`, `epoch`, `idempotency_key?`, `guide_tokens?` | new `etag`; create-only at the supplied current epoch |
| `update_base` | write | `path`, `content`, `etag`, `idempotency_key?`, `guide_tokens?` | new `etag`; exact-revision replacement |
| `delete_base` | delete | `path`, `etag`, `guide_tokens?` | tombstone `etag`; requires explicit `vault:delete` |
| `validate_base` | read | `content` | current `epoch`, structural-only validity, and bounded diagnostics |
| `list_attachments` | read | `prefix?`, `glob?`, `include_url?` | `entries: [{path, size, content_type, etag, url?}]` for live files that are not Markdown, Canvas, or Base. The list skips tombstones. `prefix` and `glob` have the `list_notes` meaning and list budget |
| `read_attachment` | read | `path`, `etag?`, `include_url?`, `mode?` (`inline` default, or `url`) | `{path, etag, size, content_type, content_base64, url?}` with the whole file as standard base64. With `mode: "url"`: `{path, etag, size, content_type, download_url, expires_at, url?}` and no bytes, for files up to 25,000,000 bytes. `412 precondition_failed` with the current `etag` when a supplied `etag` is stale; `not_found` for a tombstone; `result_too_large` when the file is above 1,000,000 bytes. PNG, JPEG, GIF, and WebP files also return one MCP `image` content item |
| `upload_attachment` | write | `path`, `epoch`, `content_base64`, `sha256?`, `idempotency_key?`, `guide_tokens?` | `{epoch, etag, size, hash}`. Create-only, with the `create_note` precondition and errors (`path_occupied`, `epoch_mismatch`, `path_collision`). At most 1,000,000 decoded bytes, else `blob_too_large`. `sha256` mismatch returns `blob_integrity_mismatch` |
| `begin_attachment_upload` | write | `path`, `epoch`, `sha256`, `size`, `guide_tokens?` | `{epoch, upload_url, method: "PUT", headers: {X-Content-SHA256, X-Content-Size}, expires_at}`. Create-only at an absent path and the current epoch, with the `create_note` errors (`path_occupied`, `epoch_mismatch`, `path_collision`). `size` is 1 to 25,000,000 bytes, else `invalid_request` or `blob_too_large`. `sha256` is lowercase hex. More than 16 open grants for one client return `admission_limited`. With folder guides on, the folder guide errors apply (`guide_config_invalid`, `guide_unusable`, `guide_required`), at issue and at the `PUT` (§8, Folder guides) |

Tool results: `structuredContent` is the canonical payload. Edit failures carry `edit_index` and `match_count` in `structuredContent` and in the text block. A tool error (`isError: true`) also returns one text block: first line `<code>: <message>`, then the `structuredContent` JSON without its note `content` member (`"content_omitted": true` marks the omission, so a `precondition_failed` text never repeats up to 1 MB of note body), because some clients show only `content` for errors. Mutation receipts (`{epoch, etag}`) also carry their JSON as one text block. A partial-edit receipt carries its receipt JSON and a summary of counts and ranges instead, never `changes` (see "Edit evidence"). Read, list, search, history, and Base validation results keep empty `content` to respect the read byte budgets. Each tool error writes one `console.warn` JSON line with `event`, `code`, and `tool` only. It never includes a path or note content (§4.2). Thrown handler errors are not classified and write no line.

Output schema compatibility (OAB-108): output fields are additive. A new release can add a field to a tool result. The published output schemas in `tools/list` allow unknown properties at every object level, so a client with a cached tool list accepts a result with a new field. Clients must tolerate unknown fields. Input schemas stay strict (`additionalProperties: false`). The server keeps strict Zod result schemas in `packages/protocol` as the canonical contract, and tests parse real results against them. The SDK output check on the server uses the published open schema. The server cannot send `notifications/tools/list_changed`: each request gets a new server on a stateless transport, and no stream stays open across a deploy. The 2025-era `initialize` still advertises the SDK default `tools.listChanged: true`, but the server never sends the notification. So a client sees new tools or fields only after it reloads the tool list, for example when it reconnects.

MCP note read, list, and search results include one optional `url` when `include_url` is omitted or true. Set `include_url` to false to omit the field. The URL format is `{SERVICE_ORIGIN}/open#file={encodeURIComponent(canonicalPath)}`. `SERVICE_ORIGIN` comes from trusted Worker configuration. The server never builds this URL from the request `Host` value. The fragment stays in the browser and does not enter a Worker request. The bridge alone contains the `obsidian://open?file=` action. A returned URL identifies a path, not an ETag or revision. A rename can make the URL point to no note.

The bridge and MCP tools use the same path eligibility rules. A path with a literal `#`, an unpaired UTF-16 surrogate, or a literal percent sequence encoding slash, dot, or backslash keeps its `path` but has no URL. A stale ETag read of a tombstone keeps the existing successful receipt with its current ETag and no content, and omits `url`. Example: `https://vaultwire.mmorillo.dev/open#file=Agents%2FExamples%2FRelease%20Plan.md`. The list still allows at most 256 entries and 65,536 serialized bytes. The budget counts each emitted row, including its URL. If links exceed that budget, the tool returns `result_too_large` without a partial list. Retry with `include_url: false` to request rows without URLs. Base results, HTTP and sync contracts, and mutation receipts do not include these links.

Base paths use the canonical vault path rules and must end in the final `.base` extension (ASCII case-insensitive). Create, update, and validate accept at most 65,536 UTF-8 bytes. Reads retain bounded fragment behavior and can read larger Base files. Create and update check write scope, revocation, and current epoch before bounded structure validation. Base writes preserve raw text, including comments, whitespace, unknown settings, formulas, and view fields. Formula and summary values stay YAML strings, as required by official Bases syntax. Validation checks bounded YAML syntax and known structure only. It does not evaluate filters or formulas, return parsed Base data, or change file properties. Parser limits are 65,536 bytes, 16,384 lexical tokens, 34 stack entries, 32 indicators per line, depth 32, 16,384 syntax nodes, and at most 8 diagnostics of 256 characters. Validation uses `vault:read`, the MCP read slot, and envelope reservation but no durable read admission. There is no `query_base` tool or query engine.

All tools call the same DO operations as `/v1`. A successful mutation enters the feed and reaches every enrolled device by the normal pull, with `origin` set to the agent's client id and shown in the panel. Restore with `as_conflict_copy: true` writes in place at the same path and retains the displaced revision. Base list and read responses transfer durable read ownership through response EOF or cancellation cleanup. Base mutations retain response admissions until EOF or cancellation, and uncertain work keeps its original deadline. Validation has no durable storage owner, but retains the MCP read slot and envelope reservation through EOF or cancellation. Lease expiry follows the shared MCP read deadline policy.

Attachments (OAB-100): an attachment is a file whose path is not Markdown, Canvas, or Base (§5.4), so it is always a blob. The attachment tools stay inside the MCP envelope. `list_attachments`, `read_attachment` in the default mode, and `upload_attachment` add no HTTP route. A Markdown, Canvas, or Base path returns `invalid_request`. `content_base64` must be strict standard base64: the RFC 4648 alphabet, padding, no whitespace, and zero unused bits. Other text returns `invalid_request`. The Worker checks the encoded length before it decodes. The Worker computes the SHA-256 digest of the decoded bytes. The upload then takes the `PUT /v1/files/*path` blob path: authorization, ticket, verified create-only R2 write, and the Durable Object commit. The request envelope reservation covers the body bytes. The receipt fingerprint binds the digest, so the same `idempotency_key` with other bytes returns `idempotency_mismatch`. `content_type` comes from a closed map of final extensions (ASCII case-insensitive), else `application/octet-stream`. It is a hint and is not stored. A read checks the stored size before it reads storage and buffers at most that size. List and read use `vault:read`, the MCP read slot, and durable read admission. Any client with `vault:read` can read any attachment. There is no per-folder access control. Files above 1,000,000 bytes use the transfer URLs below.

Attachment transfer URLs (OAB-100.2): files up to 25,000,000 bytes move outside the MCP envelope through signed one-use capability URLs. `begin_attachment_upload` returns `upload_url` (`<SERVICE_ORIGIN>/v1/uploads/<token>`). `read_attachment` with `mode: "url"` returns `download_url` (`<SERVICE_ORIGIN>/v1/downloads/<token>`). The token is 32 random bytes from `crypto.getRandomValues`, as 43 base64url characters. The Worker stores only its SHA-256 digest (`transfer_grants`, §5.2) and never logs it. A URL lives 10 minutes. `expires_at` is in Unix milliseconds. Without a configured `SERVICE_ORIGIN`, both tools return `not_implemented`. One client holds at most 16 open grants. More return `admission_limited` until the first expires. Expired rows stay in `transfer_grants` until the next grant issue deletes them, so the table holds at most 16 open grants per client plus the rows that expired since the last issue. Transfer URLs appear in Cloudflare Workers Logs when they are used. The one-use rule and the 10-minute lifetime bound that exposure.

The two routes skip OAuth. The provider removes the verified-context headers of the request and ignores any bearer token, so the request acts only as the issuing client. Every other `/v1` route still needs a bearer token. An unknown, malformed, expired, or other-kind token, and a used download token, return the same `404 not_found`. A used upload token replays its stored receipt until it expires. Each use checks the issuing grant again before storage: a revoked grant returns `401 revoked` and a missing scope `403 forbidden_scope`.

Upload: the grant binds the path, the epoch, the digest and the size. The `PUT` takes the `PUT /v1/files` blob path with `If-None-Match: *` semantics, the grant epoch, and an idempotency key derived from the token hash. A byte mismatch returns `422 blob_integrity_mismatch`, and the grant stays open, so the client can retry until it expires. A file created at the path after the grant returns `409 path_occupied`, and the first file stays. A retry after success replays the stored receipt and does not read the body. The Worker marks the grant used after the commit.

Download: the grant binds the exact ETag that the read observed. The `GET` takes the REST read path: durable read admission, the read slot, and exact `Content-Length`. A deleted file returns `404 not_found` and a changed file `412 precondition_failed`. Only then does the grant become used, so a second `GET` returns `404`. The response has `ETag`, `Content-Type` from the extension map, `Content-Disposition: attachment; filename*=UTF-8''<encoded name>`, `Cache-Control: no-store, no-transform`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: default-src 'none'; sandbox`, so a file never renders or runs on the service origin. It serves no ranges. The grant path must be an attachment path (not Markdown, Canvas, or Base) that holds a blob.

### Structured queries (OAB-77)

`query_notes` and `read_notes` are additive read tools with scope `vault:read`. They do not change any other tool, `/v1`, or Bases. Both tools hold one MCP read slot and the envelope reservation until response EOF, like the other read tools.

`query_notes` contract:

- Selection: `prefix` and `glob` have the `list_notes` meaning and combine with AND. Only live Markdown rows count (the final `.md` extension, ASCII case-insensitive). `where` holds 0 to 16 predicates combined with AND. Each predicate names exactly one of `property` (a top-level frontmatter key, 1 to 256 characters) or `field` (`path`, `size`, `updated_at`).
- Operators: `eq` and `ne` take one JSON scalar (a string of at most 1,024 characters, a finite number, a boolean, or `null`). `in` takes 1 to 32 scalars. `exists` takes `true` or `false`. `gt`, `gte`, `lt`, and `lte` take a string or a number.
- Frontmatter: the leading `---` block that closes with a `---` or `...` line (the `read_section` rule). A note without frontmatter has no properties; that is not an error. The Worker parses at most 65,536 UTF-8 bytes with the YAML 1.2 core schema: no custom tags, no aliases, no merge keys, and no duplicate keys. Dates stay strings. A key named `__proto__` is ignored at every level. Other key names, such as `constructor` and `prototype`, are ordinary data: the projection and the result validation read only own keys. Scalar keys become strings, so `1` and `"1"` in one map are duplicate keys. Non-finite numbers (`.inf`, `.nan`) become the strings `Infinity`, `-Infinity`, and `NaN`.
- Types: absent, `null`, and `false` are three states. `exists: true` matches a present key, also an explicit null. `eq null` matches only an explicit null (`key:` or `key: null`). `eq` and `in` compare type and value, so the string `"1"` does not equal the number `1`. For a list value, `eq` and `in` match when one element matches. `ne` is the negation of `eq` and also matches an absent property: `processed ne true` selects absent, null, and false. A client that needs a present value adds `exists: true`.
- Order operators compare numbers numerically and strings by UTF-16 code units. They match only a present value of the requested type. A list or a map never matches them. Equal-format ISO dates are strings and compare in date order.
- Projection: `properties` lists 0 to 32 top-level names. A row gets `properties` only when the list is not empty, and it holds only the present names. A frontmatter `url` stays inside `properties.url`. The row `url` is the canonical bridge URL (§4.3), omitted when `include_url` is false.
- Sort: 0 to 3 keys `{property | field, direction}` (`asc` by default). The order of one key is numbers, then strings, then booleans, then null, then lists and maps. `desc` reverses the value order and also the type ranks, so lists and maps come first and numbers come last. Absent is always last, also for `desc`. A string sort key compares its first 1,024 UTF-16 code units. Ascending path in UTF-16 code units is always the last tie-breaker.
- Page: `limit` is 1 to 100, default 20. A page also ends before its serialized rows (counted without `url`) pass 262,144 bytes, but it always holds one row when any remains. A shorter page with `next_cursor` is therefore normal.
- Errors: a note whose frontmatter fails has one entry `{path, etag, code}` with `frontmatter_invalid`, `frontmatter_too_large`, or `frontmatter_not_mapping`, and it never matches. A block that does not close in the first 65,540 characters of a longer note counts as `frontmatter_too_large`. SQLite counts these characters as code points, and it decides if a note is longer than the window. The result lists at most 20 entries in SQLite binary path order (UTF-8 bytes, so code point order). This order can differ from the UTF-16 order of the row sort. `coverage.errors` holds the full count.
- Coverage: `{scanned, parsed, matched, large_skipped, errors, scan_limited}`. `scanned` counts Markdown text notes inside the scope. `parsed` counts scanned notes without a frontmatter error. `matched` counts notes that pass every predicate, on all pages. `large_skipped` counts Markdown blob notes (above 1,000,000 bytes) inside the scope; they have no inline text and never match. Every result holds `scan_limited`.
- Scan budget: the scan reads the frontmatter head of each note in path order and stops before the note that would pass 8,000,000 UTF-8 bytes of frontmatter. When a note needs the longer window, both its head and its window count, because the scan read both. `scan_limited` is then `true`, the counts and rows cover only the scanned notes, and more notes can match. Narrow `prefix` or `glob`. A result never stops short without the flag.

Execution: the Worker authorizes one body-free read admission (`paths: []`, like `search_notes`) and makes one Durable Object call. The Durable Object checks the ticket and current policy, then runs the whole scan synchronously in one SQLite transaction, so one page sees one consistent snapshot. It iterates the SQL cursor row by row. SQL returns only the frontmatter head of a note that starts with `---`: the text up to the first candidate closing line plus 32 characters, or the first 65,540 characters when no candidate is in that window. The note body never leaves SQLite. SQL also returns whether the head is the whole note, counted in SQLite characters over at most one character past the head. When the head ends inside an open block, the Durable Object reads that note's 65,540-character window once, again with the SQLite whole-note flag. The Durable Object filters, sorts, and pages, and returns only the page. The Worker adds the URLs. There is no index, so there is no backfill, no indexing lag, and no reconciliation after a mutation, rename, delete, or epoch change.

Cursor rules:

- `next_cursor` is base64url JSON `{v, epoch, fingerprint, head_seq, after: {keys, path}}`, at most 32,768 characters. `fingerprint` is the SHA-256 of the canonical query without `cursor`, `limit`, and `include_url`. Pass it back as `cursor` with the same query; `limit` and `include_url` can change.
- A cursor from another query, or text that does not decode, returns `invalid_request`. A cursor from another epoch returns `409 epoch_mismatch` with `current_epoch`.
- Pagination is keyset pagination after `(sort keys, path)`, so a page never repeats a row of an unchanged note. An updated note appears at its current sort position. A deleted note leaves the result. A renamed note leaves its old path and appears at its new path when that path sorts after the cursor.
- `changed: true` reports that the feed head advanced since the first page. A row can then repeat or be missing; restart without a cursor for one consistent set.
- The cursor is opaque but not signed. The fingerprint and epoch checks refuse a cursor from another query or vault generation. A forged position only changes where the page starts inside the caller's own authorized query, and it exposes nothing else.

`read_notes` contract:

- Each distinct item runs through the `read_note` path, so it gets the same admission, epoch, ETag, tombstone, blob, and fragment rules. A later item with the same `path`, `etag`, `offset`, `length`, and `exclude_frontmatter` (absent and `false` are the same value) makes no read and returns `{index, path, duplicate_of}` with the index of the first equal item.
- A read starts only inside a window of four distinct items after the first item that is not yet accounted in input order. So at most four reads run, and at most four finished results wait in memory. Each read settles its admission when its result is in memory.
- An uncertain read (a thrown or lost Durable Object call) keeps its admission row until the admission deadline. After an uncertain read, an overloaded read, or an `admission_limited` refusal, the call starts no more reads. Every distinct item that did not start returns `{ok: false, code: "batch_stopped"}`; retry those items later. So the rows of running reads plus retained uncertain rows stay at most four (§5.2 allows 16 per client).
- An abort starts no more reads and fails the call with `invalid_request`.
- The result keeps input order. A failed item returns its canonical code, such as `not_found` or `result_too_large`, and the other items still return. A scope or revocation failure of any item, or a revoked admission settlement, fails the whole call with that code, as in `read_note`.
- Result budget: 3,500,000 UTF-8 bytes of serialized item results (`JSON.stringify` of each item, so JSON escapes count), counted in input order. The first item past the budget and every later item return `{ok: false, code: "batch_budget_exceeded"}`. A later item that has not started makes no read. Read those items in a new call. Reason: the MCP envelope reservation (§6.5) includes nested read data, and a `read_notes` request is small, so the whole result must fit in the fixed 4,000,000 bytes. The remaining 500,000 bytes cover the result and JSON-RPC wrappers and the small failure items.

Logs: each successful call writes one `console.info` JSON line with `event` `mcp_query`. For `query_notes` it holds `tool`, `scanned`, `matched`, `rows`, and `output_bytes`. For `read_notes` it holds `tool`, `items`, `reads`, `errors`, and `output_bytes`. `output_bytes` is the UTF-8 size of the structured result. For `read_notes` it is the sum of the item sizes that the budget already counted, without a second encoded copy. The line has no path, property name, value, ETag, or identity (§4.2).

Usage examples (synthetic paths):

- Unprocessed open tasks with their due dates: `query_notes({prefix: "Projects/", where: [{property: "status", op: "eq", value: "open"}, {property: "processed", op: "ne", value: true}], properties: ["due"], sort: [{property: "due"}]})`.
- Notes that have a property at all, newest first: `query_notes({glob: "Areas/**/*.md", where: [{property: "reviewed", op: "exists", value: true}], sort: [{field: "updated_at", direction: "desc"}], limit: 50})`.
- Read the selected notes: `read_notes({items: [{path: "Projects/Alpha/plan.md"}, {path: "Projects/Beta/plan.md", offset: 0, length: 4000}]})`, then edit one note at its returned `etag`.

Migration and rollback: no schema change and no new storage. The deploy adds the two tools to `tools/list`. Clients that do not call them see no change. This change alone needs no stored data repair, and a Worker without it only lacks the two tools. But a redeploy of an earlier Worker version is not a recovery path now: an earlier Worker refuses a store with a newer schema (§12, "No rollback"). The recovery is a new release.

### Folder guides (OAB-101)

A folder guide is a note that holds the rules of its folder. Before an MCP client changes a note in a folder with guides, it must prove that it received the current text of each guide. The proof is a server-issued guide token. Folder guides apply to the MCP route only. `/v1` and the plugin never meet them (§9.6).

Configuration: the deployment variable `MCP_FOLDER_GUIDE_NAME` gives the guide file name, for example `AGENTS.md`.

- Unset or empty: the feature is off. Reads return no `guide` and no `guide_token`, and no write meets the gate.
- A valid name is one path segment under the protocol path rules (NFC). It ends in `.md` and holds no `/`. It does not match the conflict copy name format of §7.6.
- Any other value is invalid and fails closed. Every MCP mutation returns `guide_config_invalid`, and reads omit `guide`. The Vault logs one content-free `guide_config_invalid` line and never logs the value.

Guides and chains: a guide is a live note whose last path segment equals the configured name under the protocol `path_key` rules (Unicode normalization and case mapping). A tombstone is not a guide. The guide chain of a path is the list of live guides from the vault root down to the folder of the path. The chain of a guide includes the guide itself. The lookup does one point read on the `files_live_key` index for each folder level, so at most 32 reads for a path of 32 segments. It selects only path, revision, storage kind, and size, and it parses nothing. Each lookup runs inside the same transaction as the read or the write that needs it. Nothing caches a chain across calls or across the items of one batch.

Limits:

- A guide is usable when it is stored inline and its `files.size` is at most 65,536 UTF-8 bytes. Otherwise it is unusable with reason `too_large` or `blob`.
- A chain holds at most 8 guides. When more exist, the chain keeps the 8 guides nearest the root, and the first guide that does not fit gets reason `chain_too_long`.
- So all guides of one path fit in one `read_notes` call: 8 items of at most 65,536 bytes, at most 6 times larger as serialized JSON, inside the 3,500,000-byte batch budget.

Delivery: with the feature on, `read_note`, `read_section`, `read_base`, and each `ok` item of `read_notes` return `guide: {chain: [path, ...], problems?: [{path, reason}]}` when the chain or the problems are not empty. `guide` never holds ETags, tokens, or guide content. A read returns `guide_token` only when all of these are true:

- The tool is `read_note`, or one item of `read_notes`.
- The path is a usable guide, stored as live inline text, and the result holds the full text.
- The request has no `offset`, no `length`, and no `exclude_frontmatter`.
- The request has no `etag`, or its `etag` matches. A stale `etag` result has no content, so it has no token.

The Vault selects the content, the path, and the revision in one transaction. That selection is the delivery record. The Vault signs the record after the transaction, so a concurrent guide change can make the token stale, but old content never proves a newer revision.

Token format: `gt1.<payload>.<mac>`, both parts in unpadded base64url. The payload is binary: 16 bytes of epoch, 8 bytes of revision (unsigned, big-endian), 2 bytes of path length, and the UTF-8 canonical path (at most 512 bytes). The MAC is HMAC-SHA256 with the key of `meta.guide_token_key_v1` (§5.2) over the domain string `vaultwire-guide-token-v1`, a zero byte, the payload, and the caller grant ID as a 2-byte big-endian length and its UTF-8 bytes. A token has at most 766 characters. Decoding is strict: it rejects padding, other characters, a length field that does not match, trailing bytes, and longer tokens. The epoch is in the payload, so an epoch change makes all tokens stale. The key does not rotate.

Write gate: the gate applies to the 12 MCP mutation tools: `create_note`, `update_note`, `append_to_note`, `append_under_heading`, `replace_in_note`, `set_task`, `delete_note`, `restore_note`, `create_base`, `update_base`, `delete_base`, and `upload_attachment`. It also applies to `begin_attachment_upload` and to the signed upload that it issues (see Signed uploads below). Each of these tools takes the optional input `guide_tokens`: at most 8 strings of at most 1,024 characters each. `guide_tokens` is not part of the operation fingerprint, so a retry with the same key and new tokens is the same request. More than 8 tokens, or a token longer than 1,024 characters, fails with `invalid_request` before the replay check. The `rest` route ignores `guide_tokens`.

- Verification: before its transactions, the Vault verifies each token MAC for the caller grant with `crypto.subtle.verify`, at most 8 checks. A malformed token, a bad MAC, a token of another grant, and a repeated token count as absent. The result is a set of verified `(epoch, path, revision)` records.
- Order: in the gate transaction, the checks run in this order. An invalid configuration or a bad key returns `guide_config_invalid` (503). A target path that is a guide path returns `guide_protected` (403). A chain problem returns `guide_unusable` (409) with `path` and `reason` of the first problem. A chain guide without a verified record of the same epoch, path, and revision returns `guide_required` (428) with `missing: [path, ...]`, at most 8 paths. Otherwise the gate passes. Extra tokens are ignored. Errors hold no guide content and no tokens.
- Placement: a replay of a matching retained receipt comes first and returns the original receipt, even after a guide change. A plain write runs the gate in its publication transaction, after the ticket check and before the precondition check. `upload_attachment` also runs the gate in its authorization transaction, after the replay and the ticket check and before the bytes go to R2. So a refused upload stores no bytes. The publication gate stays, because a guide can change during the R2 write. A computed write (`append_to_note`, `append_under_heading`, `replace_in_note`, `set_task`) runs it in the snapshot transaction and again in the publication transaction, each time before the precondition check. Each computation retry runs both again. So one attempt reads at most 2 chains.
- Protected guides: with the feature on, every MCP mutation whose target path is a guide path, live or not, returns `guide_protected`. This includes create, update, append, partial edits, restore, and delete. The owner edits guides in Obsidian. `/v1` and the plugin stay open for that.
- Claims: `guide_required`, `guide_protected`, and `guide_unusable` are definitive. In the refusal transaction, the Vault deletes only the `mutation_claims` row of the exact admission, client, and key, and writes nothing else. The admission row stays until normal response settlement, and that cleanup deletes only by its own admission, so it never removes the claim of a newer request. An immediate retry with the same key can claim it again. `guide_config_invalid` is not definitive and keeps its claim until the deadline.
- Legacy admissions: with `MCP_FOLDER_GUIDE_NAME` set, valid or not, an admission row from before schema 15 (`route` is `NULL`) cannot activate or publish a mutation. It fails with `admission_limited` and `retry_after_seconds` equal to the time left until the row deadline (at least 1). Clients retry with a new admission.

Signed uploads: `begin_attachment_upload` and its `PUT /v1/uploads/<token>` meet the gate as one write.

- Issue: the grant transaction prunes expired grants, checks the policy, runs the gate on `path`, then checks the create-only precondition and the per-client cap. So a caller without tokens learns `guide_required` before `path_occupied`. A refusal stores no grant. When the gate passes, the grant stores the `(epoch, path, revision)` record of each guide in the live chain of `path` (at most 8) in `transfer_grants.guide_records` (§5.2). That is the chain that the caller proved. With the feature off, no gate runs, `guide_tokens` is ignored, and the grant stores an empty record set.
- `PUT`: the upload keeps the `rest` admission route (§9.6). The Vault takes its gate from the stored grant of the URL token, never from the request. The verified records are the stored records, and the gate runs with the same order and errors as above. It runs twice: in the authorization transaction, after the receipt replay and the ticket check and before the bytes go to R2, and again in the publication transaction, after the ticket check and before the precondition. A guide change after issue gives a new guide revision, and a new guide in the chain has no record. Both return `428 guide_required` with `missing`, and nothing is published. An epoch change fails earlier, with `epoch_mismatch` from the policy check before the gate. A deleted guide leaves the chain, and an empty chain needs no record. A refusal deletes only the claim of the grant key `upload-grant:<hash>` (see Claims) and leaves the grant open until it expires. The caller reads the guides again and calls `begin_attachment_upload` for a new grant.
- Legacy grants: an upload grant from before schema 17 has `guide_records` `NULL`, which reads as an empty record set. Its `PUT` publishes only under an empty chain. Under a guarded path it returns `guide_required`. A stored value that is not a valid record list also reads as empty.
- `PUT /v1/files` and the plugin never meet the gate. No `/v1` request can select the grant gate: only the capability route passes the token hash, and only MCP issues upload grants.

Deployment order: deploy the code with `MCP_FOLDER_GUIDE_NAME` unset. The first request upgrades the store to schema 17. Wait longer than the longest admission deadline (60 seconds for a reservation or a ticket; uncertain work keeps its original deadline), so no legacy row can still activate or publish. Then the owner sets the variable as a deployment variable or secret. It is never set in a committed production wrangler file. Rollback: unset the variable. The feature is off at once: no `guide`, no token, and no gate. The column and the key row stay, and the code ignores them while the feature is off. Code is roll-forward only: a Worker built for schema 16 rejects a schema-17 store (§5.2).

## 9. OAuth and authorization

### 9.1 Flows

OAuth 2.1 authorization code with PKCE, implemented by `@cloudflare/workers-oauth-provider`. Dynamic Client Registration (RFC 7591) enabled so ChatGPT, Claude and Claude Code register themselves; pre-registered client ids also accepted. No client-credentials grant. Refresh tokens rotate.

The authorization server issues tokens for two protected resources, and a third when `MEMORY_ENABLED` is `true` (RFC 8707, RFC 9728):

| Resource | Routes | Client | Metadata |
| --- | --- | --- | --- |
| `<SERVICE_ORIGIN>` | `/v1` | Obsidian plugin | `/.well-known/oauth-protected-resource` |
| `<SERVICE_ORIGIN>/mcp` | `/mcp` | MCP clients: Claude Code, Claude web and mobile, ChatGPT | `/.well-known/oauth-protected-resource/mcp` |
| `<SERVICE_ORIGIN>/memory` | `/memory/mcp`, `/memory/v1/` | Memory MCP clients and local memory adapters | `/.well-known/oauth-protected-resource/memory` |
| `<SERVICE_ORIGIN>/console` | `/console/v1/` | Owner memory administration with a bearer token. Plugins before OAB-76.16 use it | `/.well-known/oauth-protected-resource/console` |

The fourth resource exists only when `MEMORY_ENABLED` is `true`. Owner console consent needs a request for exactly `owner:memory` on `<SERVICE_ORIGIN>/console`, from a client whose request redirect and every registered redirect are `DEVICE_CALLBACK_URI`. Any other request for this resource fails with `400`. A request for another resource, the memory resource included, that also asks for `owner:memory` is not refused: the consent page and the grant leave the scope out. The consent records the client at its current generation and keeps its stored name and kind, so the device vault grant of the same client stays valid and the device keeps its name. The token lives 900 seconds and the grant has no refresh token. Each client keeps at most one owner grant: a new owner grant becomes the current one, and the console refuses every older token with `401`. In the same transaction, the Worker removes the client grant record of the previous owner grant, except a record that waits for provider cleanup. After expiry, the owner approves again in the browser. The console accepts a token only while the Vault holds no revocation for its grant (§9.5). So a client revocation stops the owner token at once, before provider KV cleanup. The owner console token fails with `401` on `/v1`, `/mcp` and `/memory`. Vault and memory tokens fail with `401` on `/console`.

Memory consent: a request for `<SERVICE_ORIGIN>/memory` with the `recall` or `adapter` role carries one `vaultwire_remote` query parameter. The Worker normalizes an HTTPS or SSH remote to `host/owner/repo` without credentials. It accepts dotted DNS host names up to 253 characters and rejects IP addresses and local paths. A remote that does not normalize shows a refusal and no approve button. The consent page shows the role and the repository and offers no vault scope. The owner binds the remote to a new project or, as an alias, to an existing active project. A remote that is an active alias of one project cannot bind to another. Each vault allows up to 32 memory projects, including suspended projects. At that limit, a new project gets `project_limit`. A memory token keeps the remote that consent pinned. A renamed remote works only after the owner approves it as an alias. The owner can withdraw an alias and suspend or resume a project in `/owner/memory`.

The plugin sends `resource=<SERVICE_ORIGIN>` in the authorization request, the code exchange, and the refresh. MCP clients send `resource=<SERVICE_ORIGIN>/mcp`, the canonical URI of the MCP server. Each token is bound to one resource. The other resource refuses it with `401 invalid_token`. A grant keeps its resource for its lifetime. A refresh that names the other resource fails with `400 invalid_target`. A resource with another path also fails with `400 invalid_target`. An authorization request without `resource` gets `<SERVICE_ORIGIN>/mcp`, because the plugin always sends its resource. A grant stored without a resource is bound to `<SERVICE_ORIGIN>`.

One-time migration (OAB-79): before this change, every grant was bound to `<SERVICE_ORIGIN>`. The plugin is not affected. An MCP connector that authorized before the change keeps an origin grant. `/mcp` refuses its access token with `401`. Its refresh with `resource=<SERVICE_ORIGIN>/mcp` fails with `400 invalid_target`, not `invalid_grant`, because the origin resource still exists. So the owner must reconnect each MCP connector one time: Claude Code, Claude web and mobile, and ChatGPT. After the reconnection, the refresh works without manual steps.

### 9.2 Owner authentication

`/authorize` and `/owner/*` sit behind **Cloudflare Access** (Zero Trust, free tier) with the owner's identity provider. Access does not cover the bare `/owner`, so a request for it has no Access assertion. The Worker answers `GET` and `HEAD` on exactly `/owner` with a `302` to `/owner/`, with the query of the request, `Cache-Control: no-store`, and no body. The redirect does no Access check and shows no owner data: `/owner/` does the check. Its target is a fixed path on the same origin. The Overview of the owner console is at `/owner/`, and the console never links to `/owner`. The consent page shows client name, redirect URI, and requested scopes. It has no name field: it shows only the scope checkboxes and the Approve and Deny buttons, and the consent POST ignores any `client_name` form field. At approval the Worker derives the stored client name from the registered client and the consent browser. Every naming rule needs all registered redirect URIs to agree. A registration whose only redirect is the Vaultwire plugin callback (`DEVICE_CALLBACK_URI`) gives `Obsidian · <device name>`. A web connector brand (Claude, ChatGPT) needs every registered redirect URI to match an exact redirect URI or a documented path prefix of that brand (ChatGPT `/connector/oauth/`); a `client_name` alone never gives a web brand, and web brands get no platform suffix. A local client (only loopback redirects) gets a fixed brand from its normalized `client_name` (for example Claude Code, Codex, Cursor, VS Code, Gemini CLI) or keeps its own name, plus ` · <platform>` (macOS, iOS, iPadOS, Android, Windows, Linux, ChromeOS) from `Sec-CH-UA-Platform`, else the User-Agent; an unknown platform adds no suffix. Any other registration, including a mix of loopback and remote redirects, keeps its name with no suffix. A missing name becomes `OAuth client`, and so does a name that could pass for a web brand: its case-folded letters and digits, with common Cyrillic and Greek look-alikes folded to Latin, equal or start with a web brand, or it mixes Latin with Cyrillic or Greek letters. Stored names are NFKC-normalized, have no control, format, private-use, or unassigned code points, collapse whitespace, and hold at most 80 UTF-16 code units; the consent page escapes them at render and the console writes them as text. Each consent stores the derived name again; the owner can rename a client in `/owner/clients`. The same consent also stores a client kind from the same registered redirect URIs, again only when all of them agree: every redirect is the plugin callback gives `device`, every redirect is loopback (`localhost`, `127.0.0.0/8`, or `[::1]` over `http:` or `https:`) gives `agent`, and every redirect is a remote `https:` URI (every web brand, and any other remote web client) gives `app`. A mix of these classes, a remote plain `http:` or other custom-scheme redirect, or no redirect stores `NULL`. Each consent replaces the stored kind, and renaming never changes it. The clients screen and its grant list show `device`, `agent`, `app`, or `Unknown` for `NULL`, as text. Clients that consented before version 10 show `Unknown` until they consent again. The kind is a display hint that comes from the redirect URIs that the client registers: it never grants authority, and any client can register the plugin callback. The page keeps `vault:read` selected and mandatory. A requested `vault:write` scope is selected at the start, and owners can clear it. A requested `vault:delete` scope is not selected at the start, and owners can select it. The Worker validates selections against the stored consent request before it creates a durable grant. The Worker trusts the `Cf-Access-Jwt-Assertion` only after verifying it against the Access public keys.

Static pages (OAB-92.2): the consent pages, the refusal page, the message page, `/open`, and `/` use the `@vaultwire/ui` design system through one page shell in `apps/worker/src/transport/pages/`. These pages have no console script. Theme: a registered theme id in the `vw-theme` cookie selects the theme. Without a registered id, the page follows the system color scheme. Language: a registered language id in the `vw-locale` cookie selects the language. Without one, the Worker negotiates `Accept-Language` among English and Spanish, with English as the default. The page sets `<html lang>` and sends `Vary: Accept-Language, Cookie`. The home page is the exception that its paragraph gives. All texts are in one catalog, `apps/worker/src/transport/pages/texts.ts`, and each value from the server or the user is HTML-escaped at render. Each page has `Content-Security-Policy` with `default-src 'none'`, the stylesheet by hash, no script except the `/open` script by hash, `connect-src 'none'`, `base-uri 'none'`, and `frame-ancestors 'none'`. Each page also has `X-Content-Type-Options: nosniff` and `X-Frame-Options: DENY`. A page without a form has `form-action 'none'` and `Referrer-Policy: no-referrer`. A consent page with the decision form has no `form-action` directive. The approval answers the POST with a redirect to the redirect URI of the client, and browsers apply `form-action` to each redirect of a form submission. A browser test showed that `form-action 'self'` blocks the client callback, and that `'self'` plus the callback origin still blocks a second redirect of the client. These controls stay in place of the directive: the page runs no script and its policy allows none, each value of the request is HTML-escaped, `base-uri 'none'` fixes the base of the relative action, the frame denial stops a frame around the form, and the action is a constant path of the service. It has `Referrer-Policy: same-origin`, so the form POST keeps its `Origin` header. The consent response also keeps each header of the OAuth provider, with the provider policy as a second `Content-Security-Policy` value. The form contract does not change: the fields, their names and values, the consent handle, the cookie, and the two `decision` buttons. Deny is the first submit button in the document and on screen, and it has the same size as Approve. A browser uses the first submit button when a person presses Enter in a field, so that default submission denies the request. The focus order is the screen order. The scope checkboxes are one group that the permissions heading names. Write is selected at the start. Delete is not selected at the start (owner decision, OAB-92.2), so a form that the owner does not change grants read and write without delete. The Worker grants only the scopes that the form sends and never adds one. When the request asks for `vault:delete`, the Delete row shows a caution that says what the permission lets the application do when the owner selects it, and the Delete checkbox refers to it with `aria-describedby`. The page removes control, bidi and invisible characters from the client name before display (`sanitizeClientName`), and shows the client ID when no visible character stays.

Message page (OAB-92.2): a plain-text error of the consent flow (`/authorize`, `/authorize/consent`, an unknown path of that handler) or of the two entry configuration checks is negotiable when the method is `GET` or `POST`, the status is `400` through `599`, and the media type is exactly `text/plain`. Each negotiable response gets `Accept` in its `Vary` header, so a shared cache does not give the plain body to a browser or the page to a tool. A negotiable response becomes a styled page only when both these conditions are true: the body is one of the known messages or a memory binding refusal with a known reason shape, and the `Accept` header gives `text/html` a higher quality than `text/plain` and than `application/json`. The Worker reads at most 300 bytes of the body to decide. The `Accept` rule is strict. A header of more than 1024 characters, or with a quoted string that does not close, gives the plain body. A comma or a semicolon inside a quoted string is not a delimiter. A media range with a parameter other than `q` does not match. The styled page has the same status and the same message in the page language, a next step, and the status code. It has `Cache-Control: no-store` and `Vary: Accept, Accept-Language, Cookie`. In each other case the client gets the original status, body bytes and headers, with only `Accept` added to `Vary`. The errors of `/owner/*` are not in this rule and do not change.

### 9.3 Scopes

The Worker advertises `vault:read`, `vault:write`, and `vault:delete`. With `MEMORY_ENABLED` set to `true` it also advertises `memory:recall`, `memory:capture`, `memory:import`, and `owner:memory`. `owner:memory` issues only for the `<SERVICE_ORIGIN>/console` resource, alone, at code exchange (§9.1). It never appears in a vault or memory grant. Memory scopes issue only for the `<SERVICE_ORIGIN>/memory` resource, and vault scopes never issue for it. Each memory grant is one row of this issuance matrix:

| Role | Scopes | Binding |
| --- | --- | --- |
| `recall` | `memory:recall` | One project, pinned remote |
| `adapter` | `memory:recall memory:capture` | One project, pinned remote |
| `importer` | `memory:import` | None |

Only a bound `adapter` with `memory:capture` can stage import items. Neither `importer` nor `memory:import` grants staging or publication.

Any other memory scope set fails with `400` at authorization. A refresh may narrow an adapter grant to `memory:recall`. A refresh that asks for a memory scope set with no role fails with `400 invalid_scope`, and the grant stays valid. A memory token fails with `401` on every `/v1` route, every `/mcp` tool, listing, feed, history and export. A vault token fails with `401` on every memory route. The rest of this section is about vault scopes. `vault:read` is mandatory at owner consent. Owners can grant either requested optional scope or both. `vault:write` does not imply `vault:delete`. The provider challenge accepts the full vocabulary, but token grants contain only selected requested scopes. Each `/v1` route and each MCP tool declares its scope (§6.1, §8). The Worker enforces scope on every request, and the Durable Object checks it again.

### 9.4 Token storage on devices

§7.1. Tokens are never written to the vault folder except inside `app.secretStorage`'s own store.

### 9.5 Revocation (R7)

KV propagation is eventually consistent (60 s or more), so the DO is the authority:

1. Owner revokes a client in `/owner/clients`. The Worker **first** writes `revoked_grants` in the DO, **then** revokes in KV.
2. Every request to the DO carries `{client_id, grant_id, scopes}` validated by the Worker; the DO rejects a revoked grant with `401 revoked` before reading or writing anything.
3. Operations already committed are not undone. Responses already in flight are not recalled.
   An open attachment transfer URL (§8) of a revoked grant stops working: its next use returns `401 revoked` before storage.
4. The plugin on a revoked device enters `revoked`: stops publishing and applying, keeps local files and queues, offers "Reconnect".
5. Expired access tokens are rejected by signature/expiry check in the Worker; a failed refresh fails closed.

### 9.6 Admission route and guide tokens

The Worker sets the route of every admission from the authenticated Worker route that matched the request: `mcp` for `/mcp`, `rest` for every `/v1` route, including the capability routes `/v1/uploads/<token>` and `/v1/downloads/<token>`. A tool argument or a request body never sets it. It is separate from the feed `origin` field, which is a client ID. The Vault stores it on the admission row (§5.2), and activation and publication check it again.

A guide token (§8, Folder guides) is bound to the caller grant, the vault epoch, the guide path, and the guide revision. A token of another grant does not verify. A guide change or an epoch change makes it stale. A token grants no access by itself: the write still needs its scope, a valid ticket, and its precondition. The write gate applies to the MCP route only. The one exception is the capability upload route `/v1/uploads/<token>`: it stays on the `rest` route, and its gate comes from the guide records that `begin_attachment_upload` stored on the grant, never from the request.

## 10. Search contract

- Index: `files_fts` over `content` of live `kind='text'` Markdown rows whose final `.md` extension matches without ASCII case distinctions. Canvas JSON and Base configuration text remain unindexed. Near suffixes such as `.md.backup` are other file types. The tokenizer is `trigram case_sensitive 0 remove_diacritics 1`. Rows are deleted/inserted in the same transaction as the file mutation, so the index is never stale relative to `head_seq`.
- Semantics: **literal substring match**, case-insensitive, diacritic-insensitive, no stemming, no operators. The query is sent as a single quoted FTS phrase with internal `"` doubled, so `AND`, `OR`, `*`, `-`, `:` and quotes are literal.
- Limits: query length is 3–200 Unicode code points (`400 query_too_short` / `query_too_long`); `limit` is 1–50, default 20. Results use ascending native `bm25` score, with SQLite binary path order for ties. Each plain-text snippet uses at most 64 FTS tokens and 1,024 Unicode code points. ETags use the response epoch.
- `GET /v1/search?q=<query>&limit=<integer>` returns `{epoch, results, indexed_files, unindexed_large_files}`. Both coverage counts use the same case-insensitive final-extension rule as storage. `indexed_files` counts live indexed Markdown rows. `unindexed_large_files` counts live Markdown blob rows above 1,000,000 bytes. Canvas and other attachments do not count.
- The route rejects missing or duplicate `q`, duplicate or unknown parameters, and noncanonical integer limits with `400 invalid_request`. It preserves query spaces, punctuation, quotes, and Unicode without trimming or normalization.
- Acceptance examples (§13 AC-15): `bge-m3`, `wrangler.jsonc`, `If-Match`, `/v1/files`, `cafe` matching `café`, `"quoted"`, `AND` as a literal word, a two-character query rejected.
- Path/title search: `list_notes(prefix, glob)` and client-side filtering; no `LIKE` on the server (DO limits patterns to 50 bytes and the diacritic-folded index does not accelerate `LIKE`).
- MCP filters (OAB-82): `search_notes` accepts `prefix` (one path prefix or a list of 1 to 16, each up to 1,024 characters), `whole_word` (default false), `scope` (`all` default, `body`, `frontmatter`), and `include_heading` (default false). These are optional Durable Object request members only; `GET /v1/search` keeps `q` and `limit`.
- Compatibility: without a filter (absent options or their default values) the Durable Object runs the query above unchanged, and the result has no `scan_limited` and no `heading`.
- Filtered search: the FTS phrase selects candidates with the same literal semantics, and the prefix filter is `instr(path, prefix) = 1` (no `LIKE`). The Durable Object reads candidates in the same bm25 order and confirms one body at a time in JavaScript. It folds case and diacritics per code point like the trigram tokenizer (NFD, marks removed, lowercase, plus a fixed table for code points such as `ς`, `µ`, and `ſ`), and builds an offset map to the source only after a folded match. The fold is not proven equal to the tokenizer. So a candidate where the fold finds no occurrence stays in the result, with the FTS snippet and, with `include_heading`, `heading: null`; only a whole-word or scope rejection of found occurrences drops a candidate. `whole_word` refuses a match with a letter, digit, or `_` on either side, so `103` does not match inside a UUID. `scope: body` skips the leading YAML `---` block and `scope: frontmatter` searches only it; the whole match must lie in the scope. A confirmed hit gets a snippet of at most 1,024 code points around its first qualifying match instead of the FTS snippet. The snippet holds text only from the requested scope (OAB-94): a `body` snippet starts after the leading frontmatter block, a `frontmatter` snippet ends after its closing `---` or `...` line, and `all` uses the whole note. A `…` marks each edge where the snippet cuts the note, a scope edge included. `include_heading` adds `heading`, the nearest preceding body ATX heading text or `null`; frontmatter lines are never headings.
- Scan budget: the confirmation stops after 1,000 candidates or 8,000,000 UTF-8 bytes of candidate bodies, whichever comes first. The result then has `scan_limited: true`, because unread candidates can match. Every filtered result has `scan_limited`. A result that reaches `limit` stops the scan early and has `scan_limited: false`, as does a scan that reads every candidate.
- Query lists (OAB-102): `search_notes` accepts `query` as one string or a list of 1 to 5 strings, each with the 3–200 code-point rule. Exact duplicate strings count once, in first-seen order. The Durable Object builds one FTS expression: each term is quoted alone with internal `"` doubled, and the server joins the phrases with ` OR `, so a term cannot inject an operator. One snapshot transaction, one ranked candidate stream (bm25 of the combined expression), one result per path, one global `limit`, and one shared scan budget. Without a filter the list runs the single ranked select with the combined expression and the FTS snippet, each hit has `matched_query: null`, and there is no `scan_limited` and no second scan. With a filter the candidate stream also selects the FTS rowid. With two or more distinct terms, one statement per term (at most 5, two bound parameters each, same transaction) finds its members among the first 1,000 candidates: `SELECT rowid FROM files_fts WHERE files_fts MATCH ? AND rowid IN (SELECT value FROM json_each(?))`. A term that is not a member of a candidate is absent there and never reaches the JavaScript fold. The member terms go to one fold of the body and each becomes confirmed, rejected, or undecided. At least one confirmed term keeps the candidate: `matched_query` is the first confirmed term in input order, and its occurrence gives the snippet and the heading. With no confirmed term, an undecided term keeps it with the FTS snippet of the combined expression, `matched_query: null`, and, with `include_heading`, `heading: null`. A candidate whose terms are all rejected or absent drops. `matched_query` appears only when `query` is a list; a scalar `query` keeps its output exactly. `GET /v1/search` keeps one scalar `q`, its request and result schemas carry no list and no `matched_query`, and the route answers `500 internal_error` for a result outside its schema.

## 11. Backup and restore

The Access-protected owner console starts packed current-file snapshots. A Workers Cron Trigger also starts one export every 3 hours at `0 */3 * * *`: at 00:00, 03:00 and so on to 21:00 UTC. The handler starts an export only when the scheduled time of the event is in one of these UTC hours, so a trigger at another hour starts nothing. The scheduled time decides, not the clock at run time and not the time of the last export. So a late or failed run moves no later slot, and a missed slot gives one export at the next slot and no extra run. An export that the owner starts does not move the schedule. `next_run` of `GET /owner/api/v1/exports` is the next of these slots after the read. The protocol value `EXPORT_SCHEDULE` holds the interval. Exports from the earlier hourly schedule stay as they are and end by the same 15-day rule. Both write archives to the dedicated R2 bucket `vaultwire-backups`; blob payloads remain in `vaultwire-blobs`. The `cloudflare-infra` lifecycle rule deletes objects under `backups/` after 15 days and aborts incomplete multipart uploads after seven days. Worker code does not prune archives. The separate `exports` table remains reserved for the former GitHub design. `packed_exports`, `packed_export_files`, and `export_pins` store resumable baseline work.

### 11.1 Consistent current-file cut

The owner starts an export from `/owner/exports`. The server assigns a canonical UTC millisecond timestamp. The epoch and timestamp form the idempotency identity. The Cron Trigger uses its scheduled timestamp as that identity. If queued or uploading work owns the vault, a scheduled attempt skips and emits a structured `scheduled_export_skipped` event. One SQLite transaction prevents concurrent owner and Cron starts from creating separate active exports.

1. One SQLite transaction captures the vault `epoch`, `head_seq`, and every current live file's exact `(path, rev, hash, size)`. It writes the manifest size, source authority, file rows, and revision pins.
2. If retention removed a current text revision before capture, the transaction copies that current payload into bounded source chunks. Retained text revisions remain the source when present. Blob sources use the exact current content hash and size.
3. The manifest contains the epoch, head sequence, timestamp, and paths in SQLite binary order. It omits deleted paths, retained history, OAuth grants, and service secrets. The archive contains `manifest.json` and each current payload at `files/<path>`.
4. Text reads use a bounded range from the retained revision or frozen source chunks. Blob reads use the captured content hash and a bounded R2 range. Metadata queries select content presence and size, not full revision payloads.
5. Retention keeps every existing pinned revision until export completion or typed failure. A retry with the same epoch and timestamp returns the existing operation.
6. A capture that fails rolls its transaction back. A second transaction then stores a failed row with the same identity, the time, and one fixed reason code. The row holds no source data, no path, and no text of the fault. This write is one statement. It reads the epoch only and no counter, so it works when the fault of the capture is an invalid counter. If this write also fails, the service writes the fixed log line `packed_export_failure_record_failed` and stores the time of the start in the metadata value `export_attempt_failed_at`. The owner list reads that value as a failed start, so no failure is silent. The scheduled handler logs `scheduled_export_failed` for a start that returns a failed state and for a start that throws.
7. An active export that makes no progress for six hours is stalled. Progress is a saved checkpoint or an attached upload, and the service stores its time in the metadata value `export_progress`. The time since the start does not decide, so a slow export that still advances continues. Before the service ends a stalled export, it checks a complete cursor against the bucket: an archive with the exact key and size makes the export complete, because the bucket can commit an archive and lose the reply. While the bucket cannot answer for a complete cursor, the export stays active. In each other case the next start or alarm step marks the export failed with the reason `export_stalled`, releases its pins, and aborts its multipart upload.
8. The service deletes failed rows that ended 15 days ago or earlier, at most 100 for each start or alarm step. It deletes no complete row. No code deletes a complete row: the lifecycle rule removes only its archive, and the row stays for the history.
9. A finished export keeps no ZIP cursor and no part list, because nothing reads them after the end. A complete row keeps only its file count in `zip_state`, as `{"files":N}`, and a failed row keeps an empty text. Rows of an older release hold a whole cursor. The service replaces those in the same bounded steps, at most 100 for each start or alarm step. The owner list parses the cursor of the active export only. After a step that finds no more old rows, the service records the metadata value `export_cursors_compact` and does not scan the rows again.
10. A start waits for an alarm step in flight before it decides that an export is stalled. The stall decision and a step never overlap.

### 11.1.1 Owner list of runs

`GET /owner/api/v1/exports?limit=` gives one page of runs in each state: in progress, complete, failed, and removed. A run in progress carries its file and byte progress from the stored ZIP cursor. A complete run is `removed` when it ended 15 days ago or earlier, because the lifecycle rule deleted its archive. The age decides, not a read of the bucket. A removed run has no download and stays in the list. `retained` counts only the complete runs whose archive remains. `attention` is stale by the schedule slots, not by the age of the newest export. The due slot is the last slot that started more than one hour ago: the hour is the margin for its export to end. The exports are stale when the newest complete export is not newer than the slot before the due slot. So a missed slot raises the attention one hour after its start, which is 4 hours (`stale_after_hours`) after the last export of a slot. An owner export between two slots makes the next slot skip while it runs. It counts for that slot, and the export of the following slot has its own hour to end. When no export is complete, the creation time of the Vault takes the place of the newest export. It names the run that ended last when that run failed, with the time when the service recorded the failure. It also names a start that failed and left no row.

A failed run is in its page only, so the body has a bound. The progress counts the bytes of a file only while the cursor reads that file, so it never goes backward and never above the total.

Compatibility: each console release before OAB-127.10 refuses a whole body with a failure kind that it does not know, and it removes a member that it does not know. So `failed[].kind` and the `failure.kind` of `POST /owner/api/v1/exports` hold only `export_storage_unavailable`, `export_limit_exceeded`, `export_source_unavailable`, and for `failed[].kind` also `unknown`. The new member `reason` holds the exact kind. From OAB-127.10, the console reads an unknown kind as a general failure. When a service gives no `runs`, the console builds its rows from `snapshots` and `failed`.

### 11.2 Bounded ZIP32 and R2 output

- The encoder writes store-only ZIP32 entries. It rejects unsafe paths and calculates exact local headers, data descriptors, central-directory entries, and end records before R2 output starts.
- The complete encoded archive must fit the 2 GB archive limit and ZIP32 fields. This limit is separate from the 9 GB database limit (§12). The archive contains at most 10,000 current files plus the manifest entry.
- One alarm step emits at most 1 MiB of archive bytes, reads at most 1 MiB of file bytes, and starts at most 16 source ranges. Each file range is at most 64 KiB.
- Archive R2 writes use `BACKUP_BUCKET` and fixed 5 MiB multipart parts. The final part can be smaller. SQLite stores the upload id, ZIP cursor, CRC state, byte offsets, accepted part receipts, and bounded remainder after each step.
- Manifest, pending-part, and frozen-text bytes use chunk rows with at most 1,000,000 payload bytes. The complete estimated row stays below the 2,000,000-byte SQLite row limit. Snapshot inserts use at most 100 SQL parameters per statement.
- Each cursor update compares the exact observed cursor. An interrupted part can be sent again at the same part number from the same immutable source bytes. Only the final R2 object can become a completed snapshot.

### 11.3 Owner operations and failures

- The Backups screen at `/owner/exports` reads `GET /owner/api/v1/exports`: completed snapshot timestamps and byte sizes, plus failed timestamps and safe failure kinds. `POST /owner/api/v1/exports` starts an export. It is Access-protected and same-origin, and it needs a one-use CSRF state.
- `GET /owner/exports/{epoch}/{created_at}/download` streams only a completed R2 object whose stored size matches SQLite. Incomplete and failed exports have no download link. A missing archive returns a no-store 404 that directs the owner to `/owner/exports` to create a new export.
- A missing pinned source or an exact archive limit failure records a typed failure, aborts a known incomplete multipart upload, and releases pins after source reads settle.
- R2 storage faults leave the durable cursor active. The next alarm retries the same output step. A lost multipart-completion response is checked against the exact R2 key and size before SQLite marks completion.
- Local tests validate byte, range, and output bounds. Production CPU duration and account-tier measurements remain evidence limits. They do not change the local step ceilings.

### 11.4 Restore a new local vault

The owner follows [Restore a packed baseline into a new local vault](packed-export-restore.md). This procedure verifies each path, byte size, and SHA-256 hash before copying files into a new empty local vault outside iCloud Drive. It does not import a server vault, reset an epoch, restore deleted paths, or restore revision history. A separate service-side import remains out of scope.

### 11.5 Entry condition for F4 (R6)

iCloud Drive remains the owner of the live vault through F4 and F5. Before the plugin touches the real vault, the owner keeps one dated copy of the vault outside iCloud, for example a zip in local storage. Packed service snapshots every 3 hours provide an extra recovery copy.

The service holds one vault per host name (`idFromName(host)`), shared by every enrolled device and every test vault. While the real vault is enrolled, a test vault that publishes a file puts that file into the real vault on the next feed. During F4 and later phases, test vaults enrolled in the deployed service must not create, change, rename or delete service files. Live proofs that write through an enrolled test vault need a second service vault or must wait until the trial ends (observed 2026-11-05).

## 12. Limits, retention and capacity (R9)

| Item | Limit | Behavior at limit |
| --- | --- | --- |
| Text file inline | 1,000,000 bytes | `413 text_too_large` for update/append; larger files sync as blobs, unindexed |
| Blob | 25 MB | `413 blob_too_large`; file listed as unsupported |
| MCP attachments | 1,000,000 decoded bytes inline (`upload_attachment`, `read_attachment`), 25,000,000 bytes through a transfer URL, URL lifetime 10 minutes, one use per URL, 16 open URLs per client | `blob_too_large` for a larger upload, `result_too_large` for a larger inline read, `admission_limited` past 16 open URLs. An expired URL or a used download URL returns `404 not_found` (§8) |
| Files per vault | 10,000 | `507 capacity_exceeded`; *attention* |
| Path | 512 bytes, 32 segments | `400 invalid_path` |
| Feed retention (`changes`) | 30 days | Older cursor → `410 cursor_expired` → full reconciliation |
| Revision retention (`revisions`) | 30 days, **floor 7 days** (floor approved by owner, §17.1); revisions pinned by an export are exempt | Pruned nightly. If logical payload bytes in `revisions` + `receipts` + `changes` exceed **4.5 GB** (half of the database limit), prune oldest revisions beyond the 7-day floor. Raise *attention* "history reduced". Never cross the floor or remove export pins. |
| Tombstones (`files.deleted=1`) | kept forever | Negligible size; guarantees deletes are never inferred |
| Receipts | 30 days (accept window 25 days + 5 min skew) | §6.4 |
| Memory capture receipts (`memory_receipts`) and resolved memory issues | 30 days | Pruned in the `receipts` retention step, which deletes at most 49 rows of the ordinary receipts, memory receipts and resolved issues per batch, in that order. Expired import items share the batch limit after the other cleanup work. Their lifetime is 24 hours. An issue is pruned when it was created and resolved more than 30 days ago. The retention cursor values do not change. These rows have no logical history byte counter |
| DO SQLite total | **9 GB** product envelope, including admission storage. Needs Workers Paid. | Alert at 7 GB. At 9 GB, every mutation except `delete` returns `507 capacity_exceeded`. Every mutation writes a revision row, so content cannot be accepted without its revision. Reads continue. The envelope stays 1 GB below the 10 GB platform limit, so the service refuses a write with its own answer and keeps room for the work that must continue at the limit (see "Room above the database limit" below). The vault summary reports the limit as `capacity.database_limit_bytes`. A client shows the reported value and does not pin it. |
| R2 blobs | 10 GB free tier | Alert at 4 GB; GC trigger at 1 GB unreferenced (§16) |
| Worker memory | 128 MB | No full-vault materialization anywhere; exports and hydration stream per file |
| Polling | §7.4 | *measure* in F4: requests/day per device, p95 feed latency |
| Packed baseline | 2 GB exact encoded archive (not raised with the database limit; a larger archive fails with `export_limit_exceeded`), 10,000 current files, 1 MiB output and source-byte step, 16 source ranges per alarm | Owner-started or scheduled every 3 hours. Archives use `vaultwire-backups`; infra removes `backups/` objects after 15 days. R2 multipart faults resume from the stored cursor. Terminal limit or source faults block download. |
| MCP `query_notes` | 16 predicates, 32 `in` values, 32 projected names, 3 sort keys, `limit` 1 to 100 (default 20), 262,144 page bytes, 65,536 frontmatter bytes, 20 listed errors, 8,000,000 scanned frontmatter bytes, 32,768 cursor characters | `invalid_request` for out-of-bound input. A page ends early with `next_cursor`. A scan at its byte budget returns `coverage.scan_limited: true` |
| MCP `read_notes` | 25 items, a window of 4 reads, 3,500,000 serialized item bytes per call; each item keeps the `read_note` fragment limit | Items past the budget return `batch_budget_exceeded` without content. After an uncertain read, an overload, or `admission_limited`, unstarted items return `batch_stopped` |

Cloudflare lists 10 GB per SQLite Durable Object on Workers Paid and 1 GB on Workers Free. Its [Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/) give these limits. We read this page on 2026-10-17 and again on 2026-12-31. A GB is 1,000,000,000 bytes.

SQL queries accept at most 100 bound parameters. Tables can have at most 100 columns. Each string, BLOB, or table row could use at most 2 MB on 2026-10-17. The page listed 8 MB on 2026-12-31. The code keeps the 2 MB row bound.

The [SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/), read 2026-10-17, states that `sql.databaseSize` returns database bytes. It also states that `transactionSync` rolls back when its synchronous callback throws.

Room above the database limit: the 9 GB limit refuses new content, but some work still writes rows above it. The room has two parts.

- Up to 9.5 GB, the export capture budget: a scheduled or owner-started export copies each live text whose revision retention already pruned into the database, with its manifest, file list and pins. Before the copy, the capture calculates an upper bound of the bytes that it will add. When the database size plus that bound is above 9.5 GB, the capture copies nothing and the run fails with the reason `export_no_database_space`. When the live content cannot fit the 2 GB archive, the capture also copies nothing and the run fails with `export_limit_exceeded`. Each of these failed runs is one stored row with its fixed reason and no snapshot. The owner list of runs names it as the last failure in `attention`, so the console shows "Needs attention" (§11.1.1). A start with the same timestamp gives that stored failure again. The service deletes the row 15 days after it ended, as each failed row.
- From 9.5 GB to the 10 GB platform limit: `delete` (one feed row, one tombstone revision, one receipt), reads (one short-lived read ticket for each read), the download of a complete export (it reads the archive from the bucket and writes no file row), retention, and the release of export pins and source rows. These rows are small, and retention and the release of an export free more than they write.

At the platform limit SQLite refuses each write, also these. The service does not test that state. The owner must delete files or wait for retention before the database reaches it.

No rollback: after this release starts on a Vault, no earlier Worker release can serve it, at any database size. The first start upgrades the store to schema 24, and an earlier Worker refuses a store with a newer schema when the Vault starts, so the Vault is down until a Worker with schema 24 is deployed again. The recovery from a bad release is a new release (roll forward). No step on the data makes a rollback possible: do not delete files, history or rows for that purpose. The earlier limits give a second reason and no procedure: a release with the 2 GB limit refuses each mutation except `delete` while the database is above 2 GB, and its 1 GB history pressure threshold lets retention permanently delete revisions older than 7 days.

The 9 GB total cap uses `sql.databaseSize`, including admission storage. Logical history counters do not replace this physical database observation. Retention runs in synchronous transactions of at most 64 selected feed rows or 49 composite-key rows. The native Vault alarm owner schedules continuation separately from the next nightly 03:00 UTC cycle. An alarm for other work, such as the memory index, also runs retention, but not within 60 seconds of a run that left no work. A nightly run is never skipped for that reason.

History pressure uses logical payload bytes from `revisions`, `receipts`, and `changes`. Transactional `meta` counters track each category and their sum. Publication updates these counters in the same transaction as its rows and receipt. Pruning subtracts the deleted payload bytes in its deletion transaction.

Encode each complete row as a JSON array in its SQLite column order. Measure the UTF-8 byte length of that JSON text. Revision columns are `path`, `rev`, `hash`, `size`, `kind`, `content`, `blob_hash`, `deleted`, `origin`, and `at`. Receipt columns are `client_id`, `key`, `fingerprint`, `status`, `body`, and `at`. Change columns are `seq`, `op`, `path`, `rev`, `hash`, `from_path`, `from_rev`, `origin`, and `at`. Null values remain JSON `null`. Test Unicode, null content, and blob references. Exclude SQLite allocation overhead, indexes, FTS storage, and external R2 object bytes from these logical counters. Logical payload bytes do not claim exact physical table storage.

The pinned workerd SQLite runtime does not expose `dbstat`. Native tests on 2026-10-22 returned `no such table: dbstat: SQLITE_ERROR`. Exact per-table page attribution is not a prerequisite for logical history accounting. No platform investigation task applies.

The owner approved this accounting contract for OAB-6.8 on 2026-10-22. The 30-day retention policy, 7-day floor, permanent tombstones, and export-pin protection remain unchanged.

We did not verify the deployment account tier. This specification does not claim full-product Workers Free support. Admission storage feasibility uses the smaller 1 GB Workers Free limit.

The native admission storage test has a growth target of at most 32 MiB. It uses an initialized empty fixture and three saturation, expiry, cleanup, and refill cycles. This target does not add a runtime database-size guard.

Cost expectation: $5/month base. Included allowances cover the measured vault with two orders of magnitude of headroom.

The panel shows DO storage, R2 bytes, and requests per day. The owner sees drift before billing.

The measurements page and its JSON also report the responding Worker isolate. Fields are active logical read slots, held REST and MCP leases, reserved REST read and shared bytes, and the expired count. They also include the reclaim grace, the reclaimed unsettled count for REST and MCP leases, and the route and age of the oldest held REST lease. Route labels name the REST route family; MCP leases use the `mcp` label. A held lease has not completed and has not been reclaimed. It can be past its hold deadline. These isolate fields are optional and additive in the protocol. They reset on isolate restart and do not describe other isolates.

Measurement history (OAB-127.2): the Vault also keeps one row for each UTC hour that has an observation, in the `measurement_hours` table (schema 23). A row holds the REST and MCP request counts of the hour, the same counts for at most 32 clients, and the counts of each later client as one `other` pair. It holds the feed preparation latency as 13 fixed bucket counts and a maximum, so the p95 of an hour, or of some hours together, comes from the buckets. One request or one feed sample costs one more row read and one more row write, in the same Vault call as the daily aggregate. A failed history write drops that observation from its hour and does not stop the daily aggregate. The Vault keeps 720 hours (30 days) before the current hour. The retention step of the alarm deletes at most 64 older rows in one batch. The prune runs in each retention batch, also while the ordinary retention has more work. A failed prune logs a fixed text and does not stop the other alarm work. Also, a read never answers an hour older than the retention. `GET /owner/api/v1/measurements/history` reads 1 through 720 whole hours for the owner, or at most 168 hours when it asks for the counts of each client, (see [Service measurements API](api/measurements.md)). An hour without an observation has no row and no entry. It is never a zero. The daily aggregate and its response do not change.

## 13. Acceptance cases

Each case is a test (Worker: `@cloudflare/vitest-pool-workers` against the real DO; plugin: two local vaults on the Mac driven by Obsidian) and a gate for the phase that introduces it.

| ID | Scenario | Expected |
| --- | --- | --- |
| AC-01 | `PUT` succeeds but the response is lost; client retries with same key | Stored receipt returned; one revision; one feed entry |
| AC-02 | Plugin killed after each step of §7.6 and restarted | Both versions exist exactly once; same resolution completes; no extra copy |
| AC-03 | A and B edit the same note offline, then both sync | Server has the first publisher's bytes at `path`; the other device holds `path` with server bytes and one conflict copy; both files appear on both devices |
| AC-04 | A deletes, B edited offline from the same base | Tombstone stands; B's bytes appear as conflict copy on both devices; `path` is trashed on B |
| AC-05 | A renames X→Y, B edited X offline | Y holds A's bytes everywhere; B's bytes appear as `Y (conflict …)`; X is gone; links rewritten by A arrive as ordinary puts without re-rewriting on B |
| AC-06 | B deletes while offline, A edited meanwhile | On B's reconnect the delete is dropped; A's bytes appear at `path` on B; *attention* item shown |
| AC-07 | Restore a packed baseline into a new local vault | The owner verifies manifest paths, sizes, and SHA-256 hashes, then copies current files into an empty local vault. Deleted paths and revision history are not in the archive. |
| AC-08 | Owner revokes a client | Next request to the DO fails `401 revoked` within one request, independent of KV propagation; device shows `revoked`, keeps files |
| AC-09 | Full ChatGPT loop | Read a note; create a note; it appears in Obsidian without manual review; edit in Obsidian; ChatGPT reads the change; concurrent offline edit yields a conflict copy; an interrupted append retried with a key produces one entry |
| AC-10 | User saves a new edit between hash check and write during apply | `process` callback sees different bytes; nothing written; the user's edit is published; no loss |
| AC-11 | Local and remote identical bytes, different from base | Base updated; no write; no conflict |
| AC-12 | Device offline 40 days returns | `cursor_expired` → full reconciliation; remote deletes applied via tombstones; dirty paths become conflict copies; no path treated as a new create |
| AC-13 | Service-vault restore bumped the epoch | Every client re-hydrates. Clean files remain untouched. No duplicates occur. *No production trigger exists in v1. A service-vault restore changes the epoch (§11). Controlled proof is recorded in OAB-8.8.* |
| AC-14 | Create `Notes/café.md` when `notes/CAFÉ.md` exists; then rename `notes/CAFÉ.md` → `notes/Café.md` | Create returns `409 path_collision` with the existing path; the case-only rename of the same file succeeds |
| AC-15 | Search examples of §10 | Each returns the expected note with a snippet; two-character query rejected; `AND` matches literally |
| AC-16 | A 1.5 MB Markdown file | Synced as blob with exact bytes; listed `large: true`; readable by range; absent from search; shown in panel |
| AC-17 | Idempotency edge cases | Same key, different payload → `422`; key 26 days old → `409 operation_expired`; key 10 minutes in the future → rejected; key 4 minutes in the future → accepted |
| AC-18 | Pending rename X→Y meets remote edit on X | Rename dropped; X has remote bytes; local Y with old bytes trashed, or kept if it was edited |
| AC-19 | Coexistence mode: file removed by iCloud eviction | No delete published; owner sees a confirmation item; placeholder excluded |
| AC-20 | Enrollment of a second device whose vault already has content | Equal files clean; local-only uploaded; remote-only downloaded; differing files keep both via conflict copy; nothing overwritten |
| AC-21 | Hydration while another client writes | Manifest rows with `seq > head_seq` applied; feed revisits them as no-ops; a pruned pinned revision falls back to current |
| AC-22 | Append on a tombstoned note; append that would exceed 1 MB | `409 tombstone`; `413 text_too_large`; no partial write |
| AC-23 | R2 rejects a multipart part or loses its completion reply | The export remains active at its exact cursor. The next alarm retries the same part or verifies the completed R2 key and size. No incomplete object is downloadable. |
| AC-24 | Rename received by a device whose `from` is dirty | Local bytes saved as conflict copy; `to` holds the bytes fetched by `to_rev`; `from` trashed; no device waits for a later `put` |
| AC-25 | Hydration applied rev 3, feed later replays rev 2 for the same path | Entry ignored because `rev ≤ base.rev`; no write, no conflict |
| AC-26 | Rename into a path that was tombstoned with 10 prior revisions | `to_rev = 11`; `revisions` has no primary-key collision; history of `to` shows the rename |
| AC-27 | Client with `vault:write` only gets a `412` | Body has `etag`, `hash`, `deleted`; no content |
| AC-28 | Revoked client uploads a 20 MB blob | `authorize` fails before any byte reaches R2 |
| AC-29 | `append_to_note` without `idempotency_key` | Rejected `428`; with the same key twice → one revision |
| AC-30 | A `sent` op with lost response; user edits the same note before the retry | Retry uses the original key and bytes; the new edit is a second op with its own key and precondition; result: two revisions in order, no `422` |
| AC-31 | Blob apply where the file's mtime changes between hash check and write | Apply aborted; entry re-evaluated as dirty; conflict copy created; nothing overwritten |
| AC-32 | User edits during `process` so the callback refuses the remote write | `base` unchanged; the remote entry is re-evaluated as a conflict against the **current** local bytes; the remote revision is applied at `path` and the local bytes survive as the conflict copy; the entry is never discarded |
| AC-33 | Hydration read X before a rename and Y after; feed replays the rename | Destination side skipped (`base[Y].rev == to_rev`); source side applied (X trashed, tombstone recorded); no duplicate Y |
| AC-34 | `create_note`/`append_to_note` prepared before a restore, sent after | `409 epoch_mismatch`; no write |
| AC-35 | Requests during a service-side restore | *Not applicable: this feature restores local files only.* The packed export does not create or activate a service vault. |
| AC-36 | Export in progress while a pinned revision reaches 30 days or capacity pressure triggers pruning | The exact pinned revision survives until the export completes or records a typed terminal failure. |
| AC-37 | Export against R2 when a multipart call fails | The export keeps its durable cursor and the existing Vault alarm schedules a retry. The test checks the retry at the same part number. |
| AC-38 | Two clients send the same idempotency key | Two independent receipts; no `422` |
| AC-39 | Crash after writing a conflict copy but before `copied`; user edits the copy; restart | The edited copy is never overwritten; item goes to *attention*; original path untouched |
| AC-40 | Feed replays a rename whose `from_rev` is lower than the live `base[from].rev` | Source side ignored; nothing trashed |
| AC-41 | After a service-vault restore the new epoch has `rev 3` where a device held `base.rev 8` | *Not applicable in v1. No service-vault restore exists (§11).* Hash comparison wins. The client rewrites its base. A locally changed file becomes a conflict copy |
| AC-42 | Service-vault restore succeeds, response lost, another client deletes again, retry | *Not applicable in v1. No service-vault restore exists (§11).* `412` on `If-Match` keeps the note deleted |
| AC-43 | Vault at 10,000 files or 9 GB | Next content mutation `507`; reads and deletes continue; panel shows the limit |
| AC-44 | The same backup is restored twice; a device with a pending edit against the first restored vault switches to the second | *Not applicable in v1. No service-vault restore exists (§11).* The two vaults have different epochs. The pending `If-Match` fails with `epoch_mismatch`. The device re-hydrates by hash. Its edit becomes a conflict copy. No silent overwrite occurs |

## 14. Delivery phases

No disposable demos; every phase ships the same code.

F1 is a server-only gate. Local protocol, real Durable Object, and Worker HTTP tests establish only the tested Worker behavior. Independent task review, human branch review, and actual remote CI must also pass before F1 exit. This evidence does not qualify plugin sync, conflict copies, offline recovery, MCP/OAuth transport, deployed authentication, or device effects. Keep those obligations in their later phase gates. Keep OAB-6.8.2 Deferred.

| Phase | Deliverable | Entry | Exit |
| --- | --- | --- | --- |
| F0 | New repo: Bun monorepo (`apps/worker`, `apps/plugin`, `packages/protocol` with Zod schemas shared by Worker, plugin and tests), `AGENTS.md`, Backlog.md initialized with tasks and deferred items, CI (Biome, typecheck, Vitest) | Spec approved | `bun run check` green on first commit |
| F1 | Worker: DO schema, all `/v1` endpoints, authorize/commit tickets, idempotency, search, limits, revocation table; tests with real DO | F0 | Server portions of AC-01, 03–06, 11, 12, 14, 15, 16, 17, 18, 21, 22, 25, 26, 27, 28, 29, 34, 38, 40, and 43, plus independent task review, human branch review, and actual remote CI |
| F2 | OAuth (provider + Access), MCP server and tools, owner console (clients, revoke) | F1 | MCP Inspector, Claude Code and ChatGPT web connect; read and write work; AC-08. Owner verifies Developer mode and iPhone availability in their ChatGPT account; result recorded, owner decides on mobile client strategy |
| F3 | Plugin Desktop: enrollment, hydration, feed, publish, Option B, status panel, Sync now | F2 | Two test vaults on the Mac pass AC-02, 03, 04, 05, 06, 09, 10, 13, 20, 24, 30, 31, 32, 33, 39; AC-09 run against real ChatGPT |
| F3b | Removed: plugin-side backup history or recurring export schedule | — | — |
| F4 | Real vault on the Mac in coexistence mode, plugin only on the Mac | F3 + one dated local copy of the real vault (§11.5) | Two weeks max; AC-19; polling and storage measured; no *attention* item unexplained |
| F5 | Mobile: plugin installed via BRAT on iPhone and iPad against a **copy** of the vault, then the real one | F4 | AC-03/04/05 across three devices; `secretStorage` behavior recorded per platform; offline edit on iPhone resolves correctly |
| F6 | Cutover: new local vaults outside iCloud on each device hydrated from the service; iCloud no longer owns the live vault; coexistence mode off | F5 + owner review of the packed baseline console and restore procedure (§11) | Single sync owner per device |

## 15. Repository and process

### 15.1 Layout

```
apps/worker        Hono Worker, DO class, cron, MCP, OAuth; wrangler.jsonc
apps/plugin        Obsidian plugin (esbuild); manifest.json; BRAT-compatible releases
packages/protocol  Zod schemas: paths, ETags, error codes, API bodies, MCP tool schemas
AGENTS.md          agent rules (below)
docs/spec.md       this document, in English
```

### 15.2 `AGENTS.md` (full content)

```markdown
# Agent rules

Sources of truth: docs/spec.md says what the product does; Backlog.md says what is in progress and what is deferred. There is no roadmap, no milestone marker, no qualification report.

Per task: pick a Backlog.md task; write the failing test first; implement; run `bun run check`; run the code-review skill; close the task. Evidence is a passing test, not a document.

Invariants no change may break: every mutation is conditional on the exact observed revision; absence never deletes; an obsolete revision never overwrites; every collision leaves two visible files or revisions.

Personal vault: default to no access. Outside the exception below, allow scoped MCP reads only when the owner explicitly requests each read in the current conversation. A delegate request alone grants no authority. Outside the diagnostic exception, use metadata only for existence checks. Allow creating or editing tasks and specifications only when the owner explicitly requests each operation in the current conversation, and only within its scope. Before each edit, check the observed ETag and preserve concurrent changes. Create only at an absent path under the current epoch. Delete a task or specification only when the owner explicitly requests the deletion in the current conversation and names the target. Do not write to other notes or use the personal vault for automated tests.

For one agent-run diagnostic sync test, the owner may explicitly authorize one exact note path, the purpose, and each allowed operation in the current conversation. One approval may cover one bounded, foreground sequence. It may create the note through MCP only when absent under the current epoch, edit only with the observed ETag, and observe only that note locally. Stop on a path collision or ETag conflict. Delete only when the owner explicitly approves deletion of that exact path in the current conversation. Do not read unrelated note content. This exception allows only an authorized, agent-run diagnostic. It does not allow automated test suites, CI, background processes, or unattended agents to access the personal vault. Approval ends when the test ends or the owner revokes it. No wildcard or standing approval applies. For all other access, keep the ban. This exception does not change the task and specification rules above. Enrolled test vaults must not create, change, rename, or delete service files (§11.5). Never: deploy, modify or delete Cloudflare resources without explicit authorization in the current conversation; change git identity; add a dependency without stating why in the task; create demos, labs or parallel plugins. If something cannot be tested in the real code, add a deferred task with a trigger.

Conventions: English in the repo; Conventional Commits; Biome formatting; Zod schemas in packages/protocol are the only place protocol shapes are defined.
```

### 15.3 Tooling

Bun workspaces; Hono; `@cloudflare/workers-oauth-provider`; `@modelcontextprotocol/server`; Zod; Biome; Vitest with `@cloudflare/vitest-pool-workers`; Wrangler; esbuild for the plugin; BRAT for beta installs; Release Please for plugin and Worker releases.

## 16. Deferred (tracked as Vaultwire task notes, label `deferred`)

Current-file backups every 3 hours use the `vaultwire-backups` R2 bucket. The infra lifecycle rule retains `backups/` objects for 15 days and aborts incomplete multipart uploads after seven days. Worker code does not prune this bucket.

| Item | Why not now | Trigger to reopen | Seam preserved in v1 |
| --- | --- | --- | --- |
| Blob garbage collection | Initially deferred because orphan detection could race new references during Durable Object I/O | Owner activation through OAB-13; no 1 GB threshold gates the owner action | Implemented in OAB-13. Inventory R2 `blobs/`, then check live files, retained revisions, and active packed-export sources. Transactionally mark candidates, reject stale or marked publication evidence, check each mark against the references again in the transaction that claims its delete, delete exact marked keys, and clear marks only after R2 confirms deletion. An unresolved post-restart outcome stays fenced and appears as `unknown`. No alarm clears it. One hour after a start found it, a confirmed request of the owner releases the claim, and the delete of the same marks goes again (OAB-127.11). A proof needs settlement or fencing evidence (OAB-41). Never list or delete `backups/`. The nightly alarm starts one run each night only while the Worker variable `BLOB_GC_AUTOMATIC` is `on` (OAB-127.11). The default is off, and then only the owner starts a run. The production configuration sets the switch and the setting that each cleanup needs, after the owner decision of 2027-01-01 that retired the history of the earlier `Vault` object. No automatic run deletes until the owner confirms the stored report of a run that only counted, and a run that selects more than that report and its margin only reports again. No run selects an object that the bucket received less than 24 hours before. Only the `Vault` object of the configured `VAULT_OBJECT_NAME` lists, marks or deletes, because each object shares one bucket and knows only its own references (OAB-127.8). The Vault keeps the freed totals of the runs in the optional `meta` row `blob_gc_cleanup_v1`, which needs no schema version. See [Blob garbage collection API](api/blob-gc.md). |
| WebSocket push from DO | 15–60 s polling is enough for one owner | Measured latency complaint or request cost > 50% of allowance | Feed is `seq`-based; push only says "new seq", pull unchanged |
| Embeddings / semantic search | FTS covers the current vault | Agents miss notes by synonym in real use | `search_notes` returns `rev` and snippets; a second backend plugs behind it |
| `.obsidian/` settings categories | Triggered 2026-11-06 because manual re-configuration became a daily cost | Device proof: device available and BRAT release plugin-v0.1.0 published. Current code target: 0.1.4, with no release authorization. | Implemented in §7.1. Consent and hydration duties stay device-local. The master switch defaults off. Guarded writes retain the documented unobserved-version race. Device proof remains open. |
| Historical backup history | Packed baselines contain current files only | Owner requires retained revisions or service-side historical restore | Current-file archives every 3 hours use `vaultwire-backups` for 15 days. Incomplete multipart uploads expire after seven days. Service-side import and historical export remain unbuilt. |
| Windows / Linux | No device | A device exists | No Node/Electron APIs in the plugin |
| E2E encryption | Would break server-side search and append | Owner requirement changes | None; would be a redesign |

## 17. Open items that do not block planning

1. Owner's ChatGPT account: Developer mode availability, write tools, iPhone/iPad connector availability (F2 exit).
2. `app.secretStorage` behavior on iOS/iPadOS (F5).
3. Measured polling cost, DO storage growth and feed latency (F4).
4. Owner may rename the agent folder convention and retention values (§2).

### 17.0 Review policy from v1.3

The specification is frozen for implementation. Cross-review continues on code and tests from F1 onward; a finding against the design becomes a task with the affected section named, and the spec is amended only when a task changes a contract. No further spec-only review rounds.

### 17.1 Explicit owner approvals

**Both approved by the owner on 2026-10-11.** The "default if approved" column is the active behavior.

| Decision | Default if approved | If rejected |
| --- | --- | --- |
| History floor of 7 days under the 9 GB capacity cap (§12) | Oldest revisions beyond 7 days are pruned with a visible *attention* item | New revisions are refused with `507 capacity_exceeded` once the cap is hit, history is never reduced |
| Blob apply residual window (§7.5) | Blobs are applied automatically with the double-`stat` guard and a 7-day `pre-apply` copy | Blob changes to any locally modified file go to *attention* and are applied only on owner action |
