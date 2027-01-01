# Blob garbage collection API

The owner console reads `GET /owner/api/v1/blob-gc` to show a dry run and the current collection state on its Storage screen at `/owner/blob-gc`. The route uses Cloudflare Access, the configured service origin, and `Cache-Control: no-store`. The answer has `preview`, the number of reclaimable blob objects and their combined byte size, and `status`. The console shows both before it offers a confirmation. `preview` is `null` when the listing of the bucket failed or has more than 32 pages. The answer then still has the state and the facts, so the console keeps the retry state and the recovery actions.

The console sends `POST /owner/api/v1/blob-gc` to confirm or continue collection, to accept a database, or to confirm the report of the automatic cleanup. The route needs the same-origin `Origin` header, a browser-bound one-use CSRF state, and verified owner Access. See [Owner console](owner-console.md) for these rules. A start or continuation runs one bounded batch. Acceptance and report confirmation start no run. Durable Object alarms continue a confirmed run until it reaches the idle phase.

The body is exactly one of five objects. `{}` starts a run when none is active, or advances one. `{"confirm": {"count", "bytes"}}` does the same and gives the numbers that the owner confirmed (see Safety limits). `{"continue": true}` only advances an active run. `{"accept_database": true}` starts nothing: it accepts the current database after the guard refused it or did not decode (see Guard object). `{"confirm_report": {"at", "count", "bytes"}}` also starts nothing: it confirms the report of the automatic cleanup (see Confirmation of the report).

## Who starts a run, and which object runs it

Each cleanup needs the Worker variable `BLOB_GC_SHARED_BUCKET_CONFIRMED` with the value `yes` (OAB-127.11). Without it, no run starts and no run continues: not from a `POST` of the owner, and not from an alarm. A start or continuation then changes nothing and returns the current state. Report confirmation returns 409. Database acceptance remains available. At startup or the next alarm, the Vault ends each run without an open delete claim, including owner runs. The preview stays available. `cleanup.automatic.confirmed` is `false`, and the Storage screen shows a blocking notice that names the open owner decision (see the next section). It offers no action that starts or continues a cleanup.

With that setting, the owner starts a run with the confirmed `POST`. The service starts a run by itself only when the Worker variable `BLOB_GC_AUTOMATIC` is also `on`. The default is off: an absent variable and each other value start nothing. The Vault reads both variables at each alarm and at each `POST`. Production sets both. Development sets neither. A release or restart with both settings on keeps the plan, report, confirmation and active run.

With both settings, the first alarm at or after the planned time can start an automatic run. No other run can be active. If the guard read fails, the plan stays due. A later alarm can start the run that same day after a successful read. All safety checks still apply. Then it stores the next nightly time. Without a plan, the first alarm stores the next 03:00 UTC and a new random activation id. The store writes that id with each report for this plan. The first run after that is a report run (see Safety limits): it deletes nothing. Each later automatic run is also a report run until the owner confirms the stored report (see Confirmation of the report).

At startup, each alarm and each owner continuation, the Vault checks the activation. If either setting is off, it clears the plan and report and invalidates the confirmation. An alarm or an owner continuation also tries to remove the confirmation from the bucket. A startup sends no bucket request for this. It ends automatic runs and releases their marks. An open delete claim stays until settlement or owner recovery. Recovery checks the activation again before any delete. Owner runs can continue while the shared bucket setting stays on. Each new activation needs a new report and confirmation.

If the switch goes off and on without a Vault instance starting in between, the service cannot detect the change. Nothing read or changed the vault during that interval. The plan and confirmation stay in effect.

Each `Vault` object of the namespace uses the same blob bucket, and the bucket has no prefix for each object. An object knows only its own references. So a `Vault` object reads the inventory, marks and deletes only when its id equals the id of the configured `VAULT_OBJECT_NAME`. Another object, such as the one from before the rename of the production object (see [Worker](worker.md)), fails closed: its alarm starts and continues no run, and a preview, a status read and a start give no result. It reads no inventory, writes no mark, deletes nothing, and logs the fixed text `blob cleanup refused: this is not the configured vault object`. Without a configured name, no object runs a cleanup.

