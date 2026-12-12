---
id: OAB-87
title: Serve /favicon.ico for clients that use the domain favicon
status: Done
assignee:
  - '@claude'
created_date: '2026-12-12T19:07:30Z'
updated_date: '2026-12-12T21:44:17Z'
labels: []
dependencies: []
priority: low
type: feature
ordinal: 129000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
### Need

ChatGPT showed a placeholder icon after the OAB-80 deploy, although initialize returned serverInfo.icons (it displayed serverInfo.version 1.0.0). Some clients use the domain favicon instead of protocol icons. /favicon.ico returns 404.

### Contract

- Serve a real ICO at the exact path /favicon.ico to anonymous GET and HEAD, with the same rules as /favicon.png: after the SERVICE_ORIGIN check, before OAuth, image/x-icon, content-length, nosniff, public max-age=86400, no cookies.
- Build the ICO from docs/assets/vaultwire-icon.png with no new dependency (for example sips resize to 16, 32 and 48 px PNG frames packed in an ICO container by a small checked-in tooling script). Commit the generated asset and record the command.
- Extend the drift guard so the ICO stays derived from the source PNG.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 GET and HEAD /favicon.ico return 200 image/x-icon with a valid ICO header and the expected frames; other methods and path variants stay closed.
- [x] #2 The drift or generation test fails if the ICO does not match the documented generation from the source PNG.
- [x] #3 After deploy, curl shows the ICO, and the task notes record whether ChatGPT then shows the icon.
<!-- AC:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implementation (2026-12-12):
- Generation command (macOS, from apps/worker): `bun run favicon:generate` = `bun tooling/generate-favicon-ico.ts`. It runs `sips -z <n> <n> ../../docs/assets/vaultwire-icon.png --out <tmp>/<n>.png` for n = 16, 32, 48, inserts a tEXt chunk "Source SHA-256" = sha256 of the source PNG before IEND in each frame, packs ICONDIR + 3 ICONDIRENTRY (planes 1, 32 bpp) + PNG payloads, and writes apps/worker/src/transport/assets/vaultwire-icon.ico (4232 bytes, sha256 39ae43941e1efe29b05d2a19c9dc28c5f5de283c3d4eae273b8bc765c22b2194). `bun tooling/generate-favicon-ico.ts --check` regenerates and compares bytes (exit 0 now).
- Determinism: two sips runs on this macOS gave identical frames, so generation is byte-stable here. Another macOS version may resample differently, so the cross-platform drift test (tooling/test/brand-assets-drift.test.ts) does not compare bytes. It checks the ICONDIR/ICONDIRENTRY fields, contiguous offsets, 16/32/48 frames, each payload a CRC-valid PNG whose IHDR matches the entry and ends with IEND, and the recorded source digest equal to sha256(docs/assets/vaultwire-icon.png). A changed source PNG without regeneration fails the test.
- Worker: /favicon.ico in brand-assets.ts with image/x-icon, content-length, nosniff, public max-age=86400, no cookie; same exact-path, GET/HEAD-only routing after the SERVICE_ORIGIN check and before OAuth. Not added to serverInfo.icons. Data rule glob "**/*.ico" in wrangler.jsonc, wrangler.f2.jsonc, wrangler.production.jsonc; `*.ico` module declaration in assets.d.ts.
- Tests: f2/brand-assets.test.ts GET/HEAD 200 with headers and frames, ?v=1, POST/PUT/DELETE/PATCH 404 text/plain, /favicon.ICO and /favicon.ico/ 404 text/plain, other origin 404; /favicon.ico removed from the not-served list.
- Docs: spec §8 branding paragraph and docs/api/worker.md (regenerate with the script after replacing the PNG).

RED evidence: drift test failed with ENOENT for vaultwire-icon.ico; f2 brand-assets "serves the ICO icon ..." failed (404) before the route.
Validation: bun run docs:check exit 0; bun run check exit 0 (tooling 112, protocol 349, plugin 951, worker 1025 + 139 + 212); apps/worker bun run preflight exit 0; wrangler dry-run bundles the .ico.
AC #3 (post-deploy curl and whether ChatGPT shows the icon) is open: no deploy in this session.

Review fixes (2026-12-12):
- Drift test asserts IHDR bit depth 8 and color type 6 (RGBA) in each frame, matching the declared 32 bpp.
- f2 brand-assets test compares the served /favicon.ico body byte for byte with the bundled vaultwire-icon.ico.
- docs/api/worker.md says the byte-level --check is a manual macOS step that bun run check does not run.
- Validation: bun run docs:check exit 0; bun run check exit 0 (tooling 112, protocol 349, plugin 951, worker 1030 + 139 + 212); apps/worker bun run preflight exit 0.

Production result 2026-12-12 (worker 2.4.0): GET /favicon.ico returns 200 image/x-icon, 4232 bytes, equal to the repo file. After reconnecting, ChatGPT still shows its generic placeholder icon, category Other and website Not available. Research: OpenAI documents only the app Manage menu logo control (when available) and dashboard submission metadata (logo, category, website) as icon sources. A developer-mode refresh pulls only tools, descriptions and server instructions. No source shows that ChatGPT reads serverInfo.icons, websiteUrl or the domain favicon. Category is not an MCP field (not in Implementation or registry server.json). AC #3 stays open until the follow-up task records the Claude result.

AC 3 result 2026-12-12 (worker 2.5.0): mcp_initialize logs show ChatGPT (clientInfo openai-mcp 1.0.0) negotiates 2025-11-25, so it receives serverInfo.icons, and /favicon.ico serves the ICO. ChatGPT still shows its placeholder icon. This is a ChatGPT limitation for developer-mode apps. OpenAI documents only the app Manage menu logo control and dashboard submission metadata.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
The Worker serves /favicon.ico (16, 32 and 48 px PNG frames generated from the brand PNG) for GET and HEAD, with a drift test against docs/assets. Shipped in PR #215 (worker 2.4.0). ChatGPT negotiates 2025-11-25 and receives serverInfo.icons, but still shows a placeholder icon for developer-mode apps. That is a client limitation, not a server defect.
<!-- SECTION:FINAL_SUMMARY:END -->
