# @vaultwire/memory-core

Host-neutral core of the Vaultwire memory adapter. The Claude Code, Codex and Pi packages
import it through the `@vaultwire/memory-core` export only.

The core gives:

- `automaticRecall` and `deliberateRecall` for recall before a user turn and from the memory tool.
- `workRecall` for the recall after a failed shell command. See "Recall after a failed command".
- `proposeCandidate` and `observeTest` for the local staging-only tool `memory_propose`. A host
  passes the raw fields of its post-tool event (`command`, `outcome`, `background`,
  `interrupted`). `classifyTestRun` refuses a background or interrupted run, and a command whose
  exit status can differ from the status of the command that the model ran: a pipe, `;`,
  `||`, `&`, a line break, `!`, command or process substitution and `$'…'`. A pipeline counts
  only after `set -o pipefail &&`, `set -euo pipefail &&` or `set -o errexit -o pipefail &&`,
  with `tail`, `tee` or `cat` after the runner. The command must also start with a known test
  runner (`not_a_test_runner` otherwise), after assignments, one `cd <dir> &&` and `env` with
  assignments. A runner path counts only in a `node_modules/.bin` folder. Runner arguments
  may not hold shell text. See `TEST_RUNNERS` in `src/commands.ts`.
  `proposeCandidate` also refuses what no later session needs: `one_request_only`,
  `request_is_no_evidence` and `already_in_memory`. See `src/proposal-noise.ts`. A refusal can have
  a `message` for the model. It never holds text of the candidate.
- `sessionWrittenAt` gives the last write time of a session state, so a host can reject a
  state file from an earlier process with the same PID.
  `observeTest` returns the reason of a skip.
- `enrollCommand` and `flushCommand` for the commands that a host shows to the user. Without an
  argument they name the program on `PATH`. With the absolute path of a host program bundle,
  they give `node "<path>" enroll` and `node "<path>" flush`. In the bundles of a published
  package, the build sets `VAULTWIRE_MEMORY_PACKAGE`, and both give `npx` with the exact version.
- `prepareSession` at session start. It refreshes the token and runs the handshake, so the first
  automatic recall sends one request only. It starts no turn and writes nothing in a checkout
  without enrollment.
- `flushStaged` to send the staged entries. One process at a time sends the entries of a session
  key.
- `handOffStaged` for the turn end. It gives the staged entries to a background process and
  returns at once. `startRetryProcess`, `hasStrandedEntries` and `runRetryProcess` are the parts of
  that detached process. It gets only a kind and a session key, writes no output and ends by
  itself within 30 seconds.
- `takeSendReport` for the next prompt. It returns the final counts of those sends as one user
  line, one time, and it names the entries that still wait. The background process stores the
  counts with `recordRetryReport`.
- `residentRuntime`, `createTokenKeeper`, `serveHostEvents`, `checkResident` and `exitWithHost` for
  a process that lives as long as its host session. See "Resident process".
- `enroll`, `disconnect` and the `vaultwire-memory` program (`enroll`, `status`, `disconnect`, `flush`).
  `flush` skips each session whose core state changed in the last 5 minutes, because a live
  host session can still own it, and prints the count. `flush --all` sends every session.
  `enroll` asks for the service address one time on each computer and stores it. Without a
  terminal, it prints the complete command with `--origin` and ends with exit code 1.
- `settlePendingFlush` and `settlePendingRefresh` for the hook exit contract below.
  `settlePendingFlush` also waits for the local state writes of an automatic recall.
- `hostSessionOf` for a process that shares the session key with the hooks but never sees the
  host session ID, for example a plugin MCP server. That process sets `attach` in its session
  context, so it never resets a newer session and gets `SessionNotFoundError` instead.
- `enrollCommand` in the recall turn, so the enroll notice names the command of the host package.

## Recall after a failed command

A host passes each failed shell command and its output to `workRecall`. The function takes at most
8 terms out of the output. When one of them is new in the session, it makes one recall and returns
the matching memory.

**What leaves the machine.** Only the terms that one of these rules allows. All other text stays
local.

