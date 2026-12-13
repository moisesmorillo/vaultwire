# @vaultwire/memory-core

Host-neutral core of the Vaultwire memory adapter. The Claude Code, Codex and Pi packages
import it through the `@vaultwire/memory-core` export only.

The core gives:

- `automaticRecall` and `deliberateRecall` for recall before a user turn and from the memory tool.
- `proposeCandidate` and `observeTest` for the local staging-only tool `memory_propose`.
- `flushStaged` for the turn-end flush.
- `enroll`, `disconnect` and the `vaultwire-memory` program (`enroll`, `status`, `disconnect`, `flush`).
- `settlePendingRefresh` for the hook exit contract below.

## Hook exit contract

A host starts a new process for each hook event. The process must give its result to the host
quickly, but it must not lose a token that the server rotated. Each hook wrapper does these
steps in this order:

1. Await the core result, for example `await automaticRecall(...)` or `await flushStaged(...)`.
   The core keeps its own time budget, 700 ms for recall and 1,500 ms for the flush.
2. Write the result to the host, for example the hook JSON on standard output.
3. Await `settlePendingRefresh(10_000)`. A token refresh can outlive the call that started it,
   because the call stops waiting at its deadline. The refresh then finishes under its lock
   and stores the new tokens. This step ends when no refresh is left, or after 10 seconds.
4. End the process. The wrapper can call `process.exit` here, or let the process end by itself.

The core never calls `process.exit`. A wrapper that ends the process before step 3 can lose a
rotated refresh token, and the repository then needs a new `enroll`.

The `vaultwire-memory` program follows the same contract: `main` waits for
`settlePendingRefresh(10_000)` before it returns the exit code.

## Program in a checkout

`src/bin.ts` runs with Bun, which resolves the workspace aliases. Host packages bundle the same
`main` entry for Node with `bun build --target=node`.
