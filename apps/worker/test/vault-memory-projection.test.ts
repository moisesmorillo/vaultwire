import type { TextMutationIntent } from "@vaultwire/protocol";
import {
	EMPTY_PAYLOAD_HASH,
	FileCommandSchema,
	formatETag,
	IdempotencyKeySchema,
	RenameReservationSchema,
	TextMutationIntentSchema,
} from "@vaultwire/protocol";
import {
	MEMORY_PILOT_ROOT,
	type MemoryNote,
	memoryFingerprint,
	memoryVectorId,
	serializeMemoryNote,
} from "@worker/application/memory-notes";
import { prepareTextPayload } from "@worker/application/text-payload";
import { createVaultMemoryProjection } from "@worker/infrastructure/durable-object/vault";
import type { VaultTransaction } from "@worker/infrastructure/sqlite/admission";
import { SQLITE_CAPACITY_LIMITS } from "@worker/infrastructure/sqlite/capacity";
import { SqliteMemoryAuthority } from "@worker/infrastructure/sqlite/memory";
import { SqliteMemoryIndexer } from "@worker/infrastructure/sqlite/memory-indexer";
import { findLocalVectorGaps } from "@worker/infrastructure/sqlite/memory-local-vectors";
import {
	MEMORY_EPOCH_SWEEP_BATCH,
	MEMORY_ISSUES_OPEN_MAX,
	MEMORY_PROJECTION_VERSION,
	MEMORY_PUBLICATION_OPEN_MAX,
	MemoryProjection,
} from "@worker/infrastructure/sqlite/memory-projection";
import { SqliteMemoryRecall } from "@worker/infrastructure/sqlite/memory-recall";
import { MemoryCallRisk } from "@worker/infrastructure/sqlite/memory-semantic";
import { vaultSchema } from "@worker/infrastructure/sqlite/schema-model";
import { fakeSemantic } from "@worker/test-fixtures/memory-semantic-fakes";
import type { TextStoreFixture } from "@worker/test-fixtures/text-files";
import {
	TEXT_FIXTURE_CONTEXT,
	TEXT_FIXTURE_EPOCH,
	TEXT_FIXTURE_MEMORY_ENVIRONMENT,
	testMemoryProjection,
	withTextStore,
} from "@worker/test-fixtures/text-files";
import type { Logger } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { describe, expect, it } from "vitest";

/** Project ID of the enrolled fixture project. */
const PROJECT = "a".repeat(32);
/** Project ID of a second enrolled project. */
const OTHER_PROJECT = "b".repeat(32);
/** Folder of the fixture project. */
const PROJECT_DIR = `${MEMORY_PILOT_ROOT}repos/github.com/org/repo/`;
/** Folder of the second project. */
const OTHER_DIR = `${MEMORY_PILOT_ROOT}repos/github.com/org/other/`;
/** Folder of general memory. */
const GENERAL_DIR = `${MEMORY_PILOT_ROOT}general/`;
/** Head memory ID of most tests. */
const ID = "0193b8a2-7c4e-7d10-8f00-000000000001";
/** Second memory ID. */
const ID2 = "0193b8a2-7c4e-7d10-8f00-000000000002";
/** Third memory ID, used as a predecessor or a free head name. */
const ID3 = "0193b8a2-7c4e-7d10-8f00-000000000003";
/** A fourth memory ID, used only as a rename destination name. */
const ID4 = "0193b8a2-7c4e-7d10-8f00-000000000004";

/** Valid project note for {@link ID}. */
const NOTE: MemoryNote = {
	memoryId: ID,
	scope: PROJECT,
	kind: "convention",
	status: "current",
	created: "2026-12-13T10:00:00.000Z",
	updated: "2026-12-13T10:00:00.000Z",
	source: "session 1",
	supersedes: null,
	condition: "When the worker tests run",
	learning: "Use the local Workers runtime.",
	evidence: "Observed in a test run.",
};

/** Serialize a note or fail the test. */
function noteText(overrides: Partial<MemoryNote> = {}): string {
	const result = serializeMemoryNote({ ...NOTE, ...overrides });
	if (!result.ok) throw new Error(`serialize refused: ${result.reason}`);
	return result.text;
}

/** Enroll the two fixture projects. */
function seedProjects(fixture: TextStoreFixture): void {
	for (const [id, path] of [
		[PROJECT, "github.com/org/repo"],
		[OTHER_PROJECT, "github.com/org/other"],
	])
		fixture.storage.sql.exec(
			"INSERT INTO memory_projects (project_id, display_path, state, created_at, updated_at) VALUES (?, ?, 'active', 1, 1)",
			id,
			path,
		);
}

/** Insert one ledger row as a future capture would, with a placeholder fingerprint. */
function seedLedger(
	fixture: TextStoreFixture,
	input: {
		memoryId: string;
		path: string;
		scope?: string;
		state?: string;
		supersedes?: string | null;
		fingerprint?: string;
	},
): void {
	fixture.storage.sql.exec(
		"INSERT INTO memory_ledger (scope, memory_id, path, head_rev, state, supersedes, fingerprint, ledger_rev, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?, ?, 1, 1, 1)",
		input.scope ?? PROJECT,
		input.memoryId,
		input.path,
		input.state ?? "current",
		input.supersedes ?? null,
		input.fingerprint ?? `seed-${input.memoryId}`,
	);
}

/** Current revision of a path, or 0 when it never existed. */
function currentRevision(fixture: TextStoreFixture, path: string): number {
	return (
		fixture.storage.sql
			.exec<{ rev: number }>("SELECT rev FROM files WHERE path = ?", path)
			.toArray()[0]?.rev ?? 0
	);
}

/** Whether a path holds a live file. */
function isLive(fixture: TextStoreFixture, path: string): boolean {
	return (
		fixture.storage.sql
			.exec("SELECT 1 FROM files WHERE path = ? AND deleted = 0", path)
			.toArray().length > 0
	);
}

/** Reserve, authorize and commit one keyless text PUT or DELETE through the real coordinator. */
async function mutate(
	fixture: TextStoreFixture,
	op: "put" | "delete",
	path: string,
	content?: string,
) {
	const revision = currentRevision(fixture, path);
	const precondition = isLive(fixture, path)
		? {
				kind: "match" as const,
				etag: formatETag(TEXT_FIXTURE_EPOCH, revision),
			}
		: { kind: "absent" as const };
	const payload =
		op === "put"
			? await prepareTextPayload(new TextEncoder().encode(content ?? ""))
			: { payload_hash: EMPTY_PAYLOAD_HASH, size: 0 };
	const intent: TextMutationIntent = TextMutationIntentSchema.parse({
		op,
		epoch: TEXT_FIXTURE_EPOCH,
		paths: [path],
		precondition,
		payload_hash: payload.payload_hash,
		size: payload.size,
	});
	const lease = await fixture.coordinator.beginMutation(
		TEXT_FIXTURE_CONTEXT,
		{
			op,
			epoch: TEXT_FIXTURE_EPOCH,
			paths: [path],
			precondition,
		},
		"rest",
	);
	if (!lease.ok) throw new Error(`begin failed: ${lease.failure.kind}`);
	const ticket = await fixture.admissions.authorize(
		TEXT_FIXTURE_CONTEXT,
		intent,
		"rest",
		lease.lease.admission_id,
	);
	if (!ticket.ok) throw new Error(`authorize failed: ${ticket.failure.kind}`);
	const result = await fixture.store.commitText(
		TEXT_FIXTURE_CONTEXT,
		intent,
		ticket.ticket.id,
		op === "put" ? content : undefined,
		"rest",
	);
	expect(result).toMatchObject({ ok: true });
	return result;
}

/** Write one text file through the real coordinator. */
function put(fixture: TextStoreFixture, path: string, content: string) {
	return mutate(fixture, "put", path, content);
}

/** Delete one live file through the real coordinator. */
function remove(fixture: TextStoreFixture, path: string) {
	return mutate(fixture, "delete", path);
}

/** SHA-256 hex of UTF-8 text. */
async function hashText(value: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(value),
	);
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

/** Rename one live file through the real history store. */
async function rename(fixture: TextStoreFixture, from: string, to: string) {
	const body = JSON.stringify({ to });
	const intent = {
		op: "rename" as const,
		epoch: TEXT_FIXTURE_EPOCH,
		paths: [from, to],
		precondition: {
			kind: "match" as const,
			etag: formatETag(TEXT_FIXTURE_EPOCH, currentRevision(fixture, from)),
		},
		payload_hash: await hashText(body),
		size: new TextEncoder().encode(body).byteLength,
	};
	const lease = await fixture.store.beginRenameSource(
		TEXT_FIXTURE_CONTEXT,
		RenameReservationSchema.parse({
			path: from,
			if_match: intent.precondition.etag,
		}),
		"rest",
	);
	if (!lease.ok) throw new Error(`rename begin failed: ${lease.failure.kind}`);
	const ticket = await fixture.admissions.authorizeRenameSource(
		TEXT_FIXTURE_CONTEXT,
		intent,
		lease.lease.admission_id,
		"rest",
	);
	if (!ticket.ok)
		throw new Error(`rename authorize failed: ${ticket.failure.kind}`);
	const result = await fixture.store.commitFileCommand(
		TEXT_FIXTURE_CONTEXT,
		intent,
		ticket.ticket.id,
		FileCommandSchema.parse({ op: "rename", intent, body: { to } }),
		"rest",
	);
	expect(result).toMatchObject({ ok: true });
	return result;
}

/** Restore one retained revision at its path through the real history store. */
async function restore(
	fixture: TextStoreFixture,
	path: string,
	sourceRevision: number,
	key: string,
) {
	const body = { source_rev: sourceRevision, as_conflict_copy: false };
	const bytes = JSON.stringify(body);
	const intent = {
		op: "restore" as const,
		epoch: TEXT_FIXTURE_EPOCH,
		paths: [path],
		precondition: {
			kind: "match" as const,
			etag: formatETag(TEXT_FIXTURE_EPOCH, currentRevision(fixture, path)),
		},
		payload_hash: await hashText(bytes),
		size: new TextEncoder().encode(bytes).byteLength,
	};
	const command = FileCommandSchema.parse({
		op: "restore",
		intent,
		body,
		key: IdempotencyKeySchema.parse(key),
	});
	const lease = await fixture.coordinator.beginMutation(
		TEXT_FIXTURE_CONTEXT,
		{
			op: "restore",
			epoch: TEXT_FIXTURE_EPOCH,
			paths: [path],
			precondition: intent.precondition,
		},
		"rest",
		IdempotencyKeySchema.parse(key),
	);
	if (!lease.ok) throw new Error(`restore begin failed: ${lease.failure.kind}`);
	const ticket = await fixture.admissions.authorize(
		TEXT_FIXTURE_CONTEXT,
		intent,
		"rest",
		lease.lease.admission_id,
	);
	if (!ticket.ok)
		throw new Error(`restore authorize failed: ${ticket.failure.kind}`);
	const result = await fixture.store.commitFileCommand(
		TEXT_FIXTURE_CONTEXT,
		intent,
		ticket.ticket.id,
		command,
		"rest",
		key,
	);
	expect(result).toMatchObject({ ok: true });
	return result;
}

/** One ledger row, or undefined. */
function ledger(fixture: TextStoreFixture, memoryId: string) {
	return fixture.storage.sql
		.exec<{
			scope: string;
			path: string;
			head_rev: number | null;
			state: string;
			supersedes: string | null;
			fingerprint: string;
			ledger_rev: number;
		}>(
			"SELECT scope, path, head_rev, state, supersedes, fingerprint, ledger_rev FROM memory_ledger WHERE memory_id = ?",
			memoryId,
		)
		.toArray()[0];
}

/** Every registry row, in key order. */
function registry(fixture: TextStoreFixture) {
	return fixture.storage.sql
		.exec(
			"SELECT scope, memory_id, path, epoch, rev, kind, condition, conclusion FROM memory_registry ORDER BY scope, memory_id",
		)
		.toArray();
}

/** Every outbox row of one memory ID, in revision order. */
function vectors(fixture: TextStoreFixture, memoryId: string) {
	return fixture.storage.sql
		.exec<{
			vector_id: string;
			rev: number;
			desired: string;
			obligation_generation: number;
			reconcile_state: string;
		}>(
			"SELECT vector_id, rev, desired, obligation_generation, reconcile_state FROM memory_vector_state WHERE memory_id = ? ORDER BY rev",
			memoryId,
		)
		.toArray();
}

/** Every open issue as `[kind, scope, subject]`, in creation order. */
function openIssues(fixture: TextStoreFixture) {
	return fixture.storage.sql
		.exec<{ kind: string; scope: string | null; subject: string | null }>(
			"SELECT kind, scope, subject FROM memory_issues WHERE state = 'open' ORDER BY issue_id",
		)
		.toArray()
		.map((row) => [row.kind, row.scope, row.subject]);
}

/** Expected vector ID of one fixture revision. */
function vectorIdOf(memoryId: string, rev: number, scope = PROJECT): string {
	return memoryVectorId({
		environment: TEXT_FIXTURE_MEMORY_ENVIRONMENT,
		scope,
		memoryId,
		epoch: TEXT_FIXTURE_EPOCH,
		rev,
		modelGeneration: 1,
	});
}

/** Run one callback in a Drizzle transaction of the fixture storage. */
function inTransaction<T>(
	fixture: TextStoreFixture,
	run: (tx: VaultTransaction) => T,
): T {
	return drizzle(fixture.storage, { schema: vaultSchema }).transaction(run);
}

