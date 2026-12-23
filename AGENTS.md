# Agent rules

Sources of truth: `docs/spec.md` says what the product does; the Vaultwire task notes say what is in progress and what is deferred (see Task tracking). There is no roadmap, no milestone marker, no qualification report. This file is read natively by Claude Code and by pi; there is no `CLAUDE.md`.

Per task: pick a Vaultwire task note; write the failing test first; implement; run `bun run check`; run the code-review skill; close the task. Evidence is a passing test, not a document. If an implementation arrives green without an earlier failing test, keep it. Add the missing test and record the exception in the task notes. Do not delete and rebuild. Do not commit evidence, progress, or review-record documents; a passing test and the pull request are the record.

Invariants no change may break: every mutation is conditional on the exact observed revision; absence never deletes; an obsolete revision never overwrites; every collision leaves two visible files or revisions.

Personal vault: default to no access. Task tracking exception: agents may list, read, create and edit the notes in the Vaultwire project folder (the folder of its index note) without a per-operation request, and may read the task-model guide and the shared task Base that the index links. Edit that guide, Base or the shared task dashboard only when the owner asks. Delete a note in the project folder only when the owner names it. Outside these exceptions, allow scoped MCP reads only when the owner explicitly requests each read in the current conversation. A delegate request alone grants no authority. Outside the diagnostic exception, use metadata only for existence checks. Allow creating or editing tasks and specifications only when the owner explicitly requests each operation in the current conversation, and only within its scope. Before each edit, check the observed ETag and preserve concurrent changes. Create only at an absent path under the current epoch. Delete a task or specification only when the owner explicitly requests the deletion in the current conversation and names the target. Do not write to other notes or use the personal vault for automated tests.

For one agent-run diagnostic sync test, the owner may explicitly authorize one exact note path, the purpose, and each allowed operation in the current conversation. One approval may cover one bounded, foreground sequence. It may create the note through MCP only when absent under the current epoch, edit only with the observed ETag, and observe only that note locally. Stop on a path collision or ETag conflict. Delete only when the owner explicitly approves deletion of that exact path in the current conversation. Do not read unrelated note content. This exception allows only an authorized, agent-run diagnostic. It does not allow automated test suites, CI, background processes, or unattended agents to access the personal vault. Approval ends when the test ends or the owner revokes it. No wildcard or standing approval applies. For all other access, keep the ban. This exception does not change the task and specification rules above. Enrolled test vaults must not create, change, rename, or delete service files. Never: deploy, modify or delete Cloudflare resources without explicit authorization in the current conversation; change git identity; add a dependency without stating why in the task; create demos, labs or parallel plugins. If something cannot be tested in the real code, add a deferred task with a trigger.

Memory pilot exception (OAB-76): memory credentials get exactly the matrix below under the pilot root `Agents/Memory/_pilot/`. The server enforces it from enrollment records, not from a path prefix. "Bound project" is the enrolled project folder under `Agents/Memory/_pilot/repos/`. "Pilot general" is `Agents/Memory/_pilot/general/`. "Quarantine" is `Agents/Memory/_pilot/quarantine/`.

| Operation | Bound project | Pilot general | Quarantine | Rest of the vault |
|---|---|---|---|---|
| Automatic recall | read | read | none | none |
| Deliberate recall | read | read | none | none |
| Capture | write | none | none | none |
| Import staging | stage only | none | none | none |
| Semantic indexing | eligible records | eligible records | none | none |
| Promotion, adoption, import publication | owner only | owner only | owner only | none |

The matrix applies to interactive and unattended agents alike, because the memory credential carries it, not the agent. A staged import item is not memory. Recall never reads it, and only the owner publishes it from the console. An agent reaches pilot memory only through the memory hooks and the memory recall tool, never through vault tools. The exception grants nothing else and changes no other rule in this file. Automated test suites, CI and background test processes still never use the personal vault. Pilot content is synthetic or non-confidential. The permanent root `Agents/Memory/` outside `_pilot/` stays forbidden until a separate owner-approved change.

