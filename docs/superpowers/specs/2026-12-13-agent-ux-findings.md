# Agent UX findings from a real MCP session (OAB-98)

Status: design, revision 3.1, 2026-12-13. Revisions 1, 2, and 3 failed adversarial reviews. Revision 3.1 closes the review 3 findings in place. Revision 3 closes their findings mostly by removing parts: no guard flag, no YAML in the gate, no guide content in errors, and bounded guides. Implementation follows in separate tasks.

## Intent

A real agent session in a chat client used Vaultwire MCP to find one task note, read it, and add text to it. It needed 8 calls in 3 rounds, with no errors. The 8 calls used about 1.7 s of Worker time in a job of about 290 s. The rest was client and model rounds. So the lever is fewer rounds, not a faster server.

The session showed seven places where an agent spends more rounds, reads noise, or skips the rules of the vault. This design decides each finding and specifies the accepted changes. The aim is an agent that:

- finds notes in fewer calls, with less noise.
- reads and verifies with fewer rounds and fewer tokens.
- receives the folder rules of the vault before it changes a note there, every time.

## Goals

- Fewer sequential rounds for repeated jobs: find, read, edit, and verify.
- The server tells every MCP client which folder guides apply to a note. In a folder with a guide, an MCP write needs proof that the client received the current text of each guide.
- The invariants stay true. Every mutation is conditional on the exact observed revision. Absence never deletes. An obsolete revision never overwrites. Every collision leaves two visible files or revisions.

## Non-goals

- No change to the `/v1` REST API or to plugin sync. Folder guides apply to MCP tools only.
- No change to the default behavior of `search_notes` without filters (the OAB-82 compatibility rule). A scalar `query` keeps its output.
- No new MCP tool. The tool count stays at 21.
- No change to the agent memory resource (OAB-76). It has its own route, authority, and tools.
- No proof of comprehension. The server proves that it delivered the current guide text to the MCP client. It cannot prove that the client adapter showed the text to the model, or that the agent obeyed it.

## Anti-goals

- A folder guide that blocks the sync plugin, the `/v1` API, or the devices of the owner.
- A gate that accepts a guide revision that is not current, another guide, or an incomplete set of guides.
- An MCP path that creates, changes, restores, or deletes a guide.
- Owner-specific folder names or vault paths in the repository.

## Constraints

- Tool input schemas change only by addition. Each new input is optional.
- Output schemas get new fields. A client that cached an older output schema can reject a result with "data must NOT have additional properties" until it connects again. A client with a compiled schema can keep this failure. The owner accepts both. Such a client cannot get guide tokens, so it cannot write in a folder with a guide. For a mutation, a rejected result is an uncertain outcome: the write can be committed. The instructions tell the agent what to do (see Server instructions).
- `MCP_INSTRUCTIONS` stays at most 2,048 characters. The current text has 1,212 characters.
- No new Worker secret and no Cloudflare resource change.
- Storage: one additive column on `operation_admissions` and one `meta` row for each vault (see Storage). Both need migration and rollback notes in their task.
- Release: one or more `feat(worker)` releases with minor versions.

## Decisions

| # | Finding | Decision |
|---|---|---|
| 1 | One query for each `search_notes` call. A bilingual vault needed three calls. | Accept: `query` accepts a list. |
| 2 | Substring noise: "ebook" matched "Facebook". The agent did not use `whole_word`. | Accept guidance only. Reject a change of the default. |
| 3 | Large frontmatter comes back with each read. | Accept: optional reads of the body only. |
| 4 | One more round to verify each write. | Accept: partial edits return bounded evidence of their changes. |
| 5 | The skill loads in full and repeats the server instructions. | Accept: split and trim the skill. |
| 6 | The agent changed a note before it read the rules of the vault. | Accept: folder guides, server-issued tokens, and an MCP write gate. |
| 7 | The client loads tools on demand, so the agent did not load `read_notes`. | Reject a Worker change. Add a tip to the skill. |

## Approaches for finding 6

- **A. Instructions only.** No server change, but it depends on obedience. The real session shows that obedience is not enough. Rejected.
- **B. The server lists the guide paths in reads (chosen, delivery).** An optional input for this was rejected, because the agent then decides whether to ask.
- **C. A new tool `get_folder_guide`.** Rejected. It adds a tool and makes finding 7 worse.
- **D1. A guide ETag as proof.** Rejected in review 1. Metadata shows the ETag, so a client can copy it without a read. ETags also repeat across paths.
- **D2. A server-issued token from a full guide read (chosen, enforcement).** The DO signs the exact revision that it delivered.

