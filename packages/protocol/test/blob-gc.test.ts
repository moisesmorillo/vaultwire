import {
	BLOB_GC_LIMITS,
	BlobGcCleanupSchema,
	BlobGcCleanupTotalsSchema,
	BlobGcFailureSchema,
	BlobGcPreviewSchema,
	BlobGcReportConfirmationSchema,
	BlobGcStatusSchema,
	blobGcReportCeiling,
	encodeFileFailure,
	FileFailureSchema,
	OwnerApiBlobGcRequestSchema,
	OwnerApiBlobGcSchema,
	OwnerApiErrorCodeSchema,
	StorageUsageSchema,
} from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";

describe("blob garbage collection contracts", () => {
	it("gives the most files that a night can select under a confirmed report", () => {
		expect(BLOB_GC_LIMITS).toMatchObject({
			reportMarginFloor: 25,
			reportMarginDivisor: 10,
			reportNightFloor: 50,
		});
		// A small report does not make a small ceiling for all time.
		expect(blobGcReportCeiling(0)).toBe(50);
		expect(blobGcReportCeiling(2)).toBe(50);
		expect(blobGcReportCeiling(25)).toBe(50);
		expect(blobGcReportCeiling(26)).toBe(51);
		// One tenth of a large report is more than 25 files.
		expect(blobGcReportCeiling(250)).toBe(275);
		expect(blobGcReportCeiling(1_240)).toBe(1_364);
		// The conflict of a stale confirmation has a stable code.
		expect(OwnerApiErrorCodeSchema.parse("blob_gc_report_changed")).toBe(
			"blob_gc_report_changed",
		);
	});

	it("accepts bounded preview and durable status values", () => {
		expect(BlobGcPreviewSchema.parse({ count: 2, bytes: 12 })).toEqual({
			count: 2,
			bytes: 12,
		});
		expect(
			BlobGcStatusSchema.parse({
				phase: "deleting",
				marked_count: 1,
				marked_bytes: 8,
				delete_state: "unknown",
				failure: "blob_gc_unavailable",
			}),
		).toMatchObject({
			phase: "deleting",
			marked_count: 1,
			delete_state: "unknown",
		});
	});

	it("exposes marked-publication refusal as a typed retryable file failure", () => {
		const failure = {
			kind: "blob_gc_in_progress",
			retry_after_seconds: 1,
		} as const;
		expect(BlobGcFailureSchema.parse(failure)).toEqual(failure);
		expect(FileFailureSchema.parse(failure)).toEqual(failure);
		expect(encodeFileFailure(failure)).toMatchObject({
			status: 503,
			body: { error: "blob_gc_in_progress" },
			headers: { "Retry-After": "1" },
		});
		expect(
			FileFailureSchema.safeParse({ ...failure, retry_after_seconds: 0 })
				.success,
		).toBe(false);
	});

	it("accepts the facts of a run, of the last cleanup, of the plan and of the retries", () => {
		const cleanup = {
			run: { freed_count: 12, freed_bytes: 640 },
			last: {
				finished_at: 1_800_000_000_000,
				freed_count: 24,
				freed_bytes: 1_280,
			},
			automatic: {
				enabled: true,
				confirmed: true,
				next_at: 1_800_086_400_000,
			},
			retry: { failures: 3, next_at: 1_800_000_240_000 },
			stopped: { continue_at: 1_800_003_600_000 },
			report: { at: 1_800_000_000_000, count: 4, bytes: 90, listed: 300 },
			refusal: {
				kind: "too_many",
				at: 1_800_000_000_000,
				count: 300,
				listed: 300,
			},
			held: [],
			held_count: 2,
			held_all_until: null,
			report_state: "none",
		};
		expect(BlobGcCleanupSchema.parse(cleanup)).toEqual(cleanup);
		const never = {
			run: null,
			last: null,
			automatic: { enabled: false, confirmed: false, next_at: null },
			retry: null,
			stopped: null,
			report: null,
			refusal: null,
			held: [],
			held_count: 0,
			held_all_until: null,
			report_state: "none",
		};
		expect(BlobGcCleanupSchema.parse(never)).toEqual(never);
		// The held contents have a hash and a release time. The count can be unknown.
		const held = [{ hash: "a".repeat(64), release_at: 1_800_000_000_000 }];
		expect(
			BlobGcCleanupSchema.parse({ ...never, held, held_count: null }),
		).toMatchObject({ held, held_count: null });
		for (const bad of [
			[{ hash: "A".repeat(64), release_at: 1 }],
			[{ hash: "a".repeat(64) }],
			Array.from({ length: 201 }, () => held[0]),
		])
			expect(
				BlobGcCleanupSchema.safeParse({ ...never, held: bad }).success,
			).toBe(false);
		// The block of all contents has an end time.
		expect(
			BlobGcCleanupSchema.parse({ ...never, held_all_until: 1_800_000_000_000 })
				.held_all_until,
		).toBe(1_800_000_000_000);
		expect(
			BlobGcCleanupSchema.safeParse({ ...never, held_all_until: -1 }).success,
		).toBe(false);
		// The confirmation of the report is a required fact.
		for (const state of ["none", "refused", "waiting", "confirmed"])
			expect(
				BlobGcCleanupSchema.parse({ ...never, report_state: state })
					.report_state,
			).toBe(state);
		const { report_state: _removed, ...without } = never;
		expect(BlobGcCleanupSchema.safeParse(without).success).toBe(false);
		expect(
			BlobGcCleanupSchema.safeParse({ ...never, report_state: "yes" }).success,
		).toBe(false);
		// A refusal has one of the five kinds that the service gives.
		for (const kind of [
			"too_many",
			"few_files",
			"database_restored",
			"guard_invalid",
			"holds_full",
		])
			expect(
				BlobGcCleanupSchema.safeParse({
					...never,
					refusal: { kind, at: 1, count: 2, listed: 3 },
				}).success,
			).toBe(true);
		expect(
			BlobGcCleanupSchema.safeParse({
				...never,
				refusal: { kind: "other", at: 1, count: 2, listed: 3 },
			}).success,
		).toBe(false);
		// A retry at the limit and a stop of unknown age have no time.
		expect(
			BlobGcCleanupSchema.safeParse({
				...never,
				retry: { failures: 8, next_at: null },
				stopped: { continue_at: null },
			}).success,
		).toBe(true);
		expect(
			BlobGcCleanupSchema.safeParse({
				...never,
				retry: { failures: 0, next_at: null },
			}).success,
		).toBe(false);
		expect(
			BlobGcCleanupSchema.safeParse({ run: null, last: null }).success,
		).toBe(false);
		expect(BlobGcCleanupTotalsSchema.parse({ run: null, last: null })).toEqual({
			run: null,
			last: null,
		});
	});

	it("accepts storage use with the limits that the server reports", () => {
		const usage = {
			database: { bytes: 1_000, limit_bytes: 2_000 },
			attachments: { bytes: null, warning_bytes: 4_000 },
			backups: { count: 3, bytes: 900 },
			measured_at: 1_800_000_000_000,
		};
		expect(StorageUsageSchema.parse(usage)).toEqual(usage);
		// The service does not measure on each read, so it always says when it measured.
		const { measured_at: _measured, ...untimed } = usage;
		expect(StorageUsageSchema.safeParse(untimed).success).toBe(false);
		expect(
			StorageUsageSchema.parse({ ...usage, backups: null }).backups,
		).toBeNull();
		// A limit of zero gives no bar, so the contract refuses it.
		expect(
			StorageUsageSchema.safeParse({
				...usage,
				database: { bytes: 1, limit_bytes: 0 },
			}).success,
		).toBe(false);
	});

	it("lets a cleanup request ask for a continuation only, and refuses another member", () => {
		expect(OwnerApiBlobGcRequestSchema.parse({})).toEqual({});
		expect(OwnerApiBlobGcRequestSchema.parse({ continue: true })).toEqual({
			continue: true,
		});
		expect(
			OwnerApiBlobGcRequestSchema.safeParse({ continue: false }).success,
		).toBe(false);
		expect(OwnerApiBlobGcRequestSchema.safeParse({ force: true }).success).toBe(
			false,
		);
	});

	it("keeps the cleanup facts and the storage use optional in the owner body", () => {
		const body = {
			preview: { count: 0, bytes: 0 },
			status: {
				phase: "idle" as const,
				marked_count: 0,
				marked_bytes: 0,
				delete_state: "idle" as const,
				failure: null,
			},
		};
		expect(OwnerApiBlobGcSchema.parse(body)).toEqual(body);
		const full = {
			...body,
			cleanup: {
				run: null,
				last: null,
				automatic: { enabled: false, confirmed: false, next_at: null },
				retry: null,
				stopped: null,
				report: null,
				refusal: null,
				held: [],
				held_count: 0,
				held_all_until: null,
				report_state: "none",
			},
			usage: {
				database: { bytes: 1, limit_bytes: 2 },
				attachments: { bytes: 3, warning_bytes: 4 },
				backups: null,
				measured_at: 7,
			},
		};
		expect(OwnerApiBlobGcSchema.parse(full)).toEqual(full);
		expect(OwnerApiBlobGcSchema.safeParse({ ...full, more: 1 }).success).toBe(
			false,
		);
	});

	it("lets the owner body have no preview when the service could not list the files", () => {
		const body = {
			preview: null,
			status: {
				phase: "deleting" as const,
				marked_count: 3,
				marked_bytes: 9,
				delete_state: "unknown" as const,
				failure: "blob_gc_unavailable" as const,
			},
		};
		expect(OwnerApiBlobGcSchema.parse(body)).toEqual(body);
	});

	it("lets a cleanup request carry the numbers that the owner confirmed, or accept the database, and only one of them", () => {
		expect(
			OwnerApiBlobGcRequestSchema.parse({ confirm: { count: 3, bytes: 9 } }),
		).toEqual({ confirm: { count: 3, bytes: 9 } });
		expect(
			OwnerApiBlobGcRequestSchema.parse({ accept_database: true }),
		).toEqual({ accept_database: true });
		const report = { at: 1_800_000_000_000, count: 3, bytes: 9 };
		expect(
			OwnerApiBlobGcRequestSchema.parse({ confirm_report: report }),
		).toEqual({ confirm_report: report });
		expect(BlobGcReportConfirmationSchema.parse(report)).toEqual(report);
		for (const body of [
			{ confirm_report: { count: 3, bytes: 9 } },
			{ confirm_report: { ...report, listed: 5 } },
			{ confirm_report: { ...report, at: -1 } },
			{ confirm_report: report, continue: true },
			{ confirm: { count: 3 } },
			{ confirm: { count: -1, bytes: 9 } },
			{ accept_database: false },
			{ continue: true, confirm: { count: 3, bytes: 9 } },
			{ continue: true, accept_database: true },
			{ accept_database: true, confirm: { count: 3, bytes: 9 } },
		])
			expect(OwnerApiBlobGcRequestSchema.safeParse(body).success).toBe(false);
	});
});