Conventions: English in the repo; Conventional Commits; Biome formatting; Zod schemas in `packages/protocol` are the only place protocol shapes are defined. Within the monorepo, use the `@protocol/*`, `@worker/*`, or `@plugin/*` aliases for workspace-local source imports; `@plugin-tools/build` is test/tooling-only. Across workspaces, consume only published package exports such as `@vaultwire/protocol`, never another workspace's private aliases. A negative control that must fail is wrapped so the command exits 0 and records the observed exit code; the assertion runs on that output, so only real failures surface as failed tasks.

Maintainability and documentation rules:
- Keep contracts and public API documentation outside transport handlers; document future API operations separately from their handlers without inventing operations before they exist.
- Keep Zod schemas canonical and derive TypeScript contract types from them.
- Preserve dependency direction: transport may depend on application; application remains independent of platform SDKs; infrastructure sits behind only the small ports actually needed; composition code wires dependencies only.
- Do not create empty layers or one interface per function. A review should ask whether a contract/documentation-only change improperly forces unrelated implementation edits.
- Use repo-relative or `~/` paths in durable documentation and `$HOME` in shell examples; never hardcode an owner's personal home directory.

## Session start

Read the Vaultwire project index (Task tracking). Take the task the owner names. Otherwise, if a parent task is `in-progress`, take its first ready `todo` subtask and read the parent notes: they hold the standing authorizations for the phase. Otherwise take the first `todo` task without the `deferred` label, in priority order. Read the notes of the previous subtask. Read the spec sections and the acceptance cases that the task names. Update `main` before you create the worktree.

Create the worktree with the harness command when one exists: `orca worktree create` inside Orca, `herdr worktree create` inside Herdr, `git worktree add` elsewhere. Set the task `status: in-progress` with one `update_note` at the observed ETag. Write one plan and open it for review. Implement after the approval. Open the branch review, open the pull request, remove the worktree, report, and stop. The owner merges. A kickoff of one line is enough: "Pick the next Vaultwire task and do it."

Inside Orca, the built-in browser automates OAuth consent against the deployed service. Load the `harness-browser` skill. Owner-manual steps are the Access PIN login and the ChatGPT account.

## Documentation and semantic review

Load the `code-review` skill before reviewing implementation, tests, or executable configuration.
Load its TypeScript profile for TypeScript work.
Review the complete branch before task closure.

Document named semantic declarations with useful TSDoc.
Include internal functions, named function bindings, methods, classes, interfaces, types, schemas, and meaningful constants.
Document constructors when they create resources, change state, validate persistence, or can fail.

Explain authority, invariants, units, effects, nullability, and failure behavior where these details matter.
Do not accept comments that only repeat declaration names.
Check comment truth against implementation, callers, tests, and the current contract.

The mechanical gate checks named declarations in tracked and non-ignored new TypeScript files.
It also checks tooling, configuration, and named test helpers.
Its sole generated-file exemption is `apps/worker/src/infrastructure/sqlite/schema.generated.ts`.

Imports, re-exports, anonymous callbacks, ordinary local variables, trivial literals, and obvious fields need no mechanical comment.
Field semantics and implementation-specific effects still need manual review.
Visibility and small size do not exempt a semantic contract.

Run `bun run docs:check` during correction and `bun run check` before closure.
A green parser checks syntax and comment presence, not semantic truth.
Do not treat green automation as a substitute for the review skill.

Use `some` for existence, `find` for a matching item, `filter` for selection, and `map` for transformation.
Keep loops for ordered effects, retries, and clear early exits.
Do not use `map` for discarded effects or `forEach(async ...)` when settlement order matters.

Prefer clear guards for independent preconditions.
Do not replace readable conditionals solely to reduce branch counts.
Use exhaustive handling when it makes a closed state policy easier to audit.

