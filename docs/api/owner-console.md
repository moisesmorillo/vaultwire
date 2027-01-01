# Owner console

The owner console is a browser application at `/owner/`, behind Cloudflare Access. The Worker serves one document and two files. The application reads and changes all data through the JSON API `/owner/api/v1`. The Zod schemas in `packages/protocol/src/schemas/owner-api.ts` define every body of that API.

## Application

The source is in `apps/console`: a Preact application in TypeScript. `bun run build` in that workspace writes `dist/console.js.txt` and `dist/console.css.txt`. Git ignores both files. The Worker embeds them as text modules.

- A new checkout gets the files from `bun run build` at the repository root. `wrangler dev` and `wrangler deploy` build them before each bundle, because each `wrangler*.jsonc` has a `build` command. The Worker tests build them in the Vitest global setup.
- The application adds no Cloudflare resource, no third-party origin and no web font.

The Worker serves the same document at each page URL, so a reload or a shared link opens the same screen:

| Page URL | Screen |
| --- | --- |
| `/owner/` | Overview |
| `/owner/activity` | Activity: the vault changes, with the text change of one of them. The query keeps the filters (`client`, `folder`, `q`), the range (`before` or `after`), the row count of a page (`size`) and the open change (`seq`) |
| `/owner/clients` | Connected clients. The query keeps the page (`cursor`) and the row count of a page (`size`) |
| `/owner/clients/{clientId}/grants` | Clients, with the grants of one client |
| `/owner/exports` | Backups. The query keeps the page (`cursor`) and the row count of a page (`size`) |
| `/owner/blob-gc` | Storage |
| `/owner/measurements` | Measurements. See [Service measurements API](measurements.md) for the JSON answer of this URL |
| `/owner/profile` | Profile: the preferences of the account (theme, language, time zone), and the view options of this device. The retired URL `/owner/appearance` gives the same document, and the application replaces it with `/owner/profile` |
| `/owner/memory`, `/owner/memory/records`, `/owner/memory/import` | Memory. These URLs give `404` when `MEMORY_ENABLED` is not `true` |

