# Service measurements API

`GET /owner/measurements` returns bounded service observations to the verified configured owner. It uses Cloudflare Access and returns `Cache-Control: no-store`. JSON is the default answer, and `?format=json` always gives JSON.

A request that prefers `text/html` in `Accept`, or that has `?format=html`, gets the document of the [owner console](owner-console.md), which opens its Measurements screen. That screen reads the same JSON body from `GET /owner/api/v1/measurements` and links to `/owner/measurements?format=json`. It shows each observed client's REST, MCP, and combined request total. An empty client list says that no clients were observed and does not infer zero requests.

## Measurement boundaries

The request counts are observed lower bounds. The service counts each provider-verified REST `/v1/*` or MCP `/mcp` HTTP request once at resource-router entry. It includes application errors, retries, cancellations, revocation refusals, and every feed page. It excludes owner pages, OAuth, discovery, anonymous requests, and internal RPC calls. REST and MCP totals remain separate. These counts do not represent billed Worker or Durable Object invocations.

Request observations contain a verified client ID. The service does not infer a device or event source from names, headers, or user-agent values. It retains at most 128 client IDs per UTC day. When this cap fills, it preserves existing IDs, counts totals, marks coverage incomplete, and leaves omitted clients unknown. No zero count is inferred for an unobserved client.

Each daily window starts at UTC midnight and ends at the next UTC midnight. The response gives its bounds, observation start and end, and partial or incomplete coverage. Counts use actual observations, not a daily-rate estimate. The first observation on a new UTC day rotates the aggregate. Earlier data does not appear as a fresh zero. Stale values retain their original windows.

The aggregate stores the first and latest successful request times separately from the overall observation window. The response includes this request observation window. Feed samples cannot refresh request freshness. Ten minutes without a successful request observation marks request data stale. If no request observation succeeded, request counts, request window, and client rows are unknown.

The Worker can persist request and feed observations out of timestamp order. Same-day observations still update totals. The window start and end keep their minimum and maximum timestamps. The request freshness time keeps the maximum request timestamp. Older feed requests do not move a client cadence time backwards. If an older feed request arrives out of order, that client's cadence becomes incomplete for the day. Its interval bounds become unknown and stay unknown. Each client row sets `poll_cadence_incomplete` to show this state. Samples sort by observation time. The 2,048-sample cap retains the latest samples by timestamp.

## Feed latency

`feed_latency.p95` measures successful `/v1/changes` response preparation in milliseconds. Its start is authenticated resource-router entry. Its end is the successful handler response headers. It excludes lazy body production, network transfer, plugin apply time, and publication-to-device delay. This is not end-to-end sync latency. Empty successful pages count. Failed requests and preparation canceled before headers do not add a sample. If wall clock moves backwards during preparation, the Worker omits that sample. Metrics do not read, clone, or buffer response bodies.

The service retains the latest 2,048 successful samples per UTC day. The response shows retained and total sample counts and first and last retained sample times. When retained count is lower than total count, earlier samples were removed by the cap. The p95 uses nearest rank `ceil(0.95 * n)` with no interpolation. No samples means `p95: null`, not zero. Ten minutes without a successful sample marks latency stale.

Client rows show last feed request time and minimum and maximum observed intervals in milliseconds. These values describe request cadence only. They do not identify local event origin, focused state, or the cause of a local edit.

## Storage observations

`storage.database_bytes` reports physical SQLite allocation at owner-read time. `storage.referenced_blob_bytes` reports the sum of each distinct hash referenced by a live file or a retained nondeleted revision. A repeated hash counts once. Inconsistent sizes for one hash make the referenced-byte value unknown. An empty reference set returns a known zero. The browser summary labels these as referenced distinct-blob bytes. They do not describe complete R2 bucket allocation.

`storage.database_limit_bytes` is the byte limit of the database in the capacity policy of the service. It is optional: a response of an older service does not have it. The referenced blobs have no limit, so the response has no limit for them.

These bytes do not report bucket allocation, orphaned R2 objects, or a fresh R2 integrity check. A storage read failure returns an explicit unknown status, never zero.

## Response states

Each value uses `status: "observed"` with a value, or `status: "unknown"` with a safe reason where defined. Known zero and unknown have different representations. Empty latency samples have a null p95. `stale` marks old values without erasing them. `coverage: "unknown"` marks incomplete client coverage; it does not mean that recorded totals are zero.

## Hourly history

`GET /owner/api/v1/measurements/history?from=&to=&clients=` returns the observations of a range of UTC hours to the verified configured owner. It has the guards and the headers of each read of the [owner console API](owner-console.md): `401` without a verified owner, `404` on another host, `403` when the Vault refuses the subject, `503` when the Vault is not available, and `Cache-Control: no-store`. It writes nothing and needs no CSRF state.

