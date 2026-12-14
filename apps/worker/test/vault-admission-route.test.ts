import { env, runInDurableObject } from "cloudflare:test";
import type {
	AdmissionRoute,
	OperationDescriptor,
	OperationIntent,
} from "@vaultwire/protocol";
import {
	EMPTY_PAYLOAD_HASH,
	formatETag,
	IdempotencyKeySchema,
	RenameReservationSchema,
	TextMutationIntentSchema,
} from "@vaultwire/protocol";
import {
	AdmissionDenied,
	prepareOperation,
} from "@worker/application/admission";
import { prepareRenameSourceReservation } from "@worker/application/history";
import { prepareTextPayload } from "@worker/application/text-payload";
import { SqliteAdmissionAuthority } from "@worker/infrastructure/sqlite/admission";
import { SqliteMutationCoordinator } from "@worker/infrastructure/sqlite/mutations";
import { initializeVaultStorage } from "@worker/infrastructure/sqlite/schema";
import { vaultSchema } from "@worker/infrastructure/sqlite/schema-model";
import { SqliteTextStore } from "@worker/infrastructure/sqlite/text-files";
import {
	clearTestVault,
	dropAdmissionRoute,
	dropTransferGrantGuideRecords,
} from "@worker/test-fixtures/admission";
import { dropRecallTables } from "@worker/test-fixtures/memory-schema";
import {
	seedLiveTextState,
	TEXT_FIXTURE_CONTEXT,
	TEXT_FIXTURE_EPOCH,
	testMemoryProjection,
} from "@worker/test-fixtures/text-files";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it } from "vitest";

/** Clock value of every fresh fixture, in Unix milliseconds. */
const START = 10_000;
/** Admission lifetime in milliseconds that every creator grants. */
const ADMISSION_MS = 60_000;

/** Native collaborators, the test clock, and the folder-guide switch of one route scenario. */
type RouteFixture = {
	storage: DurableObjectStorage;
	admissions: SqliteAdmissionAuthority;
	coordinator: SqliteMutationCoordinator;
	store: SqliteTextStore;
	setNow: (value: number) => void;
	setGuides: (enabled: boolean) => void;
};

/** Build a fresh native vault with an admission authority whose folder-guide switch the test controls. */
async function withRouteStore(
	assert: (fixture: RouteFixture) => Promise<void>,
): Promise<void> {
	const stub = env.VAULTS.get(env.VAULTS.newUniqueId());
	await runInDurableObject(stub, async (_instance, state) => {
		const storage = state.storage;
		clearTestVault(storage);
		storage.sql.exec("PRAGMA foreign_keys = ON");
		initializeVaultStorage(
			storage,
			() => TEXT_FIXTURE_EPOCH,
			() => START,
		);
		let now = START;
		let guides = false;
		let sequence = 0;
		const admissions = new SqliteAdmissionAuthority(storage, {
			now: () => now,
			newTicketId: () => (++sequence).toString(16).padStart(32, "0"),
			guidesEnabled: () => guides,
		});
		const coordinator = new SqliteMutationCoordinator(storage, admissions, {
			now: () => now,
			memory: testMemoryProjection(() => now, false),
		});
		const store = new SqliteTextStore(storage, coordinator, {
			now: () => now,
			admissions,
		});
		await assert({
			storage,
			admissions,
			coordinator,
			store,
			setNow: (value) => {
				now = value;
			},
			setGuides: (enabled) => {
				guides = enabled;
			},
		});
	});
}

/** Read the stored route of one admission row, or `undefined` when the row is absent. */
function routeOf(
	storage: DurableObjectStorage,
	id: string,
): string | null | undefined {
	return storage.sql
		.exec<{ route: string | null }>(
			"SELECT route FROM operation_admissions WHERE id = ?",
			id,
		)
		.toArray()[0]?.route;
}

/** Read one complete admission row, so a refusal can prove that it changed nothing. */
function admissionRow(storage: DurableObjectStorage, id: string) {
	return storage.sql
		.exec("SELECT * FROM operation_admissions WHERE id = ?", id)
		.toArray()[0];
}

/** Read every idempotency claim, so a refusal can prove that it kept the claim. */
function claimRows(storage: DurableObjectStorage) {
	return storage.sql
		.exec("SELECT * FROM mutation_claims ORDER BY client_id, key")
		.toArray();
}