The owner chose B and D2, in one design, and accepts one more round on the first write in a folder with a guide.

Review 2 showed that an opt-in flag in the guide frontmatter brings most of the risk: YAML in the write path, malformed flags, flag removal, and parse budgets. So revision 3 drops the flag. **The presence of a guide file is the opt-in.** The owner picks the guide file name. Every note with that name is a guide. A dedicated name, such as `AGENTS.md`, lets the owner choose the folders one by one. The name of the project index makes every project folder a guarded folder.

## Design

### Finding 6: folder guides

**Configuration.** The deployment variable `MCP_FOLDER_GUIDE_NAME` gives the guide file name.

- Not set or empty: the feature is off. There is no `guide` field, no token, and no gate.
- The name must be one valid path segment from the protocol path rules, end in `.md`, and hold no separator. It must not match the conflict copy name format of spec §7.6.
- An invalid name fails closed. Every MCP mutation returns `guide_config_invalid`. Reads omit `guide`, and the Worker logs the error. The owner fixes the variable.

**Guides and chains.** A guide is a live note at a path whose last segment equals the configured name under the protocol `path_key` rules (Unicode normalization and case mapping, not SQLite `lower()`).

- The guide chain of a path is the list of live guides from the vault root down to the folder of the path. A tombstone is not a guide, and the lookup continues past it.
- The lookup does one indexed point read on the live key for each folder level, at most 32. It selects only path, revision, storage kind, and size. It parses nothing.
- Each lookup runs inside the same transaction as the read or the write that needs it. A batch does not share chain results across items.

**Limits.** A guide is usable when it is stored inline and `files.size` is at most 65,536 UTF-8 bytes. The lookup reads that column, so it needs no content. A chain holds at most 8 guides.

- An unusable guide in a chain makes writes below it return `guide_unusable`, with the path and a reason: `too_large` or `blob`. Reads report the same in `guide.problems`.
- A chain longer than 8 guides makes writes below it return `guide_unusable` with reason `chain_too_long`.
- Only the owner can repair these states, in Obsidian. The gate never treats an unusable guide as absent.
- With these limits, all guides of one path fit in one `read_notes` call: 8 items, at most 524,288 UTF-8 bytes of guide text. JSON escaping can make the serialized result up to six times larger, which still fits the 3,500,000-byte batch budget.

**Delivery.** `read_note`, `read_section`, `read_base`, and each `ok` item of `read_notes` return `guide: { chain: [path, ...] }` when the chain is not empty. The field also holds `problems: [{ path, reason }]` when a guide is unusable. The field never holds ETags, tokens, or guide content.

- When the chain has more than 8 guides, `chain` holds the 8 guides nearest the root, and `problems` holds `chain_too_long` with the path of the first guide that does not fit.
- The skill and the instructions tell the agent: when `guide.problems` is not empty, do not read the guides for tokens and do not write there. Tell the user that the owner must fix the guide.

**Guide tokens.** A read returns `guide_token` only when all these conditions are true:

- The tool is `read_note`, or one item of `read_notes`.
- The path is a usable guide.
- The request has no `offset`, no `length`, and no `exclude_frontmatter`.
- The request has no `etag`, or its `etag` matches. A stale-ETag result has no content, so it has no token.
- The result holds the full guide text.

The DO selects the content, the path, and the revision in one SQLite transaction. That selection is an immutable delivery record. After the transaction, the DO signs that record. A concurrent guide change can make the token stale. It cannot make old content prove a newer revision.

**Token format.**

