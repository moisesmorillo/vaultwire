import {
	type AuthorizationContext,
	CapacityAttentionCodeSchema,
	FileCommandSchema,
	formatETag,
	IdempotencyKeySchema,
	type OperationDescriptor,
	TextMutationIntentSchema,
} from "@vaultwire/protocol";
import type { BlobStore } from "@worker/application/blobs";
import { FileOperationDenied } from "@worker/application/files";
import { prepareTextPayload } from "@worker/application/text-payload";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import {
	capacityAttention,
	changeLogicalPayloadBytes,
	EXPORT_CAPTURE_DATABASE_BUDGET_BYTES,
	logicalPayloadBytes,
	PLATFORM_DATABASE_LIMIT_BYTES,
	receiptLogicalPayloadBytes,
	revisionLogicalPayloadBytes,
	SQLITE_CAPACITY_LIMITS,
	SqliteCapacityPolicy,
} from "@worker/infrastructure/sqlite/capacity";
import { vaultSchema } from "@worker/infrastructure/sqlite/schema-model";
import type { TextStoreFixture } from "@worker/test-fixtures/text-files";
import {
	captureTextStoreState,
	seedLiveTextState,
	TEXT_FIXTURE_CONTEXT,
	TEXT_FIXTURE_EPOCH,
	withTextStore,
} from "@worker/test-fixtures/text-files";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it } from "vitest";

/** Reserve, authorize, and commit one valid history command through native SQLite. */
async function commitCommand(
	fixture: TextStoreFixture,
	command: ReturnType<typeof FileCommandSchema.parse>,
) {
	const key = "key" in command ? command.key : undefined;
	const reservation = await fixture.coordinator.beginMutation(
		TEXT_FIXTURE_CONTEXT,
		{
			op: command.op,
			epoch: command.intent.epoch,
			paths: command.intent.paths,
			precondition: command.intent.precondition,
		},
		"rest",
		key,
	);
	if (!reservation.ok)
		throw new Error(`Reservation failed: ${reservation.failure.kind}`);
	const admission = await fixture.admissions.authorize(
		TEXT_FIXTURE_CONTEXT,
		command.intent,
		"rest",
		reservation.lease.admission_id,
	);
	if (!admission.ok)
		throw new Error(`Authorization failed: ${admission.failure.kind}`);
	return fixture.store.commitFileCommand(
		TEXT_FIXTURE_CONTEXT,
		command.intent,
		admission.ticket.id,
		command,
		"rest",
		key,
	);
}

