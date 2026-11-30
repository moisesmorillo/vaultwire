# HTTPS note bridge — OAB-69

**Goal:** Open an existing local note from ChatGPT web or Mac through a public page on the existing Worker. Example: `https://vaultwire.mmorillo.dev/open#file=Bridge%20Test.md`.

## Owner decisions

Keep the native MCP result unchanged. Add no `web_url` until the owner proves the HTTPS handoff on both clients. Do not add another service, dependency, or storage binding. Do not read the personal vault. Deployment and device tests are separate from the offline implementation.

## Implementation

- [x] Start with failing tests for the actual public Worker route and browser behavior. Serve identical static content for GET `/open` and headers only for HEAD. Keep OAuth, protected routes, and all other methods unchanged.
- [x] Parse exactly one `file` fragment parameter on the client. Reject unknown keys, duplicate keys, malformed escapes, invalid paths, and ambiguous targets. Decode once. Construct only the native `obsidian://open?file=` action. Use the existing canonical path and URI contracts. Pin nested paths, Unicode, spaces, and literal percent signs with tests.
- [x] Try automatic handoff once after page load. Keep a user-gesture open link and a copyable URI available. Explain how to retry after sync. Do not claim that the note opened. Handle missing clipboard support and blocked navigation.
- [x] Prevent third-party requests, unsafe DOM insertion, indexing, framing, and referrer disclosure. Use a strict CSP compatible with the actual script. The page needs no vault authorization, note contents, storage requests, or path logging. Test that invalid input produces no active target or automatic handoff.
- [x] Document the route in `docs/spec.md`. Run focused tests, `bun run docs:check`, and `bun run check`.
- [ ] Parent review and device validation remain pending. Use the same synthetic note on web and Mac after deployment. Record automatic versus manual handoff separately. Do not claim device success from unit tests.