- `gt1.<payload>.<mac>`, both parts in unpadded base64url.
- The payload is binary: 16 bytes of epoch, 8 bytes of revision (unsigned, big-endian), 2 bytes of path length, and the UTF-8 canonical path (at most 512 bytes). That is at most 538 bytes, or 718 characters. The MAC is 32 bytes, or 43 characters. The longest token has 4 + 718 + 1 + 43 = 766 characters.
- Decoding is canonical. The server rejects padding, other characters, a length field that does not match, and trailing bytes.
- The MAC is HMAC-SHA256 over the domain string `vaultwire-guide-token-v1`, a zero byte, the payload bytes, and the length-prefixed UTF-8 grant ID of the caller.
- The key is 32 random bytes in the `meta` row `guide_token_key_v1`, stored as 43 characters of unpadded base64url text. The existing `meta` value contract (text) stays. The DO creates the row with one insert that keeps an existing row, and reads it back in the same transaction. On each read, the DO decodes the value and checks for exactly 32 bytes. A bad key fails closed with `guide_config_invalid`.
- The epoch is in the payload, so an epoch change makes all old tokens stale. The key does not rotate.

**Write gate.** In a path with a non-empty chain, every MCP mutation needs `guide_tokens`, a list of at most 8 strings, each at most 1,024 characters. The gate applies to `create_note`, `update_note`, `append_to_note`, `append_under_heading`, `replace_in_note`, `set_task`, `delete_note`, `restore_note`, `create_base`, `update_base`, and `delete_base`.

- **Verification.** Before the transactions, the Worker verifies each MAC with Web Crypto. `crypto.subtle.verify` compares in constant time. A malformed token, a bad MAC, another grant, or a duplicate counts as absent. The result is a set of verified `(epoch, path, revision)` tuples.
- **Comparison.** Inside each gate transaction, the DO compares the live chain with the verified set. This is synchronous. The gate passes when every guide in the live chain has a tuple with the same epoch, path, and revision. The gate ignores extra tokens.
- **Refusal.** When a guide has no matching tuple, the tool returns `guide_required` and writes nothing. The error holds only `missing: [path, ...]`, at most 8 paths. It holds no content and no tokens, so the structured result and the text copy are the same small object. The agent reads the missing guides with one `read_notes` call and sends the write again.

**Origin.** Only the MCP route passes through the gate.

- Every code path that creates an admission row takes a required `route` argument: `mcp` or `rest`. This covers mutation reservations, rename source reservations, read admissions, and direct active admissions. The type has no default.
- The DO stores `route` in the admission row. Activation and publication of a mutation fail closed when their `route` differs from the stored value.
- `route` is not part of the operation fingerprint. Retained receipts keep their current fingerprints, so a retry across the deploy still replays.
- The route comes from the authenticated Worker route, never from a tool argument. It is separate from the feed `origin` field, which is a client ID.

**Protected guides.** When the feature is on, MCP refuses with `guide_protected` every mutation whose target path is a guide path, live or not. This covers create, update, append, partial edits, restore, and delete. The configuration rule keeps conflict copy names apart from the guide name. The owner edits guides in Obsidian. The sync plugin and `/v1` stay open for that. This matches the agent rule that agents edit an index note only when the owner asks.

### Mutation sequence

Each MCP mutation follows this order. Plain writes, `append_to_note`, computed edits, and restore all use it.

1. Reserve capacity and the idempotency claim, with `route`. The gate does not run here.
2. Prepare the full operation identity and its fingerprint.
3. Check the current authority, revocation, and epoch. Replay a matching retained receipt, or reject a fingerprint mismatch.
4. In the snapshot transaction, run the gate, then check the target precondition, then select the snapshot.
5. Compute the edit outside the transaction (hash or transform).
6. In the publication transaction, run the gate again, check the precondition again, publish, and store the receipt. When the computation retries, steps 4 to 6 run again.

Rules:

- The fingerprint does not change. `guide_tokens` and `route` are not part of it. A retry with the same key and new tokens is the same request.
- A replay returns the original receipt, even when a guide changed after the commit.
- A `guide_required`, `guide_protected`, or `guide_unusable` refusal is definitive. In the refusal transaction, the DO deletes only the claim row that matches the exact admission ID, client, and key. The admission row stays until normal response settlement. A later cleanup deletes rows only by that admission ID, so it never removes the claim of a new request. An immediate retry with the same key can therefore claim it again.
- An uncertain outcome keeps its claim until its deadline, as today. A transport failure that the Worker observes is not definitive.
- Receipts still expire after 30 days. After expiry, a retry of an opaque-key `append_to_note` can append again, as today.
- The skill rule on keys changes: reuse a key only to retry the same request. New `guide_tokens` do not make a new request. A new target ETag after a merge makes a new edit with a new key.

