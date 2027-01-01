# Blob garbage collection API

The owner console reads `GET /owner/api/v1/blob-gc` to show a dry run and the current collection state on its Storage screen at `/owner/blob-gc`. The route uses Cloudflare Access, the configured service origin, and `Cache-Control: no-store`. The answer has `preview`, the number of reclaimable blob objects and their combined byte size, and `status`. The console shows both before it offers a confirmation. `preview` is `null` when the listing of the bucket failed or has more than 32 pages. The answer then still has the state and the facts, so the console keeps the retry state and the recovery actions.

The console sends `POST /owner/api/v1/blob-gc` to confirm or continue collection. The route needs the same-origin `Origin` header, a browser-bound one-use CSRF state, and verified owner Access. See [Owner console](owner-console.md) for these rules. Each request starts or advances one bounded batch and answers with the new state. Durable Object alarms continue a confirmed run until it reaches the idle phase.

The body is exactly one of four objects. `{}` starts a run when none is active, or advances one. `{"confirm": {"count", "bytes"}}` does the same and gives the numbers that the owner confirmed (see Safety limits). `{"continue": true}` only advances an active run. `{"accept_database": true}` starts nothing: it accepts the current database after the rollback guard refused it (see Rollback guard).

## Who starts a run, and which object runs it

The owner starts a run with the confirmed `POST`. The service starts a run by itself only when the deployment has two settings (OAB-127.11): the Worker variable `BLOB_GC_AUTOMATIC` is `on`, and the Worker variable `BLOB_GC_SHARED_BUCKET_CONFIRMED` is `yes`. The default is off: an absent variable and each other value start nothing. The Vault reads both variables at each alarm.

While both settings allow it, the nightly maintenance alarm at 03:00 UTC starts one run when the stored time of the next automatic start came and no other run is active. Then it stores the next nightly time. The first alarm with both settings only stores the time, which is the next 03:00 UTC. The first run after that is a report run (see Safety limits): it deletes nothing.

When a setting goes off, the next alarm removes the stored time and the report, and it ends an automatic run that is active. That run writes no more mark and sends no more delete: its marks leave and the publication generation advances. The one exception is an open delete claim, which stays until its request settles or the owner continues it. A run that the owner started continues. A later activation starts with a report run again.

Each `Vault` object of the namespace uses the same blob bucket, and the bucket has no prefix for each object. An object knows only its own references. So a `Vault` object reads the inventory, marks and deletes only when its id equals the id of the configured `VAULT_OBJECT_NAME`. Another object, such as the one from before the rename of the production object (see [Worker](worker.md)), fails closed: its alarm starts and continues no run, and a preview, a status read and a start give no result. It reads no inventory, writes no mark, deletes nothing, and logs the fixed text `blob cleanup refused: this is not the configured vault object`. Without a configured name, no object runs a cleanup.

## Open owner decision: objects that only another `Vault` object uses

This decision blocks the activation of the automatic cleanup. The identity rule stops each other `Vault` object from a delete. It does not protect the bucket objects that only another `Vault` object refers to. The configured object does not know those references, so to it these objects are unused, and a run of the configured object deletes them 24 hours after their upload. The object from before the rename of the production object keeps its history (see [Worker](worker.md)). If that history refers to attachments that the configured object does not refer to, a cleanup removes their content for all time. The code cannot read the other object, and no test reads production.

The manual cleanup has the same exposure. It had it before OAB-127.11, and the safety limits below reduce it but do not remove it.

The second setting exists for this decision. `BLOB_GC_SHARED_BUCKET_CONFIRMED=yes` is the statement of the owner that no other vault and no earlier `Vault` object has attachments in the bucket that must stay, or that their loss is accepted. Without it, the switch starts nothing, `cleanup.automatic.confirmed` is `false`, and the Storage screen shows a blocking notice. Before the owner sets it, the owner must compare the references of the earlier object with the bucket, or copy the needed objects, or accept the loss.

## Grace window

The preview and each run, of the owner and automatic, ignore an object that the bucket received less than 24 hours before. The time is the upload time that the bucket list returns. An upload reaches the bucket before its reference reaches SQLite, so a new object can have no reference yet. An object without a valid upload time counts as new.

## Failed steps

