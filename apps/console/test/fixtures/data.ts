/**
 * Synthetic API data of the console tests. No value comes from a real vault, client or host.
 * @packageDocumentation
 */
import type {
	ListClientsResult,
	MeasurementHistoryHour,
	MeasurementHistoryResponse,
	MeasurementResponse,
	OwnerActivityDetail,
	OwnerActivityDiff,
	OwnerActivityEntry,
	OwnerActivityPage,
	OwnerApiBlobGc,
	OwnerApiClientGrants,
	OwnerApiExportRun,
	OwnerApiExportStarted,
	OwnerApiExports,
	OwnerApiMemory,
	OwnerApiMemoryImport,
	OwnerApiMemoryRecords,
	OwnerApiSession,
} from "@vaultwire/protocol";

/** Instant that the synthetic data uses as now. */
export const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

/** Synthetic epoch. */
export const EPOCH = "e".repeat(32);

/** Synthetic project ids. */
export const PROJECT_A = "a".repeat(32);
/** Second synthetic project id. */
export const PROJECT_B = "b".repeat(32);

/** One synthetic client of the API. */
type Client = ListClientsResult["clients"][number];

/** Make one synthetic client. `overrides` replaces any field. */
export function client(overrides: Partial<Client> = {}): Client {
	return {
		client_id: "client-laptop",
		name: "Studio laptop",
		kind: "device",
		generation: 1,
		created_at: NOW - 86_400_000,
		last_seen_at: NOW - 60_000,
		grant_count: 1,
		active_grant_count: 1,
		cleanup_pending_count: 0,
		grants: [],
		grants_cursor: null,
		...overrides,
	} as Client;
}

/** A client page with three devices, one agent and one application. */
export function clients(): ListClientsResult {
	return {
		clients: [
			client(),
			client({
				client_id: "client-tablet",
				name: "Reading tablet",
				last_seen_at: NOW - 3_600_000,
			}),
			client({
				client_id: "client-phone",
				name: "",
				last_seen_at: null,
				grant_count: 2,
				active_grant_count: 0,
				cleanup_pending_count: 1,
			}),
			client({
				client_id: "client-agent",
				name: "Research agent with a long descriptive name",
				kind: "agent",
				grant_count: 3,
				active_grant_count: 2,
			}),
			client({
				client_id: "client-app",
				name: "Notes app",
				kind: "app",
				generation: 0,
				grant_count: 0,
				active_grant_count: 0,
			}),
		],
		next_cursor: null,
	};
}

/** The grant page of one client of {@link clients}. */
export function grants(clientId = "client-laptop"): OwnerApiClientGrants {
	return {
		client:
			clients().clients.find((item) => item.client_id === clientId) ?? null,
		grants: [
			{
				grant_id: "grant-live",
				created_at: NOW - 7_200_000,
				revoked: false,
				cleanup_pending: false,
			},
			{
				grant_id: "grant-old",
				created_at: NOW - 86_400_000,
				revoked: true,
				cleanup_pending: true,
			},
		],
		next_cursor: null,
	} as OwnerApiClientGrants;
}

/** Session facts with agent memory. */
export function session(memory = true): OwnerApiSession {
	return {
		service: { host: "vault.example", worker_version: "0.0.0-test" },
		memory_enabled: memory,
	};
}

/** One run of the export list: complete one hour before {@link NOW} in 40 seconds, or `overrides`. */
export function exportRun(
	overrides: Partial<OwnerApiExportRun> = {},
): OwnerApiExportRun {
	const startedAt = Date.parse(
		overrides.started_at ?? new Date(NOW - 3_600_000).toISOString(),
	);
	return {
		epoch: EPOCH,
		created_at: new Date(startedAt).toISOString(),
		state: "complete",
		started_at: new Date(startedAt).toISOString(),
		finished_at: new Date(startedAt + 40_000).toISOString(),
		size: 2_500_000,
		files: 1_250,
		progress: null,
		failure: null,
		download_url: `/owner/exports/${EPOCH}/1/download`,
		...overrides,
	};
}

