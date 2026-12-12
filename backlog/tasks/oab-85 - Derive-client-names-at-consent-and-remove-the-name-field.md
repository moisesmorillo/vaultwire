---
id: OAB-85
title: Derive client names at consent and remove the name field
status: Done
assignee:
  - '@claude'
created_date: '2026-12-12T17:56:15Z'
updated_date: '2026-12-12T20:47:40Z'
labels: []
dependencies: []
priority: medium
type: feature
ordinal: 127000
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
### Need

The consent page asks the owner for a client name in an empty field. An empty field stores "OAuth client". The client already sends client_name at registration, and the page shows it. The owner wants a consent page with only Approve and Deny, and specific names in /owner/clients, such as "Claude", "ChatGPT", "Claude Code · macOS" or "Obsidian · Mac".

### Contract

- Remove the client_name input from the consent page. The consent POST ignores any client_name form field.
- The Worker derives the stored name from three signals: the registered redirect_uri host, the registered client_name, and the platform of the owner's consent browser (Sec-CH-UA-Platform, else User-Agent).
- Brand detection uses a fixed list. A web brand matches by its exact redirect host (for example claude.ai -> Claude, chatgpt.com -> ChatGPT). A local client (loopback, localhost, or a custom scheme) matches by a normalized client_name pattern (for example Claude Code, Codex, Cursor, VS Code, Windsurf, Gemini CLI, MCP Inspector).
- Web connectors are account-wide and get no platform suffix. Local clients get " · <platform>" (macOS, iOS, iPadOS, Android, Windows, Linux, ChromeOS), and the suffix is left out when the platform is unknown.
- The Vaultwire plugin redirect gives "Obsidian · <client_name>".
- An unknown client keeps its sanitized client_name, with the platform suffix if it is local. With no usable name, the default is "OAuth client".
- Sanitize every name: remove control characters, collapse spaces, trim, and limit to 80 characters. HTML escaping stays at render time.
- Existing client names do not change. Rename in the console stays.
<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
- [x] #1 The consent page has no client name field and only Approve and Deny buttons, plus the existing scope checkboxes.
- [x] #2 Tests cover each listed brand, an unknown local client, an unknown web client, a missing client_name, the plugin redirect, and each platform signal, including an unknown platform.
- [x] #3 A client cannot get a web brand name through client_name alone. Web brands need the exact registered redirect host.
- [x] #4 Stored names have no control characters, are at most 80 characters, and render escaped in the consent page and the console.
- [x] #5 Spec section 9 and the owner console documentation describe the derived names.
<!-- AC:END -->

## Implementation Plan

<!-- SECTION:PLAN:BEGIN -->
1. Research: for each popular MCP client (Claude, ChatGPT, Claude Code, Codex, Cursor, VS Code, Windsurf, Gemini CLI, Zed, Goose, LM Studio, Raycast, Mistral Le Chat, Perplexity, MCP Inspector), find the DCR client_name and redirect_uri from public docs, source code or issues. Keep only entries with evidence. Record the sources in the task notes.
2. RED: unit tests for a pure deriveClientName(redirectUri, clientName, platformSignals) in the application layer, plus consent page and consent POST tests (no input, form client_name ignored, stored name).
3. GREEN: brand table as data, platform parser, sanitizer. The consent handler reads the registered client (redirect_uri, client_name) and the request headers and passes the derived name to beginClientConsent.
4. Spec section 9 and console docs.
5. Commit after OAB-84 in the same branch. One PR for both tasks.
<!-- SECTION:PLAN:END -->

## Implementation Notes

<!-- SECTION:NOTES:BEGIN -->
Implementation 2026-12-12:
- RED: apps/worker/test/application-client-names.test.ts failed to import the missing module; consent-page.test.ts failed (page still had client_name); test/f2/oauth.test.ts 'stores a derived client name and ignores a submitted client_name' failed with 'Named client' instead of 'Claude Code · macOS', and the escaped-facts test failed on name="client_name".
- GREEN: new pure apps/worker/src/application/client-names.ts (deriveClientName, parseClientPlatform, sanitizeClientName; brand tables as data). The consent POST in infrastructure/auth/oauth.ts reads the registered client via api.lookupClient (redirectUris, clientName) plus Sec-CH-UA-Platform and User-Agent, and passes the derived name to beginClientConsent. The form field is gone from transport/owner-pages/consent.ts; the POST ignores client_name.
- Rules: plugin DEVICE_CALLBACK_URI -> 'Obsidian · <device name>'. Web brand only when every registered redirect matches the same rule: Claude https://claude.ai|claude.com/api/mcp/auth_callback; ChatGPT https://chatgpt.com/connector_platform_oauth_redirect or /connector/oauth/ prefix; Microsoft Copilot Studio global.consent.azure-apim.net /redirect/ prefix. Local (loopback or custom scheme) -> brand by normalized client_name (Claude Code, Claude Desktop, Codex, Cursor incl. cursor://anysphere.cursor-mcp/, VS Code, Gemini CLI, Zed, goose, MCP Inspector, Cline, Continue, opencode, Windsurf) or own name, plus ' · <platform>'. A name equal to a web brand without its redirect, or no name, becomes 'OAuth client' (spoof guard). Names sanitized to <= 80 UTF-16 units, no control characters.
- CIMD: @cloudflare/workers-oauth-provider 1.2.4 supports CIMD (clientIdMetadataDocumentEnabled), but this Worker sets it to false (oauth.ts createAuthorizationServerOptions), so no CIMD path was built. If CIMD is enabled later, the brand table must gain exact client_id rules: Claude Code https://claude.ai/oauth/claude-code-client-metadata, ChatGPT https://chatgpt.com/oauth/client.json, Codex https://chatgpt.com/oauth/codex/client.json, goose https://goose-docs.ai/oauth/client-metadata.json.
- Redirect and client_name evidence came from the coordinator's public research of 2026-12-12; that brief named no other source URLs.
- Docs: docs/spec.md §9 consent paragraph and docs/api/worker.md Authorization.
- bun run docs:check and bun run check exit 0.

