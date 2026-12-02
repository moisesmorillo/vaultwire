# Native Obsidian links: OAB-68 implementation plan

**Goal:** Let an agent return a link to a note without a web bridge or a vault name.

**Baseline:** The owner confirmed the briefing link on Mac and iPhone. This observation does not establish support for every filename or chat renderer.

**Scope:** This plan records the earlier native-only design. For current behavior, see the [HTTPS note bridge](../../spec.md#43-https-note-bridge) and [MCP server](../../spec.md#8-mcp-server) sections of the specification. Use TypeScript, the existing Zod contracts, and the existing Worker tests for the work in this plan.

## Owner decisions

- Use only the validated native form `obsidian://open?file=` with a vault-relative path. Do not add a vault name, HTTPS route, deployment, plugin change, or dependency.
- Include links by default for eligible `read_note`, `list_notes`, and `search_notes` results. Callers can set `include_obsidian_uri: false` to retain exact legacy results. Setting it to `true` also includes links.
- Keep strict mutation receipts unchanged. After a successful create, update, or append, an agent can format the known input path. Do not link failed writes or deleted notes.
- Use the exact validated URI prefix `obsidian://open?file=`. Do not use `path` as the query key.
- Omit links for literal `#` until device evidence confirms exact file selection. Return the original path without a link.
- Omit links for lone UTF-16 surrogates. Preserve the original path and canonical path schema. Never replace invalid characters.

## Implementation and checks

- [x] Start with failing tests in `packages/protocol/test/mcp.test.ts`. Cover nested paths, NFC, spaces, percent signs, plus signs, and invalid paths.
- [x] Add a pure formatter beside `packages/protocol/src/codecs/path.ts`. Validate the canonical path first. Use the exact `file` query key. Encode once with `encodeURIComponent`. Keep the extension. Never decode an input path as a URI. Omit links when URI encoding rejects a lone surrogate.
- [x] Add a link to successful live blob fragments. Keep legacy ETag results for stale tombstones, but do not attach a URI.
- [x] Extend only note tool contracts in `packages/protocol/src/schemas/mcp.ts`. Keep shared HTTP search and Base schemas unchanged.
- [x] Add read, search, and list cases in `apps/worker/test/f2/mcp-reads.test.ts`. Test default links, explicit true, explicit false compatibility, denied access, unchanged ETags, and list byte-limit failures.
- [x] Add links only to authorized successful results in `apps/worker/src/application/mcp-notes.ts`. Do not read storage to create a link.
- [x] Count the serialized result with links before response admission. For lists, preserve the 256-entry and 65,536-byte limits. Return the existing size error instead of truncating. Callers can retry with `include_obsidian_uri: false` when links exceed the budget.
- [x] Update MCP tool descriptions and `docs/spec.md`. Show a clickable native link and a copyable URI. State that links refer to paths, not revisions, and can break after a rename. Document default links and the explicit false compatibility option.
- [x] Run focused tests, `bun run docs:check`, and `bun run check`. Do not use personal vault data for automated tests.
- [ ] Parent review remains pending before publication.