/** A run that failed three hours before {@link NOW}, after 2 seconds. */
export function failedRun(
	overrides: Partial<OwnerApiExportRun> = {},
): OwnerApiExportRun {
	return exportRun({
		started_at: new Date(NOW - 10_800_000).toISOString(),
		finished_at: new Date(NOW - 10_798_000).toISOString(),
		state: "failed",
		size: null,
		files: null,
		failure: { kind: "export_storage_unavailable" },
		download_url: null,
		...overrides,
	});
}

/** A run that started 65 seconds before {@link NOW} and still works. */
export function runningRun(
	overrides: Partial<OwnerApiExportRun> = {},
): OwnerApiExportRun {
	return exportRun({
		started_at: new Date(NOW - 65_000).toISOString(),
		finished_at: null,
		state: "in_progress",
		size: null,
		files: 1_250,
		progress: {
			files_done: 500,
			files_total: 1_250,
			bytes_done: 20_000_000,
			bytes_total: 50_000_000,
		},
		download_url: null,
		...overrides,
	});
}

/** One page of the export list: two completed exports and one older failed export. */
export function exportsView(): OwnerApiExports {
	const second = exportRun({
		started_at: new Date(NOW - 7_200_000).toISOString(),
		finished_at: new Date(NOW - 7_197_000).toISOString(),
		size: 50_000,
		files: 12,
		download_url: `/owner/exports/${EPOCH}/2/download`,
	});
	const runs = [exportRun(), second, failedRun()];
	return {
		next_run: new Date(NOW + 3 * 3_600_000).toISOString(),
		snapshots: [],
		runs,
		next_cursor: null,
		previous_cursor: null,
		completed: {
			count: 2,
			bytes: 2_550_000,
			latest_created_at: new Date(NOW - 3_600_000).toISOString(),
		},
		retained: { count: 2, bytes: 2_550_000 },
		attention: { stale: false, stale_after_hours: 4, last_failed: null },
		failed: [
			{
				created_at: new Date(NOW - 10_800_000).toISOString(),
				kind: "export_storage_unavailable",
			},
		],
	};
}

/** The result of an export that the owner started: queued, or `overrides`. */
export function exportResult(
	overrides: Partial<OwnerApiExportStarted> = {},
): OwnerApiExportStarted {
	return {
		epoch: EPOCH,
		created_at: new Date(NOW).toISOString(),
		status: "queued",
		size: null,
		failure: null,
		...overrides,
	};
}

/**
 * The storage screen while no cleanup runs: 24 unused files of 128.5 MB, the last cleanup two
 * days before, the automatic cleanup off, and the confirmation that lets a cleanup run.
 */
export function blobGc(): OwnerApiBlobGc {
	return {
		preview: { count: 24, bytes: 128_500_000 },
		status: {
			phase: "idle",
			marked_count: 0,
			marked_bytes: 0,
			delete_state: "idle",
			failure: null,
		},
		cleanup: {
			run: null,
			last: {
				finished_at: NOW - 2 * 86_400_000,
				freed_count: 7,
				freed_bytes: 3_400_000,
			},
			automatic: { enabled: false, confirmed: true, next_at: null },
			retry: null,
			stopped: null,
			report: null,
			refusal: null,
			held: [],
			held_count: 0,
			held_all_until: null,
			report_confirmed: false,
		},
		usage: {
			database: { bytes: 412_000_000, limit_bytes: 9_000_000_000 },
			attachments: { bytes: 1_300_000_000, warning_bytes: 4_000_000_000 },
			backups: { count: 14, bytes: 96_400_000 },
			measured_at: NOW - 4 * 60_000,
		},
	};
}

