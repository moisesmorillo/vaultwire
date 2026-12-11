---
id: OAB-82
title: Partial note edits, section reads, task toggles, and search filters
status: To Do
assignee: []
created_date: '2026-12-11T23:00:06Z'
labels: []
dependencies: []
references:
  - backlog/tasks/oab-77 - Structured-Queries-and-Batch-Reads.md
documentation:
  - docs/spec.md
priority: medium
type: feature
ordinal: 124000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
### Observed problem

On 2026-12-07 Claude Code updated 10 Homelab notes after a router migration, and the owner found it slow. Nobody measured per-call latency, and server responses looked fast. Most of the wait came from how the current tools force the agent to work:

1. No partial edit (main cause). To tick one checkbox in a 17 KB note, the agent rewrote the full note with `update_note`. Generating 17 KB of output takes minutes and can change text by mistake.
2. Noisy literal search. `search_notes("103")` returned mostly UUIDs from the frontmatter of unrelated notes. There is no prefix filter, whole-word option, or frontmatter exclusion.
3. No section read. `read_note` takes a character range, not a heading, so the agent read full 9 to 17 KB notes.
4. `list_notes` has no useful filter. A prefix returned 75 entries when 8 were needed.
5. Tasks have no tool. Closing a `#task` in a 79 KB note with JSON frontmatter was not practical without a full rewrite, so the agent left it.

`append_under_heading` and `append_to_note` with an idempotency key worked well: fast and safe.

This task holds the edit and search part of the same proposal as OAB-77 (structured queries and batch reads). Keep the two tasks separate so each fits one focused pull request.

### Proposed contracts

- P0 `replace_in_note`: input `path`, `etag`, `old_string`, `new_string`, `replace_all` (default false), and `idempotency_key`, like the Claude Code `Edit` tool. Fail when `old_string` is absent, or appears more than once without `replace_all`, and report the match count. Accept a list of replacements that apply together in one revision or not at all. Return the new ETag, not the full content. Use the same ETag control and version history as `update_note`.
- P1 `read_section`: input `path` and an exact heading, with an option to include subheadings. Return the section text, its range, and the note ETag. Typed error when the heading is absent or repeated.
- P1 `set_task`: input `path`, `etag`, the task text or a block id `^id`, `done`, and an optional date. Set `[x]` and add `✅ YYYY-MM-DD` in the Tasks plugin format, or undo it. Fail when the task is not unique. Work on large notes without a full rewrite.
- P1 `search_notes` options: a `prefix` filter (or prefix list), a whole-word option, and a `scope` of `body`, `frontmatter`, or `all`. Consider excluding long frontmatter values such as JSON and IDs by default. Optionally return the nearest heading for each match.
- P1 `list_notes`: a name or glob filter. Property projection only if `query_notes` (OAB-77) does not cover the need.
- Record the input bytes of each write to measure the saving of `replace_in_note` against `update_note`.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 replace_in_note changes one checkbox in a synthetic 17 KB note with less than 1 KB of input and returns the new ETag without the content.
- [ ] #2 Tests cover a missing old_string, multiple matches with and without replace_all, an atomic list of replacements, a stale ETag, idempotent retry, and version history equal to update_note.
- [ ] #3 read_section returns the section text, range, and note ETag, and returns typed errors for an absent or repeated heading.
- [ ] #4 set_task toggles a unique task in a large synthetic note with the Tasks plugin date format and fails on a task that is not unique.
- [ ] #5 search_notes with a prefix and whole-word option finds 103 in a synthetic folder without matches inside UUIDs, and the default behavior stays compatible.
- [ ] #6 A synthetic benchmark compares update_note and replace_in_note for the 17 KB checkbox case by input bytes and total agent time.
<!-- AC:END -->