/** Fill the publication part with 256 open `present` filler rows of other records. */
function fillPublicationPart(fixture: TextStoreFixture) {
	for (let index = 0; index < MEMORY_PUBLICATION_OPEN_MAX; index += 1)
		fixture.storage.sql.exec(
			"INSERT INTO memory_vector_state (vector_id, scope, memory_id, epoch, rev, model_generation, desired, obligation_generation, inflight_ops, uncertain_ops, confirmed_state, reconcile_state, updated_at) VALUES (?, ?, ?, ?, 1, 1, 'present', 1, 0, 0, 'absent', 'open', 1)",
			`filler-${index}`,
			PROJECT,
			`filler-${index}`,
			TEXT_FIXTURE_EPOCH,
		);
}

/** Capacity limits with a small database limit for fake-size tests. */
const LIMITS = { ...SQLITE_CAPACITY_LIMITS, databaseLimitBytes: 1_000_000_000 };

/** Wrap storage so that `sql.databaseSize` returns `size()`. Every other member is the original. */
function withDatabaseSize(
	storage: DurableObjectStorage,
	size: () => number,
): DurableObjectStorage {
	const sqlProxy = new Proxy(storage.sql, {
		/** Return the fake size, or the bound original member. */
		get(target, property) {
			if (property === "databaseSize") return size();
			const value = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	return new Proxy(storage, {
		/** Return the wrapped SQL API, or the bound original member. */
		get(target, property) {
			if (property === "sql") return sqlProxy;
			const value = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

/** A memory budget without a limit, for reconcile pages run outside the coordinator. */
const UNLIMITED = { hasMemoryRoom: () => true, keepsMemoryRows: () => true };

/** Run coordinator reconcile pages until the projection reports no more work. */
function reconcileAll(fixture: TextStoreFixture): void {
	for (let page = 0; page < 64; page += 1)
		if (!fixture.coordinator.reconcileMemoryBatch()) return;
	throw new Error("reconcile did not finish");
}

/**
 * Give the coordinator a new projection, as a new Durable Object instance would get after a flag
 * change or a deployment. Its issue IDs start at `restart-`.
 */
function restartProjection(fixture: TextStoreFixture): void {
	let issue = 0;
	const fresh = new MemoryProjection({
		enabled: true,
		environment: TEXT_FIXTURE_MEMORY_ENVIRONMENT,
		now: () => 30_000,
		newIssueId: () => `restart-${String(++issue).padStart(4, "0")}`,
	});
	Reflect.set(Reflect.get(fixture.coordinator, "ports"), "memory", fresh);
	Reflect.set(fixture, "projection", fresh);
}

/** The stored projection marker, or undefined when it is missing. */
function marker(fixture: TextStoreFixture) {
	const value = fixture.storage.sql
		.exec<{ value: string }>(
			"SELECT value FROM meta WHERE key = 'memory_projection'",
		)
		.toArray()[0]?.value;
	return value === undefined ? undefined : JSON.parse(value);
}

/** Row counts of the derived memory tables. */
function memoryRowCounts(fixture: TextStoreFixture) {
	/** Count the rows of one table. */
	const rows = (table: string) =>
		fixture.storage.sql
			.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)
			.one().n;
	return {
		registry: rows("memory_registry"),
		vectors: rows("memory_vector_state"),
		issues: rows("memory_issues"),
	};
}

/** Every memory table row, for a no-change comparison. */
function snapshot(fixture: TextStoreFixture) {
	return Object.fromEntries(
		[
			"memory_ledger",
			"memory_registry",
			"memory_vector_state",
			"memory_issues",
		].map((table) => [
			table,
			fixture.storage.sql
				.exec(`SELECT * FROM ${table} ORDER BY 1, 2`)
				.toArray(),
		]),
	);
}

/** Memory state without counters and timestamps, for comparison across two vaults. */
function normalized(fixture: TextStoreFixture) {
	return {
		ledger: fixture.storage.sql
			.exec(
				"SELECT memory_id, scope, path, state, head_rev, fingerprint FROM memory_ledger ORDER BY memory_id",
			)
			.toArray(),
		registry: registry(fixture),
		present: fixture.storage.sql
			.exec(
				"SELECT vector_id FROM memory_vector_state WHERE desired = 'present' ORDER BY vector_id",
			)
			.toArray(),
		issues: fixture.storage.sql
			.exec(
				"SELECT kind, scope, subject FROM memory_issues WHERE state = 'open' ORDER BY kind, subject",
			)
			.toArray(),
	};
}

/** Bound head path of the fixture project. */
const HEAD = `${PROJECT_DIR}${ID}.md`;
/** Second head path of the fixture project. */
const HEAD2 = `${PROJECT_DIR}${ID2}.md`;
/** Third head path of the fixture project. */
const HEAD3 = `${PROJECT_DIR}${ID3}.md`;

describe("memory projection on ordinary writes", () => {
	it("runs no memory query for a write outside the pilot root", async () => {
		const queries: string[] = [];
		const logger: Logger = { logQuery: (query) => queries.push(query) };
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			queries.length = 0;
			await put(fixture, "notes/ordinary.md", "plain text");
			await put(fixture, "Agents/Memory/general/x.md", "outside the pilot");
			await remove(fixture, "notes/ordinary.md");
			expect(queries.length).toBeGreaterThan(0);
			expect(queries.filter((query) => query.includes("memory_"))).toEqual([]);
			await put(fixture, HEAD, noteText());
			expect(queries.some((query) => query.includes("memory_ledger"))).toBe(
				true,
			);
		}, logger);
	});

	it("touches no transaction for paths outside the pilot root", async () => {
		await withTextStore(async (fixture) => {
			const forbidden = new Proxy({} as VaultTransaction, {
				/** Fail the test on any property read: a query would need one. */
				get() {
					throw new Error("the projection used the transaction");
				},
			});
			const projection: MemoryProjection = fixture.projection;
			projection.afterFileChange(forbidden, { op: "put", path: "a.md" });
			projection.afterFileChange(forbidden, { op: "delete", path: "a.md" });
			projection.afterFileChange(forbidden, {
				op: "rename",
				from: "a.md",
				to: "Agents/Memory/b.md",
			});
		});
	});

	it("projects a valid edit into the registry and the outbox", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			await put(fixture, HEAD, noteText());
			const fingerprint = memoryFingerprint(
				PROJECT,
				NOTE.kind,
				NOTE.condition,
				NOTE.learning,
			);
			expect(ledger(fixture, ID)).toEqual({
				scope: PROJECT,
				path: HEAD,
				head_rev: 1,
				state: "current",
				supersedes: null,
				fingerprint,
				ledger_rev: 2,
			});
			expect(registry(fixture)).toEqual([
				{
					scope: PROJECT,
					memory_id: ID,
					path: HEAD,
					epoch: TEXT_FIXTURE_EPOCH,
					rev: 1,
					kind: "convention",
					condition: NOTE.condition,
					conclusion: NOTE.learning,
				},
			]);
			expect(vectors(fixture, ID)).toEqual([
				{
					vector_id: vectorIdOf(ID, 1),
					rev: 1,
					desired: "present",
					obligation_generation: 1,
					reconcile_state: "open",
				},
			]);
			await put(fixture, HEAD, noteText({ learning: "Use workerd." }));
			expect(registry(fixture)).toMatchObject([
				{ rev: 2, conclusion: "Use workerd." },
			]);
			expect(ledger(fixture, ID)).toMatchObject({ head_rev: 2, ledger_rev: 3 });
			expect(vectors(fixture, ID)).toEqual([
				{
					vector_id: vectorIdOf(ID, 1),
					rev: 1,
					desired: "absent",
					obligation_generation: 2,
					reconcile_state: "open",
				},
				{
					vector_id: vectorIdOf(ID, 2),
					rev: 2,
					desired: "present",
					obligation_generation: 1,
					reconcile_state: "open",
				},
			]);
			expect(openIssues(fixture)).toEqual([]);
		});
	});

	it("projects a general note", async () => {
		await withTextStore(async (fixture) => {
			const path = `${GENERAL_DIR}${ID}.md`;
			seedLedger(fixture, { memoryId: ID, path, scope: "general" });
			await put(fixture, path, noteText({ scope: "general" }));
			expect(registry(fixture)).toMatchObject([
				{ scope: "general", memory_id: ID, path },
			]);
			expect(vectors(fixture, ID)).toMatchObject([
				{ vector_id: vectorIdOf(ID, 1, "general"), desired: "present" },
			]);
		});
	});

	it("commits an edit with invalid metadata and opens one issue", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			await put(fixture, HEAD, noteText());
			await put(fixture, HEAD, "---\nschema_version: 1\n---\nbroken\n");
			await put(fixture, HEAD, "still broken");
			expect(currentRevision(fixture, HEAD)).toBe(3);
			expect(ledger(fixture, ID)).toMatchObject({
				state: "suppressed",
				head_rev: 1,
			});
			expect(registry(fixture)).toEqual([]);
			expect(vectors(fixture, ID)).toMatchObject([
				{ desired: "absent", obligation_generation: 2 },
			]);
			expect(openIssues(fixture)).toEqual([["invalid", PROJECT, ID]]);
		});
	});

	it("suppresses a hand edit of an authority field and revalidates after a correction", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			await put(fixture, HEAD, noteText());
			for (const edit of [
				{ status: "retired" as const },
				{ supersedes: ID3 },
				{ memoryId: ID2 },
				{ scope: OTHER_PROJECT },
				{ scope: "general" },
			]) {
				await put(fixture, HEAD, noteText(edit));
				expect(ledger(fixture, ID), JSON.stringify(edit)).toMatchObject({
					state: "suppressed",
					supersedes: null,
					scope: PROJECT,
				});
				expect(registry(fixture)).toEqual([]);
			}
			expect(openIssues(fixture)).toEqual([["mismatch", PROJECT, ID]]);
			await put(fixture, HEAD, noteText({ learning: "Corrected." }));
			expect(ledger(fixture, ID)).toMatchObject({
				state: "current",
				head_rev: 7,
			});
			expect(registry(fixture)).toMatchObject([
				{ rev: 7, conclusion: "Corrected." },
			]);
			expect(vectors(fixture, ID).at(-1)).toMatchObject({
				rev: 7,
				desired: "present",
			});
			expect(openIssues(fixture)).toEqual([]);
		});
	});

	it("retires a deleted head and never promotes its predecessor", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			const archived = `${PROJECT_DIR}archive/${ID3}.md`;
			seedLedger(fixture, {
				memoryId: ID3,
				path: archived,
				state: "superseded",
			});
			seedLedger(fixture, { memoryId: ID, path: HEAD, supersedes: ID3 });
			await put(
				fixture,
				archived,
				noteText({ memoryId: ID3, status: "superseded" }),
			);
			await put(fixture, HEAD, noteText({ supersedes: ID3 }));
			expect(registry(fixture)).toHaveLength(1);
			await remove(fixture, HEAD);
			expect(ledger(fixture, ID)).toMatchObject({ state: "retired" });
			expect(ledger(fixture, ID3)).toMatchObject({ state: "superseded" });
			expect(registry(fixture)).toEqual([]);
			expect(vectors(fixture, ID)).toMatchObject([
				{ desired: "absent", reconcile_state: "open" },
			]);
			expect(vectors(fixture, ID3)).toEqual([]);
		});
	});

	it("suppresses a same-scope rename as misnamed and revalidates after a rename back", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			await put(fixture, HEAD, noteText());
			await rename(fixture, HEAD, HEAD2);
			expect(ledger(fixture, ID)).toMatchObject({
				path: HEAD2,
				state: "suppressed",
			});
			expect(registry(fixture)).toEqual([]);
			expect(vectors(fixture, ID)).toMatchObject([
				{ rev: 1, desired: "absent", obligation_generation: 2 },
			]);
			expect(openIssues(fixture)).toEqual([["misnamed", PROJECT, ID]]);
			await rename(fixture, HEAD2, HEAD);
			expect(ledger(fixture, ID)).toMatchObject({
				path: HEAD,
				state: "current",
				head_rev: 3,
			});
			expect(registry(fixture)).toMatchObject([{ path: HEAD, rev: 3 }]);
			expect(vectors(fixture, ID)).toMatchObject([
				{ rev: 1, desired: "absent" },
				{ vector_id: vectorIdOf(ID, 3), rev: 3, desired: "present" },
			]);
			expect(openIssues(fixture)).toEqual([]);
		});
	});

	it("suppresses a bound note whose file name is not its memory ID", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			const path = `${PROJECT_DIR}${ID3}.md`;
			seedLedger(fixture, { memoryId: ID, path });
			await put(fixture, path, noteText());
			expect(ledger(fixture, ID)).toMatchObject({ state: "suppressed" });
			expect(registry(fixture)).toEqual([]);
			expect(vectors(fixture, ID)).toEqual([]);
			expect(openIssues(fixture)).toEqual([["misnamed", PROJECT, ID]]);
		});
	});

	it("keeps the current vector and records index debt at a full publication part, then resolves it", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			await put(fixture, HEAD, noteText());
			fixture.storage.sql.exec(
				"UPDATE memory_vector_state SET reconcile_state = 'settled', confirmed_state = 'present'",
			);
			fillPublicationPart(fixture);
			await put(fixture, HEAD, noteText({ learning: "Edited." }));
			expect(registry(fixture)).toMatchObject([{ rev: 2 }]);
			expect(vectors(fixture, ID)).toMatchObject([
				{ rev: 1, desired: "present", reconcile_state: "settled" },
			]);
			expect(openIssues(fixture)).toEqual([["index_debt", PROJECT, ID]]);
			fixture.storage.sql.exec(
				"DELETE FROM memory_vector_state WHERE vector_id LIKE 'filler-%'",
			);
			await put(fixture, HEAD, noteText({ learning: "Edited again." }));
			expect(vectors(fixture, ID)).toMatchObject([
				{ rev: 1, desired: "absent", reconcile_state: "open" },
				{ rev: 3, desired: "present" },
			]);
			expect(openIssues(fixture)).toEqual([]);
		});
	});

	it("resolves an unbound issue when the file goes away or gets a binding", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			await put(fixture, HEAD, noteText());
			await put(fixture, HEAD2, noteText({ memoryId: ID2, learning: "Two." }));
			expect(openIssues(fixture)).toEqual([
				["unbound", PROJECT, HEAD],
				["unbound", PROJECT, HEAD2],
			]);
			await remove(fixture, HEAD);
			seedLedger(fixture, { memoryId: ID2, path: HEAD2 });
			await put(
				fixture,
				HEAD2,
				noteText({ memoryId: ID2, learning: "Bound." }),
			);
			expect(openIssues(fixture)).toEqual([]);
			expect(ledger(fixture, ID2)).toMatchObject({ state: "current" });
		});
	});

	it("caps open issues and writes one overflow issue", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			for (let index = 0; index < MEMORY_ISSUES_OPEN_MAX; index += 1)
				fixture.storage.sql.exec(
					"INSERT INTO memory_issues (issue_id, kind, scope, subject, state, created_at, resolved_at) VALUES (?, 'unbound', NULL, ?, 'open', 1, NULL)",
					`seed-${String(index).padStart(4, "0")}`,
					`seed-${index}`,
				);
			await put(fixture, HEAD, noteText());
			await put(fixture, HEAD2, noteText({ memoryId: ID2 }));
			const added = fixture.storage.sql
				.exec<{ kind: string }>(
					"SELECT kind FROM memory_issues WHERE issue_id NOT LIKE 'seed-%'",
				)
				.toArray();
			expect(added).toEqual([{ kind: "issue_overflow" }]);
		});
	});

	it("retires the source of a cross-scope move and leaves the destination unbound", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			seedLedger(fixture, { memoryId: ID2, path: HEAD2 });
			await put(fixture, HEAD, noteText());
			await put(fixture, HEAD2, noteText({ memoryId: ID2, learning: "Two." }));
			const general = `${GENERAL_DIR}${ID}.md`;
			await rename(fixture, HEAD, general);
			const archive = `${PROJECT_DIR}archive/${ID2}.md`;
			await rename(fixture, HEAD2, archive);
			for (const id of [ID, ID2]) {
				expect(ledger(fixture, id)).toMatchObject({ state: "retired" });
				expect(vectors(fixture, id)).toMatchObject([{ desired: "absent" }]);
			}
			expect(ledger(fixture, ID)?.path).toBe(HEAD);
			expect(registry(fixture)).toEqual([]);
			expect(openIssues(fixture)).toEqual([["unbound", "general", general]]);
			await put(fixture, general, noteText({ scope: "general", source: "x" }));
			expect(registry(fixture)).toEqual([]);
			expect(openIssues(fixture)).toHaveLength(1);
		});
	});

	it("reports a copied ID at an unbound path and keeps the incumbent", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			await put(fixture, HEAD, noteText());
			const incumbent = registry(fixture);
			const copy = `${OTHER_DIR}${ID}.md`;
			await put(fixture, copy, noteText());
			await put(fixture, HEAD2, noteText());
			expect(registry(fixture)).toEqual(incumbent);
			expect(ledger(fixture, ID)).toMatchObject({
				state: "current",
				path: HEAD,
			});
			expect(openIssues(fixture)).toEqual([
				["unbound", OTHER_PROJECT, copy],
				["unbound", PROJECT, HEAD2],
			]);
		});
	});

	it("ignores quarantine and non-head files without a binding", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			await put(fixture, `${MEMORY_PILOT_ROOT}quarantine/${ID}.md`, noteText());
			await put(fixture, `${PROJECT_DIR}archive/${ID}.md`, noteText());
			await put(fixture, `${PROJECT_DIR}notes.md`, "x");
			expect(openIssues(fixture)).toEqual([]);
			expect(registry(fixture)).toEqual([]);
		});
	});

	it("never lets a history restore clear a retirement", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			await put(fixture, HEAD, noteText());
			await remove(fixture, HEAD);
			await restore(fixture, HEAD, 1, "restore-key-0001");
			expect(isLive(fixture, HEAD)).toBe(true);
			expect(ledger(fixture, ID)).toMatchObject({ state: "retired" });
			expect(registry(fixture)).toEqual([]);
			expect(vectors(fixture, ID)).toMatchObject([{ desired: "absent" }]);
			expect(openIssues(fixture)).toEqual([["inactive", PROJECT, HEAD]]);
			await remove(fixture, HEAD);
			expect(openIssues(fixture)).toEqual([]);
		});
	});

	it("does not load or parse an oversized body", async () => {
		const queries: string[] = [];
		const logger: Logger = { logQuery: (query) => queries.push(query) };
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			const contentRead = /select "content" from "files"/;
			queries.length = 0;
			await put(fixture, HEAD, noteText());
			expect(queries.some((query) => contentRead.test(query))).toBe(true);
			queries.length = 0;
			await put(fixture, HEAD, `${noteText()}${"x".repeat(5_000)}`);
			expect(ledger(fixture, ID)).toMatchObject({ state: "suppressed" });
			expect(registry(fixture)).toEqual([]);
			expect(openIssues(fixture)).toEqual([["oversized", PROJECT, ID]]);
			const projectionQueries = queries.slice(
				queries.findIndex((query) => query.includes("memory_ledger")),
			);
			expect(projectionQueries.some((query) => contentRead.test(query))).toBe(
				false,
			);
		}, logger);
	});

	it("suppresses an exact duplicate without an index error", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			seedLedger(fixture, { memoryId: ID2, path: HEAD2 });
			await put(fixture, HEAD, noteText());
			await put(
				fixture,
				HEAD2,
				noteText({ memoryId: ID2, evidence: "Other." }),
			);
			expect(ledger(fixture, ID)).toMatchObject({ state: "current" });
			expect(ledger(fixture, ID2)).toMatchObject({ state: "suppressed" });
			expect(registry(fixture)).toMatchObject([{ memory_id: ID }]);
			expect(openIssues(fixture)).toEqual([["duplicate", PROJECT, ID2]]);
		});
	});

	it("keeps edits, retirements and scope changes working with a full publication part", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			seedLedger(fixture, { memoryId: ID2, path: HEAD2 });
			const third = `${PROJECT_DIR}${ID3}.md`;
			seedLedger(fixture, { memoryId: ID3, path: third });
			await put(fixture, HEAD, noteText());
			await put(fixture, HEAD2, noteText({ memoryId: ID2, learning: "Two." }));
			await put(
				fixture,
				third,
				noteText({ memoryId: ID3, learning: "Three." }),
			);
			fixture.storage.sql.exec(
				"UPDATE memory_vector_state SET reconcile_state = 'settled', confirmed_state = 'present'",
			);
			fillPublicationPart(fixture);
			await put(fixture, HEAD, noteText({ learning: "Edited." }));
			expect(registry(fixture)).toContainEqual(
				expect.objectContaining({ memory_id: ID, rev: 2 }),
			);
			expect(vectors(fixture, ID)).toMatchObject([
				{ rev: 1, desired: "present" },
			]);
			await remove(fixture, HEAD2);
			expect(vectors(fixture, ID2)).toMatchObject([{ desired: "absent" }]);
			await rename(fixture, third, `${GENERAL_DIR}${ID3}.md`);
			expect(ledger(fixture, ID3)).toMatchObject({ state: "retired" });
			expect(vectors(fixture, ID3)).toMatchObject([{ desired: "absent" }]);
			expect(openIssues(fixture)).toEqual([
				["index_debt", PROJECT, ID],
				["unbound", "general", `${GENERAL_DIR}${ID3}.md`],
			]);
		});
	});

	it("serves no registry row from another epoch", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			await put(fixture, HEAD, noteText());
			expect(
				inTransaction(fixture, (tx) =>
					fixture.projection.currentRegistry(tx, PROJECT),
				),
			).toMatchObject([{ memoryId: ID, rev: 1, epoch: TEXT_FIXTURE_EPOCH }]);
			expect(
				inTransaction(fixture, (tx) =>
					fixture.projection.currentRegistry(tx, "general"),
				),
			).toEqual([]);
			fixture.storage.sql.exec(
				"UPDATE meta SET value = 'fedcba9876543210fedcba9876543210' WHERE key = 'epoch'",
			);
			expect(
				inTransaction(fixture, (tx) =>
					fixture.projection.currentRegistry(tx, PROJECT),
				),
			).toEqual([]);
		});
	});

	it("rebuilds the same registry from the ledger and the live files", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			seedLedger(fixture, { memoryId: ID2, path: HEAD2 });
			const third = `${PROJECT_DIR}${ID3}.md`;
			seedLedger(fixture, { memoryId: ID3, path: third });
			await put(fixture, HEAD, noteText());
			await put(fixture, HEAD2, noteText({ memoryId: ID2, learning: "Two." }));
			await put(
				fixture,
				third,
				noteText({ memoryId: ID3, learning: "Three." }),
			);
			await put(fixture, HEAD, noteText({ learning: "Edited." }));
			await put(fixture, third, "invalid");
			const renamed = `${PROJECT_DIR}0193b8a2-7c4e-7d10-8f00-000000000009.md`;
			await rename(fixture, HEAD2, renamed);
			const incremental = registry(fixture);
			expect(incremental).toHaveLength(1);
			fixture.storage.sql.exec(
				"UPDATE memory_registry SET condition = 'stale' WHERE memory_id = ?",
				ID,
			);
			fixture.storage.sql.exec(
				"INSERT INTO memory_registry (scope, memory_id, path, epoch, rev, kind, condition, conclusion, updated_at) VALUES (?, 'orphan', 'x', ?, 1, 'decision', 'c', 'l', 1)",
				PROJECT,
				TEXT_FIXTURE_EPOCH,
			);
			inTransaction(fixture, (tx) => fixture.projection.rebuild(tx, PROJECT));
			expect(registry(fixture)).toEqual(incremental);
		});
	});
});

