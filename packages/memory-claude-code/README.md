# @vaultwire/memory-claude-code

Claude Code plugin `vaultwire-memory`. It connects Claude Code to Vaultwire project memory
through the shared core `@vaultwire/memory-core`:

- `SessionStart` prepares the session: it refreshes the grant token and runs the handshake, so the
  first prompt sends one request only. Claude Code waits for this hook before the first prompt.
  The preparation ends after 1,500 ms. A token refresh that is still open then gets up to 5 s more,
  so the hook does not lose a rotated token. With an expired token and a token endpoint that does
  not answer, the hook took 6.6 s in a test. See "Retry process" for staged entries of stopped sessions.
- `SessionStart` of a fork stores a record that keeps `memory_propose` off until `Stop` reads
  the transcript (see Resume guard).
- `UserPromptSubmit` runs the automatic recall and adds the reference block as context.
- `Stop` gives the staged candidates to a background process. The turn end does not wait for the
  network. The next prompt shows the results one time.
- `PostToolUse` and `PostToolUseFailure` for `Bash` record each finished command and its
  outcome, as evidence for `test` candidates. The plugin keeps no tool output.
- `PostToolUseFailure` also recalls the memory of a new error and adds it as context. **Public
  error names, and the paths, test names and error names of tracked files, go from the failed output
  to your Worker and to Workers AI.** No other output text does. See "Recall after a failed command" in the README of
  `@vaultwire/memory-core`. A subagent shares the recalls of the turn with its parent.
- The plugin MCP server gives the model `memory_propose` (staging only) and `memory_recall`. Both
  tools ask Claude Code to load them always (`anthropic/alwaysLoad`). Without that, Claude Code
  shows the model only their names.
- The skill `memory-recall` tells the model when to use the two tools.

A hook never blocks Claude Code. Every failure gives exit 0 and no output.

## Where each event runs

`SessionStart` is a command hook. The other events are `mcp_tool` hooks: Claude Code calls the
hidden tool `host_event` of the plugin MCP server, which already runs. So an event starts no `node`
process, and the recall uses an open connection. The server also refreshes the token before it
expires. See "Resident process" in the README of `@vaultwire/memory-core` for the limits.

`UserPromptSubmit` also runs the command `hook.js PromptCheck`, in parallel. It looks for the turn
that the server opened, and it ends when it finds it. When the server does not answer, the user
sees one line:

- At the first prompt, after at most 3.2 s: "Vaultwire memory was not ready for this prompt. It
  helps from the next prompt on."
- At the next prompt without an answer, after at most 1 s: "Vaultwire memory is off in this
  session: its memory server does not answer. Start a new session to turn it on."

Then the check waits no more in that session. A repository without enrollment never waits.

In `claude -p`, the prompt can come before the server is ready. In a probe, a server that was
ready after 1.5 s still got the event. So the prompt hook has a timeout of 3 s: the start of the
server and the 1.5 s of the recall must fit in it. `PostToolUseFailure` has 2 s, because the recall
after a failed command can take 1 s. The other events have 1 s. So a server that hangs costs at most
that time for each event. After the timeout, a slow server still ends the work. A prompt that loses
its event gets no recall. The next Bash command then opens the turn, so test evidence and
`memory_propose` work.

After an update of the plugin, rebuild the bundles and start a new session. A server of the older
version does not know the events, and the check then shows the second line.

## Requirements

- Node.js 20 or later as `node` on `PATH`. The hooks, the MCP server and the program run with
  `node`. Without `node`, each hook command ends at once with exit 0 and does nothing, and
  Claude Code shows the MCP server as failed.
- Claude Code with `mcp_tool` hooks. The probes used version 2.1.348.
- macOS or Linux with `ps`, which the plugin uses to find the Claude Code process.

## Install from a built checkout

To use the plugin, install the npm package instead. See `packages/memory/README.md`. This section
is for work on the plugin.

Bundles are not in the repository. Build them, then load the plugin folder:

```sh
bun install
bun run --filter @vaultwire/memory-claude-code build
claude --plugin-dir "$HOME/path/to/vaultwire/packages/memory-claude-code"
```

