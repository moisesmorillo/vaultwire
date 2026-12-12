---
id: OAB-83
title: Serve a Vaultwire usage skill to MCP clients
status: To Do
assignee: []
created_date: '2026-12-12T16:02:55Z'
updated_date: '2026-12-12T16:21:41Z'
labels: []
dependencies: []
references:
  - https://modelcontextprotocol.io/seps/2640-skills-extension
  - https://github.com/modelcontextprotocol/ext-skills
  - apps/worker/src/transport/mcp.ts
priority: low
type: feature
ordinal: 125000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
### Need

Each MCP client relearns how to use Vaultwire. `MCP_INSTRUCTIONS` in `apps/worker/src/transport/mcp.ts` sends five short rules in `initialize`. They do not cover write verification, recovery, link rules, or Base workflows. MCP SEP-2640 (`io.modelcontextprotocol/skills`) lets a server serve Agent Skills through `skills/list`, `skills/get`, and `resources/read` with `skill://` URIs. Nobody checked whether Claude.ai, Claude Code, or ChatGPT load skills from a remote MCP server.

### Usage evidence (2026-12-12, summary)

The owner keeps the detailed evidence in a private note. The repository keeps only the general patterns.

- Jobs: retrieve context, create and update tasks and specifications, keep agent memory and daily logs, return note links, manage Bases, recover deleted notes.
- Main sequences: search_notes -> read_note; search_notes -> create_note -> read_note; read_note -> update_note with the exact ETag -> read_note to verify; get_history -> restore_note -> verify; list_bases -> create_base -> read_base -> validate_base -> update_base -> verify.
- Failures seen: stale ETag, delete refused with forbidden_scope, "Unknown error" tool results (OAB-78), generic INVALID_ARGUMENT on Base errors, a timeout from many parallel reads, accidental deletes recovered with history.
- Rules that agents need: search before create, read only relevant notes, verify each write, never force over a newer revision, ask before a delete or a bulk move, use only the HTTPS URL that Vaultwire returns.

### Proposed contract

- Write one Agent Skill (`SKILL.md` with `name` and `description` frontmatter) that covers these jobs, sequences, ETag and idempotency rules, verification, recovery, and link rules. Keep owner-specific folder names out of the served skill or make them configurable. The service is portable to other deployments.
- Serve it under SEP-2640 only after a check that the installed MCP SDK and at least one real client support the extension. Declare the extension capability, implement `skills/list` and `skills/get`, and serve the files with `resources/read`. Keep tool schemas, OAuth, and scopes unchanged.
- Improve `MCP_INSTRUCTIONS` with the general rules. All clients receive them, with or without skill support.
- Skill content is static, versioned in the repository, and holds no vault content or secrets. Reading it needs the same authentication as /mcp.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [ ] #1 The task notes record whether the installed MCP SDK, Claude.ai, Claude Code, and ChatGPT support SEP-2640 skills, with evidence.
- [ ] #2 One SKILL.md conforms to the Agent Skills format and covers the observed jobs, tool sequences, ETag and idempotency rules, verification, recovery, and link rules.
- [ ] #3 The served skill holds no owner vault content, secrets, or deployment-specific origin.
- [ ] #4 If a client supports SEP-2640, skills/list, skills/get, and resources/read return the skill to an authenticated client, and tests show that anonymous requests stay closed.
- [ ] #5 MCP_INSTRUCTIONS carries the general rules, and existing tool schemas, OAuth, and scopes stay unchanged.
- [ ] #6 A real client session uses the skill or the improved instructions, and the task notes record the result.
<!-- AC:END -->