After a failed step, the alarm waits before the next try: 1 minute, then 2, 4, 8, 16, 32 and 60 minutes. After 8 failed steps in sequence the alarm stops its tries. Then only a `POST` of the owner tries again. A step that succeeds ends the count. `cleanup.retry` reports the count and the time of the next try.

## Cleanup facts and storage use

The answer of `GET /owner/api/v1/blob-gc` can have two more members. Both are absent when the service cannot give them, and the console then shows the inventory and the state alone.

`cleanup` has these parts. Each time is in Unix milliseconds.

| Member | Meaning |
| --- | --- |
| `run` | `null` while no run is active. During a run: `freed_count` and `freed_bytes` of the files that this run removed so far. The service counts a file only after R2 confirmed its delete. |
| `last` | The last run that ended: `finished_at`, `freed_count`, `freed_bytes`. `null` when the service recorded none. An automatic run that removed nothing does not replace it, so a new result has a new `finished_at`. |
| `automatic` | `enabled`: the switch of the deployment. `confirmed`: the second setting. `next_at`: the time of the next automatic start, or `null` when none is planned or a setting is absent. |
| `retry` | `null` while the last step did not fail. Else `failures`, the count of failed steps in sequence, and `next_at`, the time of the next try, or `null` when the service stopped its tries. |
| `stopped` | `null` except while `delete_state` is `unknown`. `continue_at`: the time from which a `POST` of the owner continues the run, or `null` when the service does not know it. |
| `report` | The result of the first automatic run after the activation: `at`, and `count`, `bytes` of the objects that it selected among `listed` objects. That run deleted nothing. `null` before that run and after a setting went off. |
| `refusal` | The safety rule that ended the last run before a delete: `kind` (`too_many`, `few_files` or `database_restored`), `at`, and the `count` selected among `listed` objects. `null` after a run that passed the rules. |
| `held_count` | The count of content hashes that the service refuses for all time (see Delete requests with an unknown result). |

`usage` gives what uses the storage, in bytes. A `null` size means that the service could not measure it. The Vault measures at most one time in 10 minutes and keeps the value in memory, because a measurement scans each file and revision reference and the export rows. A read inside that time gets the kept value and reads no row for it.

| Member | Meaning |
| --- | --- |
| `database` | `bytes` of the whole SQLite database of the vault (notes, history and each other record of the service), and `limit_bytes`, the size at which the service refuses new content. |
| `attachments` | `bytes` of the attachment files that a current file or a kept version uses, and `warning_bytes`, the size at which the service reports high use. Attachments have no limit. |
| `backups` | `count` and `bytes` of the complete backups whose archive the storage still keeps, or `null` when that read failed. The bucket removes an archive 15 days after its backup ended, so an older backup does not count. The rule is `isExportArchiveRetained` in `apps/worker/src/application/export-retention.ts`. |
| `measured_at` | The Unix time in milliseconds of the measurement. |

The Vault keeps the cleanup facts as one JSON text in the optional `meta` row `blob_gc_cleanup_v1`. The row needs no schema version. An absent row and a row that does not decode read as no facts. The row records what the runs removed. It controls no removal and starts no run. The optional `meta` row `blob_gc_control_v1` holds the planned automatic start, the failure count, the retry time, the time of an `unknown` delete state, the counts of the active run, the report and the last refusal. An absent or bad control row reads as no plan, no failure and no known time, so it starts no run and releases no claim.

Collection holds only the `R2_BUCKET` binding. It lists only the `blobs/` prefix and addresses only canonical `blobs/<sha256>` keys. The backup archives are in the other binding, `BACKUP_BUCKET`, which the collection code never receives. It never lists or deletes a `backups/` key or another key outside `blobs/`. SQLite marks each candidate only after it checks current files, every retained revision, and active packed-export blob sources in a transaction. `blob_refs` alone does not establish reachability or inventory all R2 objects.

The Storage screen shows how much space a cleanup can free, the progress of a run, and what uses the storage. Its folded details show the current phase, marked object count, marked bytes, delete state, and typed storage-failure state. The API reports `delete_state` as `idle`, `active`, or `unknown`. A durable SQLite claim prevents a second owner or alarm call from deleting the same batch. The claim stays set until its R2 request settles. A successful delete clears its exact marks and claim in one transaction. A settled delete error releases the claim but keeps every batch mark for a later retry, even when R2 deleted only part of the batch, and it holds each hash of the batch (see the next section). A successful retry clears its marks, claim, and prior error in one SQLite transaction.