describe("memory projection with MEMORY_ENABLED unset", () => {
	/** Pilot-root changes of every kind that an enabled projection must query for. */
	const PILOT_CHANGES = [
		{ op: "put", path: HEAD },
		{ op: "delete", path: HEAD },
		{ op: "rename", from: HEAD, to: HEAD2 },
		{ op: "rename", from: "notes/a.md", to: HEAD2 },
	] as const;

	it("builds a projection that touches no transaction unless the flag is exactly true", () => {
		const forbidden = new Proxy({} as VaultTransaction, {
			/** Fail on any property read: a query would need one. */
			get() {
				throw new Error("the projection used the transaction");
			},
		});
		for (const flag of [undefined, "", "false", "TRUE", "1"]) {
			const projection = createVaultMemoryProjection({
				MEMORY_ENABLED: flag,
				SERVICE_ORIGIN: TEXT_FIXTURE_MEMORY_ENVIRONMENT,
			});
			for (const change of PILOT_CHANGES)
				projection.afterFileChange(forbidden, change);
		}
		const enabled = createVaultMemoryProjection({
			MEMORY_ENABLED: "true",
			SERVICE_ORIGIN: TEXT_FIXTURE_MEMORY_ENVIRONMENT,
		});
		expect(() =>
			enabled.afterFileChange(forbidden, { op: "put", path: HEAD }),
		).toThrow("the projection used the transaction");
	});

	it("writes no memory row and runs no memory query through the Vault projection", async () => {
		const queries: string[] = [];
		const logger: Logger = { logQuery: (query) => queries.push(query) };
		await withTextStore(
			async (fixture) => {
				seedProjects(fixture);
				seedLedger(fixture, { memoryId: ID, path: HEAD });
				const before = ledger(fixture, ID);
				queries.length = 0;
				await put(fixture, HEAD, noteText());
				await put(fixture, HEAD, noteText({ status: "retired" }));
				await put(fixture, HEAD2, noteText({ memoryId: ID2 }));
				await put(fixture, `${PROJECT_DIR}${ID3}.md`, "not a memory note");
				await rename(fixture, HEAD2, `${GENERAL_DIR}${ID2}.md`);
				await remove(fixture, HEAD);
				expect(queries.length).toBeGreaterThan(0);
				expect(queries.filter((query) => query.includes("memory_"))).toEqual(
					[],
				);
				expect(isLive(fixture, HEAD)).toBe(false);
				expect(ledger(fixture, ID)).toEqual(before);
				expect(memoryRowCounts(fixture)).toEqual({
					registry: 0,
					vectors: 0,
					issues: 0,
				});
				expect(marker(fixture)).toBeUndefined();
			},
			logger,
			undefined,
			undefined,
			{
				projection: () =>
					createVaultMemoryProjection({
						MEMORY_ENABLED: undefined,
						SERVICE_ORIGIN: TEXT_FIXTURE_MEMORY_ENVIRONMENT,
					}),
			},
		);
	});
});

