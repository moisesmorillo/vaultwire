# Vaultwire failures and recovery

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
- `guide_required`: you did not pass a current `guide_token` for each guide that `missing` names. Read the `missing` guides with one `read_notes` call. Then send the same write again with the new tokens in `guide_tokens` and the same key.
- `guide_required` from the `PUT` to an `upload_url` (HTTP `428`): the same URL fails again until it expires. Read the `missing` guides with one `read_notes` call. Then call `begin_attachment_upload` again with the new tokens in `guide_tokens`, and send the file to the new `upload_url`.
- `guide_protected`: the path is a folder guide. Only the owner edits guides, in Obsidian. Do not retry.
- `guide_unusable`: a guide of this folder cannot be used. Do not write there. Tell the user that the owner must fix the guide.
- `guide_config_invalid`: the server configuration is not valid. Stop, and tell the user that the server configuration is invalid.
- `changes` absent, `replayed: true`, a `superseded` entry, or a `truncated` entry with fewer `regions` than `match_count` after a partial edit: the evidence does not show each change. Read the note again to verify the change. A `truncated` entry with all its regions only has a cut `text`, so it needs no new read. The text summary of the result counts as evidence when you do not see `changes`.

Some failures are HTTP failures, not tool errors:

- `401`: the token is not valid, or the owner revoked the grant. The client must connect again.
- `403 forbidden_scope`: the grant does not have the scope for this tool. Tell the user. Do not retry.
- `429`: the server is busy (`admission_limited` or no free read slot). Wait for `Retry-After`. Then send fewer parallel calls. Use `read_notes` batches.
- A timeout or a lost answer: read the note to see if the write happened. Retry a keyed write with the same key.

If you delete or change a note by mistake, use `get_history` and `restore_note`. Set `as_conflict_copy` to true when the note still exists. Then tell the user.
