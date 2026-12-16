# @vaultwire/memory-pi

Pi package of Vaultwire memory. One extension connects Pi to the shared memory core,
`@vaultwire/memory-core`, through its public export only.

## Install from a built checkout

To use the extension, install the npm package instead. See `packages/memory/README.md`. This
section is for work on the extension:

```sh
bun install
bun run --filter @vaultwire/memory-pi build
pi install ./packages/memory-pi
```

The build writes two Node bundles. Each holds the core, the protocol and Zod, and imports only
Node built-ins:

- `dist/extension.js`, which the `pi.extensions` manifest names.
- `dist/cli.js`, the `vaultwire-memory` program (`enroll`, `status`, `disconnect`, `flush`).

The build then runs `bundle-test`, which builds both bundles again in a temporary folder,
checks their imports and runs them in Node.

Then enroll each repository once, in its checkout:

```sh
node "<package folder>/dist/cli.js" enroll
```

In a repository without enrollment, the first prompt of a session shows one notice to the user
with this command, which the core `enrollCommand` builds for the real package folder. The
extension never opens a browser.

## What the extension does

| Pi event or tool | Action |
|---|---|
| `input` | Keeps the source of the latest input. |
| `before_agent_start`, `messageType: "user"` | Automatic recall within 1,500 ms. It joins a session preparation that is still open. A prompt that another extension sent (`input` source `extension`) starts no turn and no recall. A match becomes one hidden message for the model. A notice goes to the user only. Esc stops the wait. |
| `session_start` | Starts the session preparation (token refresh and handshake, 1,500 ms), so the first prompt sends one request only. In print and JSON modes it waits for the preparation. See "Session start without a UI". Writes the liveness file of this session. Flushes the entries that ended Pi sessions left staged, oldest first, within one 1,500 ms budget. See "Earlier sessions". |
| `agent_settled` | Starts the send of the staged candidates of this session in the background, also after an abort. The turn end does not wait for it. The send has one limit of 10 seconds. The user sees the acknowledged results and the pending counts when it ends. |
| `tool_result`, tool `bash` | Passes the raw fields to the core `observeTest`, whose `classifyTestRun` decides whether the run is test evidence. The outcome comes from `structuredContent.exit_code`. A run without an exit code (abort, timeout) or one that Esc stopped is `interrupted`, so the core records nothing. Never records output. A run with an exit code other than 0 and a new error also makes one recall (at most 1,000 ms, Esc stops the wait). A match becomes one text block after the output, and the original blocks and `structuredContent` stay. See "Extension load order". |
| `session_shutdown` | Sends nothing and removes the liveness file. At quit only, waits for pending flush writes and then a token refresh, within one shared budget of 10 seconds. |
| Tool `memory_propose` | Stages one candidate on this machine. Returns the core result as JSON. A rejection is an error result. |
| Tool `memory_recall` | Deliberate recall. A turn has at most two. Returns the reference block, or the core refusal as JSON with an error result. Esc stops the wait. The token never reaches the model. |

The skill `memory-recall` tells the model when to call the two tools.

**Public error names, and the paths, test names and error names of tracked files, go from the output
of a failed command to your Worker and to Workers AI.** No other output text does. See "Recall after a failed command" in the README of `@vaultwire/memory-core`.

## Open connection and token

The extension keeps one connection open and refreshes the token 10 minutes before it expires, in
the Pi process. So a prompt sends one request on an open connection. The refresh stops 2 hours
after the last prompt or turn end. After a wake from sleep, the extension refreshes an expired
token within 30 seconds, and tries again every 30 seconds when that fails. A prompt that comes earlier does the refresh in its own 1,500 ms, so it can
miss its recall. "Resident process" in the README of `@vaultwire/memory-core` has the complete rules.

When memory stops in a session, for example at a recall limit or after a revoked grant, the user
sees one line, one time for each reason.

## Session start without a UI

In print mode (`pi -p`) and JSON mode, Pi sends the first prompt as soon as the `session_start`
handlers end. A prompt that joins an open preparation shares its 1,500 ms with the handshake,
so the recall can miss the deadline. So when `ctx.hasUI` is `false`, `session_start` ends only
after the preparation ends, which takes at most 1,500 ms. The flush of earlier sessions runs at
the same time, so the two limits overlap and do not add up. A preparation that fails does not
stop the session.

In the TUI and RPC modes, the handler does not wait for the preparation. A first prompt that
comes before its end joins it.

## Extension load order

Pi runs `tool_result` handlers in extension load order, and each handler sees the result that
earlier handlers returned. An extension that loads before this one can rewrite a `bash` result.
If it removes `structuredContent` or its `exit_code`, this extension sees an interrupted run and
records nothing. If it changes `exit_code`, this extension records the changed outcome. Load
no extension that rewrites `bash` results before this one, or accept that its results decide.

## Session identity

- The local session key and the session ID that the server receives are the same value:
  `pi-` plus 32 hex digits of the SHA-256 of the Pi session ID. The server never receives a
  `--session-id` value as it is, and the key always stays inside the sessions folder.
- `/resume` opens the same Pi session ID, so it keeps the key and the session state.
- `/new` and `/fork` start a new key.
- Two Pi processes that open the same session share one key and one session state. The state
  file lock keeps each write whole, but the two processes share one turn and one recall list.

## Earlier sessions

At each `session_start`, the extension writes a liveness record for its session key. Then it
sends the entries that ended Pi sessions left staged for the binding of this repository,
oldest first, within one 1,500 ms budget.

- The source is the core `stagedSessionKeys` with the prefix `pi-`, so a session without a
  session file (`--no-session`) counts too. The extension does not scan the Pi session folder.
  It reads only the header line of `previousSessionFile`.