## Owner decision: objects that only another `Vault` object uses

The owner settled this decision on 2027-01-01: the history of the object from before the rename of the production object is retired. No part of the service reads that history. So the production configuration has `BLOB_GC_SHARED_BUCKET_CONFIRMED=yes`. The text below says what the decision accepts.

Without the statement, each cleanup is blocked, manual and automatic. The identity rule stops each other `Vault` object from a delete. It does not protect the bucket objects that only another `Vault` object refers to. The configured object does not know those references, so to it these objects are unused, and a run of the configured object deletes them 24 hours after their upload. The storage of the object from before the rename of the production object still exists (see [Worker](worker.md)). If its retired history refers to attachments that the configured object does not refer to, a cleanup removes their content for all time. The code cannot read the other object, and no test reads production.

The manual cleanup has the same exposure, so it has the same condition. Before OAB-127.11, a `POST` of the owner started a run without this statement.

`BLOB_GC_SHARED_BUCKET_CONFIRMED=yes` is the statement of the owner that no other vault and no earlier `Vault` object has attachments in the bucket that must stay, or that their loss is accepted. Before the owner sets it, the owner must compare the references of the earlier object with the bucket, or copy the needed objects, or accept the loss.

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
| `automatic` | `enabled`: the switch of the deployment. `confirmed`: the setting that each cleanup needs. While it is `false`, no cleanup runs. `next_at`: the time of the next automatic start, or `null` when none is planned or a setting is absent. |
| `retry` | `null` while the last step did not fail. Else `failures`, the count of failed steps in sequence, and `next_at`, the time of the next try, or `null` when the service stopped its tries. |
| `stopped` | `null` except while `delete_state` is `unknown`. `continue_at`: the time from which a `POST` of the owner continues the run, or `null` when the service does not know it. |
| `report` | The result of the last automatic run that only reported: `at`, and `count`, `bytes` of the objects that it selected among `listed` objects. That run deleted nothing. `null` before the first such run and after a setting went off. |
| `report_state` | `none`: no report. `refused`: the report failed a safety rule and cannot be confirmed. `waiting`: no matching confirmation is available, including when the guard read fails. `confirmed`: the guard names this report and activation. Only this state allows automatic removal. |
| `refusal` | The safety rule that ended the last run before a delete, or the refusal of the guard: `kind` (`too_many`, `few_files`, `database_restored`, `guard_invalid` or `holds_full`), `at`, and the `count` selected among `listed` objects. The three last kinds come from the guard object. Their counts are 0, except the `count` of `holds_full`, which is the count of the held hashes. `null` after a run that passed the rules. |
| `held` | The content hashes that the service refuses as an upload now, each with `release_at`, the earliest time at which its refusal ends (see Delete requests with an unknown result). At most 200 entries, in the order of `release_at`. |
| `held_count` | The count of all held content hashes, or `null` when the service cannot read the guard object now. |
| `held_all_until` | The time until which the service refuses each attachment upload, after the owner replaced a guard that did not decode. Else `null`. |

`usage` gives what uses the storage, in bytes. A `null` size means that the service could not measure it. The Vault measures at most one time in 10 minutes and keeps the value in memory, because a measurement scans each file and revision reference and the export rows. A read inside that time gets the kept value and reads no row for it.

| Member | Meaning |
| --- | --- |
| `database` | `bytes` of the whole SQLite database of the vault (notes, history and each other record of the service), and `limit_bytes`, the size at which the service refuses new content. |
| `attachments` | `bytes` of the attachment files that a current file or a kept version uses, and `warning_bytes`, the size at which the service reports high use. Attachments have no limit. |
| `backups` | `count` and `bytes` of the complete backups whose archive the storage still keeps, or `null` when that read failed. The bucket removes an archive 15 days after its backup ended, so an older backup does not count. The rule is `isExportArchiveRetained` in `apps/worker/src/application/export-retention.ts`. |
| `measured_at` | The Unix time in milliseconds of the measurement. |