/** Mark one admission as a legacy row from before schema 15. */
function makeLegacy(storage: DurableObjectStorage, id: string): void {
	storage.sql.exec(
		"UPDATE operation_admissions SET route = NULL WHERE id = ?",
		id,
	);
}

/** Create-only descriptor for one path at the fixture epoch. */
function createDescriptor(path: string): OperationDescriptor {
	return {
		op: "put",
		epoch: TEXT_FIXTURE_EPOCH,
		paths: [path],
		precondition: { kind: "absent" },
	};
}

/** Create-only text intent with the exact UTF-8 identity of `content`. */
async function createIntent(path: string, content: string) {
	const payload = await prepareTextPayload(new TextEncoder().encode(content));
	return TextMutationIntentSchema.parse({
		...createDescriptor(path),
		payload_hash: payload.payload_hash,
		size: payload.size,
	});
}

/** Zero-byte read intent for one path. */
function readIntent(path: string): OperationIntent {
	return {
		op: "read",
		paths: [path],
		precondition: { kind: "none" },
		payload_hash: EMPTY_PAYLOAD_HASH,
		size: 0,
	};
}

/** Reserve and activate one keyed create on `route`, returning its ticket and expiry. */
async function activeCreate(
	fixture: RouteFixture,
	path: string,
	content: string,
	route: AdmissionRoute,
	rawKey: string,
) {
	const key = IdempotencyKeySchema.parse(rawKey);
	const reserved = await fixture.coordinator.beginMutation(
		TEXT_FIXTURE_CONTEXT,
		createDescriptor(path),
		route,
		key,
	);
	if (!reserved.ok)
		throw new Error(`Reservation failed: ${reserved.failure.kind}`);
	const intent = await createIntent(path, content);
	const authorized = await fixture.admissions.authorize(
		TEXT_FIXTURE_CONTEXT,
		intent,
		route,
		reserved.lease.admission_id,
	);
	if (!authorized.ok)
		throw new Error(`Authorization failed: ${authorized.failure.kind}`);
	return { key, intent, ticket: authorized.ticket };
}

/** Seed a live source note and return its rename lease reservation and complete rename intent. */
async function renameFixture(storage: DurableObjectStorage, source: string) {
	await seedLiveTextState(storage, { path: source, content: "source" });
	const reservation = RenameReservationSchema.parse({
		path: source,
		if_match: formatETag(TEXT_FIXTURE_EPOCH, 1),
	});
	const body = JSON.stringify({ to: `${source}.moved.md` });
	const payload = await prepareTextPayload(new TextEncoder().encode(body));
	const intent: OperationIntent = {
		op: "rename",
		epoch: TEXT_FIXTURE_EPOCH,
		paths: [source, `${source}.moved.md`],
		precondition: { kind: "match", etag: reservation.if_match },
		payload_hash: payload.payload_hash,
		size: payload.size,
	};
	return { reservation, intent };
}

/** Admission refusal for a legacy row while folder guides are on, at `now`. */
function legacyRefusal(expiresAt: number, now: number) {
	return {
		ok: false,
		failure: {
			kind: "admission_limited",
			retry_after_seconds: Math.max(1, Math.ceil((expiresAt - now) / 1000)),
		},
	};
}