describe("memory projection failure and capacity", () => {
	it("rolls back only the memory rows when the projection throws, then repairs them", async () => {
		let fail = true;
		await withTextStore(
			async (fixture) => {
				seedProjects(fixture);
				reconcileAll(fixture);
				seedLedger(fixture, { memoryId: ID, path: HEAD });
				const before = ledger(fixture, ID);
				await put(fixture, HEAD, noteText());
				await put(fixture, HEAD, noteText({ learning: "Again." }));
				expect(currentRevision(fixture, HEAD)).toBe(2);
				expect(ledger(fixture, ID)).toEqual(before);
				expect(registry(fixture)).toEqual([]);
				expect(vectors(fixture, ID)).toEqual([]);
				expect(openIssues(fixture)).toEqual([["projection_error", null, HEAD]]);
				expect(marker(fixture)).toBeUndefined();
				fail = false;
				reconcileAll(fixture);
				expect(registry(fixture)).toMatchObject([{ memory_id: ID, rev: 2 }]);
				expect(openIssues(fixture)).toEqual([]);
			},
			undefined,
			undefined,
			undefined,
			{
				projection: (now) => {
					const projection = testMemoryProjection(now);
					const original = projection.afterFileChange.bind(projection);
					projection.afterFileChange = (tx, change) => {
						original(tx, change);
						if (fail) throw new Error("injected projection failure");
					};
					return projection;
				},
			},
		);
	});

	it("rolls back memory rows that would cross the database limit, keeps the write and repairs later", async () => {
		let tight = true;
		await withTextStore(
			async (fixture) => {
				seedProjects(fixture);
				reconcileAll(fixture);
				seedLedger(fixture, { memoryId: ID, path: HEAD });
				const before = ledger(fixture, ID);
				const result = await put(fixture, HEAD, noteText());
				expect(result).toMatchObject({ ok: true });
				expect(ledger(fixture, ID)).toEqual(before);
				expect(memoryRowCounts(fixture)).toEqual({
					registry: 0,
					vectors: 0,
					issues: 0,
				});
				expect(marker(fixture)).toBeUndefined();
				tight = false;
				reconcileAll(fixture);
				expect(registry(fixture)).toMatchObject([{ memory_id: ID, rev: 1 }]);
				expect(vectors(fixture, ID)).toMatchObject([{ desired: "present" }]);
			},
			undefined,
			undefined,
			LIMITS,
			{
				wrapStorage: (storage) =>
					withDatabaseSize(storage, () =>
						storage.sql
							.exec<{ n: number }>(
								"SELECT COUNT(*) AS n FROM memory_vector_state",
							)
							.one().n > 0 && tight
							? LIMITS.databaseLimitBytes + 1
							: LIMITS.databaseLimitBytes - 1,
					),
			},
		);
	});

	it("writes no memory row when the database is already at its limit", async () => {
		let size = 0;
		await withTextStore(
			async (fixture) => {
				seedProjects(fixture);
				seedLedger(fixture, { memoryId: ID, path: HEAD });
				await put(fixture, HEAD, noteText());
				const before = ledger(fixture, ID);
				reconcileAll(fixture);
				size = LIMITS.databaseLimitBytes;
				await remove(fixture, HEAD);
				expect(isLive(fixture, HEAD)).toBe(false);
				expect(ledger(fixture, ID)).toEqual(before);
				expect(registry(fixture)).toHaveLength(1);
				expect(marker(fixture)).toBeUndefined();
				expect(fixture.coordinator.reconcileMemoryBatch()).toBe(false);
				expect(registry(fixture)).toHaveLength(1);
				size = 0;
				reconcileAll(fixture);
				expect(ledger(fixture, ID)).toMatchObject({ state: "retired" });
				expect(registry(fixture)).toEqual([]);
			},
			undefined,
			undefined,
			LIMITS,
			{ wrapStorage: (storage) => withDatabaseSize(storage, () => size) },
		);
	});

	it("writes only one configuration issue without a vector environment", async () => {
		await withTextStore(
			async (fixture) => {
				seedProjects(fixture);
				seedLedger(fixture, { memoryId: ID, path: HEAD });
				const before = ledger(fixture, ID);
				await put(fixture, HEAD, noteText());
				await put(fixture, HEAD2, noteText());
				expect(ledger(fixture, ID)).toEqual(before);
				expect(registry(fixture)).toEqual([]);
				expect(openIssues(fixture)).toEqual([
					["configuration", null, "SERVICE_ORIGIN"],
				]);
				expect(
					inTransaction(fixture, (tx) =>
						fixture.projection.reconcileBatch(tx, UNLIMITED),
					),
				).toBe(false);
			},
			undefined,
			undefined,
			undefined,
			{ projection: (now) => testMemoryProjection(now, true, null) },
		);
		await withTextStore(
			async (fixture) => {
				seedProjects(fixture);
				await put(fixture, HEAD, noteText());
				expect(openIssues(fixture)).toEqual([
					["configuration", null, "SERVICE_ORIGIN"],
				]);
			},
			undefined,
			undefined,
			undefined,
			{
				projection: () =>
					createVaultMemoryProjection({ MEMORY_ENABLED: "true" }),
			},
		);
	});
});

describe("memory projection of suspended projects", () => {
	it("freezes a suspended project and reconciles it after resume", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			await put(fixture, HEAD, noteText());
			reconcileAll(fixture);
			expect(marker(fixture)).toMatchObject({
				epoch: TEXT_FIXTURE_EPOCH,
				version: MEMORY_PROJECTION_VERSION,
				cursor: null,
			});
			fixture.storage.sql.exec(
				"UPDATE memory_projects SET state = 'suspended' WHERE project_id = ?",
				PROJECT,
			);
			const frozen = snapshot(fixture);
			await put(fixture, HEAD, noteText({ learning: "While suspended." }));
			await put(fixture, HEAD2, noteText({ memoryId: ID2 }));
			reconcileAll(fixture);
			expect(snapshot(fixture)).toEqual(frozen);
			const authority = new SqliteMemoryAuthority(
				fixture.storage,
				() => 20_000,
				() => "c".repeat(32),
			);
			expect(authority.setProjectState(PROJECT, "active")).toBe(true);
			expect(marker(fixture)).toBeUndefined();
			reconcileAll(fixture);
			expect(registry(fixture)).toMatchObject([
				{ memory_id: ID, rev: 2, conclusion: "While suspended." },
			]);
			expect(openIssues(fixture)).toEqual([["unbound", PROJECT, HEAD2]]);
		});
	});
});

describe("memory projection after a project deletion", () => {
	it("clears the marker and the scope of the project's issues in the deletion transaction", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			await put(fixture, HEAD2, noteText({ memoryId: ID2 }));
			reconcileAll(fixture);
			expect(marker(fixture)).toBeDefined();
			expect(openIssues(fixture)).toEqual([["unbound", PROJECT, HEAD2]]);
			const authority = new SqliteMemoryAuthority(
				fixture.storage,
				() => 20_000,
				() => "c".repeat(32),
			);
			expect(authority.deleteProject(PROJECT)).toBe("deleted");
			expect(marker(fixture)).toBeUndefined();
			expect(openIssues(fixture)).toEqual([["unbound", null, HEAD2]]);
			expect(
				fixture.storage.sql
					.exec(
						"SELECT COUNT(*) AS n FROM memory_issues WHERE scope = ?",
						PROJECT,
					)
					.one().n,
			).toBe(0);
		});
	});

	it("changes no marker or issue when the deletion is refused", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			await put(fixture, HEAD2, noteText({ memoryId: ID2 }));
			reconcileAll(fixture);
			const before = { marker: marker(fixture), issues: openIssues(fixture) };
			const authority = new SqliteMemoryAuthority(
				fixture.storage,
				() => 20_000,
				() => "c".repeat(32),
			);
			expect(authority.deleteProject(PROJECT)).toBe("in_use");
			expect({ marker: marker(fixture), issues: openIssues(fixture) }).toEqual(
				before,
			);
		});
	});
});

describe("memory projection reconcile", () => {
	/** The pilot operations of the drift test. `drift` runs while the flag is off. */
	async function operations(
		fixture: TextStoreFixture,
		drift: (run: () => Promise<void>) => Promise<void>,
	) {
		seedProjects(fixture);
		const third = `${PROJECT_DIR}${ID3}.md`;
		seedLedger(fixture, { memoryId: ID, path: HEAD });
		seedLedger(fixture, { memoryId: ID2, path: HEAD2 });
		seedLedger(fixture, { memoryId: ID3, path: third });
		await put(fixture, HEAD, noteText());
		await put(fixture, HEAD2, noteText({ memoryId: ID2, learning: "Two." }));
		await put(fixture, third, noteText({ memoryId: ID3, learning: "Three." }));
		await drift(async () => {
			await put(fixture, HEAD, noteText({ learning: "Edited." }));
			await rename(fixture, HEAD, `${PROJECT_DIR}${ID4}.md`);
			await remove(fixture, HEAD2);
			await rename(fixture, third, `${GENERAL_DIR}${ID3}.md`);
			await put(fixture, `${OTHER_DIR}${ID}.md`, noteText());
		});
	}

	it("reconciles drift from a disabled period to the incremental result", async () => {
		let incremental: ReturnType<typeof normalized> | undefined;
		await withTextStore(async (fixture) => {
			await operations(fixture, (run) => run());
			incremental = normalized(fixture);
		});
		let enabled = true;
		await withTextStore(
			async (fixture) => {
				await operations(fixture, async (run) => {
					enabled = false;
					await run();
					enabled = true;
				});
				expect(normalized(fixture)).not.toEqual(incremental);
				reconcileAll(fixture);
				expect(normalized(fixture)).toEqual(incremental);
				expect(marker(fixture)?.cursor).toBeNull();
			},
			undefined,
			undefined,
			undefined,
			{ projection: (now) => testMemoryProjection(now, () => enabled) },
		);
	});

	it("resumes from the saved cursor after an interrupted page", async () => {
		let enabled = false;
		await withTextStore(
			async (fixture) => {
				seedProjects(fixture);
				const paths = Array.from(
					{ length: 20 },
					(_, index) =>
						`${PROJECT_DIR}0193b8a2-7c4e-7d10-8f00-${String(index + 100).padStart(12, "0")}.md`,
				);
				for (const path of paths) await put(fixture, path, "unbound");
				enabled = true;
				expect(
					inTransaction(fixture, (tx) =>
						fixture.projection.reconcileBatch(tx, UNLIMITED),
					),
				).toBe(true);
				expect(marker(fixture)?.cursor).toBe(paths[15]);
				expect(openIssues(fixture)).toHaveLength(16);
				expect(() =>
					inTransaction(fixture, (tx) => {
						fixture.projection.reconcileBatch(tx, UNLIMITED);
						throw new Error("interrupted page");
					}),
				).toThrow("interrupted page");
				expect(marker(fixture)?.cursor).toBe(paths[15]);
				expect(openIssues(fixture)).toHaveLength(16);
				expect(
					inTransaction(fixture, (tx) =>
						fixture.projection.reconcileBatch(tx, UNLIMITED),
					),
				).toBe(false);
				expect(marker(fixture)?.cursor).toBeNull();
				expect(openIssues(fixture)).toHaveLength(20);
			},
			undefined,
			undefined,
			undefined,
			{ projection: (now) => testMemoryProjection(now, () => enabled) },
		);
	});

	it("reports vector work for every change that opens an outbox row", async () => {
		let reports = 0;
		await withTextStore(
			async (fixture) => {
				/** Return the reports since the last call and reset the count. */
				const take = () => {
					const value = reports;
					reports = 0;
					return value;
				};
				seedProjects(fixture);
				seedLedger(fixture, { memoryId: ID, path: HEAD });
				await put(fixture, HEAD, noteText());
				expect(take()).toBeGreaterThan(0);
				await put(fixture, HEAD, noteText({ learning: "Run it twice." }));
				expect(take()).toBeGreaterThan(0);
				await rename(fixture, HEAD, HEAD2);
				expect(take()).toBeGreaterThan(0);
				await rename(fixture, HEAD2, HEAD);
				expect(take()).toBeGreaterThan(0);
				seedLedger(fixture, { memoryId: ID3, path: HEAD3 });
				await put(
					fixture,
					HEAD3,
					noteText({ memoryId: ID3, learning: "Pin the Bun version." }),
				);
				expect(take()).toBeGreaterThan(0);
				await remove(fixture, HEAD3);
				expect(take()).toBeGreaterThan(0);
				await put(fixture, "Notes/plain.md", "plain");
				expect(take()).toBe(0);
				fixture.storage.sql.exec(
					"UPDATE meta SET value = 'fedcba9876543210fedcba9876543210' WHERE key = 'epoch'",
				);
				reconcileAll(fixture);
				expect(take()).toBeGreaterThan(0);
			},
			undefined,
			undefined,
			undefined,
			{
				projection: (now) =>
					new MemoryProjection({
						enabled: true,
						environment: TEXT_FIXTURE_MEMORY_ENVIRONMENT,
						now,
						newIssueId: () => crypto.randomUUID(),
						onVectorWork: () => {
							reports += 1;
						},
					}),
			},
		);
	});

	it("retires present vectors of another epoch and republishes under the new epoch", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			await put(fixture, HEAD, noteText());
			reconcileAll(fixture);
			const next = "fedcba9876543210fedcba9876543210";
			fixture.storage.sql.exec(
				"UPDATE meta SET value = ? WHERE key = 'epoch'",
				next,
			);
			reconcileAll(fixture);
			expect(vectors(fixture, ID)).toEqual([
				{
					vector_id: vectorIdOf(ID, 1),
					rev: 1,
					desired: "absent",
					obligation_generation: 2,
					reconcile_state: "open",
				},
				{
					vector_id: memoryVectorId({
						environment: TEXT_FIXTURE_MEMORY_ENVIRONMENT,
						scope: PROJECT,
						memoryId: ID,
						epoch: next,
						rev: 1,
						modelGeneration: 1,
					}),
					rev: 1,
					desired: "present",
					obligation_generation: 1,
					reconcile_state: "open",
				},
			]);
			expect(registry(fixture)).toMatchObject([{ epoch: next, rev: 1 }]);
			expect(marker(fixture)).toMatchObject({
				epoch: next,
				version: MEMORY_PROJECTION_VERSION,
				cursor: null,
			});
		});
	});
});

