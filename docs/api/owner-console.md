# Owner console

The owner console is a browser application at `/owner`, behind Cloudflare Access. The Worker serves one document and two files. The application reads and changes all data through the JSON API `/owner/api/v1`. The Zod schemas in `packages/protocol/src/schemas/owner-api.ts` define every body of that API.

## Application

The source is in `apps/console`: a Preact application in TypeScript. `bun run build` in that workspace writes `dist/console.js.txt` and `dist/console.css.txt`. Git ignores both files. The Worker embeds them as text modules.

- A new checkout gets the files from `bun run build` at the repository root. `wrangler dev` and `wrangler deploy` build them before each bundle, because each `wrangler*.jsonc` has a `build` command. The Worker tests build them in the Vitest global setup.
- The application adds no Cloudflare resource, no third-party origin and no web font.

The Worker serves the same document at each page URL, so a reload or a shared link opens the same screen:

| Page URL | Screen |
| --- | --- |
| `/owner` | Overview |
| `/owner/clients` | Connected clients |
| `/owner/clients/{clientId}/grants` | Clients, with the grants of one client |
| `/owner/exports` | Backups |
| `/owner/blob-gc` | Storage |
| `/owner/measurements` | Measurements. See [Service measurements API](measurements.md) for the JSON answer of this URL |
| `/owner/appearance` | Theme, language and device view |
| `/owner/memory`, `/owner/memory/records`, `/owner/memory/import` | Memory. These URLs give `404` when `MEMORY_ENABLED` is not `true` |