describe("admission route", () => {
	it("stores the route of every admission creator", async () => {
		await withRouteStore(async (fixture) => {
			const { storage, admissions, coordinator } = fixture;
			const reserved = await admissions.reserve(
				TEXT_FIXTURE_CONTEXT,
				createDescriptor("reserve.md"),
				"rest",
			);
			const read = await admissions.authorize(
				TEXT_FIXTURE_CONTEXT,
				readIntent("read.md"),
				"mcp",
			);
			const direct = await admissions.authorize(
				TEXT_FIXTURE_CONTEXT,
				await createIntent("direct.md", ""),
				"rest",
			);
			const keyed = await coordinator.beginMutation(
				TEXT_FIXTURE_CONTEXT,
				createDescriptor("keyed.md"),
				"mcp",
				IdempotencyKeySchema.parse("route-keyed-0001"),
			);
			const unkeyed = await coordinator.beginMutation(
				TEXT_FIXTURE_CONTEXT,
				createDescriptor("unkeyed.md"),
				"rest",
			);
			const { reservation } = await renameFixture(storage, "source.md");
			const lease = await coordinator.beginRenameSource(
				TEXT_FIXTURE_CONTEXT,
				reservation,
				"mcp",
			);
			const keyedLease = await coordinator.beginRenameSource(
				TEXT_FIXTURE_CONTEXT,
				reservation,
				"rest",
				IdempotencyKeySchema.parse("route-lease-0001"),
			);
			const directLease = admissions.reserveRenameSource(
				TEXT_FIXTURE_CONTEXT,
				await prepareRenameSourceReservation(TEXT_FIXTURE_CONTEXT, reservation),
				"mcp",
			);
			const stored = [
				reserved.ok && routeOf(storage, reserved.lease.admission_id),
				read.ok && routeOf(storage, read.ticket.id),
				direct.ok && routeOf(storage, direct.ticket.id),
				keyed.ok && routeOf(storage, keyed.lease.admission_id),
				unkeyed.ok && routeOf(storage, unkeyed.lease.admission_id),
				lease.ok && routeOf(storage, lease.lease.admission_id),
				keyedLease.ok && routeOf(storage, keyedLease.lease.admission_id),
				directLease.ok && routeOf(storage, directLease.lease.admission_id),
			];
			expect(stored).toEqual([
				"rest",
				"mcp",
				"rest",
				"mcp",
				"rest",
				"mcp",
				"rest",
				"mcp",
			]);
		});
	});

	it("refuses activation from another route and keeps the reservation", async () => {
		await withRouteStore(async (fixture) => {
			const { storage, admissions, coordinator } = fixture;
			const intent = await createIntent("activate.md", "body");
			const reserved = await admissions.reserve(
				TEXT_FIXTURE_CONTEXT,
				createDescriptor("activate.md"),
				"rest",
			);
			if (!reserved.ok) throw new Error("Reservation failed");
			const id = reserved.lease.admission_id;
			const before = admissionRow(storage, id);
			expect(
				await admissions.authorize(TEXT_FIXTURE_CONTEXT, intent, "mcp", id),
			).toEqual({ ok: false, failure: { kind: "invalid_ticket" } });
			expect(
				await coordinator.authorizeBlob(
					TEXT_FIXTURE_CONTEXT,
					intent,
					id,
					"mcp",
				),
			).toEqual({ ok: false, failure: { kind: "invalid_ticket" } });
			expect(admissionRow(storage, id)).toEqual(before);
			expect(
				await admissions.authorize(TEXT_FIXTURE_CONTEXT, intent, "rest", id),
			).toMatchObject({ ok: true, ticket: { id } });

			const rename = await renameFixture(storage, "rename.md");
			const lease = await coordinator.beginRenameSource(
				TEXT_FIXTURE_CONTEXT,
				rename.reservation,
				"mcp",
			);
			if (!lease.ok) throw new Error("Lease failed");
			const leaseId = lease.lease.admission_id;
			const leaseBefore = admissionRow(storage, leaseId);
			expect(
				await admissions.authorizeRenameSource(
					TEXT_FIXTURE_CONTEXT,
					rename.intent,
					leaseId,
					"rest",
				),
			).toEqual({ ok: false, failure: { kind: "invalid_ticket" } });
			expect(admissionRow(storage, leaseId)).toEqual(leaseBefore);
			expect(
				await admissions.authorizeRenameSource(
					TEXT_FIXTURE_CONTEXT,
					rename.intent,
					leaseId,
					"mcp",
				),
			).toMatchObject({ ok: true, ticket: { id: leaseId } });
		});
	});

	it("refuses publication from another route and keeps the ticket and claim", async () => {
		await withRouteStore(async (fixture) => {
			const { storage, admissions, store } = fixture;
			const { key, intent, ticket } = await activeCreate(
				fixture,
				"publish.md",
				"body",
				"rest",
				"route-publish-0001",
			);
			const before = {
				admission: admissionRow(storage, ticket.id),
				claims: claimRows(storage),
			};
			expect(
				await store.commitText(
					TEXT_FIXTURE_CONTEXT,
					intent,
					ticket.id,
					"body",
					"mcp",
					key,
				),
			).toEqual({ ok: false, failure: { kind: "invalid_ticket" } });
			expect(admissionRow(storage, ticket.id)).toEqual(before.admission);
			expect(claimRows(storage)).toEqual(before.claims);
			expect(
				storage.sql
					.exec("SELECT COUNT(*) AS n FROM files WHERE path = 'publish.md'")
					.one().n,
			).toBe(0);
			const operation = await prepareOperation(TEXT_FIXTURE_CONTEXT, intent);
			const consumeError = (() => {
				try {
					drizzle(storage, { schema: vaultSchema }).transaction((tx) =>
						admissions.consumeInTransaction(
							tx,
							TEXT_FIXTURE_CONTEXT,
							operation,
							ticket.id,
							"mcp",
						),
					);
					return undefined;
				} catch (error) {
					return error;
				}
			})();
			expect(consumeError).toBeInstanceOf(AdmissionDenied);
			expect((consumeError as AdmissionDenied).failure).toEqual({
				kind: "invalid_ticket",
			});
			expect(
				await store.commitText(
					TEXT_FIXTURE_CONTEXT,
					intent,
					ticket.id,
					"body",
					"rest",
					key,
				),
			).toMatchObject({ ok: true, response: { status: 201 } });
		});
	});

	it("refuses a computed edit published from another route", async () => {
		await withRouteStore(async (fixture) => {
			const { storage, coordinator, admissions, store } = fixture;
			await seedLiveTextState(storage, { path: "append.md", content: "a" });
			const text = "b";
			const payload = await prepareTextPayload(new TextEncoder().encode(text));
			const key = IdempotencyKeySchema.parse("route-append-0001");
			const command = {
				op: "append" as const,
				intent: {
					op: "append" as const,
					epoch: TEXT_FIXTURE_EPOCH,
					paths: ["append.md"],
					precondition: { kind: "none" as const },
					payload_hash: payload.payload_hash,
					size: payload.size,
				},
				content: text,
				key,
			};
			const reserved = await coordinator.beginMutation(
				TEXT_FIXTURE_CONTEXT,
				{
					op: "append",
					epoch: TEXT_FIXTURE_EPOCH,
					paths: ["append.md"],
					precondition: { kind: "none" },
				},
				"mcp",
				key,
			);
			if (!reserved.ok) throw new Error("Reservation failed");
			const authorized = await admissions.authorize(
				TEXT_FIXTURE_CONTEXT,
				command.intent,
				"mcp",
				reserved.lease.admission_id,
			);
			if (!authorized.ok) throw new Error("Authorization failed");
			expect(
				await store.commitFileCommand(
					TEXT_FIXTURE_CONTEXT,
					command.intent,
					authorized.ticket.id,
					command,
					"rest",
				),
			).toEqual({ ok: false, failure: { kind: "invalid_ticket" } });
			expect(
				storage.sql
					.exec("SELECT content FROM files WHERE path = 'append.md'")
					.one().content,
			).toBe("a");
			expect(
				await store.commitFileCommand(
					TEXT_FIXTURE_CONTEXT,
					command.intent,
					authorized.ticket.id,
					command,
					"mcp",
				),
			).toMatchObject({ ok: true });
		});
	});

	it("lets a legacy admission activate and publish while folder guides are off", async () => {
		await withRouteStore(async (fixture) => {
			const { storage, admissions, store } = fixture;
			const reserved = await fixture.coordinator.beginMutation(
				TEXT_FIXTURE_CONTEXT,
				createDescriptor("legacy.md"),
				"rest",
				IdempotencyKeySchema.parse("route-legacy-0001"),
			);
			if (!reserved.ok) throw new Error("Reservation failed");
			const id = reserved.lease.admission_id;
			makeLegacy(storage, id);
			const intent = await createIntent("legacy.md", "body");
			expect(
				await admissions.authorize(TEXT_FIXTURE_CONTEXT, intent, "mcp", id),
			).toMatchObject({ ok: true });
			expect(routeOf(storage, id)).toBeNull();
			expect(
				await store.commitText(
					TEXT_FIXTURE_CONTEXT,
					intent,
					id,
					"body",
					"rest",
					IdempotencyKeySchema.parse("route-legacy-0001"),
				),
			).toMatchObject({ ok: true, response: { status: 201 } });
		});
	});

	it("refuses a legacy admission with a retryable limit while folder guides are on", async () => {
		await withRouteStore(async (fixture) => {
			const { storage, admissions, store, setNow, setGuides } = fixture;
			const { key, intent, ticket } = await activeCreate(
				fixture,
				"legacy-on.md",
				"body",
				"mcp",
				"route-legacy-0002",
			);
			makeLegacy(storage, ticket.id);
			setGuides(true);
			setNow(START + 1_500);
			const before = {
				admission: admissionRow(storage, ticket.id),
				claims: claimRows(storage),
			};
			expect(
				await store.commitText(
					TEXT_FIXTURE_CONTEXT,
					intent,
					ticket.id,
					"body",
					"mcp",
					key,
				),
			).toEqual(legacyRefusal(ticket.expires_at, START + 1_500));
			expect(admissionRow(storage, ticket.id)).toEqual(before.admission);
			expect(claimRows(storage)).toEqual(before.claims);

			const reserved = await admissions.reserve(
				TEXT_FIXTURE_CONTEXT,
				createDescriptor("legacy-activate.md"),
				"rest",
			);
			if (!reserved.ok) throw new Error("Reservation failed");
			const id = reserved.lease.admission_id;
			makeLegacy(storage, id);
			const nearDeadline = reserved.lease.expires_at - 10;
			setNow(nearDeadline);
			const reservedBefore = admissionRow(storage, id);
			expect(
				await admissions.authorize(
					TEXT_FIXTURE_CONTEXT,
					await createIntent("legacy-activate.md", ""),
					"rest",
					id,
				),
			).toEqual({
				ok: false,
				failure: { kind: "admission_limited", retry_after_seconds: 1 },
			});
			expect(admissionRow(storage, id)).toEqual(reservedBefore);

			setNow(START + 2_000);
			const rename = await renameFixture(storage, "legacy-rename.md");
			const lease = await fixture.coordinator.beginRenameSource(
				TEXT_FIXTURE_CONTEXT,
				rename.reservation,
				"mcp",
			);
			if (!lease.ok) throw new Error("Lease failed");
			makeLegacy(storage, lease.lease.admission_id);
			expect(
				await admissions.authorizeRenameSource(
					TEXT_FIXTURE_CONTEXT,
					rename.intent,
					lease.lease.admission_id,
					"mcp",
				),
			).toEqual(legacyRefusal(lease.lease.expires_at, START + 2_000));
			expect(ticket.expires_at).toBe(START + ADMISSION_MS);
		});
	});

	it("replays a receipt stored before the schema-15 upgrade on another route", async () => {
		await withRouteStore(async (fixture) => {
			const { storage, admissions, coordinator, store, setGuides } = fixture;
			const first = await activeCreate(
				fixture,
				"receipt.md",
				"body",
				"rest",
				"route-receipt-0001",
			);
			const committed = await store.commitText(
				TEXT_FIXTURE_CONTEXT,
				first.intent,
				first.ticket.id,
				"body",
				"rest",
				first.key,
			);
			expect(committed).toMatchObject({ ok: true });
			dropAdmissionRoute(storage);
			dropRecallTables(storage);
			dropTransferGrantGuideRecords(storage);
			storage.sql.exec(
				"UPDATE meta SET value = '14' WHERE key = 'schema_version'",
			);
			initializeVaultStorage(
				storage,
				() => {
					throw new Error("upgrade must not replace epoch");
				},
				() => {
					throw new Error("upgrade must not reset creation time");
				},
			);
			setGuides(true);
			const retry = await coordinator.beginMutation(
				TEXT_FIXTURE_CONTEXT,
				createDescriptor("receipt.md"),
				"mcp",
				first.key,
			);
			if (!retry.ok) throw new Error(`Retry failed: ${retry.failure.kind}`);
			const authorized = await admissions.authorize(
				TEXT_FIXTURE_CONTEXT,
				first.intent,
				"mcp",
				retry.lease.admission_id,
			);
			if (!authorized.ok) throw new Error("Retry authorization failed");
			expect(
				await store.commitText(
					TEXT_FIXTURE_CONTEXT,
					first.intent,
					authorized.ticket.id,
					"body",
					"mcp",
					first.key,
				),
			).toEqual({ ...committed, replayed: true });
		});
	});
});
