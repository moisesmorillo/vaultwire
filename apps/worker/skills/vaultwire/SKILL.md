---
name: vaultwire
description: Use this skill when you search, read, create, or change notes in an Obsidian vault through the Vaultwire MCP tools, for example search_notes, read_note, update_note, append_to_note, query_notes, or the Base tools. It gives the safe rules for revisions (epoch and etag), idempotency keys, write checks, recovery with history and restore, and note links. It also gives the tool sequence for each common task.
---

# Vaultwire: use an Obsidian vault safely

Vaultwire gives you an Obsidian vault through MCP tools. Each change makes a new revision. The owner sees each change on each device. Use these rules for each task.

## Core rules

1. Search before you create a note. A note for the same subject can exist.
2. Read only the notes that the task needs. Do not read the full vault.
3. Prefer one `read_notes` batch to many parallel `read_note` calls.
4. Change a note only at the exact `etag` that you read.
5. After each write, read the note again. Make sure that the change is correct.
6. Never force a write over a newer revision. On `precondition_failed`, read again and merge.
7. Use a fresh `idempotency_key` for each write that takes a key. Reuse a key only to retry the same request with the same arguments.
8. Ask the user before you delete a note. Ask the user before you move or rename many notes.
9. Use only the `url` that a tool returns. Never build a URL. When a result has no `url`, give the path.
10. Follow the folder that the user or the server instructions name. `Agents/` is the Vaultwire default for agent notes.

## Concepts

- **Path**: a vault path such as `Projects/Alpha/plan.md`. Paths are case-sensitive. Do not start a path with `/`.
- **Epoch**: the identity of the current vault generation. Each tool result has `epoch`. `create_note`, `append_to_note`, and `create_base` need the current epoch, because they have no `etag`.
- **ETag**: the identity of one note revision. Each read returns `etag`. Each edit of an existing note needs the exact current `etag`. A new revision gets a new `etag`.
- **Receipt**: a successful write returns `{epoch, etag}`. Use the new `etag` for the next edit.
- **Idempotency key**: a unique string of 8 to 128 Unicode code points. Use a new UUID. The server keeps receipts for 30 days. A retry with the same key and the same request returns the first receipt and does not write again. After 30 days, a retry can write the text again.
- **Scopes**: `vault:read` lets you read. `vault:write` lets you create, change, and restore. `vault:delete` lets you delete. `vault:write` does not include `vault:delete`.
- **Frontmatter**: the YAML block at the start of a note, between a first `---` line and the next `---` or `...` line.

## Tools

### Find notes

- `search_notes`: find a literal text in note content. Filters: `prefix` (one folder or a list), `whole_word`, `scope` (`body` or `frontmatter`), `include_heading`, `limit`.
- `list_notes`: list Markdown and Canvas notes with `etag`, `size`, and `updated_at`. Use `prefix` for a folder or `glob` for a pattern. `*` stays in one folder, `**` crosses folders, and `?` is one character.
- `query_notes`: select Markdown notes by typed frontmatter properties. It returns metadata and the properties that you name, never note bodies.

### Read notes

- `read_note`: read one note, or one fragment with `offset` and `length` (UTF-16 code units).
- `read_notes`: read 1 to 25 notes in one call. The result keeps the input order.
- `read_section`: read one heading section with its `etag` and its range.
- `get_history`: list the retained revisions of a note, oldest first. It returns `result_too_large` when the note has more than 256 retained revisions.

### Write notes

- `create_note`: create a note only at an absent path, at the current `epoch`.
- `update_note`: replace the full content of a note at its exact `etag`.
- `append_to_note`: add text at the end of a note. It needs `epoch` and an `idempotency_key`.
- `append_under_heading`: add text at the end of one heading section, at the exact `etag`. It needs an `idempotency_key`.

### Change part of a note

- `replace_in_note`: replace exact text at the exact `etag`. Send `old_string` and `new_string`, or an `edits` list (1 to 50 edits). The edits apply in order, all or nothing.
- `set_task`: check or uncheck one Markdown task at the exact `etag`. Select it with `task` (the task text) or `block_id`.

### Delete and recover