describe("SQLite capacity observations", () => {
	it("uses inclusive storage, live-file, and referenced-blob alert thresholds", () => {
		expect(
			capacityAttention(
				SQLITE_CAPACITY_LIMITS.databaseAlertBytes - 1,
				SQLITE_CAPACITY_LIMITS.liveFileLimit - 1,
				false,
				SQLITE_CAPACITY_LIMITS.blobAlertBytes - 1,
			),
		).toEqual([]);
		expect(
			capacityAttention(
				SQLITE_CAPACITY_LIMITS.databaseAlertBytes,
				SQLITE_CAPACITY_LIMITS.liveFileLimit,
				true,
				SQLITE_CAPACITY_LIMITS.blobAlertBytes,
			),
		).toEqual([
			"storage_high",
			"capacity_exceeded",
			"history_reduced",
			"blob_storage_high",
		]);
		expect(
			capacityAttention(SQLITE_CAPACITY_LIMITS.databaseLimitBytes, 0, false, 0),
		).toEqual(["storage_high", "capacity_exceeded"]);
		// The server sends only the closed code set of the protocol, in its order.
		expect(
			capacityAttention(
				SQLITE_CAPACITY_LIMITS.databaseLimitBytes,
				SQLITE_CAPACITY_LIMITS.liveFileLimit,
				true,
				SQLITE_CAPACITY_LIMITS.blobAlertBytes,
			),
		).toEqual(CapacityAttentionCodeSchema.options);
	});

	it("pins the product limits: 9 GB database, 7 GB alert, 4.5 GB history pressure", () => {
		expect(SQLITE_CAPACITY_LIMITS).toEqual({
			databaseAlertBytes: 7_000_000_000,
			databaseLimitBytes: 9_000_000_000,
			liveFileLimit: 10_000,
			historyPressureLimitBytes: 4_500_000_000,
			blobAlertBytes: 4_000_000_000,
		});
		expect(capacityAttention(6_999_999_999, 0, false, 0)).toEqual([]);
		expect(capacityAttention(7_000_000_000, 0, false, 0)).toEqual([
			"storage_high",
		]);
		expect(capacityAttention(8_999_999_999, 0, false, 0)).toEqual([
			"storage_high",
		]);
		expect(capacityAttention(9_000_000_000, 0, false, 0)).toEqual([
			"storage_high",
			"capacity_exceeded",
		]);
	});

	it("keeps the database limit below the 10 GB platform limit with room for service work", () => {
		const platformLimitBytes = 10_000_000_000;
		expect(SQLITE_CAPACITY_LIMITS.databaseLimitBytes).toBeLessThanOrEqual(
			platformLimitBytes - 1_000_000_000,
		);
		expect(SQLITE_CAPACITY_LIMITS.databaseAlertBytes).toBeLessThan(
			SQLITE_CAPACITY_LIMITS.databaseLimitBytes,
		);
		expect(SQLITE_CAPACITY_LIMITS.historyPressureLimitBytes).toBe(
			SQLITE_CAPACITY_LIMITS.databaseLimitBytes / 2,
		);
	});

	it("keeps the export capture budget between the database limit and the platform limit", () => {
		expect(PLATFORM_DATABASE_LIMIT_BYTES).toBe(10_000_000_000);
		expect(EXPORT_CAPTURE_DATABASE_BUDGET_BYTES).toBe(9_500_000_000);
		expect(EXPORT_CAPTURE_DATABASE_BUDGET_BYTES).toBeGreaterThan(
			SQLITE_CAPACITY_LIMITS.databaseLimitBytes,
		);
		// The deletes, read tickets and transfer grants above the limit keep 0.5 GB.
		expect(
			PLATFORM_DATABASE_LIMIT_BYTES - EXPORT_CAPTURE_DATABASE_BUDGET_BYTES,
		).toBeGreaterThanOrEqual(500_000_000);
	});

	it("raises the alert and the refusal code at the exact values of an injected small policy", () => {
		const limits = {
			databaseAlertBytes: 70,
			databaseLimitBytes: 90,
			liveFileLimit: 3,
			historyPressureLimitBytes: 45,
			blobAlertBytes: 40,
		};
		expect(capacityAttention(69, 2, false, 39, limits)).toEqual([]);
		expect(capacityAttention(70, 2, false, 39, limits)).toEqual([
			"storage_high",
		]);
		expect(capacityAttention(89, 2, false, 39, limits)).toEqual([
			"storage_high",
		]);
		expect(capacityAttention(90, 2, false, 39, limits)).toEqual([
			"storage_high",
			"capacity_exceeded",
		]);
		expect(capacityAttention(0, 3, false, 40, limits)).toEqual([
			"capacity_exceeded",
			"blob_storage_high",
		]);
	});

	it("refuses publication at the exact injected database limit and keeps deletes", () => {
		const limits = {
			databaseAlertBytes: 70,
			databaseLimitBytes: 90,
			liveFileLimit: 3,
			historyPressureLimitBytes: 45,
			blobAlertBytes: 40,
		};
		const put: OperationDescriptor = {
			op: "put",
			epoch: TEXT_FIXTURE_EPOCH,
			paths: ["notes/a.md"],
			precondition: { kind: "absent" },
		};
		const deletion: OperationDescriptor = { ...put, op: "delete" };
		/** Build the injected policy over a storage double that reports one exact database size. */
		const policyAt = (databaseSize: number) =>
			new SqliteCapacityPolicy(
				{ sql: { databaseSize } } as unknown as DurableObjectStorage,
				limits,
			);
		const tx = undefined as unknown as VaultTransaction;
		expect(policyAt(89).hasMemoryRoom()).toBe(true);
		expect(policyAt(90).hasMemoryRoom()).toBe(false);
		expect(policyAt(90).keepsMemoryRows()).toBe(true);
		expect(policyAt(91).keepsMemoryRows()).toBe(false);
		expect(() => policyAt(90).assertPublishedSize(tx, put)).not.toThrow();
		expect(() => policyAt(91).assertPublishedSize(tx, put)).toThrow(
			FileOperationDenied,
		);
		expect(() => policyAt(91).assertPublishedSize(tx, deletion)).not.toThrow();
	});

	it("admits a publication one byte below the database limit and refuses it at the exact limit", async () => {
		await withTextStore(async ({ storage }) => {
			const limits = {
				databaseAlertBytes: 70,
				databaseLimitBytes: 90,
				liveFileLimit: 3,
				historyPressureLimitBytes: 45,
				blobAlertBytes: 40,
			};
			const put: OperationDescriptor = {
				op: "put",
				epoch: TEXT_FIXTURE_EPOCH,
				paths: ["notes/a.md"],
				precondition: { kind: "absent" },
			};
			const db = drizzle(storage, { schema: vaultSchema });
			/** Run the admission check at one exact database size with the real file count. */
			const admit = (databaseSize: number, op: "put" | "delete" = "put") =>
				db.transaction((tx) =>
					new SqliteCapacityPolicy(
						{ sql: { databaseSize } } as unknown as DurableObjectStorage,
						limits,
					).assertCanPublish(tx, { ...put, op }),
				);
			expect(() => admit(89)).not.toThrow();
			expect(() => admit(90)).toThrow(FileOperationDenied);
			expect(() => admit(91)).toThrow(FileOperationDenied);
			expect(() => admit(90, "delete")).not.toThrow();
			expect(() => admit(10_000_000_000, "delete")).not.toThrow();
		});
	});

	it("counts deterministic UTF-8 JSON payload bytes and null values", () => {
		const payload = ["café🙂\u0000", null, `blobs/${"a".repeat(64)}`];
		expect(logicalPayloadBytes(payload)).toBe(
			new TextEncoder().encode(JSON.stringify(payload)).byteLength,
		);
	});

	it("counts restore revision, change, and receipt rows in their categories", async () => {
		await withTextStore(async (fixture) => {
			const path = "notes/source.md";
			await seedLiveTextState(fixture.storage, { path, content: "source" });
			const body = { source_rev: 1, as_conflict_copy: true };
			const encodedBody = JSON.stringify(body);
			const payload = await prepareTextPayload(
				new TextEncoder().encode(encodedBody),
			);
			const command = FileCommandSchema.parse({
				op: "restore",
				intent: {
					op: "restore",
					epoch: TEXT_FIXTURE_EPOCH,
					paths: [path],
					precondition: {
						kind: "match",
						etag: formatETag(TEXT_FIXTURE_EPOCH, 1),
					},
					payload_hash: payload.payload_hash,
					size: payload.size,
				},
				body,
				key: IdempotencyKeySchema.parse("capacity-restore-count-01"),
			});
			const result = await commitCommand(fixture, command);
			expect(result, JSON.stringify(result)).toMatchObject({
				ok: true,
				response: { status: 200 },
			});
			const revision = fixture.storage.sql
				.exec<{
					path: string;
					rev: number;
					hash: string;
					size: number;
					kind: string;
					content: string | null;
					blob_hash: string | null;
					deleted: number;
					origin: string;
					at: number;
				}>("SELECT * FROM revisions WHERE path = ? AND rev = 2", path)
				.toArray()[0];
			const change = fixture.storage.sql
				.exec<{
					seq: number;
					op: string;
					path: string;
					rev: number;
					hash: string;
					from_path: string | null;
					from_rev: number | null;
					origin: string;
					at: number;
				}>("SELECT * FROM changes WHERE seq = 2")
				.toArray()[0];
			const receipt = fixture.storage.sql
				.exec<{
					client_id: string;
					key: string;
					fingerprint: string;
					status: number;
					body: string;
					at: number;
				}>("SELECT * FROM receipts WHERE key = ?", command.key)
				.toArray()[0];
			expect(revision).toBeDefined();
			expect(change).toBeDefined();
			expect(receipt).toBeDefined();
			const revisionBytes = revisionLogicalPayloadBytes({
				path: revision?.path ?? "",
				rev: revision?.rev ?? 0,
				hash: revision?.hash ?? "",
				size: revision?.size ?? 0,
				kind: revision?.kind ?? "",
				content: revision?.content ?? null,
				blobHash: revision?.blob_hash ?? null,
				deleted: revision?.deleted ?? 0,
				origin: revision?.origin ?? "",
				at: revision?.at ?? 0,
			});
			const changeBytes = changeLogicalPayloadBytes({
				seq: change?.seq ?? 0,
				op: change?.op ?? "",
				path: change?.path ?? "",
				rev: change?.rev ?? 0,
				hash: change?.hash ?? "",
				fromPath: change?.from_path ?? null,
				fromRev: change?.from_rev ?? null,
				origin: change?.origin ?? "",
				at: change?.at ?? 0,
			});
			const receiptBytes = receiptLogicalPayloadBytes({
				clientId: receipt?.client_id ?? "",
				key: receipt?.key ?? "",
				fingerprint: receipt?.fingerprint ?? "",
				status: receipt?.status ?? 0,
				body: receipt?.body ?? "",
				at: receipt?.at ?? 0,
			});
			const counters = Object.fromEntries(
				fixture.storage.sql
					.exec<{ key: string; value: string }>(
						"SELECT key, value FROM meta WHERE key LIKE 'history_%_bytes' ORDER BY key",
					)
					.toArray()
					.map(({ key, value }) => [key, Number(value)]),
			);
			expect(counters).toEqual({
				history_changes_bytes: changeBytes,
				history_pressure_bytes: revisionBytes + changeBytes + receiptBytes,
				history_receipts_bytes: receiptBytes,
				history_revisions_bytes: revisionBytes,
			});
		});
	});

	it.each([
		[
			"live-file cap",
			{
				databaseAlertBytes: 2_000_000_000,
				databaseLimitBytes: 2_100_000_000,
				liveFileLimit: 1,
				historyPressureLimitBytes: 1_000_000_000,
				blobAlertBytes: 4_000_000_000,
			},
		],
		[
			"database cap only",
			{
				databaseAlertBytes: 1,
				databaseLimitBytes: 1,
				liveFileLimit: 2,
				historyPressureLimitBytes: 1,
				blobAlertBytes: 1,
			},
		],
	] as const)(
		"returns stale-precondition refusal before the %s without consuming admission state",
		async (_capacity, limits) => {
			await withTextStore(
				async (fixture) => {
					const path = "notes/source.md";
					await seedLiveTextState(fixture.storage, {
						path,
						content: "revision two",
						revision: 2,
					});
					const liveCount = fixture.storage.sql
						.exec<{ count: number }>(
							"SELECT count(*) AS count FROM files WHERE deleted = 0",
						)
						.toArray()[0]?.count;
					if (_capacity === "live-file cap") {
						expect(liveCount).toBe(limits.liveFileLimit);
						expect(fixture.storage.sql.databaseSize).toBeLessThan(
							limits.databaseLimitBytes,
						);
					} else {
						expect(liveCount).toBeLessThan(limits.liveFileLimit);
						expect(fixture.storage.sql.databaseSize).toBeGreaterThanOrEqual(
							limits.databaseLimitBytes,
						);
					}
					const context: AuthorizationContext = {
						...TEXT_FIXTURE_CONTEXT,
						scopes: ["vault:write"],
					};
					const payload = await prepareTextPayload(
						new TextEncoder().encode("x"),
					);
					const intent = TextMutationIntentSchema.parse({
						op: "put",
						epoch: TEXT_FIXTURE_EPOCH,
						paths: [path],
						precondition: {
							kind: "match",
							etag: formatETag(TEXT_FIXTURE_EPOCH, 1),
						},
						payload_hash: payload.payload_hash,
						size: payload.size,
					});
					const lease = await fixture.coordinator.beginMutation(
						context,
						{
							op: "put",
							epoch: TEXT_FIXTURE_EPOCH,
							paths: [path],
							precondition: intent.precondition,
						},
						"rest",
					);
					expect(lease.ok).toBe(true);
					if (!lease.ok) return;
					const admission = await fixture.admissions.authorize(
						context,
						intent,
						"rest",
						lease.lease.admission_id,
					);
					expect(admission.ok).toBe(true);
					if (!admission.ok) return;
					const before = captureTextStoreState(fixture.storage);
					const result = await fixture.store.commitText(
						context,
						intent,
						admission.ticket.id,
						payload.content,
						"rest",
					);
					expect(result).toMatchObject({
						ok: false,
						failure: {
							kind: "precondition_failed",
							etag: formatETag(TEXT_FIXTURE_EPOCH, 2),
						},
					});
					if (!result.ok) expect("content" in result.failure).toBe(false);
					else throw new Error("Expected stale precondition refusal");
					const after = captureTextStoreState(fixture.storage);
					expect(after.files).toEqual(before.files);
					expect(after.revisions).toEqual(before.revisions);
					expect(after.changes).toEqual(before.changes);
					expect(after.receipts).toEqual(before.receipts);
					expect(after.blobRefs).toEqual(before.blobRefs);
					expect(after.meta).toEqual(before.meta);
					expect(after.admissions).toEqual(before.admissions);
					expect(after.claims).toEqual(before.claims);
				},
				undefined,
				undefined,
				limits,
			);
		},
	);

	it("replays a matching receipt at live-file capacity without changing publication state", async () => {
		await withTextStore(
			async (fixture) => {
				const context = TEXT_FIXTURE_CONTEXT;
				const path = "notes/receipt.md";
				const key = IdempotencyKeySchema.parse("capacity-receipt-replay-01");
				const payload = await prepareTextPayload(
					new TextEncoder().encode("saved"),
				);
				const intent = TextMutationIntentSchema.parse({
					op: "put",
					epoch: TEXT_FIXTURE_EPOCH,
					paths: [path],
					precondition: { kind: "absent" },
					payload_hash: payload.payload_hash,
					size: payload.size,
				});
				const lease = await fixture.coordinator.beginMutation(
					context,
					{
						op: "put",
						epoch: TEXT_FIXTURE_EPOCH,
						paths: [path],
						precondition: intent.precondition,
					},
					"rest",
					key,
				);
				if (!lease.ok) throw new Error(lease.failure.kind);
				const admission = await fixture.admissions.authorize(
					context,
					intent,
					"rest",
					lease.lease.admission_id,
				);
				if (!admission.ok) throw new Error(admission.failure.kind);
				const first = await fixture.store.commitText(
					context,
					intent,
					admission.ticket.id,
					payload.content,
					"rest",
					key,
				);
				expect(first.ok).toBe(true);
				const beforeReplay = captureTextStoreState(fixture.storage);
				const replay = await fixture.store.commitText(
					context,
					intent,
					admission.ticket.id,
					payload.content,
					"rest",
					key,
				);
				expect(replay).toEqual({ ...first, replayed: true });
				expect(captureTextStoreState(fixture.storage)).toEqual(beforeReplay);
			},
			undefined,
			undefined,
			{
				databaseAlertBytes: 2_000_000_000,
				databaseLimitBytes: 2_100_000_000,
				liveFileLimit: 1,
				historyPressureLimitBytes: 1_000_000_000,
				blobAlertBytes: 4_000_000_000,
			},
		);
	});

	it.each([
		["occupied create path", "notes/source.md", "precondition_failed"],
		["case-fold path collision", "Notes/Source.md", "path_collision"],
	] as const)(
		"returns %s before live-file capacity without consuming admission state",
		async (_case, path, failure) => {
			await withTextStore(
				async (fixture) => {
					await seedLiveTextState(fixture.storage, {
						path: "notes/source.md",
						content: "current",
					});
					const context: AuthorizationContext = {
						...TEXT_FIXTURE_CONTEXT,
						scopes: ["vault:write"],
					};
					const payload = await prepareTextPayload(
						new TextEncoder().encode("new"),
					);
					const intent = TextMutationIntentSchema.parse({
						op: "put",
						epoch: TEXT_FIXTURE_EPOCH,
						paths: [path],
						precondition: { kind: "absent" },
						payload_hash: payload.payload_hash,
						size: payload.size,
					});
					const lease = await fixture.coordinator.beginMutation(
						context,
						{
							op: "put",
							epoch: TEXT_FIXTURE_EPOCH,
							paths: [path],
							precondition: intent.precondition,
						},
						"rest",
					);
					if (!lease.ok) throw new Error(lease.failure.kind);
					const admission = await fixture.admissions.authorize(
						context,
						intent,
						"rest",
						lease.lease.admission_id,
					);
					if (!admission.ok) throw new Error(admission.failure.kind);
					const before = captureTextStoreState(fixture.storage);
					const result = await fixture.store.commitText(
						context,
						intent,
						admission.ticket.id,
						payload.content,
						"rest",
					);
					expect(result).toMatchObject({
						ok: false,
						failure:
							failure === "path_collision"
								? { kind: failure, existing_path: "notes/source.md" }
								: { kind: failure },
					});
					const after = captureTextStoreState(fixture.storage);
					expect(after.files).toEqual(before.files);
					expect(after.revisions).toEqual(before.revisions);
					expect(after.changes).toEqual(before.changes);
					expect(after.receipts).toEqual(before.receipts);
					expect(after.blobRefs).toEqual(before.blobRefs);
					expect(after.meta).toEqual(before.meta);
					expect(after.admissions).toEqual(before.admissions);
					expect(after.claims).toEqual(before.claims);
				},
				undefined,
				undefined,
				{
					databaseAlertBytes: 2_000_000_000,
					databaseLimitBytes: 2_100_000_000,
					liveFileLimit: 1,
					historyPressureLimitBytes: 1_000_000_000,
					blobAlertBytes: 4_000_000_000,
				},
			);
		},
	);

	it("refuses blob, append, rename, and restore publication at the live-file cap", async () => {
		const capacityLimits = {
			databaseAlertBytes: 1_500_000_000,
			databaseLimitBytes: 2_000_000_000,
			liveFileLimit: 1,
			historyPressureLimitBytes: 1_000_000_000,
			blobAlertBytes: 4_000_000_000,
		};
		const blobHash = "a".repeat(64);
		const blobStore: BlobStore = {
			head: async () => ({ hash: blobHash, size: 1_000_001 }),
			putVerified: async () => {
				throw new Error("Upload is outside this capacity test");
			},
		};
		await withTextStore(
			async (fixture) => {
				const path = "notes/source.md";
				await seedLiveTextState(fixture.storage, { path, content: "source" });
				const before = captureTextStoreState(fixture.storage);
				const blobIntent = TextMutationIntentSchema.parse({
					op: "put",
					epoch: TEXT_FIXTURE_EPOCH,
					paths: ["attachments/data.bin"],
					precondition: { kind: "absent" },
					payload_hash: blobHash,
					size: 1_000_001,
				});
				const blobLease = await fixture.store.beginMutation(
					TEXT_FIXTURE_CONTEXT,
					{
						op: "put",
						epoch: TEXT_FIXTURE_EPOCH,
						paths: blobIntent.paths,
						precondition: blobIntent.precondition,
					},
					"rest",
				);
				if (!blobLease.ok)
					throw new Error(`Blob reservation failed: ${blobLease.failure.kind}`);
				const blobAdmission = await fixture.admissions.authorize(
					TEXT_FIXTURE_CONTEXT,
					blobIntent,
					"rest",
					blobLease.lease.admission_id,
				);
				if (!blobAdmission.ok)
					throw new Error(
						`Blob authorization failed: ${blobAdmission.failure.kind}`,
					);
				expect(
					await fixture.store.commitBlob(
						TEXT_FIXTURE_CONTEXT,
						blobIntent,
						blobAdmission.ticket.id,
						"rest",
					),
				).toEqual({ ok: false, failure: { kind: "capacity_exceeded" } });

				const append = await prepareTextPayload(
					new TextEncoder().encode("more"),
				);
				const appendCommand = FileCommandSchema.parse({
					op: "append",
					intent: {
						op: "append",
						epoch: TEXT_FIXTURE_EPOCH,
						paths: [path],
						precondition: { kind: "none" },
						payload_hash: append.payload_hash,
						size: append.size,
					},
					content: append.content,
					key: IdempotencyKeySchema.parse("capacity-append-0001"),
				});
				expect(await commitCommand(fixture, appendCommand)).toEqual({
					ok: false,
					failure: { kind: "capacity_exceeded" },
				});

				const renameBody = { to: "notes/renamed.md" };
				const renameBytes = JSON.stringify(renameBody);
				const renamePayload = await prepareTextPayload(
					new TextEncoder().encode(renameBytes),
				);
				const renameCommand = FileCommandSchema.parse({
					op: "rename",
					intent: {
						op: "rename",
						epoch: TEXT_FIXTURE_EPOCH,
						paths: [path, renameBody.to],
						precondition: {
							kind: "match",
							etag: formatETag(TEXT_FIXTURE_EPOCH, 1),
						},
						payload_hash: renamePayload.payload_hash,
						size: renamePayload.size,
					},
					body: renameBody,
					key: IdempotencyKeySchema.parse("capacity-rename-0001"),
				});
				expect(await commitCommand(fixture, renameCommand)).toEqual({
					ok: false,
					failure: { kind: "capacity_exceeded" },
				});

				const restoreBody = { source_rev: 1, as_conflict_copy: false };
				const restoreBytes = JSON.stringify(restoreBody);
				const restorePayload = await prepareTextPayload(
					new TextEncoder().encode(restoreBytes),
				);
				const restoreCommand = FileCommandSchema.parse({
					op: "restore",
					intent: {
						op: "restore",
						epoch: TEXT_FIXTURE_EPOCH,
						paths: [path],
						precondition: {
							kind: "match",
							etag: formatETag(TEXT_FIXTURE_EPOCH, 1),
						},
						payload_hash: restorePayload.payload_hash,
						size: restorePayload.size,
					},
					body: restoreBody,
					key: IdempotencyKeySchema.parse("capacity-restore-0001"),
				});
				expect(await commitCommand(fixture, restoreCommand)).toEqual({
					ok: false,
					failure: { kind: "capacity_exceeded" },
				});

				const after = captureTextStoreState(fixture.storage);
				expect(after.files).toEqual(before.files);
				expect(after.revisions).toEqual(before.revisions);
				expect(after.changes).toEqual(before.changes);
				expect(after.fts).toEqual(before.fts);
				expect(after.meta).toEqual(before.meta);
				expect(after.receipts).toEqual(before.receipts);
			},
			undefined,
			blobStore,
			capacityLimits,
		);
	});
});