/** Observed measurements of the synthetic day with two clients. */
export function measurements(): MeasurementResponse {
	const dayStart = Date.UTC(2026, 0, 15);
	return {
		status: "observed",
		coverage: "partial",
		day_start: dayStart,
		day_end: dayStart + 86_400_000,
		observed_from: dayStart + 60_000,
		observed_through: NOW,
		requests: {
			status: "observed",
			count: 1_530,
			observed_from: dayStart + 60_000,
			observed_through: NOW,
			rest_count: 1_240,
			mcp_count: 290,
			stale: false,
			clients: [
				{
					client_id: "client-laptop",
					requests_rest: 1_200,
					requests_mcp: 0,
					last_feed_request_at: NOW - 5_000,
					minimum_poll_interval_ms: 4_900,
					maximum_poll_interval_ms: 30_200,
					poll_cadence_incomplete: false,
				},
				{
					client_id: "client-agent",
					requests_rest: 40,
					requests_mcp: 290,
					last_feed_request_at: NOW - 90_000,
					minimum_poll_interval_ms: null,
					maximum_poll_interval_ms: null,
					poll_cadence_incomplete: true,
				},
			],
		},
		feed_latency: {
			status: "observed",
			unit: "milliseconds",
			sample_count: 2_048,
			total_sample_count: 5_000,
			p95: 42,
			first_sample_at: dayStart + 120_000,
			last_sample_at: NOW - 5_000,
			stale: false,
		},
		storage: {
			database_bytes: { status: "observed", value: 48_000_000 },
			referenced_blob_bytes: { status: "unknown", reason: "storage_error" },
			database_limit_bytes: 9_000_000_000,
		},
		worker_isolate: {
			isolate_id: "isolate-test",
			active_slots: 2,
			available_slots: 4,
			limit: 6,
			expired_count: 1,
			deadline_ms: 30_000,
			reclaimed_unsettled_count: 0,
			reclaim_grace_ms: 5_000,
			held_rest_slots: 1,
			held_mcp_slots: 3,
			rest_read_bytes: 2_000_000,
			shared_bytes: 50_000,
			oldest_rest_lease: { route: "changes", age_ms: 1_200 },
		},
	} as MeasurementResponse;
}

/** How much of a synthetic history range has data. */
export type HistoryFill = "full" | "sparse" | "empty";

/** Bucket bounds of the synthetic history, in milliseconds. They are the bounds of the server. */
const LATENCY_BOUNDS = [
	5, 10, 20, 50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 30_000,
];

/**
 * Make the synthetic observations of the hour number `index` since the epoch. The values come
 * from the index only, so each test and each render gets the same hour. An hour has 40 feed
 * samples: 39 in one low bucket and the longest one alone in a higher bucket, so the p95 bound is
 * below the maximum.
 */
function historyHour(index: number, clients: boolean): MeasurementHistoryHour {
	const hour_start = index * 3_600_000;
	if (index % 53 === 17)
		return { hour_start, status: "unknown", reason: "invalid_state" };
	const day = 0.55 + 0.45 * Math.sin(((index % 24) / 24) * Math.PI * 2);
	const laptop = Math.round(18 + 70 * day + ((index * 37) % 23));
	const agentRest = (index * 7) % 5;
	const agentMcp = Math.round(((index * 13) % 11) * (0.5 + day));
	const otherRest = index % 9 === 4 ? 6 : 0;
	const low = index % 5 === 0 ? 3 : 2;
	const slow = index % 31 === 9;
	const high = slow ? 12 : 4 + ((index * 5) % 3);
	const max = slow
		? 41_000
		: Math.round(
				(LATENCY_BOUNDS[high - 1] ?? 0) +
					1 +
					((index * 11) % ((LATENCY_BOUNDS[high] ?? 0) / 2)),
			);
	const bucket_counts = LATENCY_BOUNDS.map(() => 0).concat(0);
	// In a slow hour, ten samples are above the last bound, so the p95 is there too.
	bucket_counts[low] = slow ? 30 : 39;
	bucket_counts[high] = slow ? 10 : 1;
	return {
		hour_start,
		status: "observed",
		requests_rest: laptop + agentRest + otherRest,
		requests_mcp: agentMcp,
		feed_latency: {
			unit: "milliseconds",
			sample_count: 40,
			max,
			p95_upper_bound: slow ? null : (LATENCY_BOUNDS[low] ?? null),
			bucket_counts,
		},
		...(clients
			? {
					clients: [
						{
							client_id: "client-laptop",
							requests_rest: laptop,
							requests_mcp: 0,
						},
						{
							client_id: "client-agent",
							requests_rest: agentRest,
							requests_mcp: agentMcp,
						},
					],
					other_clients: { requests_rest: otherRest, requests_mcp: 0 },
				}
			: {}),
	};
}