### Storage

- `operation_admissions.route`: text, nullable, `mcp` or `rest` when set. New code always sets it. A null value marks a legacy row from before the migration, with an unknown route.
- When the feature is on, a legacy row cannot activate or publish a mutation. It fails closed with a retryable error, and its claim follows the normal deadline. The plugin and MCP clients retry with a new admission.
- Deployment order: deploy the code with `MCP_FOLDER_GUIDE_NAME` unset. Set the variable only after the longest admission deadline passes. Legacy rows then never meet the gate. Rollback: unset the variable. The old code ignores the column.
- `meta` row `guide_token_key_v1`: 43 characters of base64url text.

### Finding 1: several queries in one search

`query` accepts a string or a list of 1 to 5 strings.

- **One FTS expression.** The server quotes each literal on its own, doubles internal quotes, and joins the phrases with server-made `OR` operators. A user string cannot inject an FTS operator.
- **One scan.** One snapshot, one ranked candidate stream (bm25 of the combined expression), one result for each path, one global `limit`, and one shared scan budget (1,000 candidates or 8,000,000 bytes). Duplicate strings count once.
- **Membership.** The ranked stream selects the FTS rowid. For each term, one statement gets its members among the candidates: `files_fts MATCH ? AND rowid IN (SELECT value FROM json_each(?))`. That is two bound parameters and at most 5 statements, inside the same snapshot.
- **Confirmation with filters.** A term that is not an FTS member of a note is `absent` for that note. Only member terms go to the JavaScript fold, which runs once for each candidate body. A member term becomes `confirmed`, `rejected`, or `undecided`.

| Term states in the note | Result |
|---|---|
| At least one member term confirmed | Keep. `matched_query` is the first confirmed term in input order. Its occurrence gives the snippet and the heading. |
| No term confirmed, at least one member term undecided | Keep, with the FTS snippet and `matched_query: null`. |
| Every term rejected or absent | Drop. |

- **Without filters.** The list uses the FTS snippet, and `matched_query` is `null` with no second scan.
- **Output.** `matched_query` appears only when `query` is a list. A scalar `query` keeps its current output exactly.

### Finding 2: guidance for whole words and body scope

No default changes. The `search_notes` description and the skill tell agents to use `whole_word: true` for a word and `scope: "body"` to skip frontmatter.

### Finding 3: reads of the body only

`read_note` and each `read_notes` item accept `exclude_frontmatter: true`.

- **Boundary.** The server finds the boundary before it cuts a fragment. It uses the existing rule: CRLF, lone CR, a `...` closing line, and UTF-16 surrogate pairs. It reads a prefix of 65,536 UTF-16 code units plus 2 units of lookahead. A closing line counts only when its line end is inside the prefix, or when the note ends there. So a line that the window cuts is never a false closing line. The cases:
  - The note does not start with an opening line: no frontmatter, and `body_offset` is 0.
  - A closing line is complete inside the prefix: the body starts after it.
  - The note ends inside the prefix without a closing line: no frontmatter, and `body_offset` is 0.
  - The note continues past the prefix without a complete closing line: the item fails with `frontmatter_too_large`.
- Inline notes and blobs use the same rule. A blob reads only that prefix of its stream.
- **Offset.** The result gets `body_offset`, the UTF-16 offset of the body start in the full note.
- **Window.** `offset` and `length` keep full-note coordinates. The window is `[max(offset, body_offset), offset + length)`, cut to the note length. When the window is empty, `content` is an empty string.
- **Truncation.** `truncated` is true when body text exists before the window start or after the window end. A full body read with no `offset` is not truncated.
- **Stale ETag.** A result for an `etag` that does not match is the same as today: the current ETag and no content. It has no `body_offset`.
- **ETag.** The ETag stays the ETag of the full note.
- **Batches.** In `read_notes`, `exclude_frontmatter` is part of the deduplication identity: `[path, etag, offset, length, exclude_frontmatter]`.
- **Warning.** The skill tells agents: never build an `update_note` from body-only content. The full-note ETag allows that write, and it deletes the frontmatter.

### Finding 4: partial edits return bounded evidence

`replace_in_note`, `set_task`, and `append_under_heading` return `changes` on a new commit. `changes` is evidence, not full verification.

