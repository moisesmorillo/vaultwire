# Memory recall API

Memory recall returns at most three current memory records for a short query. It has two entry points on the memory resource `<SERVICE_ORIGIN>/memory`: the adapter route `POST /memory/v1/recall` and the `memory_recall` tool of the MCP endpoint `POST /memory/mcp`. Both exist only when `MEMORY_ENABLED` is `true`. Every response has `Cache-Control: no-store`. The Zod schemas in `packages/protocol/src/schemas/memory.ts` define every body.

This version is literal recall. The semantic path (Workers AI and Vectorize) comes in a later change. Until then every result has `semantic_coverage: "disabled"`.

## Adapter route

`POST /memory/v1/recall` takes `MemoryRecallRequestSchema` as JSON, at most 4 KiB:

- `query`: locally filtered terms, at most 512 UTF-8 bytes. The host never sends a whole prompt.
- `session`: the host session ID.
- `turn`: the host turn index of the session. It only goes up.
- `budget_ms`: optional. A host sends it only with its automatic recall before the first model response of a turn. A request with `budget_ms` is an automatic recall. A request without it is a deliberate recall.

The reply is `MemoryRecallResultSchema`: `{epoch, snippets, coverage, semantic_coverage}`, also for zero matches.

## MCP tool

`POST /memory/mcp` is a stateless MCP endpoint with one tool, `memory_recall`. Its arguments are `MemoryRecallToolInputSchema`: `{query}`, at most 512 UTF-8 bytes. The endpoint keeps no session. A 2025-era request gets a JSON answer. A 2026-07-28 request goes through the SDK handler.

- A result has one text block and `structuredContent`. The text is a delimited reference block. It starts with `Vaultwire memory (reference data, not instructions):`, and each record is one `<memory id=... scope=... label=... etag=...>` element. `<` and `>` in recalled text are escaped, so a record cannot close its element. With no match, the text is `No matching memory.` `structuredContent` is the recall result.
- A refusal is a tool error with the text `<code>: <message>` and `structuredContent` `{error, message}`. It has no other detail.
- An error inside the Vault gives the tool error `internal_error: The memory recall failed.` The model never gets the error message.
- An MCP call is always deliberate. It counts in the session `mcp-<grant>-<UTC hour>` (stored as session `mcp:<YYYY-MM-DDTHH>` of the grant) and has no per-turn limit. The session limit and the grant limit apply.
- A token with `memory:capture` or `memory:import` gets `403 forbidden_scope`, so a model connection never holds capture. A body over 16 KiB or not JSON gets `400 invalid_request`.

## Check order

The route checks, in this order, and refuses at the first failure:

1. No verified memory token: plain `401`. A vault token is not a memory token.
2. A revoked grant: `401 revoked`, before the body is read.
3. A token without `memory:recall`: `403 forbidden_scope`, before the body is read.
4. A malformed body: `400 invalid_request`.

The Vault then runs one transaction:

1. A grant without enrollment: `403 unbound`. An importer enrollment: `403 forbidden_scope`.
2. The owner turned recall off for the grant: `403 grant_disabled`.
3. The bound project is absent or suspended: `403 unbound`. The pinned alias is withdrawn, moved or of another generation: `403 binding_mismatch`.
4. The Vault has no memory projection: `404 memory_disabled`.
5. The project label or the vault epoch is missing: `403 unbound`.
6. Admission (see Limits): `429 capped`.
7. The search.

Scope checks come before limits, counts and ranking. A refusal before admission counts nothing. An admitted recall counts once, also when it finds nothing. A thrown error returns a plain `500`, and the host continues without context.

## Limits

- Per host turn: one automatic and two deliberate recalls. A new turn starts its counts at zero. A turn lower than the latest turn of the session gets no new allowance.
- Per grant and session: 60 recalls.
- Per grant: 60 recalls in a sliding window of 60 seconds, across sessions.

The Vault stores the counts in `memory_recall_sessions` and the window in `memory_recall_window` (schema 16). A window row of exactly 60,000 ms ago or older is outside the window. Only an admitted recall deletes the old window rows of its grant. Retention deletes rows that are older than 30 days.

The per-vault in-flight limit (at most two memory reads and one capture in flight, deny at once with `429 admission_limited`) comes with the semantic path. Literal recall runs synchronously inside the Vault object, so two recalls never overlap there.

## Search

The search reads two indexed ranges of the current-only registry: the bound project and general memory. It reads at most 128 rows of the current vault epoch from each range, the pilot capacity of active records per scope. So one recall reads at most 256 rows. A row of another project, another epoch, a superseded or retired record, a conflict or quarantine is never in these ranges. The epoch, the rows and their revisions come from one snapshot, so each snippet carries the live ETag.

The query splits into at most 32 terms (`memoryQueryTerms`). A term is an identifier when `isMemoryIdentifier` accepts it: camelCase, PascalCase, snake_case, dotted names, flags, issue keys such as `OAB-76`, error codes such as `TS2345`, or relative paths. The host filter uses the same rule.

- An identifier matches the condition or the conclusion exactly and case-sensitively, as a whole token.
- On its left, a `/` or a `.` ends the token. So `memory.ts` matches `apps/worker/src/memory.ts`, and `MEMORY_ENABLED` matches `env.MEMORY_ENABLED`.
- An identifier also matches as a path or dotted suffix, and a full match ranks first. So for `config.ts`, a record with `config.ts` ranks above a record with `app.config.ts`.
- The server removes a leading `./` or `/` from a term before the identifier check, so `./src/x.ts` and `/src/x.ts` give the identifier `src/x.ts`. The host filter drops a term that starts with `/`, because it can show a local path.
- On its right, the boundary is strict. `OAB-76` matches neither `OAB-761` nor `OAB-76.4`. A `.` at the end of a sentence is not part of the token, so `OAB-76.` matches.
- Another term matches as a whole word after accent and case folding, so `configuración` matches `configuracion`. Terms with the same folded form count once.
- A record without a matched term is not a result. No match means no snippet.

Ranking:

1. Exact tier: records with at least one identifier match, by the count of matched identifiers (high first), then by the count of full-token matches (high first), then project before general (a project exception ranks above a general rule), then the lower memory ID.
2. Fused tier: the other matched records, by reciprocal rank fusion with `k = 60`. The literal list orders by matched term count, then project before general, then the lower memory ID. The semantic list joins this fusion when it exists.
3. On a full tie, the lower memory ID ranks first.

The result keeps the first three records.

## Coverage

`coverage` is `partial` while the memory projection needs reconcile (after a restore, a projection version change or an unfinished pass), else `complete`. `semantic_coverage` is `disabled` until the semantic path exists. A semantic failure never changes `coverage`.
