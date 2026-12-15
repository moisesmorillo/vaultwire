---
name: vaultwire
description: Use this skill when you search, read, create, or change notes in an Obsidian vault through the Vaultwire MCP tools, for example search_notes, read_note, update_note, append_to_note, query_notes, or the Base tools. It gives the safe rules for revisions (epoch and etag), idempotency keys, write checks, recovery with history and restore, and note links. It also gives the tool sequence for each common task.
---

# Vaultwire: use an Obsidian vault safely

Vaultwire gives you an Obsidian vault through MCP tools. Each change makes a new revision, and the owner sees it on each device. The server instructions give the general rules. This skill adds the tool map and the workflows. For error codes and recovery, read [references/failures.md](references/failures.md).

## Core rules

1. Change a note only at the exact `etag` that you read. Never force a write over a newer revision.
2. Use a fresh `idempotency_key` (a new UUID) for each write that takes a key. Reuse a key only to retry the same request with the same arguments.
3. After a partial edit, check `changes`. After other writes, read the note again.
4. Warning: never build an `update_note` from body-only content. A read with `exclude_frontmatter` returns only the body, but its `etag` is the `etag` of the full note. An `update_note` with that body deletes the frontmatter.
5. Follow the folder that the user or the server instructions name. `Agents/` is the Vaultwire default for agent notes.
6. If your client loads tools on demand and you will read three or more notes, load `read_notes` first.

## Concepts

- **Path**: a vault path such as `Projects/Alpha/plan.md`. Paths are case-sensitive. Do not start a path with `/`.
- **Epoch**: the identity of the current vault generation. Each tool result has `epoch`. `create_note`, `append_to_note`, `create_base`, and `upload_attachment` need it, because they have no `etag`.
- **ETag**: the identity of one note revision. Each read returns `etag`. A new revision gets a new `etag`. Use the new `etag` from a receipt for the next edit.
- **Receipt**: a successful write returns `{epoch, etag}`. A retry with the same key and request returns the first receipt and does not write again.
- **Scopes**: `vault:read` reads, `vault:write` creates, changes, and restores, and `vault:delete` deletes. `vault:write` does not include `vault:delete`.
- **Frontmatter**: the YAML block at the start of a note, between a first `---` line and the next `---` or `...` line.

## Tools

- Find: `search_notes` (literal text, with the filters `prefix`, `whole_word`, `scope`, `include_heading`, `limit`), `list_notes` (metadata by `prefix` or `glob`, where `*` stays in one folder, `**` crosses folders, and `?` is one character), `query_notes` (typed frontmatter properties, never bodies).
- Read: `read_note` (one note, or a fragment with `offset` and `length` in UTF-16 code units), `read_notes` (1 to 25 notes in input order), `read_section` (one heading section with its range), `get_history` (retained revisions, oldest first).
- Write: `create_note` (absent path, current `epoch`), `update_note` (full content at the exact `etag`), `append_to_note` (end of note, `epoch` and key), `append_under_heading` (end of one heading section, exact `etag` and key).
- Change part of a note: `replace_in_note` (`old_string` and `new_string`, or an `edits` list of 1 to 50 edits applied in order, all or nothing), `set_task` (check or uncheck one task by `task` or `block_id`).
- Delete and recover: `delete_note` (exact `etag`, needs `vault:delete`), `restore_note` (`source_etag` of a revision that is not deleted, `current_etag` of the newest revision, and `as_conflict_copy` true when the note still exists).
- Bases: `list_bases`, `read_base`, `validate_base` (structure only), `create_base` (current `epoch`), `update_base` (exact `etag`), `delete_base` (needs `vault:delete`).
- Attachments (files that are not Markdown, Canvas, or Base): `list_attachments`, `read_attachment` (whole file as base64, at most 1,000,000 bytes, or with `mode: "url"` a `download_url` for up to 25,000,000 bytes), `upload_attachment` (absent path, current `epoch`, base64 bytes, at most 1,000,000 bytes), `begin_attachment_upload` (an `upload_url` for up to 25,000,000 bytes, from `path`, `epoch`, `sha256`, and `size`). A transfer URL works one time and expires after 10 minutes (`expires_at`). Anyone with the URL can use it, so do not show it to other people and do not write it into a note. When the owner revokes your client, its open URLs stop working. Any client with `vault:read` can read an attachment that you upload, because the vault has no per-folder access control.

## Workflows

### Get context for a task

1. Use `search_notes` with words from the task. Add `prefix` when you know the folder.
2. Set `whole_word: true` when you search for a word, so longer words do not match. Set `scope: "body"` to skip frontmatter.
3. Use `query_notes` when the task names frontmatter properties, for example a status or a due date.
4. Read only the relevant paths with one `read_notes` call. Use `read_section` for one section.
5. Keep each `etag` for the next edit.
6. When a result has `guide`, read each guide in its `chain` in full with one `read_notes` call before you change notes in that folder.
7. On each write there, pass the `guide_token` of each guide from that read in `guide_tokens`.
8. When `guide.problems` is not empty, do not write there. Tell the user that the owner must fix the guide.

### Create a note

1. Use `search_notes` or `list_notes` to find a note for the same subject. If one exists, update that note.
2. Write the content with frontmatter. Include `created` (the date) and `source` (who or what made the note).
3. Call `create_note` with `path`, `content`, the current `epoch`, and a fresh `idempotency_key`.
4. Read the note again and make sure that the content is correct.