- The server builds `changes` from the exact publication candidate, in final-note coordinates.
- `replace_in_note` returns one entry for each edit: `edit_index`, `match_count`, and `regions`. A region holds a final-coordinate range, its text, and a context window.
- **Limits.** At most 16 regions for each edit and 64 for each operation. Each region text with its context is at most 512 code points. All of `changes` is at most 16 KiB serialized. The edit counts every match, but it keeps positions only up to the region limit. An entry that hits a limit has `truncated: true`.
- **Later edits.** When a later edit changes the text of an earlier region, the earlier entry has `superseded: true` and no regions. The server tracks at most the kept regions, so this work stays bounded.
- A deletion reports a zero-length region with its context. Adjacent deletions of one edit share one zero-length region, so an entry can have fewer regions than `match_count` without `truncated`.
- `set_task` returns an excerpt of the final task line, and `append_under_heading` returns an excerpt of the appended text with context. Both use the same limits.
- **Text copy.** `changes` is in `structuredContent` only. The text copy of the result holds the receipt and a one-line summary, so the evidence does not appear twice.
- **Replay.** A replay returns `replayed: true` and no `changes`. A non-persisted result flag goes from the mutation coordinator through the DO RPC and the application outcome to the MCP result. Stored receipts and their byte counts do not change.
- **When to read.** The agent reads the note again when `changes` is absent, `replayed` is true, an entry is `truncated` or `superseded`, or the evidence does not show the intended result.

`update_note` and `create_note` keep their receipts, because the agent sent the full content. `append_to_note` keeps its receipt too. It sends only the appended text with the epoch, and the agent verifies it by a read when needed.

### Finding 5: a smaller skill

`skills/vaultwire/SKILL.md` keeps the core rules, the tool map, and the workflows, in about 120 lines or fewer. The failure and recovery table moves to `skills/vaultwire/references/failures.md`. The same SEP-2640 catalog serves both files, and the client loads the reference on demand. The text that repeats `MCP_INSTRUCTIONS` goes. The skill content tests cover both files: tool names and the privacy guard. Clients of the 2025 protocol era get no skills, as today, so the instructions must stand alone.

### Finding 7: tools on demand

No Worker change. The skill adds: "If your client loads tools on demand and you will read three or more notes, load `read_notes` first."

### Server instructions

`MCP_INSTRUCTIONS`, the skill, the spec, and the instruction tests change together. Within the 2,048-character limit, the instructions:

- replace "After each write, read the note again to verify the change." with: "After a partial edit, check `changes`. Read the note again when `changes` is absent, replayed, truncated, superseded, or unclear. After other writes, read the note to verify."
- add: "When a result has `guide`, read each guide in its chain in full with `read_notes` before you change notes there. Pass their `guide_token` values in `guide_tokens`."
- add: "When a write result fails output schema validation, the write can already be in the vault. Read the note before you retry, and keep the same key and arguments. Then ask the user to start a new session."

## Expected rounds

Sequential rounds for one job, with no guide in cache and no parallel work. A chain of 1 to 8 usable guides needs one `read_notes` call, so the numbers do not change with depth. These are design estimates. The follow-up tasks measure them.

| Workflow | Today | With this design |
|---|---:|---:|
| Search in two languages, three terms | 1 (parallel) or 3 | 1 |
| Read, partial edit, verify | 3 | 2 |
| Read, partial edit, in a folder with a guide, first write | 3 | 3 (read, read guides, edit) |
| The same, later writes in that folder | 3 | 2 |
| An agent that ignores `guide`, in a folder with a guide | 3 | 4 (refusal, read guides, edit) |
| Read, full update, verify, in a folder with a guide | 3 | 4 |

The guarantee costs one more round on the first write in a folder with a guide. The owner accepts it.

## Cost bounds

| Operation | Bound |
|---|---:|
| Chain lookup | 32 indexed point reads, no parsing |
| One mutation | 2 chain lookups for each computation attempt, at most 8 MAC checks |
| One `read_notes` batch | 25 chain lookups (800 point reads), at most 25 token signatures |
| Guide text for one target path | 8 × 65,536 UTF-8 bytes, up to 6 times more as serialized JSON |
| Guide text in one batch | 25 usable guides, inside the existing 3,500,000-byte result budget |
| List search membership | 5 statements of 2 bound parameters |
| `changes` | 64 regions, 16 KiB serialized |
| `guide_required` error | 8 paths |