- Each page URL needs a verified Access owner (`401`) and the service origin (`404`).
- The document holds no data, no inline script and no inline style. Its `Content-Security-Policy` is `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. It has `Cache-Control: no-store, no-transform`, so an edge feature cannot add a script that the policy then refuses.
- The script and the stylesheet are at `/owner/assets/console.<digest>.js` and `.css`. The digest is of the file content. They have `Cache-Control: private, max-age=31536000, immutable`. Another digest gives `404`.
- The Worker reads the cookies `vw-theme` and `vw-locale` and writes the theme and the language into the document, so the first paint is correct. Without a language cookie it uses `Accept-Language`. It ignores a value that is not a registered theme or language.
- The application writes each stored or server string as a text node. It never uses `innerHTML`.
- The application reads each list again at an interval and after each change. It stops while the tab is hidden. After a failed read it waits longer, up to 8 intervals. A read that has no answer after 20 seconds ends as a failure.
- The application checks each answer with the schema of its route. An answer that does not match is a failure, not data. The application then says that the console and the server have different versions, and it offers a page reload. It says the same for an error code that the contract does not have.
- A field that the schema does not know is the one exception: the application drops it and reads the answer. A newer Worker can add a field, and a console that loaded before that release does not use the field. Each field that the schema knows keeps its strict check.
- The first read of the session facts has the same 20-second limit and the same longer waits after a failure.
- Each screen has its own document title: the screen name, then the product name.

### Changes in the application

- A confirmation keeps the facts that the owner read when it opened: the owner revision, the record revisions or the import binding, and the identity of the target. For a client that is its ID, its name and its generation. For a memory action that is the IDs, the names and the state of the grant, the alias or the project. The application sends the reviewed revision or generation, never a newer one. When a later read shows different facts, or the server answers `412` or says that the target left, the confirmation ends and the owner must decide again on the current data. A rename of a client does not move the owner revision, so the revision alone is not enough.
- The application sends a change one time. It never sends a change again by itself.
- After a change request left the browser, only a refusal of this contract that the Worker gives before the effect proves that nothing changed. Those are the `4xx` refusals except a refused CSRF state, and the `5xx` codes `oauth_cleanup_unavailable` and `import_capacity`. The protocol package names the two codes in `OWNER_API_REFUSALS_BEFORE_EFFECT_5XX`.
- Each other end of a sent change is an unknown result: no answer, the 30-second limit of the change request, an answer that is not of this contract, each other `5xx` answer (also `503 unavailable` and the `blob_gc_unavailable` body), and a refused CSRF state (`csrf_rejected`, `form_used`, `import_form_used`). The application says that the change is possibly complete, reads the data again, and lets no other change of that data start before a read that started after the change gives data.
- A refused state is unknown because a browser can send a request a second time after its connection dropped. The first request then ran and consumed the state, and the second one gets the refusal.
- For the same reason, `412 records_changed` of a record deletion and `412 import_changed` of an import publication prove only that this request changed nothing. An earlier copy of the request possibly ran, and the second copy then finds that the selection is gone. So their texts do not say that nothing was deleted or published, and the application reads the list again.
- While a change of one client runs, or its result is unknown, the details of each other client say which client has that change. `412 client_changed` and `404 client_not_found` end the confirmation or the rename form, and the application reads the client again at once.
- The state of a change lives above the screens. When the owner leaves a screen and returns, the screen still shows a change that runs, and it keeps the guard of an unknown result.
- A change request that did not leave the browser changed nothing, and the application says that. That includes a state request that has no answer after 10 seconds.
- Two tabs of one browser share the CSRF state. The application sends the state request and the change of one tab as one unit under a Web Lock named `vaultwire-owner-change`, so one tab does not replace the state of the other between the two requests. After 2 seconds of wait for another tab, the application says that the change waits. After 15 seconds it stops the wait, sends nothing and says that nothing changed. When the browser refuses the lock, the application also sends nothing and says so. A browser without Web Locks sends the change without the lock. A state that another tab replaced then gives an unknown result.

## API rules

Every route is under `/owner/api/v1` and answers JSON with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. The memory routes that give stored text or vault paths answer with `Cache-Control: no-store, no-transform`.

- Every route needs a verified Access owner (`401 unauthorized`) and the service origin (`404 not_found`).
- A read is a `GET`. It never writes CSRF state and sets no cookie.
- A change is a `POST` with a JSON object body. It needs the service origin in the `Origin` header (`403 forbidden`). The Worker checks the origin before the owner.
- A change also needs one CSRF state in the `x-vaultwire-csrf` header. The application gets it from `POST /csrf` immediately before each change. The state is bound to the owner and to the `__Host-oab-owner` browser cookie, lives 10 minutes and serves one change. So a page that stayed open for hours and a second tab can both act.
- A change without a JSON object body, without the header or without the cookie gets `400 invalid_form`. The record routes are the exception: see [Owner memory administration](owner-memory.md).
- A body with one member name two times, at any depth, is not a valid body (`400 invalid_form`). JSON parsers keep the last value, so a proxy and the Worker could read two different requests.
- A route without input (`POST /exports`, `POST /blob-gc`) needs the empty object `{}`. An object with a member gets `400 invalid_form`.
- `revoke` and `remove` need the body `{ "generation" }`: the generation of the client that the owner read, a whole number from 0. An absent or malformed generation, or another member, gets `400 invalid_form`. The Worker makes the change only while the client has that generation, and it checks that in the transaction of the change. Another generation gets `412 client_changed` and changes nothing.
- A used, unknown or expired state gets `403 csrf_rejected`, and that request changes nothing. The refusal does not prove that no earlier copy of the request ran: the Worker consumes the state before the change runs. So the application does not send the change again. It treats the refusal as an unknown result. The same is true for `form_used` and `import_form_used`.
- A `5xx` answer of a change does not say if the change ran, except `503 oauth_cleanup_unavailable` and `507 import_capacity`, which the Worker gives before the effect. A new `5xx` code that comes after an effect must not join that list.
- A read with a `cursor` that is not a page cursor of this API, or with an unknown query name, gets `400 invalid_form`.
- An error body is `{ "code", "message" }`. `import_capacity` adds `limit`. An unknown route gets `404 not_found` in JSON.

## Routes

| Route | Result |
| --- | --- |
| `GET /session` | The service host, the Worker version and `memory_enabled` |
| `POST /csrf` | One new CSRF state. It also sets the browser cookie when the browser has none |
| `GET /clients?cursor=` | One page of clients with their kind and grant counts |
| `GET /clients/{clientId}/grants?cursor=` | `200` with `client` and one page of its grants. For a client ID that the registry does not list, `client` is `null` and `grants` holds the retained grants of that ID, or is empty. This route never gives `404 client_not_found` |
| `POST /clients/{clientId}/rename` | Body `{ "name" }`. `400 invalid_client_name`, `404 client_not_found` |
| `POST /clients/{clientId}/revoke` | Body `{ "generation" }`. Revokes every grant of the client and adds 1 to its generation. `503 oauth_cleanup_unavailable` without the provider store, before the change. `412 client_changed` for another generation, `404 client_not_found` |
| `POST /clients/{clientId}/remove` | Body `{ "generation" }`. Removes a client without live grants. `412 client_changed` for another generation, `409 client_removal_blocked` |
| `GET /measurements` | The body of `GET /owner/measurements?format=json` |
| `GET /exports` | Completed snapshots with their download URL, failed exports and the time of the next scheduled export |
| `POST /exports` | Body `{}`. Starts an export and gives its state |
| `GET /blob-gc` | The dry run and the collection state |
| `POST /blob-gc` | Body `{}`. Starts or advances one bounded batch. A `503 blob_gc_unavailable` answer does not say if the batch ran. See [Blob garbage collection API](blob-gc.md) |

A registry or Vault failure gets `503 unavailable`. The archive download stays at `GET /owner/exports/{epoch}/{created_at}/download`, outside the API, because it streams a file.

The memory routes `/memory`, `/memory/actions`, `/memory/records` and `/memory/import` are in [Owner memory administration](owner-memory.md).

## What the console does not have

- No form `POST` route under `/owner`. Each retired form URL gives `404`.
- No route that approves a client. Approval is on the consent page.
- No value that the server does not hold. A device shows its state and its last-seen time, never a percentage.
