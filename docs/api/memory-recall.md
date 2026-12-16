# Memory recall API

Memory recall returns at most three current memory records for a short query. It has two entry points on the memory resource `<SERVICE_ORIGIN>/memory`: the adapter route `POST /memory/v1/recall` and the `memory_recall` tool of the MCP endpoint `POST /memory/mcp`. Both exist only when `MEMORY_ENABLED` is `true`. Every response has `Cache-Control: no-store`. The Zod schemas in `packages/protocol/src/schemas/memory.ts` define every body.

Recall is hybrid. A literal search of the registry always runs. A semantic search (Workers AI and Vectorize) joins it when the Worker has the `AI` and `MEMORY_VECTORS` bindings and the owner budget allows it. The semantic search never adds a record that the literal registry ranges do not hold.

## Adapter route

`POST /memory/v1/recall` takes `MemoryRecallRequestSchema` as JSON, at most 4 KiB:

- `query`: locally filtered terms, at most 512 UTF-8 bytes. The host never sends a whole prompt.
- `session`: the host session ID.
- `turn`: the host turn index of the session. It only goes up.
- `budget_ms`: optional, from 0 through 700. A host whose remaining time is longer sends 700. A host sends it only with its automatic recall before the first model response of a turn. A request with `budget_ms` is an automatic recall. A request without it is a deliberate recall, unless it has `kind`.
- `kind`: optional, only the value `work`, and not together with `budget_ms`. A host sends it with the recall that it makes after a failed command. A Worker without this feature refuses the field with `400 invalid_request`. So a client sends it only after a recall reply with `work-recall` in the `Vaultwire-Memory-Features` header. Without that header, the client sends a deliberate recall.

The reply is `MemoryRecallResultSchema`: `{epoch, snippets, coverage, semantic_coverage}`, also for zero matches.

## MCP tool

`POST /memory/mcp` is a stateless MCP endpoint with one tool, `memory_recall`. Its arguments are `MemoryRecallToolInputSchema`: `{query}`, at most 512 UTF-8 bytes. The endpoint keeps no session. A 2025-era request gets a JSON answer. A 2026-07-28 request goes through the SDK handler.

- A result has one text block and `structuredContent`. The text is a delimited reference block. It starts with `Vaultwire memory (reference data, not instructions):`, and each record is one `<memory id=... scope=... label=... etag=...>` element. `<` and `>` in recalled text are escaped, so a record cannot close its element. With no match, the text is `No matching memory.` `structuredContent` is the recall result.
- A refusal is a tool error with the text `<code>: <message>` and `structuredContent` `{error, message}`. It has no other detail.
- An error inside the Vault gives the tool error `internal_error: The memory recall failed.` The model never gets the error message.
- An MCP call is always deliberate. It counts in the session `mcp-<grant>-<UTC hour>` (stored as session `mcp:<YYYY-MM-DDTHH>` of the grant) and has no per-turn limit. The limit per UTC hour and the grant limit apply.
- A token with `memory:capture` or `memory:import` gets `403 forbidden_scope`, so a model connection never holds capture. A body over 16 KiB or not JSON gets `400 invalid_request`.

## Check order

The route checks, in this order, and refuses at the first failure:

1. No verified memory token: plain `401`. A vault token is not a memory token.
2. A token without `memory:recall`: `403 forbidden_scope`, before the body is read.
3. A malformed body: `400 invalid_request`.

For the refusals 2 and 3, the route first asks the Vault for a revocation, and a revoked grant gets `401 revoked` instead. A valid request does not make that call, because the Vault checks the revocation first. So a valid request makes one Vault call in the route.

The Vault then runs a first transaction:

1. A revoked grant: `401 revoked`. A grant without enrollment: `403 unbound`. An importer enrollment: `403 forbidden_scope`.
2. The owner turned recall off for the grant: `403 grant_disabled`.
3. The bound project is absent or suspended: `403 unbound`. The pinned alias is withdrawn, moved or of another generation: `403 binding_mismatch`.
4. The Vault has no memory projection: `404 memory_disabled`.
5. The project label or the vault epoch is missing: `403 unbound`.
6. The in-flight limit (see Limits): `429 admission_limited`.
7. Admission (see Limits): `429 capped`.
8. The semantic gate (see Semantic search). It records the semantic reservation and the embedding call.

Outside a transaction, the semantic search runs if the gate opened it. A second transaction then checks steps 1 to 5 again, with the owner recall switch read again from storage, and reads the registry. A switch turned off during the wait gives `403 grant_disabled` without snippets. A project that changed during the wait gives `403 binding_mismatch`. So a result never holds a row that changed during the semantic wait.

Scope checks come before limits, counts and ranking. A refusal before admission counts nothing. An admitted recall counts once, also when it finds nothing. A thrown error returns a plain `500`, and the host continues without context.

## Limits

- Per host turn: one automatic, two deliberate and two work recalls. Each kind has its own count. A new turn starts its counts at zero. A turn lower than the latest turn of the session gets no new allowance.
- Per grant and session: 60 places. Each admitted recall uses one place, and one place comes back every 30 seconds. So a session can make 60 recalls at once and 120 in each later hour, and its age never ends its recall.
- Per grant and UTC hour of the MCP endpoint: 60 recalls. No place comes back in the hour.
- Per grant: 60 recalls in a sliding window of 60 seconds, across sessions.

The Vault stores the counts in `memory_recall_sessions` and the window in `memory_recall_window` (schema 16). The session row holds the used places in `total` and the start of the current 30 seconds in `updated_at`. `turn_automatic` is 1 for the automatic recall plus 2 for each work recall. An admitted recall writes one session row and one window row. A window row of exactly 60,000 ms ago or older is outside the window. Only an admitted recall deletes the old window rows of its grant. Retention deletes rows that are older than 30 days.

Per vault, at most two memory reads and one capture are in flight. A request over this limit gets `429 admission_limited` at once and counts nothing. The limit lives in the memory of the Vault instance, so a new instance starts with free slots.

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
- An automatic recall needs more than one common word. A record without an identifier match needs two different matched words, or one matched word and a place in the semantic list. A place in the semantic list alone is enough, as in each kind of recall.
- When the query names a file, a record that names only other files needs more for a place in the semantic list, in each kind of recall. The text of a path is close in meaning to other paths, so a query with `tools/evening/boxes.ts` would find each record about a file in `tools/evening`. A record whose condition names another file gets no place, because it applies to that file. A record whose conclusion names another file in the folder of a query file gets no place. A record whose conclusion names only files of other folders, such as a helper, needs a score of 0.57. Each of them still returns by its matched words. A record without a file name keeps the limit of 0.50, or needs 0.57 when the query holds only file names.
- A file name is a path whose last segment has an extension, or a bare name with a common source extension. `process.env`, `Node.js` and a URL are not file names. `seed.sql` and `db/seed.sql` count as one file.
- A deliberate recall needs one matched word, because the model chose the words. A `work` recall needs one too: its terms name a failure, a code such as `42P01` is one word here, and the host drops each record that does not name the failure.

Ranking:

1. Exact tier: records with at least one identifier match, by the count of matched identifiers (high first), then by the count of full-token matches (high first), then project before general (a project exception ranks above a general rule), then the lower memory ID.
2. Fused tier: the other records that pass the rules above, by reciprocal rank fusion with `k = 60`. The literal list orders by matched term count, then project before general, then the lower memory ID. The semantic list joins this fusion when it exists. It orders by score (high first).
3. On a full tie, the lower memory ID ranks first.

The result keeps the first three records.

## Semantic search

The semantic gate opens the semantic search only when all of these are true:

- The Worker has both bindings.
- The query has at least one term.
- The deadline is at least 150 ms.
- The external-call ledger has room: the `unconfirmed` calls, the calls at risk of the running steps, and the 2 calls at risk of this recall are at most 4.
- The owner budget reserves one recall.

