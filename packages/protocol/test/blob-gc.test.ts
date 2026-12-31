import {
	BlobGcCleanupSchema,
	BlobGcFailureSchema,
	BlobGcPreviewSchema,
	BlobGcStatusSchema,
	encodeFileFailure,
	FileFailureSchema,
	OwnerApiBlobGcRequestSchema,
	OwnerApiBlobGcSchema,
	StorageUsageSchema,
} from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";

describe("blob garbage collection contracts", () => {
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

	it("accepts the facts of a run and of the last cleanup, and no automatic plan", () => {
		const cleanup = {
			run: { freed_count: 12, freed_bytes: 640 },
			last: {
				finished_at: 1_800_000_000_000,
				freed_count: 24,
				freed_bytes: 1_280,
			},
		};
		expect(BlobGcCleanupSchema.parse(cleanup)).toEqual(cleanup);
		const never = { run: null, last: null };
		expect(BlobGcCleanupSchema.parse(never)).toEqual(never);
		// The service starts no cleanup by itself, so the contract has no automatic plan.
		expect(
			BlobGcCleanupSchema.safeParse({
				...never,
				automatic: { last_started_at: null, next_at: 5 },
			}).success,
		).toBe(false);
		expect(
			BlobGcCleanupSchema.safeParse({
				...never,
				run: { freed_count: -1, freed_bytes: 0 },
			}).success,
		).toBe(false);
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
			cleanup: { run: null, last: null },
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
});
