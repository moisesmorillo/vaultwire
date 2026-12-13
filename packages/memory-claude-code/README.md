# @vaultwire/memory-claude-code

Claude Code plugin `vaultwire-memory`. It connects Claude Code to Vaultwire project memory
through the shared core `@vaultwire/memory-core`:

- `UserPromptSubmit` runs the automatic recall and adds the reference block as context.
- `Stop` sends the staged candidates (1,500 ms budget) and shows the acknowledged results.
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

`--plugin-dir` loads the plugin for one session. For every session, add a local marketplace
that lists this folder, then use `claude plugin install`.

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

Hooks use `CLAUDE_PID` only when the process table shows that PID above them.

## Exit contract and timeouts

Each process follows the hook exit contract of `@vaultwire/memory-core`. The hook entry writes
its output, then waits for `settlePendingFlush` and `settlePendingRefresh`, 5 s each at most,
before it exits. The core program waits 10 s each. A token refresh that runs longer than 5 s
in a hook can lose its rotated token. The repository then needs a new enroll. The MCP server
waits 10 s each after each tool call.

Worst case of each hook before exit, against its timeout in `hooks/hooks.json`. The recall
deadline (700 ms) starts when the hook process starts, before `ps` runs. So `ps` and the recall
share that time: when `ps` is slow, the recall gets less time or none. The recall never
extends past the end of `ps` and its own deadline, whichever comes last.

| Hook | `ps` (two reads) | Core call | Settle waits | Worst case | Timeout |
|---|---|---|---|---|---|
| `UserPromptSubmit` | 1 s, overlaps the recall | recall ends by max(1 s, 0.7 s) | 10 s | 11 s | 15 s |
| `Stop` | 1 s | flush 1.5 s, then marker pruning | 10 s | 12.5 s | 20 s |
| `PostToolUse`, `PostToolUseFailure` | 1 s | state lock wait 2 s | 10 s | 13 s | 15 s |

Node start, local file writes and marker pruning (32 file checks at most) take the rest of each
margin. In normal use, `ps` takes some milliseconds and the settle waits end at once.

## Remove

Run `node "<plugin folder>/dist/cli.js" disconnect` in the checkout to revoke the grant. Then
remove the plugin with `claude plugin uninstall vaultwire-memory`, or stop passing
`--plugin-dir`.