/**
 * Make a synthetic history answer for the range `from` to `to`. `full` has each hour except
 * some gaps, and some hours with a bad row. `sparse` has only five of the last hours, as a
 * service that started to record a short time ago. `empty` has no hour.
 */
export function measurementHistory(
	from: number,
	to: number,
	clients: boolean,
	fill: HistoryFill = "full",
): MeasurementHistoryResponse {
	const first = from / 3_600_000;
	const count = (to - from) / 3_600_000;
	const indexes = Array.from({ length: count }, (_, offset) => first + offset);
	const kept =
		fill === "empty"
			? []
			: fill === "sparse"
				? indexes.filter((_, offset) =>
						[2, 3, 4, 7, 9].includes(count - 1 - offset),
					)
				: indexes.filter((index) => index % 29 !== 5 && index % 29 !== 6);
	return {
		from,
		to,
		hour_ms: 3_600_000,
		retention_hours: 720,
		retained_from: to - 721 * 3_600_000,
		client_limit: 32,
		client_range_hours: 168,
		latency_bucket_upper_bounds_ms: LATENCY_BOUNDS,
		hours: kept.map((index) => historyHour(index, clients)),
	};
}

/** Read the range and the client flag of a history path, and give the synthetic answer. */
export function historyOf(
	path: string,
	fill: HistoryFill = "full",
): MeasurementHistoryResponse {
	const query = new URLSearchParams(path.split("?")[1] ?? "");
	return measurementHistory(
		Number(query.get("from")),
		Number(query.get("to")),
		query.get("clients") === "1",
		fill,
	);
}

/** A memory state with two projects, two machines, issues, a conflict and quarantine. */
export function memory(): OwnerApiMemory {
	return {
		state: {
			owner_revision: 7,
			projects: [
				{
					project_id: PROJECT_A,
					display_path: "github.com/example/alpha",
					state: "active",
					grants: 1,
					aliases: [
						{
							remote_key: "github.com/example/alpha",
							display: "github.com/example/alpha",
							state: "active",
						},
						{
							remote_key: "github.com/example/alpha-old",
							display: "github.com/example/alpha-old",
							state: "withdrawn",
						},
					],
				},
				{
					project_id: PROJECT_B,
					display_path: "github.com/example/beta",
					state: "suspended",
					grants: 0,
					aliases: [],
				},
			],
			grants: [
				{
					grant_id: "memory-grant-1",
					client_id: "client-agent",
					client_name: "Research agent",
					role: "adapter",
					project_id: PROJECT_A,
					created_at: NOW - 86_400_000,
					last_used_at: NOW - 600_000,
					capture_enabled: true,
					recall_enabled: false,
				},
				{
					grant_id: "memory-grant-2",
					client_id: "client-importer",
					client_name: "",
					role: "importer",
					project_id: null,
					created_at: NOW - 3_600_000,
					last_used_at: null,
					capture_enabled: true,
					recall_enabled: true,
				},
			],
			budget: { daily_recalls: 200, monthly_recalls: 4_000 },
		},
		imports: { [PROJECT_A]: 3 },
		issues: {
			issues: [
				{
					kind: "capacity",
					scope: PROJECT_A,
					subject: `${PROJECT_A}:archive`,
					first_seen: NOW - 7_200_000,
				},
				{
					kind: "invalid",
					scope: "general",
					subject: "Agents/Memory/general/broken.md",
					first_seen: NOW - 3_600_000,
				},
			],
			budget_use: {
				today_recalls: 12,
				month_recalls: 340,
				recovery_reserve: 5,
			},
		},
		budget_source: "owner",
		conflicts: [
			{
				conflict_id: "c".repeat(32),
				project_id: PROJECT_A,
				path: "Agents/Memory/repos/alpha/conflict.md",
				created_at: NOW - 1_800_000,
			},
		],
		quarantine: { paths: ["Agents/Memory/quarantine/old.md"], more: true },
	} as OwnerApiMemory;
}

