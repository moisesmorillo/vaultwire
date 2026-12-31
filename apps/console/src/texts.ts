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
		"nav.label": "Owner navigation",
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
		"service.host": "Host",
		"service.worker": "Worker",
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
		"common.help": "About: {label}",
		"common.pageTotals": "Totals of this page",
		"common.active": "Active",
		"common.revoked": "Revoked",
		"common.actions": "Actions",
		"common.state": "State",
		"common.underTenthMb": "under 0.1 MB",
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
			"The server did not answer this request. Your data did not change.",
		"state.unavailable.title": "The service is not available now",
		"state.unavailable.body":
			"The server could not complete this read. Wait a moment, then try again.",
		"state.offline.title": "You are offline",
		"state.offline.body":
			"The console cannot reach the server. Check the connection, then try again.",
		"state.session.title": "Your session ended",
		"state.session.body":
			"Cloudflare Access needs a new sign-in. Reload the page to sign in again.",
		"state.session.reload": "Reload and sign in",
		"state.notFound.title": "This page does not exist",
		"state.notFound.body": "Select a section in the menu.",
		"state.forbidden.title": "The server refused this read",
		"state.forbidden.body":
			"The signed-in account is not the owner of this vault.",

		// Errors by API code
		"error.unauthorized":
			"Your session ended. Reload the page to sign in again.",
		"error.forbidden": "The server refused the request.",
		"error.not_found": "The item no longer exists.",
		"error.unavailable":
			"The service is not available now. Try again in a moment.",
		"error.invalid_form": "The request was not valid. Nothing changed.",
		"error.csrf_rejected":
			"The server did not accept the state of the request.",
		"error.invalid_client_name": "Write a name of 1 to 80 characters.",
		"error.client_not_found": "The client no longer exists.",
		"error.client_removal_blocked":
			"Client removal needs revocation and complete provider cleanup.",
		"error.oauth_cleanup_unavailable":
			"OAuth cleanup is unavailable. The client was not revoked.",
		"error.invalid_action": "The form is not valid.",
		"error.invalid_budget":
			"Write whole numbers from 0 through 1000000. The daily budget cannot exceed the monthly budget.",
		"error.confirm_zero_required":
			"Confirm the zero budget. Zero stops semantic recall and indexing.",
		"error.alias_gone": "The alias is no longer active.",
		"error.project_gone": "The project no longer exists.",
		"error.grant_gone": "The grant is no longer live.",
		"error.conflict_gone": "The conflict is no longer open.",
		"error.memory_state_unavailable": "The memory state is not available.",
		"error.project_in_use":
			"The project has a live grant, an open conflict or memory records. Revoke its machines and resolve its conflicts first. A project with memory records cannot be deleted yet.",
		"error.stale_revision":
			"The memory state changed. Review it and try again.",
		"error.invalid_selection": "Select from 1 through 64 memories.",
		"error.form_used":
			"This form was already used or is too old, so it deleted nothing. Select the memories again.",
		"error.project_suspended":
			"The project is suspended, so nothing was deleted. Resume the project to delete memories.",
		"error.records_changed":
			"Some of these memories changed or are already deleted. The list shows the current memories.",
		"error.import_invalid":
			"Select 1 to 25 items and confirm general memory separately.",
		"error.import_form_used": "This form expired or was already used.",
		"error.import_suspended": "The project is suspended. Nothing changed.",
		"error.import_changed":
			"The selection changed, expired or was already processed. Review the current list.",
		"error.import_capacity":
			"Import stopped at the {limit} limit. Nothing changed.",
		"error.blob_gc_unavailable":
			"Blob collection is not available now. Marks remain.",
		"error.offline": "You are offline. Nothing changed. Try again.",
		"error.unexpected":
			"The server gave an answer that is not an answer of the console API.",

		// Overview
		"overview.title": "Overview",
		"overview.attention": "Needs attention",
		"overview.attention.none": "Nothing needs attention.",
		"overview.attention.cleanup.one":
			"{count} revoked access was not removed completely.",
		"overview.attention.cleanup.other":
			"{count} revoked accesses were not removed completely.",
		"overview.attention.issues.one": "{count} memory issue is open.",
		"overview.attention.issues.other": "{count} memory issues are open.",
		"overview.attention.conflicts.one": "{count} memory conflict is open.",
		"overview.attention.conflicts.other": "{count} memory conflicts are open.",
		"overview.attention.imports.one":
			"{count} staged import item waits for your review.",
		"overview.attention.imports.other":
			"{count} staged import items wait for your review.",
		"overview.attention.review": "Review",
		"overview.devices": "Devices",
		"overview.devices.empty":
			"No device is connected. Connect Obsidian with the Vaultwire plugin.",
		"overview.devices.neverSeen": "Not seen yet",
		"overview.devices.more":
			"This list has only the devices among the first {count} clients.",
		"overview.requests": "Requests",
		"overview.requests.more": "See all measurements",
		"overview.clients": "Clients by kind",
		"overview.clients.manage": "Manage clients",
		"overview.clients.note": "Counts of the first {count} clients.",
		"view.bars": "Bars",
		"view.compact": "Compact rings",
		"view.large": "Large rings",

		// Clients
		"clients.title": "Connected clients",
		"clients.lead": "Manage registered clients and retained grant history.",
		"clients.total.active": "Active grants",
		"clients.total.revoked": "Revoked grants",
		"clients.total.cleanup": "Cleanup pending",
		"clients.total.active.short": "Active",
		"clients.total.revoked.short": "Revoked",
		"clients.total.cleanup.short": "Cleanup",
		"clients.help.active":
			"A grant is the permission that you gave a client on the consent page. While a grant is active, the client can read and change your vault. Revoke the client to stop it.",
		"clients.help.revoked":
			"A revoked grant gives no access. The list keeps it as history.",
		"clients.help.cleanup":
			"The service did not yet delete the access tokens of these revoked grants. Revoke the client again to try the deletion again.",
		"clients.row.grants.one": "{count} active grant",
		"clients.row.grants.other": "{count} active grants",
		"clients.column.client": "Client",
		"clients.column.kind": "Kind",
		"clients.column.grants": "Active grants",
		"clients.state.none": "No grants",
		"clients.footnote":
			"The counts include old grants that the history keeps. An active grant is a permission that you did not revoke. It does not show that the client is connected now.",
		"clients.empty": "No connected clients.",
		"clients.unknown": "Unknown client",
		"clients.unknown.body":
			"The client list does not have this client. Its retained grants are below.",
		"clients.fact.id": "Client id",
		"clients.fact.kind": "Kind",
		"clients.fact.active": "Active grants",
		"clients.fact.cleanup": "Cleanup pending",
		"clients.fact.created": "Registered",
		"clients.fact.lastSeen": "Last seen",
		"clients.rename": "Rename",
		"clients.rename.label": "Name",
		"clients.rename.save": "Save name",
		"clients.rename.done": "The client has a new name.",
		"clients.revoke": "Revoke",
		"clients.revoke.title": "Revoke {name}?",
		"clients.revoke.body":
			"Every grant of this client stops now. The client must ask for access again.",
		"clients.revoke.confirm": "Confirm: revoke",
		"clients.revoke.done": "The client is revoked.",
		"clients.revoke.retry":
			"Provider cleanup is pending. Select Revoke to run the cleanup again.",
		"clients.remove": "Remove",
		"clients.remove.title": "Remove {name}?",
		"clients.remove.body":
			"The client leaves this list. Vault content and the denial of its grants stay.",
		"clients.remove.confirm": "Confirm: remove",
		"clients.remove.blocked": "Complete provider cleanup before removal.",
		"clients.remove.done": "The client is removed.",
		"grants.title": "Client grants",
		"grants.column.grant": "Grant",
		"grants.column.granted": "Granted",
		"grants.column.cleanup": "Cleanup",
		"grants.cleanup.pending": "Pending",
		"grants.cleanup.complete": "Complete",
		"grants.cleanup.none": "Not pending",
		"grants.empty": "No grants.",

		// Backups
		"backups.title": "Backups",
		"backups.lead":
			"A backup runs each hour. The service keeps each backup for 15 days.",
		"backups.create": "Create a backup now",
		"backups.started": "The backup started. The list shows its progress.",
		"backups.failedNow": "The backup failed. {kind}",
		"backups.schedule": "Backup schedule",
		"backups.last": "Last backup",
		"backups.next": "Next run",
		"backups.next.short": "Next",
		"backups.retained": "Retained",
		"backups.retained.one": "{count} backup",
		"backups.retained.other": "{count} backups",
		"backups.help.next":
			"The service makes one backup at the start of each hour, in UTC.",
		"backups.help.retained":
			'The backups that you can download now, and their size. The storage removes the file of a backup after 15 days. That backup stays in the list with the state "File removed", and this count does not include it.',
		"backups.completed": "History",
		"backups.column.created": "Created",
		"backups.column.state": "State",
		"backups.column.duration": "Duration",
		"backups.column.size": "Size",
		"backups.column.download": "Download",
		"backups.download": "Download",
		"backups.download.label": "Download the backup of {time}",
		"backups.completed.empty": "No backups.",
		"backups.state.in_progress": "In progress",
		"backups.state.complete": "Complete",
		"backups.state.failed": "Failed",
		"backups.state.removed": "File removed",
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
			"The storage removed the file of this backup after 15 days. It has no download.",
		"backups.attention.stale":
			"The newest complete backup is from {age}. A backup must end each hour.",
		"backups.attention.none": "No backup is complete.",
		"backups.attention.failed": "The last backup failed {age}. {kind}",

		// Storage
		"storage.title": "Storage",
		"storage.lead":
			"See what uses space, and free the space of files that nothing uses.",
		"storage.free.value": "{bytes} to free",
		"storage.free.files.one": "{count} unused file",
		"storage.free.files.other": "{count} unused files",
		"storage.free.what":
			"An unused file is an attachment that no note and no kept version uses.",
		"storage.free.action": "Free space",
		"storage.none.title": "Nothing to free",
		"storage.none.never": "No cleanup has run yet.",
		"storage.none.nodata": "No data about the last cleanup.",
		"storage.run.removing": "The service removes the selected files.",
		"storage.stopped.do":
			"What to do: keep the attachment on your device. Obsidian sends it again by itself when this state is resolved. This page has no action that resolves the state: the service needs an update.",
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
		"storage.stopped.title": "Cleanup stopped",
		"storage.stopped.body":
			"The service does not know if its last removal finished. To keep your files safe, it removes nothing more. Your notes do not change. A new cleanup cannot start from this page.",
		"storage.stopped.uploads.one":
			"Until this state is resolved, the service refuses the upload of an attachment that has the same content as the {count} file that the cleanup selected. Other uploads work.",
		"storage.stopped.uploads.other":
			"Until this state is resolved, the service refuses the upload of an attachment that has the same content as one of the {count} files that the cleanup selected. Other uploads work.",
		"storage.usage": "What uses space",
		"storage.usage.notes": "Database",
		"storage.usage.notes.help":
			"The whole database of the service: the text of your notes, their kept versions, the activity record and the other records of the service. At the limit, the service accepts no new content.",
		"storage.usage.attachments": "Attachments",
		"storage.usage.attachments.help":
			"Images, PDF files and other files that a note or a kept version uses. They have no limit. Above the warning level, the service tells you that the use is high.",
		"storage.usage.backups": "Backups",
		"storage.usage.backups.help":
			"The backups that you can download now. The storage removes a backup after 15 days, and this number does not include it. The cleanup never removes a backup.",
		"storage.usage.limit": "of {limit} limit",
		"storage.usage.warning": "of {limit} warning level",
		"storage.usage.backups.one": "{count} backup",
		"storage.usage.backups.other": "{count} backups",
		"storage.confirm.title": "Free {bytes}?",
		"storage.confirm.removes.one":
			"This removes {count} file that no note and no kept version uses.",
		"storage.confirm.removes.other":
			"This removes {count} files that no note and no kept version uses.",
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
		"storage.details.request": "Removal request",
		"storage.delete.idle": "None open",
		"storage.delete.active": "Open",
		"storage.delete.unknown": "Result unknown",
		"storage.details.step": "Last step",
		"storage.failure.none": "No failure",
		"storage.failure.some": "Failed. The selection stays for the next try.",
		"storage.details.last": "Last cleanup",
		"storage.details.next": "Run the next step now",
		"storage.details.steps":
			"A cleanup runs in small steps: it selects the unused files, then it removes them. The service runs one step each minute.",
		"storage.details.safety":
			"The cleanup looks only at attachment files and never at backups. It selects a file only when no note, no kept version and no running backup uses it. It makes this check one time, when it selects the file. From then until the removal, the service refuses each new use of that file.",
		"storage.retry.title": "The storage facts are not available now",
		"storage.retry.body":
			"The service could not count the unused files. This read removed nothing. Try again in a moment.",

		// Measurements
		"measure.title": "Service measurements",
		"measure.fresh": "Fresh",
		"measure.stale": "Stale",
		"measure.freshness.fresh": "fresh",
		"measure.freshness.stale": "stale",
		"measure.help": "Explain: {subject}",
		"measure.today": "UTC day {day}",
		"measure.today.unknown": "UTC day, date unknown",
		"measure.window.unknown":
			"The service did not say which time this data covers.",
		"measure.window": "UTC day {day}. Recorded from {from} to {to} UTC.",
		"measure.rest": "REST requests",
		"measure.mcp": "MCP requests",
		"measure.requests.help":
			"Requests that the service counted since 00:00 UTC. The real count can be higher, because a request that the service did not record is not here. This is not a billing number.",
		"measure.p95": "Sync response time (95 of 100)",
		"measure.p95.help":
			"Of each 100 feed answers of this UTC day, 95 were ready in this time or less. The time starts when the request arrives and ends when the answer starts. It does not include the download or the work of the plugin.",
		"measure.slots": "Read slots in use",
		"measure.slots.value": "{held} of {limit}",
		"measure.slots.label": "{held} of {limit} read slots in use",
		"measure.slots.unknown": "Read slot use is unknown",
		"measure.slots.help":
			"Reads that run now on the server instance that answered this page, of the most that it runs at one time. Another instance has its own count.",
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
			"The service keeps one record for each hour with a request, for {days} days. The history shows here after the next request of a client.",
		"measure.history.failed": "The history did not load.",
		"measure.chart.requests.1": "Requests by hour",
		"measure.chart.requests.6": "Requests for each 6 hours",
		"measure.chart.requests.24": "Requests by day",
		"measure.chart.requests.help":
			"Requests that the service recorded in the time of each bar. The real number can be higher, because the service does not record each request. A place without a bar has no data. That does not mean zero requests.",
		"measure.chart.latency.1": "Feed answer time by hour",
		"measure.chart.latency.6": "Feed answer time for each 6 hours",
		"measure.chart.latency.24": "Feed answer time by day",
		"measure.chart.latency.help":
			"Time to prepare a feed answer. The line is a time that 95 of each 100 answers of that hour or day did not pass. The faint band above it goes up to the slowest answer. Each step of the scale is some times the step below, so short and long times fit in one chart.",
		"measure.series.p95": "Time for 95 of 100 answers",
		"measure.series.max": "Slowest answer",
		"measure.series.band": "Up to the slowest answer",
		"measure.series.samples": "Answers measured",
		"measure.series.hours": "Hours with data",
		"measure.above.short": "> {value}",
		"measure.above": "above {value}",
		"measure.hour.absent": "No data for this time",
		"measure.hour.unknown": "The stored data of this time is not valid",
		"measure.hour.noFeed": "No feed answer in this time",
		"measure.chart.keys": "{title}. Use the arrow keys to read one bar.",
		"measure.chart.table": "{title}: times with data",
		"measure.chart.legend": "Series of {title}",
		"measure.readout.requests": "{hour}: REST {rest}, MCP {mcp}, total {total}",
		"measure.readout.latency":
			"{hour}: 95 of 100 answers {p95}, slowest {max}, {samples} answers",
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
		"measure.clients.split": "REST {rest} · MCP {mcp}",
		"measure.storage": "Storage",
		"measure.storage.of": "{value} of {limit}",
		"measure.database": "Database",
		"measure.database.help":
			"Size of the database that holds the notes and their history, read when this page loaded.",
		"measure.database.help.limit":
			"{text} The bar shows the size as a part of the limit of the service.",
		"measure.blobs": "Attachments",
		"measure.blobs.help":
			"Size of the attachments that a file or a kept revision uses. Each attachment counts one time. This is not the size of the complete bucket. The service has no limit for it.",
		"measure.unknownReason": "Unknown ({reason})",
		"measure.clients": "Clients of the UTC day",
		"measure.column.client": "Client",
		"measure.column.total": "Total",
		"measure.column.lastFeed": "Last feed request",
		"measure.column.interval": "Time between feed requests",
		"measure.interval.help":
			"The shortest time between two feed requests of this client in this UTC day was {min}. The longest time was {max}.",
		"measure.interval.subject": "{column}, {client}",
		"measure.lastFeed.short": "last request",
		"measure.interval.unknown": "Unknown",
		"measure.interval.unknown.help":
			"The service needs two feed requests of this client in this UTC day to calculate this time.",
		"measure.interval.outOfOrder":
			"Some feed requests of this client arrived out of order, so the service cannot calculate this time.",
		"measure.clients.empty":
			"No client has a recorded request in this UTC day. That does not mean zero requests.",
		"measure.clients.link": "Connected clients",
		"measure.diag": "Diagnostics",
		"measure.diag.span": "{from} to {to}",
		"measure.diag.window": "Day",
		"measure.diag.observed": "Recorded",
		"measure.diag.coverage": "Coverage",
		"measure.diag.requests": "Request data",
		"measure.diag.latency": "Latency data",
		"measure.diag.state": "{status}, {freshness}",
		"measure.diag.samples": "Latency samples kept",
		"measure.samples.value": "{count} of {total}",
		"measure.samples.capped": "The daily limit removed older samples.",
		"measure.samples.open": "The daily limit removed no sample.",
		"measure.diag.sampleSpan": "Sample window",
		"measure.diag.isolate": "Server instance",
		"measure.diag.isolate.note":
			"The numbers below are of the instance that answered this page. They start again when the instance restarts.",
		"measure.diag.slots": "Read slots",
		"measure.diag.slots.value":
			"{active} in use, {available} free, limit {limit}",
		"measure.diag.deadline": "Longest time of one read",
		"measure.diag.expired": "Reads that reached that time",
		"measure.diag.leases": "Reads not yet settled",
		"measure.diag.leases.value": "REST {rest}, MCP {mcp}",
		"measure.diag.oldest": "Oldest REST read",
		"measure.diag.oldest.value": "{route}, {age}",
		"measure.diag.none": "None",
		"measure.diag.bytes": "Memory reserved for reads",
		"measure.diag.bytes.value": "REST {rest}, shared {shared}",
		"measure.diag.reclaimed": "Reads released after the grace of {grace}",
		"measure.json": "Measurement JSON",
		"measure.view": "View",
		"measure.view.charts": "Charts",
		"measure.view.table": "Table",
		"measure.table": "History by hour",
		"measure.table.hour": "Hour",
		"measure.table.clients": "Clients",
		"measure.table.clients.count.one": "{count} client",
		"measure.table.clients.count.other": "{count} clients",
		"measure.table.clients.more": "{count} or more",
		"measure.table.clients.moreCount.one": "{count} or more clients",
		"measure.table.clients.moreCount.other": "{count} or more clients",
		"measure.table.clients.week":
			"The service gives the clients of the last {days} days only.",
		"measure.table.clients.none": "No client made a request in this hour.",
		"measure.table.p95.short": "sync",
		"measure.table.requests": "Only hours with requests",
		"measure.table.count": "Hours {from} to {to} of {total}",
		"measure.table.empty.filtered": "No recorded hours match.",
		"measure.table.empty.page": "No older hour in this range.",
		"measure.table.absent": "No data",
		"measure.table.noFeed": "No answer",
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
		"measure.table.detail.buckets": "Feed answers by time",
		"measure.table.detail.gone": "This hour left the selected range.",
		"measure.table.bucket.first": "Up to {to}",
		"measure.table.bucket.middle": "Above {from}, up to {to}",
		"measure.table.bucket.last": "Above {from}",

		// Memory
		"memory.title": "Memory",
		"memory.lead": "Projects, machines and limits of agent memory.",
		"memory.tabs": "Memory sections",
		"memory.tab.projects": "Projects",
		"memory.tab.machines": "Machines",
		"memory.tab.recall": "Semantic recall",
		"memory.tab.health": "Health",
		"memory.general": "General memory",
		"memory.import": "Import",
		"memory.import.count": "Import ({count})",
		"memory.import.note":
			"Import brings the memories of another tool into Vaultwire. An agent stages each memory for one project. Open a project to review its staged items, then publish or discard each one.",
		"memory.import.arrive":
			"To import, ask an agent that has the Vaultwire memory plugin to import the memory of another tool. Its items then wait here for your review. An item that you do not publish expires.",
		"memory.import.row.one": "{count} staged item",
		"memory.import.row.other": "{count} staged items",
		"memory.staged": "Staged items",
		"memory.staged.short": "Staged",
		"memory.totals": "Memory totals",
		"memory.help.alias":
			"An alias is one address of a repository. A project can have more than one, for example after a rename. Agents find the project by each active alias.",
		"memory.help.staged":
			"A staged item is a memory that an agent brought from another tool. It is not memory yet: agents do not read it before you publish it.",
		"memory.help.general":
			"General memory holds what applies to each project. Each agent with memory reads it, in each project.",
		"memory.search": "Search by project or alias",
		"memory.search.none": "No project matches this search.",
		"memory.search.count": "The list shows {shown} of {total} projects.",
		"memory.row.actions": "Actions: {path}",
		"memory.row.aliases.one": "{count} alias",
		"memory.row.aliases.other": "{count} aliases",
		"memory.row.grants.one": "{count} grant",
		"memory.row.grants.other": "{count} grants",
		"memory.projects.note": "A suspended project stops all its grants.",
		"memory.projects.empty": "No memory projects.",
		"memory.column.project": "Project",
		"memory.column.grants": "Grants",
		"memory.column.aliases": "Aliases",
		"memory.state.active": "active",
		"memory.state.suspended": "suspended",
		"memory.state.withdrawn": "withdrawn",
		"memory.suspend": "Suspend",
		"memory.resume": "Resume",
		"memory.suspend.done": "The project is suspended.",
		"memory.resume.done": "The project is active.",
		"memory.delete": "Delete",
		"memory.delete.title": "Delete {path}?",
		"memory.delete.body":
			"Delete {path} and its aliases. You cannot undo this action.",
		"memory.delete.confirm": "Confirm: delete",
		"memory.delete.done": "The project is deleted.",
		"memory.withdraw.label": "Withdraw {alias}",
		"memory.withdraw.title": "Withdraw {alias}?",
		"memory.withdraw.body":
			"Withdraw {alias} from {path}. Grants pinned to this alias stop.",
		"memory.withdraw.confirm": "Confirm: withdraw",
		"memory.withdraw.done": "The alias is withdrawn.",
		"memory.machines.note":
			"Each row is one live memory grant. Revoke a machine that you no longer use.",
		"memory.machines.empty": "No enrolled machines.",
		"memory.column.client": "Client",
		"memory.column.role": "Role",
		"memory.column.lastUsed": "Last used",
		"memory.column.capture": "Capture",
		"memory.column.recall": "Recall",
		"memory.noProject": "No project",
		"memory.created": "Created {time}",
		"memory.switch.capture": "Capture for {name}",
		"memory.switch.recall": "Recall for {name}",
		"memory.switch.done": "The switch changed.",
		"memory.revoke.label": "Revoke client {name}",
		"memory.revoke.title": "Revoke {name}?",
		"memory.revoke.body":
			"Revoke {name}. Every grant of this client stops, its vault grants included.",
		"memory.revoke.confirm": "Confirm: revoke client",
		"memory.revoke.done": "The client is revoked.",
		"memory.recall.note":
			"The budget is a safety cap. Past the cap, recall uses text only.",
		"memory.budget.default":
			"Default budget: {daily} recalls per day, {monthly} per month.",
		"memory.budget.owner":
			"Budget set by the owner: {daily} recalls per day, {monthly} per month.",
		"memory.budget.off": "Semantic recall is off.",
		"memory.use.none": "Semantic use: not counted yet.",
		"memory.use.counts":
			"Semantic use: {today} recalls today, {month} this month, {reserve} held in reserve.",
		"memory.budget.daily": "Recalls per UTC day",
		"memory.budget.monthly": "Recalls per UTC month",
		"memory.budget.confirmZero": "Confirm a zero budget",
		"memory.budget.save": "Save budget",
		"memory.budget.done": "The budget is saved.",
		"memory.issues": "Issues",
		"memory.issues.note":
			"The server closes an issue when a later check or capture passes.",
		"memory.issues.empty": "No open memory issues.",
		"memory.issues.firstSeen": "First seen {time}",
		"memory.conflicts": "Conflicts",
		"memory.conflicts.note":
			"A conflict note holds a replacement that arrived after its target changed. Both versions stay in the vault. Compare them in Obsidian, then mark the conflict as resolved.",
		"memory.conflicts.empty": "No open conflicts.",
		"memory.conflicts.opened": "{project}, opened {time}",
		"memory.conflicts.resolve": "Mark as resolved",
		"memory.conflicts.resolve.label": "Mark as resolved: {path}",
		"memory.conflicts.done": "The conflict is resolved.",
		"memory.quarantine": "Quarantine",
		"memory.quarantine.note": "Recall never reads these files.",
		"memory.quarantine.empty": "No files in quarantine.",
		"memory.quarantine.more": "More files exist.",

		// Memory issues
		"issue.capacity.capture": "Capture stopped for {project}: {reason}",
		"issue.capacity.replace": "Replacements stopped for {project}: {reason}",
		"issue.capacity.limit":
			"Capture stopped for {project} at the limit {limit}.",
		"issue.capacity.database": "the vault database is full.",
		"issue.capacity.vault_files": "the vault is at its file limit.",
		"issue.capacity.pilot_files": "the memory folder is at its file limit.",
		"issue.capacity.active_entries":
			"the project is at its active entry limit.",
		"issue.capacity.archive": "the project archive is full.",
		"issue.capacity.conflicts":
			"the project has too many open conflicts. Resolve a conflict first. It clears after the next replacement passes.",
		"issue.capacity.reconcile": "the database has no room for a repair pass.",
		"issue.oversized": "A memory note is too large to read: {subject}.",
		"issue.invalid": "A memory note does not parse: {subject}.",
		"issue.mismatch":
			"A memory note has authority fields that differ from the ledger, so recall skips it: {subject}.",
		"issue.misnamed":
			"A memory note has a file name that does not match its memory ID: {subject}.",
		"issue.duplicate":
			"A memory note repeats another current fact, so recall skips it: {subject}.",
		"issue.unbound":
			"A file in a memory folder is not bound to a memory record: {subject}.",
		"issue.inactive":
			"A file is at the path of a retired, superseded or withdrawn memory record: {subject}.",
		"issue.index_debt":
			"A memory record waits for semantic indexing, so recall finds it by text only: {subject}.",
		"issue.projection_error": "Memory could not process a change to {subject}.",
		"issue.configuration":
			"The server is not configured for semantic memory ({subject}).",
		"issue.issue_overflow":
			"More issues are open than the server records. Fix the listed issues first.",

		// Memory records
		"records.title": "Memories",
		"records.back": "Memory",
		"records.count.one": "{label}: {count} memory, newest first.",
		"records.count.other": "{label}: {count} memories, newest first.",
		"records.reads": "This text is what an agent reads.",
		"records.limit": "Select at most 64 memories at a time.",
		"records.suspended":
			"This project is suspended, so agents get none of these memories. Resume the project to delete memories.",
		"records.incomplete":
			"The list is not complete. The server checks the notes again. Open the page later.",
		"records.suppressed.one":
			"Recall skips {count} more record. The issues on the memory page say why.",
		"records.suppressed.other":
			"Recall skips {count} more records. The issues on the memory page say why.",
		"records.empty": "No memories.",
		"records.column.memory": "Memory",
		"records.column.kind": "Kind",
		"records.column.learned": "Learned",
		"records.column.writer": "Last written by",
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
		"records.meta": "{kind} · learned {time} · last written by {writer}",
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
		"import.title": "Import",
		"import.preview.title": "Preview import",
		"import.more": "{count} more pending.",
		"import.empty": "No staged items.",
		"import.meta":
			"{kind} · Origin: {origin} · Agent hint: {hint} · Client: {client} · Expires: {time}",
		"import.destination": "Destination",
		"import.destination.for": "Destination of: {condition}",
		"import.destination.project": "project",
		"import.destination.general": "general",
		"import.destination.discard": "discard",
		"import.preview": "Preview import",
		"import.selected.one": "{count} item selected",
		"import.selected.other": "{count} items selected",
		"kind.device": "Device",
		"kind.agent": "Agent",
		"kind.app": "App",
		"import.effect.published_project": "Publish to the project.",
		"import.effect.published_general": "Publish to general memory.",
		"import.effect.discarded": "Discard.",
		"import.effect.duplicate": "Already a memory. Remove the staged item only.",
		"import.effect.retired": "Retired memory. Remove the staged item only.",
		"import.confirmGeneral": "I approve general memory for all projects.",
		"import.confirm": "Confirm import",
		"import.back": "Change the selection",
		"import.published":
			"Published {project} to the project and {general} to general memory, with {duplicate} duplicate, {retired} retired and {discarded} discarded.",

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
			"The console could not read the service facts, so it does not know if agent memory is on. It tries again by itself.",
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
		"measure.status.observed": "observed",
		"measure.status.unknown": "unknown",
		"measure.coverage.partial": "partial",
		"measure.coverage.complete": "complete",
		"measure.coverage.unknown": "unknown",
		"measure.reason.not_observed": "not observed",
		"measure.reason.invalid_state": "invalid state",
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
		"backups.kind.unknown": "The server gave no cause.",
		"memory.role.recall": "recall",
		"memory.role.adapter": "adapter",
		"memory.role.importer": "importer",
		"memory.kind.decision": "decision",
		"memory.kind.convention": "convention",
		"memory.kind.incident": "incident",
		"memory.kind.procedure": "procedure",
		"memory.review.changed":
			"The memory state changed after this confirmation opened, so the console sent nothing new. Close this window, examine the current state, then decide again.",
		"records.review.changed":
			"One or more of these memories changed after this preview opened. Close this window, examine the current list, then select again.",
		"import.review.changed":
			"The staged items changed after this preview opened. Go back to the list, examine it, then select again.",
		"clients.remove.changed":
			"The grants of this client changed after this confirmation opened. Close this window and examine the client again.",
		"memory.budget.invalid":
			"Write a whole number from 0 through 1000000 in each field. An empty field is not zero.",
		"memory.budget.order": "The daily budget cannot exceed the monthly budget.",
		"clients.late.failed": "{name}: the change failed. {reason}",
		"clients.busy.running":
			"A change of {name} runs now. You can change this client when it ends.",
		"clients.busy.unverified":
			"The result of a change of {name} is not known yet. The console reads the data again. You can change this client after that.",
		"clients.late.done": "{name}: {done}",
		"import.suspended.title": "The project is suspended",
		"import.suspended.memory": "Open Memory to resume the project",
		"session.retry": "Read the service facts again",
		"error.mismatch":
			"The console and the server have different versions. Reload the page to get the current console.",
		"error.not_sent.busy":
			"Another tab of this browser was busy with a change, so the console did not send this one. Nothing changed. Try again.",
		"error.not_sent.lock":
			"The browser did not let the console send the change. Nothing changed. Try again.",
		"error.client_changed":
			"The client changed after you read it. Nothing changed. Review the client and decide again.",
		"state.mismatch.title":
			"The console and the server have different versions",
		"state.mismatch.body":
			"The server gave an answer that this console does not know. Reload the page to get the current console.",
		"state.mismatch.reload": "Reload the page",
		"change.waiting":
			"A change in another tab of this browser runs now. Your change waits for it.",
		"clients.review.changed":
			"This client changed after you opened this dialog. Close the dialog and review the client.",
		// Activity
		"nav.activity": "Activity",
		"activity.lead":
			"The changes of the vault, newest first. The history keeps a change for about 30 days.",
		"activity.filters": "Filters",
		"activity.filter.client": "Client",
		"activity.filter.client.all": "All clients",
		"activity.filter.folder": "Folder",
		"activity.filter.query": "Path contains",
		"activity.filter.active.one": "{count} active",
		"activity.filter.active.other": "{count} active",
		"activity.filter.results.one": "{count} change on this page.",
		"activity.filter.results.other": "{count} changes on this page.",
		"activity.filter.clear": "Clear filters",
		"activity.list": "Changes",
		"activity.column.change": "Note or file",
		"activity.column.operation": "Change",
		"activity.column.time": "Time",
		"activity.op.put": "Written",
		"activity.op.delete": "Deleted",
		"activity.op.rename": "Renamed",
		"activity.from": "Earlier path",
		"activity.path.hidden": "Hidden characters show as codes",
		"activity.filter.hidden":
			"The filter “{field}” holds characters that do not show: {value}",
		"activity.filter.refused":
			"The server did not accept these filters. Change a filter.",
		"activity.detail.more": "Details",
		"activity.diff.ending.added":
			"The new text ends with a line feed. The old text did not.",
		"activity.diff.ending.removed":
			"The new text has no line feed at its end. The old text had one.",
		"activity.empty": "The history has no change.",
		"activity.empty.filtered": "No change matches these filters.",
		"activity.range.empty":
			"No change matches in this range. Older changes exist.",
		"activity.range.short":
			"The server examined one range of the history. Older changes can match.",
		"activity.range.next": "Search older changes",
		"activity.newest": "Newest changes",
		"activity.total.newest": "Newest change",
		"activity.total.oldest": "Oldest change",
		"activity.total.newest.short": "Newest",
		"activity.total.oldest.short": "Oldest",
		"activity.floor":
			"This is the oldest change that the history keeps. Older changes are no longer kept.",
		"activity.detail.title": "Change {seq}",
		"activity.detail.facts": "Facts of the change",
		"activity.detail.revision": "Revision",
		"activity.detail.size": "Size",
		"activity.detail.kind": "Content",
		"activity.kind.text": "Text",
		"activity.kind.blob": "File without text lines",
		"activity.detail.clientId": "Client ID",
		"activity.detail.sequence": "Sequence",
		"activity.detail.notKept": "Not kept",
		"activity.detail.gone":
			"This change is not in the history. The history keeps a change for about 30 days.",
		"activity.detail.failed": "The detail did not load.",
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
			"This change moved the note to a new path. The text did not change.",
		"activity.diff.binary":
			"The server keeps this revision as a file without text lines: an attachment, or a note above 1,000,000 bytes. The console shows no text change for it.",
		"activity.diff.too_large":
			"A text of this change has more than 256 KiB. The console does not show it.",
		"activity.diff.predecessor_pruned":
			"The history no longer keeps the text before this change, so the console cannot compare.",
		"activity.diff.revision_pruned":
			"The history no longer keeps the text of this change.",
		"activity.diff.already_absent":
			"This change deleted a path that had no content. No text changed.",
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
			"Last 24 hours: {rest} REST and {mcp} MCP requests in the hours with data.",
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
		"profile.zone.search": "Search time zones",
		"profile.zone.device": "Same as this device ({zone})",
		"profile.zone.none": "No time zone has this text.",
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
	},
	{
		es: {
			"app.title": "Vaultwire · Consola del propietario",
			"app.name": "Consola del propietario",
			"app.noscript": "La consola del propietario necesita JavaScript.",
			"app.skip": "Ir al contenido",
			"nav.label": "Navegación del propietario",
			"nav.overview": "Resumen",
			"nav.clients": "Clientes",
			"nav.measurements": "Mediciones",
			"nav.backups": "Copias",
			"nav.storage": "Almacenamiento",
			"nav.memory": "Memoria",
			"nav.profile": "Perfil",
			"nav.open": "Abrir el menú",
			"nav.close": "Cerrar el menú",
			"service.label": "Servicio",
			"service.host": "Host",
			"service.worker": "Worker",
			"live.updated": "Actualizado a las {time}",
			"live.updating": "Actualizando",
			"live.offline": "Sin conexión. Datos de las {time}.",
			"live.stale": "Sin actualizar desde las {time}.",
			"common.unknown": "Desconocido",
			"common.never": "Nunca",
			"common.cancel": "Cancelar",
			"common.close": "Cerrar",
			"common.retry": "Reintentar",
			"common.working": "En curso…",
			"common.nextPage": "Página siguiente",
			"common.previous": "Anterior",
			"common.next": "Siguiente",
			"common.rows": "Filas por página",
			"common.paging": "Páginas",
			"common.help": "Acerca de: {label}",
			"common.pageTotals": "Totales de esta página",
			"common.active": "Activo",
			"common.revoked": "Revocado",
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
				"El servidor no respondió a esta solicitud. Tus datos no cambiaron.",
			"state.unavailable.title": "El servicio no está disponible ahora",
			"state.unavailable.body":
				"El servidor no pudo completar esta lectura. Espera un momento y reintenta.",
			"state.offline.title": "No tienes conexión",
			"state.offline.body":
				"La consola no llega al servidor. Revisa la conexión y reintenta.",
			"state.session.title": "Tu sesión terminó",
			"state.session.body":
				"Cloudflare Access pide un nuevo inicio de sesión. Recarga la página para entrar otra vez.",
			"state.session.reload": "Recargar e iniciar sesión",
			"state.notFound.title": "Esta página no existe",
			"state.notFound.body": "Elige una sección en el menú.",
			"state.forbidden.title": "El servidor rechazó esta lectura",
			"state.forbidden.body":
				"La cuenta con la que entraste no es la propietaria de esta bóveda.",

			"error.unauthorized":
				"Tu sesión terminó. Recarga la página para entrar otra vez.",
			"error.forbidden": "El servidor rechazó la solicitud.",
			"error.not_found": "El elemento ya no existe.",
			"error.unavailable":
				"El servicio no está disponible ahora. Reintenta en un momento.",
			"error.invalid_form": "La solicitud no era válida. Nada cambió.",
			"error.csrf_rejected": "El servidor no aceptó el estado de la solicitud.",
			"error.invalid_client_name": "Escribe un nombre de 1 a 80 caracteres.",
			"error.client_not_found": "El cliente ya no existe.",
			"error.client_removal_blocked":
				"Para quitar el cliente, primero revócalo y completa la limpieza del proveedor.",
			"error.oauth_cleanup_unavailable":
				"La limpieza de OAuth no está disponible. El cliente no se revocó.",
			"error.invalid_action": "El formulario no es válido.",
			"error.invalid_budget":
				"Escribe números enteros de 0 a 1000000. El presupuesto diario no puede superar el mensual.",
			"error.confirm_zero_required":
				"Confirma el presupuesto cero. Con cero se detienen la consulta semántica y la indexación.",
			"error.alias_gone": "El alias ya no está activo.",
			"error.project_gone": "El proyecto ya no existe.",
			"error.grant_gone": "La concesión ya no está vigente.",
			"error.conflict_gone": "El conflicto ya no está abierto.",
			"error.memory_state_unavailable":
				"El estado de la memoria no está disponible.",
			"error.project_in_use":
				"El proyecto tiene una concesión vigente, un conflicto abierto o registros de memoria. Primero revoca sus máquinas y resuelve sus conflictos. Un proyecto con registros de memoria todavía no se puede eliminar.",
			"error.stale_revision":
				"El estado de la memoria cambió. Revísalo y reintenta.",
			"error.invalid_selection": "Selecciona de 1 a 64 recuerdos.",
			"error.form_used":
				"Este formulario ya se usó o es muy antiguo, así que no eliminó nada. Selecciona los recuerdos otra vez.",
			"error.project_suspended":
				"El proyecto está suspendido, así que no se eliminó nada. Reanuda el proyecto para eliminar recuerdos.",
			"error.records_changed":
				"Algunos de estos recuerdos cambiaron o ya se eliminaron. La lista muestra los recuerdos actuales.",
			"error.import_invalid":
				"Selecciona de 1 a 25 elementos y confirma la memoria general por separado.",
			"error.import_form_used": "Este formulario venció o ya se usó.",
			"error.import_suspended": "El proyecto está suspendido. Nada cambió.",
			"error.import_changed":
				"La selección cambió, venció o ya se procesó. Revisa la lista actual.",
			"error.import_capacity":
				"La importación se detuvo en el límite {limit}. Nada cambió.",
			"error.blob_gc_unavailable":
				"La recolección de blobs no está disponible ahora. Las marcas permanecen.",
			"error.offline": "No tienes conexión. Nada cambió. Reintenta.",
			"error.unexpected":
				"El servidor dio una respuesta que no es una respuesta de la API de la consola.",

			"overview.title": "Resumen",
			"overview.attention": "Requiere atención",
			"overview.attention.none": "Nada requiere atención.",
			"overview.attention.cleanup.one":
				"{count} acceso revocado no se eliminó por completo.",
			"overview.attention.cleanup.other":
				"{count} accesos revocados no se eliminaron por completo.",
			"overview.attention.issues.one":
				"Hay {count} incidencia de memoria abierta.",
			"overview.attention.issues.other":
				"Hay {count} incidencias de memoria abiertas.",
			"overview.attention.conflicts.one":
				"Hay {count} conflicto de memoria abierto.",
			"overview.attention.conflicts.other":
				"Hay {count} conflictos de memoria abiertos.",
			"overview.attention.imports.one":
				"{count} elemento de importación espera tu revisión.",
			"overview.attention.imports.other":
				"{count} elementos de importación esperan tu revisión.",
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
			"overview.clients.note": "Conteos de los primeros {count} clientes.",
			"view.bars": "Barras",
			"view.compact": "Anillos compactos",
			"view.large": "Anillos grandes",

			"clients.title": "Clientes conectados",
			"clients.lead":
				"Administra los clientes registrados y el historial de concesiones conservado.",
			"clients.total.active": "Concesiones activas",
			"clients.total.revoked": "Concesiones revocadas",
			"clients.total.cleanup": "Limpiezas pendientes",
			"clients.total.active.short": "Activas",
			"clients.total.revoked.short": "Revocadas",
			"clients.total.cleanup.short": "Pendientes",
			"clients.help.active":
				"Una concesión es el permiso que le diste a un cliente en la página de consentimiento. Mientras una concesión está activa, el cliente puede leer y cambiar tu bóveda. Revoca el cliente para detenerlo.",
			"clients.help.revoked":
				"Una concesión revocada no da acceso. La lista la conserva como historial.",
			"clients.help.cleanup":
				"El servicio aún no eliminó los tokens de acceso de estas concesiones revocadas. Revoca el cliente otra vez para intentar la eliminación de nuevo.",
			"clients.row.grants.one": "{count} concesión activa",
			"clients.row.grants.other": "{count} concesiones activas",
			"clients.column.client": "Cliente",
			"clients.column.kind": "Tipo",
			"clients.column.grants": "Concesiones activas",
			"clients.state.none": "Sin concesiones",
			"clients.footnote":
				"Los conteos incluyen concesiones antiguas que el historial conserva. Una concesión activa es un permiso que no revocaste. No indica que el cliente esté conectado ahora.",
			"clients.empty": "No hay clientes conectados.",
			"clients.unknown": "Cliente desconocido",
			"clients.unknown.body":
				"La lista de clientes no tiene este cliente. Abajo están sus concesiones conservadas.",
			"clients.fact.id": "Id. del cliente",
			"clients.fact.kind": "Tipo",
			"clients.fact.active": "Concesiones activas",
			"clients.fact.cleanup": "Limpiezas pendientes",
			"clients.fact.created": "Registrado",
			"clients.fact.lastSeen": "Visto por última vez",
			"clients.rename": "Cambiar nombre",
			"clients.rename.label": "Nombre",
			"clients.rename.save": "Guardar nombre",
			"clients.rename.done": "El cliente tiene un nombre nuevo.",
			"clients.revoke": "Revocar",
			"clients.revoke.title": "¿Revocar {name}?",
			"clients.revoke.body":
				"Todas las concesiones de este cliente se detienen ahora. El cliente debe pedir acceso otra vez.",
			"clients.revoke.confirm": "Confirmar: revocar",
			"clients.revoke.done": "El cliente está revocado.",
			"clients.revoke.retry":
				"La limpieza del proveedor está pendiente. Elige Revocar para ejecutarla otra vez.",
			"clients.remove": "Quitar",
			"clients.remove.title": "¿Quitar {name}?",
			"clients.remove.body":
				"El cliente sale de esta lista. El contenido de la bóveda y la denegación de sus concesiones se conservan.",
			"clients.remove.confirm": "Confirmar: quitar",
			"clients.remove.blocked":
				"Completa la limpieza del proveedor antes de quitarlo.",
			"clients.remove.done": "El cliente se quitó.",
			"grants.title": "Concesiones del cliente",
			"grants.column.grant": "Concesión",
			"grants.column.granted": "Concedida",
			"grants.column.cleanup": "Limpieza",
			"grants.cleanup.pending": "Pendiente",
			"grants.cleanup.complete": "Completa",
			"grants.cleanup.none": "No pendiente",
			"grants.empty": "Sin concesiones.",

			"backups.title": "Copias de seguridad",
			"backups.lead":
				"Se crea una copia cada hora. El servicio conserva cada copia 15 días.",
			"backups.create": "Crear copia ahora",
			"backups.started": "La copia comenzó. La lista muestra su progreso.",
			"backups.failedNow": "La copia falló. {kind}",
			"backups.schedule": "Calendario de copias",
			"backups.last": "Última copia",
			"backups.next": "Próxima ejecución",
			"backups.next.short": "Próxima",
			"backups.retained": "Conservadas",
			"backups.retained.one": "{count} copia",
			"backups.retained.other": "{count} copias",
			"backups.help.next":
				"El servicio crea una copia al inicio de cada hora, en UTC.",
			"backups.help.retained":
				"Las copias que puedes descargar ahora, y su tamaño. El almacenamiento elimina el archivo de una copia después de 15 días. Esa copia sigue en la lista con el estado «Archivo eliminado», y este número no la cuenta.",
			"backups.completed": "Historial",
			"backups.column.created": "Creada",
			"backups.column.state": "Estado",
			"backups.column.duration": "Duración",
			"backups.column.size": "Tamaño",
			"backups.column.download": "Descarga",
			"backups.download": "Descargar",
			"backups.download.label": "Descargar la copia de {time}",
			"backups.completed.empty": "No hay copias.",
			"backups.state.in_progress": "En curso",
			"backups.state.complete": "Completa",
			"backups.state.failed": "Fallida",
			"backups.state.removed": "Archivo eliminado",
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
				"El almacenamiento eliminó el archivo de esta copia después de 15 días. No tiene descarga.",
			"backups.attention.stale":
				"La copia completa más reciente es de {age}. Una copia debe terminar cada hora.",
			"backups.attention.none": "Ninguna copia está completa.",
			"backups.attention.failed": "La última copia falló {age}. {kind}",

			"storage.title": "Almacenamiento",
			"storage.lead":
				"Mira qué ocupa espacio y libera el espacio de los archivos que nada usa.",
			"storage.free.value": "{bytes} por liberar",
			"storage.free.files.one": "{count} archivo sin uso",
			"storage.free.files.other": "{count} archivos sin uso",
			"storage.free.what":
				"Un archivo sin uso es un adjunto que ninguna nota y ninguna versión guardada usa.",
			"storage.free.action": "Liberar espacio",
			"storage.none.title": "Nada por liberar",
			"storage.none.never": "Todavía no se ha hecho ninguna limpieza.",
			"storage.none.nodata": "No hay datos sobre la última limpieza.",
			"storage.run.removing": "El servicio elimina los archivos seleccionados.",
			"storage.stopped.do":
				"Qué hacer: conserva el adjunto en tu dispositivo. Obsidian lo envía de nuevo solo cuando este estado se resuelva. Esta página no tiene una acción que resuelva el estado: el servicio necesita una actualización.",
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
				"El servicio continúa esta limpieza solo. Puedes salir de esta página.",
			"storage.run.retry":
				"Un paso falló. El servicio lo intenta de nuevo solo.",
			"storage.stopped.title": "Limpieza detenida",
			"storage.stopped.body":
				"El servicio no sabe si su última eliminación terminó. Para proteger tus archivos, no elimina nada más. Tus notas no cambian. Desde esta página no se puede iniciar otra limpieza.",
			"storage.stopped.uploads.one":
				"Hasta que este estado se resuelva, el servicio rechaza la subida de un adjunto con el mismo contenido que el {count} archivo que la limpieza seleccionó. Las demás subidas funcionan.",
			"storage.stopped.uploads.other":
				"Hasta que este estado se resuelva, el servicio rechaza la subida de un adjunto con el mismo contenido que uno de los {count} archivos que la limpieza seleccionó. Las demás subidas funcionan.",
			"storage.usage": "Qué ocupa espacio",
			"storage.usage.notes": "Base de datos",
			"storage.usage.notes.help":
				"Toda la base de datos del servicio: el texto de tus notas, sus versiones guardadas, el registro de actividad y los demás registros del servicio. En el límite, el servicio no acepta contenido nuevo.",
			"storage.usage.attachments": "Adjuntos",
			"storage.usage.attachments.help":
				"Imágenes, archivos PDF y otros archivos que una nota o una versión guardada usa. No tienen límite. Por encima del nivel de aviso, el servicio te dice que el uso es alto.",
			"storage.usage.backups": "Copias de seguridad",
			"storage.usage.backups.help":
				"Las copias que puedes descargar ahora. El almacenamiento elimina una copia después de 15 días, y este número no la cuenta. La limpieza nunca elimina una copia de seguridad.",
			"storage.usage.limit": "de {limit} de límite",
			"storage.usage.warning": "de {limit} de nivel de aviso",
			"storage.usage.backups.one": "{count} copia",
			"storage.usage.backups.other": "{count} copias",
			"storage.confirm.title": "¿Liberar {bytes}?",
			"storage.confirm.removes.one":
				"Esto elimina {count} archivo que ninguna nota y ninguna versión guardada usa.",
			"storage.confirm.removes.other":
				"Esto elimina {count} archivos que ninguna nota y ninguna versión guardada usa.",
			"storage.confirm.keeps":
				"Tus notas, su historial y tus copias de seguridad no cambian.",
			"storage.confirm.undo": "No puedes deshacer esto.",
			"storage.confirm.changed":
				"Los números cambiaron mientras esta ventana estaba abierta. Ciérrala y léelos de nuevo.",
			"storage.started": "La limpieza empezó. El servicio la continúa solo.",
			"storage.done": "Limpieza completa. Se liberaron {bytes}.",
			"storage.details": "Detalles",
			"storage.details.selected": "Archivos seleccionados para eliminar",
			"storage.details.selected.value": "{count} ({bytes})",
			"storage.details.request": "Solicitud de eliminación",
			"storage.delete.idle": "Ninguna abierta",
			"storage.delete.active": "Abierta",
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
				"La limpieza solo mira los adjuntos y nunca las copias de seguridad. Selecciona un archivo solo cuando ninguna nota, ninguna versión guardada y ninguna copia en curso lo usa. Hace esta comprobación una vez, cuando selecciona el archivo. Desde entonces hasta la eliminación, el servicio rechaza cada uso nuevo de ese archivo.",
			"storage.retry.title":
				"Los datos de almacenamiento no están disponibles ahora",
			"storage.retry.body":
				"El servicio no pudo contar los archivos sin uso. Esta lectura no eliminó nada. Inténtalo de nuevo en un momento.",

			"measure.title": "Mediciones del servicio",
			"measure.fresh": "Reciente",
			"measure.stale": "Desactualizado",
			"measure.freshness.fresh": "reciente",
			"measure.freshness.stale": "desactualizado",
			"measure.help": "Explicación: {subject}",
			"measure.today": "Día UTC {day}",
			"measure.today.unknown": "Día UTC, fecha desconocida",
			"measure.window.unknown":
				"El servicio no dijo qué tiempo cubren estos datos.",
			"measure.window": "Día UTC {day}. Registrado de {from} a {to} UTC.",
			"measure.rest": "Solicitudes REST",
			"measure.mcp": "Solicitudes MCP",
			"measure.requests.help":
				"Solicitudes que el servicio contó desde las 00:00 UTC. El número real puede ser mayor, porque aquí no está una solicitud que el servicio no registró. No es un número de facturación.",
			"measure.p95": "Respuesta de sincronización (95 de 100)",
			"measure.p95.help":
				"De cada 100 respuestas del feed de este día UTC, 95 estuvieron listas en este tiempo o menos. El tiempo empieza cuando llega la solicitud y termina cuando empieza la respuesta. No incluye la descarga ni el trabajo del plugin.",
			"measure.slots": "Ranuras de lectura en uso",
			"measure.slots.value": "{held} de {limit}",
			"measure.slots.label": "{held} de {limit} ranuras de lectura en uso",
			"measure.slots.unknown": "No se conoce el uso de las ranuras de lectura",
			"measure.slots.help":
				"Lecturas en curso en la instancia del servidor que respondió esta página, del máximo que ejecuta a la vez. Otra instancia tiene su propio conteo.",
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
				"El servicio guarda un registro por cada hora con solicitudes, durante {days} días. El historial aparece aquí después de la próxima solicitud de un cliente.",
			"measure.history.failed": "El historial no cargó.",
			"measure.chart.requests.1": "Solicitudes por hora",
			"measure.chart.requests.6": "Solicitudes cada 6 horas",
			"measure.chart.requests.24": "Solicitudes por día",
			"measure.chart.requests.help":
				"Solicitudes que el servicio registró en el tiempo de cada barra. El número real puede ser mayor, porque el servicio no registra cada solicitud. Un lugar sin barra no tiene datos. Eso no significa cero solicitudes.",
			"measure.chart.latency.1": "Tiempo de respuesta del feed por hora",
			"measure.chart.latency.6": "Tiempo de respuesta del feed cada 6 horas",
			"measure.chart.latency.24": "Tiempo de respuesta del feed por día",
			"measure.chart.latency.help":
				"Tiempo para preparar una respuesta del feed. La línea es un tiempo que 95 de cada 100 respuestas de esa hora o de ese día no superaron. La banda tenue sobre ella llega hasta la respuesta más lenta. Cada paso de la escala es varias veces el paso anterior, para que los tiempos cortos y largos quepan en una gráfica.",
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
			"measure.hour.noFeed": "Sin respuestas del feed en este periodo",
			"measure.chart.keys": "{title}. Usa las flechas para leer una barra.",
			"measure.chart.table": "{title}: periodos con datos",
			"measure.chart.legend": "Series de {title}",
			"measure.readout.requests":
				"{hour}: REST {rest}, MCP {mcp}, total {total}",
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
			"measure.clients.split": "REST {rest} · MCP {mcp}",
			"measure.storage": "Almacenamiento",
			"measure.storage.of": "{value} de {limit}",
			"measure.database": "Base de datos",
			"measure.database.help":
				"Tamaño de la base de datos que guarda las notas y su historial, leído cuando cargó esta página.",
			"measure.database.help.limit":
				"{text} La barra muestra el tamaño como parte del límite del servicio.",
			"measure.blobs": "Adjuntos",
			"measure.blobs.help":
				"Tamaño de los adjuntos que usa un archivo o una revisión conservada. Cada adjunto cuenta una vez. No es el tamaño del bucket completo. El servicio no tiene un límite para él.",
			"measure.unknownReason": "Desconocido ({reason})",
			"measure.clients": "Clientes del día UTC",
			"measure.column.client": "Cliente",
			"measure.column.total": "Total",
			"measure.column.lastFeed": "Última solicitud del feed",
			"measure.column.interval": "Tiempo entre solicitudes del feed",
			"measure.interval.help":
				"El tiempo más corto entre dos solicitudes del feed de este cliente en este día UTC fue {min}. El más largo fue {max}.",
			"measure.interval.subject": "{column}, {client}",
			"measure.lastFeed.short": "última solicitud",
			"measure.interval.unknown": "Desconocido",
			"measure.interval.unknown.help":
				"El servicio necesita dos solicitudes del feed de este cliente en este día UTC para calcular este tiempo.",
			"measure.interval.outOfOrder":
				"Algunas solicitudes del feed de este cliente llegaron fuera de orden, así que el servicio no puede calcular este tiempo.",
			"measure.clients.empty":
				"Ningún cliente tiene solicitudes registradas en este día UTC. Eso no significa cero solicitudes.",
			"measure.clients.link": "Clientes conectados",
			"measure.diag": "Diagnóstico",
			"measure.diag.span": "{from} a {to}",
			"measure.diag.window": "Día",
			"measure.diag.observed": "Registrado",
			"measure.diag.coverage": "Cobertura",
			"measure.diag.requests": "Datos de solicitudes",
			"measure.diag.latency": "Datos de latencia",
			"measure.diag.state": "{status}, {freshness}",
			"measure.diag.samples": "Muestras de latencia conservadas",
			"measure.samples.value": "{count} de {total}",
			"measure.samples.capped": "El límite diario quitó muestras anteriores.",
			"measure.samples.open": "El límite diario no quitó muestras.",
			"measure.diag.sampleSpan": "Ventana de muestras",
			"measure.diag.isolate": "Instancia del servidor",
			"measure.diag.isolate.note":
				"Los números siguientes son de la instancia que respondió esta página. Empiezan de nuevo cuando la instancia se reinicia.",
			"measure.diag.slots": "Ranuras de lectura",
			"measure.diag.slots.value":
				"{active} en uso, {available} libres, límite {limit}",
			"measure.diag.deadline": "Tiempo máximo de una lectura",
			"measure.diag.expired": "Lecturas que llegaron a ese tiempo",
			"measure.diag.leases": "Lecturas sin terminar",
			"measure.diag.leases.value": "REST {rest}, MCP {mcp}",
			"measure.diag.oldest": "Lectura REST más antigua",
			"measure.diag.oldest.value": "{route}, {age}",
			"measure.diag.none": "Ninguna",
			"measure.diag.bytes": "Memoria reservada para lecturas",
			"measure.diag.bytes.value": "REST {rest}, compartida {shared}",
			"measure.diag.reclaimed": "Lecturas liberadas tras la gracia de {grace}",
			"measure.json": "JSON de las mediciones",
			"measure.view": "Vista",
			"measure.view.charts": "Gráficas",
			"measure.view.table": "Tabla",
			"measure.table": "Historial por hora",
			"measure.table.hour": "Hora",
			"measure.table.clients": "Clientes",
			"measure.table.clients.count.one": "{count} cliente",
			"measure.table.clients.count.other": "{count} clientes",
			"measure.table.clients.more": "{count} o más",
			"measure.table.clients.moreCount.one": "{count} o más clientes",
			"measure.table.clients.moreCount.other": "{count} o más clientes",
			"measure.table.clients.week":
				"El servicio solo da los clientes de los últimos {days} días.",
			"measure.table.clients.none":
				"Ningún cliente hizo solicitudes en esta hora.",
			"measure.table.p95.short": "sinc.",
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
			"measure.table.detail.buckets": "Respuestas del feed por tiempo",
			"measure.table.detail.gone": "Esta hora salió del rango seleccionado.",
			"measure.table.bucket.first": "Hasta {to}",
			"measure.table.bucket.middle": "Más de {from}, hasta {to}",
			"measure.table.bucket.last": "Más de {from}",

			"memory.title": "Memoria",
			"memory.lead":
				"Proyectos, máquinas y límites de la memoria de los agentes.",
			"memory.tabs": "Secciones de la memoria",
			"memory.tab.projects": "Proyectos",
			"memory.tab.machines": "Máquinas",
			"memory.tab.recall": "Consulta semántica",
			"memory.tab.health": "Salud",
			"memory.general": "Memoria general",
			"memory.import": "Importación",
			"memory.import.count": "Importación ({count})",
			"memory.import.note":
				"La importación trae a Vaultwire los recuerdos de otra herramienta. Un agente deja cada recuerdo en espera para un proyecto. Abre un proyecto para revisar sus elementos en espera y luego publica o descarta cada uno.",
			"memory.import.arrive":
				"Para importar, pide a un agente que tenga el complemento de memoria de Vaultwire que importe la memoria de otra herramienta. Sus elementos esperan aquí tu revisión. Un elemento que no publicas caduca.",
			"memory.import.row.one": "{count} elemento en espera",
			"memory.import.row.other": "{count} elementos en espera",
			"memory.staged": "Elementos en espera",
			"memory.staged.short": "En espera",
			"memory.totals": "Totales de la memoria",
			"memory.help.alias":
				"Un alias es una dirección de un repositorio. Un proyecto puede tener más de uno, por ejemplo después de un cambio de nombre. Los agentes encuentran el proyecto por cada alias activo.",
			"memory.help.staged":
				"Un elemento en espera es un recuerdo que un agente trajo de otra herramienta. Todavía no es memoria: los agentes no lo leen hasta que lo publicas.",
			"memory.help.general":
				"La memoria general guarda lo que aplica a todos los proyectos. Cada agente con memoria la lee, en cualquier proyecto.",
			"memory.search": "Buscar por proyecto o alias",
			"memory.search.none": "Ningún proyecto coincide con esta búsqueda.",
			"memory.search.count": "La lista muestra {shown} de {total} proyectos.",
			"memory.row.actions": "Acciones: {path}",
			"memory.row.aliases.one": "{count} alias",
			"memory.row.aliases.other": "{count} alias",
			"memory.row.grants.one": "{count} concesión",
			"memory.row.grants.other": "{count} concesiones",
			"memory.projects.note":
				"Un proyecto suspendido detiene todas sus concesiones.",
			"memory.projects.empty": "No hay proyectos de memoria.",
			"memory.column.project": "Proyecto",
			"memory.column.grants": "Concesiones",
			"memory.column.aliases": "Alias",
			"memory.state.active": "activo",
			"memory.state.suspended": "suspendido",
			"memory.state.withdrawn": "retirado",
			"memory.suspend": "Suspender",
			"memory.resume": "Reanudar",
			"memory.suspend.done": "El proyecto está suspendido.",
			"memory.resume.done": "El proyecto está activo.",
			"memory.delete": "Eliminar",
			"memory.delete.title": "¿Eliminar {path}?",
			"memory.delete.body":
				"Elimina {path} y sus alias. No puedes deshacer esta acción.",
			"memory.delete.confirm": "Confirmar: eliminar",
			"memory.delete.done": "El proyecto se eliminó.",
			"memory.withdraw.label": "Retirar {alias}",
			"memory.withdraw.title": "¿Retirar {alias}?",
			"memory.withdraw.body":
				"Retira {alias} de {path}. Las concesiones fijadas a este alias se detienen.",
			"memory.withdraw.confirm": "Confirmar: retirar",
			"memory.withdraw.done": "El alias se retiró.",
			"memory.machines.note":
				"Cada fila es una concesión de memoria vigente. Revoca una máquina que ya no uses.",
			"memory.machines.empty": "No hay máquinas inscritas.",
			"memory.column.client": "Cliente",
			"memory.column.role": "Rol",
			"memory.column.lastUsed": "Último uso",
			"memory.column.capture": "Captura",
			"memory.column.recall": "Consulta",
			"memory.noProject": "Sin proyecto",
			"memory.created": "Creada: {time}",
			"memory.switch.capture": "Captura de {name}",
			"memory.switch.recall": "Consulta de {name}",
			"memory.switch.done": "El interruptor cambió.",
			"memory.revoke.label": "Revocar el cliente {name}",
			"memory.revoke.title": "¿Revocar {name}?",
			"memory.revoke.body":
				"Revoca {name}. Todas las concesiones de este cliente se detienen, incluidas las de la bóveda.",
			"memory.revoke.confirm": "Confirmar: revocar cliente",
			"memory.revoke.done": "El cliente está revocado.",
			"memory.recall.note":
				"El presupuesto es un límite de seguridad. Pasado el límite, la consulta usa solo texto.",
			"memory.budget.default":
				"Presupuesto predeterminado: {daily} consultas por día, {monthly} por mes.",
			"memory.budget.owner":
				"Presupuesto que definiste: {daily} consultas por día, {monthly} por mes.",
			"memory.budget.off": "La consulta semántica está desactivada.",
			"memory.use.none": "Uso semántico: aún sin conteo.",
			"memory.use.counts":
				"Uso semántico: {today} consultas hoy, {month} este mes, {reserve} en reserva.",
			"memory.budget.daily": "Consultas por día UTC",
			"memory.budget.monthly": "Consultas por mes UTC",
			"memory.budget.confirmZero": "Confirmar un presupuesto cero",
			"memory.budget.save": "Guardar presupuesto",
			"memory.budget.done": "El presupuesto se guardó.",
			"memory.issues": "Incidencias",
			"memory.issues.note":
				"El servidor cierra una incidencia cuando una revisión o una captura posterior sale bien.",
			"memory.issues.empty": "No hay incidencias de memoria abiertas.",
			"memory.issues.firstSeen": "Vista por primera vez: {time}",
			"memory.conflicts": "Conflictos",
			"memory.conflicts.note":
				"Una nota de conflicto guarda un reemplazo que llegó después de que su destino cambió. Las dos versiones siguen en la bóveda. Compáralas en Obsidian y luego marca el conflicto como resuelto.",
			"memory.conflicts.empty": "No hay conflictos abiertos.",
			"memory.conflicts.opened": "{project}, abierto: {time}",
			"memory.conflicts.resolve": "Marcar como resuelto",
			"memory.conflicts.resolve.label": "Marcar como resuelto: {path}",
			"memory.conflicts.done": "El conflicto está resuelto.",
			"memory.quarantine": "Cuarentena",
			"memory.quarantine.note": "La consulta nunca lee estos archivos.",
			"memory.quarantine.empty": "No hay archivos en cuarentena.",
			"memory.quarantine.more": "Hay más archivos.",

			"issue.capacity.capture": "La captura se detuvo en {project}: {reason}",
			"issue.capacity.replace":
				"Los reemplazos se detuvieron en {project}: {reason}",
			"issue.capacity.limit":
				"La captura se detuvo en {project} en el límite {limit}.",
			"issue.capacity.database": "la base de datos de la bóveda está llena.",
			"issue.capacity.vault_files": "la bóveda llegó a su límite de archivos.",
			"issue.capacity.pilot_files":
				"la carpeta de memoria llegó a su límite de archivos.",
			"issue.capacity.active_entries":
				"el proyecto llegó a su límite de entradas activas.",
			"issue.capacity.archive": "el archivo del proyecto está lleno.",
			"issue.capacity.conflicts":
				"el proyecto tiene demasiados conflictos abiertos. Primero resuelve un conflicto. Se libera cuando el siguiente reemplazo sale bien.",
			"issue.capacity.reconcile":
				"la base de datos no tiene espacio para una reparación.",
			"issue.oversized":
				"Una nota de memoria es demasiado grande para leerla: {subject}.",
			"issue.invalid": "Una nota de memoria no se puede analizar: {subject}.",
			"issue.mismatch":
				"Una nota de memoria tiene campos de autoridad distintos del registro, así que la consulta la omite: {subject}.",
			"issue.misnamed":
				"Una nota de memoria tiene un nombre de archivo que no coincide con su id. de memoria: {subject}.",
			"issue.duplicate":
				"Una nota de memoria repite otro dato vigente, así que la consulta la omite: {subject}.",
			"issue.unbound":
				"Un archivo en una carpeta de memoria no está vinculado a un registro de memoria: {subject}.",
			"issue.inactive":
				"Hay un archivo en la ruta de un registro de memoria retirado, reemplazado o anulado: {subject}.",
			"issue.index_debt":
				"Un registro de memoria espera la indexación semántica, así que la consulta lo encuentra solo por texto: {subject}.",
			"issue.projection_error":
				"La memoria no pudo procesar un cambio en {subject}.",
			"issue.configuration":
				"El servidor no está configurado para la memoria semántica ({subject}).",
			"issue.issue_overflow":
				"Hay más incidencias abiertas de las que el servidor registra. Primero corrige las incidencias listadas.",

			"records.title": "Recuerdos",
			"records.back": "Memoria",
			"records.count.one":
				"{label}: {count} recuerdo, el más reciente primero.",
			"records.count.other":
				"{label}: {count} recuerdos, el más reciente primero.",
			"records.reads": "Este texto es lo que lee un agente.",
			"records.limit": "Selecciona como máximo 64 recuerdos a la vez.",
			"records.suspended":
				"Este proyecto está suspendido, así que los agentes no reciben ninguno de estos recuerdos. Reanuda el proyecto para eliminar recuerdos.",
			"records.incomplete":
				"La lista no está completa. El servidor revisa las notas otra vez. Abre la página más tarde.",
			"records.suppressed.one":
				"La consulta omite {count} registro más. Las incidencias de la página de memoria explican por qué.",
			"records.suppressed.other":
				"La consulta omite {count} registros más. Las incidencias de la página de memoria explican por qué.",
			"records.empty": "No hay recuerdos.",
			"records.column.memory": "Recuerdo",
			"records.column.kind": "Tipo",
			"records.column.learned": "Aprendido",
			"records.column.writer": "Última escritura",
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
				"El navegador no permitió la copia. Seleccione el ID y cópielo.",
			"records.meta": "{kind} · aprendido: {time} · última escritura: {writer}",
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

			"import.title": "Importación",
			"import.preview.title": "Vista previa de la importación",
			"import.more": "{count} más en espera.",
			"import.empty": "No hay elementos en espera.",
			"import.meta":
				"{kind} · Origen: {origin} · Sugerencia del agente: {hint} · Cliente: {client} · Vence: {time}",
			"import.destination": "Destino",
			"import.destination.for": "Destino de: {condition}",
			"import.destination.project": "proyecto",
			"import.destination.general": "general",
			"import.destination.discard": "descartar",
			"import.preview": "Vista previa de la importación",
			"import.selected.one": "{count} elemento seleccionado",
			"import.selected.other": "{count} elementos seleccionados",
			"kind.device": "Dispositivo",
			"kind.agent": "Agente",
			"kind.app": "Aplicación",
			"import.effect.published_project": "Publicar en el proyecto.",
			"import.effect.published_general": "Publicar en la memoria general.",
			"import.effect.discarded": "Descartar.",
			"import.effect.duplicate":
				"Ya es un recuerdo. Solo se quita el elemento en espera.",
			"import.effect.retired":
				"Recuerdo retirado. Solo se quita el elemento en espera.",
			"import.confirmGeneral":
				"Apruebo la memoria general para todos los proyectos.",
			"import.confirm": "Confirmar la importación",
			"import.back": "Cambiar la selección",
			"import.published":
				"Se publicaron {project} en el proyecto y {general} en la memoria general, con {duplicate} duplicados, {retired} retirados y {discarded} descartados.",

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
			"measure.status.observed": "observado",
			"measure.status.unknown": "desconocido",
			"measure.coverage.partial": "parcial",
			"measure.coverage.complete": "completa",
			"measure.coverage.unknown": "desconocida",
			"measure.reason.not_observed": "sin observación",
			"measure.reason.invalid_state": "estado no válido",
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
			"backups.kind.unknown": "El servidor no indicó la causa.",
			"memory.role.recall": "consulta",
			"memory.role.adapter": "adaptador",
			"memory.role.importer": "importador",
			"memory.kind.decision": "decisión",
			"memory.kind.convention": "convención",
			"memory.kind.incident": "incidente",
			"memory.kind.procedure": "procedimiento",
			"memory.review.changed":
				"El estado de la memoria cambió después de abrir esta confirmación, así que la consola no envió nada nuevo. Cierra esta ventana, examina el estado actual y decide otra vez.",
			"records.review.changed":
				"Uno o más de estos recuerdos cambiaron después de abrir esta vista previa. Cierra esta ventana, examina la lista actual y selecciona otra vez.",
			"import.review.changed":
				"Los elementos en espera cambiaron después de abrir esta vista previa. Vuelve a la lista, examínala y selecciona otra vez.",
			"clients.remove.changed":
				"Las concesiones de este cliente cambiaron después de abrir esta confirmación. Cierra esta ventana y examina el cliente otra vez.",
			"memory.budget.invalid":
				"Escribe un número entero de 0 a 1000000 en cada campo. Un campo vacío no es cero.",
			"memory.budget.order":
				"El presupuesto diario no puede superar el mensual.",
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
				"La consola y el servidor tienen versiones diferentes. Recarga la página para obtener la consola actual.",
			"error.not_sent.busy":
				"Otra pestaña de este navegador estaba ocupada con un cambio, así que la consola no envió este. Nada cambió. Reintenta.",
			"error.not_sent.lock":
				"El navegador no permitió que la consola enviara el cambio. Nada cambió. Reintenta.",
			"error.client_changed":
				"El cliente cambió después de que lo leíste. Nada cambió. Revisa el cliente y decide otra vez.",
			"state.mismatch.title":
				"La consola y el servidor tienen versiones diferentes",
			"state.mismatch.body":
				"El servidor dio una respuesta que esta consola no conoce. Recarga la página para obtener la consola actual.",
			"state.mismatch.reload": "Recargar la página",
			"change.waiting":
				"Un cambio en otra pestaña de este navegador está en curso. Tu cambio lo espera.",
			"clients.review.changed":
				"Este cliente cambió después de que abriste este diálogo. Cierra el diálogo y revisa el cliente.",
			// Activity
			"nav.activity": "Actividad",
			"activity.lead":
				"Los cambios de la bóveda, del más reciente al más antiguo. El historial conserva un cambio unos 30 días.",
			"activity.filters": "Filtros",
			"activity.filter.client": "Cliente",
			"activity.filter.client.all": "Todos los clientes",
			"activity.filter.folder": "Carpeta",
			"activity.filter.query": "La ruta contiene",
			"activity.filter.active.one": "{count} activo",
			"activity.filter.active.other": "{count} activos",
			"activity.filter.results.one": "{count} cambio en esta página.",
			"activity.filter.results.other": "{count} cambios en esta página.",
			"activity.filter.clear": "Quitar filtros",
			"activity.list": "Cambios",
			"activity.column.change": "Nota o archivo",
			"activity.column.operation": "Cambio",
			"activity.column.time": "Fecha y hora",
			"activity.op.put": "Escritura",
			"activity.op.delete": "Eliminación",
			"activity.op.rename": "Cambio de nombre",
			"activity.from": "Ruta anterior",
			"activity.path.hidden": "Los caracteres ocultos se muestran como códigos",
			"activity.filter.hidden":
				"El filtro «{field}» contiene caracteres que no se ven: {value}",
			"activity.filter.refused":
				"El servidor no aceptó estos filtros. Cambia un filtro.",
			"activity.detail.more": "Detalles",
			"activity.diff.ending.added":
				"El texto nuevo termina con un salto de línea. El texto anterior no.",
			"activity.diff.ending.removed":
				"El texto nuevo no tiene salto de línea al final. El texto anterior sí.",
			"activity.empty": "El historial no tiene cambios.",
			"activity.empty.filtered": "Ningún cambio coincide con estos filtros.",
			"activity.range.empty":
				"Ningún cambio coincide en este tramo. Hay cambios más antiguos.",
			"activity.range.short":
				"El servidor examinó un tramo del historial. Puede haber coincidencias más antiguas.",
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
			"activity.detail.revision": "Revisión",
			"activity.detail.size": "Tamaño",
			"activity.detail.kind": "Contenido",
			"activity.kind.text": "Texto",
			"activity.kind.blob": "Archivo sin líneas de texto",
			"activity.detail.clientId": "ID del cliente",
			"activity.detail.sequence": "Secuencia",
			"activity.detail.notKept": "No se conserva",
			"activity.detail.gone":
				"Este cambio no está en el historial. El historial conserva un cambio unos 30 días.",
			"activity.detail.failed": "El detalle no se cargó.",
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
				"Este cambio movió la nota a una ruta nueva. El texto no cambió.",
			"activity.diff.binary":
				"El servidor guarda esta revisión como un archivo sin líneas de texto: un adjunto, o una nota de más de 1.000.000 de bytes. La consola no muestra su cambio de texto.",
			"activity.diff.too_large":
				"Un texto de este cambio supera 256 KiB. La consola no lo muestra.",
			"activity.diff.predecessor_pruned":
				"El historial ya no conserva el texto anterior a este cambio, así que la consola no puede comparar.",
			"activity.diff.revision_pruned":
				"El historial ya no conserva el texto de este cambio.",
			"activity.diff.already_absent":
				"Este cambio eliminó una ruta que no tenía contenido. Ningún texto cambió.",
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
				"Últimas 24 horas: {rest} solicitudes REST y {mcp} MCP en las horas con datos.",
			"overview.requests.newest":
				"La hora más reciente con datos empieza a las {time}.",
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
			"profile.zone.search": "Buscar zonas horarias",
			"profile.zone.device": "Igual que este dispositivo ({zone})",
			"profile.zone.none": "Ninguna zona horaria tiene este texto.",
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
		},
	},
);

/** Key of one console text. */
export type TextKey = keyof (typeof TEXTS)["en"];
