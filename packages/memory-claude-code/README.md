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
- `Stop` sends the staged candidates (1,500 ms budget) and shows the acknowledged results.
- The next prompt or `Stop` shows the result of a background retry one time.
- `PostToolUse` and `PostToolUseFailure` for `Bash` record each finished command and its
  outcome, as evidence for `test` candidates. The plugin keeps no tool output.
- The plugin MCP server gives the model `memory_propose` (staging only) and `memory_recall`.
- The skill `memory-recall` tells the model when to use the two tools.

A hook never blocks Claude Code. Every failure gives exit 0 and no output.

## Requirements

- Node.js 20 or later as `node` on `PATH`. The hooks, the MCP server and the program run with
  `node`. Without `node`, each hook command ends at once with exit 0 and does nothing, and
  Claude Code shows the MCP server as failed.
- macOS or Linux with `ps`, which the plugin uses to find the Claude Code process.

## Install from a built checkout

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
  `no_transcript` (no `transcript_path`), `too_large` (more than 32 MiB) or `unverified` (a
  symlink, a FIFO, a file outside `<config>/projects`, bad JSON in a block line, a block line
  over 4 MiB, or more than 4096 fingerprints).

A transcript over 32 MiB after a resume turns `memory_propose` off for that session.

The reader opens the file without following a symlink and without a wait, and checks that the
open file is the checked file. It parses only lines that hold the block tag, and it finds blocks
in any string of those lines. A block in a user prompt or a file read therefore also counts.

## Test evidence

The observer passes the raw fields of each Bash call to `observeTest` of the core: the command,
the outcome, the background flag (`run_in_background`, or a `backgroundTaskId` in the response)
and the interrupt flag. The core classifier `classifyTestRun` decides. It skips a background or
interrupted run, a command whose exit status can differ from the status of the command that
the model ran (a pipe, `;`, `||`, `&`, `!` or a substitution), and a command that does not
start with a known test runner such as `bun`, `npm`, `pytest`, `go test` or `cargo test`. A
pipeline counts only after `set -o pipefail &&` (or `set -euo pipefail &&`,
`set -o errexit -o pipefail &&`), with `tail`, `tee` or `cat` after the runner.

## Host facts (Claude Code 2.1.346)

| Fact | Source |
|---|---|
| Hook input has `session_id`, `cwd`, `hook_event_name`. `prompt_id` is absent before the first user input. | Docs, probe |
| `UserPromptSubmit` has `prompt`. `hookSpecificOutput.additionalContext` reaches the model. | Docs, probe |
| `systemMessage` shows a notice to the user. | Docs, probe |
| `PostToolUse` fires for a Bash exit 0. `PostToolUseFailure` fires for a non-zero exit, with `error` and `is_interrupt`, and no exit code field. | Docs, probe |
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

Hooks use `CLAUDE_PID` only when the process table shows that PID above them.

## Retry process

A slow connection can leave entries after the `Stop` flush. The hook then starts
`node dist/retry.js session <session key>` as a detached process and ends. At `SessionStart` in an
enrolled repository, the hook starts `node dist/retry.js stranded <session key>` when a stopped
Claude Code process left entries. That process sends only entries of the current repository.

- The process has one 10 s send budget and ends after 30 s at the latest.
- Its arguments are the kind and the session key. The hook adds no environment variable, and the
  process has no standard streams. So no token and no candidate text reaches a process list or
  a log.
- An entry keeps the operation key that it got when it was staged. A lock lets one process at a
  time send the entries of a session key.
- The process stores its final counts in `<state>/retry-reports.json`: session keys, counts and
  times, for at most 32 sessions. The next prompt or `Stop` shows them one time, for example
  "Vaultwire memory, background retry: 1 failed." A new session also shows the counts of stopped
  Claude Code processes.
- An entry that still stays goes with the next `Stop`, the next session start or the flush
  command.

## Exit contract and timeouts

Each process follows the hook exit contract of `@vaultwire/memory-core`. The hook entry writes
its output, then waits for `settlePendingFlush` and `settlePendingRefresh`, 5 s each at most,
before it exits. The core program waits 10 s each. A token refresh that runs longer than 5 s
in a hook can lose its rotated token. The repository then needs a new enroll. The MCP server
waits 10 s each after each tool call.

Worst case of each hook before exit, against its timeout in `hooks/hooks.json`. The recall
deadline (1,500 ms) starts when the hook process starts, before `ps` runs. So `ps` and the recall
share that time: when `ps` is slow, the recall gets less time or none. The recall never
extends past the end of `ps` and its own deadline, whichever comes last.

| Hook | `ps` (two reads) | Core call | Settle waits | Worst case | Timeout |
|---|---|---|---|---|---|
| `SessionStart` | 1 s | one record write for a fork, and the preparation, which ends 1.5 s after the process start | 10 s | 11.5 s | 15 s |
| `UserPromptSubmit` | 1 s, overlaps the recall | recall ends by 1.5 s, and the transcript read (first prompt of a host session) 1 s after its start, plus one 64 KiB read | 10 s | 12 s | 15 s |
| `Stop` | 1 s | flush 1.5 s, in parallel with a pending transcript read of 1 s, then marker and record pruning | 10 s | 12.5 s | 20 s |
| `PostToolUse`, `PostToolUseFailure` | 1 s | state lock wait 2 s | 10 s | 13 s | 15 s |

Node start, local file writes and marker pruning (32 file checks at most) take the rest of each
margin. In normal use, `ps` takes some milliseconds and the settle waits end at once.

## Remove

Run `node "<plugin folder>/dist/cli.js" disconnect` in the checkout to revoke the grant. Then
remove the plugin with `claude plugin uninstall vaultwire-memory@vaultwire-local` and
`claude plugin marketplace remove vaultwire-local`, or stop passing `--plugin-dir`.
