# @vaultwire/memory-codex

Codex plugin for Vaultwire project memory. It recalls project memory before each user turn,
stages verified learnings through the `memory_propose` tool, and sends them at turn end. It
uses the shared core `@vaultwire/memory-core` through its public export only.

## Install from a built checkout

Only a local install from a built checkout is available now. The package ships a local
marketplace file, `.agents/plugins/marketplace.json`. It names the marketplace
`vaultwire-local` and lists this package folder as the plugin `vaultwire-memory`.

1. Build the bundles: `bun run --filter @vaultwire/memory-codex bundle`. The output goes to
   `packages/memory-codex/dist/`.
2. Add the marketplace and install the plugin from the repository root:
   `codex plugin marketplace add packages/memory-codex` and
   `codex plugin add vaultwire-memory@vaultwire-local`.
3. Turn on Codex hooks in `~/.codex/config.toml`: `[features]` `hooks = true`. The package
   never edits this file.
4. Start Codex and trust the plugin hooks once in the Codex hook review. Codex does not run
   hooks that are not trusted.
5. In each repository, run the enroll command once: `node "<plugin folder>/dist/cli.js" enroll`.
   Until then, the first prompt of a thread shows one notice with that command, and memory
   stays off. When entries stay staged at turn end, the Stop report names the flush command,
   `node "<plugin folder>/dist/cli.js" flush`.

Codex runs a copy of the plugin from its plugin cache. After each rebuild, run
`codex plugin add vaultwire-memory@vaultwire-local` again to refresh that copy. A changed hook
file can need a new hook trust.

To remove the plugin, run `codex plugin remove vaultwire-memory@vaultwire-local`.

### MCP tool approval

Codex asks for approval before it runs a plugin MCP tool. Approve `memory_propose` and
`memory_recall` when Codex asks. With `approval_policy = "never"`, Codex refuses each MCP
tool call, so only automatic recall and the turn-end flush work.

`memory_recall` has the MCP annotation `readOnlyHint: true`. `memory_propose` does not, because
it writes to the local staging store. To change the approval of this server, you can add a
per-server setting to `~/.codex/config.toml`. The package never edits this file.

```toml
[plugins."vaultwire-memory@vaultwire-local".mcp_servers.vaultwire-memory]
default_tools_approval_mode = "approve"
```

Codex 0.175.0 parses the values `auto`, `prompt`, `writes` and `approve` at this path and at
`[mcp_servers.vaultwire-memory]`. The probe did not examine the effect of each value.

## Host facts (Codex 0.175.0, probe of 2026-12-13)

All process tree facts come from probes with `codex exec`. The interactive TUI and the
app-server daemon were not probed.

| Fact | Result | Source |
|---|---|---|
| A plugin can ship hooks | Yes: `.codex-plugin/plugin.json` key `hooks`. | Probe |
| Hook trust | Plugin hooks need the normal Codex hook trust and `features.hooks = true`. | Probe |
| Hook environment | `PLUGIN_ROOT` (installed plugin directory) and `PLUGIN_DATA`. | Probe |
| `UserPromptSubmit` input | `session_id`, `turn_id`, `cwd`, `prompt`, `transcript_path`. | Probe |
| `Stop` input | `session_id`, `turn_id`, `cwd`, `stop_hook_active`, `last_assistant_message`. | Probe |
| `PostToolUse` input | `tool_name` `Bash`, `tool_input.command`, `tool_use_id`, `tool_response`. It fires for a command that passed and for one that failed. | Probe |
| Exit code of a shell command | Not in the hook input. The rollout file at `transcript_path` has an `item_completed` line with the `tool_use_id` and an integer `exit_code`. **This is an undocumented Codex format.** | Probe |
| `PostToolUseFailure` event | None. | Binary |
| Prompt context to the model | `hookSpecificOutput.additionalContext`. The probe turn did not confirm that the model receives it. | Binary |
| MCP server process | Its parent is the `codex` process, as for the hook processes. Its working directory is the `cwd` of `.mcp.json`. It gets no `PLUGIN_ROOT`. | Probe |
| MCP paths in `.mcp.json` | `${PLUGIN_ROOT}` is not replaced. `"cwd": "."` with a relative path works. | Probe |
| MCP tool approval | A plugin MCP tool call needs approval. | Probe |
| Fork and resume | A fork writes a new rollout whose `session_meta` has `forked_from_id`. A resume appends to the same rollout. | Probe |
| Rollout file name | `rollout-<timestamp>-<session_id>.jsonl` | Probe |