- `delete_note`: delete a note at its exact `etag`. It needs `vault:delete`. The server keeps the old revisions.
- `restore_note`: make a retained revision current again. It needs `source_etag` (a revision that is not deleted) and `current_etag` (the newest revision, also a deleted one). When the note still exists, also set `as_conflict_copy` to true.

### Bases

- `list_bases`: list the `.base` files with their metadata.
- `read_base`: read the raw YAML of a Base, or one fragment.
- `validate_base`: check the YAML structure of a Base before you write it. It does not run filters or formulas.
- `create_base`: create a Base only at an absent path, at the current `epoch`.
- `update_base`: replace a Base at its exact `etag`.
- `delete_base`: delete a Base at its exact `etag`. It needs `vault:delete`.

### Attachments

An attachment is a file that is not Markdown, Canvas, or Base, for example a PDF or an image.

- `list_attachments`: list the attachments with `size`, `content_type`, and `etag`. Use `prefix` or `glob` as in `list_notes`.
- `read_attachment`: read one whole attachment as base64 in `content_base64`. The limit is 1,000,000 bytes. A PNG, JPEG, GIF, or WebP file also comes as an image. With `mode: "url"`, you get a `download_url` instead of the bytes, for files up to 25,000,000 bytes.
- `upload_attachment`: create an attachment only at an absent path, at the current `epoch`. Send the bytes as base64 in `content_base64`. The limit is 1,000,000 bytes. The path must not end with `.md`, `.canvas`, or `.base`.
- `begin_attachment_upload`: get an `upload_url` for one attachment of up to 25,000,000 bytes. Give `path`, `epoch`, `sha256`, and `size`. Then send the bytes with an HTTP `PUT`.

A transfer URL works one time and expires after 10 minutes (`expires_at`). Anyone who has the URL can use it, so do not show it to other people and do not write it into a note.

## Workflows

### Get context for a task

1. Use `search_notes` with words from the task. Add `prefix` when you know the folder.
2. Use `query_notes` when the task names frontmatter properties, for example a status or a due date.
3. Select only the relevant paths from the results.
4. Read them with one `read_notes` call. Use `read_section` when you need only one section.
5. Keep each `etag` for the next edit.

### Create a note

1. Use `search_notes` or `list_notes` to find a note for the same subject. If one exists, update that note.
2. Get the current `epoch` from any tool result.
3. Write the content with frontmatter. Include `created` (the date) and `source` (who or what made the note).
4. Call `create_note` with `path`, `content`, `epoch`, and a fresh `idempotency_key`.
5. Read the note again and make sure that the content is correct.

Example frontmatter:

```yaml
---
created: 2026-01-31
source: agent
---
```

### Change a full note

1. Call `read_note` and keep `etag` and `content`.
2. Make your change in the text that you read.
3. Call `update_note` with `path`, the new `content`, and that `etag`.
4. Read the note again to verify the change.

Use `update_note` only when you change most of the note. For a small change, use a partial edit.

### Partial edits

1. Call `read_section` or `read_note`. Keep the `etag`.
2. For a text change, call `replace_in_note` with exact `old_string` and `new_string` values. Matching is exact and case-sensitive. `old_string` must occur one time, or set `replace_all` to true.
3. For a task, call `set_task` with `task` or `block_id`, `done`, and the user's local date in `date` (`YYYY-MM-DD`).
4. Use a fresh `idempotency_key` for each call.
5. Read the section or the note again to verify the change.

### Append text

- To add text at the end of a note, call `append_to_note` with `path`, `text`, `epoch`, and a fresh `idempotency_key`.
- To add text under a heading, read the note first. Then call `append_under_heading` with `path`, `heading`, `text`, the exact `etag`, and a fresh `idempotency_key`.
- `heading` is the heading text without the `#` markers. Only body headings count. The server skips the frontmatter and does not change it.
- Start `text` with a line break when the new text must start on a new line.
- If you do not get a receipt, retry with the same key and the same text. Do not make a new key for a retry.

### Agent memory and daily logs

1. Use the folder that the user or the server instructions name. When they name no folder, use the Vaultwire default `Agents/`.
2. Write a daily log in one note for each day, for example `Agents/Log/2026-01-31.md`.
3. If the log note does not exist, create it with frontmatter. Else append to it.
4. Write short entries that a person can read. Do not copy large note content into the log.

