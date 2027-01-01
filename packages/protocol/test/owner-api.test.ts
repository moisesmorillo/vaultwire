import {
	EXPORT_SCHEDULE,
	ExportListPageRequestSchema,
	ExportListPageSchema,
	ExportRunSchema,
	ListClientsRequestSchema,
	ListClientsResultSchema,
	OWNER_API_CSRF_HEADER,
	OWNER_API_PREFIX,
	OWNER_API_REFUSALS_BEFORE_EFFECT_5XX,
	OWNER_DEFAULT_PAGE_SIZE,
	OWNER_PAGE_SIZES,
	OwnerApiBlobGcSchema,
	OwnerApiClientChangeRequestSchema,
	OwnerApiClientGrantsSchema,
	OwnerApiCsrfSchema,
	OwnerApiEmptyRequestSchema,
	OwnerApiErrorCodeSchema,
	OwnerApiErrorSchema,
	OwnerApiExportRunSchema,
	OwnerApiExportStartedAnswerSchema,
	OwnerApiExportStartedSchema,
	OwnerApiExportsAnswerSchema,
	OwnerApiExportsSchema,
	OwnerApiImportResultSchema,
	OwnerApiListQuerySchema,
	OwnerApiMemoryActionRequestSchema,
	OwnerApiMemoryImportSchema,
	OwnerApiMemoryRecordsSchema,
	OwnerApiMemorySchema,
	OwnerApiPageQuerySchema,
	OwnerApiRecordSelectionSchema,
	OwnerApiRecordsDeletedSchema,
	OwnerApiRenameRequestSchema,
	OwnerApiSessionSchema,
} from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";

/** Synthetic opaque project ID. */
const PROJECT = "a".repeat(32);
/** Synthetic vault epoch. */
const EPOCH = "e".repeat(32);
/** Synthetic UUIDv7 memory ID. */
const MEMORY_ID = "0190a5d2-7c4e-7a3b-8f00-0123456789ab";

