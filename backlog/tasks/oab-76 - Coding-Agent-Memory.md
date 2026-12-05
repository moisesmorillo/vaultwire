---
id: OAB-76
title: Coding Agent Memory
status: To Do
assignee: []
created_date: '2026-12-05T01:37:07Z'
updated_date: '2026-12-05T01:38:03Z'
labels: []
dependencies: []
references:
  - backlog/tasks/oab-15 - Deferred-Embeddings-and-semantic-search.md
documentation:
  - docs/spec.md
ordinal: 118000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
### Need and pilot scope

Claude Code and Pi need the same durable memory for one owner repository. They would retrieve relevant facts before replies and capture durable decisions, conventions, incidents, and procedures after turns. Markdown would remain the source of truth and work with Obsidian closed and with remote coding agents.

### Proposed contract

- Use an opaque repository ID as `project_id` and a normalized Git remote to identify it. If the remote is absent, use an explicit binding. Deny unknown or ambiguous matches. Enforce project isolation on the server, not with a path prefix. Keep credentials, backups, and indexes for confidential projects separate.
- Store one fact per note with `memory_id`, `project_id`, `kind`, `status`, `created`, `updated`, `source`, and `supersedes`. Make access to history opt-in. Every edit needs the exact observed ETag. Use idempotent retries and preserve concurrent edits.
- Evaluate a shared OAuth client. Use Claude Code `UserPromptSubmit` with `additionalContext` and `Stop`. Use Pi `before_agent_start` and `agent_settled`. Capture must not block session close. Accept only explicit, validated candidates. Do not run a second model or store sessions, raw tool output, or secrets. Delimit injected context, label its source, and prevent its capture as new memory.
- Compare literal full-text search (FTS) with hybrid Cloudflare AI Search. Apply the project filter before the result limit. Return at most three snippets and give exact identifiers priority. Recheck scope, current revision, deletion, and supersession before injection. For the hybrid option, evaluate asynchronous Items API updates with references and revisions. Include retries and reconciliation for edits, deletes, renames, restores, and events that arrive out of order.
- Trial a total retrieval budget of 700 ms. Keep any FTS fallback in the same budget. Omit injection when the budget expires. Use the results from both hosts to set the final latency target.

### Open questions and limits

- Which repository, fixtures, and environment belong in the pilot? Which OAuth grants and credentials are suitable for local and remote agents?
- What is the capture candidate schema? Which retrieval backend and final latency, token, recall, and capture targets fit the measured trade-offs?
- OAB-15 is related deferred work on embeddings and semantic search. It is not a prerequisite, and this proposal does not change its status or trigger.
- This proposal grants no deployment or corporate authorization. Use synthetic or local fixtures for evaluation. Do not access the personal vault or delete its notes.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 With Obsidian closed, save with Claude Code and retrieve with Pi, then save with Pi and retrieve with Claude Code. Show that capture does not block session close.
- [ ] #2 Tests cover explicit binding, unknown and ambiguous repositories, server-side cross-project denial, and separation of confidential credentials, backups, and indexes.
- [ ] #3 Tests cover exact ETags, idempotent retry, opt-in history, and conflicts that preserve concurrent edits. Invalid candidates, sessions, raw tool output, secrets, and injected text do not become memory.
- [ ] #4 Compare FTS and hybrid search with tests in two languages. Verify exact identifiers rank first, the project filter applies before the limit, and at most three sourced snippets appear.
- [ ] #5 Tests cover index retries and reconciliation after edits, deletes, renames, restores, and reordered events. No result from the wrong project, a stale revision, a deleted note, or a superseded note is injected.
- [ ] #6 Report each host’s p50 and p95 latency, timeouts, token use, recall, indexing lag, and capture coverage. Test the 700 ms trial budget and the FTS or no-injection fallback.
- [ ] #7 Simulate offboarding: pause capture, revoke access, drain pending work, and inventory project data. Get human approval for handoff and record a receipt. Verify removal from active storage. Check for retained copies in revisions, backups, caches, and indexes.
<!-- AC:END -->
