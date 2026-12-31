/**
 * Contract of the export bodies with a console that the owner still has open from an older
 * release. The schemas below are frozen copies of the schemas of the release before OAB-127.10.
 * Do not change them with the product schemas: they are the older console.
 */
import { parseAnswer } from "@console/api";
import {
	OwnerApiExportStartedSchema,
	OwnerApiExportsSchema,
} from "@vaultwire/protocol";
import { describe, expect, it } from "vitest";
import { z } from "zod";

/** Vault epoch of the synthetic bodies. */
const EPOCH = "e".repeat(32);

/** The failure kinds of the release before OAB-127.10. */
const OldKind = z.enum([
	"export_storage_unavailable",
	"export_limit_exceeded",
	"export_source_unavailable",
]);

/** `GET /exports` as the console of the release before OAB-127.10 reads it. */
const OldExportsSchema = z
	.object({
		next_run: z.iso.datetime(),
		snapshots: z.array(
			z
				.object({
					epoch: z.string(),
					created_at: z.string(),
					size: z.number().int().positive().safe(),
					download_url: z.string().min(1),
				})
				.strict(),
		),
		next_cursor: z.string().nullable().optional(),
		previous_cursor: z.string().nullable().optional(),
		completed: z
			.object({
				count: z.number().int().nonnegative().safe(),
				bytes: z.number().int().nonnegative().safe(),
				latest_created_at: z.iso.datetime().nullable(),
			})
			.strict()
			.optional(),
		failed: z.array(
			z
				.object({
					created_at: z.iso.datetime(),
					kind: z.union([OldKind, z.literal("unknown")]),
				})
				.strict(),
		),
	})
	.strict();

/** `POST /exports` as the console of the release before OAB-127.10 reads it. */
const OldStartedSchema = z
	.object({
		epoch: z.string(),
		created_at: z.string(),
		status: z.enum(["queued", "uploading", "complete", "failed"]),
		size: z.number().int().positive().safe().nullable(),
		failure: z.object({ kind: OldKind }).strict().nullable(),
	})
	.strict();

describe("export bodies for an older console", () => {
	it("gives a list body that the older console reads, with the newer members removed", () => {
		const run = {
			epoch: EPOCH,
			created_at: "2026-12-30T06:00:00.000Z",
			state: "failed" as const,
			started_at: "2026-12-30T06:00:00.000Z",
			finished_at: "2026-12-30T12:00:00.000Z",
			size: null,
			files: null,
			progress: null,
			failure: { kind: "export_stalled" as const },
			download_url: null,
		};
		// The service checks its body with this schema before it sends it.
		const body = OwnerApiExportsSchema.parse({
			next_run: "2026-12-30T13:00:00.000Z",
			snapshots: [],
			runs: [run],
			next_cursor: null,
			previous_cursor: null,
			completed: { count: 0, bytes: 0, latest_created_at: null },
			retained: { count: 0, bytes: 0 },
			attention: {
				stale: true,
				stale_after_hours: 3,
				last_failed: {
					created_at: run.created_at,
					failed_at: run.finished_at,
					kind: "export_stalled",
				},
			},
			failed: [
				{
					created_at: run.created_at,
					kind: "unknown",
					reason: "export_stalled",
				},
			],
		});
		expect(parseAnswer(OldExportsSchema, body)?.data).toEqual({
			next_run: "2026-12-30T13:00:00.000Z",
			snapshots: [],
			next_cursor: null,
			previous_cursor: null,
			completed: { count: 0, bytes: 0, latest_created_at: null },
			failed: [{ created_at: run.created_at, kind: "unknown" }],
		});
	});

	it("refuses a newer kind in the member that the older console reads", () => {
		const body = {
			next_run: "2026-12-30T13:00:00.000Z",
			snapshots: [],
			failed: [
				{ created_at: "2026-12-30T06:00:00.000Z", kind: "export_stalled" },
			],
		};
		// This is why the service keeps the older values there: the older console refuses the body.
		expect(parseAnswer(OldExportsSchema, body)).toBeNull();
		expect(OwnerApiExportsSchema.safeParse(body).success).toBe(false);
	});

	it("gives a start result that the older console reads", () => {
		const body = OwnerApiExportStartedSchema.parse({
			epoch: EPOCH,
			created_at: "2026-12-30T12:00:00.000Z",
			status: "failed",
			size: null,
			failure: {
				kind: "export_storage_unavailable",
				reason: "export_capture_failed",
			},
		});
		expect(parseAnswer(OldStartedSchema, body)?.data.failure).toEqual({
			kind: "export_storage_unavailable",
		});
	});
});