1. A failure name that is public: a system error such as `ENOENT`, an `SQLITE_*` code of the SQLite
   manual, the code after `SQLSTATE`, or a compiler or lint code with a known prefix such as
   `TS2345`. An `ERR_*` code and a class name that ends in `Error` or `Exception` are public only
   when the list in `src/failure-names.ts` holds them. Another one needs a tracked source file that
   holds it as a whole word.
2. The path of a file that Git tracks in the checkout.
3. The name of a failed test, when the command is a known test runner and a tracked test file holds
   the name as text. A test file is a source file with `test` or `spec` in its path, or Rust source. A name with
   data of the run is not in a file, so it stays local.

The terms go to the Worker as the recall query, and the Worker gives them to Workers AI for the
search by meaning. The core never sends the output, the command or the exit code. To stop this flow,
turn off memory for the repository with the `disconnect` command.

**Secrets.** Before these rules, the core checks the text that it reads for secrets and credentials.
One hit sends nothing. Then each name with a secret word as one part, such as `DB_PASSWORD`,
`--password` or `authToken`, hides the rest of its line. A value on the next line also goes away.

**The check of Git.** It runs `git ls-files` and `git grep` at the same time, at most 500 ms, and only
after a failure. When Git fails or is late, nothing leaves the machine. The search reads only source
files by their extension, so a tracked `json`, `csv`, `sql` or `md` file makes no name public. A name
that a program makes at run time, for example `JaneDoeError`, stays local. The exception class of a
library that no source file names also stays local.
The search of names reads each source file. In a checkout of 20,000 files it takes about 0.4 seconds,
so a larger one can pass the limit and send nothing.

**What stays on the machine.** `state/work/<session key>.json` holds hashes of the covered terms, at
most 256, and the snippet count of the turn. It holds no output text. A file that did not change for
30 days goes away.

**When nothing enters.** A snippet must hold a new term of the failure as a whole word. It must also
hold one specific name, or a path together with a name of the same failure. Common names such as
`ENOENT`, `TypeError` or `TS2345` alone are never enough, and a path alone is not enough. When the
terms of a failure cannot meet this rule, the core makes no request. The recall waits at most
1,000 ms and adds at most three snippets to a turn. A late answer counts as no answer, so a later failure can ask again.

**The allowance.** A turn has two recalls after a failed command, apart from the two recalls of the
`memory_recall` tool. This needs a Worker that names `work-recall` in the `Vaultwire-Memory-Features`
header of a recall reply. With an older Worker, or before the first recall reply of the process, such
a recall uses one of the two tool recalls.

## Resident process

The plugin MCP server of Claude Code and Codex, and the Pi extension, live as long as their host
session. They do the work that the user would wait for.

- **Open connection.** The handshake and the recall use one kept connection. An idle connection
  closes after 5 minutes. When the server closed a reused connection, the core sends the request
  one more time on a new one. The service can count such a recall twice. Then the session has one
  recall less, or the prompt gets no memory. The token and capture requests always use a new connection and one
  send. Each host opens the connection before the first prompt, and a prompt that comes while it
  opens uses it. With `NODE_USE_ENV_PROXY`, the core uses the global `fetch` and keeps no connection.
- **Token refresh ahead.** A token lives one hour. The process refreshes it 10 minutes before it
  expires, so no prompt waits for a refresh. It uses the same lock file as every other refresh,
  and it reads the stored token again under that lock. So two processes never spend one refresh
  token twice.
- **Idle limit.** The refresh stops 2 hours after the last host event. That time covers a meal or a
  meeting. An abandoned session makes at most three successful refreshes and then stops.
- **Failed refresh.** The process tries again after 4 minutes while the token is still good. After
  the expiry it tries again at each check, every 30 seconds, within the idle limit. When the
  service refuses a refresh (`invalid_grant`), the process asks again after 10 minutes. The user sees
  no second line. A grant that the owner revoked, and a client that the service does not know
  (`invalid_client`), get no more requests.
- **Wake from sleep.** The process finds a sleep within 30 seconds after the wake. It closes the
  old connection and refreshes an expired token. A session past the idle limit gets one such
  refresh. It has 3 minutes to succeed, and the next one needs a host event. A prompt that comes before that refresh does the refresh and the
  recall in its own 1,500 ms, so it can miss its recall.