`--plugin-dir` loads the plugin for one session. For every session, add the local marketplace of
this folder (`.claude-plugin/marketplace.json`), then install the plugin from it:

```sh
claude plugin marketplace add "$HOME/path/to/vaultwire/packages/memory-claude-code"
claude plugin install vaultwire-memory@vaultwire-local
```

Claude Code reads a plugin of a local marketplace from its folder (checked with
`claude plugin list`). So keep the checkout, and after each rebuild start a new session or run
`/reload-plugins`. No new install is necessary.

## Enroll a repository

Memory stays off in a repository until you enroll it. The first prompt in a repository without
enrollment shows one notice per session with the enroll command of this plugin. The command
runs the program bundle of the plugin with `node`:

```sh
node "<plugin folder>/dist/cli.js" enroll
```

Run it in the checkout, in a terminal. The notice gives the full path. The core function
`enrollCommand` builds it, as for every host. The same program also gives `status`,
`disconnect` and `flush` (`node "<plugin folder>/dist/cli.js" flush`, from `flushCommand`).
`flush` skips sessions that were active in the last 5 minutes. Add `--all` to send them too.

## Session key

The hooks and the MCP server share one state through the session key
`claude-<PID of the Claude Code process>`:

- A hook uses `CLAUDE_PID` when that PID is one of its ancestors in the process table. Else it
  walks up its parents to the nearest process with the executable name `claude`.
- The MCP server gets no `CLAUDE_PID` of its own. It walks up its parents to the nearest
  `claude` process, that process included, and takes the nearest one that has a session state
  file `claude-<PID>`, which a hook wrote after that process started. It walks past every
  parent only when no `claude` process is above it. Without such a file it has no key. It
  resolves the key again on each tool call until it finds one, then keeps it.

Each process reads the process table with `ps` (0.5 s at most), and once more after a failure.
A failed `ps` turns memory off for that one hook and shows nothing. When the table shows no
Claude Code process, the first prompt of the session shows one notice, "Vaultwire memory is
off: host session not found". The plugin records each shown notice in a marker file. The
notice and `Stop` hooks remove markers older than 30 days. Each run checks at most 32 markers
and goes on from where the last run stopped.

The MCP tools refuse with `session_not_started` until a hook of the session stored its state.
The MCP server never gets `session_id`. For each tool call, it reads the host session ID that
the last hook stored, with `hostSessionOf`, and attaches to that state. A tool call so never
resets the state of a newer session after a `/clear`.

## Resume guard

`claude --resume`, `claude --continue`, `--fork-session` and `/resume` give a host session
whose core state starts empty, but its transcript still holds the reference blocks of earlier
turns. So the first `UserPromptSubmit` hook of each host session under a session key reads the
transcript at `transcript_path`. It keeps the core fingerprint of each condition and learning
of those blocks in `<state>/claude-code/inherited/<session key>.json`. The read runs in
parallel with the recall, so it adds no recall time.

The file can be absent at that first prompt. In the probe, the file of a new process and of a
fork did not exist yet, and after `/clear` it did. An absent file, a read longer than 1 s from
its start, or a partial last line with a block tag leaves a pending record. The `Stop` hook, the
next prompt and `memory_propose` read the transcript again, with the same limits. In the probe,
the file of a new session existed when the model called a tool in the first turn, so
`memory_propose` works in that turn.

A fork needs more. During its first turn, its file exists but does not hold the blocks of the
parent yet. At the `Stop` hook, it does. So the `SessionStart` hook of a fork (`source: "fork"`)
stores a record that waits for `Stop`. Until the `Stop` hook reads the transcript,
`memory_propose` refuses with `not_ready`.

`memory_propose` checks that record before the core call:

- A `learning` equal to a condition or learning of a transcript block gives `injected_fact`.
- The first turn of a fork, a record that is still pending, or no record of the host session
  gives
  `session_inherited` with the cause `not_ready`: "Memory is not ready in this session yet.
  Try again after the next prompt."