### Tasks and frontmatter queries

1. Call `query_notes` with `prefix` or `glob` and `where` predicates. Operators are `eq`, `ne`, `in`, `exists`, `gt`, `gte`, `lt`, and `lte`.
2. Types are strict. The string `"1"` is not equal to the number `1`. Absent, `null`, and `false` are different.
3. `ne` also matches a note without the property. Add `exists: true` when you need a present value.
4. Use `properties` to get the values that you need. Then read the selected notes with `read_notes`.
5. When the result has `next_cursor`, send it as `cursor` with the same query for the next page.
6. If `changed` is true, the vault changed during the pages. Start again without a cursor.

Sort order is not meaning order. `sort` compares string properties by UTF-16 code units, not by meaning. For example, the priority values `high`, `low`, `medium`, and `none` sort as `high`, `low`, `medium`, `none`. This order is not the order of importance. Do one of these:

- Get the property with `properties`, then sort the rows by meaning after the query.
- Run one query for each value with `eq`, in the order that you need. For example, query `priority` `eq` `"high"`, then `"medium"`, then `"low"`.

### Get a link to a note

1. Use the `url` from `read_note`, `list_notes`, `search_notes`, `query_notes`, or `read_notes`.
2. To get the link of one known path, call `list_notes` with an exact `prefix` or `glob`.
3. Some paths have no `url`, for example a path with a literal `#`. Then give the path.
4. Never build a link yourself. Never change the host or the format of a returned `url`.

### Bases

1. Call `list_bases` to find the Base files.
2. Call `read_base` to read the current YAML and its `etag`.
3. Write the new YAML. Keep the formula and summary values as YAML strings.
4. Call `validate_base` with the YAML. Fix each diagnostic.
5. Call `create_base` with the current `epoch`, or `update_base` with the exact `etag`.
6. Call `read_base` again to verify the change.

### Add an attachment

1. Get the current `epoch` from any tool result.
2. Encode the file bytes as standard base64. Optionally compute the SHA-256 digest as lowercase hex.
3. Call `upload_attachment` with `path`, `epoch`, `content_base64`, `sha256`, and a fresh `idempotency_key`.
4. To link the file from a note, add an Obsidian link such as `![[scan.pdf]]` with a note edit.

### Add a large attachment

Use this workflow when the file is larger than 1,000,000 bytes and you can run a shell command.

1. Get the current `epoch` from any tool result.
2. Compute the SHA-256 digest as lowercase hex and the size in bytes, for example with `shasum -a 256 scan.pdf` and `wc -c < scan.pdf`.
3. Call `begin_attachment_upload` with `path`, `epoch`, `sha256`, and `size`.
4. Send the file one time with the returned `method`, `headers`, and `upload_url`: `curl -X PUT --data-binary @scan.pdf -H "X-Content-SHA256: $sha256" -H "X-Content-Size: $size" "$upload_url"`.
5. A `201` response has the new `etag`. If the connection fails, send the same file to the same URL again. A completed upload returns the same `etag`.
6. Call `list_attachments` or `read_attachment` with `mode: "url"` to verify the file.

### Read a large attachment

1. Call `read_attachment` with `path`, `mode: "url"`, and the `etag` that you know.
2. Download the file one time from `download_url` before `expires_at`, for example with `curl -o scan.pdf "$download_url"`.
3. For a second download, call `read_attachment` again to get a new URL.

### Recover a note

1. Call `get_history` with the path. Each entry has `etag`, `deleted`, `origin`, and `at`. The last entry is the newest revision.
2. Find the revision to restore. It must not be a deleted revision (`deleted: true`). You cannot restore a deletion.
3. Call `restore_note` with `source_etag` (the old revision) and `current_etag` (the `etag` of the newest entry).
4. If the newest entry is not deleted, the note still exists. Then also set `as_conflict_copy` to true. The server writes the old revision in place at the same path and keeps the displaced revision in the history.
5. Read the note again to verify the content.
6. Tell the user what you restored.

### Delete a note

1. Ask the user. Name the path.
2. Read the note and keep its `etag`.
3. Call `delete_note` with `path` and `etag`.
4. Tell the user that `get_history` and `restore_note` can recover the note.

## Failures and recovery