```yaml
---
created: 2026-01-31
source: agent
---
```

### Change a full note

1. Call `read_note` without `exclude_frontmatter`. Keep `etag` and the full `content`.
2. Make your change in that full text. Then call `update_note` with `path`, the new `content`, and that `etag`.
3. Read the note again to verify the change. Use `update_note` only when you change most of the note.

### Partial edits

1. Call `read_section` or `read_note`. Keep the `etag`.
2. For a text change, call `replace_in_note` with exact `old_string` and `new_string` values. Matching is exact and case-sensitive. `old_string` must occur one time, or set `replace_all` to true.
3. For a task, call `set_task` with `task` or `block_id`, `done`, and the user's local date in `date` (`YYYY-MM-DD`).
4. To add text under a heading, call `append_under_heading` with `heading` (the text without `#` markers), `text`, and the exact `etag`. Only body headings count. Start `text` with a line break when it must start on a new line.
5. Check `changes` in the result. Each entry has `edit_index`, `match_count`, and `regions`. A region has `offset` and `length` in the final note, its `text`, and `before` and `after` context. Adjacent deletions of one edit share one zero-length region, so `regions` can be fewer than `match_count` without `truncated`. When you see only the text of the result, use its summary: it gives `match_count` and the `offset` and `length` of each region. Compare each `length` with the text that you sent.
6. Read the note again when `changes` is absent, `replayed` is true, an entry is `superseded`, a `truncated` entry has fewer `regions` than `match_count`, or the regions do not show the result that you intended. When each match has its region, do not read the note again for `truncated` alone. Then only the region `text` is cut: the server wrote your exact text, and the region shows its start and its place.

### Append text

- To add text at the end of a note, call `append_to_note` with `path`, `text`, the current `epoch`, and a fresh `idempotency_key`.
- If you do not get a receipt, retry with the same key and the same text. Do not make a new key for a retry.

### Agent memory and daily logs

1. Use the folder that the user or the server instructions name. When they name no folder, use `Agents/`.
2. Write one daily log note for each day, for example `Agents/Log/2026-01-31.md`. Create it with frontmatter if it does not exist. Else append to it.
3. Write short entries that a person can read. Do not copy large note content into the log.

### Tasks and frontmatter queries

1. Call `query_notes` with `prefix` or `glob` and `where` predicates: `eq`, `ne`, `in`, `exists`, `gt`, `gte`, `lt`, and `lte`.
2. Types are strict. The string `"1"` is not the number `1`. Absent, `null`, and `false` are different. `ne` also matches a note without the property, so add `exists: true` when you need a value.
3. Use `properties` to get the values that you need. Then read the selected notes with `read_notes`.
4. When the result has `next_cursor`, send it as `cursor` with the same query. If `changed` is true, start again without a cursor.
5. `sort` compares strings by UTF-16 code units, not by meaning. For an order of meaning, such as `high`, `medium`, `low`, sort the rows yourself or run one `eq` query for each value in that order.

### Get a link to a note

1. Use the `url` from `read_note`, `list_notes`, `search_notes`, `query_notes`, or `read_notes`. For one known path, call `list_notes` with an exact `prefix` or `glob`.
2. Some paths have no `url`, for example a path with a literal `#`. Then give the path. Never change the host or the format of a returned `url`.

### Bases

1. Call `list_bases`, then `read_base` for the current YAML and its `etag`.
2. Write the new YAML. Keep the formula and summary values as YAML strings.
3. Call `validate_base` with the YAML and fix each diagnostic.
4. Call `create_base` with the current `epoch`, or `update_base` with the exact `etag`. Then call `read_base` again.

### Add an attachment

1. Up to 1,000,000 bytes: encode the bytes as standard base64, optionally compute the SHA-256 digest as lowercase hex, and call `upload_attachment` with `path`, the current `epoch`, `content_base64`, `sha256`, and a fresh `idempotency_key`.
2. Larger, when you can run a shell command: compute `sha256` and `size` (for example `shasum -a 256 scan.pdf` and `wc -c < scan.pdf`), call `begin_attachment_upload` (with `guide_tokens` when the folder has a guide), and send the file one time with the returned `method`, `headers`, and `upload_url`, for example `curl -X PUT --data-binary @scan.pdf -H "X-Content-SHA256: $sha256" -H "X-Content-Size: $size" "$upload_url"`. A `201` has the new `etag`. After a lost connection, send the same file to the same URL again. A completed upload returns the same `etag`. Verify with `list_attachments` or `read_attachment` with `mode: "url"`.
3. To read a large attachment, call `read_attachment` with `mode: "url"` and download `download_url` one time before `expires_at`. For a second download, get a new URL.
4. To link the file from a note, add an Obsidian link such as `![[scan.pdf]]` with a note edit.

### Recover a note

1. Call `get_history` with the path. Each entry has `etag`, `deleted`, `origin`, and `at`. The last entry is the newest revision.
2. Choose a revision that is not deleted. You cannot restore a deletion.
3. Call `restore_note` with `source_etag` (the old revision) and `current_etag` (the newest entry). If the newest entry is not deleted, also set `as_conflict_copy` to true. The server writes in place and keeps the displaced revision in the history.
4. Read the note again, and tell the user what you restored.

### Delete a note

1. Ask the user and name the path. Read the note and keep its `etag`.
2. Call `delete_note` with `path` and `etag`.
3. Tell the user that `get_history` and `restore_note` can recover the note.