The Vault keeps the cleanup facts as one JSON text in the optional `meta` row `blob_gc_cleanup_v1`. The row needs no schema version. An absent row and a row that does not decode read as no facts. The row records what the runs removed. It controls no removal and starts no run. The optional `meta` row `blob_gc_control_v1` holds the activation id, the planned automatic start, the failure count, the retry time, the time of an `unknown` delete state, the counts of the active run, the report, the last refusal of a safety limit, and the UTC day with its count of automatic deletes. An absent or bad control row reads as no plan, no failure and no known time, so it starts no run and releases no claim. The holds, the guard position and the refusal of a database are not in the database: they are in the guard object (see Guard object).

Collection holds only the `R2_BUCKET` binding. It lists only the `blobs/` prefix and addresses only canonical `blobs/<sha256>` keys. The backup archives are in the other binding, `BACKUP_BUCKET`, which the collection code never receives. It never lists or deletes a `backups/` key or another key outside `blobs/`. SQLite marks each candidate only after it checks current files, every retained revision, and active packed-export blob sources in a transaction. `blob_refs` alone does not establish reachability or inventory all R2 objects.

The Storage screen shows how much space a cleanup can free, the progress of a run, and what uses the storage. Its folded details show the current phase, marked object count, marked bytes, delete state, and typed storage-failure state. The API reports `delete_state` as `idle`, `active`, or `unknown`. A durable SQLite claim prevents a second owner or alarm call from deleting the same batch. The claim stays set until its R2 request settles. A successful delete clears its exact marks and claim in one transaction. A settled delete error releases the claim but keeps every batch mark for a later retry, even when R2 deleted only part of the batch, and the hold of each hash of that request lasts 24 hours from the rejection (see the next section). A successful retry clears its marks, claim, and prior error in one SQLite transaction.

## Delete requests with an unknown result

The R2 binding has no conditional delete. `delete(keys)` takes no options, and `onlyIf` exists only for `get` and `put` ([R2 Workers API reference](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)). So a delete request cannot name the object version that the run listed, and a delete request that arrives late removes what the key holds at that time. An upload uses the same key for the same content. The chosen design is a hold: the service refuses a new publication of a content hash while a delete request for that hash can still arrive.

A hold is an entry for one content hash in the guard object of the bucket (see Guard object), not a row of the database. So a restore of the database cannot remove it. The rules are:

1. Before each delete request, the service writes a hold for each hash of that request, and only for those. When the write fails, it sends no request. A run that claimed 96 of 2,000 marked objects holds 96 hashes.
2. When the request succeeds and the service stores that result, a hold that this request started ends. A hold that existed before the request stays: an earlier request for that hash had no stored success, so it can still arrive.
3. When the request rejects, each of its hashes is held for 24 hours from the rejection, also when the guard has no hold for it at that time. R2 gives no proof that a rejected request had no effect and that it cannot still apply. When the service cannot store the result of a request, the hold stays pending in the bucket, and the instance refuses the hash while it lives. The next request for that hash finds the hold and marks its own hold `earlier`: pending for the request in flight, and held by time after it, also when it succeeds. So the bucket tells a request in flight apart from the earlier uncertainty, and a restart during the retry counts the 24 hours from the restart.
4. When a Durable Object starts and the guard has a pending hold that it did not send, the instance that sent it ended. The result is unknown. The hold lasts 24 hours from the time at which the new instance read the guard, which is never before the time of the request. The new instance stores that time one time, so a later restart does not move it. It keeps that time only for the same request: a pending hold with another request time gets a new time.
5. Each new delete request for a held hash restarts its 24 hours.
6. A hold does not end while the guard has a latched refusal of the database (see Guard object).
7. The guard runs no cleanup while it has 1,000 holds or more. `cleanup.refusal` is then `holds_full`, and an active run ends without a delete. One delete request adds at most 100 holds, so the object has fewer than 1,100 holds. A cleanup can start again when holds end by time.

The marks of an active run refuse their contents in the database, apart from the holds. So a content stays refused while a mark or a claim for it exists, also after its hold ended.