Record the reviewed revision, documentation scope, structural candidates, validation results, and limits.
Give each actionable finding an explicit evidence-based closure entry.
Do not close a finding solely because nearby tests pass.

Root `@tooling/*` imports serve the private development tooling workspace only.
Other workspaces consume its public `@vaultwire/tooling/vite-aliases` export through development dependencies.
Production source must not import tooling or its Node and parser dependencies.

History: this repository was restarted from scratch on 2026-10-11. Any agent memory, note or document dated before that describes the legacy codebase and does not apply.

Human review: when the `plannotator` tool is available (Pi), open the plan file with it (`annotate`) right after writing a plan and wait for the feedback message before implementing; before finishing a branch, open a `review` of the branch diff against `main` and address every annotation before the pull request. Without the tool, present the plan and the diff in the conversation instead. Open one review per plan and one per branch, not one per task. Put open decisions in an "Owner decisions" section of the plan. One plan approval settles them. Ask a separate question before the plan only when the answer changes the plan structure.

## Subagent execution

Use subagents to complete approved tasks, not individual edits. Give each implementer a clear scope, contracts, and acceptance criteria.

Implementers own their edits, debugging, RED/GREEN cycles, and task validation, including `bun run check`. They report actual commands, results, and remaining risks. The parent coordinates dependencies, reviews completed diffs and evidence, and manages acceptance and publication.

Do not pause for routine edits, formatting, or comments. After an edit mismatch, read the current file and repair only the remaining changes. Ask only for real blockers, conflicting instructions, scope changes, or actions that need owner approval.

Group questions and report progress at task boundaries. Do not ask the parent to approve each intermediate edit. Use independent subagents in parallel only when dependencies and write isolation allow it.

Keep one writer per worktree. Preserve failing evidence and all mandatory checks. Do not weaken tests to finish faster.

Stop and report agent-launch or runtime failures. Do not switch execution modes or models without approval, except the escalation that the global instructions pre-authorize. Mandatory human review and deployment restrictions remain in force.

## Task tracking

Tasks live as notes in the owner's Obsidian vault, synced by the Vaultwire plugin. Agents read and change them only through the Vaultwire MCP tools. Backlog.md is retired. The old task files stay in the `backlog-archive` git tag.

- Find the project index with `search_notes` for `type: local-project-index` and open the result with `project: vaultwire`. The index links the task-model guide and the task view. Read the guide and the index agent rules before you create or close a task.
- One task is one note with `type: task`, `project: vaultwire`, and a `task_id` of `OAB-N` (subtasks `OAB-N.M`). The frontmatter holds the state: `status` (`todo`, `in-progress`, `done`, `canceled`), `priority`, `labels`, `parent`, `dependencies`, and `completed`. A deferred task is `todo` with the `deferred` label and a trigger in its description.
- Create a task at the next free `OAB-N` with `create_note`. The call fails when the path exists, so two agents cannot take one ID.
- Change a task with one `update_note` at the exact observed ETag. On a conflict, read again and reconcile. Never force. Verify each write with `get_history` or a new read.
- Body sections: Descripción, Criterios de aceptación (`☐` and `☑`), Plan, Notas de implementación, Resumen final, Contexto, Comentarios. Task text stays in English.
- Close a task (`status: done` and `completed: YYYY-MM-DD`) after its pull request merges.
- The repository is public. Do not copy vault paths, note content, or usage data from task notes into the repository, commits, or pull requests.

## Subagent execution

The worker owns the whole task: failing test, implementation, `bun run check`, and the commit. The parent does not approve each step and does not re-run the worker's tests between steps. The parent reviews once per task with one reviewer subagent and once per branch before the pull request. Escalate to the owner only a real blocker, a scope change, or a decision the plan does not settle. Do not write a workflow controller inside a product task. Use the native `subagent` async run plus one reviewer. If a scripted workflow fails, add a deferred task.