- **Host events.** The plugin hooks call the hidden MCP tool `host_event`. The events come through
  the standard input of the server. The process opens no socket and no port. `tools/list` does not
  show the tool, and both hosts refuse a model call to it. The server also refuses a call that has
  the metadata of a model call.
- **Turn numbers.** The service refuses a turn number that is lower than the last one of the
  session. `<state>/turns` keeps the last number of each host session for 30 days, so a session that
  the user resumes in a new process still gets memory.
- **Notices.** When memory stops in a session, the user sees one short line, one time for each
  reason. Empty marker files in `<state>/notices` record the lines for 30 days. The reasons are:
  - The service refused a recall at one of its limits.
  - The owner revoked the grant, or the service refused its refresh.
  - The session moved to another repository or to a new enrollment.
  - The `origin` remote changed after the enrollment.
  - The memory server does not answer, or a first prompt came before it was ready.

A service that does not answer gives no line, because the next prompt can work again.

For a measurement, `VAULTWIRE_MEMORY_TIMINGS` names an absolute file. The process then adds one
JSON line for each request: wall time, route path, connection state, the connect, send and wait
times, and the status. It holds no query, token or note text. Normal use does not set it.

## Hook exit contract

A host starts a new process for each hook event. The process must give its result to the host
quickly, but it must not lose a token that the server rotated. Each hook wrapper does these
steps in this order:

1. Await the core result, for example `await automaticRecall(...)` or `await flushStaged(...)`.
   The core keeps its own time budget, 1,500 ms each for recall, session preparation and the flush.
   Step 3 can add time: an open token refresh holds the process until its settle limit.
2. Write the result to the host, for example the hook JSON on standard output.
3. Await `settlePendingFlush(10_000)`, then `settlePendingRefresh(10_000)`. Work can outlive
   the call that started it, because the call returns at its deadline:
   - A flush stops each lock wait at its deadline, but a local write that already started can
     still finish.
   - A token refresh finishes under its lock and stores the new tokens.

   Each wait ends when no work is left, or after 10 seconds.
4. End the process. The wrapper can call `process.exit` here, or let the process end by itself.

The core never calls `process.exit`. A wrapper that ends the process before step 3 can lose a
rotated refresh token, and the repository then needs a new `enroll`. It can also stop a local
write of the flush. The staging store then keeps the entry, and the next flush sends it again
with the same key.

The `vaultwire-memory` program follows the same contract: `main` does step 3 before it returns
the exit code.

## File secret store for tests and harnesses

The adapter keeps grant tokens in the macOS login keychain, in the Linux Secret Service, or in a
`0600` file when Linux has no Secret Service. Tests and the memory measurement harness
(`docs/memory-measurement.md`) must not write to the keychain of the person who runs them. For
them, `VAULTWIRE_MEMORY_SECRET_STORE=file` selects the file store on every platform:

- It works only when `VAULTWIRE_MEMORY_HOME` is also set. The secret files go to
  `$VAULTWIRE_MEMORY_HOME/state/secrets`, with mode `0600` in a `0700` folder.
- The adapter refuses the store when a folder from `VAULTWIRE_MEMORY_HOME` down to the secret
  folder is a symbolic link, is not a folder, belongs to another user, or is writable by the
  group or other users.
- Any other value, or the option without `VAULTWIRE_MEMORY_HOME`, stops the adapter with an
  error. It never falls back to another store.

This is a test and harness option, not a user option. Users keep the default store of their
platform.

## Test export

`@vaultwire/memory-core/testing` gives the fake memory service, `testRuntime`,
`enrolledService` and the repository helpers to the tests of host packages. It imports `vitest`
and starts loopback servers, so production source never imports it. Like the main export, it is
TypeScript source: a consumer test config resolves the `@memory-core/*` alias with
`readViteAliases`, as Worker tests do for `@protocol/*`.

## Program in a checkout

`src/bin.ts` runs with Bun, which resolves the workspace aliases. Host packages bundle the same
`main` entry for Node with `bun build --target=node`.