The 24 hours are a margin by judgment. No published bound exists for the time that a bucket request in flight can take to apply. A Worker request ends long before that time, so a request that is still pending after 24 hours is not an expected case. It is not an impossible one. The way to end a hold with proof is a key that is new for each upload, so that a late delete of the old key cannot remove the new object. That changes the key format of each attachment and needs a migration, so it is a separate owner decision and not a part of OAB-127.11.

Each upload of an attachment with a held hash gets `503 blob_gc_in_progress` with `retry_after_seconds: 300`. The service checks the hold two times: when it authorizes the upload, before the client sends the bytes, and in the transaction that publishes the reference. Other uploads are not affected. `cleanup.held` and `cleanup.held_count` give the held hashes, and the Storage screen shows the count and a list with the release times. `cleanup.held_all_until` gives the end of the refusal of all attachments after the owner replaced a damaged guard, and the Storage screen shows a notice for it.

Cache rule: a `Vault` instance reads the guard object at its first use, with one read that concurrent callers share, and then answers each hold check from memory. Each change of the guard in one instance goes through one queue, and a read never replaces a state that the instance wrote after the read started. Before an attachment upload, the instance reads the object again when its last read or write is 60 seconds old or more. The 60 seconds bound the staleness of an instance that makes no write while another instance of the same object writes a hold. The platform runs one instance at a time, so that case needs an instance that ended and still answers a request. The re-read runs for each attachment upload, also for a content that the database already has, because that check is simpler and not weaker. A person who changes the guard object by hand is seen after 60 seconds at most.

The cost for an attachment upload is this, also while both settings are absent:

- No bucket request for the hold check when the last read or write of the guard is newer than 60 seconds.
- Else one `get` of the guard object, which concurrent uploads share.
- One conditional `put` of the guard when that read finds a hold of an ended instance whose result is not stored yet (rule 4). This write is not frequent: it needs a delete request that an instance did not complete. When it fails, the upload continues, and a later use tries it again.
- A read that fails, and a read that does not answer in 5 seconds, give `503 blob_storage_unavailable` with `retry_after_seconds: 1`. The next upload reads again. The 5 seconds are a fixed value by judgment, so that one read that hangs does not stop each later upload of the instance.

While the state is `unknown`, the claim has no timeout, the marks stay, and in the first hour no request clears the claim. When an object starts with a claim and no mark, it ends the run by itself: marks leave only in the transaction that releases the claim, so the service sent no delete request under that claim. With marks left, the service records the time at which a start first found the state. One hour later, the Storage screen offers "Continue the cleanup", and the confirmed `POST` of the owner releases the claim. The marks stay, so the next batch sends the delete of the same hashes again. No alarm releases a claim. The one-hour wait is not a proof that the earlier request settled, and the design does not need that proof: the earlier request can only remove an object that the second request also removes, and each of these hashes stays held for 24 hours after the second request. A mark or generation change between blob HEAD evidence and the final publish transaction returns HTTP 503 with `blob_gc_in_progress` and `retry_after_seconds: 1`.

Preview does not change marks. The confirmed run checks every candidate in SQLite in the transaction that marks it. The transaction that takes the delete claim checks each mark of its batch against the same references a second time (OAB-127.11). It removes the mark of an object in use, advances the publication generation, and never sends that object to the delete. From the mark to the settled delete, the publication fence refuses each new publication of a marked hash. Each inventory call reads one page. Each SQLite and R2 operation handles at most 100 hashes. One preview reads at most 32 R2 pages; a larger inventory returns an unavailable response and does not start deletion. Confirmed runs persist the R2 cursor and continue in later bounded batches. Each inventory page applies only when its saved run identity, phase, and cursor still match. SQLite applies reachability marks and cursor advancement in one transaction. Reachability queries select distinct hashes, so returned reference rows stay within the candidate count.

## Safety limits

A run counts the objects that it lists and the objects that it selects. It applies these rules after the last page and again before each delete claim. A refusal ends the run, releases the marks and records the rule in `cleanup.refusal`. No further delete goes out. The numbers are `BLOB_GC_LIMITS` in `packages/protocol/src/schemas/blob-gc.ts`.