describe("owner console API contracts", () => {
	it("names one route prefix and one CSRF header", () => {
		expect(OWNER_API_PREFIX).toBe("/owner/api/v1");
		expect(OWNER_API_CSRF_HEADER).toBe("x-vaultwire-csrf");
	});

	it("accepts an error with a known code and refuses unknown codes and fields", () => {
		expect(
			OwnerApiErrorSchema.parse({
				code: "unauthorized",
				message: "Unauthorized",
			}),
		).toEqual({ code: "unauthorized", message: "Unauthorized" });
		expect(
			OwnerApiErrorSchema.safeParse({
				code: "import_capacity",
				message: "Import stopped at the archive limit. Nothing changed.",
				limit: "archive",
			}).success,
		).toBe(true);
		expect(
			OwnerApiErrorSchema.safeParse({ code: "other", message: "x" }).success,
		).toBe(false);
		expect(
			OwnerApiErrorSchema.safeParse({
				code: "unauthorized",
				message: "Unauthorized",
				detail: "x",
			}).success,
		).toBe(false);
		expect(OwnerApiErrorCodeSchema.options).toContain("stale_revision");
	});

	it("describes the session without a secret", () => {
		const session = {
			service: { host: "service.test", worker_version: "1.2.3" },
			memory_enabled: true,
		};
		expect(OwnerApiSessionSchema.parse(session)).toEqual(session);
		expect(
			OwnerApiSessionSchema.safeParse({ ...session, owner_subject: "x" })
				.success,
		).toBe(false);
		expect(
			OwnerApiSessionSchema.parse({
				service: { host: null, worker_version: "1.2.3" },
				memory_enabled: false,
			}).service.host,
		).toBeNull();
	});

	it("carries one CSRF state as a UUID", () => {
		expect(
			OwnerApiCsrfSchema.safeParse({ csrf: crypto.randomUUID() }).success,
		).toBe(true);
		expect(OwnerApiCsrfSchema.safeParse({ csrf: "abc" }).success).toBe(false);
	});

	it("trims a new client name and refuses an empty or long name", () => {
		expect(OwnerApiRenameRequestSchema.parse({ name: " Laptop " })).toEqual({
			name: "Laptop",
		});
		expect(OwnerApiRenameRequestSchema.safeParse({ name: "   " }).success).toBe(
			false,
		);
		expect(
			OwnerApiRenameRequestSchema.safeParse({ name: "x".repeat(81) }).success,
		).toBe(false);
	});

	it("allows an unknown client beside its grant page", () => {
		expect(
			OwnerApiClientGrantsSchema.parse({
				client: null,
				grants: [],
				next_cursor: null,
			}).client,
		).toBeNull();
	});

	it("lists completed and failed exports with the next run", () => {
		const exports = {
			next_run: "2026-12-30T15:00:00.000Z",
			snapshots: [
				{
					epoch: EPOCH,
					created_at: "2026-12-30T12:00:00.000Z",
					size: 12,
					download_url: "/owner/exports/x/y/download",
				},
			],
			failed: [
				{
					created_at: "2026-12-30T11:00:00.000Z",
					kind: "export_limit_exceeded",
				},
				{ created_at: "2026-12-30T10:00:00.000Z", kind: "unknown" },
			],
		};
		expect(OwnerApiExportsSchema.parse(exports)).toEqual(exports);
		expect(
			OwnerApiExportsSchema.safeParse({
				...exports,
				failed: [{ created_at: "2026-12-30T11:00:00.000Z", kind: "other" }],
			}).success,
		).toBe(false);
	});

	it("pairs the blob dry run with the durable status", () => {
		expect(
			OwnerApiBlobGcSchema.safeParse({
				preview: { count: 2, bytes: 17 },
				status: {
					phase: "idle",
					marked_count: 0,
					marked_bytes: 0,
					delete_state: "idle",
					failure: null,
				},
			}).success,
		).toBe(true);
	});

	it("holds the page-only memory facts beside the owner state", () => {
		const memory = {
			state: {
				projects: [],
				owner_revision: 3,
				grants: [],
				budget: { daily_recalls: 1, monthly_recalls: 2 },
			},
			imports: { [PROJECT]: 2 },
			issues: { issues: [], budget_use: null },
			budget_source: "default",
			conflicts: [
				{
					conflict_id: MEMORY_ID,
					project_id: PROJECT,
					path: "Agents/Memory/x.md",
					created_at: 1,
				},
			],
			quarantine: { paths: ["Agents/Memory/quarantine/a.md"], more: false },
		};
		expect(OwnerApiMemorySchema.parse(memory)).toEqual(memory);
		expect(
			OwnerApiMemorySchema.safeParse({ ...memory, budget_source: "other" })
				.success,
		).toBe(false);
	});

	it("wraps one owner action with the zero budget confirmation", () => {
		const parsed = OwnerApiMemoryActionRequestSchema.parse({
			action: {
				action: "set_semantic_budget",
				budget: { daily_recalls: 0, monthly_recalls: 0 },
				expected_owner_revision: 1,
			},
		});
		expect(parsed.confirm_zero).toBe(false);
		expect(
			OwnerApiMemoryActionRequestSchema.safeParse({
				action: { action: "unknown", expected_owner_revision: 1 },
			}).success,
		).toBe(false);
	});

	it("needs both values of a semantic budget in a request", () => {
		/** Parse a budget action with this raw budget. */
		const accepts = (budget: unknown) =>
			OwnerApiMemoryActionRequestSchema.safeParse({
				action: {
					action: "set_semantic_budget",
					budget,
					expected_owner_revision: 1,
				},
				confirm_zero: true,
			}).success;
		expect(accepts({ daily_recalls: 1, monthly_recalls: 2 })).toBe(true);
		for (const budget of [
			{},
			{ daily_recalls: 1 },
			{ monthly_recalls: 2 },
			{ daily_recalls: "1", monthly_recalls: 2 },
			null,
			undefined,
		])
			expect(accepts(budget), JSON.stringify(budget)).toBe(false);
		// The rule is for the budget action only.
		expect(
			OwnerApiMemoryActionRequestSchema.safeParse({
				action: {
					action: "resolve_conflict",
					conflict_id: "0190a5d2-7c4e-7a3b-8f00-0123456789ab",
					expected_owner_revision: 1,
				},
			}).success,
		).toBe(true);
		for (const body of [null, [], "text", { action: null }])
			expect(OwnerApiMemoryActionRequestSchema.safeParse(body).success).toBe(
				false,
			);
	});

	it("accepts only an empty object for a change without parameters", () => {
		expect(OwnerApiEmptyRequestSchema.parse({})).toEqual({});
		expect(OwnerApiEmptyRequestSchema.safeParse({ force: true }).success).toBe(
			false,
		);
	});

	it("needs the observed generation in a client revocation and removal", () => {
		expect(OwnerApiClientChangeRequestSchema.parse({ generation: 0 })).toEqual({
			generation: 0,
		});
		expect(OwnerApiClientChangeRequestSchema.parse({ generation: 7 })).toEqual({
			generation: 7,
		});
		for (const body of [
			{},
			{ generation: -1 },
			{ generation: 1.5 },
			{ generation: "1" },
			{ generation: null },
			{ generation: Number.MAX_SAFE_INTEGER + 1 },
			{ generation: 1, force: true },
		])
			expect(
				[body, OwnerApiClientChangeRequestSchema.safeParse(body).success],
				JSON.stringify(body),
			).toEqual([body, false]);
		expect(OwnerApiErrorCodeSchema.safeParse("client_changed").success).toBe(
			true,
		);
	});

	it("names the only 5xx codes that prove that a change did not run", () => {
		expect([...OWNER_API_REFUSALS_BEFORE_EFFECT_5XX].sort()).toEqual([
			"import_capacity",
			"oauth_cleanup_unavailable",
		]);
		for (const code of OWNER_API_REFUSALS_BEFORE_EFFECT_5XX)
			expect(OwnerApiErrorCodeSchema.safeParse(code).success).toBe(true);
		// The general outage does not say if the change ran.
		expect(OWNER_API_REFUSALS_BEFORE_EFFECT_5XX).not.toContain("unavailable");
	});

	it("accepts only a page cursor that the API gave", () => {
		expect(OwnerApiPageQuerySchema.parse({})).toEqual({});
		expect(OwnerApiPageQuerySchema.parse({ cursor: "v1:32" })).toEqual({
			cursor: "v1:32",
		});
		for (const cursor of ["", "next", "v1:-1", "v1:01", `v1:${"9".repeat(10)}`])
			expect(OwnerApiPageQuerySchema.safeParse({ cursor }).success).toBe(false);
		expect(OwnerApiPageQuerySchema.safeParse({ page: "2" }).success).toBe(
			false,
		);
	});

	it("reads the cursor and the page size of a paged list, and only a size of 50 or 100", () => {
		expect(OWNER_PAGE_SIZES).toEqual([50, 100]);
		expect(OWNER_DEFAULT_PAGE_SIZE).toBe(50);
		expect(OwnerApiListQuerySchema.parse({})).toEqual({});
		expect(
			OwnerApiListQuerySchema.parse({ cursor: "v1:50", limit: "100" }),
		).toEqual({ cursor: "v1:50", limit: 100 });
		expect(OwnerApiListQuerySchema.parse({ limit: "50" })).toEqual({
			limit: 50,
		});
		for (const bad of [
			{ limit: "32" },
			{ limit: "0" },
			{ limit: "101" },
			{ limit: "050" },
			{ limit: "" },
			{ limit: 50 },
			{ cursor: "next" },
			{ page: "2" },
		])
			expect(OwnerApiListQuerySchema.safeParse(bad).success).toBe(false);
	});

	it("lets a client page hold 100 clients and the cursor of the page before it", () => {
		const client = {
			client_id: "client-a",
			name: "Synthetic device",
			kind: "device",
			generation: 0,
			created_at: 1,
			last_seen_at: null,
			grant_count: 0,
			active_grant_count: 0,
			cleanup_pending_count: 0,
			grants: [],
			grants_cursor: null,
		};
		const page = {
			clients: Array.from({ length: 100 }, () => client),
			next_cursor: "v1:150",
			previous_cursor: "v1:0",
		};
		expect(ListClientsResultSchema.parse(page)).toEqual(page);
		// An answer without the earlier cursor stays valid, for a list without a page size.
		expect(
			ListClientsResultSchema.parse({ clients: [], next_cursor: null }),
		).toEqual({ clients: [], next_cursor: null });
		expect(
			ListClientsResultSchema.safeParse({
				clients: Array.from({ length: 101 }, () => client),
				next_cursor: null,
			}).success,
		).toBe(false);
		for (const limit of [1, 50, 100])
			expect(
				ListClientsRequestSchema.safeParse({ owner_subject: "owner", limit })
					.success,
			).toBe(true);
		for (const limit of [0, 101, 1.5])
			expect(
				ListClientsRequestSchema.safeParse({ owner_subject: "owner", limit })
					.success,
			).toBe(false);
	});

	it("gives one page of completed exports with the two cursors and the totals of all of them", () => {
		const paged = {
			next_run: "2026-12-30T15:00:00.000Z",
			snapshots: [],
			failed: [],
			next_cursor: "v1:100",
			previous_cursor: null,
			completed: {
				count: 120,
				bytes: 4096,
				latest_created_at: "2026-12-30T12:00:00.000Z",
			},
		};
		expect(OwnerApiExportsSchema.parse(paged)).toEqual(paged);
		const none = {
			...paged,
			next_cursor: null,
			completed: { count: 0, bytes: 0, latest_created_at: null },
		};
		expect(OwnerApiExportsSchema.parse(none)).toEqual(none);
		expect(
			OwnerApiExportsSchema.safeParse({
				...paged,
				completed: { count: -1, bytes: 0, latest_created_at: null },
			}).success,
		).toBe(false);
	});

	it("bounds the request and the answer of one export list page", () => {
		expect(ExportListPageRequestSchema.parse({ offset: 0, limit: 50 })).toEqual(
			{ offset: 0, limit: 50 },
		);
		for (const bad of [
			{ offset: -1, limit: 50 },
			{ offset: 0, limit: 0 },
			{ offset: 0, limit: 101 },
			{ offset: 0 },
			{ offset: 0, limit: 50, order: "asc" },
		])
			expect(ExportListPageRequestSchema.safeParse(bad).success).toBe(false);
		const run = {
			epoch: EPOCH,
			created_at: "2026-12-30T12:00:00.000Z",
			state: "complete",
			started_at: "2026-12-30T12:00:00.250Z",
			finished_at: "2026-12-30T12:00:40.000Z",
			size: 12,
			files: 3,
			progress: null,
			failure: null,
		};
		const page = {
			runs: [run],
			total: 1,
			count: 1,
			bytes: 12,
			retained_count: 1,
			retained_bytes: 12,
			latest_created_at: "2026-12-30T12:00:00.000Z",
			last_terminal: {
				epoch: EPOCH,
				created_at: "2026-12-30T12:00:00.000Z",
				status: "complete",
				size: 12,
				failure: null,
			},
			last_terminal_ended_at: "2026-12-30T12:00:40.000Z",
			oldest_started_at: "2026-12-30T12:00:00.250Z",
			vault_created_at: "2026-12-01T00:00:00.000Z",
			failed_attempt_at: null,
		};
		expect(ExportListPageSchema.parse(page)).toEqual(page);
		// A failed run is in the runs only. The page holds no second, unbounded list of them.
		expect(
			ExportListPageSchema.safeParse({ ...page, failed: [] }).success,
		).toBe(false);
		expect(
			ExportListPageSchema.safeParse({
				...page,
				runs: Array.from({ length: 101 }, () => run),
			}).success,
		).toBe(false);
		expect(
			ExportListPageSchema.safeParse({ ...page, retained_count: -1 }).success,
		).toBe(false);
	});

	it("accepts a run only with the members of its state", () => {
		const complete = {
			epoch: EPOCH,
			created_at: "2026-12-30T12:00:00.000Z",
			state: "complete",
			started_at: "2026-12-30T12:00:00.250Z",
			finished_at: "2026-12-30T12:00:40.000Z",
			size: 12,
			files: 3,
			progress: null,
			failure: null,
		};
		const progress = {
			files_done: 1,
			files_total: 3,
			bytes_done: 4,
			bytes_total: 12,
		};
		const running = {
			...complete,
			state: "in_progress",
			finished_at: null,
			size: null,
			progress,
		};
		const failed = {
			...complete,
			state: "failed",
			size: null,
			files: null,
			failure: { kind: "export_capture_failed" },
		};
		for (const run of [
			complete,
			{ ...complete, state: "removed" },
			running,
			failed,
			{ ...failed, failure: { kind: "export_stalled" } },
		])
			expect(ExportRunSchema.parse(run)).toEqual(run);
		for (const bad of [
			{ ...complete, state: "failed" },
			{ ...complete, state: "paused" },
			{ ...complete, progress },
			{ ...complete, size: null },
			{ ...running, finished_at: complete.finished_at },
			{ ...running, progress: null },
			{ ...failed, failure: null },
			{ ...failed, failure: { kind: "notes/secret.md" } },
			{ ...complete, object_key: "backups/x.zip" },
		])
			expect(ExportRunSchema.safeParse(bad).success).toBe(false);
		// The API run adds the download, and refuses a run without that member.
		expect(
			OwnerApiExportRunSchema.parse({ ...complete, download_url: "/d" }),
		).toEqual({ ...complete, download_url: "/d" });
		expect(OwnerApiExportRunSchema.safeParse(complete).success).toBe(false);
	});

	it("gives the runs, the retained copies and the attention of a list page", () => {
		const body = {
			next_run: "2026-12-30T15:00:00.000Z",
			snapshots: [],
			runs: [],
			failed: [],
			next_cursor: null,
			previous_cursor: null,
			completed: { count: 2, bytes: 24, latest_created_at: null },
			retained: { count: 1, bytes: 12 },
			attention: {
				stale: true,
				stale_after_hours: 4,
				last_failed: {
					created_at: "2026-12-30T06:00:00.000Z",
					failed_at: "2026-12-30T12:00:00.000Z",
					kind: "export_stalled",
				},
			},
		};
		expect(OwnerApiExportsSchema.parse(body)).toEqual(body);
		expect(
			OwnerApiExportsSchema.safeParse({
				...body,
				attention: { ...body.attention, stale: "yes" },
			}).success,
		).toBe(false);
	});

	it("keeps the failure kinds that an older console accepts and adds the exact reason", () => {
		const body = {
			next_run: "2026-12-30T15:00:00.000Z",
			snapshots: [],
			failed: [
				{
					created_at: "2026-12-30T12:00:00.000Z",
					kind: "unknown",
					reason: "export_stalled",
				},
				{
					created_at: "2026-12-30T11:00:00.000Z",
					kind: "export_limit_exceeded",
				},
			],
		};
		expect(OwnerApiExportsSchema.parse(body)).toEqual(body);
		// The member that an older console reads never holds a newer kind.
		for (const kind of ["export_stalled", "export_capture_failed"])
			expect(
				OwnerApiExportsSchema.safeParse({
					...body,
					failed: [{ created_at: "2026-12-30T12:00:00.000Z", kind }],
				}).success,
			).toBe(false);
		const started = {
			epoch: EPOCH,
			created_at: "2026-12-30T12:00:00.000Z",
			status: "failed",
			size: null,
			failure: {
				kind: "export_storage_unavailable",
				reason: "export_capture_failed",
			},
		};
		expect(OwnerApiExportStartedSchema.parse(started)).toEqual(started);
		expect(
			OwnerApiExportStartedSchema.safeParse({
				...started,
				failure: { kind: "export_capture_failed" },
			}).success,
		).toBe(false);
	});

	it("reads a failure kind of a newer service as unknown and keeps the list", () => {
		const run = {
			epoch: EPOCH,
			created_at: "2026-12-30T12:00:00.000Z",
			state: "failed",
			started_at: "2026-12-30T12:00:00.250Z",
			finished_at: "2026-12-30T12:00:40.000Z",
			size: null,
			files: null,
			progress: null,
			failure: { kind: "export_quota_reached" },
			download_url: null,
		};
		const body = {
			next_run: "2026-12-30T15:00:00.000Z",
			snapshots: [],
			runs: [run, { ...run, failure: { kind: "export_stalled" } }],
			failed: [
				{
					created_at: "2026-12-30T12:00:00.000Z",
					kind: "export_quota_reached",
					reason: "export_quota_reached",
				},
			],
			attention: {
				stale: false,
				stale_after_hours: 4,
				last_failed: {
					created_at: "2026-12-30T12:00:00.000Z",
					failed_at: "2026-12-30T12:00:40.000Z",
					kind: "export_quota_reached",
				},
			},
		};
		// The service schema stays exact.
		expect(OwnerApiExportsSchema.safeParse(body).success).toBe(false);
		const read = OwnerApiExportsAnswerSchema.parse(body);
		expect(read.runs?.map((item) => item.failure?.kind)).toEqual([
			"unknown",
			"export_stalled",
		]);
		expect(read.failed).toEqual([
			{
				created_at: "2026-12-30T12:00:00.000Z",
				kind: "unknown",
				reason: "unknown",
			},
		]);
		expect(read.attention?.last_failed?.kind).toBe("unknown");
		// The tolerance covers the kind only. A value that is not text is still refused.
		expect(
			OwnerApiExportsAnswerSchema.safeParse({
				...body,
				failed: [{ created_at: "2026-12-30T12:00:00.000Z", kind: 7 }],
			}).success,
		).toBe(false);
		expect(
			OwnerApiExportStartedAnswerSchema.parse({
				epoch: EPOCH,
				created_at: "2026-12-30T12:00:00.000Z",
				status: "failed",
				size: null,
				failure: { kind: "export_quota_reached" },
			}).failure,
		).toEqual({ kind: "unknown" });
	});

	it("bounds a record selection from 1 through 64 different records", () => {
		const item = { memory_id: MEMORY_ID, ledger_rev: 1 };
		expect(
			OwnerApiRecordSelectionSchema.safeParse({
				scope: "general",
				epoch: EPOCH,
				items: [item],
			}).success,
		).toBe(true);
		expect(
			OwnerApiRecordSelectionSchema.safeParse({
				scope: PROJECT,
				epoch: EPOCH,
				items: [],
			}).success,
		).toBe(false);
		expect(
			OwnerApiRecordSelectionSchema.safeParse({
				scope: "other",
				epoch: EPOCH,
				items: [item],
			}).success,
		).toBe(false);
		expect(OwnerApiRecordsDeletedSchema.parse({ deleted: 2 })).toEqual({
			deleted: 2,
		});
	});

	it("lists record text with the facts of one scope", () => {
		const records = {
			scope: PROJECT,
			label: "github.com/example/repo",
			suspended: false,
			epoch: EPOCH,
			complete: true,
			suppressed: 0,
			records: [
				{
					memory_id: MEMORY_ID,
					ledger_rev: 4,
					kind: "decision",
					condition: "When x",
					learning: "Do y",
					learned_at: 5,
					writer: "Laptop",
				},
			],
		};
		expect(OwnerApiMemoryRecordsSchema.parse(records)).toEqual(records);
	});

	it("lists staged import items and the preview choice", () => {
		const view = {
			project: PROJECT,
			label: "github.com/example/repo",
			epoch: EPOCH,
			more: 0,
			binding: "b".repeat(64),
			items: [
				{
					id: MEMORY_ID,
					kind: "decision",
					condition: "When x",
					learning: "Do y",
					origin: "notes",
					client: "Laptop",
					hint: "project",
					expires_at: 9,
					choice: { destination: "general", effect: "published_general" },
				},
			],
		};
		expect(OwnerApiMemoryImportSchema.parse(view)).toEqual(view);
		expect(
			OwnerApiImportResultSchema.parse({
				counts: {
					published_project: 1,
					published_general: 0,
					duplicate: 0,
					retired: 0,
					discarded: 0,
				},
			}).counts.published_project,
		).toBe(1);
	});
});

describe("export schedule", () => {
	it("has an interval of 3 hours, which divides the UTC day", () => {
		expect(EXPORT_SCHEDULE).toEqual({ intervalHours: 3 });
		expect(24 % EXPORT_SCHEDULE.intervalHours).toBe(0);
	});
});
