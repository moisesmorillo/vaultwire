# Blob garbage collection API

The owner console reads `GET /owner/api/v1/blob-gc` to show a dry run and the current collection state on its Storage screen at `/owner/blob-gc`. The route uses Cloudflare Access, the configured service origin, and `Cache-Control: no-store`. The answer has `preview`, the number of reclaimable blob objects and their combined byte size, and `status`. The console shows both before it offers a confirmation.

The console sends `POST /owner/api/v1/blob-gc` to confirm or continue collection. The route needs the same-origin `Origin` header, a browser-bound one-use CSRF state, and verified owner Access. See [Owner console](owner-console.md) for these rules. Each request starts or advances one bounded batch and answers with the new state. Durable Object alarms continue a confirmed run until it reaches the idle phase.

## Who starts a run, and which object runs it

The owner starts a run with the confirmed `POST`. The service starts a run by itself only when the deployment sets the Worker variable `BLOB_GC_AUTOMATIC` to `on` (OAB-127.11). The default is off: an absent variable and each other value start nothing. The Vault reads the variable before each automatic start.

While the switch is on, the nightly maintenance alarm at 03:00 UTC starts one run when the stored time of the next automatic start came and no other run is active. Then it stores the next nightly time. The first alarm with the switch on only stores the time, so the first run starts the next night. While the switch is off, the alarm removes the stored time. An automatic run is a confirmed run: the same bounded batches, the same marks, the same publication fence.

Each `Vault` object of the namespace uses the same blob bucket, and the bucket has no prefix for each object. An object knows only its own references. So a `Vault` object reads the inventory, marks and deletes only when its id equals the id of the configured `VAULT_OBJECT_NAME`. Another object, such as the one from before the rename of the production object (see [Worker](worker.md)), fails closed: its alarm starts and continues no run, and a preview, a status read and a start give no result. It reads no inventory, writes no mark, deletes nothing, and logs the fixed text `blob cleanup refused: this is not the configured vault object`. Without a configured name, no object runs a cleanup.

## Grace window

The preview and each run, of the owner and automatic, ignore an object that the bucket received less than 24 hours before. The time is the upload time that the bucket list returns. An upload reaches the bucket before its reference reaches SQLite, so a new object can have no reference yet. An object without a valid upload time counts as new.

## Failed steps

After a failed step, the alarm waits before the next try: 1 minute, then 2, 4, 8, 16, 32 and 60 minutes. After 8 failed steps in sequence the alarm stops its tries. Then only a `POST` of the owner tries again. A step that succeeds ends the count. `cleanup.retry` reports the count and the time of the next try.

## Cleanup facts and storage use

The answer of `GET /owner/api/v1/blob-gc` can have two more members. Both are absent when the service cannot give them, and the console then shows the inventory and the state alone.

`cleanup` has five parts. Each time is in Unix milliseconds.

| Member | Meaning |
| --- | --- |
| `run` | `null` while no run is active. During a run: `freed_count` and `freed_bytes` of the files that this run removed so far. The service counts a file only after R2 confirmed its delete. |
| `last` | The last run that ended: `finished_at`, `freed_count`, `freed_bytes`. `null` when the service recorded none. An automatic run that removed nothing does not replace it. |
| `automatic` | `enabled`: the switch of the deployment. `next_at`: the time of the next automatic start, or `null` when none is planned or the switch is off. |
| `retry` | `null` while the last step did not fail. Else `failures`, the count of failed steps in sequence, and `next_at`, the time of the next try, or `null` when the service stopped its tries. |
| `stopped` | `null` except while `delete_state` is `unknown`. `continue_at`: the time from which a `POST` of the owner continues the run, or `null` when the service does not know it. |

`usage` gives what uses the storage, in bytes. A `null` size means that the service could not measure it. The Vault measures at most one time in 10 minutes and keeps the value in memory, because a measurement scans each file and revision reference and the export rows. A read inside that time gets the kept value and reads no row for it.