| Rule | Refusal | Who can pass it |
| --- | --- | --- |
| The bucket lists at least one object, and the vault has fewer than 1 current file for each 100 listed objects. This includes a vault with no file, which a wrong `VAULT_OBJECT_NAME` produces. | `few_files` | No one. The rule has no confirmation. |
| The run selects more than 500 objects, or more than 25 objects that are more than 20 percent of the listed objects. | `too_many` | Only a run of the owner whose `confirm` numbers equal the count and the bytes that the run selected. An automatic run never passes. |

The automatic runs of one UTC day share one delete budget of 200 objects. The control row keeps the day and the count of the objects that automatic runs deleted in it. An automatic run marks at most the part of the budget that is left, and each of its delete batches is limited to that part. So a run that a restart continues before 03:00 UTC and the run of the same day delete 200 objects together at most. An automatic run that finds no budget left ends without a delete, and the next day starts a new run. A run of the owner has no such cap and does not use the budget, because the owner confirmed its numbers. The budget is in the database: after a restore of the database, the guard refuses each run until the owner accepts the database.

The first automatic run after each activation is a report run. It lists and counts with the same rules, writes no mark, sends no delete, and stores `cleanup.report`. For `too_many` or `few_files`, Storage shows the reason and the owner action instead of a confirmation button. After either refusal the next automatic run reports again.

### Confirmation of the report

No automatic run deletes until the owner confirms the stored report. Until then, each automatic run is a report run, and it replaces the stored report. For a waiting report, Storage shows the count, the bytes and the time of the report, the state "waits for your confirmation", and the action "Confirm this report". Its question says that the removal is permanent, and that the attachments that only the retired earlier object uses go also.

The console sends `POST /owner/api/v1/blob-gc` with the body `{"confirm_report":{"at":…,"count":…,"bytes":…}}`. The values are those of the report that the screen showed when the question opened. The Vault checks both settings, the activation, eligibility and all three values. A missing, refused or changed report returns 409 `blob_gc_report_changed` without a change. The console reads the report again and asks again if eligible. Only refreshed facts show confirmation. The request starts no run.

The confirmation is the member `confirmed_report` of the guard object in the bucket, not a row of the database. So a restore of the database does not bring back an old confirmation. It names one report and its random activation id. A missing or different id never authorizes a delete. This also applies after a database restore or a failure to clear the guard confirmation. It is of no use after that report changes, and these events remove it or make it void:

- The configured Vault observes either setting off, including at startup between alarms.
- The owner accepts a database (`accept_database`): the confirmation leaves the guard.
- An automatic run exceeds `blobGcReportCeiling(count)`. For the confirmed count, the ceiling is `max(50, count + max(25, floor(count / 10)))`. That run writes no delete, removes its marks, and stores a new report, which needs a new confirmation. The refusal rules `few_files` and `too_many` apply first.

A confirmed run still obeys each other rule: the grace window, the refusal rules, 200 objects in one run, and 200 automatic deletes in one UTC day. The service also checks the confirmation before each step of an automatic run that can delete. Without it, the run ends before its next delete request. When an alarm cannot read the guard, it starts no automatic run.

The `few_files` rule can refuse a real case: a vault that lost almost all its files while the bucket still holds many objects of its history. The owner then cannot run a cleanup. This is the safe side of the rule.

One residual case passes the limits: a vault with one current file or more and 25 or fewer selected objects. For example, a wrong database with one file and a bucket of 25 objects, all unused to it, loses the 25 objects. The limits bound the damage of a wrong selection. They do not prove that a selection is right.

## Guard object

A point-in-time restore of a SQLite-backed Durable Object restores the whole database, "including both the object's stored SQL data and stored key-value data" ([SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)). So a Durable Object has no storage that a restore does not roll back. Each fence that protects against a delete after a restore is thus in one object of the blob bucket, `service/cleanup-guard.json`, outside the `blobs/` prefix. It holds the epoch of the database, the highest head sequence that a cleanup saw, the identity of the change row at that sequence (a SHA-256 digest of its columns), the time of a latched refusal, the holds, and the report that the owner confirmed for the automatic cleanup.