### Open questions

- Codex can clamp `additionalContext` with a limit (`additionalContextLimit` in the binary).
  The probe did not find the value or what Codex does with longer text.

## Test evidence from the rollout file

The hook reads the exit code of a shell command from the rollout file. **The rollout is an
undocumented Codex format.** The hook uses these limits:

- The hook asks the core `classifyTestRun` first. It reads the rollout only for a test command
  whose exit status the core accepts as evidence.
- The file name must end in `-<session_id>.jsonl` of the same thread.
- After all symlinks resolve, the file must be a regular file inside the real
  `<CODEX_HOME>/sessions` directory. The hook opens it without following a symlink and without
  a block, and the open file must be the same file. So a FIFO or a swapped file gives no read.
- The hook reads the file backward in chunks, at most the last 4 MiB. It ignores a partial
  last line.
- The hook parses only lines that hold the `tool_use_id`. It keeps only the integer
  `exit_code`.
- It logs, stores and passes no other rollout content.
- Any mismatch gives no test evidence. A mismatch can be no matching line, a bad line, two
  different codes or a path outside the directory.

A long test command can end after its `PostToolUse` hook. When the rollout has no exit code
yet, the hook tries once more after 150 ms. Then it stores a pending run: the `tool_use_id`,
the command text and the rollout path. The next `PostToolUse` hook of the thread reads the
pending runs again. The `Stop` hook reads them one last time and then removes them. A run with
no exit code gives no evidence.

An ephemeral session has no rollout, so it gives no test evidence.

A new Codex version can change this format. Test evidence then stops, and the other evidence
kinds (`commit`, `user_statement`) still work.

## Session key

One Codex process can run many threads, for example subagents or app-server threads. Each
thread has its own session key: `codex-<PID>-<hash>`. `<PID>` is the nearest process named
`codex` in the process table. `<hash>` is the first 16 hex digits of the SHA-256 of the Codex
`session_id`. So two threads never share a state or a staging store, and a resume in the same
Codex process keeps its state.

Codex starts the MCP server in the plugin folder and gives it no thread. So each
`UserPromptSubmit` hook writes a record of its thread: the session ID, the project directory
and an inherited flag. On each tool call, the server looks for the records of its Codex process
that a hook wrote after the server started:

- One record: the server uses that thread.
- No record: the tool refuses with `session_not_started`. The next prompt fixes it.
- Two or more records: the tool refuses with `session_ambiguous`. The server cannot know which
  thread calls, so it gives memory to none of them.

The hooks remove records of Codex processes that stopped, at most 16 records per prompt.

### Inherited threads

A thread can hold turns that the hooks of this process never saw. The first hook of a thread
in a Codex process sets the inherited flag in these cases:

- a fork: the `session_meta` line has `forked_from_id`,
- a resume in a new Codex process: the rollout holds an earlier turn,
- an ephemeral session, or any rollout that the hook cannot check.

In an inherited thread, `memory_propose` refuses with `session_inherited`, because its evidence
can come from turns that the hooks never saw. Automatic and deliberate recall still work. This
rule is stricter than needed for a resume. A later change can use a shared core check instead.

A test evidence row needs the shell command text and its exit code. The core `classifyTestRun`
decides whether the run is evidence.

## Hook exit contract

Each hook follows the exit contract of `@vaultwire/memory-core`. It reads at most 4 MiB of
input. It writes its output, then waits for pending flush work and then for token refresh
before the process ends. The Codex process lookup starts when the hook starts, in parallel with
the input read, so it uses little of the 0.7 s recall deadline.

The variable `VAULTWIRE_MEMORY_CODEX_TEST_DEADLINE_SLACK_MS` is for the bundle tests only. It
adds at most 10 s to the recall deadline. Do not set it in a real Codex setup. A hook never fails the
Codex turn. On an error it writes nothing and exits with code 0.