`from` and `to` are Unix millisecond times in decimal digits. Each must be at a whole UTC hour. `from` is inclusive and `to` is exclusive. The range holds 1 through 720 hours. `clients=1` adds the counts of each client, and then the range holds at most 168 hours (`client_range_hours`), because a client ID can be long and this bounds the answer size. `clients=0`, or no `clients`, leaves them out. A longer range gets `400 invalid_form`. Each other query, also a repeated name or an unknown name, gets `400 invalid_form`.

```json
{
  "from": 1798624800000,
  "to": 1798632000000,
  "hour_ms": 3600000,
  "retention_hours": 720,
  "retained_from": 1796036400000,
  "client_limit": 32,
  "client_range_hours": 168,
  "latency_bucket_upper_bounds_ms": [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 30000],
  "hours": [
    {
      "hour_start": 1798624800000,
      "status": "observed",
      "requests_rest": 41,
      "requests_mcp": 3,
      "feed_latency": {
        "unit": "milliseconds",
        "sample_count": 38,
        "max": 64,
        "p95_upper_bound": 64,
        "bucket_counts": [0, 2, 21, 13, 2, 0, 0, 0, 0, 0, 0, 0, 0]
      },
      "clients": [
        { "client_id": "synthetic-device", "requests_rest": 41, "requests_mcp": 0 },
        { "client_id": "synthetic-agent", "requests_rest": 0, "requests_mcp": 3 }
      ],
      "other_clients": { "requests_rest": 0, "requests_mcp": 0 }
    },
    { "hour_start": 1798628400000, "status": "unknown", "reason": "invalid_state" }
  ]
}
```

The service keeps one row for each UTC hour that has an observation. `hours` is in ascending order and holds only the hours of the range that have a row. An hour without an entry has no observation, or is older than the retention. It is never a zero. An entry with `status: "unknown"` is an hour whose stored row is not valid. Its counts are unknown. A row without an observation, and a row whose `max` is outside its highest bucket with a sample, are not valid.

The hour of an observation is the hour of its timestamp: the request entry time, or the time when the feed preparation completed. Request counts follow the rules of "Measurement boundaries". An observed hour can have zero requests when only a feed sample fell in it.

`feed_latency.bucket_counts` has 13 counts. Count `i` holds the samples at most bound `i` of `latency_bucket_upper_bounds_ms` and above bound `i - 1`. The last count holds the samples above 30,000 ms. `p95_upper_bound` is a value that the nearest-rank p95 of the hour does not exceed: the upper bound of its bucket, or `max` when that is smaller. It is not the exact p95. When the p95 is in the last bucket, which has no upper bound, `p95_upper_bound` is `null` and only `max` bounds it. Add the bucket counts of some hours to get the same bound for a longer time. An hour without a sample has `sample_count: 0` and `null` for `max` and `p95_upper_bound`.

One hour names at most 32 clients (`client_limit`), in recording order: the order in which the Vault recorded the first request of each client in that hour. This is not the order of the request times, because the Worker can record two requests in another order than their timestamps. The requests of each later client go into `other_clients`. So the client counts plus `other_clients` always equal the hour counts, and a full hour hides the identity of the later clients, not their requests. The bound applies to each hour separately.

The service keeps the 720 hours before the current hour, and the current hour. That is 721 hours, and one read covers at most 720, so two reads are necessary to get all of them. `retained_from` is the start of the oldest hour that this read can answer. An older hour is absent, also before the nightly maintenance deletes its row. The maintenance deletes at most 64 old rows in one batch and continues after one minute while old rows remain.

Each request or feed sample adds one row read and one row write to the Vault call that records the daily aggregate. A failed history write drops that observation from its hour. The daily aggregate still records it. The daily response does not change.

## Responding Worker isolate

The owner JSON response includes optional `worker_isolate` observations. It identifies the Worker isolate that served this owner request with an opaque process-local ID. It reports current active and available read slots, the explicit limit, incomplete response leases that reached their 60,000 ms deadline since isolate start, and the deadline in milliseconds. These counters describe this responding Worker isolate only. They are not per-client or service-wide totals, and they reset when the isolate restarts. The owner request can reach a different isolate from a failed read. The expiry count increases once when an incomplete response lease reaches its deadline, even if source completion released local capacity earlier. It does not prove that physical source work stopped or that native memory was released. Older durable measurement projections can omit this optional field.

This contract measures service requests, feed preparation, referenced storage, and the responding Worker isolate only. Plugin event classification and plugin display remain separate work. Two-test-vault live evidence is a follow-up and must record client IDs, times, and results only. No vault content belongs in the evidence.