Each write of the guard is a conditional `put`: create-only when no object exists, and else only when the object still has the ETag that the writer read. A delete step pins the checked guard state and always writes the holds against that version. A conflict reloads the guard and stops the step before dispatch. The next step checks the database, latch, holds, confirmation, limits and remaining budget again. Other writes can retry against the new state, at most 4 tries in all. For the position, it reads the position of the database again and makes the same comparison as a first check. So a slow writer cannot put position 10 over position 11: it finds that the guard is at 11, and it keeps the guard or latches the refusal.

The service compares the database with the guard before each start and before each step of a run. While `BLOB_GC_SHARED_BUCKET_CONFIRMED` is `yes` and no run is active, it also compares at each alarm, at most one time in 10 minutes. Without that setting nothing can delete. The Vault can still clear an obsolete confirmation. The database continues the history of the guard when it has the same epoch, a head sequence that is not lower, and the same change row at the sequence of the guard. Then the service moves the guard forward. Else the service latches a refusal in the guard object, ends an active run without a delete, and starts and continues no run, manual or automatic. `cleanup.refusal` is `database_restored`. An open delete claim and its marks stay. When the service cannot read or write the guard, the step fails and deletes nothing.

The comparison of the change row finds a database that was restored to an earlier sequence and then received new changes up to or past the sequence of the guard. Retention removes a change row after 30 days. In the transaction that removes rows, it keeps the sequence and the SHA-256 digest of the last removed row in the optional `meta` row `blob_gc_pruned_change_v1`. No path and no other text of the row stays, and the comparison uses that row. So a vault with no change for 30 days still passes the guard at its next change. One case has no row to compare: retention removed rows past the sequence of the guard. That needs a guard that did not move for 30 days while the vault changed, for example when the setting was absent for that time after an earlier cleanup. The service then latches the refusal, and the owner accepts the database.

The latch stays until the owner clears it. It does not clear when a later database has numbers and rows that pass, and it is not in the database, so a second restore does not clear it. While the latch is set, no cleanup runs and no hold ends. The Storage screen shows the notice with the action "Use this database", and the confirmed `POST` with `{"accept_database": true}` writes the current position to the guard and clears the latch. It starts no run.

A guard object that does not decode fails closed: `cleanup.refusal` is `guard_invalid`, no cleanup runs, and the service refuses each attachment upload, because it cannot know the holds. Notes are not affected. The same owner action replaces the object. The holds of the damaged object are lost, so the service then refuses each attachment upload for 24 hours from the acceptance.

The guard has limits. First, it moves only at an alarm or a cleanup step, so it is behind the database between two checks. A restore to a time after the last guard write is not detected, because that database has the row of the guard. With the setting, the maintenance alarm makes one try each night, and each other alarm makes one, at most one time in 10 minutes. A try that fails (the bucket does not answer) is not repeated before the next alarm. So no upper bound exists for the lag while the tries fail: it is one day or less only when the last nightly try succeeded. Second, a person who deletes the guard object removes the position, the latch and the holds until the next write. Third, a Worker version before OAB-127.11 does not read it.

## When an object is deleted

An object is deleted only when each of these conditions holds. Each one fails closed.

1. The `Vault` object is the configured one, and a run is active. A run starts from a confirmed `POST` of the owner, or from an alarm at or after the planned time with both settings and the current plan id. A report run deletes nothing, and each automatic run is a report run until the owner confirms the stored report.
2. The key is `blobs/<64 lowercase hexadecimal characters>` in `R2_BUCKET`.
3. The bucket list gives an upload time for the object, and that time is at least 24 hours before the time of the Durable Object. An object without a time, and one with a time after the time of the Durable Object, stays.
4. In the transaction that marks it, no current file, no kept revision and no queued or uploading backup of this `Vault` object refers to its hash. The check reads the hash and not the path, so a file under the memory root or in a service folder counts as each other file.
5. In the transaction that takes the delete claim, the same check gives the same result. This check reads the database of that moment. It does not know a reference that only another `Vault` object or a newer database has.
6. No other delete claim is open, and the delete state is not `unknown`.
7. The run passed the safety limits, and the guard accepts the database and has no latched refusal.
8. `BLOB_GC_SHARED_BUCKET_CONFIRMED` is `yes`.
9. The hold of the object is in the guard object before the delete request. For an automatic run, the delete budget of the UTC day has room for the object.

