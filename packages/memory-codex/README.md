# @vaultwire/memory-codex

Codex plugin for Vaultwire project memory. It recalls project memory before each user turn,
stages verified learnings through the `memory_propose` tool, and sends them in the background at
turn end. It uses the shared core `@vaultwire/memory-core` through its public export only.

After a shell command that fails with a new error, it also recalls the matching memory and adds it
as context. **Public error names, and the paths, test names and error names of tracked files, go
from the failed output to your Worker and to Workers AI.** No other output text does. See "Recall after a failed command" in
the README of `@vaultwire/memory-core`. Codex gives no exit code in the event, so the plugin reads
it from the rollout one time, and only for an output with a new error. Codex writes the code before
it sends the event (40 of 40 commands in a probe with 0.177.4). Without a code the plugin does not
wait and recalls nothing.

## Install from a built checkout

To use the plugin, install the npm package instead. See `packages/memory/README.md`. This section
is for work on the plugin. This folder has a local marketplace file, `.agents/plugins/marketplace.json`. It names the marketplace
`vaultwire-local` and lists this package folder as the plugin `vaultwire-memory`.

1. Build the bundles: `bun run --filter @vaultwire/memory-codex bundle`. The output goes to
   `packages/memory-codex/dist/`.
2. Add the marketplace and install the plugin from the repository root:
   `codex plugin marketplace add packages/memory-codex` and
   `codex plugin add vaultwire-memory@vaultwire-local`.
3. Start Codex and trust the plugin hooks once with `/hooks`. Codex does not run hooks that are
   not trusted. The hooks feature is on by default from Codex 0.124.0. If your
   `~/.codex/config.toml` turns it off, remove that line.
4. In each repository, run the enroll command once: `node "<plugin folder>/dist/cli.js" enroll`.
   Until then, the first prompt of a thread shows one notice with that command, and memory
   stays off. To send staged entries by hand, run `node "<plugin folder>/dist/cli.js" flush --all`.
   Without `--all`, the command skips threads that were active in the last 5 minutes.

Codex runs a copy of the plugin from its plugin cache. After each rebuild, run
`codex plugin add vaultwire-memory@vaultwire-local` again to refresh that copy. Then start a new
Codex process. **The hook file changed, so Codex asks for the hook trust again.** Until you give it,
Codex runs no hook of the plugin, and memory stays off with no message.

## Where each event runs

`SessionStart` is a command hook. `UserPromptSubmit`, `Stop` and `PostToolUse` are `mcp_tool` hooks:
Codex calls the hidden tool `host_event` of the plugin MCP server, which already runs. So an event
starts no `node` process, and the recall uses an open connection. The server also refreshes the
token before it expires. See "Resident process" in the README of `@vaultwire/memory-core` for the
limits.

The server does not know the project directory before its first event. When all enrollments of this
machine name one service, it opens the connection to that service at its start. The first prompt
uses this connection, also while it still opens. This early request holds no token and no
repository name. With two or more services, the first prompt opens the connection. Later prompts
use it again.

`UserPromptSubmit` also runs the command `hook.js PromptCheck`, in parallel. It looks for the turn
that the server opened, and it ends when it finds it. When the server does not answer, the user
sees one line: at the first prompt after at most 3.2 s, and at the next one after at most 1 s. Then
the check waits no more in that thread.

The prompt hook has a timeout of 3 s: the start of the server and the 1.5 s of the recall must fit
in it. `PostToolUse` has 2 s, because the recall after a failed command can take 1 s. `Stop` has 1 s.
So a server that hangs costs at most that time for each event. After the timeout, a slow server
still ends the work.

To remove the plugin, run `codex plugin remove vaultwire-memory@vaultwire-local`.

### MCP tool approval

Codex asks for approval before it runs a plugin MCP tool. Approve `memory_propose` and
`memory_recall` when Codex asks. With `approval_policy = "never"`, Codex refuses each MCP
tool call, so only automatic recall and the turn-end send work.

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
| Hook trust | Plugin hooks need the normal Codex hook trust. The feature `hooks` is stable and on by default from 0.124.0. | Probe, and the Codex source |
| Hook environment | `PLUGIN_ROOT` (installed plugin directory) and `PLUGIN_DATA`. | Probe |
| `SessionStart` input | `session_id`, `cwd`, `source`, `transcript_path` (can be null). No `turn_id`. | Docs |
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

Probes with Codex 0.177.4 (2026-12-15, `codex exec`, local fake model):

| Fact | Result |
|---|---|
| `mcp_tool` hook | It reaches a tool that `tools/list` does not show. A model call to that tool is refused. |
| Templates | A template that is the whole value keeps its JSON type, also `null`. An absent field stops the hook with no message. So the hook file uses only fields that each event always has. |
| `tool_response` | For the shell tool it is the output text. It is there also for a command without output. |
| `PostToolUse` context | `additionalContext` reaches the model as a developer message before the tool output. |
| MCP tool text | Codex hides the description of an MCP tool until the model searches for it. It shows the first 250 characters of the server `instructions`. So the server gives the rule for `memory_propose` there. |
| Late server | A prompt waits for a server that still starts. With a start of 8 s, the turn kept its event. |
| Detached process | A detached process of the MCP server survives the end of `codex exec`. |

### Open questions

- Codex can clamp `additionalContext` with a limit (`additionalContextLimit` in the binary).
  The probe did not find the value or what Codex does with longer text.
- The probes used `codex exec` only. It is not known whether the interactive TUI and the
  app-server daemon keep one MCP server per Codex process, and when they start it.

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
yet, the hook does not wait. It stores a pending run: the `tool_use_id`,
the command text and the rollout path. The next `PostToolUse` hook of the thread reads the
pending runs again, and so does `memory_propose` before it stages a candidate. So a long test
run with no later shell command still counts. The `Stop` hook reads them one last time and then
removes them. A run with no exit code gives no evidence.