/** Three memory records of the first project. */
export function records(): OwnerApiMemoryRecords {
	return {
		scope: PROJECT_A,
		label: "github.com/example/alpha",
		suspended: false,
		epoch: EPOCH,
		complete: true,
		suppressed: 0,
		records: ["one", "two", "three"].map((name, index) => ({
			memory_id: `${index + 1}`.repeat(32),
			ledger_rev: index + 3,
			kind: "decision",
			condition: `When the task is ${name}`,
			learning: `Do the ${name} thing, because it works.`,
			learned_at: NOW - index * 3_600_000,
			writer: "client-agent",
		})),
	};
}

/** Two staged import items of the first project. */
export function importView(): OwnerApiMemoryImport {
	return {
		project: PROJECT_A,
		label: "github.com/example/alpha",
		epoch: EPOCH,
		items: [
			{
				id: "d".repeat(32),
				kind: "convention",
				condition: "When a commit message is written",
				learning: "Use Conventional Commits.",
				origin: "notes.md",
				client: "client-importer",
				hint: "project",
				expires_at: NOW + 86_400_000,
			},
			{
				id: "f".repeat(32),
				kind: "decision",
				condition: "When a language is selected",
				learning: "Write the repository in English.",
				origin: "notes.md",
				client: "client-importer",
				hint: "general",
				expires_at: NOW + 86_400_000,
			},
		],
		more: 4,
	};
}

/** Make one synthetic vault change of the laptop. `overrides` replaces any field. */
export function activityEntry(
	overrides: Partial<OwnerActivityEntry> = {},
): OwnerActivityEntry {
	return {
		seq: 40,
		at: NOW - 120_000,
		op: "put",
		path: "Projects/plan.md",
		from_path: null,
		rev: 3,
		size: 2_048,
		kind: "text",
		origin: "client",
		client: { id: "client-laptop", name: "Studio laptop", kind: "device" },
		...overrides,
	};
}

/**
 * A page of four changes, newest first: a write of the laptop, a rename of the agent, a delete
 * of the owner console and a binary write of a client that the registry no longer lists.
 */
export function activityPage(
	overrides: Partial<OwnerActivityPage> = {},
): OwnerActivityPage {
	return {
		entries: [
			activityEntry(),
			activityEntry({
				seq: 39,
				at: NOW - 3_600_000,
				op: "rename",
				path: "Projects/roadmap.md",
				from_path: "Drafts/roadmap.md",
				rev: 1,
				size: 512,
				client: {
					id: "client-agent",
					name: "Research agent with a long descriptive name",
					kind: "agent",
				},
			}),
			activityEntry({
				seq: 38,
				at: NOW - 7_200_000,
				op: "delete",
				path: "Agents/Memory/general/old-rule.md",
				rev: 4,
				size: 0,
				origin: "owner_console",
				client: null,
			}),
			activityEntry({
				seq: 37,
				at: NOW - 86_400_000,
				path: "Archive/diagram.png",
				rev: 1,
				size: 1_500_000,
				kind: "blob",
				client: { id: "client-gone", name: "client-gone", kind: null },
			}),
		],
		next_before: null,
		floor_reached: false,
		...overrides,
	};
}

/** Text of the plan note before the change 40. */
export const PLAN_BEFORE =
	"# Plan\n\nShip the first part.\nKeep the list short.\n";
/** Text of the plan note after the change 40. */
export const PLAN_AFTER =
	"# Plan\n\nShip the first part this week.\nKeep the list short.\nAsk for a review.\n";

/** Diff state of each change of {@link activityPage}. */
const ACTIVITY_DIFFS: Readonly<Record<number, OwnerActivityDiff>> = {
	40: { state: "text", before: PLAN_BEFORE, after: PLAN_AFTER },
	39: { state: "renamed_only" },
	38: { state: "deleted", before: "Old rule of the agents.\n" },
	37: { state: "binary" },
};

/**
 * The detail of one change of {@link activityPage}. A sequence that the page does not hold gives
 * a write of the plan note with that sequence. `diff` replaces the diff state.
 */
export function activityDetail(
	seq = 40,
	diff?: OwnerActivityDiff,
): OwnerActivityDetail {
	return {
		entry:
			activityPage().entries.find((entry) => entry.seq === seq) ??
			activityEntry({ seq }),
		diff: diff ?? ACTIVITY_DIFFS[seq] ?? { state: "revision_pruned" },
	};
}