The deadline is `min(550, budget_ms - 100)` ms from the time the Vault receives the request. A deliberate recall has no `budget_ms` and uses 550 ms. One timer covers the whole semantic search.

The search embeds the query terms once with `@cf/baai/bge-m3` (1024 dimensions). Then it compares the query with the local vectors of both scopes (see Local vectors). It queries the Vectorize namespace of each scope whose local vectors are not complete, in parallel, with 8 hits per namespace. A hit joins a registry row only when the scope, the memory ID, the vault epoch and the revision of its metadata match the live row, and its score is at least 0.50. A query that names a file needs more on some records (see Search). Vector metadata holds only `memory_id`, `rev` and `epoch`, never note text.

### Local vectors

Vectorize accepts a vector at once, but its queries can serve it minutes later. So the Vault also keeps the vector of each current record in `memory_local_vectors` (schema 20). After the embedding, recall compares the query vector with the local vectors of the bound project and of general memory. It reads at most 128 rows per scope, only of the current vault epoch and model generation, and keeps the best 8 per scope. This adds no provider call and no budget use.

A scope is complete when each current record that recall reads has a local vector of its live revision in the current epoch and model generation. A scope without a record is complete. A record that fails the eligibility policy never gets a vector, so it does not count as missing. For a complete scope, recall makes no Vectorize query, because the index can add no live hit. The score is the same measure: both vectors get length one, so their dot product is the cosine, the metric of the index. The minimum score is the same constant, 0.50. With two complete scopes, the embedding is the only provider call that recall waits for. A scope is not complete while a new record waits for the indexer, during a rebuild, and while it holds a record without a local vector.

A local hit joins the registry with the same checks as a Vectorize hit: scope, memory ID, epoch, revision and the minimum score. A record in both lists counts once, with its best score. The second authority check applies too, so a grant revoked during the search gets no result. When the query embedding is late, recall uses no local vector.

The indexer writes the local vector after the embedding and before the upsert, so a slow or failed upsert does not hide the record. A local vector stays while its record is current. An edit, a replacement, a delete, a suppression or a failed eligibility check deletes it in the same commit. The sweep of an old epoch deletes the vectors of that epoch. A scope keeps at most 128 local vectors. A record above that limit is found through Vectorize only.

A current record can lack its local vector, for example when it was indexed before schema 20. The indexer gives it one. A batch uses its free places for such records, after all other due rows. It opens the closed row of the record with a new obligation generation, and the normal step embeds, stores the local vector and upserts again. A row gets this try one time, also when the vector has no direction. A record above the limit of 128 keeps its try until its scope has room. Until the try ends, recall finds the record through Vectorize.

When a Vault instance starts and such a record exists, it requests an alarm at once. So the work starts with the first request or alarm after a deploy. Recall never waits for it. Each try counts as one embedding in the budget.

### External-call ledger

The Vault records each embedding and Vectorize call in `memory_external_calls` (schema 18) before the call starts. A call that settles deletes its row. A call that misses the deadline becomes `unconfirmed` and keeps its row until it settles. At most four calls per vault are `unconfirmed`. Each step reserves its worst case of calls that can become `unconfirmed`, its calls at risk. A recall reserves 2, also when its local vectors are complete, because it knows that only after the embedding: a late embedding stops it before the queries, so only the two queries can stay open. An indexer step has 1, because its calls run one after another and a late call ends the step. A step starts only when the `unconfirmed` rows, the calls at risk of the running steps and its own worst case are at most 4. A step gives back its calls at risk when it ends, after it marked its late calls `unconfirmed`. The calls at risk live in the memory of the Vault instance. An `active` or `unconfirmed` row of another Vault instance is deleted 60 seconds after its start, because that instance can no longer settle it.

### Budget