- The flush uses the core `currentBindingOnly`. It sends and counts only entries of the
  binding of this repository, so the pending line and the flush hint are about this
  repository. Entries of other repositories stay for a session there. The core moves an entry
  whose binding is gone to the owner list as `binding_removed`.
- The liveness record is a user-only file under `<memory state>/pi-live/`. It holds the key,
  the process ID and a random token of the session runtime. The extension writes it to a
  temporary file and renames it, and reads it only after an `lstat` check.
- At `session_shutdown`, a runtime removes the record only when it holds its own process ID
  and token.
- A record whose process exists keeps the key with that runtime, also in this process. A
  record whose process is gone is removed. A record whose file and core state are both older
  than 24 hours expires and is removed, because its process ID can name another process now.
- Without a record, a key whose core state changed in the last 5 minutes can belong to a live
  runtime, so the extension skips it. The session that this process just left is the only
  exception. An ephemeral session that this process just left has no session file, so its
  entries wait 5 minutes.

Entries that stay staged go at a later session start, or with the flush command, which the
core `flushCommand` builds. When entries stay staged, the notice names it:

```sh
node "<package folder>/dist/cli.js" flush
```

The command skips sessions that were active in the last 5 minutes. Add `--all` to send them too.

The extension never sends at `session_shutdown`.

## Recall blocks in the session history

Pi has no option to keep an injected message out of the session file. Each recall block is a
`custom_message` entry with `display: false`. The TUI does not show it, but the session file
keeps it, and the model sees it again on later requests of the same session.

- A forked session copies the recall blocks of its parent, but its key starts with no recalled
  texts. Before the core check, `memory_propose` refuses with `injected_fact` a learning equal
  to a condition or learning of any recall block in the current branch. It reads the automatic
  recall messages and the `memory_recall` tool results, with the core `referenceFingerprints`.
- `/export` and `/share` include extension messages (Pi docs, "Export or share a session"). So
  an exported or shared session contains the recall blocks. Review a session before you share it.

## In-process exit contract

Pi runs the extension in its own long-lived process. The extension never calls `process.exit`.
Work that outlives its call, such as the send of a turn end or a token refresh, finishes in the background. At quit,
the `session_shutdown` handler does step 3 of the core hook exit contract before Pi exits,
within one shared budget of 10 seconds. At a reload or a session replacement, the process
continues, so the handler does not wait. A
deliberate or automatic recall that Esc stops also continues in the background inside its own
deadline. A propose is never stopped early, because the core can already stage the entry.

## Pi 1.10.0 facts

Read from the Pi 1.10.0 bundled source, not probed:

| Fact | Source |
|---|---|
| Pi awaits each `session_start` handler before the first prompt in print and JSON modes. | `runPrintMode` awaits `bindExtensions` before `session.prompt`. `bindExtensions` awaits the extension runner `emit`, which awaits each handler. |

Taken from the Pi docs: `ctx.hasUI` is `false` in print and JSON modes, and `true` in TUI and
RPC modes (`docs/extensions.md`, "Mode Behavior").

## Pi 1.8.0 facts

### Confirmed by a probe (2026-12-13)

A probe extension ran with `pi --print --no-session --no-extensions --no-skills`, two prompts and
three model calls.

| Fact | Result |
|---|---|
| Session ID | A UUID, also with `--no-session`. |
| `before_agent_start` | Fields `messageType`, `prompt`, `images`, `systemPrompt`, `systemPromptOptions`. A returned hidden message reached the model. |
| `tool_result` for `bash` | `input.command` is the command. `isError` is `false` for exit 0 and `true` for exit 3. `details` was absent for these short outputs. |
| `agent_settled` | Pi awaits the handler. The next `before_agent_start` started after it ended. |
| `session_shutdown` | Pi awaits the handler (`reason: "quit"`) before it exits. |
| `ctx.ui.notify` | Does not throw in print mode, where `ctx.hasUI` is `false`. |

### Read from the Pi 1.8.0 bundled source, not probed

| Fact | Source |
|---|---|
| A `bash` call that ends sets `structuredContent.exit_code` to the exit code, also for a non-zero code. | Bash tool `execute` |
| An abort (`Command aborted`), a timeout (`Command timed out after N seconds`) or an end without an exit code throws, so the result has no `exit_code`. | Bash tool `execute` |
| `details` is set only when Pi truncated the output. The extension does not read it. | Bash tool `execute` |

### Taken from the Pi docs, not probed

| Fact | Source |
|---|---|
| `input` gives `source`: `interactive`, `rpc` or `extension` (`pi.sendUserMessage`). | `docs/extensions.md`, "input" |
| `session_start` gives `reason` and `previousSessionFile` for `new`, `resume` and `fork`. | `docs/extensions.md`, "session_start" |
| `ctx.sessionManager` gives `getSessionDir`, `getSessionFile` and `getBranch`. | `docs/extensions.md`, "ctx.sessionManager" |
| A session file starts with a header line `{"type":"session","id":...}`. | `docs/session-format.md` |
| A forked session holds the entries of its parent branch. | `docs/sessions.md`, `docs/session-format.md` |
| A tool result with `isError: true` reaches the model as an error. | `docs/extensions.md`, "Custom Tools" |
| `ctx.signal` is the abort signal of the active run. Esc aborts it. | `docs/extensions.md`, "ctx.signal" |
| No option keeps an injected message out of the session file. | `docs/extensions.md`, "before_agent_start" |
| `/export` and `/share` include extension messages. | `docs/sessions.md` |
