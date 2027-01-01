# Worker API

This guide describes the current Worker API and its repository configuration. The product contract lives in [`docs/spec.md`](../spec.md).

## Service entry points

The Worker exposes the versioned vault API under `/v1`, the MCP server at `/mcp`, OAuth discovery and consent routes, and the Access-protected owner console with its JSON API (see [Owner console](owner-console.md)). `apps/worker/src/index.ts` composes the routes. The protocol schemas in `packages/protocol` define request and response shapes.

Public routes need no authentication. They answer only on `SERVICE_ORIGIN` and only to `GET` and `HEAD`. Other methods continue through normal routing.

| Path | Response |
| --- | --- |
| `/` | Home page: `text/html` with the `serverInfo` title and description and icon links, for favicon services and `serverInfo.websiteUrl` (spec §8) |
| `/favicon.ico`, `/favicon.png`, `/favicon.svg` | Brand icons (spec §8) |
| `/open` | Obsidian bridge page for MCP note links |

`apps/worker/src/transport/home-page.ts` renders the home page. It uses `effectiveMcpBranding` from `apps/worker/src/transport/mcp.ts`, so the page and `serverInfo` always show the same text. The `http` to `https` redirect is a zone rule outside the Worker.

`/mcp` serves two MCP protocol eras (spec §8). A request without the per-request `_meta` envelope claim is 2025-era traffic (`initialize`, versions 2025-11-25, 2025-06-18, 2025-03-26, and older) and keeps its earlier behavior. A request with the claim is 2026-07-28 traffic: `apps/worker/src/transport/mcp-http.ts` routes it with the SDK `classifyInboundRequest` and serves it through the SDK `createMcpHandler` in `legacy: "reject"` mode. The Worker keeps its own gates, epoch rewrite, and response ownership for both eras. The 2026 path answers `server/discover`, refuses header mismatches with `400` and `-32020`, unsupported revisions with `400` and `-32022`, and unknown methods and `subscriptions/listen` with `404` and `-32601`.

The MCP transport writes one `console.info` line with `event` `mcp_initialize` for each authorized `initialize` request. It holds the negotiated and requested protocol versions and the sanitized `clientInfo.name` and `clientInfo.version` only (spec §8). Use it to see which protocol version a client negotiates. For each authorized 2026-07-28 `server/discover` request with a `200` answer, it writes one `mcp_discover` line with the same fields, read from the request `_meta` envelope.

The plugin uses `obsidian://vaultwire/callback` for device authorization. The Worker accepts that private redirect URI for public-client registration.

## Authorization

OAuth uses authorization code with PKCE and rotating refresh tokens. The supported scopes are `vault:read`, `vault:write`, and `vault:delete`. Read is mandatory at consent. Owners can clear either optional scope. Write does not grant delete. Device enrollment requests all three scopes.

The consent form has no client name field. At approval the Worker derives the stored client name from the registered redirect URIs, the registered `client_name`, and the consent browser's platform headers (spec §9). The owner console lists that name, and the owner can rename the client there. The same consent stores the client kind from the registered redirect URIs: `device` (only the plugin callback), `agent` (only loopback redirects), `app` (only remote `https:` redirects), or none for a mixed or unclassified registration. The clients screen at `/owner/clients` and its grant list show the kind, or `Unknown` when none is stored; a re-consent updates it (spec §9).

The Worker validates selected scopes against the authenticated stored consent request before it creates a durable grant. The durable registry remains the authority for current client grants and revocation.

## MCP Base tools

The MCP server exposes six native Base tools. Each tool uses the existing vault authority and returns the current `epoch`.

| Tool | Scope | Request | Result |
| --- | --- | --- | --- |
| `list_bases` | `vault:read` | `prefix?`, `include_large?` | Bounded Base metadata only |
| `read_base` | `vault:read` | `path`, `etag?`, `offset?`, `length?` | Raw text or a revision-pinned fragment |
| `create_base` | `vault:write` | `path`, `content`, `epoch`, `idempotency_key?` | New ETag from a create-only mutation |
| `update_base` | `vault:write` | `path`, `content`, `etag`, `idempotency_key?` | New ETag from exact-revision replacement |
| `delete_base` | `vault:delete` | `path`, `etag` | Exact-revision tombstone |
| `validate_base` | `vault:read` | `content` | Structural-only validity and bounded diagnostics |

Every path follows the canonical vault path schema and must end in `.base` as its final extension. Base manifest rows always use `large: false`, including blobs over 1,000,000 bytes, so plugin 1.0.3 can parse all manifest pages and keep excluding Bases. The suffix check is ASCII case-insensitive. Create, update, and validation accept at most 65,536 UTF-8 content bytes. Reads use the existing bounded UTF-16 fragment offsets and can read large Base blobs. Create and update first check write scope, revocation, and the current epoch. They then validate bounded Base structure before the existing conditional text mutation. Writes pass the exact input text without serializing parsed YAML, so comments, view data, unknown settings, and whitespace remain intact. Mutations require the current epoch or exact observed ETag. Create never replaces an existing path. Update and delete never replace a newer revision.