The grace window uses two clocks: the upload time of R2 and `Date.now()` of the Durable Object. The window is not what makes an upload safe. An upload puts its object with one create-only request of at most 25 MB, and the Vault commits its reference under the publication fence: the commit fails when the hash is marked in the database or held in the guard object, or when the generation changed after the Vault read the object. So a clock error, or a slow upload, can only cause a refused upload that the client sends again. Attachments use no multipart upload. Only backup archives do, in the other bucket.

## Restore of the database

After a point-in-time restore, the run, the cursor, the marks, the claim and the plan of the automatic cleanup are those of the restored time. A restored run in progress would continue, and a restored planned time in the past would start a run at the first alarm. To turn the switch off before a restore is not enough by itself, so the service has two rules.

1. The guard refuses each run on a database that does not continue its history, until the owner accepts the database in the console. The refusal and the holds are in the bucket, so the restore does not remove them. This also stops a restored run and a restored plan.
2. With the switch off, startup or the next alarm ends automatic runs, including restored runs. Without shared bucket approval this applies to all runs. Open claims keep their recovery rules.

The rule for a restore is: turn the switch off and deploy, restore, let each device sync again, then read the Storage screen. Accept the database only after that, and turn the switch on last. Two limits stay. First, the bucket has no restore: a reference of the restored database to an object that a cleanup deleted after that time has no content. Second, an object that arrived after the restored time has no reference in the restored database. After the owner accepted the database, or when the guard did not detect the restore, a run can delete it 24 hours after its upload.

The switch adds no schema version and no migration. The two `meta` rows are optional, and an earlier Worker ignores them and the guard object.

## Activation and rollback

The repository rule is roll forward only (see [Spec](../spec.md), "No rollback"). For the cleanup, the reason is specific: a Worker version before OAB-127.11 does not know the report run, the safety limits, the delete budget, the holds and the guard. It continues an active run with its own rules and deletes each marked object. A rollback during the report night would thus delete with no limit. A version before the confirmation of the report also deletes in the night after the report, without a confirmation.

State: the production configuration `apps/worker/wrangler.production.jsonc` sets `BLOB_GC_AUTOMATIC` to `on` and `BLOB_GC_SHARED_BUCKET_CONFIRMED` to `yes`. The owner decision of 2027-01-01 retired the history of the earlier `Vault` object, which was the open decision. `tooling/test/deployment-config.test.ts` expects both values. The development configuration sets none.

1. At each new activation, the first alarm stores the next 03:00 UTC as the time of the first run. That run stores a report and deletes nothing. Each later night reports again until the owner confirms the report on the Storage screen. From the first night after the confirmation, a run deletes at most 200 objects in one UTC day.
2. To stop the cleanup: remove both settings from `vars` of the production configuration, change the test, and deploy. Startup or the next alarm clears the plan and report and invalidates the confirmation. A request already sent for at most 96 objects can still complete. To stop only the automatic runs, remove only `BLOB_GC_AUTOMATIC`. Before you restore the database or set the switch on again, wait for one alarm with the switch off. That alarm removes the confirmation from the bucket. Without it, a restore to the same plan with no later change makes the old confirmation valid again.
3. To correct a fault after the activation: deploy a corrected version. Do not deploy an earlier version.
4. If a deploy of an earlier version cannot be avoided: switch off first. Deploy the current version without `BLOB_GC_AUTOMATIC` and without `BLOB_GC_SHARED_BUCKET_CONFIRMED`, wait for one alarm, and read on the Storage screen that no cleanup is active. Only then deploy the earlier version, and start no cleanup from its console.
5. The same "switch off first" step comes before each restore of the database (see Restore of the database).