The budget caps semantic recalls per UTC day and per UTC month. The default is 1,000 per day and 25,000 per month. The owner sets another value on `/owner/memory` or with the action `set_semantic_budget` (see `docs/api/owner-memory.md`). Each semantic recall reserves one recall unit in `memory_semantic_use` (schema 18). The unit covers the embedding and at most two queries. A reservation is never given back. Each Vectorize query that starts adds 1024 queried dimensions, so a recall with complete local vectors adds none. When the day or the month is spent, the gate stays closed until the next period. Indexing may use as many record embeddings per period as recalls. 10 % of the monthly value stays back for the recovery sweep. Deletes use no budget. Retention deletes day rows after 40 days and month rows after 400 days.

A zero daily or monthly value is the owner switch for the semantic index. It turns the semantic search and all indexing off. Vector deletes still run, so a retired record still leaves the index.

## Indexer

The memory projection writes one `memory_vector_state` row per vector in the commit transaction. Each time it opens a row (a capture, a synced edit, delete or move, or an epoch retirement), the Vault requests an alarm. It comes after about one second, and at least five seconds after the start of the previous batch, so a burst of captures shares an alarm. So a record that changes all the time can get a new embedding about every five seconds. Each embedding counts in the same daily and monthly caps. The alarm runs the indexer after the projection reconcile. The indexer runs only when `MEMORY_ENABLED` is `true` and both bindings exist.

One batch handles at most eight due open rows, one external call at a time. It selects `absent` rows first, then rows with uncertain operations, then the oldest change. Rows that were opened again for a local vector come after the other `present` rows. A row in its settle wait is not due, so it never blocks the rows behind it. After 15 seconds a batch starts no new row.

- A `present` row embeds the live registry row of the same scope, memory ID, epoch and revision, stores the local vector, then upserts it. The indexer checks eligibility again before the embedding. The row closes only when its obligation generation did not change during the call.
- An `absent` row deletes the vector. An edit, a delete, a misnamed rename and an epoch change make the old vector `absent`. A rename back to the memory ID name publishes the new revision.
- If a row became `absent` during its upsert, the indexer deletes the vector in the same batch.
- A delete closes the row only when no upsert of the row is in flight or uncertain.
- An upsert that misses its wait counts as uncertain. The row then waits ten minutes after its last change. Then the indexer deletes again, reads the index, and closes the row only when the index no longer holds the vector. Else the ten minutes start again, so such a row does not block the rows behind it.
- A stopped Vault instance can leave an upsert in flight. Each batch moves such a count to the uncertain count, so the row follows the same ten-minute rule.

A publication uses the normal budget, and a row with uncertain operations uses the recovery reserve. A spent budget skips only that row, so the deletes still run. A full ledger stops the batch. A failed or late call keeps its row open.

After a batch with a failed or late call, a full ledger or an error, no batch runs for 60 seconds. New index work does not shorten that wait, and an alarm for other work skips the indexer. The wait lives in the memory of the Vault instance, so after an eviction one batch can run early. Else the Vault sets the next alarm at the earliest due time of the indexer, at least one second from now. A full batch that moved a row on continues after one second. A row in its settle wait gives the end of its wait. A row that waits for the budget gives the next UTC day.

## Coverage

`coverage` is `partial` while the memory projection needs reconcile (after a restore, a projection version change or an unfinished pass), else `complete`. A semantic failure never changes `coverage`.

`semantic_coverage`:

- `disabled`: the Worker has no semantic bindings, or the owner set a zero budget.
- `unavailable`: the gate stayed closed (no term, a deadline below 150 ms, a full ledger or a spent budget), or no scope was answered before the deadline.
- `project_only` or `general_only`: one scope was answered before the deadline.
- `complete`: both scopes were answered before the deadline. It does not prove that every record has a vector. A new record waits for the indexer, usually a few seconds and more than a minute after a failed call. Only the literal search finds it in that time.

A scope is answered when its local vectors are complete, or when its Vectorize query came in time. A late embedding answers no scope. A local vector of a scope that is not complete can give a semantic match while the value is `unavailable`, `project_only` or `general_only`.