## Delete requests with an unknown result

The R2 binding has no conditional delete. `delete(keys)` takes no options, and `onlyIf` exists only for `get` and `put` ([R2 Workers API reference](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)). So a delete request cannot name the object version that the run listed, and a delete request that arrives late removes what the key holds at that time. An upload uses the same key for the same content. The chosen design is a hold: the service refuses a new publication of a content hash until it knows the result of each delete request for that hash. When it cannot know the result, the refusal has no end.

The service does not know the result in two cases. First, a Durable Object starts with a persisted active claim: the earlier instance sent a request and did not record its end. The state becomes `unknown`, and the service holds each marked hash. Second, a delete request rejects: R2 gives no proof that the request had no effect and that it cannot still apply. The service releases the claim, keeps the marks for a later try, and holds each hash of that request. A hold is the optional `meta` row `blob_gc_held:<hash>`. Each upload of an attachment with a held hash gets `503 blob_gc_in_progress` with `retry_after_seconds: 300`. No code removes a hold: not a later delete that succeeds, not "Continue the cleanup", not the end of the run. Other uploads are not affected. `cleanup.held_count` gives the count, and the Storage screen says that the refusal has no end.

The cost of this design is that the owner cannot add a file with exactly the same bytes as a held one. The way to end a hold with proof is a key that is new for each upload, so that a late delete of the old key cannot remove the new object. That changes the key format of each attachment and needs a migration, so it is a separate owner decision and not a part of OAB-127.11.

While the state is `unknown`, the claim has no timeout, the marks stay, and in the first hour no request clears the claim. When an object starts with a claim and no mark, it ends the run by itself: marks leave only in the transaction that releases the claim, so the service sent no delete request under that claim. With marks left, the service records the time at which a start first found the state. One hour later, the Storage screen offers "Continue the cleanup", and the confirmed `POST` of the owner releases the claim. The marks stay, so the next batch sends the delete of the same hashes again. No alarm releases a claim. The one-hour wait is not a proof that the earlier request settled, and the design does not need that proof: the earlier request can only remove an object that the second request also removes, because each of these hashes stays held. A mark or generation change between blob HEAD evidence and the final publish transaction returns HTTP 503 with `blob_gc_in_progress` and `retry_after_seconds: 1`.

Preview does not change marks. The confirmed run checks every candidate in SQLite in the transaction that marks it. The transaction that takes the delete claim checks each mark of its batch against the same references a second time (OAB-127.11). It removes the mark of an object in use, advances the publication generation, and never sends that object to the delete. From the mark to the settled delete, the publication fence refuses each new publication of a marked hash. Each inventory call reads one page. Each SQLite and R2 operation handles at most 100 hashes. One preview reads at most 32 R2 pages; a larger inventory returns an unavailable response and does not start deletion. Confirmed runs persist the R2 cursor and continue in later bounded batches. Each inventory page applies only when its saved run identity, phase, and cursor still match. SQLite applies reachability marks and cursor advancement in one transaction. Reachability queries select distinct hashes, so returned reference rows stay within the candidate count.

## Safety limits

A run counts the objects that it lists and the objects that it selects. After the last page and before the first delete, it applies these rules. A rule that fails ends the run: each mark leaves, nothing is deleted, and `cleanup.refusal` records the rule. The numbers are `BLOB_GC_LIMITS` in `packages/protocol/src/schemas/blob-gc.ts`.

| Rule | Refusal | Who can pass it |
| --- | --- | --- |
| The bucket lists at least one object, and the vault has fewer than 1 current file for each 100 listed objects. This includes a vault with no file, which a wrong `VAULT_OBJECT_NAME` produces. | `few_files` | No one. The rule has no confirmation. |
| The run selects more than 500 objects, or more than 25 objects that are more than 20 percent of the listed objects. | `too_many` | Only a run of the owner whose `confirm` numbers equal the count and the bytes that the run selected. An automatic run never passes. |

An automatic run marks at most 200 objects, so it deletes at most 200 in one night. The next night continues. A run of the owner has no such cap, because the owner confirmed its numbers.

