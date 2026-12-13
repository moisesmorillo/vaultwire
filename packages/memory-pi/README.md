# @vaultwire/memory-pi

Pi package of Vaultwire memory. One extension connects Pi to the shared memory core,
`@vaultwire/memory-core`, through its public export only.

## Install from a built checkout

The package is private. Install it only from a built checkout of this repository:

```sh
bun install
bun run --filter @vaultwire/memory-pi build
pi install ./packages/memory-pi
```

The build writes one Node bundle, `dist/extension.js`, which the `pi.extensions` manifest names.
The bundle includes the core, the protocol and Zod, and imports only Node built-ins. The
build then runs `bundle-test`, which checks the imports and loads the bundle in Node.

Then run `vaultwire-memory enroll` once in each repository. In a repository without enrollment,
the first prompt of a session shows one notice to the user. The extension never opens a browser.

## What the extension does

| Pi event or tool | Action |
|---|---|
| `before_agent_start`, `messageType: "user"` | Automatic recall within 700 ms. A match becomes one hidden message for the model. A notice goes to the user only. |
| `agent_settled` | Flush of staged candidates within 1,500 ms, also after an abort. The user sees only acknowledged results and the pending counts. |
| `tool_result`, tool `bash` | Records the command and its outcome (`isError` gives `fail`). Never records output and never changes the result. |
| `session_shutdown` | Sends nothing. Waits up to 10 seconds for pending flush writes, then up to 10 seconds for a token refresh. |
| Tool `memory_propose` | Stages one candidate on this machine. |
| Tool `memory_recall` | Deliberate recall, two calls in each turn. The token never reaches the model. |

The skill `memory-recall` tells the model when to call the two tools.

## Session identity

The local session key is `pi-` plus 32 hex digits of the SHA-256 of the Pi session ID, so any
`--session-id` value stays inside the sessions folder. The server receives the Pi session ID when
it is 8 to 128 URL-safe characters, else the local key. A new, resumed or forked session starts
a new key. Staged entries of an earlier session stay in the store until `vaultwire-memory flush`
sends them.

## In-process exit contract

Pi runs the extension in its own long-lived process. The extension never calls `process.exit`.
Work that outlives its call, such as a token refresh, finishes in the background. The
`session_shutdown` handler does step 3 of the core hook exit contract before Pi exits.

## Pi 1.8.0 probe (2026-12-13)

A probe extension ran with `pi --print --no-session --no-extensions --no-skills`, two prompts and
three model calls.

| Fact | Result |
|---|---|
| Session ID | A UUID, also with `--no-session`. |
| `before_agent_start` | Fields `messageType`, `prompt`, `images`, `systemPrompt`, `systemPromptOptions`. A returned hidden message reached the model. |
| `tool_result` for `bash` | `input.command` is the command. `isError` is `false` for exit 0 and `true` for exit 3. `details` is absent. |
| `agent_settled` | Pi awaits the handler. The next `before_agent_start` started after it ended. |
| `session_shutdown` | Pi awaits the handler (`reason: "quit"`) before it exits. |
| `ctx.ui.notify` | Does not throw in print mode, where `ctx.hasUI` is `false`. |