- A transcript that the plugin cannot check gives `session_inherited` with a cause:
  `no_transcript` (no `transcript_path`), `too_large` (no compaction in a large file’s last 32 MiB) or `unverified` (a
  symlink, a FIFO, a file outside `<config>/projects`, bad JSON in a block line, a block line
  over 4 MiB, or more than 4096 fingerprints).

For transcripts over 32 MiB, the reader checks complete lines in the last 32 MiB for a
`system` entry with subtype `compact_boundary`. Without one, `memory_propose` refuses.
With one, all reference blocks in that window count, even those before compaction.

The reader opens the file without following a symlink and without a wait, and checks that the
open file is the checked file. For files up to 32 MiB, it parses only lines that hold the block tag.
It finds blocks in any string of those lines. A block in a user prompt or a file read therefore also counts.

## Test evidence

The observer passes the raw fields of each Bash call to `observeTest` of the core: the command,
the outcome, the background flag (`run_in_background`, or a `backgroundTaskId` in the response)
and the interrupt flag. The core classifier `classifyTestRun` decides. It skips a background or
interrupted run, a command whose exit status can differ from the status of the command that
the model ran (a pipe, `;`, `||`, `&`, `!` or a substitution), and a command that does not
start with a known test runner such as `bun`, `npm`, `pytest`, `go test` or `cargo test`. A
pipeline counts only after `set -o pipefail &&` (or `set -euo pipefail &&`,
`set -o errexit -o pipefail &&`), with `tail`, `tee` or `cat` after the runner.

## Host facts (Claude Code 2.1.346 and 2.1.348)

The probes with 2.1.348 (2026-12-15) used a local fake model and covered the `mcp_tool` rows.

| Fact | Source |
|---|---|
| Hook input has `session_id`, `cwd`, `hook_event_name`. `prompt_id` is absent before the first user input. | Docs, probe |
| `UserPromptSubmit` has `prompt`. `hookSpecificOutput.additionalContext` reaches the model. | Docs, probe |
| `systemMessage` shows a notice to the user. | Docs, probe |
| `PostToolUse` fires for a Bash exit 0. `PostToolUseFailure` fires for a non-zero exit, with `error` and `is_interrupt`, and no exit code field. | Docs, probe |
| `error` holds `Exit code <n>` and then the output. `additionalContext` of `PostToolUseFailure` reaches the model in its next request. | Probe, 2.1.348 |
| With a default tool set, Claude Code hides the description of an MCP tool behind `ToolSearch`. `_meta` with `"anthropic/alwaysLoad": true` on the tool shows it in the first request. The server `instructions` also reach the model. | Probe, 2.1.348 |
| A background Bash call fires `PostToolUse` at once, with `tool_input.run_in_background: true` and `tool_response.backgroundTaskId`. | Probe |
| `hooks/hooks.json` needs the top-level `hooks` key. `timeout` is in seconds. | Docs |
| Plugin MCP servers get `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA` and `CLAUDE_PROJECT_DIR`. | Docs |
| Hook processes get `CLAUDE_PID`, the PID of their Claude Code process. In a nested session (`claude -p` in a Bash tool), hooks get the inner PID. | Probe |
| On Linux, Node 24 renames its main thread to `MainThread`, so `ps` shows a Claude Code process that runs on Node under that name. Hooks then find it through `CLAUDE_PID`, and the MCP server through the session state file of an ancestor. | Linux container probe |
| The plugin MCP server is a direct child of Claude Code. It gets no `CLAUDE_PID` of its own, and in a nested session it inherits the outer value. | Probe |
| `transcript_path` is `<config>/projects/<project folder>/<session_id>.jsonl`. At the first `UserPromptSubmit` of a new process, the file does not exist yet. After `/clear`, it already exists. | Probe |
| `claude -p --resume <id>` and `claude -p --continue` keep the `session_id` and the `transcript_path` in a new process (new PID). | Probe |
| `claude -p --resume <id> --fork-session` gives a new `session_id` and a new transcript path. `SessionStart` gets `source: "fork"`. The file does not exist at `SessionStart` or at the first `UserPromptSubmit`. During the first turn it exists without the blocks of the parent, and at `Stop` it holds them. | Probe |
| In a new session, the transcript file exists when the model calls an MCP tool in the first turn. `SessionStart` gets `source: "startup"`. | Probe |
| `/resume <id>` in a running process keeps the PID. The next hook gets the `session_id` and the `transcript_path` of the resumed session. `/clear` gives a new `session_id` in the same process. | Probe |
| The transcript keeps a hook `additionalContext` as an `attachment` entry of type `hook_additional_context` with the text in `content`. An MCP tool result is a `user` entry with a `tool_result` block. `api-request-blob` entries hold the same text again. | Probe |
| An `mcp_tool` hook reaches a tool that `tools/list` does not show. A model call to that tool is refused. | Probe, 2.1.348 |
| A template gives a text. An absent field gives an empty text. | Probe, 2.1.348 |
| The server name of a plugin server in a hook is `plugin:<plugin>:<server>`. | Probe, 2.1.348 |
| A prompt waits for a server that still starts, up to the hook timeout. Then the event is lost. | Probe, 2.1.348 |
| A detached process of the MCP server survives the end of `claude -p`. | Probe, 2.1.348 |