The first automatic run after each activation is a report run. It lists and counts with the same rules, writes no mark, sends no delete, and stores `cleanup.report`. The Storage screen shows the report. A report run that a rule refused does not end the report phase: the next run reports again.

The `few_files` rule can refuse a real case: a vault that lost almost all its files while the bucket still holds many objects of its history. The owner then cannot run a cleanup. This is the safe side of the rule.

## Rollback guard

A point-in-time restore of a SQLite-backed Durable Object restores the whole database, "including both the object's stored SQL data and stored key-value data" ([SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)). So a Durable Object has no storage that a restore does not roll back. The guard is one object in the blob bucket, `service/cleanup-guard.json`, outside the `blobs/` prefix. It holds the epoch and the highest head sequence of the database that a cleanup saw.

The service reads the guard before each start and before each step of a run, and at each alarm while no run is active, at most one time in 10 minutes. When the database has the same epoch and a head sequence that is not lower, the service moves the guard forward. When the epoch differs or the head sequence is lower, the database is not the one that the earlier cleanup saw. The service then ends an active run without a delete, records the refusal `database_restored`, and starts and continues no run, manual or automatic. An open delete claim and its marks stay. When the service cannot read the guard, the step fails and deletes nothing.

Only the owner clears this refusal. The Storage screen shows the notice with the action "Use this database", and the confirmed `POST` with `{"accept_database": true}` writes the current position to the guard. It starts no run.

The guard has limits. It moves only at an alarm or a cleanup step, so it can be up to one day behind the database: a restore to a time after the last guard write is not detected. A person who deletes the guard object removes the protection until the next write. A Worker version before OAB-127.11 does not read it.

## When an object is deleted

An object is deleted only when each of these conditions holds. Each one fails closed.

1. The `Vault` object is the configured one, and a run is active. A run starts from a confirmed `POST` of the owner, or at night while both settings allow it. A report run deletes nothing.
2. The key is `blobs/<64 lowercase hexadecimal characters>` in `R2_BUCKET`.
3. The bucket list gives an upload time for the object, and that time is at least 24 hours before the time of the Durable Object. An object without a time, and one with a time after the time of the Durable Object, stays.
4. In the transaction that marks it, no current file, no kept revision and no queued or uploading backup of this `Vault` object refers to its hash. The check reads the hash and not the path, so a file under the memory root or in a service folder counts as each other file.
5. In the transaction that takes the delete claim, the same check gives the same result. This check reads the database of that moment. It does not know a reference that only another `Vault` object or a newer database has.
6. No other delete claim is open, and the delete state is not `unknown`.
7. The run passed the safety limits, and the database is not behind the rollback guard.

The grace window uses two clocks: the upload time of R2 and `Date.now()` of the Durable Object. The window is not what makes an upload safe. An upload puts its object with one create-only request of at most 25 MB, and the Vault commits its reference under the publication fence: the commit fails when the hash is marked or held, or when the generation changed after the Vault read the object. So a clock error, or a slow upload, can only cause a refused upload that the client sends again. Attachments use no multipart upload. Only backup archives do, in the other bucket.

## Restore of the database

After a point-in-time restore, the run, the cursor, the marks, the claim and the plan of the automatic cleanup are those of the restored time. A restored run in progress would continue, and a restored planned time in the past would start a run at the first alarm. To turn the switch off before a restore is not enough by itself, so the service has two rules.

1. The rollback guard refuses each run on a database that is behind the guard, until the owner accepts the database in the console. This also stops a restored run and a restored plan.
2. With a setting off, the next alarm ends an automatic run that is active, also a restored one.

The rule for a restore is: turn the switch off and deploy, restore, let each device sync again, then read the Storage screen. Accept the database only after that, and turn the switch on last. Two limits stay. First, the bucket has no restore: a reference of the restored database to an object that a cleanup deleted after that time has no content. Second, an object that arrived after the restored time has no reference in the restored database. After the owner accepted the database, or when the guard did not detect the restore, a run can delete it 24 hours after its upload.

The switch adds no schema version and no migration. The two `meta` rows and the hold rows are optional, and an earlier Worker ignores them. An earlier Worker continues an active run with its own rules: without the grace window, the second check, the holds, the safety limits and the rollback guard, and with the same publication fence.