`validate_base` first checks read authority, current epoch, and revocation. It then checks cancellation before and after bounded parsing. The validator checks YAML structure only. It does not evaluate filters or formulas, return parsed data, read storage, or change file properties. Its parser bounds are 65,536 UTF-8 bytes, 16,384 tokens, parser stack 34, 32 indicators per line, depth 32, 16,384 syntax nodes, and 8 diagnostics of at most 256 characters. Validation uses the MCP read slot and request-envelope reservation, but no durable read admission. It retains those Worker reservations until response EOF or cancellation. `list_bases` and `read_base` transfer durable read ownership and cancel and join their source before admission completion. Base mutations keep response admissions through EOF or cancellation. Uncertain operation work retains its existing deadline.

Example requests:

```json
{"name":"list_bases","arguments":{"prefix":"Freelance/Career Ops/Opportunities/"}}
{"name":"read_base","arguments":{"path":"Freelance/Career Ops/Opportunities/pipeline.base"}}
{"name":"create_base","arguments":{"path":"Freelance/Career Ops/Opportunities/pipeline.base","content":"views:\n  - type: table\n    name: Pipeline\n","epoch":"0123456789abcdef0123456789abcdef"}}
{"name":"update_base","arguments":{"path":"Freelance/Career Ops/Opportunities/pipeline.base","content":"views: []\n","etag":"\"0123456789abcdef0123456789abcdef.1\""}}
{"name":"delete_base","arguments":{"path":"Freelance/Career Ops/Opportunities/pipeline.base","etag":"\"0123456789abcdef0123456789abcdef.2\""}}
{"name":"validate_base","arguments":{"content":"views:\n  - type: table\n"}}
```

MCP note mutation tools refuse `.base` paths with `invalid_request`; native Base tools use the same conditional mutation authority without that note-only guard. Plugin sync stores received bytes without structural Base validation. Formula and summary values remain YAML strings under official Bases syntax.

There is no `query_base` tool or query engine. Base validation proves bounded structural validity only. It does not prove Obsidian UI behavior.

## MCP attachment tools

An attachment is a file whose path is not Markdown, Canvas, or Base. The tools use the existing blob authority and return the current `epoch`. Inline transfers stay inside the MCP envelope. Larger files, up to 25,000,000 bytes, use signed one-use transfer URLs. Any client with `vault:read` can read any attachment. The vault has no per-folder access control.

| Tool | Scope | Request | Result |
| --- | --- | --- | --- |
| `list_attachments` | `vault:read` | `prefix?`, `glob?`, `include_url?` | Live attachment rows with `path`, `size`, `content_type`, `etag`, and `url` |
| `read_attachment` | `vault:read` | `path`, `etag?`, `include_url?`, `mode?` | The whole file as base64, at most 1,000,000 bytes. With `mode: "url"`: a one-use `download_url` and `expires_at`, at most 25,000,000 bytes |
| `upload_attachment` | `vault:write` | `path`, `epoch`, `content_base64`, `sha256?`, `idempotency_key?` | Create-only receipt with `etag`, `size`, and `hash` |
| `begin_attachment_upload` | `vault:write` | `path`, `epoch`, `sha256`, `size` | A one-use `upload_url`, `method: "PUT"`, the declaration `headers`, and `expires_at` |

The upload decodes strict base64, checks the optional SHA-256 digest, and then runs the same `executeBlobPut` path as `PUT /v1/files/*path`. Spec §8 lists the errors.

### Attachment transfer URLs

Two routes carry a capability token in the path instead of a bearer token:

| Method | Path | Effect |
| --- | --- | --- |
| `PUT` | `/v1/uploads/<token>` | Upload the granted bytes once. `Content-Length` must equal the granted size. `X-Content-SHA256` and `X-Content-Size` are optional and must equal the grant. Returns `201` with the receipt and `ETag` |
| `GET` | `/v1/downloads/<token>` | Download the granted revision once, with `Content-Length`, `ETag`, `Content-Type`, `Content-Disposition: attachment`, `Cache-Control: no-store, no-transform`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: default-src 'none'; sandbox` |

The token is 32 random bytes as 43 base64url characters. The Durable Object stores only its SHA-256 digest in `transfer_grants` (schema 14) with the issuing client, grant, and scopes. A grant lives 10 minutes. One client holds at most 16 open grants. The OAuth provider routes these two path prefixes to `createTransferHandler` (`apps/worker/src/transport/attachment-transfers.ts`) without token validation, and it removes the verified-context headers first. Every other `/v1` path still needs a bearer token. Each use checks revocation and scope again before storage. A malformed, unknown, expired, or other-kind token, and a used download token, return one `404 not_found`. A used upload token replays its receipt until it expires. Issue deletes expired rows. No other step prunes them. The upload takes `executeBlobPut` with the grant declaration, `If-None-Match: *` semantics, and an idempotency key from the token hash, so a retry after success replays the receipt. The download takes the REST read path and marks the grant used only after the ETag check passes. Spec §8 has the full rules.

## Production configuration

`apps/worker/wrangler.production.jsonc` sets the Worker name and `VAULT_OBJECT_NAME` to `vaultwire`. It binds the `Vault` Durable Object, OAuth KV, blob storage, and backup storage. Its released `vaultwire-transfer-v1` migration remains in the configuration history. This migration records the prior namespace transfer. The `vaultwire` object key selects a new, empty registry. Old revision history and export lists remain in the old object.

The cleanup of unused blobs uses two optional Worker vars (see [Blob garbage collection](blob-gc.md)). `BLOB_GC_SHARED_BUCKET_CONFIRMED` with the value `yes` lets a cleanup run at all, manual or automatic. `BLOB_GC_AUTOMATIC` with the value `on` is the switch of the automatic cleanup. `BLOB_GC_SHARED_BUCKET_CONFIRMED` is the statement of the owner that no other vault and no earlier `Vault` object has attachments in the blob bucket that must stay. The owner made that statement on 2027-01-01: the history of the object from before the rename is retired, and a cleanup of the configured object removes each bucket object that only that history uses.

Production sets both values in `vars` of `apps/worker/wrangler.production.jsonc`, and `tooling/test/deployment-config.test.ts` expects them. The development configuration sets none. The deploy alone activates the cleanup: a deploy replaces the variables of the Worker with those of the file. A value set only in the Cloudflare dashboard is lost at the next deploy. After the deploy, the first alarm plans the first run for the next 03:00 UTC. That run only reports. No automatic run removes an object until the owner confirms the stored report on the Storage screen of the console. Then a run removes at most 200 objects in one UTC day.

To stop the cleanup, remove both values from the file, change the test, and deploy. The next alarm ends an active run. A delete request that the service sent before, of at most 96 objects, still completes. A deploy without only the switch ends an automatic run at the next alarm, and the owner can still start a run. The rule for a fault is roll forward only. Before a deploy of an earlier Worker version, deploy without both values first: an earlier version does not know the safety rules of the cleanup.

Two optional Worker vars set the MCP `serverInfo` branding for a deployment: `MCP_SERVER_TITLE` (at most 100 UTF-16 code units) and `MCP_SERVER_DESCRIPTION` (at most 500 UTF-16 code units). The Worker counts the length after it trims the value. Production does not set them, so it uses the defaults "Vaultwire" and the default description in `docs/spec.md` §8. An empty, whitespace-only, or over-long value uses the default. `websiteUrl` and the icon URLs always come from `SERVICE_ORIGIN`. To change the icon, replace `apps/worker/src/transport/assets/vaultwire-icon.png` with a square 512x512 PNG, because the metadata advertises `512x512`. Also replace the SVG markup in `apps/worker/src/transport/brand-assets.ts`. Then increase `BRAND_ICON_VERSION` in that file, so clients that cache icons by URL fetch the new icon. In this repository, `docs/assets/vaultwire-icon.png` and `docs/assets/vaultwire-icon.svg` must match the bundled icons. A tooling test checks this. The Worker also serves `/favicon.ico` for clients that use the domain favicon. It is not in `serverInfo.icons`. After you replace the PNG, regenerate the ICO on macOS: copy the new PNG to `docs/assets/vaultwire-icon.png`, then run `bun run favicon:generate` in `apps/worker`. The script (`apps/worker/tooling/generate-favicon-ico.ts`) uses `sips` to make 16, 32 and 48 px PNG frames from `docs/assets/vaultwire-icon.png`, records the source SHA-256 in each frame, and writes `apps/worker/src/transport/assets/vaultwire-icon.ico`. `bun tooling/generate-favicon-ico.ts --check` compares a fresh generation with the checked-in file byte for byte. It is a manual macOS step: it needs `sips`, and `bun run check` does not run it. The tooling drift test fails when the ICO structure is wrong or when its recorded digest differs from the documented PNG.

The deployment workflow keeps its repository-owner actor checks, Worker preflight, deployment-token check, owner-subject check, and public resource-metadata check. It does not use a cutover-secret guard.

## Local checks

Run the Worker tests and package checks from the repository root:

```sh
bun run --filter '@vaultwire/worker' test
bun run --filter '@vaultwire/worker' typecheck
bun run docs:check
```

These commands use local and synthetic fixtures. They do not deploy the Worker or access a real vault.
