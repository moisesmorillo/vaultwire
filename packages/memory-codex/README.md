# @vaultwire/memory-codex

Codex plugin for Vaultwire project memory. It recalls project memory before each user turn,
stages verified learnings through the `memory_propose` tool, and sends them at turn end. It
uses the shared core `@vaultwire/memory-core` through its public export only.

## Install from a built checkout

Only a local install from a built checkout is available now.

1. Build the bundles: `bun run --filter @vaultwire/memory-codex bundle`. The output goes to
   `packages/memory-codex/dist/`.
2. Add a local marketplace that lists this package, then install the plugin:
   `codex plugin marketplace add <marketplace-root>` and
   `codex plugin add vaultwire-memory@<marketplace-name>`.
3. Turn on Codex hooks in `~/.codex/config.toml`: `[features]` `hooks = true`. The package
   never edits this file.
4. Start Codex and trust the plugin hooks once in the Codex hook review. Codex does not run
   hooks that are not trusted.
5. In each repository, run the enroll command once: `node "<plugin folder>/dist/cli.js" enroll`.
   Until then, the first prompt of a session shows one notice with that command, and memory
   stays off. When entries stay staged at turn end, the Stop report names the flush command,
   `node "<plugin folder>/dist/cli.js" flush`.

Codex asks for approval before it runs a plugin MCP tool. Approve `memory_propose` and
`memory_recall` when Codex asks. With `approval_policy = "never"`, Codex refuses each MCP
tool call, so only automatic recall and the turn-end flush work.

To remove the plugin, run `codex plugin remove vaultwire-memory@<marketplace-name>`.

## Host facts (Codex 0.175.0, probe of 2026-12-13)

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

## Test evidence from the rollout file

The hook reads the exit code of a shell command from the rollout file, with these limits:

- After all symlinks resolve, the file must be a regular file inside the real
  `<CODEX_HOME>/sessions` directory.
- The hook reads only the last 256 KiB of the file.
- The hook parses only lines that hold the `tool_use_id`. It keeps only the integer
  `exit_code`.
- It logs, stores and passes no other rollout content.
- Any mismatch gives no test evidence. A mismatch can be no matching line, a bad line, two
  different codes or a path outside the directory.

A new Codex version can change this format. Test evidence then stops, and the other evidence
kinds (`commit`, `user_statement`) still work.

## Session key

The hooks and the MCP server use the session key `codex-<PID>` of the nearest process named
`codex` in the process table. The MCP server accepts that key only when a hook wrote its state
after that process started. Codex starts the MCP server in the plugin folder, so the
`UserPromptSubmit` hook records the project directory of the session for the server. A test
evidence row needs the shell command text and its exit code. The core `classifyTestRun` decides
whether the run is evidence.

## Hook exit contract

Each hook follows the exit contract of `@vaultwire/memory-core`. It writes its output, then
waits for pending flush work and token refresh before the process ends. A hook never fails the
Codex turn. On an error it writes nothing and exits with code 0.