An ephemeral session has no rollout, so it gives no test evidence.

A new Codex version can change this format. Test evidence then stops, and the other evidence
kinds (`commit`, `user_statement`) still work.

## Session key

One Codex process can run many threads, for example app-server threads. Each user
thread has its own session key: `codex-<PID>-<hash>`. `<PID>` is the nearest process named
`codex` in the process table. `<hash>` is the first 16 hex digits of the SHA-256 of the Codex
`session_id`. So two threads never share a state or a staging store, and a resume in the same
Codex process keeps its state.

Codex starts the MCP server in the plugin folder and gives it no thread. So each thread has a
record: the session ID, the project directory, the inherited cause and an open flag. The
`UserPromptSubmit` hook writes the record with `open: true`, and the `Stop` hook sets
`open: false`. Only a thread in a turn calls a tool. On each tool call, the server looks for
the open records of its Codex process that a hook wrote after the server started:

- One open record: the server uses that thread. After `/new`, the old thread is closed, so the
  new thread resolves.
- No open record: the tool refuses with `session_not_started`. The next prompt fixes it. An
  idle thread from before a server restart never resolves.
- Two or more open records: the tool refuses with `session_ambiguous`, for example while two
  app-server threads run a turn. The server cannot know which thread calls, so it gives memory to
  none of them. When one of them stops, the other one resolves.

### Subagents

Codex 0.177.4 sends `UserPromptSubmit` and `PostToolUse` for a subagent with the `session_id` of its
parent and a `turn_id` of its own. It sends no `Stop`, and it starts one memory server for each
subagent (probe, 2026-12-15). A command hook gets the thread of the subagent in `agent_id`. The
memory server gets it in the call metadata, as `threadId`. A new, resumed or forked user thread
always has a `threadId` equal to its `session_id`.

So the plugin knows a subagent, and the subagent works in the open turn of its parent:

- Its prompt opens no turn and gets no automatic recall. The turn and the recalled list of the
  parent do not change.
- Its tools `memory_recall` and `memory_propose` use the session of the parent. The two deliberate
  recalls of the turn are shared. The `Stop` of the parent sends the staged entries.
- Its shell commands give test evidence to the session of the parent.
- A failed command of the subagent can recall memory, and only the subagent gets that text. It uses
  one of the shared deliberate recalls. The session then has the error as covered, so the same
  error in the parent makes no second recall.
- The server leaves a marker in `<state>/skipped` for each prompt that it skips. So the server check
  does not say that the server is missing. `/review` needs it: its command hook has no `agent_id`.

A subagent thread that the user resumes directly gets no memory, because its `threadId` still
differs from its `session_id`.

The hooks remove records and pending runs of Codex processes that stopped, at most 16 files of
each kind per prompt.

### Entries of stopped Codex processes

At `SessionStart` in an enrolled repository, the hook starts the background process when a stopped
Codex process left staged entries. When `SessionStart` did not run for a thread, its first
prompt starts the process. A key counts as stopped when its PID is gone, or when
its core state is older than 24 hours, because the PID then most likely names another process.
The process sends only entries of the binding of the current repository. Other entries wait for a
thread in their repository, or for the flush command.

### Background send

At `Stop`, the server starts `node dist/retry.js session <session key>` as a detached process and does
not wait. For stopped processes, the hook starts `node dist/retry.js stranded <session key>`.

- The process has one 10 s send budget and ends after 30 s at the latest.
- Its arguments are the kind and the session key. The server adds no environment variable, and the
  process has no standard streams. So no token and no candidate text reaches a process list or
  a log.
- An entry keeps the operation key that it got when it was staged. A lock lets one process at a
  time send the entries of a session key.
- The process stores its final counts in `<state>/retry-reports.json`: session keys, counts and
  times, for at most 32 sessions. The next prompt shows them one time. A new thread also shows
  the counts of stopped Codex processes.

`memory_propose` answers only after the entry is on disk, and only an acknowledged result deletes
it. So a killed process loses no entry. The entry goes with the next `Stop` or the next session
start, and the next prompt says how many entries wait.

### Inherited threads

A thread can hold turns that the hooks of this process never saw. The first hook of a thread
in a Codex process stores one of these causes:

- `forked`: the `session_meta` line has `forked_from_id`.
- `earlier_turns`: the rollout holds an earlier turn. This is a resume in a new Codex process,
  or a thread whose first hook did not run. A first hook does not run when the plugin gets its
  hook trust, or its install, in the middle of a thread.
- `no_rollout`: the hook input has no rollout, as in an ephemeral session.
- `unverified`: the hook cannot check the rollout.

In an inherited thread, `memory_propose` refuses with `session_inherited`, because its evidence
can come from turns that the hooks never saw. The result names the `cause` and has a `message`
that explains it. Start a new thread to propose again. Automatic and deliberate recall still
work. This rule is stricter than needed for a resume. A later change can use a shared core
check instead.

A test evidence row needs the shell command text and its exit code. The core `classifyTestRun`
decides whether the run is evidence.

## Hook exit contract

The two commands, `SessionStart` and `PromptCheck`, follow the exit contract of
`@vaultwire/memory-core`. A command reads at most 4 MiB of input. It writes its output, then waits for pending flush work and then for token refresh before the process
ends. The MCP server does the same when its standard input ends. The `SessionStart` hook refreshes the grant token
and runs the handshake within 1.5 s, so the first prompt sends one request only. A token refresh that
is still open then gets up to 5 s more, so the hook does not lose a rotated token. With an expired
token and a token endpoint that does not answer, the hook can take about 6.6 s. A hook never fails the Codex turn. On an error it writes nothing and exits with code 0.
