/**
 * Texts of the owner console in each interface language. This is the only place for a text that
 * the owner reads, except data from the server and proper names. A key that ends in `.one` has a
 * partner that ends in `.other` for the plural.
 * @packageDocumentation
 */
import { defineCatalog } from "@vaultwire/ui";

/** Catalog of the owner console: English is the default, Spanish addresses the owner as "tú". */
export const TEXTS = defineCatalog(
	{
		// Frame
		"app.title": "Vaultwire · Owner console",
		"app.name": "Owner console",
		"app.noscript": "The owner console needs JavaScript.",
		"app.skip": "Skip to content",
		"nav.label": "Main menu",
		"nav.overview": "Overview",
		"nav.clients": "Clients",
		"nav.measurements": "Measurements",
		"nav.backups": "Backups",
		"nav.storage": "Storage",
		"nav.memory": "Memory",
		"nav.profile": "Profile",
		"nav.open": "Open menu",
		"nav.close": "Close menu",
		"service.label": "Service",
		"service.host": "Address",
		"service.worker": "Version",
		"live.updated": "Updated {time}",
		"live.updating": "Updating",
		"live.offline": "Offline. Showing data from {time}.",
		"live.stale": "Not updated since {time}.",
		"common.unknown": "Unknown",
		"common.never": "Never",
		"common.cancel": "Cancel",
		"common.close": "Close",
		"common.retry": "Try again",
		"common.working": "Working…",
		"common.nextPage": "Next page",
		"common.previous": "Previous",
		"common.next": "Next",
		"common.rows": "Rows per page",
		"common.paging": "Pages",
		"common.help": "Help: {label}",
		"common.pageTotals": "Totals of this page",
		"common.active": "Active",
		"common.revoked": "Access removed",
		"common.actions": "Actions",
		"common.state": "State",
		"common.underTenthMb": "less than 0.1 MB",
		"common.megabytes": "{value} MB",
		"common.gigabytes": "{value} GB",
		"common.milliseconds": "{value} ms",
		"common.seconds": "{value} s",
		"common.minutesSeconds": "{minutes} min {seconds} s",
		"common.hoursMinutes": "{hours} h {minutes} min",
		"common.utc": "{value} UTC",

		// Screen states
		"state.loading": "Loading…",
		"state.error.title": "The data did not load",
		"state.error.body":
			"The service did not answer this request. Your data did not change. Try again.",
		"state.unavailable.title": "The service is not available now",
		"state.unavailable.body":
			"The service could not complete this read. Wait a moment, then try again.",
		"state.offline.title": "You are offline",
		"state.offline.body":
			"The console cannot connect to the service. Examine your connection, then try again.",
		"state.session.title": "Your session ended",
		"state.session.body":
			"Cloudflare Access needs a new sign-in. Reload the page to sign in again.",
		"state.session.reload": "Reload and sign in",
		"state.notFound.title": "This page does not exist",
		"state.notFound.body": "Select a section in the menu.",
		"state.forbidden.title": "The service refused this read",
		"state.forbidden.body":
			"The account that you used is not the owner of this vault. Sign in with the account of the owner.",

		// Errors by API code
		"error.unauthorized":
			"Your session ended. Reload the page to sign in again.",
		"error.forbidden": "The service refused the request.",
		"error.not_found": "The item no longer exists.",
		"error.unavailable":
			"The service is not available now. Try again in a moment.",
		"error.invalid_form":
			"The request was not valid. Nothing changed. Reload the page, then try again.",
		"error.csrf_rejected":
			"The service did not accept this request from this page. Reload the page, then try again.",
		"error.invalid_client_name": "Write a name of 1 to 80 characters.",
		"error.client_not_found": "The client no longer exists.",
		"error.client_removal_blocked":
			"You cannot delete this client yet. It has an active permission, or the removal of its access is not complete. Select Remove access first.",
		"error.oauth_cleanup_unavailable":
			"The service could not remove the access now. The client still has access. Try again in a moment.",
		"error.invalid_action":
			"The service did not accept this request. Reload the page, then try again.",
		"error.invalid_budget":
			"Write whole numbers from 0 through 1000000. The daily limit cannot be larger than the monthly limit.",
		"error.confirm_zero_required":
			"Confirm the limit of zero. With zero, agents find memories by their words only.",
		"error.alias_gone":
			"This repository address is no longer active. Examine the project again.",
		"error.project_gone": "The project no longer exists.",
		"error.grant_gone":
			"This permission no longer exists. Examine the list again.",
		"error.conflict_gone":
			"The conflict is no longer open. Examine the list again.",
		"error.memory_state_unavailable":
			"The service could not read the state of agent memory. Try again in a moment.",
		"error.project_in_use":
			"You cannot delete this project now. An agent has a permission for it, or it has an open conflict, or it has or had memories. Remove the access of its agents and resolve its conflicts, then try again. You cannot delete a project that has or had memories: suspend it.",
		"error.stale_revision":
			"The state of agent memory changed. Examine it, then try again.",
		"error.invalid_selection": "Select from 1 through 64 memories.",
		"error.form_used":
			"This form was already used or is too old, so it deleted nothing. Select the memories again.",
		"error.project_suspended":
			"The project is suspended, so nothing was deleted. Resume the project to delete memories.",
		"error.records_changed":
			"Some of these memories changed or are already deleted. The list shows the current memories.",
		"error.import_invalid":
			"Select 1 to 25 items. To publish to general memory, also select its approval.",
		"error.import_form_used":
			"This form expired or was already used. Select the items again.",
		"error.import_suspended":
			"The project is suspended. Nothing changed. Resume the project in Memory, then try again.",
		"error.import_changed":
			"The selection changed, expired or was already processed. Examine the current list.",
		"error.import_capacity":
			"The import stopped at a limit of the service. Nothing changed.",
		"error.blob_gc_unavailable":
			"The cleanup is not available now. The selected files stay selected. Try again in a moment.",
		"error.offline":
			"You are offline. Nothing changed. Try again when you have a connection.",
		"error.unexpected":
			"The console did not understand the answer of the service. Reload the page.",

		// Overview
		"overview.attention": "Needs attention",
		"overview.attention.none": "Nothing needs attention.",
		"overview.attention.cleanup.one":
			"The removal of {count} permission is not complete. Open Clients and select Remove access again.",
		"overview.attention.cleanup.other":
			"The removal of {count} permissions is not complete. Open Clients and select Remove access again.",
		"overview.attention.issues.one":
			"Agent memory has {count} problem. Open Memory, then Health, to read it.",
		"overview.attention.issues.other":
			"Agent memory has {count} problems. Open Memory, then Health, to read them.",
		"overview.attention.conflicts.one":
			"{count} memory has two versions. Compare them in Obsidian, then mark the conflict as resolved in Memory.",
		"overview.attention.conflicts.other":
			"{count} memories have two versions. Compare them in Obsidian, then mark each conflict as resolved in Memory.",
		"overview.attention.imports.one":
			"{count} imported item waits for your review. Publish it or discard it in Memory.",
		"overview.attention.imports.other":
			"{count} imported items wait for your review. Publish or discard each one in Memory.",
		"overview.attention.review": "Review",
		"overview.devices": "Devices",
		"overview.devices.empty":
			"No device is connected. Connect Obsidian with the Vaultwire plugin.",
		"overview.devices.neverSeen": "No activity yet",
		"overview.devices.more":
			"This list has only the devices among the first {count} clients.",
		"overview.requests": "Requests",
		"overview.requests.more": "See all measurements",
		"overview.clients": "Clients by kind",
		"overview.clients.manage": "Manage clients",
		"overview.clients.note":
			"These numbers count the first {count} clients only.",
		"view.bars": "Bars",
		"view.compact": "Compact rings",
		"view.large": "Large rings",

		// Clients
		"clients.title": "Connected clients",
		"clients.lead":
			"A client is a device, an agent or an app that you connected to your vault. Here you remove its access or delete it.",
		"clients.total.active": "Active permissions",
		"clients.total.revoked": "Removed permissions",
		"clients.total.cleanup": "Removal not complete",
		"clients.total.active.short": "Active",
		"clients.total.revoked.short": "Removed",
		"clients.total.cleanup.short": "Not complete",
		"clients.help.active":
			"A permission is what you approved for a client on the consent page. While a permission is active, the client can read and change your vault. Select Remove access to remove all the permissions of a client. (Technical name: grant.)",
		"clients.help.revoked":
			"A permission that you removed. The service refuses each request that uses it. The list keeps it as history.",
		"clients.help.cleanup":
			"You removed these permissions, but the service could not confirm that its sign-in system removed them. Select Remove access again for that client. You can delete the client only after the removal is complete.",
		"clients.row.grants.one": "{count} active permission",
		"clients.row.grants.other": "{count} active permissions",
		"clients.column.client": "Client",
		"clients.column.kind": "Kind",
		"clients.state.none": "No permission",
		"clients.footnote":
			"The numbers include old permissions that the history keeps. An active permission is one that you did not remove. It does not show that the client is connected now.",
		"clients.empty": "No connected clients.",
		"clients.unknown": "Unknown client",
		"clients.unknown.body":
			"The client list does not have this client. Its permissions that the history keeps are below.",
		"clients.fact.id": "Client ID",
		"clients.fact.created": "Registered",
		"clients.fact.lastSeen": "Last activity",
		"clients.rename": "Rename",
		"clients.rename.label": "Name",
		"clients.rename.save": "Save name",
		"clients.rename.done": "The client has a new name.",
		"clients.revoke": "Remove access",
		"clients.revoke.title": "Remove the access of {name}?",
		"clients.revoke.body":
			"This removes all the current permissions of this client. The client can no longer read or change your vault. To connect again, the client must ask for access and you must approve it.",
		"clients.revoke.confirm": "Confirm: remove access",
		"clients.revoke.done": "Access removed.",
		"clients.revoke.retry":
			"The removal of the access is not complete: the service could not confirm that its sign-in system removed the permissions of this client. Select Remove access to try again.",
		"clients.remove": "Delete client",
		"clients.remove.title": "Delete the client {name}?",
		"clients.remove.body":
			"The client leaves this list. Your vault does not change, and the client gets no access back.",
		"clients.remove.confirm": "Confirm: delete client",
		"clients.remove.blocked":
			"You cannot delete this client yet. Select Remove access again to complete the removal.",
		"clients.remove.done": "Client deleted.",
		"grants.title": "Permissions of this client",
		"grants.column.grant": "Permission",
		"grants.column.granted": "Approved",
		"grants.column.cleanup": "Removal",
		"grants.cleanup.pending": "Not complete",
		"grants.cleanup.complete": "Complete",
		"grants.cleanup.none": "Not removed",
		"grants.empty": "No permissions.",

		// Backups
		"backups.lead":
			"The service starts a backup of your vault each {hours} hours. You can download each complete backup for 15 days.",
		"backups.create": "Create a backup now",
		"backups.started": "The backup started. The list shows its progress.",
		"backups.failedNow": "The backup failed. {kind}",
		"backups.schedule": "Backup schedule",
		"backups.last": "Last backup",
		"backups.next": "Next backup",
		"backups.next.short": "Next",
		"backups.retained": "Kept",
		"backups.retained.one": "{count} backup",
		"backups.retained.other": "{count} backups",
		"backups.help.next":
			"The service starts one backup each {hours} hours, counted from 00:00 UTC. An automatic backup does not start while another backup runs. The next one then starts at the next {hours}-hour time. A backup that you start does not change these times.",
		"backups.help.retained":
			'The backups that you can download now, and their size. A backup has a download for 15 days after it is complete. An older backup stays in the list with the state "Expired", and this count does not include it.',
		"backups.column.created": "Created",
		"backups.column.duration": "Duration",
		"backups.column.size": "Size",
		"backups.column.download": "Download",
		"backups.download": "Download",
		"backups.download.label": "Download the backup of {time}",
		"backups.completed.empty": "No backups.",
		"backups.state.in_progress": "In progress",
		"backups.state.complete": "Complete",
		"backups.state.failed": "Failed",
		"backups.state.removed": "Expired",
		"backups.progress": "{done} of {total} files",
		"backups.progress.label": "Progress of the backup of {time}",
		"backups.of": "{done} of {total}",
		"backups.detail": "Backup of {time}",
		"backups.detail.started": "Started",
		"backups.detail.ended": "Ended",
		"backups.detail.files": "Files",
		"backups.detail.data": "Data",
		"backups.detail.reason": "Why it failed",
		"backups.detail.removed":
			"This backup is more than 15 days old. It has no download.",
		"backups.attention.stale":
			"The newest complete backup is from {age}. The service starts one each {hours} hours. Select Create a backup now. If that backup fails, read its cause in the list.",
		"backups.attention.none":
			"No backup is complete. Select Create a backup now.",
		"backups.attention.failed": "The last backup failed {age}. {kind}",

		// Storage
		"storage.lead":
			"See what uses space, and free the space of files that nothing uses.",
		"storage.free.value": "{bytes} to free",
		"storage.free.files.one": "{count} unused file",
		"storage.free.files.other": "{count} unused files",
		"storage.free.what":
			"An unused file is an attachment that is not in your vault now and that no kept version uses.",
		"storage.nocount.title": "The unused files are not counted now",
		"storage.nocount.body":
			"The service could not count the unused files. This read removed nothing. The other facts of this page are current.",
		"storage.report":
			"An automatic run, {age}, only counted. It found {files} ({bytes}) among {listed} files in the storage, and it removed nothing.",
		"storage.report.waits":
			"The automatic cleanup waits for your confirmation. It removes no file until you confirm this report: {files} ({bytes}), counted {age}.",
		"storage.report.action": "Confirm this report",
		"storage.report.title": "Confirm this report?",
		"storage.report.body":
			"After you confirm, the automatic cleanup removes files. Each night it removes the files that this vault does not use then, at most {night} files each day. This report counted {files} ({bytes}).",
		"storage.report.retired":
			"This also removes each attachment that only the retired earlier copy of this vault uses.",
		"storage.report.permanent":
			"A removed file is gone for all time. You cannot undo this.",
		"storage.report.margin":
			"The limit is the report count plus 25 files or 10%, whichever is greater. It is at least 50 files. Above it, automatic cleanup removes nothing. Review the next report. Automatic cleanup also stops above 500 files or above both 25 files and 20% of storage files.",
		"storage.report.confirmed":
			"You confirmed this report. The automatic cleanup removes files each night, at most {night} each day.",
		"error.blob_gc_report_changed":
			"This report changed. Read the new report before you confirm.",
		"storage.refused.many":
			"A cleanup stopped {age} and removed nothing. It selected {count} of {listed} files, and that is more than the safety limit. An automatic cleanup never removes that many files. To remove them, select “Free space” and confirm the numbers.",
		"storage.refused.few":
			"A cleanup stopped {age} and removed nothing. The storage has {listed} files, and the vault of the service has almost no file. This can mean that the service reads the wrong vault. While this lasts, no cleanup removes a file, and no action in this page changes that. Examine the configuration of the service.",
		"storage.refused.database":
			"The cleanup is blocked. The database of the service is not the one that an earlier cleanup read: it is older, or it has other changes, or it is another database. This occurs after a restore of the database. To this database, a file that arrived after its time looks unused. Until you accept this database, no cleanup removes a file, and no refusal of a content ends.",
		"storage.refused.guard":
			"The cleanup is blocked, and the service refuses each upload of an attachment. The safety record of the cleanup in the storage is damaged. So the service does not know which contents a late removal request can still remove. Your notes sync as before. To repair the record, select “Use this database”.",
		"storage.refused.full":
			"The cleanup is blocked. The service refuses {count} contents now, which is the limit. Each refusal ends 24 hours after its last removal request. Then a cleanup can start again.",
		"storage.held.all":
			"The service refuses each upload of an attachment. This ends {when}. The safety record of the cleanup was replaced, so the service does not know which contents a late removal request can still remove. Your notes sync as before.",
		"storage.accept.action": "Use this database",
		"storage.accept.title": "Use this database for the cleanup?",
		"storage.accept.body":
			"From now on, each cleanup trusts this database. A later cleanup can remove a file that only the newer database used.",
		"storage.accept.guard":
			"The service writes a new safety record for this database. It cannot know the contents that the damaged record protected. So it refuses each upload of an attachment for 24 hours from now.",
		"storage.accept.when":
			"Accept only when this is the database that your devices sync with now.",
		"storage.accepted":
			"The cleanup uses this database now. No cleanup started.",
		"storage.blocked":
			"The cleanup is blocked. The service has no confirmation that only this vault keeps files in this storage. A cleanup removes each file that this vault does not use, also a file that only another vault or an earlier copy of this vault uses. You must make this decision: compare or copy those files first, or accept their loss. Until then, no cleanup starts or continues, by you or by the service. Details has the name of the setting.",
		"storage.auto.unconfirmed":
			"Blocked. The setting BLOB_GC_SHARED_BUCKET_CONFIRMED of the service is not “yes”. No cleanup runs.",
		"storage.details.held": "Contents that the service refuses",
		"storage.details.held.note":
			"The service refuses an upload with the same content as a file whose removal request has an unknown result. A late removal request could remove that upload. The refusal of a content ends 24 hours after its last removal request, and not while a cleanup still selects that content. The 24 hours are a margin: the storage gives no time limit for a late request.",
		"storage.held.show": "Show the refused contents",
		"storage.held.item":
			"Content {id}: the refusal ends {when} at the earliest.",
		"storage.held.more": "The list shows {shown} of {count} contents.",
		"storage.details.limits":
			"A cleanup removes nothing when it selects more than {max} files, or more than {floor} files that are more than 1 of each {divisor} files in the storage. You can then start a cleanup here and confirm its numbers. The automatic cleanup removes {night} files in one UTC day at most, and its first run only counts.",
		"storage.free.action": "Free space",
		"storage.none.title": "Nothing to free",
		"storage.none.never": "No cleanup has run yet.",
		"storage.none.nodata": "No data about the last cleanup.",
		"storage.run.removing": "The service removes the selected files.",
		"storage.stopped.do":
			"What to do: keep the attachment on your device. Obsidian sends it again by itself when the refusal ends. One hour after the stop, this page lets you continue the cleanup.",
		"storage.usage.measured": "Measured {age}.",
		"storage.last": "The last cleanup, {age}, freed {bytes} ({files}).",
		"storage.files.one": "{count} file",
		"storage.files.other": "{count} files",
		"storage.run.title": "Freeing space",
		"storage.run.checking": "The service checks which files are still in use.",
		"storage.run.freed.one": "Freed {freed} of {count} file",
		"storage.run.freed.other": "Freed {freed} of {count} files",
		"storage.run.self":
			"The service continues this cleanup by itself. You can leave this page.",
		"storage.run.retry": "A step failed. The service tries it again by itself.",
		"storage.run.retry.at": "A step failed. The service tries it again {when}.",
		"storage.run.limit":
			"{count} steps failed in sequence, and the service stopped its tries. To try again, open Details and select “Run the next step now”.",
		"storage.auto": "Automatic cleanup: next run {when}.",
		"storage.details.auto": "Automatic cleanup",
		"storage.auto.on":
			"On. The service starts a cleanup each night. A run removes files only after you confirm its report.",
		"storage.auto.off": "Off. Only you start a cleanup.",
		"storage.stopped.wait": "You can continue the cleanup {when}.",
		"storage.stopped.ready": "You can continue the cleanup now.",
		"storage.stopped.action": "Continue the cleanup",
		"storage.resume.title": "Continue the cleanup?",
		"storage.resume.body.one":
			"The service cannot prove that its earlier removal request ended. It sends the removal of the same {count} file again.",
		"storage.resume.body.other":
			"The service cannot prove that its earlier removal request ended. It sends the removal of the same {count} files again.",
		"storage.resume.risk":
			"Before the removal, the service checks again that nothing uses these files. The earlier request can still arrive later and remove a file with the same content. So the service refuses an upload with the same content as a file of that request, for 24 hours after the new removal request. The 24 hours are a margin and not a proof.",
		"storage.stopped.title": "Cleanup stopped",
		"storage.stopped.body":
			"The service does not know if its last removal finished. To keep your files safe, it removes nothing more. Your notes do not change. A new cleanup cannot start while this state lasts.",
		"storage.stopped.uploads.one":
			"From the stop, the service refuses the upload of an attachment that has the same content as the {count} file that the cleanup selected. The removal request that stopped can still arrive later, and it would remove the new upload. For a file of that request, the refusal ends 24 hours after its last removal request. For another file, it ends with the cleanup. Other uploads work.",
		"storage.stopped.uploads.other":
			"From the stop, the service refuses the upload of an attachment that has the same content as one of the {count} files that the cleanup selected. The removal request that stopped can still arrive later, and it would remove the new upload. For the files of that request, the refusal ends 24 hours after their last removal request. For the other files, it ends with the cleanup. Other uploads work.",
		"storage.usage": "What uses space",
		"storage.usage.notes.help":
			"The database of the service: the text of your notes, their kept versions, the activity history and the other records of the service. At the limit, the service accepts no new content.",
		"storage.usage.attachments.help":
			"Images, PDF files and other files that a note or a kept version uses. They have no limit. Above the warning level, the service tells you that the use is high.",
		"storage.usage.backups.help":
			"The backups that you can download now. A backup has a download for 15 days, and this number does not include an older backup. The cleanup never removes a backup.",
		"storage.usage.limit": "of {limit} limit",
		"storage.usage.warning": "of {limit} warning level",
		"storage.confirm.title": "Free {bytes}?",
		"storage.confirm.removes.one":
			"This removes {count} file that is not in your vault now and that no kept version uses.",
		"storage.confirm.removes.other":
			"This removes {count} files that are not in your vault now and that no kept version uses.",
		"storage.confirm.keeps":
			"Your notes, their history and your backups do not change.",
		"storage.confirm.undo": "You cannot undo this.",
		"storage.confirm.changed":
			"The numbers changed while this window was open. Close it and read them again.",
		"storage.started":
			"The cleanup started. The service continues it by itself.",
		"storage.done": "Cleanup complete. Freed {bytes}.",
		"storage.details": "Details",
		"storage.details.selected": "Files selected for removal",
		"storage.details.selected.value": "{count} ({bytes})",
		"storage.details.request": "Removal",
		"storage.delete.idle": "None",
		"storage.delete.active": "In progress",
		"storage.delete.unknown": "Result unknown",
		"storage.details.step": "Last step",
		"storage.failure.none": "No failure",
		"storage.failure.some": "Failed. The selection stays for the next try.",
		"storage.details.last": "Last cleanup",
		"storage.details.next": "Run the next step now",
		"storage.details.steps":
			"A cleanup runs in small steps: it selects the unused files, then it removes them. The service runs one step each minute.",
		"storage.details.safety":
			"The cleanup looks only at attachment files and never at backups. It never selects a file that arrived less than 24 hours before. It selects a file only when it is not in your vault now, and no kept version and no running backup uses it. It makes this check again immediately before the removal. From the selection until the removal, the service refuses each new upload of the same content.",
		"storage.retry.title": "The storage facts are not available now",
		"storage.retry.body":
			"The service could not count the unused files. This read removed nothing. Try again in a moment.",

		// Measurements
		"measure.title": "Service measurements",
		"measure.fresh": "Up to date",
		"measure.stale": "Old data",
		"measure.freshness.fresh": "up to date",
		"measure.freshness.stale": "old",
		"measure.help": "Help: {subject}",
		"measure.today": "UTC day {day}",
		"measure.today.unknown": "UTC day, date unknown",
		"measure.window.unknown":
			"The service did not say which time this data covers.",
		"measure.window": "UTC day {day}. Recorded from {from} to {to} UTC.",
		"measure.rest": "Sync from the plugin",
		"measure.mcp": "Requests from agents",
		"measure.p95": "Sync response time",
		"measure.p95.help":
			"How fast the service answers the plugin when it asks for changes. The service keeps a limited number of response times for each UTC day. Of each 100 that it kept, 95 were this time or less. The time starts when the request arrives and ends when the response starts. It does not include the download or the work of the plugin. (Technical name: p95 of the feed.)",
		"measure.slots": "Reads in progress",
		"measure.slots.value": "{held} of {limit}",
		"measure.slots.label": "{held} of {limit} reads in progress",
		"measure.slots.unknown": "The number of reads in progress is unknown",
		"measure.slots.help":
			"Reads of your vault that the service does now, of the most that it does at one time. The number is of the service instance that answered this page. Another instance has its own number. (Technical name: read slots.)",
		"measure.history": "History",
		"measure.range": "Range",
		"measure.range.24h": "24 hours",
		"measure.range.7d": "7 days",
		"measure.range.30d": "30 days",
		"measure.history.zone":
			"Hours and days show in the time zone of this device.",
		"measure.history.zone.owner":
			"Hours and days show in the time zone of your Profile ({zone}).",
		"measure.history.empty": "No data in this range yet",
		"measure.history.empty.body":
			"The service keeps one record for each hour that has a request, for {days} days. The history shows here after the next request of a client.",
		"measure.history.failed": "The history did not load.",
		"measure.chart.requests.1": "Requests by hour",
		"measure.chart.requests.6": "Requests for each 6 hours",
		"measure.chart.requests.24": "Requests by day",
		"measure.chart.requests.help":
			"Requests that the service recorded in the time of each bar. The real number can be higher, because the service does not record each request. A place without a bar has no data. That does not mean zero requests.",
		"measure.chart.latency.1": "Sync response time by hour",
		"measure.chart.latency.6": "Sync response time for each 6 hours",
		"measure.chart.latency.24": "Sync response time by day",
		"measure.chart.latency.help":
			"How fast the service answers the plugin when it asks for changes. The line is a time that 95 of each 100 responses of that hour or day did not pass. The faint band above it goes up to the slowest response. Each step of the scale is some times the step below, so short and long times fit in one chart.",
		"measure.series.p95": "Time for 95 of 100 responses",
		"measure.series.max": "Slowest response",
		"measure.series.band": "Up to the slowest response",
		"measure.series.samples": "Responses measured",
		"measure.series.hours": "Hours with data",
		"measure.above.short": "> {value}",
		"measure.above": "above {value}",
		"measure.hour.absent": "No data for this time",
		"measure.hour.unknown": "The stored data of this time is not valid",
		"measure.hour.noFeed": "No sync response in this time",
		"measure.chart.keys": "{title}. Use the arrow keys to read one bar.",
		"measure.chart.table": "{title}: times with data",
		"measure.chart.legend": "Series of {title}",
		"measure.readout.requests":
			"{hour}: plugin {rest}, agents {mcp}, total {total}",
		"measure.readout.latency":
			"{hour}: 95 of 100 responses {p95}, slowest {max}, {samples} responses",
		"measure.readout.within": "took {value} or less",
		"measure.readout.over": "took more than {value}",
		"measure.readout.state": "{hour}: {state}",
		"measure.readout.hours": "{text}, hours with data: {hours}",
		"measure.column.hour": "Time",
		"measure.chart.clients": "Requests by client",
		"measure.chart.clients.help":
			"Requests of each client in the range. The service names at most {limit} clients in one hour and adds the requests of the others to “Other clients”.",
		"measure.chart.clients.week":
			"This chart shows the last {days} days. The service gives client counts for at most {days} days.",
		"measure.chart.clients.empty": "No client made a request in this range.",
		"measure.chart.clients.failed": "The client counts did not load.",
		"measure.clients.unnamed": "Other clients",
		"measure.clients.split": "Plugin {rest} · Agents {mcp}",
		"measure.storage.of": "{value} of {limit}",
		"measure.database": "Notes and history",
		"measure.database.help":
			"Size of the database that holds your notes and their history, read when this page loaded.",
		"measure.database.help.limit":
			"{text} The bar shows the size as a part of the limit of the service.",
		"measure.blobs": "Attachments",
		"measure.blobs.help":
			"Size of the attachments that a note or a kept version uses. Each attachment counts one time. This is not the size of the whole file storage. The service has no limit for it.",
		"measure.unknownReason": "Unknown ({reason})",
		"measure.clients": "Clients of the UTC day",
		"measure.column.total": "Total",
		"measure.column.lastFeed": "Last sync",
		"measure.column.interval": "Time between syncs",
		"measure.interval.help":
			"The shortest time between two sync requests of this client in this UTC day was {min}. The longest time was {max}.",
		"measure.interval.subject": "{column}, {client}",
		"measure.lastFeed.short": "last sync",
		"measure.interval.unknown.help":
			"The service needs two sync requests of this client in this UTC day to calculate this time.",
		"measure.interval.outOfOrder":
			"Some sync requests of this client arrived out of order, so the service cannot calculate this time.",
		"measure.clients.empty":
			"No client has a recorded request in this UTC day. That does not mean zero requests.",
		"measure.diag": "Diagnostics",
		"measure.diag.span": "{from} to {to}",
		"measure.diag.window": "Day",
		"measure.diag.observed": "Recorded",
		"measure.diag.coverage": "Coverage",
		"measure.diag.requests": "Request data",
		"measure.diag.latency": "Response time data",
		"measure.diag.state": "{status}, {freshness}",
		"measure.diag.samples": "Response times kept",
		"measure.samples.value": "{count} of {total}",
		"measure.samples.capped": "The daily limit removed older response times.",
		"measure.samples.open": "The daily limit removed no response time.",
		"measure.diag.sampleSpan": "First and last response time",
		"measure.diag.isolate": "Service instance",
		"measure.diag.slots": "Reads at one time",
		"measure.diag.slots.value":
			"{active} in use, {available} free, limit {limit}",
		"measure.diag.deadline": "Longest time of one read",
		"measure.diag.expired": "Reads that reached that time",
		"measure.diag.leases": "Reads not yet complete",
		"measure.diag.leases.value": "Plugin {rest}, agents {mcp}",
		"measure.diag.oldest": "Oldest read of the plugin",
		"measure.diag.oldest.value": "{route}, {age}",
		"measure.diag.none": "None",
		"measure.diag.bytes": "Working memory in reserve",
		"measure.diag.bytes.value": "Plugin reads {rest}, other requests {shared}",
		"measure.diag.reclaimed":
			"Late reads whose memory was released ({grace} of extra time)",
		"measure.json": "Raw data (JSON)",
		"measure.view": "View",
		"measure.view.charts": "Charts",
		"measure.view.table": "Table",
		"measure.table": "History by hour",
		"measure.table.hour": "Hour",
		"measure.table.clients.count.one": "{count} client",
		"measure.table.clients.count.other": "{count} clients",
		"measure.table.clients.more": "{count} or more",
		"measure.table.clients.moreCount.one": "{count} or more clients",
		"measure.table.clients.moreCount.other": "{count} or more clients",
		"measure.table.clients.week":
			"The service gives the clients of the last {days} days only.",
		"measure.table.clients.none": "No client made a request in this hour.",
		"measure.table.p95.short": "response",
		"measure.table.requests": "Only hours with requests",
		"measure.table.count": "Hours {from} to {to} of {total}",
		"measure.table.empty.filtered": "No recorded hours match.",
		"measure.table.empty.page": "No older hour in this range.",
		"measure.table.absent": "No data",
		"measure.table.noFeed": "No response",
		"measure.table.unavailable": "Not available",
		"measure.table.newest": "Newest",
		"measure.table.detail.title": "{start} to {end}",
		"measure.table.detail.numbers": "Numbers of this hour",
		"measure.table.detail.total": "Total requests",
		"measure.table.atMost": "≤ {value}",
		"measure.table.p95.help":
			"Of each 100 sync responses of the hour, 95 were ready in this time or less. The time starts when the request arrives and ends when the response starts.",
		"measure.table.clients.newer":
			"The client counts of this hour are from a newer read than its totals. They show after the next update.",
		"measure.table.detail.buckets": "Sync responses by time",
		"measure.table.detail.gone": "This hour left the selected range.",
		"measure.table.bucket.first": "Up to {to}",
		"measure.table.bucket.middle": "Above {from}, up to {to}",
		"measure.table.bucket.last": "Above {from}",

		// Memory
		"memory.lead":
			"What your agents remember: the projects, the agents that have access and the limits.",
		"memory.tabs": "Memory sections",
		"memory.tab.projects": "Projects",
		"memory.tab.machines": "Agents",
		"memory.tab.recall": "Search by meaning",
		"memory.tab.health": "Health",
		"memory.general": "General memory",
		"memory.import": "Import",
		"memory.import.count": "Import ({count})",
		"memory.import.note":
			"Import brings the memories of another tool into Vaultwire. An agent puts each memory in a list for one project. Agents do not read an item of that list. Open a project to examine its items, then publish or discard each one.",
		"memory.import.arrive":
			"To import, ask an agent that has the Vaultwire memory plugin to import the memory of another tool. Its items then wait here for you. An item that you do not publish expires.",
		"memory.import.row.one": "{count} imported item",
		"memory.import.row.other": "{count} imported items",
		"memory.staged": "Imported items",
		"memory.staged.short": "Imported",
		"memory.totals": "Memory totals",
		"memory.help.alias":
			"A repository address is where a repository is, for example github.com/you/notes. A project can have more than one, for example after you rename the repository. Agents find the project by each active repository address. (Technical name: alias.)",
		"memory.help.staged":
			"A memory that an agent brought from another tool and that waits for you. It is not memory yet: agents do not read it before you publish it. (Technical name: staged item.)",
		"memory.help.general":
			"General memory holds what applies to all your projects. Agents with permission to read memories find these memories in each project.",
		"memory.search": "Search by project or repository address",
		"memory.search.none": "No project matches this search.",
		"memory.search.count": "The list shows {shown} of {total} projects.",
		"memory.row.actions": "Actions: {path}",
		"memory.row.aliases.one": "{count} repository address",
		"memory.row.aliases.other": "{count} repository addresses",
		"memory.row.grants.one": "{count} agent permission",
		"memory.row.grants.other": "{count} agent permissions",
		"memory.projects.note":
			"A project is the memory of one repository. While a project is suspended, its agents cannot read or save its memories.",
		"memory.projects.empty": "No memory projects.",
		"memory.column.project": "Project",
		"memory.column.grants": "Agent permissions",
		"memory.column.aliases": "Repository addresses",
		"memory.state.active": "Active",
		"memory.state.suspended": "Suspended",
		"memory.state.withdrawn": "Removed",
		"memory.suspend": "Suspend project",
		"memory.resume": "Resume project",
		"memory.suspend.done": "Project suspended.",
		"memory.resume.done": "Project resumed.",
		"memory.delete": "Delete project",
		"memory.delete.title": "Delete the project {path}?",
		"memory.delete.body":
			"This deletes {path}, its repository addresses and its imported items that wait for your review. You cannot undo this.",
		"memory.delete.confirm": "Confirm: delete project",
		"memory.delete.done": "Project deleted.",
		"memory.withdraw.label": "Remove repository address {alias}",
		"memory.withdraw.title": "Remove the repository address {alias}?",
		"memory.withdraw.body":
			"Agents no longer find {path} by {alias}. An agent that got its permission through this repository address loses that permission.",
		"memory.withdraw.confirm": "Confirm: remove repository address",
		"memory.withdraw.done": "Repository address removed.",
		"memory.machines.note":
			"Each row is one permission of an agent to use memory. Remove the access of an agent that you no longer use.",
		"memory.machines.empty": "No agent has a permission to use memory.",
		"memory.column.role": "What it does",
		"memory.column.lastUsed": "Last used",
		"memory.column.capture": "Allow to save",
		"memory.column.recall": "Allow to read",
		"memory.noProject": "No project",
		"memory.created": "Permission approved {time}",
		"memory.switch.capture": "Allow {name} to save memories",
		"memory.switch.recall": "Allow {name} to read memories",
		"memory.switch.done": "The permission changed.",
		"memory.revoke.label": "Remove access of {name}",
		"memory.revoke.body":
			"{name} loses all its permissions: for agent memory and for your vault. To connect again, it must ask for access and you must approve it.",
		"memory.recall.note":
			"An agent finds memories by their meaning, not only by their words. This limit is a safety limit for the searches by meaning. Above the limit, agents find memories by their words only.",
		"memory.budget.default":
			"Default limit: {daily} searches per day, {monthly} per month.",
		"memory.budget.owner":
			"Limit that you set: {daily} searches per day, {monthly} per month.",
		"memory.budget.off": "The search by meaning is off.",
		"memory.use.none": "Use: not counted yet.",
		"memory.use.counts":
			"Use: {today} searches today, {month} this month. The service also prepares memories for this search, with the same limits. It keeps {reserve} of that monthly preparation for repairs.",
		"memory.budget.daily": "Searches per UTC day",
		"memory.budget.monthly": "Searches per UTC month",
		"memory.budget.confirmZero": "Confirm a limit of zero",
		"memory.budget.save": "Save limit",
		"memory.budget.done": "Limit saved.",
		"memory.issues": "Problems",
		"memory.issues.note":
			"Some problems close by themselves, after a later check or a later save is successful. When a problem names a file, correct, move or delete that file in Obsidian. The text of each problem says what to do.",
		"memory.issues.empty": "No open problems.",
		"memory.issues.firstSeen": "First seen {time}",
		"memory.conflicts": "Conflicts",
		"memory.conflicts.note":
			"A conflict is a memory that has two versions: an agent replaced it after another change. Both versions stay in your vault. Compare them in Obsidian, then mark the conflict as resolved.",
		"memory.conflicts.empty": "No open conflicts.",
		"memory.conflicts.opened": "{project}, opened {time}",
		"memory.conflicts.resolve": "Mark as resolved",
		"memory.conflicts.resolve.label": "Mark as resolved: {path}",
		"memory.conflicts.done": "Conflict marked as resolved.",
		"memory.quarantine": "Files set aside",
		"memory.quarantine.note":
			"Files that are set aside from agent memory, in their own folder. Agents never read these files.",
		"memory.quarantine.empty": "No files set aside.",
		"memory.quarantine.more": "The folder has more files than this list shows.",

		// Memory issues
		"issue.capacity.capture":
			"Agents cannot save new memories in {project}: {reason}",
		"issue.capacity.replace":
			"Agents cannot replace memories in {project}: {reason}",
		"issue.capacity.limit":
			"Agents cannot save new memories in {project}. It is at a limit that this console does not know ({limit}).",
		"issue.capacity.database": "the database of your vault is full.",
		"issue.capacity.vault_files": "the vault is at its file limit.",
		"issue.capacity.pilot_files": "the memory folder is at its file limit.",
		"issue.capacity.active_entries":
			"the project is at its limit of memories. Delete memories that you do not need.",
		"issue.capacity.archive":
			"the project is at its limit of replaced memories.",
		"issue.capacity.conflicts":
			"the project has too many open conflicts. Resolve a conflict first. This problem closes after the next successful replacement.",
		"issue.capacity.reconcile": "the database has no space for a repair.",
		"issue.oversized":
			"A memory note is larger than 4,096 bytes, so agents do not get it: {subject}. Make the note shorter in Obsidian.",
		"issue.invalid":
			"The service cannot read the format of a memory note, so agents do not get it: {subject}. Correct the note in Obsidian, or delete it.",
		"issue.mismatch":
			"A memory note has data that does not agree with the records of the service, so agents do not get it: {subject}. Restore an earlier version of the note in Obsidian, or delete the note.",
		"issue.misnamed":
			"A memory note has a file name that does not match its memory ID, so agents do not get it: {subject}. Give the file the name of its memory ID in Obsidian.",
		"issue.duplicate":
			"A memory note repeats another memory, so agents do not get it: {subject}. Delete this note in Obsidian, or change its text.",
		"issue.unbound":
			"A file in a memory folder is not a memory of the service, so agents do not get it: {subject}. Move it out of the memory folder in Obsidian, or delete it.",
		"issue.inactive":
			"A file is in the place of a memory that is no longer in use, and agents do not get it: {subject}. Move it out of the memory folder in Obsidian, or delete it.",
		"issue.index_debt":
			"A memory is not yet ready for the search by meaning, so agents find it by its words only: {subject}. This problem closes after the next change to that memory.",
		"issue.projection_error":
			"The service could not process a change to {subject}. It tries again by itself.",
		"issue.configuration":
			"The service has no value for the setting {subject}, so it records no memory. Set this value in the configuration of the service.",
		"issue.issue_overflow":
			"More problems are open than the service records. Correct the problems of this list first.",

		// Memory records
		"records.title": "Memories",
		"records.count.one": "{label}: {count} memory, newest first.",
		"records.count.other": "{label}: {count} memories, newest first.",
		"records.reads": "This text is what an agent reads.",
		"records.limit": "Select at most 64 memories at a time.",
		"records.suspended":
			"This project is suspended, so agents get none of these memories. Resume the project to delete memories.",
		"records.incomplete":
			"The list is not complete. The service checks the notes again by itself. Open the page later.",
		"records.suppressed.one":
			"Agents do not get {count} more memory. The problems on the Memory page say why.",
		"records.suppressed.other":
			"Agents do not get {count} more memories. The problems on the Memory page say why.",
		"records.empty": "No memories.",
		"records.column.memory": "Memory",
		"records.column.learned": "Learned",
		"records.column.writer": "Last saved by",
		"records.column.id": "Memory ID",
		"records.select": "Select: {condition}",
		"records.detail.gone":
			"This memory is no longer in the list. It was deleted or replaced.",
		"records.detail.select": "Select for deletion",
		"records.detail.unselect": "Remove from the selection",
		"records.detail.absent.project": "This memory is not in this project.",
		"records.detail.absent.general": "This memory is not in general memory.",
		"records.project.id": "Project ID",
		"records.project.copy": "Copy",
		"records.project.copy.label": "Copy the project ID",
		"records.project.copied": "The project ID is in the clipboard.",
		"records.project.refused":
			"The browser did not allow the copy. Select the ID and copy it.",
		"records.meta": "{kind} · learned {time} · last saved by {writer}",
		"records.preview": "Preview the deletion",
		"records.selected.one": "{count} memory selected",
		"records.selected.other": "{count} memories selected",
		"records.delete.title.one": "Delete {count} memory?",
		"records.delete.title.other": "Delete {count} memories?",
		"records.delete.selected": "Selected memories",
		"records.delete.effects": "What happens",
		"records.delete.effect1":
			"Agents stop getting these memories at once. A session that already got one keeps it until that session ends.",
		"records.delete.effect2":
			"The notes leave the vault and your synced devices.",
		"records.delete.effect3":
			"The history keeps the old text for about 30 days. You can restore a note in that time. A restored note is text only: agents do not get it again.",
		"records.delete.effect4":
			"The same fact with the same words is not saved again. An agent can save it with other words.",
		"records.delete.confirm.one": "Delete {count} memory from {label}",
		"records.delete.confirm.other": "Delete {count} memories from {label}",
		"records.deleted.one": "Deleted {count} memory.",
		"records.deleted.other": "Deleted {count} memories.",

		// Memory import
		"import.more": "{count} more imported items.",
		"import.empty": "No imported items.",
		"import.meta":
			"{kind} · From: {origin} · The agent suggests: {hint} · Client: {client} · Expires: {time}",
		"import.destination": "Destination",
		"import.destination.for": "Destination of: {condition}",
		"import.destination.project": "Project",
		"import.destination.general": "General memory",
		"import.destination.discard": "Discard",
		"import.preview": "Preview import",
		"import.selected.one": "{count} item selected",
		"import.selected.other": "{count} items selected",
		"kind.device": "Device",
		"kind.agent": "Agent",
		"kind.app": "App",
		"import.effect.published_project":
			"The item becomes a memory of the project.",
		"import.effect.published_general":
			"The item becomes a general memory, for all projects.",
		"import.effect.discarded":
			"The item is deleted. It does not become a memory.",
		"import.effect.duplicate":
			"Already a memory. The item is not published again. It only leaves this list.",
		"import.effect.retired":
			"This memory was in use before and is not now. The item is not published. It only leaves this list.",
		"import.confirmGeneral":
			"I approve the publication to general memory. Agents with permission to read memories find these memories in each project.",
		"import.confirm": "Confirm import",
		"import.back": "Change the selection",
		"import.published":
			"Published {project} to the project and {general} to general memory. {duplicate} were already memories, {retired} were no longer in use and {discarded} were discarded.",

		// Appearance
		"profile.lead": "Your preferences and the view options of this device.",
		"appearance.theme": "Theme",
		"appearance.theme.system": "Match the system",
		"appearance.theme.system.note":
			"Nox on a dark system, Alba on a light system.",
		"appearance.view": "Device view",
		"appearance.view.note": "The Overview shows your devices in this view.",
		"appearance.language": "Language",
		"error.unknown":
			"The console did not get the result of this change. The change is possibly complete.",
		"error.unknown.wait":
			"The console reads the current data now. You can make a change after that read.",
		"error.unknown.current":
			"This screen now shows the current data. Examine it before you decide again.",
		"session.unknown":
			"The console could not read the service data, so it does not know if agent memory is on. It tries again by itself.",
		"overview.unread.none":
			"No item needs attention in the data that loaded. The console did not read {list}.",
		"overview.unread.more":
			"This list is possibly not complete. The console did not read {list}.",
		"overview.unread.clients": "the registered clients",
		"overview.unread.clientPages": "the clients after the first {count}",
		"overview.unread.exports": "the backups",
		"overview.unread.memory": "the state of agent memory",
		"overview.part.failed": "This part did not load.",
		"overview.devices.emptyPage":
			"No device is among the first {count} clients.",
		"measure.status.observed": "Measured",
		"measure.status.unknown": "Unknown",
		"measure.coverage.partial": "Partial",
		"measure.coverage.complete": "Complete",
		"measure.coverage.unknown": "Unknown",
		"measure.reason.not_observed": "not measured yet",
		"measure.reason.invalid_state": "data not valid",
		"measure.reason.storage_error": "storage error",
		"storage.phase.idle": "Not running",
		"storage.phase.marking": "Selecting files",
		"storage.phase.deleting": "Removing files",
		"backups.kind.export_storage_unavailable":
			"The backup storage was not available.",
		"backups.kind.export_limit_exceeded":
			"The backup was larger than its limit.",
		"backups.kind.export_source_unavailable":
			"The vault data was not available.",
		"backups.kind.export_capture_failed":
			"The service could not read the vault for the backup.",
		"backups.kind.export_stalled":
			"The backup made no progress for 6 hours, and the service stopped it.",
		"backups.kind.export_no_database_space":
			"The database had no room to prepare the backup. Delete files that you do not need.",
		"backups.kind.unknown": "The service gave no cause.",
		"memory.role.recall": "Reads memories. It cannot save them.",
		"memory.role.adapter": "Reads and saves memories",
		"memory.role.importer":
			"Imports memories only. It cannot read or save them, and the two switches do not change that.",
		"memory.kind.decision": "Decision",
		"memory.kind.convention": "Convention",
		"memory.kind.incident": "Incident",
		"memory.kind.procedure": "Procedure",
		"memory.review.changed":
			"The state of agent memory changed after this confirmation opened, so the console sent nothing new. Close this window, examine the current state, then decide again.",
		"records.review.changed":
			"One or more of these memories changed after this preview opened. Close this window, examine the current list, then select again.",
		"import.review.changed":
			"The items changed after this preview opened. Go back to the list, examine it, then select again.",
		"clients.remove.changed":
			"The permissions of this client changed after this confirmation opened. Close this window and examine the client again.",
		"memory.budget.invalid":
			"Write a whole number from 0 through 1000000 in each field. An empty field is not zero.",
		"memory.budget.order":
			"The daily limit cannot be larger than the monthly limit.",
		"clients.late.failed": "{name}: the change failed. {reason}",
		"clients.busy.running":
			"A change of {name} runs now. You can change this client when it ends.",
		"clients.busy.unverified":
			"The result of a change of {name} is not known yet. The console reads the data again. You can change this client after that.",
		"clients.late.done": "{name}: {done}",
		"import.suspended.title": "The project is suspended",
		"import.suspended.memory": "Open Memory to resume the project",
		"session.retry": "Read the service data again",
		"error.mismatch":
			"The console and the service have different versions. Reload the page to get the current console.",
		"error.not_sent.busy":
			"Another tab of this browser was busy with a change, so the console did not send this one. Nothing changed. Try again.",
		"error.not_sent.lock":
			"The browser did not let the console send the change. Nothing changed. Try again.",
		"error.client_changed":
			"The client changed after you read it. Nothing changed. Examine the client and decide again.",
		"state.mismatch.title":
			"The console and the service have different versions",
		"state.mismatch.body":
			"The service gave an answer that this console does not know. Reload the page to get the current console.",
		"state.mismatch.reload": "Reload the page",
		"change.waiting":
			"A change in another tab of this browser runs now. Your change waits for it.",
		"clients.review.changed":
			"This client changed after you opened this window. Close the window and examine the client again.",
		// Activity
		"nav.activity": "Activity",
		"activity.lead":
			"Each change of your vault, newest first: who made it and when. The history keeps a change for about 30 days.",
		"activity.filters": "Filters",
		"activity.filter.client": "Made by",
		"activity.filter.client.all": "All clients",
		"activity.filter.folder": "Folder",
		"activity.filter.query": "Name or folder contains",
		"activity.filter.active.one": "{count} active",
		"activity.filter.active.other": "{count} active",
		"activity.filter.results.one": "{count} change on this page.",
		"activity.filter.results.other": "{count} changes on this page.",
		"activity.filter.clear": "Clear filters",
		"activity.list": "Changes",
		"activity.column.change": "Note or file",
		"activity.column.operation": "Change",
		"activity.column.time": "Time",
		"activity.op.put": "Created or edited",
		"activity.op.delete": "Deleted",
		"activity.op.rename": "Moved or renamed",
		"activity.from": "Earlier name and folder",
		"activity.path.hidden": "Hidden characters show as codes",
		"activity.filter.hidden":
			"The filter “{field}” holds characters that do not show: {value}",
		"activity.filter.refused":
			"The service did not accept these filters. Change a filter.",
		"activity.diff.ending.added":
			"The new text ends with a line break. The old text did not.",
		"activity.diff.ending.removed":
			"The new text has no line break at its end. The old text had one.",
		"activity.empty": "The history has no change.",
		"activity.empty.filtered": "No change matches these filters.",
		"activity.range.empty":
			"No change matches in this part of the history. Older changes exist. Select Search older changes.",
		"activity.range.short":
			"The service searched one part of the history. Older changes can match. Select Search older changes.",
		"activity.range.next": "Search older changes",
		"activity.newest": "Newest changes",
		"activity.total.newest": "Newest change",
		"activity.total.oldest": "Oldest change",
		"activity.total.newest.short": "Newest",
		"activity.total.oldest.short": "Oldest",
		"activity.floor":
			"This is the oldest change that the history keeps. Older changes are no longer kept.",
		"activity.detail.title": "Change {seq}",
		"activity.detail.facts": "Details of the change",
		"activity.detail.revision": "Version",
		"activity.detail.kind": "Content",
		"activity.kind.text": "Text",
		"activity.kind.blob": "Attachment or large note",
		"activity.detail.sequence": "Change number",
		"activity.detail.notKept": "Not kept",
		"activity.detail.gone":
			"This change is not in the history. The history keeps a change for about 30 days.",
		"activity.detail.failed": "The details did not load.",
		"activity.diff.title": "Text change",
		"activity.diff.summary": "Added lines: {added}. Removed lines: {removed}.",
		"activity.diff.legend": "A line with + is new. A line with − was removed.",
		"activity.diff.lines": "Changed lines",
		"activity.diff.added": "Added",
		"activity.diff.removed": "Removed",
		"activity.diff.created": "This change created the note. Each line is new.",
		"activity.diff.deleted":
			"This change deleted the note. These lines were its last text.",
		"activity.diff.renamed_only":
			"This change moved the note or gave it a new name. The text did not change.",
		"activity.diff.binary":
			"The service keeps this version as a file without text lines: an attachment, or a note larger than 1 MB. The console shows no text change for it.",
		"activity.diff.too_large":
			"A text of this change is too large, so the console does not show it.",
		"activity.diff.predecessor_pruned":
			"The history no longer keeps the text before this change, so the console cannot compare.",
		"activity.diff.revision_pruned":
			"The history no longer keeps the text of this change.",
		"activity.diff.already_absent":
			"This change deleted a note that had no content. No text changed.",
		"activity.diff.identical": "The two texts are equal.",
		"activity.diff.same_lines":
			"Each line is equal. Only the end of the text changed.",
		"activity.diff.empty": "The text is empty.",
		"activity.diff.too_many":
			"The note changed. It has too many different lines to compare here: {before} lines before and {after} lines after.",
		"activity.diff.cut":
			"The view shows the first {shown} lines. {cut} more lines do not show.",
		"activity.diff.skipped.one": "{count} line without change",
		"activity.diff.skipped.other": "{count} lines without change",
		"overview.activity": "Latest changes",
		"overview.activity.all": "All activity",
		// Overview charts (OAB-127.13)
		"overview.requests.sum":
			"Last 24 hours: {rest} sync requests from the plugin and {mcp} requests from agents, in the hours with data.",
		"overview.requests.newest": "The newest hour with data starts at {time}.",
		"form.laptop": "Computer",
		"form.phone": "Phone",
		"form.tablet": "Tablet",
		"form.device": "Other device",
		"form.agent": "Agent",
		"form.app": "App",
		"form.unknown": "Unknown kind",
		"common.bytes": "{value} B",
		"common.kilobytes": "{value} kB",
		"profile.account": "Account preferences",
		"profile.account.note": "Saved in your account, the same on each device.",
		"profile.account.unread": "Your account preferences did not load.",
		"profile.language.auto": "Browser language",
		"profile.zone": "Time zone",
		"profile.zone.note":
			"Each date and time of the console shows in this time zone.",
		"profile.zone.count.one": "{count} time zone.",
		"profile.zone.count.other": "{count} time zones.",
		"profile.zone.device": "Same as this device ({zone})",
		"profile.zone.none": "No time zone matches «{query}».",
		"profile.device": "This device",
		"profile.device.note": "Saved in this browser only.",
		"profile.zone.unknown":
			"This browser does not know this time zone. It shows the device time.",
		"profile.note.stale":
			"Another device changed your preferences first. Your change was not saved. The console reads the current value now.",
		"profile.note.unread":
			"The console could not read the stored value. {reason}",
		"profile.note.reread": "Read again",
		"profile.note.saving": "Saving…",
		"profile.note.saved": "Saved",
		"profile.note.savedHere": "Saved in this browser",
		"profile.note.elsewhere":
			"Another device changed your preferences first. Your change was not saved, and this shows the current value.",
		"profile.note.checking":
			"The service did not confirm the save. The console reads the stored value now.",
		"profile.note.unconfirmed":
			"The service did not confirm the save. This shows the stored value.",
		"profile.note.failed": "Not saved. {reason}",
		"measure.lead":
			"How much your devices and your agents use the service, and how fast the service answers.",
		"measure.rest.help":
			"Requests that the Vaultwire plugin of your devices sent to sync your notes, since 00:00 UTC. The real number can be higher, because the service does not record each request. This is not a billing number. (Technical name: REST requests.)",
		"measure.mcp.help":
			"Requests that your agents and apps sent to read or change your notes, since 00:00 UTC. The real number can be higher, because the service does not record each request. This is not a billing number. (Technical name: MCP requests.)",
		"measure.short.rest": "Plugin",
		"measure.short.mcp": "Agents",
		"measure.diag.window.help":
			"The UTC day that the numbers of this page cover.",
		"measure.diag.observed.help":
			"The part of the UTC day that the recorded numbers cover.",
		"measure.diag.coverage.help":
			"Partial: the service did not record each request of the day, so a real number can be higher. Complete: the service recorded each request. Unknown: the service cannot tell.",
		"measure.diag.requests.help":
			"If the service has the request counts, and if they are up to date.",
		"measure.diag.latency.help":
			"If the service has the sync response times, and if they are up to date. (Technical name: latency of the feed.)",
		"measure.diag.samples.help":
			"The service keeps a limited number of response times for each UTC day. The sync response time comes from the ones that it kept.",
		"measure.diag.sampleSpan.help":
			"The time of the oldest and of the newest response time that the service kept.",
		"measure.diag.isolate.help":
			"The service runs as one or more instances. The numbers below are of the instance that answered this page. They start again when that instance restarts. (Technical name: Worker isolate.)",
		"measure.diag.slots.help":
			"How many reads of your vault this instance does at one time, and how many more it can start now. (Technical name: read slots.)",
		"measure.diag.deadline.help":
			"The longest time that one read can use its place. After this time, the place is free for another read.",
		"measure.diag.expired.help":
			"How many reads used all of that time since this instance started. A number that grows shows slow reads.",
		"measure.diag.leases.help":
			"Reads that started and did not yet end, by their origin: the plugin or the agents. (Technical name: REST and MCP leases.)",
		"measure.diag.oldest.help":
			"The read of the plugin that started first and did not yet end, with its route in the service and its age.",
		"measure.diag.bytes.help":
			"Working memory that this instance holds for the requests in progress. The first number is for the reads of the plugin. The second number is shared by the requests of agents and by writes. This is not the memory of your agents.",
		"measure.diag.reclaimed.help":
			"Reads that did not end in the longest time plus this extra time. The service released the working memory that it held for them. It did not stop these reads.",
		"common.minutes": "{value} min",
		"common.hours": "{value} h",
		"measure.short.p95": "Response time",
		"error.import_capacity.database":
			"The import stopped: the database of your vault is full. Nothing changed.",
		"error.import_capacity.vault_files":
			"The import stopped: the vault is at its file limit. Nothing changed.",
		"error.import_capacity.pilot_files":
			"The import stopped: the memory folder is at its file limit. Nothing changed.",
		"error.import_capacity.active_entries":
			"The import stopped: the project is at its limit of memories. Nothing changed. Delete memories that you do not need, or select fewer items.",
		"error.import_capacity.note_bytes":
			"The import stopped: one item is too large to be a memory. Nothing changed. Discard that item, then try again.",
		"common.days": "{value} d",
		"common.daysHours": "{days} d {hours} h",
	},
	{
		es: {
			"app.title": "Vaultwire · Consola del propietario",
			"app.name": "Consola del propietario",
			"app.noscript": "La consola del propietario necesita JavaScript.",
			"app.skip": "Ir al contenido",
			"nav.label": "Menú principal",
			"nav.overview": "Resumen",
			"nav.clients": "Clientes",
			"nav.measurements": "Mediciones",
			"nav.backups": "Copias de seguridad",
			"nav.storage": "Almacenamiento",
			"nav.memory": "Memoria",
			"nav.profile": "Perfil",
			"nav.open": "Abrir el menú",
			"nav.close": "Cerrar el menú",
			"service.label": "Servicio",
			"service.host": "Dirección",
			"service.worker": "Versión",
			"live.updated": "Actualizado a las {time}",
			"live.updating": "Actualizando",
			"live.offline": "Sin conexión. Datos de las {time}.",
			"live.stale": "Sin actualizar desde las {time}.",
			"common.unknown": "Desconocido",
			"common.never": "Nunca",
			"common.cancel": "Cancelar",
			"common.close": "Cerrar",
			"common.retry": "Intentar de nuevo",
			"common.working": "En curso…",
			"common.nextPage": "Página siguiente",
			"common.previous": "Anterior",
			"common.next": "Siguiente",
			"common.rows": "Filas por página",
			"common.paging": "Páginas",
			"common.help": "Ayuda: {label}",
			"common.pageTotals": "Totales de esta página",
			"common.active": "Activo",
			"common.revoked": "Acceso retirado",
			"common.actions": "Acciones",
			"common.state": "Estado",
			"common.underTenthMb": "menos de 0,1 MB",
			"common.megabytes": "{value} MB",
			"common.gigabytes": "{value} GB",
			"common.milliseconds": "{value} ms",
			"common.seconds": "{value} s",
			"common.minutesSeconds": "{minutes} min {seconds} s",
			"common.hoursMinutes": "{hours} h {minutes} min",
			"common.utc": "{value} UTC",

			"state.loading": "Cargando…",
			"state.error.title": "Los datos no cargaron",
			"state.error.body":
				"El servicio no respondió a esta solicitud. Tus datos no cambiaron. Inténtalo de nuevo.",
			"state.unavailable.title": "El servicio no está disponible ahora",
			"state.unavailable.body":
				"El servicio no pudo completar esta lectura. Espera un momento e inténtalo de nuevo.",
			"state.offline.title": "No tienes conexión",
			"state.offline.body":
				"La consola no puede conectarse al servicio. Revisa tu conexión e inténtalo de nuevo.",
			"state.session.title": "Tu sesión terminó",
			"state.session.body":
				"Cloudflare Access pide un nuevo inicio de sesión. Recarga la página para entrar otra vez.",
			"state.session.reload": "Recargar e iniciar sesión",
			"state.notFound.title": "Esta página no existe",
			"state.notFound.body": "Elige una sección en el menú.",
			"state.forbidden.title": "El servicio rechazó esta lectura",
			"state.forbidden.body":
				"La cuenta con la que entraste no es la propietaria de esta bóveda. Entra con la cuenta del propietario.",

			"error.unauthorized":
				"Tu sesión terminó. Recarga la página para entrar otra vez.",
			"error.forbidden": "El servicio rechazó la solicitud.",
			"error.not_found": "El elemento ya no existe.",
			"error.unavailable":
				"El servicio no está disponible ahora. Inténtalo de nuevo en un momento.",
			"error.invalid_form":
				"La solicitud no era válida. Nada cambió. Recarga la página e inténtalo de nuevo.",
			"error.csrf_rejected":
				"El servicio no aceptó esta solicitud desde esta página. Recarga la página e inténtalo de nuevo.",
			"error.invalid_client_name": "Escribe un nombre de 1 a 80 caracteres.",
			"error.client_not_found": "El cliente ya no existe.",
			"error.client_removal_blocked":
				"Todavía no puedes eliminar este cliente. Tiene un permiso activo, o el retiro de su acceso no está completo. Primero elige Retirar acceso.",
			"error.oauth_cleanup_unavailable":
				"El servicio no pudo retirar el acceso ahora. El cliente todavía tiene acceso. Inténtalo de nuevo en un momento.",
			"error.invalid_action":
				"El servicio no aceptó esta solicitud. Recarga la página e inténtalo de nuevo.",
			"error.invalid_budget":
				"Escribe números enteros de 0 a 1000000. El límite diario no puede superar el mensual.",
			"error.confirm_zero_required":
				"Confirma el límite cero. Con cero, los agentes encuentran los recuerdos solo por sus palabras.",
			"error.alias_gone":
				"Esta dirección de repositorio ya no está activa. Examina el proyecto otra vez.",
			"error.project_gone": "El proyecto ya no existe.",
			"error.grant_gone":
				"Este permiso ya no existe. Examina la lista otra vez.",
			"error.conflict_gone":
				"El conflicto ya no está abierto. Examina la lista otra vez.",
			"error.memory_state_unavailable":
				"El servicio no pudo leer el estado de la memoria de agentes. Inténtalo de nuevo en un momento.",
			"error.project_in_use":
				"No puedes eliminar este proyecto ahora. Un agente tiene un permiso para él, o tiene un conflicto abierto, o tiene o tuvo recuerdos. Retira el acceso de sus agentes y resuelve sus conflictos, e inténtalo de nuevo. No puedes eliminar un proyecto que tiene o tuvo recuerdos: suspéndelo.",
			"error.stale_revision":
				"El estado de la memoria de agentes cambió. Examínalo e inténtalo de nuevo.",
			"error.invalid_selection": "Selecciona de 1 a 64 recuerdos.",
			"error.form_used":
				"Este formulario ya se usó o es muy antiguo, así que no eliminó nada. Selecciona los recuerdos otra vez.",
			"error.project_suspended":
				"El proyecto está suspendido, así que no se eliminó nada. Reanuda el proyecto para eliminar recuerdos.",
			"error.records_changed":
				"Algunos de estos recuerdos cambiaron o ya se eliminaron. La lista muestra los recuerdos actuales.",
			"error.import_invalid":
				"Selecciona de 1 a 25 elementos. Para publicar en la memoria general, marca también su aprobación.",
			"error.import_form_used":
				"Este formulario venció o ya se usó. Selecciona los elementos otra vez.",
			"error.import_suspended":
				"El proyecto está suspendido. Nada cambió. Reanuda el proyecto en Memoria e inténtalo de nuevo.",
			"error.import_changed":
				"La selección cambió, venció o ya se procesó. Examina la lista actual.",
			"error.import_capacity":
				"La importación se detuvo en un límite del servicio. Nada cambió.",
			"error.blob_gc_unavailable":
				"La limpieza no está disponible ahora. Los archivos seleccionados siguen seleccionados. Inténtalo de nuevo en un momento.",
			"error.offline":
				"No tienes conexión. Nada cambió. Inténtalo de nuevo cuando tengas conexión.",
			"error.unexpected":
				"La consola no entendió la respuesta del servicio. Recarga la página.",
			"overview.attention": "Requiere atención",
			"overview.attention.none": "Nada requiere atención.",
			"overview.attention.cleanup.one":
				"El retiro de {count} permiso no está completo. Abre Clientes y elige Retirar acceso otra vez.",
			"overview.attention.cleanup.other":
				"El retiro de {count} permisos no está completo. Abre Clientes y elige Retirar acceso otra vez.",
			"overview.attention.issues.one":
				"La memoria de agentes tiene {count} problema. Abre Memoria y luego Salud para leerlo.",
			"overview.attention.issues.other":
				"La memoria de agentes tiene {count} problemas. Abre Memoria y luego Salud para leerlos.",
			"overview.attention.conflicts.one":
				"{count} recuerdo tiene dos versiones. Compáralas en Obsidian y luego marca el conflicto como resuelto en Memoria.",
			"overview.attention.conflicts.other":
				"{count} recuerdos tienen dos versiones. Compáralas en Obsidian y luego marca cada conflicto como resuelto en Memoria.",
			"overview.attention.imports.one":
				"{count} elemento importado espera que lo revises. Publícalo o descártalo en Memoria.",
			"overview.attention.imports.other":
				"{count} elementos importados esperan que los revises. Publica o descarta cada uno en Memoria.",
			"overview.attention.review": "Revisar",
			"overview.devices": "Dispositivos",
			"overview.devices.empty":
				"No hay dispositivos conectados. Conecta Obsidian con el plugin de Vaultwire.",
			"overview.devices.neverSeen": "Aún sin actividad",
			"overview.devices.more":
				"Esta lista solo tiene los dispositivos de los primeros {count} clientes.",
			"overview.requests": "Solicitudes",
			"overview.requests.more": "Ver todas las mediciones",
			"overview.clients": "Clientes por tipo",
			"overview.clients.manage": "Administrar clientes",
			"overview.clients.note":
				"Estos números solo cuentan los primeros {count} clientes.",
			"view.bars": "Barras",
			"view.compact": "Anillos compactos",
			"view.large": "Anillos grandes",

			"clients.title": "Clientes conectados",
			"clients.lead":
				"Un cliente es un dispositivo, un agente o una aplicación que conectaste a tu bóveda. Aquí le retiras el acceso o lo eliminas.",
			"clients.total.active": "Permisos activos",
			"clients.total.revoked": "Permisos retirados",
			"clients.total.cleanup": "Retiro incompleto",
			"clients.total.active.short": "Activos",
			"clients.total.revoked.short": "Retirados",
			"clients.total.cleanup.short": "Incompletos",
			"clients.help.active":
				"Un permiso es lo que le aprobaste a un cliente en la página de consentimiento. Mientras un permiso está activo, el cliente puede leer y cambiar tu bóveda. Elige Retirar acceso para retirar todos los permisos de un cliente. (Nombre técnico: grant.)",
			"clients.help.revoked":
				"Un permiso que retiraste. El servicio rechaza cada solicitud que lo usa. La lista lo conserva como historial.",
			"clients.help.cleanup":
				"Retiraste estos permisos, pero el servicio no pudo confirmar que su sistema de inicio de sesión los retiró. Elige Retirar acceso otra vez en ese cliente. Solo puedes eliminar el cliente cuando el retiro esté completo.",
			"clients.row.grants.one": "{count} permiso activo",
			"clients.row.grants.other": "{count} permisos activos",
			"clients.column.client": "Cliente",
			"clients.column.kind": "Tipo",
			"clients.state.none": "Sin permiso",
			"clients.footnote":
				"Los números incluyen permisos antiguos que el historial conserva. Un permiso activo es uno que no retiraste. No indica que el cliente esté conectado ahora.",
			"clients.empty": "No hay clientes conectados.",
			"clients.unknown": "Cliente desconocido",
			"clients.unknown.body":
				"La lista de clientes no tiene este cliente. Abajo están sus permisos que el historial conserva.",
			"clients.fact.id": "ID del cliente",
			"clients.fact.created": "Registrado",
			"clients.fact.lastSeen": "Última actividad",
			"clients.rename": "Cambiar nombre",
			"clients.rename.label": "Nombre",
			"clients.rename.save": "Guardar nombre",
			"clients.rename.done": "El cliente tiene un nombre nuevo.",
			"clients.revoke": "Retirar acceso",
			"clients.revoke.title": "¿Retirar el acceso de {name}?",
			"clients.revoke.body":
				"Esto retira todos los permisos actuales de este cliente. El cliente ya no puede leer ni cambiar tu bóveda. Para conectarse otra vez, el cliente debe pedir acceso y tú debes aprobarlo.",
			"clients.revoke.confirm": "Confirmar: retirar acceso",
			"clients.revoke.done": "Acceso retirado.",
			"clients.revoke.retry":
				"El retiro del acceso no está completo: el servicio no pudo confirmar que su sistema de inicio de sesión retiró los permisos de este cliente. Elige Retirar acceso para intentarlo de nuevo.",
			"clients.remove": "Eliminar cliente",
			"clients.remove.title": "¿Eliminar el cliente {name}?",
			"clients.remove.body":
				"El cliente sale de esta lista. Tu bóveda no cambia, y el cliente no recupera ningún acceso.",
			"clients.remove.confirm": "Confirmar: eliminar cliente",
			"clients.remove.blocked":
				"Todavía no puedes eliminar este cliente. Elige Retirar acceso otra vez para completar el retiro.",
			"clients.remove.done": "Cliente eliminado.",
			"grants.title": "Permisos de este cliente",
			"grants.column.grant": "Permiso",
			"grants.column.granted": "Aprobado",
			"grants.column.cleanup": "Retiro",
			"grants.cleanup.pending": "Incompleto",
			"grants.cleanup.complete": "Completo",
			"grants.cleanup.none": "No retirado",
			"grants.empty": "Sin permisos.",
			"backups.lead":
				"El servicio inicia una copia de seguridad de tu bóveda cada {hours} horas. Puedes descargar cada copia completa durante 15 días.",
			"backups.create": "Crear una copia ahora",
			"backups.started": "La copia comenzó. La lista muestra su progreso.",
			"backups.failedNow": "La copia falló. {kind}",
			"backups.schedule": "Horario de las copias",
			"backups.last": "Última copia",
			"backups.next": "Próxima copia",
			"backups.next.short": "Próxima",
			"backups.retained": "Conservadas",
			"backups.retained.one": "{count} copia",
			"backups.retained.other": "{count} copias",
			"backups.help.next":
				"El servicio inicia una copia cada {hours} horas, contadas desde las 00:00 UTC. Una copia automática no se inicia mientras otra copia está en curso. La siguiente se inicia entonces en la próxima hora del horario. Una copia que inicias tú no cambia estas horas.",
			"backups.help.retained":
				"Las copias que puedes descargar ahora, y su tamaño. Una copia tiene descarga durante 15 días después de completarse. Una copia más antigua sigue en la lista con el estado «Vencida», y este número no la cuenta.",
			"backups.column.created": "Creada",
			"backups.column.duration": "Duración",
			"backups.column.size": "Tamaño",
			"backups.column.download": "Descarga",
			"backups.download": "Descargar",
			"backups.download.label": "Descargar la copia de {time}",
			"backups.completed.empty": "No hay copias.",
			"backups.state.in_progress": "En curso",
			"backups.state.complete": "Completa",
			"backups.state.failed": "Fallida",
			"backups.state.removed": "Vencida",
			"backups.progress": "{done} de {total} archivos",
			"backups.progress.label": "Progreso de la copia de {time}",
			"backups.of": "{done} de {total}",
			"backups.detail": "Copia de {time}",
			"backups.detail.started": "Inicio",
			"backups.detail.ended": "Fin",
			"backups.detail.files": "Archivos",
			"backups.detail.data": "Datos",
			"backups.detail.reason": "Por qué falló",
			"backups.detail.removed":
				"Esta copia tiene más de 15 días. No tiene descarga.",
			"backups.attention.stale":
				"La copia completa más reciente es de {age}. El servicio inicia una cada {hours} horas. Elige Crear una copia ahora. Si esa copia falla, lee su causa en la lista.",
			"backups.attention.none":
				"Ninguna copia está completa. Elige Crear una copia ahora.",
			"backups.attention.failed": "La última copia falló {age}. {kind}",
			"storage.lead":
				"Mira qué ocupa espacio y libera el espacio de los archivos que nada usa.",
			"storage.free.value": "{bytes} por liberar",
			"storage.free.files.one": "{count} archivo sin uso",
			"storage.free.files.other": "{count} archivos sin uso",
			"storage.free.what":
				"Un archivo sin uso es un adjunto que no está en tu bóveda ahora y que ninguna versión guardada usa.",
			"storage.nocount.title": "Los archivos sin uso no están contados ahora",
			"storage.nocount.body":
				"El servicio no pudo contar los archivos sin uso. Esta lectura no eliminó nada. Los demás datos de esta página están al día.",
			"storage.report":
				"Una ejecución automática, {age}, solo contó. Encontró {files} ({bytes}) entre {listed} archivos del almacenamiento y no eliminó nada.",
			"storage.report.waits":
				"La limpieza automática espera tu confirmación. No elimina ningún archivo hasta que confirmes este informe: {files} ({bytes}), contados {age}.",
			"storage.report.action": "Confirmar este informe",
			"storage.report.title": "¿Confirmar este informe?",
			"storage.report.body":
				"Después de que confirmes, la limpieza automática elimina archivos. Cada noche elimina los archivos que esta bóveda no usa en ese momento, como máximo {night} archivos por día. Este informe contó {files} ({bytes}).",
			"storage.report.retired":
				"Esto también elimina cada adjunto que solo usa la copia anterior retirada de esta bóveda.",
			"storage.report.permanent":
				"Un archivo eliminado se pierde para siempre. No puedes deshacer esto.",
			"storage.report.margin":
				"El límite es la cantidad del informe más 25 archivos o el 10%, lo que sea mayor. El mínimo es 50. Si se supera, la limpieza automática no elimina nada. Revisa el próximo informe. La limpieza automática se detiene si supera 500 archivos o si supera tanto 25 archivos como el 20% del total.",
			"storage.report.confirmed":
				"Confirmaste este informe. La limpieza automática elimina archivos cada noche, como máximo {night} por día.",
			"error.blob_gc_report_changed":
				"El informe cambió. Lee el nuevo informe antes de confirmar.",
			"storage.refused.many":
				"Una limpieza se detuvo {age} y no eliminó nada. Seleccionó {count} de {listed} archivos, y eso supera el límite de seguridad. Una limpieza automática nunca elimina tantos archivos. Para eliminarlos, selecciona «Liberar espacio» y confirma los números.",
			"storage.refused.few":
				"Una limpieza se detuvo {age} y no eliminó nada. El almacenamiento tiene {listed} archivos, y la bóveda del servicio no tiene casi ninguno. Esto puede significar que el servicio lee la bóveda equivocada. Mientras esto dure, ninguna limpieza elimina un archivo, y ninguna acción de esta página lo cambia. Revisa la configuración del servicio.",
			"storage.refused.database":
				"La limpieza está bloqueada. La base de datos del servicio no es la que leyó una limpieza anterior: es más antigua, o tiene otros cambios, o es otra base de datos. Esto ocurre después de restaurar la base de datos. Para esta base de datos, un archivo que llegó después de su fecha parece sin uso. Hasta que aceptes esta base de datos, ninguna limpieza elimina un archivo y ningún rechazo de un contenido termina.",
			"storage.refused.guard":
				"La limpieza está bloqueada, y el servicio rechaza cada subida de un adjunto. El registro de seguridad de la limpieza en el almacenamiento está dañado. Por eso el servicio no sabe qué contenidos puede eliminar todavía una solicitud de eliminación tardía. Tus notas se sincronizan como antes. Para reparar el registro, selecciona «Usar esta base de datos».",
			"storage.refused.full":
				"La limpieza está bloqueada. El servicio rechaza {count} contenidos ahora, que es el límite. Cada rechazo termina 24 horas después de su última solicitud de eliminación. Entonces una limpieza puede empezar de nuevo.",
			"storage.held.all":
				"El servicio rechaza cada subida de un adjunto. Esto termina {when}. El registro de seguridad de la limpieza se reemplazó, así que el servicio no sabe qué contenidos puede eliminar todavía una solicitud de eliminación tardía. Tus notas se sincronizan como antes.",
			"storage.accept.action": "Usar esta base de datos",
			"storage.accept.title": "¿Usar esta base de datos para la limpieza?",
			"storage.accept.body":
				"Desde ahora, cada limpieza confía en esta base de datos. Una limpieza posterior puede eliminar un archivo que solo la base de datos más nueva usaba.",
			"storage.accept.guard":
				"El servicio escribe un registro de seguridad nuevo para esta base de datos. No puede saber qué contenidos protegía el registro dañado. Por eso rechaza cada subida de un adjunto durante 24 horas desde ahora.",
			"storage.accept.when":
				"Acepta solo cuando esta sea la base de datos con la que tus dispositivos sincronizan ahora.",
			"storage.accepted":
				"La limpieza usa esta base de datos ahora. No empezó ninguna limpieza.",
			"storage.blocked":
				"La limpieza está bloqueada. El servicio no tiene la confirmación de que solo esta bóveda guarda archivos en este almacenamiento. Una limpieza elimina cada archivo que esta bóveda no usa, también un archivo que solo usa otra bóveda o una copia anterior de esta bóveda. Tú debes tomar esta decisión: compara o copia esos archivos primero, o acepta su pérdida. Hasta entonces, ninguna limpieza empieza ni continúa, ni tuya ni del servicio. Detalles tiene el nombre del ajuste.",
			"storage.auto.unconfirmed":
				"Bloqueada. El ajuste BLOB_GC_SHARED_BUCKET_CONFIRMED del servicio no es «yes». Ninguna limpieza se ejecuta.",
			"storage.details.held": "Contenidos que el servicio rechaza",
			"storage.details.held.note":
				"El servicio rechaza una subida con el mismo contenido que un archivo cuya solicitud de eliminación tiene un resultado desconocido. Una solicitud de eliminación tardía podría eliminar esa subida. El rechazo de un contenido termina 24 horas después de su última solicitud de eliminación, y no mientras una limpieza todavía seleccione ese contenido. Las 24 horas son un margen: el almacenamiento no da un límite de tiempo para una solicitud tardía.",
			"storage.held.show": "Mostrar los contenidos rechazados",
			"storage.held.item":
				"Contenido {id}: el rechazo termina {when} como pronto.",
			"storage.held.more": "La lista muestra {shown} de {count} contenidos.",
			"storage.details.limits":
				"Una limpieza no elimina nada cuando selecciona más de {max} archivos, o más de {floor} archivos que son más de 1 de cada {divisor} archivos del almacenamiento. Entonces puedes iniciar una limpieza aquí y confirmar sus números. La limpieza automática elimina {night} archivos por día UTC como máximo, y su primera ejecución solo cuenta.",
			"storage.free.action": "Liberar espacio",
			"storage.none.title": "Nada por liberar",
			"storage.none.never": "Todavía no se ha hecho ninguna limpieza.",
			"storage.none.nodata": "No hay datos sobre la última limpieza.",
			"storage.run.removing": "El servicio elimina los archivos seleccionados.",
			"storage.stopped.do":
				"Qué hacer: conserva el adjunto en tu dispositivo. Obsidian lo envía de nuevo automáticamente cuando el rechazo termine. Una hora después de la detención, esta página te deja continuar la limpieza.",
			"storage.usage.measured": "Medido {age}.",
			"storage.last": "La última limpieza, {age}, liberó {bytes} ({files}).",
			"storage.files.one": "{count} archivo",
			"storage.files.other": "{count} archivos",
			"storage.run.title": "Liberando espacio",
			"storage.run.checking":
				"El servicio comprueba qué archivos siguen en uso.",
			"storage.run.freed.one": "Liberados {freed} de {count} archivo",
			"storage.run.freed.other": "Liberados {freed} de {count} archivos",
			"storage.run.self":
				"La limpieza continúa automáticamente. Puedes salir de esta página.",
			"storage.run.retry":
				"Un paso falló. El servicio lo intenta de nuevo automáticamente.",
			"storage.run.retry.at":
				"Un paso falló. El servicio lo intenta de nuevo {when}.",
			"storage.run.limit":
				"{count} pasos seguidos fallaron y el servicio dejó de intentarlo. Para intentarlo de nuevo, abre Detalles y selecciona «Ejecutar el siguiente paso ahora».",
			"storage.auto": "Limpieza automática: próxima ejecución {when}.",
			"storage.details.auto": "Limpieza automática",
			"storage.auto.on":
				"Activada. El servicio inicia una limpieza cada noche. Una ejecución elimina archivos solo después de que confirmes su informe.",
			"storage.auto.off": "Desactivada. Solo tú inicias una limpieza.",
			"storage.stopped.wait": "Puedes continuar la limpieza {when}.",
			"storage.stopped.ready": "Puedes continuar la limpieza ahora.",
			"storage.stopped.action": "Continuar la limpieza",
			"storage.resume.title": "¿Continuar la limpieza?",
			"storage.resume.body.one":
				"El servicio no puede probar que su solicitud de eliminación anterior terminó. Envía de nuevo la eliminación del mismo {count} archivo.",
			"storage.resume.body.other":
				"El servicio no puede probar que su solicitud de eliminación anterior terminó. Envía de nuevo la eliminación de los mismos {count} archivos.",
			"storage.resume.risk":
				"Antes de la eliminación, el servicio comprueba de nuevo que nada usa estos archivos. La solicitud anterior todavía puede llegar más tarde y eliminar un archivo con el mismo contenido. Por eso el servicio rechaza una subida con el mismo contenido que un archivo de esa solicitud, durante 24 horas después de la nueva solicitud de eliminación. Las 24 horas son un margen y no una prueba.",
			"storage.stopped.title": "Limpieza detenida",
			"storage.stopped.body":
				"El servicio no sabe si su última eliminación terminó. Para proteger tus archivos, no elimina nada más. Tus notas no cambian. No se puede iniciar otra limpieza mientras dure este estado.",
			"storage.stopped.uploads.one":
				"Desde la detención, el servicio rechaza la subida de un adjunto con el mismo contenido que el {count} archivo que la limpieza seleccionó. La solicitud de eliminación que se detuvo todavía puede llegar más tarde, y eliminaría la subida nueva. Para un archivo de esa solicitud, el rechazo termina 24 horas después de su última solicitud de eliminación. Para otro archivo, termina con la limpieza. Las demás subidas funcionan.",
			"storage.stopped.uploads.other":
				"Desde la detención, el servicio rechaza la subida de un adjunto con el mismo contenido que uno de los {count} archivos que la limpieza seleccionó. La solicitud de eliminación que se detuvo todavía puede llegar más tarde, y eliminaría la subida nueva. Para los archivos de esa solicitud, el rechazo termina 24 horas después de su última solicitud de eliminación. Para los demás archivos, termina con la limpieza. Las demás subidas funcionan.",
			"storage.usage": "Qué ocupa espacio",
			"storage.usage.notes.help":
				"La base de datos del servicio: el texto de tus notas, sus versiones guardadas, el historial de actividad y los demás registros del servicio. En el límite, el servicio no acepta contenido nuevo.",
			"storage.usage.attachments.help":
				"Imágenes, archivos PDF y otros archivos que una nota o una versión guardada usa. No tienen límite. Por encima del nivel de aviso, el servicio te dice que el uso es alto.",
			"storage.usage.backups.help":
				"Las copias que puedes descargar ahora. Una copia tiene descarga durante 15 días, y este número no cuenta una copia más antigua. La limpieza nunca elimina una copia de seguridad.",
			"storage.usage.limit": "de {limit} de límite",
			"storage.usage.warning": "de {limit} de nivel de aviso",
			"storage.confirm.title": "¿Liberar {bytes}?",
			"storage.confirm.removes.one":
				"Esto elimina {count} archivo que no está en tu bóveda ahora y que ninguna versión guardada usa.",
			"storage.confirm.removes.other":
				"Esto elimina {count} archivos que no están en tu bóveda ahora y que ninguna versión guardada usa.",
			"storage.confirm.keeps":
				"Tus notas, su historial y tus copias de seguridad no cambian.",
			"storage.confirm.undo": "No puedes deshacer esto.",
			"storage.confirm.changed":
				"Los números cambiaron mientras esta ventana estaba abierta. Ciérrala y léelos de nuevo.",
			"storage.started":
				"La limpieza empezó. El servicio la continúa automáticamente.",
			"storage.done": "Limpieza completa. Se liberaron {bytes}.",
			"storage.details": "Detalles",
			"storage.details.selected": "Archivos seleccionados para eliminar",
			"storage.details.selected.value": "{count} ({bytes})",
			"storage.details.request": "Eliminación",
			"storage.delete.idle": "Ninguna",
			"storage.delete.active": "En curso",
			"storage.delete.unknown": "Resultado desconocido",
			"storage.details.step": "Último paso",
			"storage.failure.none": "Sin fallos",
			"storage.failure.some":
				"Falló. La selección se conserva para el siguiente intento.",
			"storage.details.last": "Última limpieza",
			"storage.details.next": "Ejecutar el siguiente paso ahora",
			"storage.details.steps":
				"Una limpieza avanza en pasos pequeños: selecciona los archivos sin uso y después los elimina. El servicio ejecuta un paso cada minuto.",
			"storage.details.safety":
				"La limpieza solo mira los adjuntos y nunca las copias de seguridad. Nunca selecciona un archivo que llegó hace menos de 24 horas. Selecciona un archivo solo cuando no está en tu bóveda ahora, y ninguna versión guardada y ninguna copia de seguridad en curso lo usa. Hace esta comprobación de nuevo justo antes de la eliminación. Desde la selección hasta la eliminación, el servicio rechaza cada subida nueva del mismo contenido.",
			"storage.retry.title":
				"Los datos de almacenamiento no están disponibles ahora",
			"storage.retry.body":
				"El servicio no pudo contar los archivos sin uso. Esta lectura no eliminó nada. Inténtalo de nuevo en un momento.",

			"measure.title": "Mediciones del servicio",
			"measure.fresh": "Al día",
			"measure.stale": "Datos antiguos",
			"measure.freshness.fresh": "al día",
			"measure.freshness.stale": "antiguos",
			"measure.help": "Ayuda: {subject}",
			"measure.today": "Día UTC {day}",
			"measure.today.unknown": "Día UTC, fecha desconocida",
			"measure.window.unknown":
				"El servicio no dijo qué tiempo cubren estos datos.",
			"measure.window": "Día UTC {day}. Registrado de {from} a {to} UTC.",
			"measure.rest": "Sincronización del plugin",
			"measure.mcp": "Solicitudes de agentes",
			"measure.p95": "Tiempo de respuesta de la sincronización",
			"measure.p95.help":
				"Qué tan rápido responde el servicio al plugin cuando pide cambios. El servicio conserva un número limitado de tiempos de respuesta por cada día UTC. De cada 100 que conservó, 95 fueron este tiempo o menos. El tiempo empieza cuando llega la solicitud y termina cuando empieza la respuesta. No incluye la descarga ni el trabajo del plugin. (Nombre técnico: p95 del feed.)",
			"measure.slots": "Lecturas en curso",
			"measure.slots.value": "{held} de {limit}",
			"measure.slots.label": "{held} de {limit} lecturas en curso",
			"measure.slots.unknown": "No se conoce el número de lecturas en curso",
			"measure.slots.help":
				"Lecturas de tu bóveda que el servicio hace ahora, del máximo que hace a la vez. El número es de la instancia del servicio que respondió esta página. Otra instancia tiene su propio número. (Nombre técnico: ranuras de lectura.)",
			"measure.history": "Historial",
			"measure.range": "Rango",
			"measure.range.24h": "24 horas",
			"measure.range.7d": "7 días",
			"measure.range.30d": "30 días",
			"measure.history.zone":
				"Las horas y los días se muestran en la zona horaria de este dispositivo.",
			"measure.history.zone.owner":
				"Las horas y los días se muestran en la zona horaria de tu Perfil ({zone}).",
			"measure.history.empty": "Todavía no hay datos en este rango",
			"measure.history.empty.body":
				"El servicio guarda un registro por cada hora que tiene solicitudes, durante {days} días. El historial aparece aquí después de la próxima solicitud de un cliente.",
			"measure.history.failed": "El historial no cargó.",
			"measure.chart.requests.1": "Solicitudes por hora",
			"measure.chart.requests.6": "Solicitudes cada 6 horas",
			"measure.chart.requests.24": "Solicitudes por día",
			"measure.chart.requests.help":
				"Solicitudes que el servicio registró en el tiempo de cada barra. El número real puede ser mayor, porque el servicio no registra cada solicitud. Un lugar sin barra no tiene datos. Eso no significa cero solicitudes.",
			"measure.chart.latency.1":
				"Tiempo de respuesta de la sincronización por hora",
			"measure.chart.latency.6":
				"Tiempo de respuesta de la sincronización cada 6 horas",
			"measure.chart.latency.24":
				"Tiempo de respuesta de la sincronización por día",
			"measure.chart.latency.help":
				"Qué tan rápido responde el servicio al plugin cuando pide cambios. La línea es un tiempo que 95 de cada 100 respuestas de esa hora o de ese día no superaron. La banda tenue sobre ella llega hasta la respuesta más lenta. Cada paso de la escala es varias veces el paso anterior, para que los tiempos cortos y largos quepan en una gráfica.",
			"measure.series.p95": "Tiempo de 95 de cada 100 respuestas",
			"measure.series.max": "Respuesta más lenta",
			"measure.series.band": "Hasta la respuesta más lenta",
			"measure.series.samples": "Respuestas medidas",
			"measure.series.hours": "Horas con datos",
			"measure.above.short": "> {value}",
			"measure.above": "más de {value}",
			"measure.hour.absent": "Sin datos en este periodo",
			"measure.hour.unknown":
				"Los datos guardados de este periodo no son válidos",
			"measure.hour.noFeed": "Sin respuestas de sincronización en este periodo",
			"measure.chart.keys": "{title}. Usa las flechas para leer una barra.",
			"measure.chart.table": "{title}: periodos con datos",
			"measure.chart.legend": "Series de {title}",
			"measure.readout.requests":
				"{hour}: plugin {rest}, agentes {mcp}, total {total}",
			"measure.readout.latency":
				"{hour}: 95 de cada 100 respuestas {p95}, la más lenta {max}, {samples} respuestas",
			"measure.readout.within": "tardaron {value} o menos",
			"measure.readout.over": "tardaron más de {value}",
			"measure.readout.state": "{hour}: {state}",
			"measure.readout.hours": "{text}, horas con datos: {hours}",
			"measure.column.hour": "Periodo",
			"measure.chart.clients": "Solicitudes por cliente",
			"measure.chart.clients.help":
				"Solicitudes de cada cliente en el rango. El servicio nombra como máximo {limit} clientes por hora y suma las solicitudes de los demás en «Otros clientes».",
			"measure.chart.clients.week":
				"Esta gráfica muestra los últimos {days} días. El servicio da los conteos por cliente de {days} días como máximo.",
			"measure.chart.clients.empty":
				"Ningún cliente hizo solicitudes en este rango.",
			"measure.chart.clients.failed": "Los conteos por cliente no cargaron.",
			"measure.clients.unnamed": "Otros clientes",
			"measure.clients.split": "Plugin {rest} · Agentes {mcp}",
			"measure.storage.of": "{value} de {limit}",
			"measure.database": "Notas e historial",
			"measure.database.help":
				"Tamaño de la base de datos que guarda tus notas y su historial, leído cuando cargó esta página.",
			"measure.database.help.limit":
				"{text} La barra muestra el tamaño como parte del límite del servicio.",
			"measure.blobs": "Adjuntos",
			"measure.blobs.help":
				"Tamaño de los adjuntos que usa una nota o una versión guardada. Cada adjunto cuenta una vez. No es el tamaño de todo el almacenamiento de archivos. El servicio no tiene un límite para él.",
			"measure.unknownReason": "Desconocido ({reason})",
			"measure.clients": "Clientes del día UTC",
			"measure.column.total": "Total",
			"measure.column.lastFeed": "Última sincronización",
			"measure.column.interval": "Tiempo entre sincronizaciones",
			"measure.interval.help":
				"El tiempo más corto entre dos solicitudes de sincronización de este cliente en este día UTC fue {min}. El más largo fue {max}.",
			"measure.interval.subject": "{column}, {client}",
			"measure.lastFeed.short": "última sincronización",
			"measure.interval.unknown.help":
				"El servicio necesita dos solicitudes de sincronización de este cliente en este día UTC para calcular este tiempo.",
			"measure.interval.outOfOrder":
				"Algunas solicitudes de sincronización de este cliente llegaron fuera de orden, así que el servicio no puede calcular este tiempo.",
			"measure.clients.empty":
				"Ningún cliente tiene solicitudes registradas en este día UTC. Eso no significa cero solicitudes.",
			"measure.diag": "Diagnóstico",
			"measure.diag.span": "{from} a {to}",
			"measure.diag.window": "Día",
			"measure.diag.observed": "Registrado",
			"measure.diag.coverage": "Cobertura",
			"measure.diag.requests": "Datos de solicitudes",
			"measure.diag.latency": "Datos de tiempo de respuesta",
			"measure.diag.state": "{status}, {freshness}",
			"measure.diag.samples": "Tiempos de respuesta conservados",
			"measure.samples.value": "{count} de {total}",
			"measure.samples.capped":
				"El límite diario quitó tiempos de respuesta anteriores.",
			"measure.samples.open": "El límite diario no quitó tiempos de respuesta.",
			"measure.diag.sampleSpan": "Primer y último tiempo de respuesta",
			"measure.diag.isolate": "Instancia del servicio",
			"measure.diag.slots": "Lecturas a la vez",
			"measure.diag.slots.value":
				"{active} en uso, {available} libres, límite {limit}",
			"measure.diag.deadline": "Tiempo máximo de una lectura",
			"measure.diag.expired": "Lecturas que llegaron a ese tiempo",
			"measure.diag.leases": "Lecturas sin completar",
			"measure.diag.leases.value": "Plugin {rest}, agentes {mcp}",
			"measure.diag.oldest": "Lectura más antigua del plugin",
			"measure.diag.oldest.value": "{route}, {age}",
			"measure.diag.none": "Ninguna",
			"measure.diag.bytes": "Memoria de trabajo en reserva",
			"measure.diag.bytes.value":
				"Lecturas del plugin {rest}, otras solicitudes {shared}",
			"measure.diag.reclaimed":
				"Lecturas tardías con memoria liberada ({grace} de tiempo extra)",
			"measure.json": "Datos sin procesar (JSON)",
			"measure.view": "Vista",
			"measure.view.charts": "Gráficas",
			"measure.view.table": "Tabla",
			"measure.table": "Historial por hora",
			"measure.table.hour": "Hora",
			"measure.table.clients.count.one": "{count} cliente",
			"measure.table.clients.count.other": "{count} clientes",
			"measure.table.clients.more": "{count} o más",
			"measure.table.clients.moreCount.one": "{count} o más clientes",
			"measure.table.clients.moreCount.other": "{count} o más clientes",
			"measure.table.clients.week":
				"El servicio solo da los clientes de los últimos {days} días.",
			"measure.table.clients.none":
				"Ningún cliente hizo solicitudes en esta hora.",
			"measure.table.p95.short": "respuesta",
			"measure.table.requests": "Solo horas con solicitudes",
			"measure.table.count": "Horas {from} a {to} de {total}",
			"measure.table.empty.filtered": "Ninguna hora registrada coincide.",
			"measure.table.empty.page": "No hay horas más antiguas en este rango.",
			"measure.table.absent": "Sin datos",
			"measure.table.noFeed": "Sin respuesta",
			"measure.table.unavailable": "No disponible",
			"measure.table.newest": "Más recientes",
			"measure.table.detail.title": "{start} a {end}",
			"measure.table.detail.numbers": "Números de esta hora",
			"measure.table.detail.total": "Solicitudes totales",
			"measure.table.atMost": "≤ {value}",
			"measure.table.p95.help":
				"De cada 100 respuestas de sincronización de la hora, 95 estuvieron listas en este tiempo o menos. El tiempo empieza cuando llega la solicitud y termina cuando empieza la respuesta.",
			"measure.table.clients.newer":
				"Los conteos por cliente de esta hora son de una lectura más nueva que sus totales. Aparecen después de la próxima actualización.",
			"measure.table.detail.buckets": "Respuestas de sincronización por tiempo",
			"measure.table.detail.gone": "Esta hora salió del rango seleccionado.",
			"measure.table.bucket.first": "Hasta {to}",
			"measure.table.bucket.middle": "Más de {from}, hasta {to}",
			"measure.table.bucket.last": "Más de {from}",
			"memory.lead":
				"Lo que recuerdan tus agentes: los proyectos, los agentes que tienen acceso y los límites.",
			"memory.tabs": "Secciones de la memoria",
			"memory.tab.projects": "Proyectos",
			"memory.tab.machines": "Agentes",
			"memory.tab.recall": "Búsqueda por significado",
			"memory.tab.health": "Salud",
			"memory.general": "Memoria general",
			"memory.import": "Importación",
			"memory.import.count": "Importación ({count})",
			"memory.import.note":
				"La importación trae a Vaultwire los recuerdos de otra herramienta. Un agente deja cada recuerdo en una lista de un proyecto. Los agentes no leen los elementos de esa lista. Abre un proyecto para examinar sus elementos y luego publica o descarta cada uno.",
			"memory.import.arrive":
				"Para importar, pide a un agente que tenga el plugin de memoria de Vaultwire que importe la memoria de otra herramienta. Sus elementos te esperan aquí. Un elemento que no publicas vence.",
			"memory.import.row.one": "{count} elemento importado",
			"memory.import.row.other": "{count} elementos importados",
			"memory.staged": "Elementos importados",
			"memory.staged.short": "Importados",
			"memory.totals": "Totales de la memoria",
			"memory.help.alias":
				"Una dirección de repositorio es donde está un repositorio, por ejemplo github.com/tu/notas. Un proyecto puede tener más de una, por ejemplo después de cambiar el nombre del repositorio. Los agentes encuentran el proyecto por cada dirección de repositorio activa. (Nombre técnico: alias.)",
			"memory.help.staged":
				"Un recuerdo que un agente trajo de otra herramienta y que te espera. Todavía no es memoria: los agentes no lo leen hasta que lo publicas. (Nombre técnico: elemento staged.)",
			"memory.help.general":
				"La memoria general guarda lo que aplica a todos tus proyectos. Los agentes con permiso para leer recuerdos encuentran estos recuerdos en cada proyecto.",
			"memory.search": "Buscar por proyecto o dirección de repositorio",
			"memory.search.none": "Ningún proyecto coincide con esta búsqueda.",
			"memory.search.count": "La lista muestra {shown} de {total} proyectos.",
			"memory.row.actions": "Acciones: {path}",
			"memory.row.aliases.one": "{count} dirección de repositorio",
			"memory.row.aliases.other": "{count} direcciones de repositorio",
			"memory.row.grants.one": "{count} permiso de agentes",
			"memory.row.grants.other": "{count} permisos de agentes",
			"memory.projects.note":
				"Un proyecto es la memoria de un repositorio. Mientras un proyecto está suspendido, sus agentes no pueden leer ni guardar sus recuerdos.",
			"memory.projects.empty": "No hay proyectos de memoria.",
			"memory.column.project": "Proyecto",
			"memory.column.grants": "Permisos de agentes",
			"memory.column.aliases": "Direcciones de repositorio",
			"memory.state.active": "Activo",
			"memory.state.suspended": "Suspendido",
			"memory.state.withdrawn": "Retirada",
			"memory.suspend": "Suspender proyecto",
			"memory.resume": "Reanudar proyecto",
			"memory.suspend.done": "Proyecto suspendido.",
			"memory.resume.done": "Proyecto reanudado.",
			"memory.delete": "Eliminar proyecto",
			"memory.delete.title": "¿Eliminar el proyecto {path}?",
			"memory.delete.body":
				"Esto elimina {path}, sus direcciones de repositorio y sus elementos importados que aún no revisaste. No puedes deshacer esto.",
			"memory.delete.confirm": "Confirmar: eliminar proyecto",
			"memory.delete.done": "Proyecto eliminado.",
			"memory.withdraw.label": "Retirar dirección de repositorio {alias}",
			"memory.withdraw.title": "¿Retirar la dirección de repositorio {alias}?",
			"memory.withdraw.body":
				"Los agentes ya no encuentran {path} por {alias}. Un agente que obtuvo su permiso por esta dirección de repositorio pierde ese permiso.",
			"memory.withdraw.confirm": "Confirmar: retirar dirección de repositorio",
			"memory.withdraw.done": "Dirección de repositorio retirada.",
			"memory.machines.note":
				"Cada fila es un permiso de un agente para usar la memoria. Retira el acceso de un agente que ya no uses.",
			"memory.machines.empty":
				"Ningún agente tiene permiso para usar la memoria.",
			"memory.column.role": "Qué hace",
			"memory.column.lastUsed": "Último uso",
			"memory.column.capture": "Permitir guardar",
			"memory.column.recall": "Permitir leer",
			"memory.noProject": "Sin proyecto",
			"memory.created": "Permiso aprobado: {time}",
			"memory.switch.capture": "Permitir que {name} guarde recuerdos",
			"memory.switch.recall": "Permitir que {name} lea recuerdos",
			"memory.switch.done": "El permiso cambió.",
			"memory.revoke.label": "Retirar acceso de {name}",
			"memory.revoke.body":
				"{name} pierde todos sus permisos: para la memoria de agentes y para tu bóveda. Para conectarse otra vez, debe pedir acceso y tú debes aprobarlo.",
			"memory.recall.note":
				"Un agente encuentra los recuerdos por su significado, no solo por sus palabras. Este límite es un límite de seguridad para las búsquedas por significado. Por encima del límite, los agentes encuentran los recuerdos solo por sus palabras.",
			"memory.budget.default":
				"Límite predeterminado: {daily} búsquedas por día, {monthly} por mes.",
			"memory.budget.owner":
				"Límite que definiste: {daily} búsquedas por día, {monthly} por mes.",
			"memory.budget.off": "La búsqueda por significado está desactivada.",
			"memory.use.none": "Uso: aún sin conteo.",
			"memory.use.counts":
				"Uso: {today} búsquedas hoy, {month} este mes. El servicio también prepara los recuerdos para esta búsqueda, con los mismos límites. Guarda {reserve} de esa preparación mensual para reparaciones.",
			"memory.budget.daily": "Búsquedas por día UTC",
			"memory.budget.monthly": "Búsquedas por mes UTC",
			"memory.budget.confirmZero": "Confirmar un límite cero",
			"memory.budget.save": "Guardar límite",
			"memory.budget.done": "Límite guardado.",
			"memory.issues": "Problemas",
			"memory.issues.note":
				"Algunos problemas se cierran solos, cuando una comprobación o un guardado posterior sale bien. Cuando un problema nombra un archivo, corrige, mueve o elimina ese archivo en Obsidian. El texto de cada problema dice qué hacer.",
			"memory.issues.empty": "No hay problemas abiertos.",
			"memory.issues.firstSeen": "Visto por primera vez: {time}",
			"memory.conflicts": "Conflictos",
			"memory.conflicts.note":
				"Un conflicto es un recuerdo que tiene dos versiones: un agente lo reemplazó después de otro cambio. Las dos versiones siguen en tu bóveda. Compáralas en Obsidian y luego marca el conflicto como resuelto.",
			"memory.conflicts.empty": "No hay conflictos abiertos.",
			"memory.conflicts.opened": "{project}, abierto: {time}",
			"memory.conflicts.resolve": "Marcar como resuelto",
			"memory.conflicts.resolve.label": "Marcar como resuelto: {path}",
			"memory.conflicts.done": "Conflicto marcado como resuelto.",
			"memory.quarantine": "Archivos apartados",
			"memory.quarantine.note":
				"Archivos que están apartados de la memoria de agentes, en su propia carpeta. Los agentes nunca leen estos archivos.",
			"memory.quarantine.empty": "No hay archivos apartados.",
			"memory.quarantine.more":
				"La carpeta tiene más archivos de los que muestra esta lista.",

			"issue.capacity.capture":
				"Los agentes no pueden guardar recuerdos nuevos en {project}: {reason}",
			"issue.capacity.replace":
				"Los agentes no pueden reemplazar recuerdos en {project}: {reason}",
			"issue.capacity.limit":
				"Los agentes no pueden guardar recuerdos nuevos en {project}. Llegó a un límite que esta consola no conoce ({limit}).",
			"issue.capacity.database": "la base de datos de tu bóveda está llena.",
			"issue.capacity.vault_files": "la bóveda llegó a su límite de archivos.",
			"issue.capacity.pilot_files":
				"la carpeta de memoria llegó a su límite de archivos.",
			"issue.capacity.active_entries":
				"el proyecto llegó a su límite de recuerdos. Elimina recuerdos que no necesites.",
			"issue.capacity.archive":
				"el proyecto llegó a su límite de recuerdos reemplazados.",
			"issue.capacity.conflicts":
				"el proyecto tiene demasiados conflictos abiertos. Primero resuelve un conflicto. Este problema se cierra después del siguiente reemplazo que salga bien.",
			"issue.capacity.reconcile":
				"la base de datos no tiene espacio para una reparación.",
			"issue.oversized":
				"Una nota de memoria tiene más de 4096 bytes, así que los agentes no la reciben: {subject}. Acorta la nota en Obsidian.",
			"issue.invalid":
				"El servicio no puede leer el formato de una nota de memoria, así que los agentes no la reciben: {subject}. Corrige la nota en Obsidian, o elimínala.",
			"issue.mismatch":
				"Una nota de memoria tiene datos que no coinciden con los registros del servicio, así que los agentes no la reciben: {subject}. Restaura una versión anterior de la nota en Obsidian, o elimina la nota.",
			"issue.misnamed":
				"Una nota de memoria tiene un nombre de archivo que no coincide con su id. de memoria, así que los agentes no la reciben: {subject}. Ponle al archivo el nombre de su id. de memoria en Obsidian.",
			"issue.duplicate":
				"Una nota de memoria repite otro recuerdo, así que los agentes no la reciben: {subject}. Elimina esta nota en Obsidian, o cambia su texto.",
			"issue.unbound":
				"Un archivo en una carpeta de memoria no es un recuerdo del servicio, así que los agentes no lo reciben: {subject}. Muévelo fuera de la carpeta de memoria en Obsidian, o elimínalo.",
			"issue.inactive":
				"Hay un archivo en el lugar de un recuerdo que ya no está en uso, y los agentes no lo reciben: {subject}. Muévelo fuera de la carpeta de memoria en Obsidian, o elimínalo.",
			"issue.index_debt":
				"Un recuerdo aún no está listo para la búsqueda por significado, así que los agentes lo encuentran solo por sus palabras: {subject}. Este problema se cierra después del siguiente cambio de ese recuerdo.",
			"issue.projection_error":
				"El servicio no pudo procesar un cambio en {subject}. Lo intenta de nuevo automáticamente.",
			"issue.configuration":
				"El servicio no tiene valor para el ajuste {subject}, así que no registra ningún recuerdo. Define este valor en la configuración del servicio.",
			"issue.issue_overflow":
				"Hay más problemas abiertos de los que el servicio registra. Primero corrige los problemas de esta lista.",

			"records.title": "Recuerdos",
			"records.count.one":
				"{label}: {count} recuerdo, el más reciente primero.",
			"records.count.other":
				"{label}: {count} recuerdos, el más reciente primero.",
			"records.reads": "Este texto es lo que lee un agente.",
			"records.limit": "Selecciona como máximo 64 recuerdos a la vez.",
			"records.suspended":
				"Este proyecto está suspendido, así que los agentes no reciben ninguno de estos recuerdos. Reanuda el proyecto para eliminar recuerdos.",
			"records.incomplete":
				"La lista no está completa. El servicio revisa las notas otra vez por sí solo. Abre la página más tarde.",
			"records.suppressed.one":
				"Los agentes no reciben {count} recuerdo más. Los problemas de la página Memoria explican por qué.",
			"records.suppressed.other":
				"Los agentes no reciben {count} recuerdos más. Los problemas de la página Memoria explican por qué.",
			"records.empty": "No hay recuerdos.",
			"records.column.memory": "Recuerdo",
			"records.column.learned": "Aprendido",
			"records.column.writer": "Guardado por última vez por",
			"records.column.id": "ID del recuerdo",
			"records.select": "Seleccionar: {condition}",
			"records.detail.gone":
				"Este recuerdo ya no está en la lista. Se eliminó o se reemplazó.",
			"records.detail.select": "Seleccionar para eliminar",
			"records.detail.unselect": "Quitar de la selección",
			"records.detail.absent.project":
				"Este recuerdo no está en este proyecto.",
			"records.detail.absent.general":
				"Este recuerdo no está en la memoria general.",
			"records.project.id": "ID del proyecto",
			"records.project.copy": "Copiar",
			"records.project.copy.label": "Copiar el ID del proyecto",
			"records.project.copied": "El ID del proyecto está en el portapapeles.",
			"records.project.refused":
				"El navegador no permitió la copia. Selecciona el ID y cópialo.",
			"records.meta":
				"{kind} · aprendido: {time} · guardado por última vez por: {writer}",
			"records.preview": "Vista previa de la eliminación",
			"records.selected.one": "{count} recuerdo seleccionado",
			"records.selected.other": "{count} recuerdos seleccionados",
			"records.delete.title.one": "¿Eliminar {count} recuerdo?",
			"records.delete.title.other": "¿Eliminar {count} recuerdos?",
			"records.delete.selected": "Recuerdos seleccionados",
			"records.delete.effects": "Qué sucede",
			"records.delete.effect1":
				"Los agentes dejan de recibir estos recuerdos de inmediato. Una sesión que ya recibió uno lo conserva hasta que termina.",
			"records.delete.effect2":
				"Las notas salen de la bóveda y de tus dispositivos sincronizados.",
			"records.delete.effect3":
				"El historial conserva el texto anterior unos 30 días. En ese tiempo puedes restaurar una nota. Una nota restaurada es solo texto: los agentes no la reciben otra vez.",
			"records.delete.effect4":
				"El mismo dato con las mismas palabras no se guarda otra vez. Un agente puede guardarlo con otras palabras.",
			"records.delete.confirm.one": "Eliminar {count} recuerdo de {label}",
			"records.delete.confirm.other": "Eliminar {count} recuerdos de {label}",
			"records.deleted.one": "Se eliminó {count} recuerdo.",
			"records.deleted.other": "Se eliminaron {count} recuerdos.",
			"import.more": "{count} elementos importados más.",
			"import.empty": "No hay elementos importados.",
			"import.meta":
				"{kind} · Origen: {origin} · El agente sugiere: {hint} · Cliente: {client} · Vence: {time}",
			"import.destination": "Destino",
			"import.destination.for": "Destino de: {condition}",
			"import.destination.project": "Proyecto",
			"import.destination.general": "Memoria general",
			"import.destination.discard": "Descartar",
			"import.preview": "Vista previa de la importación",
			"import.selected.one": "{count} elemento seleccionado",
			"import.selected.other": "{count} elementos seleccionados",
			"kind.device": "Dispositivo",
			"kind.agent": "Agente",
			"kind.app": "Aplicación",
			"import.effect.published_project":
				"El elemento pasa a ser un recuerdo del proyecto.",
			"import.effect.published_general":
				"El elemento pasa a ser un recuerdo general, para todos los proyectos.",
			"import.effect.discarded":
				"El elemento se elimina. No pasa a ser un recuerdo.",
			"import.effect.duplicate":
				"Ya es un recuerdo. El elemento no se publica otra vez. Solo sale de esta lista.",
			"import.effect.retired":
				"Este recuerdo estuvo en uso antes y ya no lo está. El elemento no se publica. Solo sale de esta lista.",
			"import.confirmGeneral":
				"Apruebo la publicación en la memoria general. Los agentes con permiso para leer recuerdos encuentran estos recuerdos en cada proyecto.",
			"import.confirm": "Confirmar la importación",
			"import.back": "Cambiar la selección",
			"import.published":
				"Se publicaron {project} en el proyecto y {general} en la memoria general. {duplicate} ya eran recuerdos, {retired} ya no estaban en uso y {discarded} se descartaron.",

			"profile.lead":
				"Tus preferencias y las opciones de vista de este dispositivo.",
			"appearance.theme": "Tema",
			"appearance.theme.system": "Igual que el sistema",
			"appearance.theme.system.note":
				"Nox en un sistema oscuro, Alba en un sistema claro.",
			"appearance.view": "Vista de dispositivos",
			"appearance.view.note":
				"El Resumen muestra tus dispositivos en esta vista.",
			"appearance.language": "Idioma",
			"error.unknown":
				"La consola no recibió el resultado de este cambio. Es posible que el cambio esté completo.",
			"error.unknown.wait":
				"La consola lee ahora los datos actuales. Puedes hacer un cambio después de esa lectura.",
			"error.unknown.current":
				"Esta pantalla ya muestra los datos actuales. Examínalos antes de decidir otra vez.",
			"session.unknown":
				"La consola no pudo leer los datos del servicio, así que no sabe si la memoria de agentes está activa. Lo intenta otra vez por sí sola.",
			"overview.unread.none":
				"Nada requiere atención en los datos que cargaron. La consola no leyó {list}.",
			"overview.unread.more":
				"Es posible que esta lista no esté completa. La consola no leyó {list}.",
			"overview.unread.clients": "los clientes registrados",
			"overview.unread.clientPages":
				"los clientes después de los primeros {count}",
			"overview.unread.exports": "las copias de seguridad",
			"overview.unread.memory": "el estado de la memoria de agentes",
			"overview.part.failed": "Esta parte no cargó.",
			"overview.devices.emptyPage":
				"No hay ningún dispositivo entre los primeros {count} clientes.",
			"measure.status.observed": "Medido",
			"measure.status.unknown": "Desconocido",
			"measure.coverage.partial": "Parcial",
			"measure.coverage.complete": "Completa",
			"measure.coverage.unknown": "Desconocida",
			"measure.reason.not_observed": "aún sin medición",
			"measure.reason.invalid_state": "datos no válidos",
			"measure.reason.storage_error": "error de almacenamiento",
			"storage.phase.idle": "Sin actividad",
			"storage.phase.marking": "Seleccionando archivos",
			"storage.phase.deleting": "Eliminando archivos",
			"backups.kind.export_storage_unavailable":
				"El almacenamiento de copias no estaba disponible.",
			"backups.kind.export_limit_exceeded": "La copia superó su límite.",
			"backups.kind.export_source_unavailable":
				"Los datos de la bóveda no estaban disponibles.",
			"backups.kind.export_capture_failed":
				"El servicio no pudo leer la bóveda para la copia.",
			"backups.kind.export_stalled":
				"La copia no avanzó durante 6 horas y el servicio la detuvo.",
			"backups.kind.export_no_database_space":
				"La base de datos no tenía espacio para preparar la copia. Elimina los archivos que no necesitas.",
			"backups.kind.unknown": "El servicio no indicó la causa.",
			"memory.role.recall": "Lee recuerdos. No puede guardarlos.",
			"memory.role.adapter": "Lee y guarda recuerdos",
			"memory.role.importer":
				"Solo importa recuerdos. No puede leerlos ni guardarlos, y los dos interruptores no cambian eso.",
			"memory.kind.decision": "Decisión",
			"memory.kind.convention": "Convención",
			"memory.kind.incident": "Incidente",
			"memory.kind.procedure": "Procedimiento",
			"memory.review.changed":
				"El estado de la memoria de agentes cambió después de abrir esta confirmación, así que la consola no envió nada nuevo. Cierra esta ventana, examina el estado actual y decide otra vez.",
			"records.review.changed":
				"Uno o más de estos recuerdos cambiaron después de abrir esta vista previa. Cierra esta ventana, examina la lista actual y selecciona otra vez.",
			"import.review.changed":
				"Los elementos cambiaron después de abrir esta vista previa. Vuelve a la lista, examínala y selecciona otra vez.",
			"clients.remove.changed":
				"Los permisos de este cliente cambiaron después de abrir esta confirmación. Cierra esta ventana y examina el cliente otra vez.",
			"memory.budget.invalid":
				"Escribe un número entero de 0 a 1000000 en cada campo. Un campo vacío no es cero.",
			"memory.budget.order": "El límite diario no puede superar el mensual.",
			"clients.late.failed": "{name}: el cambio falló. {reason}",
			"clients.busy.running":
				"Un cambio de {name} está en curso. Podrás cambiar este cliente cuando termine.",
			"clients.busy.unverified":
				"Todavía no se conoce el resultado de un cambio de {name}. La consola lee los datos otra vez. Después podrás cambiar este cliente.",
			"clients.late.done": "{name}: {done}",
			"import.suspended.title": "El proyecto está suspendido",
			"import.suspended.memory": "Abrir Memoria para reanudar el proyecto",
			"session.retry": "Leer otra vez los datos del servicio",
			"error.mismatch":
				"La consola y el servicio tienen versiones diferentes. Recarga la página para obtener la consola actual.",
			"error.not_sent.busy":
				"Otra pestaña de este navegador estaba ocupada con un cambio, así que la consola no envió este. Nada cambió. Inténtalo de nuevo.",
			"error.not_sent.lock":
				"El navegador no permitió que la consola enviara el cambio. Nada cambió. Inténtalo de nuevo.",
			"error.client_changed":
				"El cliente cambió después de que lo leíste. Nada cambió. Examina el cliente y decide otra vez.",
			"state.mismatch.title":
				"La consola y el servicio tienen versiones diferentes",
			"state.mismatch.body":
				"El servicio dio una respuesta que esta consola no conoce. Recarga la página para obtener la consola actual.",
			"state.mismatch.reload": "Recargar la página",
			"change.waiting":
				"Un cambio en otra pestaña de este navegador está en curso. Tu cambio lo espera.",
			"clients.review.changed":
				"Este cliente cambió después de que abriste esta ventana. Cierra la ventana y examina el cliente otra vez.",
			// Activity
			"nav.activity": "Actividad",
			"activity.lead":
				"Cada cambio de tu bóveda, del más reciente al más antiguo: quién lo hizo y cuándo. El historial conserva un cambio unos 30 días.",
			"activity.filters": "Filtros",
			"activity.filter.client": "Hecho por",
			"activity.filter.client.all": "Todos los clientes",
			"activity.filter.folder": "Carpeta",
			"activity.filter.query": "El nombre o la carpeta contiene",
			"activity.filter.active.one": "{count} activo",
			"activity.filter.active.other": "{count} activos",
			"activity.filter.results.one": "{count} cambio en esta página.",
			"activity.filter.results.other": "{count} cambios en esta página.",
			"activity.filter.clear": "Quitar filtros",
			"activity.list": "Cambios",
			"activity.column.change": "Nota o archivo",
			"activity.column.operation": "Cambio",
			"activity.column.time": "Fecha y hora",
			"activity.op.put": "Creación o edición",
			"activity.op.delete": "Eliminación",
			"activity.op.rename": "Traslado o renombrado",
			"activity.from": "Nombre y carpeta anteriores",
			"activity.path.hidden": "Los caracteres ocultos se muestran como códigos",
			"activity.filter.hidden":
				"El filtro «{field}» contiene caracteres que no se ven: {value}",
			"activity.filter.refused":
				"El servicio no aceptó estos filtros. Cambia un filtro.",
			"activity.diff.ending.added":
				"El texto nuevo termina con un salto de línea. El texto anterior no.",
			"activity.diff.ending.removed":
				"El texto nuevo no tiene salto de línea al final. El texto anterior sí.",
			"activity.empty": "El historial no tiene cambios.",
			"activity.empty.filtered": "Ningún cambio coincide con estos filtros.",
			"activity.range.empty":
				"Ningún cambio coincide en esta parte del historial. Hay cambios más antiguos. Elige Buscar en cambios más antiguos.",
			"activity.range.short":
				"El servicio buscó en una parte del historial. Puede haber coincidencias más antiguas. Elige Buscar en cambios más antiguos.",
			"activity.range.next": "Buscar en cambios más antiguos",
			"activity.newest": "Cambios más recientes",
			"activity.total.newest": "Cambio más reciente",
			"activity.total.oldest": "Cambio más antiguo",
			"activity.total.newest.short": "Más reciente",
			"activity.total.oldest.short": "Más antiguo",
			"activity.floor":
				"Este es el cambio más antiguo que conserva el historial. Los cambios anteriores ya no se conservan.",
			"activity.detail.title": "Cambio {seq}",
			"activity.detail.facts": "Datos del cambio",
			"activity.detail.revision": "Versión",
			"activity.detail.kind": "Contenido",
			"activity.kind.text": "Texto",
			"activity.kind.blob": "Adjunto o nota grande",
			"activity.detail.sequence": "Número del cambio",
			"activity.detail.notKept": "No se conserva",
			"activity.detail.gone":
				"Este cambio no está en el historial. El historial conserva un cambio unos 30 días.",
			"activity.detail.failed": "Los detalles no cargaron.",
			"activity.diff.title": "Cambio del texto",
			"activity.diff.summary":
				"Líneas añadidas: {added}. Líneas eliminadas: {removed}.",
			"activity.diff.legend":
				"Una línea con + es nueva. Una línea con − se eliminó.",
			"activity.diff.lines": "Líneas cambiadas",
			"activity.diff.added": "Añadida",
			"activity.diff.removed": "Eliminada",
			"activity.diff.created":
				"Este cambio creó la nota. Todas las líneas son nuevas.",
			"activity.diff.deleted":
				"Este cambio eliminó la nota. Estas líneas eran su último texto.",
			"activity.diff.renamed_only":
				"Este cambio movió la nota o le dio un nombre nuevo. El texto no cambió.",
			"activity.diff.binary":
				"El servicio guarda esta versión como un archivo sin líneas de texto: un adjunto, o una nota de más de 1 MB. La consola no muestra su cambio de texto.",
			"activity.diff.too_large":
				"Un texto de este cambio es demasiado grande, así que la consola no lo muestra.",
			"activity.diff.predecessor_pruned":
				"El historial ya no conserva el texto anterior a este cambio, así que la consola no puede comparar.",
			"activity.diff.revision_pruned":
				"El historial ya no conserva el texto de este cambio.",
			"activity.diff.already_absent":
				"Este cambio eliminó una nota que no tenía contenido. Ningún texto cambió.",
			"activity.diff.identical": "Los dos textos son iguales.",
			"activity.diff.same_lines":
				"Todas las líneas son iguales. Solo cambió el final del texto.",
			"activity.diff.empty": "El texto está vacío.",
			"activity.diff.too_many":
				"La nota cambió. Tiene demasiadas líneas distintas para compararlas aquí: {before} líneas antes y {after} después.",
			"activity.diff.cut":
				"La vista muestra las primeras {shown} líneas. Faltan {cut} líneas más.",
			"activity.diff.skipped.one": "{count} línea sin cambios",
			"activity.diff.skipped.other": "{count} líneas sin cambios",
			"overview.activity": "Últimos cambios",
			"overview.activity.all": "Toda la actividad",
			"overview.requests.sum":
				"Últimas 24 horas: {rest} solicitudes de sincronización del plugin y {mcp} solicitudes de agentes, en las horas con datos.",
			"overview.requests.newest":
				"La hora más reciente con datos empieza: {time}.",
			"form.laptop": "Computadora",
			"form.phone": "Teléfono",
			"form.tablet": "Tableta",
			"form.device": "Otro dispositivo",
			"form.agent": "Agente",
			"form.app": "Aplicación",
			"form.unknown": "Tipo desconocido",
			"common.bytes": "{value} B",
			"common.kilobytes": "{value} kB",
			"profile.account": "Preferencias de la cuenta",
			"profile.account.note":
				"Se guardan en tu cuenta y son iguales en cada dispositivo.",
			"profile.account.unread": "Las preferencias de tu cuenta no cargaron.",
			"profile.language.auto": "Idioma del navegador",
			"profile.zone": "Zona horaria",
			"profile.zone.note":
				"Cada fecha y hora de la consola se muestra en esta zona horaria.",
			"profile.zone.count.one": "{count} zona horaria.",
			"profile.zone.count.other": "{count} zonas horarias.",
			"profile.zone.device": "Igual que este dispositivo ({zone})",
			"profile.zone.none": "Ninguna zona horaria coincide con «{query}».",
			"profile.device": "Este dispositivo",
			"profile.device.note": "Se guardan solo en este navegador.",
			"profile.zone.unknown":
				"Este navegador no conoce esta zona horaria. Muestra la hora del dispositivo.",
			"profile.note.stale":
				"Otro dispositivo cambió tus preferencias antes. Tu cambio no se guardó. La consola lee ahora el valor actual.",
			"profile.note.unread":
				"La consola no pudo leer el valor guardado. {reason}",
			"profile.note.reread": "Leer de nuevo",
			"profile.note.saving": "Guardando…",
			"profile.note.saved": "Guardado",
			"profile.note.savedHere": "Guardado en este navegador",
			"profile.note.elsewhere":
				"Otro dispositivo cambió tus preferencias antes. Tu cambio no se guardó, y aquí ves el valor actual.",
			"profile.note.checking":
				"El servicio no confirmó el guardado. La consola lee ahora el valor guardado.",
			"profile.note.unconfirmed":
				"El servicio no confirmó el guardado. Aquí ves el valor guardado.",
			"profile.note.failed": "No se guardó. {reason}",
			"measure.lead":
				"Cuánto usan el servicio tus dispositivos y tus agentes, y qué tan rápido responde.",
			"measure.rest.help":
				"Solicitudes que el plugin de Vaultwire de tus dispositivos envió para sincronizar tus notas, desde las 00:00 UTC. El número real puede ser mayor, porque el servicio no registra cada solicitud. No es un número de facturación. (Nombre técnico: solicitudes REST.)",
			"measure.mcp.help":
				"Solicitudes que tus agentes y aplicaciones enviaron para leer o cambiar tus notas, desde las 00:00 UTC. El número real puede ser mayor, porque el servicio no registra cada solicitud. No es un número de facturación. (Nombre técnico: solicitudes MCP.)",
			"measure.short.rest": "Plugin",
			"measure.short.mcp": "Agentes",
			"measure.diag.window.help":
				"El día UTC que cubren los números de esta página.",
			"measure.diag.observed.help":
				"La parte del día UTC que cubren los números registrados.",
			"measure.diag.coverage.help":
				"Parcial: el servicio no registró todas las solicitudes del día, así que un número real puede ser mayor. Completa: el servicio registró todas las solicitudes. Desconocida: el servicio no lo sabe.",
			"measure.diag.requests.help":
				"Si el servicio tiene los conteos de solicitudes, y si están al día.",
			"measure.diag.latency.help":
				"Si el servicio tiene los tiempos de respuesta de la sincronización, y si están al día. (Nombre técnico: latencia del feed.)",
			"measure.diag.samples.help":
				"El servicio conserva un número limitado de tiempos de respuesta por cada día UTC. El tiempo de respuesta de la sincronización sale de los que conservó.",
			"measure.diag.sampleSpan.help":
				"La hora del tiempo de respuesta más antiguo y del más nuevo que el servicio conservó.",
			"measure.diag.isolate.help":
				"El servicio funciona como una o más instancias. Los números siguientes son de la instancia que respondió esta página. Empiezan de nuevo cuando esa instancia se reinicia. (Nombre técnico: isolate del Worker.)",
			"measure.diag.slots.help":
				"Cuántas lecturas de tu bóveda hace esta instancia a la vez, y cuántas más puede empezar ahora. (Nombre técnico: ranuras de lectura.)",
			"measure.diag.deadline.help":
				"El tiempo máximo que una lectura puede usar su lugar. Después de este tiempo, el lugar queda libre para otra lectura.",
			"measure.diag.expired.help":
				"Cuántas lecturas usaron todo ese tiempo desde que esta instancia empezó. Un número que crece indica lecturas lentas.",
			"measure.diag.leases.help":
				"Lecturas que empezaron y aún no terminaron, por su origen: el plugin o los agentes. (Nombre técnico: leases REST y MCP.)",
			"measure.diag.oldest.help":
				"La lectura del plugin que empezó primero y aún no terminó, con su ruta en el servicio y su edad.",
			"measure.diag.bytes.help":
				"Memoria de trabajo que esta instancia reserva para las solicitudes en curso. El primer número es para las lecturas del plugin. El segundo número lo comparten las solicitudes de agentes y las escrituras. No es la memoria de tus agentes.",
			"measure.diag.reclaimed.help":
				"Lecturas que no terminaron en el tiempo máximo más este tiempo extra. El servicio liberó la memoria de trabajo que reservaba para ellas. No detuvo estas lecturas.",
			"common.minutes": "{value} min",
			"common.hours": "{value} h",
			"measure.short.p95": "Tiempo de respuesta",
			"error.import_capacity.database":
				"La importación se detuvo: la base de datos de tu bóveda está llena. Nada cambió.",
			"error.import_capacity.vault_files":
				"La importación se detuvo: la bóveda llegó a su límite de archivos. Nada cambió.",
			"error.import_capacity.pilot_files":
				"La importación se detuvo: la carpeta de memoria llegó a su límite de archivos. Nada cambió.",
			"error.import_capacity.active_entries":
				"La importación se detuvo: el proyecto llegó a su límite de recuerdos. Nada cambió. Elimina recuerdos que no necesites, o selecciona menos elementos.",
			"error.import_capacity.note_bytes":
				"La importación se detuvo: un elemento es demasiado grande para ser un recuerdo. Nada cambió. Descarta ese elemento e inténtalo de nuevo.",
			"common.days": "{value} d",
			"common.daysHours": "{days} d {hours} h",
		},
	},
);

/** Key of one console text. */
export type TextKey = keyof (typeof TEXTS)["en"];
