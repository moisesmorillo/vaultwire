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
		"nav.appearance": "Appearance",
		"nav.open": "Open menu",
		"nav.close": "Close menu",
		"service.label": "Service",
		"service.host": "Host",
		"service.worker": "Worker",
		"live.updated": "Updated {time} UTC",
		"live.updating": "Updating",
		"live.offline": "Offline. Showing data from {time} UTC.",
		"live.stale": "Not updated since {time} UTC.",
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
		"common.milliseconds": "{value} ms",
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
			"{count} grant waits for provider cleanup on the listed client page.",
		"overview.attention.cleanup.other":
			"{count} grants wait for provider cleanup on the listed client page.",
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
		"overview.devices.view": "Device view",
		"overview.devices.lastSeen": "Last seen {time}",
		"overview.devices.neverSeen": "Not seen yet",
		"overview.devices.more":
			"The list shows the devices of the first client page.",
		"overview.requests": "Requests today",
		"overview.requests.more": "All measurements",
		"overview.clients": "Clients by kind",
		"overview.clients.manage": "Manage clients",
		"overview.clients.note": "Counts of the first page of clients.",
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
		"grants.column.granted": "Granted (UTC)",
		"grants.column.cleanup": "Cleanup",
		"grants.cleanup.pending": "Pending",
		"grants.cleanup.complete": "Complete",
		"grants.cleanup.none": "Not pending",
		"grants.empty": "No grants.",

		// Backups
		"backups.title": "Packed baseline exports",
		"backups.lead":
			"Exports run hourly at :00 UTC and remain available for 15 days. Only completed exports can be downloaded.",
		"backups.create": "Create export now",
		"backups.started":
			"The export started. It appears in the list when it is complete.",
		"backups.failedNow": "The export failed. {kind}",
		"backups.schedule": "Export schedule",
		"backups.last": "Last snapshot",
		"backups.next": "Next run",
		"backups.next.short": "Next",
		"backups.retained": "Retained",
		"backups.retained.one": "{count} snapshot",
		"backups.retained.other": "{count} snapshots",
		"backups.help.next":
			"The service makes one export at the start of each hour, in UTC.",
		"backups.help.retained":
			"The count is each completed snapshot of the list. The storage removes the file of a snapshot after 15 days, but the snapshot stays in the list and in the count. The download of such a snapshot fails.",
		"backups.completed": "Completed snapshots",
		"backups.column.created": "Created UTC",
		"backups.column.size": "Size",
		"backups.column.download": "Download",
		"backups.download": "Download",
		"backups.download.label": "Download the export of {time}",
		"backups.completed.empty": "No completed exports.",
		"backups.failed": "Failed exports",
		"backups.failed.empty": "No failed exports.",

		// Storage
		"storage.title": "Blob cleanup",
		"storage.lead":
			"Review unreferenced blob inventory and run one bounded collection batch.",
		"storage.observations": "Blob collection observations",
		"storage.unreferenced": "Unreferenced blobs",
		"storage.reclaimable": "Reclaimable bytes",
		"storage.phase": "Run phase",
		"storage.marked": "Marked blobs: {count}. Marked bytes: {bytes}.",
		"storage.run": "Collection run",
		"storage.dryRun":
			"Dry run: {count} unreferenced blobs, {bytes} reclaimable.",
		"storage.steps": "Collection steps",
		"storage.step.inventory": "Inventory",
		"storage.step.mark": "Mark",
		"storage.step.delete": "Delete",
		"storage.step.clear": "Clear",
		"storage.markedCounts": "Marked counts: {count} blobs, {bytes}.",
		"storage.delete.unknown":
			"Delete outcome is unknown. Marks and publication remain blocked. An owner retry cannot clear this claim.",
		"storage.delete.active":
			"A delete request is active. Its claim stays until R2 reports settlement.",
		"storage.failure.none": "No collection failure.",
		"storage.failure.some": "Collection failed. Marks remain for a retry.",
		"storage.collect": "Confirm or continue blob collection",
		"storage.batch": "Each request and alarm handles one bounded batch.",
		"storage.done": "One collection batch ran. The phase is {phase}.",
		"storage.safety": "Collection safety",
		"storage.safety.body":
			"Backups are excluded. The mark fence protects published blobs.",
		"storage.retry.title": "Blob collection is not available now",
		"storage.retry.body":
			"The inventory did not complete. Marks remain. Try again in a moment.",

		// Measurements
		"measure.title": "Service measurements",
		"measure.window":
			"UTC window {start} to {end}, observed {from} to {through}, coverage {coverage}",
		"measure.fresh": "Fresh",
		"measure.stale": "Stale",
		"measure.note":
			"Requests are observed lower bounds, not billing totals. Latency: {status}, {freshness}.",
		"measure.freshness.fresh": "fresh",
		"measure.freshness.stale": "stale",
		"measure.requests": "Request and feed measurements",
		"measure.rest": "REST requests",
		"measure.mcp": "MCP requests",
		"measure.lowerBound": "Observed lower bound. {status}, {freshness}.",
		"measure.p95": "Feed response preparation p95",
		"measure.p95.note": "Observed preparation duration. {status}, {freshness}.",
		"measure.samples": "Retained samples",
		"measure.samples.value": "{count} of {total}",
		"measure.samples.capped": "Retained samples. Daily cap applied.",
		"measure.samples.open": "Retained samples. Daily cap not reached.",
		"measure.storage": "Storage and isolate measurements",
		"measure.database": "Durable Object SQLite bytes",
		"measure.database.note": "Allocated bytes observed.",
		"measure.blobs": "Referenced R2 blob bytes",
		"measure.blobs.note": "Distinct referenced blobs.",
		"measure.unknownReason": "Unknown ({reason})",
		"measure.slots": "Isolate read slots",
		"measure.slots.value": "Held {held} of {limit}",
		"measure.slots.label": "{held} of {limit} read slots held",
		"measure.slots.unknown": "Read slot usage unknown",
		"measure.slots.note": "Worker isolate-local observation.",
		"measure.leases": "REST read leases held",
		"measure.leases.note":
			"Includes leases past the hold deadline until work settles or the grace reclaims them.",
		"measure.clients": "Observed clients",
		"measure.column.client": "Observed client",
		"measure.column.total": "Total",
		"measure.column.lastFeed": "Last feed request",
		"measure.column.interval": "Observed poll interval",
		"measure.interval": "{min}–{max} ms",
		"measure.interval.unknown": "unknown",
		"measure.interval.outOfOrder": "unknown (out-of-order requests)",
		"measure.clients.empty":
			"No observed clients. No zero counts are inferred.",
		"measure.clients.link": "Connected clients",
		"measure.about": "About these numbers",
		"measure.about.windows":
			"Request observation window: {requests}. Latency observation: {status}, {freshness}. Retained sample window: {samples}.",
		"measure.about.range": "{from} to {to}",
		"measure.about.p95":
			"Feed response preparation p95 measures authenticated router entry to successful /v1/changes response headers. It excludes lazy body production, network transfer, plugin apply, and publication delay.",
		"measure.about.capped": "Earlier samples were removed by the daily cap.",
		"measure.about.open": "No samples were removed by the daily cap.",
		"measure.about.storage":
			"DO SQLite allocated bytes do not imply a capacity. Referenced R2 bytes count distinct blobs, not total bucket allocation.",
		"measure.about.isolate":
			"Responding Worker isolate {id}: {active} active read slots, {available} available, limit {limit}. Hold deadline: {deadline}. Incomplete read responses that reached the lease deadline since isolate start: {expired}. This isolate-local observation resets on restart and does not describe other isolates or prove physical source work stopped.",
		"measure.about.isolate.unknown":
			"Responding Worker isolate capacity: unknown.",
		"measure.about.holds":
			"Held leases: REST {rest}, MCP {mcp}, including leases past the hold deadline whose work has not settled. Oldest held REST lease: {oldest}. Reserved bytes: {bytes}.",
		"measure.about.holds.oldest": "{route}, held {age}",
		"measure.about.holds.none": "none",
		"measure.about.holds.bytes": "REST read {rest}, shared {shared}",
		"measure.about.holds.reclaimed":
			"Leases reclaimed after the {grace} grace with unsettled work since isolate start: {count}.",
		"measure.about.holds.unknown": "Physical read pool holds: unknown.",
		"measure.json": "Measurement JSON",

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
		"appearance.title": "Appearance",
		"appearance.lead":
			"The theme, the device view and the language stay in this browser.",
		"appearance.theme": "Theme",
		"appearance.theme.system": "Match the system",
		"appearance.theme.system.note":
			"Nox on a dark system, Alba on a light system.",
		"appearance.view": "Device view",
		"appearance.view.note": "The Overview shows your devices in this view.",
		"appearance.language": "Language",
		"appearance.saved": "The appearance is saved in this browser.",
		"error.unknown":
			"The console did not get the result of this change. The change is possibly complete.",
		"error.unknown.wait":
			"The console reads the current data now. You can make a change after that read.",
		"error.unknown.current":
			"This screen now shows the current data. Examine it before you decide again.",
		"session.unknown":
			"The console could not read the service facts, so it does not know if agent memory is on. It tries again by itself.",
		"overview.attention.exports.one": "{count} backup export failed.",
		"overview.attention.exports.other": "{count} backup exports failed.",
		"overview.unread.none":
			"No item needs attention in the data that loaded. The console did not read:",
		"overview.unread.more":
			"This list is possibly not complete. The console did not read:",
		"overview.unread.clients": "the registered clients",
		"overview.unread.clientPages": "the client pages after the first page",
		"overview.unread.exports": "the backup exports",
		"overview.unread.memory": "the state of agent memory",
		"overview.part.failed": "This part did not load.",
		"overview.devices.emptyPage": "No device is on the first client page.",
		"measure.status.observed": "observed",
		"measure.status.unknown": "unknown",
		"measure.coverage.partial": "partial",
		"measure.coverage.complete": "complete",
		"measure.coverage.unknown": "unknown",
		"measure.reason.not_observed": "not observed",
		"measure.reason.invalid_state": "invalid state",
		"measure.reason.storage_error": "storage error",
		"storage.phase.idle": "idle",
		"storage.phase.marking": "marking",
		"storage.phase.deleting": "deleting",
		"backups.kind.export_storage_unavailable":
			"The export storage was not available.",
		"backups.kind.export_limit_exceeded":
			"The export was larger than its limit.",
		"backups.kind.export_source_unavailable":
			"The vault data was not available.",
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
		"common.bytes": "{value} B",
		"common.kilobytes": "{value} kB",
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
			"nav.appearance": "Apariencia",
			"nav.open": "Abrir el menú",
			"nav.close": "Cerrar el menú",
			"service.label": "Servicio",
			"service.host": "Host",
			"service.worker": "Worker",
			"live.updated": "Actualizado a las {time} UTC",
			"live.updating": "Actualizando",
			"live.offline": "Sin conexión. Datos de las {time} UTC.",
			"live.stale": "Sin actualizar desde las {time} UTC.",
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
			"common.milliseconds": "{value} ms",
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
				"{count} concesión espera la limpieza del proveedor en la página de clientes listada.",
			"overview.attention.cleanup.other":
				"{count} concesiones esperan la limpieza del proveedor en la página de clientes listada.",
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
			"overview.devices.view": "Vista de dispositivos",
			"overview.devices.lastSeen": "Visto por última vez: {time}",
			"overview.devices.neverSeen": "Aún sin actividad",
			"overview.devices.more":
				"La lista muestra los dispositivos de la primera página de clientes.",
			"overview.requests": "Solicitudes de hoy",
			"overview.requests.more": "Todas las mediciones",
			"overview.clients": "Clientes por tipo",
			"overview.clients.manage": "Administrar clientes",
			"overview.clients.note": "Conteos de la primera página de clientes.",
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
			"grants.column.granted": "Concedida (UTC)",
			"grants.column.cleanup": "Limpieza",
			"grants.cleanup.pending": "Pendiente",
			"grants.cleanup.complete": "Completa",
			"grants.cleanup.none": "No pendiente",
			"grants.empty": "Sin concesiones.",

			"backups.title": "Exportaciones empaquetadas",
			"backups.lead":
				"Las exportaciones se ejecutan cada hora a las :00 UTC y se conservan 15 días. Solo se pueden descargar las exportaciones completas.",
			"backups.create": "Crear exportación ahora",
			"backups.started":
				"La exportación comenzó. Aparece en la lista cuando está completa.",
			"backups.failedNow": "La exportación falló. {kind}",
			"backups.schedule": "Calendario de exportaciones",
			"backups.last": "Última copia",
			"backups.next": "Próxima ejecución",
			"backups.next.short": "Próxima",
			"backups.retained": "Conservadas",
			"backups.retained.one": "{count} copia",
			"backups.retained.other": "{count} copias",
			"backups.help.next":
				"El servicio crea una exportación al inicio de cada hora, en UTC.",
			"backups.help.retained":
				"El número cuenta cada copia completa de la lista. El almacenamiento elimina el archivo de una copia después de 15 días, pero la copia sigue en la lista y en el número. La descarga de esa copia falla.",
			"backups.completed": "Copias completas",
			"backups.column.created": "Creada (UTC)",
			"backups.column.size": "Tamaño",
			"backups.column.download": "Descarga",
			"backups.download": "Descargar",
			"backups.download.label": "Descargar la exportación de {time}",
			"backups.completed.empty": "No hay exportaciones completas.",
			"backups.failed": "Exportaciones fallidas",
			"backups.failed.empty": "No hay exportaciones fallidas.",

			"storage.title": "Limpieza de blobs",
			"storage.lead":
				"Revisa el inventario de blobs sin referencia y ejecuta un lote acotado de recolección.",
			"storage.observations": "Observaciones de la recolección de blobs",
			"storage.unreferenced": "Blobs sin referencia",
			"storage.reclaimable": "Bytes recuperables",
			"storage.phase": "Fase de la ejecución",
			"storage.marked": "Blobs marcados: {count}. Bytes marcados: {bytes}.",
			"storage.run": "Ejecución de la recolección",
			"storage.dryRun":
				"Simulación: {count} blobs sin referencia, {bytes} recuperables.",
			"storage.steps": "Pasos de la recolección",
			"storage.step.inventory": "Inventario",
			"storage.step.mark": "Marcar",
			"storage.step.delete": "Eliminar",
			"storage.step.clear": "Limpiar",
			"storage.markedCounts": "Marcados: {count} blobs, {bytes}.",
			"storage.delete.unknown":
				"El resultado de la eliminación es desconocido. Las marcas y la publicación siguen bloqueadas. Un reintento tuyo no puede liberar este bloqueo.",
			"storage.delete.active":
				"Hay una solicitud de eliminación activa. Su bloqueo sigue hasta que R2 informe el cierre.",
			"storage.failure.none": "Sin fallos de recolección.",
			"storage.failure.some":
				"La recolección falló. Las marcas se conservan para un reintento.",
			"storage.collect": "Confirmar o continuar la recolección de blobs",
			"storage.batch": "Cada solicitud y cada alarma procesa un lote acotado.",
			"storage.done": "Se ejecutó un lote de recolección. La fase es {phase}.",
			"storage.safety": "Seguridad de la recolección",
			"storage.safety.body":
				"Las copias quedan excluidas. La barrera de marcas protege los blobs publicados.",
			"storage.retry.title": "La limpieza de blobs no está disponible ahora",
			"storage.retry.body":
				"El inventario no terminó. Las marcas se conservan. Reintenta en un momento.",

			"measure.title": "Mediciones del servicio",
			"measure.window":
				"Ventana UTC de {start} a {end}, observado de {from} a {through}, cobertura {coverage}",
			"measure.fresh": "Reciente",
			"measure.stale": "Desactualizado",
			"measure.note":
				"Las solicitudes son mínimos observados, no totales de facturación. Latencia: {status}, {freshness}.",
			"measure.freshness.fresh": "reciente",
			"measure.freshness.stale": "desactualizado",
			"measure.requests": "Mediciones de solicitudes y del feed",
			"measure.rest": "Solicitudes REST",
			"measure.mcp": "Solicitudes MCP",
			"measure.lowerBound": "Mínimo observado. {status}, {freshness}.",
			"measure.p95": "p95 de la preparación de respuestas del feed",
			"measure.p95.note":
				"Duración de preparación observada. {status}, {freshness}.",
			"measure.samples": "Muestras conservadas",
			"measure.samples.value": "{count} de {total}",
			"measure.samples.capped":
				"Muestras conservadas. Se aplicó el límite diario.",
			"measure.samples.open":
				"Muestras conservadas. No se alcanzó el límite diario.",
			"measure.storage": "Mediciones de almacenamiento y del isolate",
			"measure.database": "Bytes de SQLite del Durable Object",
			"measure.database.note": "Bytes asignados observados.",
			"measure.blobs": "Bytes de blobs de R2 con referencia",
			"measure.blobs.note": "Blobs distintos con referencia.",
			"measure.unknownReason": "Desconocido ({reason})",
			"measure.slots": "Ranuras de lectura del isolate",
			"measure.slots.value": "{held} de {limit} ocupadas",
			"measure.slots.label": "{held} de {limit} ranuras de lectura ocupadas",
			"measure.slots.unknown": "Uso de ranuras de lectura desconocido",
			"measure.slots.note": "Observación local del isolate del Worker.",
			"measure.leases": "Concesiones de lectura REST retenidas",
			"measure.leases.note":
				"Incluye las concesiones que pasaron el plazo de retención, hasta que el trabajo termine o la gracia las recupere.",
			"measure.clients": "Clientes observados",
			"measure.column.client": "Cliente observado",
			"measure.column.total": "Total",
			"measure.column.lastFeed": "Última solicitud del feed",
			"measure.column.interval": "Intervalo de sondeo observado",
			"measure.interval": "{min}–{max} ms",
			"measure.interval.unknown": "desconocido",
			"measure.interval.outOfOrder": "desconocido (solicitudes fuera de orden)",
			"measure.clients.empty":
				"No hay clientes observados. No se infieren conteos en cero.",
			"measure.clients.link": "Clientes conectados",
			"measure.about": "Sobre estos números",
			"measure.about.windows":
				"Ventana de observación de solicitudes: {requests}. Observación de latencia: {status}, {freshness}. Ventana de muestras conservadas: {samples}.",
			"measure.about.range": "{from} a {to}",
			"measure.about.p95":
				"El p95 de la preparación de respuestas del feed mide desde la entrada autenticada al enrutador hasta los encabezados de una respuesta correcta de /v1/changes. No incluye la producción diferida del cuerpo, la transferencia de red, la aplicación en el plugin ni el retraso de publicación.",
			"measure.about.capped": "El límite diario quitó muestras anteriores.",
			"measure.about.open": "El límite diario no quitó muestras.",
			"measure.about.storage":
				"Los bytes asignados de SQLite del DO no implican una capacidad. Los bytes de R2 con referencia cuentan blobs distintos, no la asignación total del bucket.",
			"measure.about.isolate":
				"Isolate del Worker que responde {id}: {active} ranuras de lectura activas, {available} disponibles, límite {limit}. Plazo de retención: {deadline}. Respuestas de lectura incompletas que llegaron al plazo desde el inicio del isolate: {expired}. Esta observación local se reinicia con el isolate. No describe otros isolates ni prueba que el trabajo físico de origen se detuvo.",
			"measure.about.isolate.unknown":
				"Capacidad del isolate del Worker que responde: desconocida.",
			"measure.about.holds":
				"Concesiones retenidas: REST {rest}, MCP {mcp}, incluidas las que pasaron el plazo y cuyo trabajo no terminó. Concesión REST retenida más antigua: {oldest}. Bytes reservados: {bytes}.",
			"measure.about.holds.oldest": "{route}, retenida {age}",
			"measure.about.holds.none": "ninguna",
			"measure.about.holds.bytes": "lectura REST {rest}, compartidos {shared}",
			"measure.about.holds.reclaimed":
				"Concesiones recuperadas tras la gracia de {grace} con trabajo sin terminar desde el inicio del isolate: {count}.",
			"measure.about.holds.unknown":
				"Retenciones del grupo físico de lectura: desconocidas.",
			"measure.json": "JSON de las mediciones",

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

			"appearance.title": "Apariencia",
			"appearance.lead":
				"El tema, la vista de dispositivos y el idioma se guardan en este navegador.",
			"appearance.theme": "Tema",
			"appearance.theme.system": "Igual que el sistema",
			"appearance.theme.system.note":
				"Nox en un sistema oscuro, Alba en un sistema claro.",
			"appearance.view": "Vista de dispositivos",
			"appearance.view.note":
				"El Resumen muestra tus dispositivos en esta vista.",
			"appearance.language": "Idioma",
			"appearance.saved": "La apariencia se guardó en este navegador.",
			"error.unknown":
				"La consola no recibió el resultado de este cambio. Es posible que el cambio esté completo.",
			"error.unknown.wait":
				"La consola lee ahora los datos actuales. Puedes hacer un cambio después de esa lectura.",
			"error.unknown.current":
				"Esta pantalla ya muestra los datos actuales. Examínalos antes de decidir otra vez.",
			"session.unknown":
				"La consola no pudo leer los datos del servicio, así que no sabe si la memoria de agentes está activa. Lo intenta otra vez por sí sola.",
			"overview.attention.exports.one": "{count} exportación de copia falló.",
			"overview.attention.exports.other":
				"{count} exportaciones de copia fallaron.",
			"overview.unread.none":
				"Nada requiere atención en los datos que cargaron. La consola no leyó:",
			"overview.unread.more":
				"Es posible que esta lista no esté completa. La consola no leyó:",
			"overview.unread.clients": "los clientes registrados",
			"overview.unread.clientPages":
				"las páginas de clientes después de la primera",
			"overview.unread.exports": "las exportaciones de copia",
			"overview.unread.memory": "el estado de la memoria de agentes",
			"overview.part.failed": "Esta parte no cargó.",
			"overview.devices.emptyPage":
				"No hay ningún dispositivo en la primera página de clientes.",
			"measure.status.observed": "observado",
			"measure.status.unknown": "desconocido",
			"measure.coverage.partial": "parcial",
			"measure.coverage.complete": "completa",
			"measure.coverage.unknown": "desconocida",
			"measure.reason.not_observed": "sin observación",
			"measure.reason.invalid_state": "estado no válido",
			"measure.reason.storage_error": "error de almacenamiento",
			"storage.phase.idle": "en reposo",
			"storage.phase.marking": "marcado",
			"storage.phase.deleting": "eliminación",
			"backups.kind.export_storage_unavailable":
				"El almacenamiento de exportaciones no estaba disponible.",
			"backups.kind.export_limit_exceeded": "La exportación superó su límite.",
			"backups.kind.export_source_unavailable":
				"Los datos de la bóveda no estaban disponibles.",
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
			"common.bytes": "{value} B",
			"common.kilobytes": "{value} kB",
		},
	},
);

/** Key of one console text. */
export type TextKey = keyof (typeof TEXTS)["en"];