A tool error has `isError: true` and a `code` in `structuredContent`. Each error result also has the current `epoch`.

- `precondition_failed`: the note changed after your read. The result has the current `etag`. It also has `content` when the current revision is inline text. Merge your change with that content and retry with the new `etag`. If `content` is absent, read the note again before you merge. Never overwrite the newer text without a merge.
- `precondition_failed` with `deleted: true`: someone deleted the note after your read. Do not merge and do not write again. Ask the user, or recover the note with `get_history` and `restore_note`.
- `epoch_mismatch`: your `epoch` is old. Use `current_epoch` from the result and retry.
- `path_occupied`: a live note exists at the path. After `create_note`, read that note. Then update it, or choose a different path. After `restore_note`, retry with `as_conflict_copy` set to true. The server then writes in place and keeps the displaced revision in the history.
- `path_collision`: a different live note uses the same path with other letter case. `existing_path` names that note. Use `existing_path`, or ask the user.
- `tombstone`: someone deleted the note. Ask the user before you create it again or restore it.
- `not_found`: no note has this path. Check the path with `list_notes` or `search_notes`.
- `invalid_path` or `invalid_request`: an argument is not valid. For `restore_note`, the source revision can be a deleted revision. Correct the argument. Do not retry the same call.
- `idempotency_key_required`: the tool needs `idempotency_key`. Add a fresh key.
- `idempotency_mismatch`: you used a key for a different request. Use a fresh key.
- `idempotency_in_progress`: the first request with this key is not complete. Wait, then retry with the same key.
- `heading_not_found`: no body heading matches. Read the note and use the exact heading text.
- `heading_not_unique`: more than one heading matches in `read_section`. Use a more specific heading, or use `read_note`.
- `match_not_found` or `match_not_unique`: an `old_string` is not in the note, or it occurs more than one time. `edit_index` names the edit. Read the note again and send an exact text that occurs one time, or set `replace_all`.
- `task_not_found`, `task_not_unique`, or `task_unchanged`: read the task list again. Use `block_id` when two tasks have the same text. `task_unchanged` means that the task already has the state.
- `unsupported_append_kind`: the server keeps this note as a large file (above 1 MB), or the file kind does not allow this edit. Ask the user.
- `text_too_large`: the result is larger than 1 MB. Write less text, or use a new note.
- `blob_too_large`: the attachment is larger than the limit. Above 1,000,000 bytes, use `begin_attachment_upload`. Above 25,000,000 bytes, ask the user to add the file in Obsidian.
- `blob_integrity_mismatch`: the `sha256` value does not match the bytes. Encode the file again and retry. An upload URL stays usable until it expires, so you can send the correct file to it again.
- `admission_limited`: you have too many open transfer URLs, or the server is busy. Use the URLs that you have, or wait and retry.
- `result_too_large`: the result is too large. Set `include_url` to false, read a fragment with `offset` and `length`, or use a narrower `prefix` or `glob`.
- `revision_pruned`: the server no longer keeps this revision. Choose a different revision from `get_history`.
- `capacity_exceeded`: the vault is full. Tell the user.
- `batch_budget_exceeded`: the `read_notes` result became too large. Read the remaining items in a new call.
- `batch_stopped`: the server stopped the batch after an overload or an unclear read. Retry those items later.
- `scan_limited` true (in `search_notes` or in `query_notes` coverage): the scan stopped early, so more notes can match. Use a narrower `prefix` or `glob`.
- `frontmatter_invalid`, `frontmatter_too_large`, or `frontmatter_not_mapping` in `query_notes` errors: that note never matches. Tell the user if the note is important.

Some failures are HTTP failures, not tool errors:

- `401`: the token is not valid, or the owner revoked the grant. The client must connect again.
- `403 forbidden_scope`: the grant does not have the scope for this tool. Tell the user. Do not retry.
- `429`: the server is busy (`admission_limited` or no free read slot). Wait for `Retry-After`. Then send fewer parallel calls. Use `read_notes` batches.
- A timeout or a lost answer: read the note to see if the write happened. Retry a keyed write with the same key.

If you delete or change a note by mistake, use `get_history` and `restore_note`. Set `as_conflict_copy` to true when the note still exists. Then tell the user.
