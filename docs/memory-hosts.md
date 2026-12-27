# Memory host compatibility

All three hosts support enrollment from a remote terminal. Open the consent link on another device and approve access.
When the local page fails to load, paste its full address into the terminal.

This matrix lists the host versions and events that the memory host packages were verified against. Each package README holds the full fact table and the source of each fact (probe, bundled source or docs).

| | Claude Code | Pi | Codex |
|---|---|---|---|
| Package | `packages/memory-claude-code` | `packages/memory-pi` | `packages/memory-codex` |
| Verified version | 2.1.348 | 1.10.0 | 0.177.4 |
| Process of the events | Plugin MCP server (`mcp_tool` hooks). `SessionStart` is a command | Pi process | Plugin MCP server (`mcp_tool` hooks). `SessionStart` is a command |
| Install | `claude plugin install vaultwire-memory --marketplace moisesmorillo/vaultwire` | `pi install npm:vaultwire-memory` | `codex plugin marketplace add moisesmorillo/vaultwire`, and then `codex plugin add vaultwire-memory@vaultwire` |
| Install from a built checkout | `--plugin-dir` for one session, or a local marketplace and `claude plugin install` | `pi install ./packages/memory-pi` | A local marketplace and `codex plugin add` |
| Host steps beyond the browser consent | None | None | The Codex hook trust review |
| Automatic recall | `UserPromptSubmit`, `hookSpecificOutput.additionalContext` | `before_agent_start`, one hidden message | `UserPromptSubmit`, `hookSpecificOutput.additionalContext` |
| Recall after a failed command | `PostToolUseFailure`, `error` text | `tool_result` of `bash`, one more text block | `PostToolUse`, `tool_response` text and the exit code of the rollout |
| How the model sees the tools | Loaded always (`anthropic/alwaysLoad`) | In each request | Server `instructions`, 250 characters. The description only after a search |
| Test evidence | `PostToolUse` (exit 0) and `PostToolUseFailure` | `tool_result` of `bash`, `structuredContent.exit_code` | `PostToolUse`, exit code read from the rollout `item_completed` line (undocumented format) |
| Capture send, in the background | `Stop`, and stopped processes at `SessionStart` | `agent_settled`, and earlier sessions at `session_start` | `Stop`, and stopped processes at `SessionStart` or the first prompt |
| Message when memory stops | One line at a prompt | One line at a prompt | One line at a prompt. None without hook trust |
| Session key | Claude Code process (`CLAUDE_PID` or the `claude` ancestor) | Pi session file, with a liveness file | Codex process and thread (`codex-<pid>-<thread hash>`) |
| Close | The server settles open work when its input ends, 5 s for each kind | `session_shutdown` settles at quit only, 10 s budget | The server settles open work when its input ends, 5 s for each kind |
| Fork or resume | Probed: `--resume`, `--continue`, `--fork-session` (with `-p`), `/resume` and `/clear`. Recalled facts of the transcript stay blocked. `memory_propose` refuses in the first turn of a fork, and when the plugin cannot check the transcript | Recalled facts of the parent branch stay blocked | `memory_propose` refuses in a fork or a resume in a new process |
| Deliberate tools | `memory_recall`, `memory_propose`, `memory_import` (MCP) | `memory_recall`, `memory_propose`, `memory_import` (extension tools) | `memory_recall` (read only), `memory_propose`, `memory_import` (MCP, need approval) |
| Skills | `memory-recall`, `memory-import` | `memory-recall`, `memory-import` | `memory-recall`, `memory-import` |

## Move a repository to another host

Run `npx -y vaultwire-memory enroll` in the checkout with the new `origin` remote.
Check the host under **Repository** on the consent page and select the existing project.
The notes stay in that project. Its folder keeps its first name.

## Facts from the cross-host smoke

- Claude Code 2.1.346: `memory_propose` needs the session transcript. With
  `--no-session-persistence`, it refuses every candidate with `session_inherited`
  (`not_ready`). The host finds its login only under the user `HOME`.
- Pi 1.10.0: `pi -p` reads standard input to its end before it starts. A caller must close it.
- Codex 0.177.4: `codex exec` takes hooks and MCP servers through `-c` overrides, with
  `--enable hooks` and `--dangerously-bypass-hook-trust`. `--ignore-user-config` keeps the login.
  `memory_propose` needs a rollout file under `$CODEX_HOME/sessions`, so it refuses in an
  `--ephemeral` session. The MCP server needs `default_tools_approval_mode="approve"`, because
  `codex exec` rejects every approval request. The hooks of the user `hooks.json` still run with
  `--ignore-user-config`. `codex exec --json` prints the thread ID, and
  `codex delete --force <thread ID>` removes the thread and its rollout.

## Not verified

- Codex: the interactive TUI and the app-server daemon (probes used `codex exec`), and the effect of `additionalContextLimit` on a long `additionalContext`.
- All hosts: enrollment against the deployed service. The real-device test covers it. The service uses `Agents/Memory/` and ignores the retired `_pilot/` folder. Hosts need no vault path.

The npm package puts the three host packages together. See `packages/memory/README.md` for the user
commands, and [Memory package release](memory-release.md) for the check with the real hosts.

Update this table when a package changes the host version it targets.

The synthetic measurement harness and the cross-host smoke run the three packages against a
local Worker. See [Memory measurement harness](memory-measurement.md).