| Member | Meaning |
| --- | --- |
| `database` | `bytes` of the whole SQLite database of the vault (notes, history and each other record of the service), and `limit_bytes`, the size at which the service refuses new content. |
| `attachments` | `bytes` of the attachment files that a current file or a kept version uses, and `warning_bytes`, the size at which the service reports high use. Attachments have no limit. |
| `backups` | `count` and `bytes` of the complete backups whose archive the storage still keeps, or `null` when that read failed. The bucket removes an archive 15 days after its backup ended, so an older backup does not count. The rule is `isExportArchiveRetained` in `apps/worker/src/application/export-retention.ts`. |
| `measured_at` | The Unix time in milliseconds of the measurement. |

The Vault keeps the cleanup facts as one JSON text in the optional `meta` row `blob_gc_cleanup_v1`. The row needs no schema version. An absent row and a row that does not decode read as no facts. The row records what the runs removed. It controls no removal and starts no run. The optional `meta` row `blob_gc_control_v1` holds the planned automatic start, the failure count, the retry time and the time of an `unknown` delete state. An absent or bad control row reads as no plan, no failure and no known time, so it starts no run and releases no claim.

Collection lists only canonical `blobs/<sha256>` keys in the existing R2 bucket. It never lists or deletes `backups/` objects. SQLite marks each candidate only after it checks current files, every retained revision, and active packed-export blob sources in a transaction. `blob_refs` alone does not establish reachability or inventory all R2 objects.

The Storage screen shows how much space a cleanup can free, the progress of a run, and what uses the storage. Its folded details show the current phase, marked object count, marked bytes, delete state, and typed storage-failure state. The API reports `delete_state` as `idle`, `active`, or `unknown`. A durable SQLite claim prevents a second owner or alarm call from deleting the same batch. The claim stays set until its R2 request settles. A successful delete clears its exact marks and claim in one transaction. A settled delete error releases the claim but keeps every batch mark for a later retry, even when R2 deleted only part of the batch. A successful retry clears its marks, claim, and prior error in one SQLite transaction.

When a Durable Object starts with a persisted active claim, it changes the state to `unknown`. This state means the system lacks proof that the R2 request settled. The claim has no timeout. The marks and publication fence stay in place, and an owner retry cannot clear the claim. While this state lasts, each upload of an attachment whose content hash is marked gets `503 blob_gc_in_progress`, without an end. Other uploads are not affected. The Storage screen says so.

Recovery has two paths. First, when an object starts with a claim and no mark, it ends the run by itself: marks leave only in the transaction that releases the claim, so the service sent no delete request under that claim. Second, with marks left, the service records the time at which a start first found the state. One hour later, the Storage screen offers "Continue the cleanup", and the confirmed `POST` of the owner releases the claim. The marks stay, so the next batch sends the delete of the same hashes again, and the fence holds until that delete settles. No alarm releases a claim. The one-hour wait is not a proof that the earlier request settled: a late delete of the earlier request after a new upload of the same content stays a risk, which the owner accepts with the question. Recovery needs R2 settlement proof or conditional-delete fencing. OAB-41 tracks this trigger-based recovery work. A mark or generation change between blob HEAD evidence and the final publish transaction returns HTTP 503 with `blob_gc_in_progress` and `retry_after_seconds: 1`.

Preview does not change marks. The confirmed run checks every candidate in SQLite in the transaction that marks it. It does not check the references a second time before the delete: from the mark to the delete, the publication fence refuses each new reference to a marked hash. Each inventory call reads one page. Each SQLite and R2 operation handles at most 100 hashes. One preview reads at most 32 R2 pages; a larger inventory returns an unavailable response and does not start deletion. Confirmed runs persist the R2 cursor and continue in later bounded batches. Each inventory page applies only when its saved run identity, phase, and cursor still match. SQLite applies reachability marks and cursor advancement in one transaction. Reachability queries select distinct hashes, so returned reference rows stay within the candidate count.