Redirect and client_name evidence (research 2026-12-12): Claude https://claude.com/docs/connectors/building/authentication.md and modelcontextprotocol/modelcontextprotocol#1674; ChatGPT https://developers.openai.com/plugins/build/auth.md and https://chatgpt.com/oauth/client.json; Claude Code https://claude.ai/oauth/claude-code-client-metadata and anthropics/claude-code#94630, #74768; Codex openai/codex codex-rs/rmcp-client/src/oauth_client_registration.rs; Cursor forum.cursor.com threads 158226 and 171867; VS Code microsoft/vscode src/vs/base/common/oauth.ts; Gemini CLI google-gemini/gemini-cli packages/core/src/mcp/oauth-provider.ts; Zed zed-industries/zed crates/context_server/src/oauth.rs; goose aaif-goose/goose crates/goose/src/oauth/mod.rs; MCP Inspector modelcontextprotocol/inspector core/auth/providers.ts; Cline cline/cline McpOAuthManager.ts; Continue continuedev/continue core/context/mcp/MCPOauth.ts; opencode anomalyco/opencode packages/core/src/mcp/oauth.ts; Copilot Studio learn.microsoft.com plugin-authentication-dynamic-client-registration. Windsurf name is unverified. Known limit: registration rejects custom schemes other than the Obsidian callback, so Cursor (which registers cursor://) cannot register today.

Branch review fixes 2026-12-12:
- M1: the Obsidian name needs every registered redirect to equal DEVICE_CALLBACK_URI; [obsidian callback, https://evil.test/cb] with 'MacBook Pro' stays 'MacBook Pro'.
- M2: the sanitizer applies NFKC and removes Cf, Co and Cn code points before collapsing whitespace. The spoof guard compares a skeleton (lowercased, Cyrillic and Greek look-alikes folded to Latin, letters and digits only) and rejects a name that equals or starts with 'claude' or 'chatgpt', or that mixes Latin with Cyrillic or Greek letters; a rejected name counts as no usable name ('OAuth client'). Pure non-Latin names such as 'Мой ноутбук' stay as written.
- m1: local brands and the OS suffix need every redirect to be loopback; a loopback plus remote mix is unknown web (sanitized name, no suffix).
- m2: the dead cursor:// redirect rule is gone (registration accepts only http(s) and the Obsidian callback); the Cursor name rule stays. Spec §9 drops the custom-scheme wording and says 'an exact redirect URI or a documented path prefix'.
- n2: the Windsurf rule is removed: no public evidence for its client_name. Windsurf names fall back to unknown local handling.
- n3: the Microsoft Copilot Studio rule is removed: the global.consent.azure-apim.net /redirect/ URI may be shared by all Power Platform connectors, so it does not identify Copilot Studio. Such clients keep their sanitized name.
- RED: 16 of 70 unit cases failed before the change; all 70 pass after it.

Re-review fixes 2026-12-12:
- skeleton folds I, 1 and | to l and 0 to o before lowercasing, so CIaude and C1aude are rejected. The mixed-script rule now rejects Latin plus any letter outside the Latin, Common or Inherited scripts (Unicode script property escapes), so Armenian 'Claսde' and Cherokee 'ᏟIaude' are rejected. RED: those 4 look-alike cases failed before the change (4 of 74); all 74 pass after it. Test strings use \uXXXX escapes for invisible and look-alike characters.
- Accepted trade-offs: removing Cf characters splits ZWJ emoji sequences and removes ZWJ/ZWNJ from Indic and Persian names. Some legitimate mixed-script names (for example 'μTorrent') become 'OAuth client'. The owner can rename a client in the console.

Production proof 2026-12-12 (worker 2.4.0): the owner re-registered the clients with Approve only. The consent page showed no name field, and the console showed the derived names.
<!-- SECTION:NOTES:END -->

## Final Summary

<!-- SECTION:FINAL_SUMMARY:BEGIN -->
The consent page no longer asks for a client name. The Worker derives the name from a fixed brand list, the registered redirect URIs and the platform signal, with an Obsidian device name for the plugin and a default for unknown clients. Web brands need the exact registered redirect, and a spoof guard (NFKC, control removal, look-alike folding, mixed-script rejection) keeps client_name from claiming a brand. Shipped in PR #213 (worker 2.3.1) and confirmed by the owner after re-registration on worker 2.4.0.
<!-- SECTION:FINAL_SUMMARY:END -->