describe("memory projection repair", () => {
	it("reconciles again after pilot writes made while the flag was off", async () => {
		let enabled = true;
		await withTextStore(
			async (fixture) => {
				seedProjects(fixture);
				seedLedger(fixture, { memoryId: ID, path: HEAD });
				seedLedger(fixture, { memoryId: ID2, path: HEAD2 });
				await put(fixture, HEAD, noteText());
				await put(
					fixture,
					HEAD2,
					noteText({ memoryId: ID2, learning: "Two." }),
				);
				reconcileAll(fixture);
				await put(fixture, HEAD, noteText({ learning: "Before." }));
				expect(fixture.coordinator.memoryReconcilePending()).toBe(false);
				enabled = false;
				await put(fixture, HEAD, noteText({ learning: "Edited." }));
				await remove(fixture, HEAD2);
				enabled = true;
				restartProjection(fixture);
				expect(fixture.coordinator.memoryReconcilePending()).toBe(true);
				reconcileAll(fixture);
				expect(fixture.coordinator.memoryReconcilePending()).toBe(false);
				expect(registry(fixture)).toMatchObject([
					{ memory_id: ID, rev: 3, conclusion: "Edited." },
				]);
				expect(ledger(fixture, ID2)).toMatchObject({ state: "retired" });
			},
			undefined,
			undefined,
			undefined,
			{ projection: (now) => testMemoryProjection(now, () => enabled) },
		);
	});

	it("records a projection error for one bad path and retries the reconcile later", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			const paths = [ID, ID2, ID3].map((id) => `${PROJECT_DIR}${id}.md`);
			for (const path of paths) await put(fixture, path, "unbound");
			fixture.storage.sql.exec("DELETE FROM memory_issues");
			const original = Reflect.get(fixture.projection, "reprojectPath");
			Reflect.set(
				fixture.projection,
				"reprojectPath",
				function (this: MemoryProjection, tx: VaultTransaction, path: string) {
					if (path === paths[1]) throw new Error("bad path");
					return original.call(this, tx, path);
				},
			);
			reconcileAll(fixture);
			expect(marker(fixture)?.cursor).not.toBeNull();
			expect(fixture.coordinator.memoryReconcilePending()).toBe(true);
			expect(openIssues(fixture)).toEqual([
				["unbound", PROJECT, paths[0]],
				["projection_error", null, paths[1]],
				["unbound", PROJECT, paths[2]],
			]);
			Reflect.set(fixture.projection, "reprojectPath", original);
			reconcileAll(fixture);
			expect(marker(fixture)?.cursor).toBeNull();
			expect([...openIssues(fixture)].sort()).toEqual([
				["unbound", PROJECT, paths[0]],
				["unbound", PROJECT, paths[1]],
				["unbound", PROJECT, paths[2]],
			]);
		});
	});

	it("orders reconcile pages by UTF-8 bytes", async () => {
		await withTextStore(async (fixture) => {
			const folder = `${MEMORY_PILOT_ROOT}notes/`;
			for (let index = 0; index < 14; index += 1)
				await put(
					fixture,
					`${folder}a-${String(index).padStart(2, "0")}.md`,
					"x",
				);
			const bmp = `${folder}x～.md`;
			const astral = `${folder}x\u{1F600}.md`;
			await put(fixture, astral, "x");
			await put(fixture, bmp, "x");
			expect(fixture.coordinator.reconcileMemoryBatch()).toBe(true);
			expect(marker(fixture)?.cursor).toBe(astral);
		});
	});

	it("gives an unbound issue its scope after the project is enrolled", async () => {
		await withTextStore(async (fixture) => {
			const path = `${MEMORY_PILOT_ROOT}repos/github.com/org/new/${ID}.md`;
			await put(fixture, path, noteText());
			reconcileAll(fixture);
			expect(openIssues(fixture)).toEqual([["unbound", null, path]]);
			const authority = new SqliteMemoryAuthority(
				fixture.storage,
				() => 20_000,
				() => "c".repeat(32),
			);
			expect(
				authority.enroll({
					owner_subject: "owner",
					client_id: "client",
					consent_id: "0193b8a2-7c4e-7d10-8f00-0000000000c1",
					role: "adapter",
					remote: "https://github.com/org/new.git",
					project: { kind: "new" },
				}),
			).toEqual({ ok: true, project_id: "c".repeat(32) });
			expect(marker(fixture)).toBeUndefined();
			reconcileAll(fixture);
			expect(openIssues(fixture)).toEqual([["unbound", "c".repeat(32), path]]);
		});
	});

	it("retires vectors of another epoch in bounded, resumable batches", async () => {
		await withTextStore(async (fixture) => {
			const old = "0".repeat(32);
			for (let index = 0; index < 100; index += 1)
				fixture.storage.sql.exec(
					"INSERT INTO memory_vector_state (vector_id, scope, memory_id, epoch, rev, model_generation, desired, obligation_generation, inflight_ops, uncertain_ops, confirmed_state, reconcile_state, updated_at) VALUES (?, ?, ?, ?, 1, 1, 'present', 1, 0, 0, 'present', 'settled', 1)",
					`old-${String(index).padStart(3, "0")}`,
					PROJECT,
					ID,
					old,
				);
			/** Count the present vectors of the old epoch. */
			const presentOld = () =>
				fixture.storage.sql
					.exec<{ n: number }>(
						"SELECT COUNT(*) AS n FROM memory_vector_state WHERE desired = 'present' AND epoch = ?",
						old,
					)
					.one().n;
			expect(fixture.coordinator.reconcileMemoryBatch()).toBe(true);
			expect(presentOld()).toBe(100 - MEMORY_EPOCH_SWEEP_BATCH);
			reconcileAll(fixture);
			expect(presentOld()).toBe(0);
			expect(marker(fixture)?.cursor).toBeNull();
		});
	});

	it("resolves the overflow issue when the open count drops below the cap", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			for (let index = 0; index < MEMORY_ISSUES_OPEN_MAX - 1; index += 1)
				fixture.storage.sql.exec(
					"INSERT INTO memory_issues (issue_id, kind, scope, subject, state, created_at, resolved_at) VALUES (?, 'unbound', NULL, ?, 'open', 1, NULL)",
					`seed-${String(index).padStart(4, "0")}`,
					`seed-${index}`,
				);
			await put(fixture, HEAD, "unbound");
			await put(fixture, HEAD2, "unbound");
			expect(
				openIssues(fixture).filter(([kind]) => kind === "issue_overflow"),
			).toHaveLength(1);
			await remove(fixture, HEAD);
			expect(
				openIssues(fixture).filter(([kind]) => kind === "issue_overflow"),
			).toEqual([]);
		});
	});
});

describe("memory projection repair requests and watermark cost", () => {
	it("requests a repair after a projection throw but not after a capacity skip", async () => {
		let fail = true;
		let size = 0;
		await withTextStore(
			async (fixture) => {
				seedProjects(fixture);
				await put(fixture, HEAD, "unbound");
				expect(fixture.coordinator.takeMemoryRepairRequest()).toBe(true);
				expect(fixture.coordinator.takeMemoryRepairRequest()).toBe(false);
				fail = false;
				await put(fixture, HEAD2, "unbound");
				expect(fixture.coordinator.takeMemoryRepairRequest()).toBe(false);
				size = LIMITS.databaseLimitBytes;
				await remove(fixture, HEAD2);
				expect(isLive(fixture, HEAD2)).toBe(false);
				expect(fixture.coordinator.takeMemoryRepairRequest()).toBe(false);
			},
			undefined,
			undefined,
			LIMITS,
			{
				wrapStorage: (storage) => withDatabaseSize(storage, () => size),
				projection: (now) => {
					const projection = testMemoryProjection(now);
					const original = projection.afterFileChange.bind(projection);
					projection.afterFileChange = (tx, change) => {
						original(tx, change);
						if (fail) throw new Error("injected projection failure");
					};
					return projection;
				},
			},
		);
	});

	it("moves the watermark to the write sequence without a range scan after the first check", async () => {
		const queries: string[] = [];
		const logger: Logger = { logQuery: (query) => queries.push(query) };
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			reconcileAll(fixture);
			expect(fixture.coordinator.memoryReconcilePending()).toBe(false);
			queries.length = 0;
			await put(fixture, HEAD, "unbound");
			await put(fixture, `${MEMORY_PILOT_ROOT}notes/n.md`, "x");
			expect(queries.filter((query) => /max\(/i.test(query))).toEqual([]);
			const seq = fixture.storage.sql
				.exec<{ seq: number }>(
					"SELECT seq FROM files WHERE path = ?",
					`${MEMORY_PILOT_ROOT}notes/n.md`,
				)
				.one().seq;
			expect(marker(fixture)?.seq).toBe(seq);
			expect(fixture.coordinator.memoryReconcilePending()).toBe(false);
		}, logger);
	});

	it("keeps a stale watermark found by the first check until reconcile finishes", async () => {
		let enabled = true;
		await withTextStore(
			async (fixture) => {
				seedProjects(fixture);
				reconcileAll(fixture);
				enabled = false;
				await put(fixture, HEAD, "unbound while off");
				enabled = true;
				restartProjection(fixture);
				expect(fixture.coordinator.memoryReconcilePending()).toBe(true);
				await put(fixture, HEAD2, "unbound");
				expect(fixture.coordinator.memoryReconcilePending()).toBe(true);
				reconcileAll(fixture);
				expect([...openIssues(fixture)].sort()).toEqual([
					["unbound", PROJECT, HEAD],
					["unbound", PROJECT, HEAD2],
				]);
			},
			undefined,
			undefined,
			undefined,
			{ projection: (now) => testMemoryProjection(now, () => enabled) },
		);
	});
});