- Each page URL needs a verified Access owner (`401`) and the service origin (`404`).
- The bare `/owner` is not a page URL. Cloudflare Access covers `/owner/*` only, so a request for `/owner` has no Access assertion. The Worker answers `GET` and `HEAD` on exactly `/owner` with `302`, `Location: /owner/` and the query of the request, `Cache-Control: no-store` and no body. This answer needs no Access owner, because it shows nothing. The target is a fixed path on the same origin. Each other method on `/owner` gives `404`. Each link of the application to the Overview is `/owner/`.
- The document holds no data, no inline script and no inline style. Its `Content-Security-Policy` is `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. It has `Cache-Control: no-store, no-transform`, so an edge feature cannot add a script that the policy then refuses.
- The script and the stylesheet are at `/owner/assets/console.<digest>.js` and `.css`. The digest is of the file content. They have `Cache-Control: private, max-age=31536000, immutable`. Another digest gives `404`.
- The Worker reads the cookies `vw-theme` and `vw-locale` and writes the theme and the language into the document, so the first paint is correct. Without a language cookie it uses `Accept-Language`. It ignores a value that is not a registered theme or language.
- The application writes each stored or server string as a text node. It never uses `innerHTML`.
- The application reads each list again at an interval and after each change. It stops while the tab is hidden. After a failed read it waits longer, up to 8 intervals. A read that has no answer after 20 seconds ends as a failure.
- The application checks each answer with the schema of its route. An answer that does not match is a failure, not data. The application then says that the console and the server have different versions, and it offers a page reload. It says the same for an error code that the contract does not have.
- A field that the schema does not know is the one exception: the application drops it and reads the answer. A newer Worker can add a field, and a console that loaded before that release does not use the field. Each field that the schema knows keeps its strict check.
- The first read of the session facts has the same 20-second limit and the same longer waits after a failure.
- Each screen has its own document title: the screen name, then the product name.

### Activity in the application

- The Clients, Backups and Activity screens read one page of 50 rows, or of 100 rows when the owner selects that count. The page URL keeps the count as `size=100` and has no `size` for 50. Each screen has a "Previous" and a "Next" control, and the service gives each page.
- The Activity screen reads its page again at the interval. The Overview shows the 5 newest changes in a block with its own poller, its own time limit and its own failure state. A slow read of the changes holds no other part of the Overview, and a failed read or an answer that is not of the contract hides only that block.
- The server examines a bounded range of the feed for each page. A page with a filter can thus be empty and still have older changes. The screen then says that no change matches in this range, and it offers the next range. The application never follows a cursor by itself.
- The application reads the detail of a change one time, when the owner opens it, and not at the interval. A detail holds up to two texts of 256 KiB. A close drops the read text, so a later opening of the same change shows no earlier text while its read runs. The detail opens in a modal window at each width. While it is open, a poll that brings new changes does not move the list: the list behind the window is inert and keeps the rows that the owner read, so the row of the open change keeps its place for the focus. The list is current again when the window closes.
- The detail is a modal window at each width. Escape closes it. A press and a click on the backdrop also close it. The focus returns to the row of the change when the detail closes, or to the screen title when the current list no longer has that row.
- The detail shows one line of key facts (change, client, time), then the other facts (client ID, revision, size, content, sequence) in a closed "Details" disclosure of one row, then the text change. On a narrow window each row of the list is the path and one line of facts.
- A second detail replaces the history entry of the first one and keeps what that entry was. Close goes one step back only for a detail that opened from the list. For a detail of a direct link, Close replaces the entry with the filtered list. The Clients screen has the same rule.
- The filter form stays on the screen when the read of the list fails. For `400 invalid_form` the screen says that the server did not accept the filters.
- The line diff runs in the browser. It shows the changed lines with 3 lines of context, each with a sign and a spoken label, not by color alone. When the two texts have too many different lines to compare (the product of the two changed line counts is more than 4,000,000, after the equal start and end are removed), the application says so and shows no diff. A sentence says when the change added or removed the line feed at the end of the text, also when other lines changed.
- A path can hold a character that does not show or that changes the text direction. The application shows each such character as a visible code, such as `⟨U+202E⟩`, inside the name of the link, and marks the path. So two different paths never have the same text. The set is: controls, format characters, each default-ignorable code point (which includes the variation selectors, the tag characters and the Hangul fillers), the direction controls, private-use and unassigned code points, lone surrogates, the line and paragraph separators, the blank Braille pattern, and each space that is not the plain space. The start character of a code shows as a code too. A plain space shows as `⟨U+0020⟩` beside another plain space, and at the start or the end of a part between two slashes, because a page does not show such a space. A path with a right-to-left letter shows each part between two slashes in its own text run, in the path order. Each run has the left-to-right direction, so a right-to-left letter at the start of a part does not turn the part. Some mixes of right-to-left letters and digits in one part can still look the same.
- The filter fields keep the values of the URL as they are, and the form sends each value as the owner wrote it, with no trim. When a value holds such a character, or a space at its start or its end, a sentence below the form shows the value with its codes.
- Known property: the activity filters are in the query string of the page URL and of the API URL, as the note paths of the sync API are in its URLs (`/v1/files/<path>`). Production observability is on, and the platform invocation log of a request holds its URL. The owner accepted this property.
- The diff shows each control, direction and default-ignorable character of a note line as a visible code, so text that an agent or a person hid in a line shows. A tab stays, and so do the joiner and the variation selector inside an emoji sequence. A tag character is never a part of an emoji sequence. The application does not find two visible characters that look the same.
- The diff gives at most 2,000 lines to the page and says how many more lines do not show.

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

Every route is under `/owner/api/v1` and answers JSON with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. The memory routes that give stored text or vault paths answer with `Cache-Control: no-store, no-transform`. Each answer of the two activity routes has this value, also each error answer.

- Every route needs a verified Access owner (`401 unauthorized`) and the service origin (`404 not_found`).
- A read is a `GET`. It never writes CSRF state and sets no cookie.
- A change is a `POST` with a JSON object body. It needs the service origin in the `Origin` header (`403 forbidden`). The Worker checks the origin before the owner.
- A change also needs one CSRF state in the `x-vaultwire-csrf` header. The application gets it from `POST /csrf` immediately before each change. The state is bound to the owner and to the `__Host-oab-owner` browser cookie, lives 10 minutes and serves one change. So a page that stayed open for hours and a second tab can both act.
- A change without a JSON object body, without the header or without the cookie gets `400 invalid_form`. The record routes are the exception: see [Owner memory administration](owner-memory.md).
- A body with one member name two times, at any depth, is not a valid body (`400 invalid_form`). JSON parsers keep the last value, so a proxy and the Worker could read two different requests.
- A route without input (`POST /exports`) needs the empty object `{}`. An object with a member gets `400 invalid_form`. `POST /blob-gc` accepts exactly one of `{}`, `{"continue": true}`, `{"confirm": {"count", "bytes"}}`, `{"accept_database": true}` and `{"confirm_report": {"at", "count", "bytes"}}`.
- `revoke` and `remove` need the body `{ "generation" }`: the generation of the client that the owner read, a whole number from 0. An absent or malformed generation, or another member, gets `400 invalid_form`. The Worker makes the change only while the client has that generation, and it checks that in the transaction of the change. Another generation gets `412 client_changed` and changes nothing.
- A used, unknown or expired state gets `403 csrf_rejected`, and that request changes nothing. The refusal does not prove that no earlier copy of the request ran: the Worker consumes the state before the change runs. So the application does not send the change again. It treats the refusal as an unknown result. The same is true for `form_used` and `import_form_used`.
- A `5xx` answer of a change does not say if the change ran, except `503 oauth_cleanup_unavailable` and `507 import_capacity`, which the Worker gives before the effect. A new `5xx` code that comes after an effect must not join that list.
- A read with a `cursor` that is not a page cursor of this API, or with an unknown query name, gets `400 invalid_form`.
- An error body is `{ "code", "message" }`. `import_capacity` adds `limit`. The `412 stale_revision` answer of `POST /preferences` adds `preferences`. An unknown route gets `404 not_found` in JSON.

## Routes

| Route | Result |
| --- | --- |
| `GET /session` | The service host, the Worker version and `memory_enabled` |
| `POST /csrf` | One new CSRF state. It also sets the browser cookie when the browser has none |
| `GET /clients?cursor=&limit=` | One page of clients with their kind and grant counts. Without `limit` a page has 32 clients. With `limit` (`50` or `100`) a page has that count, and the answer also has `previous_cursor`: the cursor of the page before this one, or `null` on the first page. Another `limit` gets `400 invalid_form` |
| `GET /clients/{clientId}/grants?cursor=` | `200` with `client` and one page of its grants. For a client ID that the registry does not list, `client` is `null` and `grants` holds the retained grants of that ID, or is empty. This route never gives `404 client_not_found` |
| `POST /clients/{clientId}/rename` | Body `{ "name" }`. `400 invalid_client_name`, `404 client_not_found` |
| `POST /clients/{clientId}/revoke` | Body `{ "generation" }`. Revokes every grant of the client and adds 1 to its generation. `503 oauth_cleanup_unavailable` without the provider store, before the change. `412 client_changed` for another generation, `404 client_not_found` |
| `POST /clients/{clientId}/remove` | Body `{ "generation" }`. Removes a client without live grants. `412 client_changed` for another generation, `409 client_removal_blocked` |
| `GET /activity?before=&after=&limit=&client=&path_prefix=&query=` | One page of vault changes, newest first. See "Activity routes" below |
| `GET /activity/{seq}` | One change and the state of its texts. `404 not_found` for a sequence that the feed does not hold |
| `GET /measurements` | The body of `GET /owner/measurements?format=json` |
| `GET /measurements/history?from=&to=&clients=` | The observations of 1 through 720 UTC hours, or 1 through 168 with `clients=1`. See "Hourly history" in [Service measurements API](measurements.md) |
| `GET /preferences` | The stored theme, language and time zone with their revision. See "Preference routes" below |
| `POST /preferences` | Body `{ "revision", "theme", "language", "time_zone" }`. Saves the three values at the observed revision. `412 stale_revision` with the current value for another revision |
| `GET /exports?cursor=&limit=` | Completed snapshots with their download URL, failed exports and the time of the next scheduled export (`next_run`). The service starts a scheduled export every 3 hours, at 00:00, 03:00 and so on to 21:00 UTC, and `next_run` is the next of these times after the read. An export that the owner starts does not change it. Without `limit` the answer holds each completed snapshot, and a `cursor` gets `400 invalid_form`. With `limit` (`50` or `100`) `snapshots` is one page, newest first, and the answer also has `next_cursor`, `previous_cursor` and `completed`. `completed` is `{ "count", "bytes", "latest_created_at" }` for each completed export, not only for the page. With `limit` the answer also has `runs` (the runs of the page in each state: `in_progress`, `complete`, `failed`, `removed`), `retained` (the completed exports whose archive remains) and `attention`. `attention.stale` is `true` when a scheduled time passed more than one hour ago and the newest complete export is not newer than the scheduled time before it. `attention.stale_after_hours` is 4: the time from an export of a scheduled time to that state, one interval of 3 hours and a margin of one hour. `snapshots` then holds the runs of the page with a download, and `failed` the failed runs of the page. `failed[].kind` holds only the kinds that a console before OAB-127.10 accepts, and `failed[].reason` holds the exact kind |
| `POST /exports` | Body `{}`. Starts an export and gives its state. For a failed start, `failure.kind` holds a kind that a console before OAB-127.10 accepts, and `failure.reason` holds the exact kind |
| `GET /blob-gc` | The dry run and the collection state. `preview` is `null` when the listing failed, and the state is still there. Also the cleanup facts and the storage use, when the service can give them |
| `POST /blob-gc` | Body `{}`: starts a run when none is active, or advances one bounded batch. Body `{"continue": true}`: only advances an active run and never starts one, so a request for the next step of a run that ended changes nothing. Body `{"confirm": {"count", "bytes"}}`: as `{}`, with the numbers that the owner confirmed, which a run above the safety limits needs. Body `{"accept_database": true}`: accepts the current database after the cleanup guard refused it or did not decode, and starts nothing. Body `{"confirm_report": {"at", "count", "bytes"}}`: confirms the stored report of the automatic cleanup when it has exactly these values, and starts nothing. Without the setting `BLOB_GC_SHARED_BUCKET_CONFIRMED`, the first three bodies change nothing and answer with the current state. A `503 blob_gc_unavailable` answer does not say if the batch ran. See [Blob garbage collection API](blob-gc.md) |

A registry or Vault failure gets `503 unavailable`. The archive download stays at `GET /owner/exports/{epoch}/{created_at}/download`, outside the API, because it streams a file.

No rollback of the exports: from OAB-127.10 the service stores the failure kinds `export_capture_failed` and `export_stalled` in the export rows. From OAB-127.3 it also stores `export_no_database_space`, for a capture that it refused because the database had no room for the copy. A Worker at version 2.34.0 or lower does not know these kinds. But the kinds do not decide: no earlier Worker release can serve the Vault after OAB-127.3, because an earlier Worker refuses a store with the newer schema 24 when the Vault starts. The removal of the failed rows does not change that. The recovery from a bad release is a new release (roll forward), see `docs/spec.md` §12. The service deletes a failed row 15 days after it ended. A complete row from OAB-127.10 holds its file count in the place of its ZIP cursor.

The memory routes `/memory`, `/memory/actions`, `/memory/records` and `/memory/import` are in [Owner memory administration](owner-memory.md).

## Preference routes

The service stores three preferences of the owner, and each device of the owner reads the same value: the theme, the language and the time zone. The view options of one device (density, sidebar form, ring size and the other view options) stay in the browser and are not in this API. The schemas are in `packages/protocol/src/schemas/owner-preferences.ts`.

| Member | Values |
| --- | --- |
| `revision` | A whole number from 0. `0` means that the owner never saved the preferences. Each saved change adds 1 |
| `theme` | `nox`, `nova`, `argus`, `alba`, `rose-pine`, `rose-pine-dawn`, or `null` for the color scheme of the system |
| `language` | `en`, `es`, or `auto` for the language of the browser |
| `time_zone` | An IANA time zone name of at most 64 characters, for example `Europe/Madrid` or `UTC`, or `null` for the time zone of the device |

`GET /preferences` gives the four members. A Vault without a saved value gives `{ "revision": 0, "theme": null, "language": "auto", "time_zone": null }`. The read writes nothing and sets no cookie. A query name gets `400 invalid_form`.

`POST /preferences` needs the four members. `revision` is the revision that the owner read.

- `200`: the saved value with the new revision. The Vault compares the revision and stores the value in one transaction.
- `400 invalid_form`: a member is absent, a value is not in the table, the body has another member, or the runtime of the Worker does not know the time zone name. The Worker checks the name with `Intl.DateTimeFormat`, so an alias such as `Asia/Kolkata` is valid and an offset such as `+01:00` is not. The Worker gives this refusal before it consumes the CSRF state. An absent member never removes a stored value.
- `412 stale_revision`: the stored revision is not the sent one. Nothing changed. The body is `{ "code", "message", "preferences" }`, where `preferences` is the current stored value. As for each other `412` of a change, this proves only that this request changed nothing: an earlier copy of the same request possibly ran.
- `403 forbidden`: the Vault refused the subject, before the change. `503 unavailable`: the Vault failed, gave a result outside the contract, or cannot read its revision counter. The `503` does not say if the change ran.

A saved change also sets the two cookies that these Worker pages read: the document of the owner console, the consent and device authorization pages, the message pages and `/open`. The cookies are `vw-theme` with the theme and `vw-locale` with the language, each with `Path=/; Max-Age=31536000; SameSite=Lax; Secure`. The theme `null` and the language `auto` remove their cookie, and those pages then follow the system color scheme and the `Accept-Language` header. The home page `/` reads no cookie and does not change. The cookies are not `HttpOnly`, as before, because the console also writes them. Only the browser that saves a change gets the cookies from the service.

The console reads `GET /preferences` when it starts, when its window gets the focus and at its poll interval, on each screen. It applies the stored value to the document, shows each date and time in the stored time zone, and writes the same two cookies in the browser, so the next document starts with the stored theme and language on a device that never saved. It keeps the last value in the local storage entry `vw-owner-preferences` only to start without a change of the look. The service is the source. The console sends `POST /preferences` one time for each choice of the owner, with the revision that it read. After `412 stale_revision` it shows the `preferences` of the answer and sends nothing more. After a result that is not known it reads again before the owner can change a preference.

First save: when `GET /preferences` gives revision `0` and the browser holds a `vw-theme` or `vw-locale` cookie from before the service stored preferences, the console sends those values one time for each page load. After a `200` answer, or after a value of the service with a revision above `0`, it sets the local storage entry `vw-preferences-migrated` and does not read the cookies as a source again. After each other result the cookies keep the old values, and a later page load sends them. A choice of the owner that waits for its answer is not in a cookie or in the local storage, so a page load never sends it again.

The Worker keeps the preferences in two rows of the `meta` table of the Vault: the three values as one JSON object under `owner_preferences_v1`, and the revision as a decimal counter under `owner_preferences_revision_v1`. A saved change writes both rows in one transaction. The counter is apart from the values, so the revision never goes back:

- A stored value that does not decode reads as the defaults at the stored revision. The next change must name that revision and gets the next one.
- A stored member that a later release does not accept reads as its default. A stored time zone that the runtime no longer knows reads as `null`.
- While the counter is unreadable (its row holds no whole number, or it is absent while a value row exists), a read gives the defaults at revision 0 and each change gets `503 unavailable`, changes nothing and writes one fixed log line. The Worker does not guess a revision, because a change at a guessed revision could overwrite a newer value.

No such read is an error, and no read repairs the stored rows.

## Activity routes

The owner accepted that the console shows note paths and note text. Both routes are reads. They change no row, they need the verified Access owner and the service origin, and the Vault checks the owner subject again. No handler writes a path or a text to a log line. The schemas are in `packages/protocol/src/schemas/owner-activity.ts`.

`GET /activity` gives `{ "entries", "next_before", "next_after", "floor_reached" }`.

| Query | Meaning |
| --- | --- |
| `limit` | Largest count of entries, from 1 through 100. The default is 25 |
| `before` | A `next_before` of an earlier answer: the page starts below this sequence |
| `after` | A `next_after` of an earlier answer: the page holds the changes above this sequence that are nearest to it, newest first. A request with `before` and `after` gets `400 invalid_form` |
| `client` | One exact client ID, of 1 through 2,048 UTF-16 code units. `owner-console` selects the changes that the owner made in the console |
| `path_prefix` | One folder and its subfolders, of 1 through 512 UTF-16 code units |
| `query` | A text that the path contains, of 1 through 512 UTF-16 code units |

- A value that is not of this contract, an unknown query name, or a query name that occurs two times gets `400 invalid_form`. The route checks each decoded pair of the query.
- `path_prefix` and `query` match plain text. No character is a wildcard. The match ignores the case of the letters A to Z only: `folder` finds `Folder`, and `DÍA` does not find `día`. The route refuses a NUL character in these two values, because no path holds one. It reads each value in Unicode Normalization Form C, the form of each stored path.
- For a rename, `path_prefix` and `query` match the new path or the earlier path (`from_path`). So the owner finds a renamed note by its earlier folder or by its earlier name.
- The filters use the SQLite functions `substr` and `instr` on `lower` values, not `LIKE`, because a Durable Object refuses a `LIKE` pattern above 50 bytes. Measured in local workerd on 20,000 rows with paths of about 500 bytes: a filter that matches no row takes at most 66 ms for `query` and 18 ms for `path_prefix`.
- An entry has `seq`, `at` (Unix milliseconds), `op` (`put`, `delete` or `rename`), `path`, `from_path` (the source of a rename, else `null`), `rev`, `size` and `kind` (`text` or `blob`), `origin` and `client`. `size` and `kind` are `null` when retention removed the revision.
- `origin` is `client` or `owner_console`. For `client`, `client` is `{ "id", "name", "kind" }`. The name is the raw ID when the registry has no name, as for a removed client. For `owner_console`, `client` is `null`.
- One request examines at most 20,000 rows of the feed, newest first, by the primary key. So a page can hold fewer entries than `limit`, or none, and still give `next_before`. `next_before` is `null` only when the feed has no older row. A client that wants an older match sends the cursor. `next_after` is the cursor of the page toward the newest change, and it is `null` when the feed has no newer row. A request with `after` examines the feed from that sequence toward the newest row, with the same bound.
- `floor_reached` is `true` on the last page when retention removed older changes. The feed keeps a change for 30 days.

`GET /activity/{seq}` gives `{ "entry", "diff" }`. The route has no query: each query name gets `400 invalid_form`. `diff.state` is one of these:

| State | Fields | Meaning |
| --- | --- | --- |
| `text` | `before`, `after` | Both revisions are text |
| `created` | `after` | The path had no live content before the change |
| `deleted` | `before` | The change removed a live text |
| `renamed_only` | | A rename that kept the content hash |
| `binary` | | A revision is a blob, which has no inline text. A blob is an attachment, or a note above 1,000,000 bytes |
| `too_large` | | A text has more than 262,144 UTF-8 bytes |
| `predecessor_pruned` | | Retention removed the revision before the change |
| `revision_pruned` | | Retention removed the revision of the change |
| `already_absent` | | A delete found no live content at the path |

- A text is whole or absent. The Worker never cuts a text.
- The predecessor of a write or a delete is the revision below it on the same path. The predecessor of a rename is the last live revision of the source path.

## What the console does not have

- No form `POST` route under `/owner`. Each retired form URL gives `404`.
- No route that approves a client. Approval is on the consent page.
- No value that the server does not hold. A device shows its state and its last-seen time, never a percentage.