The follow-up tasks measure calls, sequential rounds, serialized bytes, and DO work for cold and warm guide flows, at depth 32 and with a 25-item batch.

## Measurement (OAB-98 acceptance criterion 3)

The original session is measured. Its usage data stays in the private task note, not in this public repository.

## Review closure

Review 1 (19 findings) and review 2 (18 new findings) map to these parts of revision 3.1. Review 3 found 11 more, and revision 3.1 closes them in place:

| Finding | Closure |
|---|---|
| R3-1 Size in UTF-16 cannot come from metadata | The limit is 65,536 UTF-8 bytes from `files.size`. |
| R3-2 Route in the fingerprint breaks receipts | The fingerprint does not change. The route lives only in the admission row. |
| R3-3 Read admissions also need the route | Every admission creator takes `route`. |
| R3-4 Batch signatures | The cost table says 25 signatures per batch. |
| R3-5 A cut line can look like a closing line | Lookahead and four explicit boundary cases. |
| R3-6 Token length depends on the encoding | Binary payload with an exact maximum of 766 characters, canonical decoding. |
| R3-7 Raw key bytes break the `meta` text contract | The key is base64url text, decoded and checked. |
| R3-8 Old admissions have no known route | Null route is legacy, fails closed with the feature on, and the deployment order avoids it. |
| R3-9 Chains longer than 8 in reads | `chain_too_long` problem, and the agent does not write. |
| R3-10 Text bounds mixed units | UTF-8 and serialized bounds stated apart. |
| R3-11 Conflict copy names | The configuration rejects a guide name in the conflict copy format. |

Reviews 1 and 2 map as follows.

| Area | Findings | Closure |
|---|---|---|
| Proof of delivery | R1-1, R1-2, R2-2, R2-4 | Token only from a full read of a usable guide. The DO signs the revision that it selected with the content. The token binds epoch, path, revision, and grant. |
| Guide changes through MCP | R1-3, R1-7, R2-1 | Every guide path is owner-only for MCP mutations, with no exception. |
| Obsolete parent guides | R1-4 | The gate needs a token for every guide in the live chain. |
| Malformed and large guides | R1-8, R2-3 | No flag and no YAML. Unusable guides block writes below them with a typed refusal. |
| Origin | R1-5, R2-9 | Required `route` stored in the admission and checked at activation and publication. |
| Transaction order | R1-6, R1-11, R2-5 | Six-step sequence. The gate runs in the snapshot and publication transactions and again on each retry. |
| Crypto in transactions | R2-6 | Async MAC verification first, synchronous tuple comparison in the transaction. Atomic key creation and a checked key. |
| Idempotency claim | R1-10, R2-10 | A definitive refusal deletes only its exact claim row. Cleanup goes by admission ID. |
| Replay flag | R1-12 | Non-persisted result flag through the RPC. |
| Error size and text copy | R1-14, R2-7, R2-8 | `guide_required` holds only up to 8 paths. No content and no tokens. |
| Lookup cost and batches | R1-9, R2-11, R2-12 | Point reads with no parsing, inside each item transaction. No cache across items. Cost table. |
| Token input bounds and configuration | R2-17 | At most 8 tokens of 1,024 characters. A configuration that is not valid fails closed. |
| List search | R1-15, R1-16, R2-13, R2-14 | One quoted OR expression, `json_each` membership, and FTS membership before confirmation. |
| Edit evidence | R1-13, R2-15, R2-16 | Region, size, and tracking limits for all three tools. Evidence only in `structuredContent`. |
| Body-only reads | R1-17 | Boundary window, truncation, stale ETag, and deduplication rules. |
| Instructions and rounds | R1-18, R1-19, R2-18 | New verification rule. Compiled-schema clients stated. Round table holds for any chain depth. |

## Left to the builder

- The SQL for the chain lookup.
- The context window size inside the region bound.
- The test layout, and the split of the work into releases.

## Follow-up tasks

- Folder guides: configuration, lookup, delivery, tokens, origin, gate, protection, storage, and the instruction rules (finding 6).
- Search and read changes (findings 1, 2, and 3).
- Edit evidence and skill changes (findings 4, 5, and 7).