describe("memory recall over the live projection", () => {
	/** Recall identity of the fixture grant, bound to {@link PROJECT}. */
	const RECALLER = {
		client_id: "recall-client",
		grant_id: "recall-grant",
		scopes: ["memory:recall" as const],
	};

	/** Enroll a recall grant on {@link PROJECT} with an active pinned alias. */
	function seedRecallGrant(fixture: TextStoreFixture): void {
		const sql = fixture.storage.sql;
		sql.exec(
			"INSERT INTO memory_aliases VALUES ('github.com/org/repo', ?, 'github.com/org/repo', 'active', 1, 1, NULL)",
			PROJECT,
		);
		sql.exec(
			"INSERT INTO memory_enrollments VALUES ('consent-r', ?, 'owner', 'recall', ?, 'github.com/org/repo', 1, 1)",
			RECALLER.client_id,
			PROJECT,
		);
		sql.exec(
			"INSERT INTO memory_grants VALUES (?, ?, 'consent-r', 1, NULL)",
			RECALLER.grant_id,
			RECALLER.client_id,
		);
	}

	/** Turn counter of {@link recall}. Each recall uses a new turn, 61 seconds later. */
	let turn = 0;
	/**
	 * Recall `query` in a new turn as the fixture grant. Returns one array of memory ID, ETag
	 * and conclusion per snippet. A refusal fails the test.
	 */
	async function recall(fixture: TextStoreFixture, query = "worker runtime") {
		turn += 1;
		const reply = await new SqliteMemoryRecall(fixture.storage, {
			projection: fixture.projection,
			now: () => 1_000_000 + turn * 61_000,
		}).recall(RECALLER, { query, session: "session-0001", turn }, true);
		if (reply.status !== 200) throw new Error(JSON.stringify(reply));
		const body = reply.body as {
			snippets: { memory_id: string; etag: string; conclusion: string }[];
		};
		return body.snippets.map((s) => [s.memory_id, s.etag, s.conclusion]);
	}

	/** Bound projects, the recall grant and one current head at {@link HEAD}. */
	async function seedHead(fixture: TextStoreFixture): Promise<void> {
		seedProjects(fixture);
		seedRecallGrant(fixture);
		seedLedger(fixture, { memoryId: ID, path: HEAD });
		await put(fixture, HEAD, noteText());
	}

	it("returns the live revision after an edit", async () => {
		await withTextStore(async (fixture) => {
			await seedHead(fixture);
			expect(await recall(fixture)).toEqual([
				[ID, formatETag(TEXT_FIXTURE_EPOCH, 1), NOTE.learning],
			]);
			await put(
				fixture,
				HEAD,
				noteText({ learning: "Use the Workers runtime again." }),
			);
			expect(await recall(fixture)).toEqual([
				[
					ID,
					formatETag(TEXT_FIXTURE_EPOCH, 2),
					"Use the Workers runtime again.",
				],
			]);
		});
	});

	it("keeps an ineligible revision out of the vector index but in literal recall", async () => {
		await withTextStore(async (fixture) => {
			await seedHead(fixture);
			expect(vectors(fixture, ID).map((row) => row.desired)).toEqual([
				"present",
			]);
			const secret = "Use the Workers runtime with AKIAABCDEFGHIJKLMNOP here.";
			await put(fixture, HEAD, noteText({ learning: secret }));
			expect(vectors(fixture, ID).map((row) => [row.rev, row.desired])).toEqual(
				[[1, "absent"]],
			);
			expect(openIssues(fixture)).toEqual([["invalid", PROJECT, ID]]);
			expect(await recall(fixture)).toEqual([
				[ID, formatETag(TEXT_FIXTURE_EPOCH, 2), secret],
			]);
			await put(
				fixture,
				HEAD,
				noteText({ learning: "Use the Workers runtime again." }),
			);
			expect(vectors(fixture, ID).map((row) => [row.rev, row.desired])).toEqual(
				[
					[1, "absent"],
					[3, "present"],
				],
			);
			expect(openIssues(fixture)).toEqual([]);
		});
	});

	it("returns nothing after a delete, and a restore does not bring it back", async () => {
		await withTextStore(async (fixture) => {
			await seedHead(fixture);
			await remove(fixture, HEAD);
			expect(await recall(fixture)).toEqual([]);
			await restore(fixture, HEAD, 1, "restore-key-0002");
			expect(await recall(fixture)).toEqual([]);
		});
	});

	it("returns nothing for a misnamed rename and the new revision after a rename back", async () => {
		await withTextStore(async (fixture) => {
			await seedHead(fixture);
			await rename(fixture, HEAD, HEAD2);
			expect(await recall(fixture)).toEqual([]);
			await rename(fixture, HEAD2, HEAD);
			expect(await recall(fixture)).toEqual([
				[ID, formatETag(TEXT_FIXTURE_EPOCH, 3), NOTE.learning],
			]);
		});
	});

	it("never returns a head of another project", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedRecallGrant(fixture);
			seedLedger(fixture, {
				memoryId: ID2,
				path: `${OTHER_DIR}${ID2}.md`,
				scope: OTHER_PROJECT,
			});
			await put(
				fixture,
				`${OTHER_DIR}${ID2}.md`,
				noteText({ memoryId: ID2, scope: OTHER_PROJECT }),
			);
			expect(registry(fixture)).toHaveLength(1);
			expect(await recall(fixture)).toEqual([]);
		});
	});

	describe("memory vector indexer", () => {
		/** Shared clock of the projection and the indexer. */
		let clockNow = 10_000;

		/** Move the shared clock of the fixture and the indexer to `value`. */
		function setClock(fixture: TextStoreFixture, value: number): void {
			clockNow = value;
			fixture.setNow(value);
		}

		/**
		 * Indexer of one fixture with fake semantic ports, a 20 ms call wait and no batch time limit.
		 * `options` replaces the call wait or sets a batch time limit.
		 */
		function indexer(
			fixture: TextStoreFixture,
			semantic: ReturnType<typeof fakeSemantic>,
			options: {
				callTimeoutMs?: number;
				batchTimeMs?: number;
				callRisk?: MemoryCallRisk;
			} = {},
		): SqliteMemoryIndexer {
			return new SqliteMemoryIndexer(fixture.storage, {
				projection: fixture.projection,
				semantic: semantic.ports,
				now: () => clockNow,
				instanceId: "instance-a",
				callRisk: options.callRisk,
				callTimeoutMs: options.callTimeoutMs ?? 20,
				batchTimeMs: options.batchTimeMs,
			});
		}

		/** Put one more project head for {@link ID2} through the real coordinator. */
		async function seedSecondHead(fixture: TextStoreFixture): Promise<void> {
			seedLedger(fixture, { memoryId: ID2, path: HEAD2 });
			await put(
				fixture,
				HEAD2,
				noteText({ memoryId: ID2, learning: "Pin the Bun version." }),
			);
		}

		/** Ledger rows as `[kind, state]`. */
		function ledgerCalls(fixture: TextStoreFixture) {
			return fixture.storage.sql
				.exec<{ kind: string; state: string }>(
					"SELECT kind, state FROM memory_external_calls ORDER BY started_at, call_id",
				)
				.toArray()
				.map((row) => [row.kind, row.state]);
		}

		/** Outbox row of one vector ID as `[desired, obligation_generation, reconcile_state]`. */
		function outboxRow(fixture: TextStoreFixture, vectorId: string) {
			const row = vectors(fixture, ID).find((v) => v.vector_id === vectorId);
			return (
				row && [row.desired, row.obligation_generation, row.reconcile_state]
			);
		}

		/** Move the vault to `epoch` and run the memory reconcile to its end. */
		function changeEpoch(fixture: TextStoreFixture, epoch: string): void {
			fixture.storage.sql.exec(
				"UPDATE meta SET value = ? WHERE key = 'epoch'",
				epoch,
			);
			reconcileAll(fixture);
		}

		/** Set the owner semantic budget. */
		function setBudget(fixture: TextStoreFixture, daily = 100, monthly = 1000) {
			fixture.storage.sql.exec(
				"INSERT INTO memory_semantic_budget VALUES (1, ?, ?, 1) ON CONFLICT(singleton) DO UPDATE SET daily_recalls = excluded.daily_recalls, monthly_recalls = excluded.monthly_recalls",
				daily,
				monthly,
			);
		}

		/**
		 * Hybrid recall of the Spanish query "pruebas", which matches no literal word of the
		 * fixture note. Returns `[memory_id, etag]` per snippet and the semantic coverage.
		 */
		async function hybridRecall(
			fixture: TextStoreFixture,
			semantic: ReturnType<typeof fakeSemantic>,
		) {
			turn += 1;
			const reply = await new SqliteMemoryRecall(fixture.storage, {
				projection: fixture.projection,
				now: () => 1_000_000 + turn * 61_000,
				semantic: semantic.ports,
				instanceId: "instance-a",
			}).recall(
				RECALLER,
				{ query: "pruebas", session: "session-0001", turn },
				true,
			);
			if (reply.status !== 200) throw new Error(JSON.stringify(reply));
			const body = reply.body as {
				snippets: { memory_id: string; etag: string }[];
				semantic_coverage: string;
			};
			return {
				snippets: body.snippets.map((s) => [s.memory_id, s.etag]),
				semantic: body.semantic_coverage,
			};
		}

		/** Run 8 batches. A batch without due work changes nothing. */
		async function drain(run: SqliteMemoryIndexer): Promise<void> {
			for (let batch = 0; batch < 8; batch += 1) await run.runBatch();
		}

		/** Wait `ms` milliseconds of real time, so a slow fake call can settle. */
		function wait(ms: number): Promise<void> {
			return new Promise((resolve) => setTimeout(resolve, ms));
		}

		/** Every outbox row as `[rev, desired, reconcile_state]`. */
		function outbox(fixture: TextStoreFixture) {
			return vectors(fixture, ID).map((row) => [
				row.rev,
				row.desired,
				row.reconcile_state,
			]);
		}

		it("publishes the live revision with identity metadata only", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				await drain(indexer(fixture, semantic));
				expect(semantic.index.ids()).toEqual([vectorIdOf(ID, 1)]);
				expect(
					semantic.index.calls.filter((call) => call.method === "upsert"),
				).toEqual([
					{
						method: "upsert",
						detail: [
							{
								vectorId: vectorIdOf(ID, 1),
								namespace: PROJECT,
								metadata: { memory_id: ID, rev: 1, epoch: TEXT_FIXTURE_EPOCH },
							},
						],
					},
				]);
				expect(semantic.embedder.calls).toEqual([
					[`${NOTE.condition}\n${NOTE.learning}`],
				]);
				expect(outbox(fixture)).toEqual([[1, "present", "settled"]]);
				expect(await hybridRecall(fixture, semantic)).toEqual({
					snippets: [[ID, formatETag(TEXT_FIXTURE_EPOCH, 1)]],
					semantic: "complete",
				});
			});
		});

		it("finds a record whose vector the index accepted but does not serve yet", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				semantic.index.servesUpserts = false;
				await drain(indexer(fixture, semantic));
				expect(await semantic.index.getByIds([vectorIdOf(ID, 1)])).toHaveLength(
					1,
				);
				const found = {
					snippets: [[ID, formatETag(TEXT_FIXTURE_EPOCH, 1)]],
					semantic: "complete",
				};
				expect(await hybridRecall(fixture, semantic)).toEqual(found);
				semantic.index.serveAll();
				expect(await hybridRecall(fixture, semantic)).toEqual(found);
			});
		});

		/** Local vector rows as `[memory_id, vector_id, epoch, rev]`. */
		function localRows(fixture: TextStoreFixture) {
			return fixture.storage.sql
				.exec(
					"SELECT memory_id, vector_id, epoch, rev FROM memory_local_vectors ORDER BY memory_id",
				)
				.toArray()
				.map((row) => Object.values(row));
		}

		/** A settled head with a local vector, in an index that serves no upsert. */
		async function lagging(fixture: TextStoreFixture) {
			setClock(fixture, 10_000);
			await seedHead(fixture);
			setBudget(fixture);
			const semantic = fakeSemantic();
			semantic.index.servesUpserts = false;
			await drain(indexer(fixture, semantic));
			expect(localRows(fixture)).toEqual([
				[ID, vectorIdOf(ID, 1), TEXT_FIXTURE_EPOCH, 1],
			]);
			return semantic;
		}

		it("gives no local hit after an edit until the new revision has its vector", async () => {
			await withTextStore(async (fixture) => {
				const semantic = await lagging(fixture);
				await put(
					fixture,
					HEAD,
					noteText({ learning: "Run the tests twice." }),
				);
				expect(localRows(fixture)).toEqual([]);
				expect((await hybridRecall(fixture, semantic)).snippets).toEqual([]);
				await drain(indexer(fixture, semantic));
				expect((await hybridRecall(fixture, semantic)).snippets).toEqual([
					[ID, formatETag(TEXT_FIXTURE_EPOCH, 2)],
				]);
			});
		});

		it.each([
			["a delete", (fixture: TextStoreFixture) => remove(fixture, HEAD)],
			[
				"a misnamed rename",
				(fixture: TextStoreFixture) => rename(fixture, HEAD, HEAD2),
			],
			[
				"an ineligible edit",
				(fixture: TextStoreFixture) =>
					put(
						fixture,
						HEAD,
						noteText({
							learning: `Use the token ghp_${"a1B2".repeat(9)} for the tests.`,
						}),
					),
			],
			[
				"a capture replacement",
				async (fixture: TextStoreFixture) => {
					drizzle(fixture.storage, { schema: vaultSchema }).transaction((tx) =>
						expect(fixture.projection.supersedeHead(tx, PROJECT, ID)).toBe(
							true,
						),
					);
				},
			],
		])(
			"deletes the local vector in the commit of %s",
			async (_case, change) => {
				await withTextStore(async (fixture) => {
					const semantic = await lagging(fixture);
					await change(fixture);
					expect(localRows(fixture)).toEqual([]);
					expect((await hybridRecall(fixture, semantic)).snippets).toEqual([]);
				});
			},
		);

		it("keeps the local vector when the projection reads an unchanged record again", async () => {
			await withTextStore(async (fixture) => {
				const semantic = await lagging(fixture);
				const before = localRows(fixture);
				fixture.storage.sql.exec(
					"DELETE FROM meta WHERE key = 'memory_projection'",
				);
				reconcileAll(fixture);
				expect(localRows(fixture)).toEqual(before);
				expect(outbox(fixture)).toEqual([[1, "present", "settled"]]);
				expect((await hybridRecall(fixture, semantic)).snippets).toHaveLength(
					1,
				);
			});
		});

		it("deletes the local vector of an old-epoch record that no file projects again", async () => {
			await withTextStore(async (fixture) => {
				await lagging(fixture);
				fixture.storage.sql.exec(
					`INSERT INTO memory_vector_state (vector_id, scope, memory_id, epoch, rev, model_generation, desired, obligation_generation, inflight_ops, uncertain_ops, confirmed_state, reconcile_state, updated_at)
					VALUES ('orphan', ?, ?, ?, 1, 1, 'present', 1, 0, 0, 'present', 'settled', 1)`,
					PROJECT,
					ID2,
					TEXT_FIXTURE_EPOCH,
				);
				fixture.storage.sql.exec(
					"INSERT INTO memory_local_vectors SELECT scope, ?, 'orphan', epoch, rev, model_generation, vector FROM memory_local_vectors",
					ID2,
				);
				expect(localRows(fixture)).toHaveLength(2);
				changeEpoch(fixture, "fedcba9876543210fedcba9876543210");
				expect(localRows(fixture)).toEqual([]);
			});
		});

		it("reports trouble for an empty embedding reply and keeps the row open", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				semantic.embedder.embed = async () => [];
				expect(await indexer(fixture, semantic).runBatch()).toMatchObject({
					trouble: true,
				});
				expect(localRows(fixture)).toEqual([]);
				expect(semantic.index.calls).toEqual([]);
				expect(outbox(fixture)).toEqual([[1, "present", "open"]]);
			});
		});

		it("gives no local hit for an old epoch, before and after the epoch sweep", async () => {
			await withTextStore(async (fixture) => {
				const semantic = await lagging(fixture);
				fixture.storage.sql.exec(
					"UPDATE meta SET value = 'fedcba9876543210fedcba9876543210' WHERE key = 'epoch'",
				);
				expect((await hybridRecall(fixture, semantic)).snippets).toEqual([]);
				reconcileAll(fixture);
				expect(localRows(fixture)).toEqual([]);
				expect((await hybridRecall(fixture, semantic)).snippets).toEqual([]);
			});
		});

		it("stores no local vector for a record retired during its embedding", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				semantic.embedder.behavior = { delayMs: 30 };
				const batch = indexer(fixture, semantic, {
					callTimeoutMs: 1_000,
				}).runBatch();
				await wait(5);
				await remove(fixture, HEAD);
				await batch;
				expect(localRows(fixture)).toEqual([]);
			});
		});

		it.each([
			["fails", { mode: "fail" as const }],
			["is late", { mode: "never" as const }],
		])("finds the record when its upsert %s", async (_case, behavior) => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				semantic.index.upsertBehavior = behavior;
				expect(await indexer(fixture, semantic).runBatch()).toMatchObject({
					trouble: true,
				});
				expect(outbox(fixture)).toEqual([[1, "present", "open"]]);
				expect((await hybridRecall(fixture, semantic)).snippets).toEqual([
					[ID, formatETag(TEXT_FIXTURE_EPOCH, 1)],
				]);
			});
		});

		it("counts one embedding per indexed record and one unit per recall, without an index query", async () => {
			await withTextStore(async (fixture) => {
				const semantic = await lagging(fixture);
				await hybridRecall(fixture, semantic);
				expect(
					fixture.storage.sql
						.exec(
							"SELECT sum(recalls) AS recalls, sum(embeddings) AS embeddings, sum(queried_dimensions) AS queried, sum(stored_dimensions) AS stored FROM memory_semantic_use WHERE period LIKE 'month:%'",
						)
						.one(),
				).toEqual({ recalls: 1, embeddings: 1, queried: 0, stored: 1_024 });
				expect(semantic.embedder.calls).toHaveLength(2);
				expect(ledgerCalls(fixture)).toEqual([]);
			});
		});

		describe("records without a local vector", () => {
			/** A settled head without a local vector, as before schema 20, and its ports. */
			async function oldRecord(fixture: TextStoreFixture) {
				const semantic = await lagging(fixture);
				semantic.index.serveAll();
				fixture.storage.sql.exec("DELETE FROM memory_local_vectors");
				semantic.embedder.calls.length = 0;
				semantic.index.calls.length = 0;
				return semantic;
			}

			/** Insert `count` more current records with a settled vector and no local vector. */
			function seedOldRecords(fixture: TextStoreFixture, count: number): void {
				for (let n = 0; n < count; n += 1) {
					fixture.storage.sql.exec(
						"INSERT INTO memory_registry SELECT scope, ?, ?, epoch, rev, kind, condition, conclusion, updated_at FROM memory_registry WHERE memory_id = ?",
						`old-${n}`,
						`old-${n}.md`,
						ID,
					);
					fixture.storage.sql.exec(
						"INSERT INTO memory_vector_state SELECT ?, scope, ?, epoch, rev, model_generation, desired, obligation_generation, inflight_ops, uncertain_ops, confirmed_state, reconcile_state, updated_at FROM memory_vector_state WHERE memory_id = ?",
						`vector-${n}`,
						`old-${n}`,
						ID,
					);
				}
			}

			/** Fill the project scope with the local vectors of 128 other records. */
			function fillScope(
				fixture: TextStoreFixture,
				semantic: ReturnType<typeof fakeSemantic>,
			): Promise<void> {
				return semantic.embedder.embed(["tests"]).then(([values]) => {
					semantic.embedder.calls.length = 0;
					for (let n = 0; n < 128; n += 1)
						fixture.storage.sql.exec(
							"INSERT INTO memory_local_vectors VALUES (?, ?, ?, ?, 1, 1, ?)",
							PROJECT,
							`other-${n}`,
							`other-${n}`,
							TEXT_FIXTURE_EPOCH,
							new Uint8Array(Float32Array.from(values ?? []).buffer),
						);
				});
			}

			it("get one, and the next recall makes no index query", async () => {
				await withTextStore(async (fixture) => {
					const semantic = await oldRecord(fixture);
					const found = {
						snippets: [[ID, formatETag(TEXT_FIXTURE_EPOCH, 1)]],
						semantic: "complete",
					};
					/** Count of the index queries up to now. */
					const queries = () =>
						semantic.index.calls.filter((call) => call.method === "query")
							.length;
					expect(await hybridRecall(fixture, semantic)).toEqual(found);
					expect(queries()).toBe(1);
					expect(await indexer(fixture, semantic).runBatch()).toEqual({
						dueAt: null,
						trouble: false,
					});
					expect(localRows(fixture)).toEqual([
						[ID, vectorIdOf(ID, 1), TEXT_FIXTURE_EPOCH, 1],
					]);
					expect(outbox(fixture)).toEqual([[1, "present", "settled"]]);
					expect(await hybridRecall(fixture, semantic)).toEqual(found);
					expect(queries()).toBe(1);
				});
			});

			it("wait without a provider call while the scope is full, and get one when it has room", async () => {
				await withTextStore(async (fixture) => {
					const semantic = await oldRecord(fixture);
					await fillScope(fixture, semantic);
					const run = indexer(fixture, semantic);
					expect(run.hasFillWork()).toBe(false);
					await drain(run);
					expect(await run.runBatch()).toEqual({ dueAt: null, trouble: false });
					expect(semantic.embedder.calls).toEqual([]);
					expect(outboxRow(fixture, vectorIdOf(ID, 1))).toEqual([
						"present",
						1,
						"settled",
					]);
					fixture.storage.sql.exec(
						"DELETE FROM memory_local_vectors WHERE memory_id = 'other-0'",
					);
					await drain(run);
					expect(semantic.embedder.calls).toHaveLength(1);
					expect(localRows(fixture)).toContainEqual([
						ID,
						vectorIdOf(ID, 1),
						TEXT_FIXTURE_EPOCH,
						1,
					]);
				});
			});

			it("open no more rows than the scope has room for", async () => {
				await withTextStore(async (fixture) => {
					const semantic = await oldRecord(fixture);
					seedOldRecords(fixture, 2);
					await fillScope(fixture, semantic);
					fixture.storage.sql.exec(
						"DELETE FROM memory_local_vectors WHERE memory_id = 'other-0'",
					);
					await drain(indexer(fixture, semantic));
					expect(semantic.embedder.calls).toHaveLength(1);
				});
			});

			it("try only once when the vector has no direction, also in a new instance", async () => {
				await withTextStore(async (fixture) => {
					const semantic = await oldRecord(fixture);
					let embeddings = 0;
					semantic.embedder.embed = async () => {
						embeddings += 1;
						return [Array.from({ length: 1_024 }, () => 0)];
					};
					expect(indexer(fixture, semantic).hasFillWork()).toBe(true);
					await drain(indexer(fixture, semantic));
					expect(indexer(fixture, semantic).hasFillWork()).toBe(false);
					await drain(indexer(fixture, semantic));
					expect(embeddings).toBe(1);
					expect(localRows(fixture)).toEqual([]);
					expect(outbox(fixture)).toEqual([[1, "present", "settled"]]);
				});
			});

			it.each([
				[
					"the eligibility policy refuses it",
					`UPDATE memory_registry SET conclusion = 'Use ghp_${"a1B2".repeat(9)} here.'`,
				],
				[
					"its epoch is not current",
					"UPDATE meta SET value = 'fedcba9876543210fedcba9876543210' WHERE key = 'epoch'",
				],
				[
					"the registry has a later revision",
					"UPDATE memory_registry SET rev = 2",
				],
			])("stay closed when %s", async (_case, change) => {
				await withTextStore(async (fixture) => {
					const semantic = await oldRecord(fixture);
					fixture.storage.sql.exec(change);
					await drain(indexer(fixture, semantic));
					expect(semantic.embedder.calls).toEqual([]);
					expect(outbox(fixture)).toEqual([[1, "present", "settled"]]);
				});
			});

			it("are found from the registry, not from the retired outbox rows", async () => {
				await withTextStore(async (fixture) => {
					await oldRecord(fixture);
					fixture.storage.sql.exec(
						"WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000) INSERT INTO memory_vector_state SELECT 'gone-' || i, scope, 'gone-' || i, epoch, rev, model_generation, 'absent', 2, 0, 0, 'absent', 'settled', 1 FROM memory_vector_state, n",
					);
					const exec = fixture.storage.sql.exec.bind(fixture.storage.sql);
					let rowsRead = 0;
					const gaps = drizzle(fixture.storage, {
						schema: vaultSchema,
						logger: {
							logQuery: (query, params) => {
								const cursor = exec(query, ...params);
								cursor.toArray();
								rowsRead += cursor.rowsRead;
							},
						},
					}).transaction((tx) => findLocalVectorGaps(tx, 8, () => true));
					expect(gaps).toEqual([vectorIdOf(ID, 1)]);
					expect(rowsRead).toBeGreaterThan(0);
					expect(rowsRead).toBeLessThan(50);
				});
			});

			it("stay retired when the record is deleted during the step", async () => {
				await withTextStore(async (fixture) => {
					const semantic = await oldRecord(fixture);
					semantic.embedder.behavior = { delayMs: 30 };
					const run = indexer(fixture, semantic, { callTimeoutMs: 1_000 });
					const batch = run.runBatch();
					await wait(5);
					expect(semantic.embedder.calls).toHaveLength(1);
					await remove(fixture, HEAD);
					await batch;
					await drain(run);
					expect(localRows(fixture)).toEqual([]);
					expect(outbox(fixture)).toEqual([[1, "absent", "settled"]]);
					expect(semantic.index.ids()).toEqual([]);
					expect((await hybridRecall(fixture, semantic)).snippets).toEqual([]);
				});
			});

			it("take eight places per batch, and the work continues", async () => {
				await withTextStore(async (fixture) => {
					const semantic = await oldRecord(fixture);
					seedOldRecords(fixture, 9);
					const run = indexer(fixture, semantic);
					expect(await run.runBatch()).toEqual({
						dueAt: clockNow,
						trouble: false,
					});
					expect(semantic.embedder.calls).toHaveLength(8);
					expect(await run.runBatch()).toEqual({ dueAt: null, trouble: false });
					expect(semantic.embedder.calls).toHaveLength(10);
					expect(localRows(fixture)).toHaveLength(10);
				});
			});

			it("go after a new record, also when an earlier try failed", async () => {
				await withTextStore(async (fixture) => {
					const semantic = await oldRecord(fixture);
					const old = `${NOTE.condition}\n${NOTE.learning}`;
					const fresh = `${NOTE.condition}\nPin the Bun version.`;
					semantic.embedder.behavior = { mode: "fail" };
					expect(await indexer(fixture, semantic).runBatch()).toMatchObject({
						trouble: true,
					});
					expect(outbox(fixture)).toEqual([[1, "present", "open"]]);
					setClock(fixture, 20_000);
					await seedSecondHead(fixture);
					semantic.embedder.behavior = {};
					await indexer(fixture, semantic).runBatch();
					expect(semantic.embedder.calls).toEqual([[old], [fresh], [old]]);
					expect(localRows(fixture)).toHaveLength(2);
				});
			});

			it("wait for the next day with a spent budget, with eight open rows at most", async () => {
				await withTextStore(async (fixture) => {
					const semantic = await oldRecord(fixture);
					seedOldRecords(fixture, 20);
					setBudget(fixture, 1);
					const run = indexer(fixture, semantic);
					for (let batch = 0; batch < 3; batch += 1)
						expect(await run.runBatch()).toEqual({
							dueAt: 24 * 60 * 60_000,
							trouble: false,
						});
					expect(semantic.embedder.calls).toEqual([]);
					expect(
						fixture.storage.sql
							.exec(
								"SELECT count(*) AS n FROM memory_vector_state WHERE reconcile_state = 'open'",
							)
							.one(),
					).toEqual({ n: 8 });
				});
			});
		});

		it("lets a new record pass deletes that the index still shows, without a delete loop", async () => {
			await withTextStore(async (fixture) => {
				const now = 10_000 + 11 * 60_000;
				setClock(fixture, now);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				for (let n = 0; n < 8; n += 1)
					fixture.storage.sql.exec(
						`INSERT INTO memory_vector_state (vector_id, scope, memory_id, epoch, rev, model_generation, desired, obligation_generation, inflight_ops, uncertain_ops, confirmed_state, reconcile_state, updated_at)
						VALUES (?, ?, ?, ?, 1, 1, 'absent', 2, 0, 1, 'present', 'open', 10000)`,
						`shown-${n}`,
						PROJECT,
						`0193b8a2-7c4e-7d10-8f00-00000000040${n}`,
						TEXT_FIXTURE_EPOCH,
					);
				semantic.index.getByIds = async (ids) => [...ids];
				const run = indexer(fixture, semantic);
				expect(await run.runBatch()).toEqual({ dueAt: now, trouble: false });
				expect(localRows(fixture)).toEqual([]);
				// The shown rows wait again, so the next batch reaches the new record.
				expect(await run.runBatch()).toEqual({
					dueAt: now + 10 * 60_000,
					trouble: false,
				});
				expect(localRows(fixture)).toHaveLength(1);
				expect(
					semantic.index.calls.filter((call) => call.method === "deleteByIds"),
				).toHaveLength(8);
			});
		});

		it("replaces the vector after an edit and deletes the old one", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				await drain(indexer(fixture, semantic));
				await put(
					fixture,
					HEAD,
					noteText({ learning: "Run the tests twice." }),
				);
				await drain(indexer(fixture, semantic));
				expect(semantic.index.ids()).toEqual([vectorIdOf(ID, 2)]);
				expect(outbox(fixture)).toEqual([
					[1, "absent", "settled"],
					[2, "present", "settled"],
				]);
				expect(await hybridRecall(fixture, semantic)).toEqual({
					snippets: [[ID, formatETag(TEXT_FIXTURE_EPOCH, 2)]],
					semantic: "complete",
				});
			});
		});

		it("deletes the vector after a delete, even with a zero budget", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				await drain(indexer(fixture, semantic));
				setBudget(fixture, 0, 0);
				await remove(fixture, HEAD);
				await drain(indexer(fixture, semantic));
				expect(semantic.index.ids()).toEqual([]);
				expect(outbox(fixture)).toEqual([[1, "absent", "settled"]]);
				setBudget(fixture);
				expect(await hybridRecall(fixture, semantic)).toEqual({
					snippets: [],
					semantic: "complete",
				});
			});
		});

		it("deletes the vector of a misnamed rename and publishes the rename back", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				await drain(indexer(fixture, semantic));
				await rename(fixture, HEAD, HEAD2);
				await drain(indexer(fixture, semantic));
				expect(semantic.index.ids()).toEqual([]);
				expect((await hybridRecall(fixture, semantic)).snippets).toEqual([]);
				await rename(fixture, HEAD2, HEAD);
				await drain(indexer(fixture, semantic));
				expect(semantic.index.ids()).toEqual([vectorIdOf(ID, 3)]);
				expect((await hybridRecall(fixture, semantic)).snippets).toEqual([
					[ID, formatETag(TEXT_FIXTURE_EPOCH, 3)],
				]);
			});
		});

		it("deletes old-epoch vectors after an epoch change and publishes the new epoch", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				await drain(indexer(fixture, semantic));
				const next = "fedcba9876543210fedcba9876543210";
				fixture.storage.sql.exec(
					"UPDATE meta SET value = ? WHERE key = 'epoch'",
					next,
				);
				reconcileAll(fixture);
				await drain(indexer(fixture, semantic));
				const fresh = memoryVectorId({
					environment: TEXT_FIXTURE_MEMORY_ENVIRONMENT,
					scope: PROJECT,
					memoryId: ID,
					epoch: next,
					rev: 1,
					modelGeneration: 1,
				});
				expect(semantic.index.ids()).toEqual([fresh]);
				expect((await hybridRecall(fixture, semantic)).snippets).toEqual([
					[ID, formatETag(next, 1)],
				]);
			});
		});

		it("deletes in the same batch when a retirement lands during an upsert", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				semantic.index.upsertBehavior = { delayMs: 10 };
				const run = new SqliteMemoryIndexer(fixture.storage, {
					projection: fixture.projection,
					semantic: semantic.ports,
					now: () => clockNow,
					instanceId: "instance-a",
					callTimeoutMs: 1_000,
				});
				const batch = run.runBatch();
				await remove(fixture, HEAD);
				await batch;
				expect(semantic.index.ids()).toEqual([]);
				expect(outbox(fixture)).toEqual([[1, "absent", "settled"]]);
			});
		});

		it("repairs a late upsert that lands after the retirement delete", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				semantic.index.upsertBehavior = { delayMs: 60 };
				await indexer(fixture, semantic).runBatch();
				expect(vectors(fixture, ID)).toMatchObject([
					{ desired: "present", reconcile_state: "open" },
				]);
				await remove(fixture, HEAD);
				await drain(indexer(fixture, semantic));
				expect(outbox(fixture)).toEqual([[1, "absent", "open"]]);
				await wait(80);
				expect(semantic.index.ids()).toEqual([vectorIdOf(ID, 1)]);
				setClock(fixture, 10_000 + 10 * 60_000);
				await drain(indexer(fixture, semantic));
				expect(semantic.index.ids()).toEqual([]);
				expect(outbox(fixture)).toEqual([[1, "absent", "settled"]]);
				expect((await hybridRecall(fixture, semantic)).snippets).toEqual([]);
			});
		});

		it("pauses publication without a budget or when its call at risk does not fit the ledger", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture, 0, 0);
				const semantic = fakeSemantic();
				await indexer(fixture, semantic).runBatch();
				expect(semantic.embedder.calls).toEqual([]);
				setBudget(fixture);
				for (let n = 0; n < 4; n += 1)
					fixture.storage.sql.exec(
						"INSERT INTO memory_external_calls VALUES (?, 'query', NULL, 'instance-a', 'unconfirmed', 1)",
						`call-${n}`,
					);
				await indexer(fixture, semantic).runBatch();
				expect(semantic.embedder.calls).toEqual([]);
				expect(outbox(fixture)).toEqual([[1, "present", "open"]]);
				fixture.storage.sql.exec(
					"DELETE FROM memory_external_calls WHERE call_id = 'call-3'",
				);
				await indexer(fixture, semantic).runBatch();
				expect(outbox(fixture)).toEqual([[1, "present", "settled"]]);
			});
		});

		it("runs vector deletes first while a present row waits for the budget", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				await drain(indexer(fixture, semantic));
				setBudget(fixture, 0, 0);
				setClock(fixture, 11_000);
				await seedSecondHead(fixture);
				setClock(fixture, 12_000);
				await remove(fixture, HEAD);
				await drain(indexer(fixture, semantic));
				expect(semantic.index.ids()).toEqual([]);
				expect(outbox(fixture)).toEqual([[1, "absent", "settled"]]);
				expect(await indexer(fixture, semantic).runBatch()).toEqual({
					dueAt: 24 * 60 * 60_000,
					trouble: false,
				});
			});
		});

		it("recovers an in-flight upsert of a stopped instance and deletes after the settle wait", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				await drain(indexer(fixture, semantic));
				fixture.storage.sql.exec(
					"UPDATE memory_vector_state SET inflight_ops = 1",
				);
				await remove(fixture, HEAD);
				await drain(indexer(fixture, semantic));
				expect(vectors(fixture, ID)).toMatchObject([
					{ desired: "absent", reconcile_state: "open" },
				]);
				expect(semantic.index.ids()).toEqual([vectorIdOf(ID, 1)]);
				setClock(fixture, 10_000 + 10 * 60_000);
				await drain(indexer(fixture, semantic));
				expect(semantic.index.ids()).toEqual([]);
				expect(outbox(fixture)).toEqual([[1, "absent", "settled"]]);
			});
		});

		it("selects past rows that wait for the settle time", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 100_000);
				for (let n = 0; n < 8; n += 1)
					fixture.storage.sql.exec(
						`INSERT INTO memory_vector_state (vector_id, scope, memory_id, epoch, rev, model_generation, desired, obligation_generation, inflight_ops, uncertain_ops, confirmed_state, reconcile_state, updated_at)
						VALUES (?, ?, ?, ?, 1, 1, 'absent', 2, 0, 1, 'present', 'open', ?)`,
						`waiting-${n}`,
						PROJECT,
						`0193b8a2-7c4e-7d10-8f00-00000000010${n}`,
						TEXT_FIXTURE_EPOCH,
						50_000,
					);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				await indexer(fixture, semantic).runBatch();
				expect(semantic.index.ids()).toEqual([vectorIdOf(ID, 1)]);
			});
		});

		it("moves rows that wait for the registry behind the other rows", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 100_000);
				for (let n = 0; n < 8; n += 1)
					fixture.storage.sql.exec(
						`INSERT INTO memory_vector_state (vector_id, scope, memory_id, epoch, rev, model_generation, desired, obligation_generation, inflight_ops, uncertain_ops, confirmed_state, reconcile_state, updated_at)
						VALUES (?, ?, ?, ?, 1, 1, 'present', 1, 0, 0, 'absent', 'open', ?)`,
						`orphan-${n}`,
						PROJECT,
						`0193b8a2-7c4e-7d10-8f00-00000000020${n}`,
						TEXT_FIXTURE_EPOCH,
						50_000,
					);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				const run = indexer(fixture, semantic);
				await run.runBatch();
				expect(semantic.index.ids()).toEqual([]);
				await run.runBatch();
				expect(semantic.index.ids()).toEqual([vectorIdOf(ID, 1)]);
			});
		});

		it("releases a held row when recording its call fails", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				const run = indexer(fixture, semantic);
				fixture.storage.sql.exec(
					"CREATE TRIGGER refuse_calls BEFORE INSERT ON memory_external_calls BEGIN SELECT RAISE(ABORT, 'refused'); END",
				);
				await expect(run.runBatch()).rejects.toThrow();
				fixture.storage.sql.exec("DROP TRIGGER refuse_calls");
				await remove(fixture, HEAD);
				await drain(run);
				expect(outbox(fixture)).toEqual([[1, "absent", "open"]]);
				setClock(fixture, 10_000 + 11 * 60_000);
				await drain(run);
				expect(outbox(fixture)).toEqual([[1, "absent", "settled"]]);
			});
		});

		it("returns a due time 60 seconds later after a failed delete", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				await drain(indexer(fixture, semantic));
				semantic.index.deleteBehavior = { mode: "fail" };
				setClock(fixture, 20_000);
				await remove(fixture, HEAD);
				expect(await indexer(fixture, semantic).runBatch()).toEqual({
					dueAt: 80_000,
					trouble: true,
				});
				expect(outbox(fixture)).toEqual([[1, "absent", "open"]]);
			});
		});

		it("frees the call at risk of each publish and retire step on one indexer", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				await seedSecondHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				const risk = new MemoryCallRisk();
				const run = indexer(fixture, semantic, { callRisk: risk });
				await run.runBatch();
				expect(semantic.index.ids()).toHaveLength(2);
				expect(risk.count).toBe(0);
				await remove(fixture, HEAD);
				await remove(fixture, HEAD2);
				for (let n = 0; n < 5; n += 1)
					fixture.storage.sql.exec(
						`INSERT INTO memory_vector_state (vector_id, scope, memory_id, epoch, rev, model_generation, desired, obligation_generation, inflight_ops, uncertain_ops, confirmed_state, reconcile_state, updated_at)
						VALUES (?, ?, ?, ?, 1, 1, 'absent', 2, 0, 0, 'present', 'open', 10000)`,
						`gone-${n}`,
						PROJECT,
						`0193b8a2-7c4e-7d10-8f00-00000000030${n}`,
						TEXT_FIXTURE_EPOCH,
					);
				await run.runBatch();
				expect(semantic.index.ids()).toEqual([]);
				expect(
					fixture.storage.sql
						.exec(
							"SELECT COUNT(*) AS n FROM memory_vector_state WHERE reconcile_state = 'open'",
						)
						.one().n,
				).toBe(0);
				expect(risk.count).toBe(0);
			});
		});

		it("frees the call at risk when the publication gate throws after the reservation", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				const risk = new MemoryCallRisk();
				fixture.storage.sql.exec(
					"CREATE TRIGGER refuse_use BEFORE INSERT ON memory_semantic_use BEGIN SELECT RAISE(ABORT, 'refused'); END",
				);
				await expect(
					indexer(fixture, semantic, { callRisk: risk }).runBatch(),
				).rejects.toThrow();
				expect(risk.count).toBe(0);
			});
		});

		it("keeps the daily limit for a backlog row unchanged for ten minutes", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture, 1, 1000);
				const semantic = fakeSemantic();
				await drain(indexer(fixture, semantic));
				await seedSecondHead(fixture);
				setClock(fixture, 10_000 + 11 * 60_000);
				await drain(indexer(fixture, semantic));
				expect(semantic.index.ids()).toEqual([vectorIdOf(ID, 1)]);
			});
		});

		it("returns the next due time: now while rows remain, the settle end while rows wait", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				await seedSecondHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				const limited = indexer(fixture, semantic, { batchTimeMs: 0 });
				expect(await limited.runBatch()).toEqual({
					dueAt: 10_000,
					trouble: false,
				});
				expect(semantic.index.ids()).toHaveLength(1);
				await limited.runBatch();
				expect(semantic.index.ids()).toHaveLength(2);
				expect(await limited.runBatch()).toEqual({
					dueAt: null,
					trouble: false,
				});
				fixture.storage.sql.exec(
					"UPDATE memory_vector_state SET inflight_ops = 1 WHERE memory_id = ?",
					ID,
				);
				setClock(fixture, 20_000);
				await remove(fixture, HEAD);
				expect(await indexer(fixture, semantic).runBatch()).toEqual({
					dueAt: 20_000 + 10 * 60_000,
					trouble: false,
				});
			});
		});

		it("leaves a row open when its generation changed during the upsert", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				semantic.index.upsertBehavior = { delayMs: 20 };
				const batch = indexer(fixture, semantic, {
					callTimeoutMs: 1_000,
				}).runBatch();
				await wait(5);
				changeEpoch(fixture, "fedcba9876543210fedcba9876543210");
				changeEpoch(fixture, TEXT_FIXTURE_EPOCH);
				await batch;
				expect(outboxRow(fixture, vectorIdOf(ID, 1))).toEqual([
					"present",
					3,
					"open",
				]);
			});
		});

		it("leaves a row open when its generation changed during the delete", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				await drain(indexer(fixture, semantic));
				const other = "fedcba9876543210fedcba9876543210";
				changeEpoch(fixture, other);
				semantic.index.deleteBehavior = { delayMs: 20 };
				semantic.index.upsertBehavior = { delayMs: 200 };
				const batch = indexer(fixture, semantic, {
					callTimeoutMs: 1_000,
				}).runBatch();
				await wait(5);
				changeEpoch(fixture, TEXT_FIXTURE_EPOCH);
				changeEpoch(fixture, other);
				await batch;
				expect(outboxRow(fixture, vectorIdOf(ID, 1))).toEqual([
					"absent",
					4,
					"open",
				]);
			});
		});

		it("does not delete a vector while an upsert of this instance is in flight", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				semantic.index.upsertBehavior = { delayMs: 40 };
				const run = indexer(fixture, semantic, { callTimeoutMs: 1_000 });
				const first = run.runBatch();
				await wait(5);
				await remove(fixture, HEAD);
				await run.runBatch();
				expect(
					semantic.index.calls.filter((call) => call.method === "deleteByIds"),
				).toEqual([]);
				await first;
				expect(semantic.index.ids()).toEqual([]);
				expect(outbox(fixture)).toEqual([[1, "absent", "settled"]]);
			});
		});

		it("marks a late call unconfirmed and deletes its ledger row when it settles", async () => {
			await withTextStore(async (fixture) => {
				setClock(fixture, 10_000);
				await seedHead(fixture);
				setBudget(fixture);
				const semantic = fakeSemantic();
				semantic.index.upsertBehavior = { delayMs: 60 };
				await indexer(fixture, semantic).runBatch();
				expect(ledgerCalls(fixture)).toEqual([["upsert", "unconfirmed"]]);
				await wait(80);
				expect(ledgerCalls(fixture)).toEqual([]);
			});
		});
	});
});