Hooks use `CLAUDE_PID` only when the process table shows that PID above them.

## Background send

At `Stop`, the server starts `node dist/retry.js session <session key>` as a detached process and
does not wait. At `SessionStart` in an enrolled repository, the hook starts
`node dist/retry.js stranded <session key>` when a stopped Claude Code process left entries. That
process sends only entries of the current repository.

- The process has one 10 s send budget and ends after 30 s at the latest.
- Its arguments are the kind and the session key. The server adds no environment variable, and the
  process has no standard streams. So no token and no candidate text reaches a process list or
  a log.
- An entry keeps the operation key that it got when it was staged. A lock lets one process at a
  time send the entries of a session key.
- The process stores its final counts in `<state>/retry-reports.json`: session keys, counts and
  times, for at most 32 sessions. The next prompt shows them one time, for example
  "Vaultwire memory: 1 failed." A new session also shows the counts of stopped
  Claude Code processes.
- `memory_propose` answers only after the entry is on disk, and only an acknowledged result
  deletes it. So a killed process loses no entry.
- When entries still wait, the next prompt says how many, and again only when the number changes.
- An entry that still stays goes with the next `Stop`, the next session start or the flush
  command.

## Exit contract and timeouts

The two commands follow the hook exit contract of `@vaultwire/memory-core`. Each writes its output,
then waits for `settlePendingFlush` and `settlePendingRefresh`, 5 s each at most. The MCP server does
the same when its standard input ends or it gets `SIGTERM`. When Claude Code kills the server
before that, no grant is lost: the service accepts the last refresh token until the new one is in
use.

| Hook | Kind | Longest own work | Timeout |
|---|---|---|---|
| `SessionStart` | Command | `ps` 1 s and the preparation, which ends 1.5 s after the process start. Then settle waits of 10 s | 15 s |
| `UserPromptSubmit` | Server event | Recall deadline 1.5 s, and the transcript read (first prompt of a host session) 1 s after its start, in parallel | 3 s |
| `PromptCheck` | Command | Wait for the turn, 3.2 s at the first prompt and 1 s later | 15 s |
| `Stop` | Server event | Local files only | 1 s |
| `PostToolUse` | Server event | State lock wait 2 s. The server ends the work after the timeout | 1 s |
| `PostToolUseFailure` | Server event | State lock wait 2 s, and in parallel the recall, 1 s. The server ends the work after the timeout | 2 s |

In normal use, the check ends when the turn opens, and the settle waits end at once.

## Remove

Run `node "<plugin folder>/dist/cli.js" disconnect` in the checkout to revoke the grant. Then
remove the plugin with `claude plugin uninstall vaultwire-memory@vaultwire-local` and
`claude plugin marketplace remove vaultwire-local`, or stop passing `--plugin-dir`.
