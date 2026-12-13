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
import {
	MEMORY_PUBLICATION_OPEN_MAX,
	type MemoryProjection,
} from "@worker/infrastructure/sqlite/memory-projection";
import { vaultSchema } from "@worker/infrastructure/sqlite/schema-model";
import type { TextStoreFixture } from "@worker/test-fixtures/text-files";
import {
	TEXT_FIXTURE_CONTEXT,
	TEXT_FIXTURE_EPOCH,
	TEXT_FIXTURE_MEMORY_ENVIRONMENT,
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
	const lease = await fixture.coordinator.beginMutation(TEXT_FIXTURE_CONTEXT, {
		op,
		epoch: TEXT_FIXTURE_EPOCH,
		paths: [path],
		precondition,
	});
	if (!lease.ok) throw new Error(`begin failed: ${lease.failure.kind}`);
	const ticket = await fixture.admissions.authorize(
		TEXT_FIXTURE_CONTEXT,
		intent,
		lease.lease.admission_id,
	);
	if (!ticket.ok) throw new Error(`authorize failed: ${ticket.failure.kind}`);
	const result = await fixture.store.commitText(
		TEXT_FIXTURE_CONTEXT,
		intent,
		ticket.ticket.id,
		op === "put" ? content : undefined,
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
	);
	if (!lease.ok) throw new Error(`rename begin failed: ${lease.failure.kind}`);
	const ticket = await fixture.admissions.authorizeRenameSource(
		TEXT_FIXTURE_CONTEXT,
		intent,
		lease.lease.admission_id,
	);
	if (!ticket.ok)
		throw new Error(`rename authorize failed: ${ticket.failure.kind}`);
	const result = await fixture.store.commitFileCommand(
		TEXT_FIXTURE_CONTEXT,
		intent,
		ticket.ticket.id,
		FileCommandSchema.parse({ op: "rename", intent, body: { to } }),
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
		IdempotencyKeySchema.parse(key),
	);
	if (!lease.ok) throw new Error(`restore begin failed: ${lease.failure.kind}`);
	const ticket = await fixture.admissions.authorize(
		TEXT_FIXTURE_CONTEXT,
		intent,
		lease.lease.admission_id,
	);
	if (!ticket.ok)
		throw new Error(`restore authorize failed: ${ticket.failure.kind}`);
	const result = await fixture.store.commitFileCommand(
		TEXT_FIXTURE_CONTEXT,
		intent,
		ticket.ticket.id,
		command,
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

/** Seed a delete tombstone at `path` with revision `rev`, so a later rename gets `rev + 1`. */
function seedTombstone(fixture: TextStoreFixture, path: string, rev: number) {
	fixture.storage.sql.exec(
		"INSERT INTO files (path, path_key, rev, seq, hash, size, kind, content, deleted, updated_at, origin) VALUES (?, ?, ?, 0, '', 0, 'text', NULL, 1, 1, 'seed')",
		path,
		path.toLowerCase(),
		rev,
	);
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

/** Bound head path of the fixture project. */
const HEAD = `${PROJECT_DIR}${ID}.md`;
/** Second head path of the fixture project. */
const HEAD2 = `${PROJECT_DIR}${ID2}.md`;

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

	it("keeps the binding on a same-scope rename and moves the vector to the new revision", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			seedTombstone(fixture, HEAD2, 4);
			await put(fixture, HEAD, noteText());
			await rename(fixture, HEAD, HEAD2);
			expect(ledger(fixture, ID)).toMatchObject({
				path: HEAD2,
				state: "current",
				head_rev: 5,
				ledger_rev: 3,
			});
			expect(registry(fixture)).toMatchObject([
				{ memory_id: ID, path: HEAD2, rev: 5 },
			]);
			expect(vectors(fixture, ID)).toEqual([
				{
					vector_id: vectorIdOf(ID, 1),
					rev: 1,
					desired: "absent",
					obligation_generation: 2,
					reconcile_state: "open",
				},
				{
					vector_id: vectorIdOf(ID, 5),
					rev: 5,
					desired: "present",
					obligation_generation: 1,
					reconcile_state: "open",
				},
			]);
			expect(openIssues(fixture)).toEqual([]);
		});
	});

	it("records index debt for a same-scope rename with a full publication part", async () => {
		await withTextStore(async (fixture) => {
			seedProjects(fixture);
			seedLedger(fixture, { memoryId: ID, path: HEAD });
			seedTombstone(fixture, HEAD2, 4);
			await put(fixture, HEAD, noteText());
			fixture.storage.sql.exec(
				"UPDATE memory_vector_state SET reconcile_state = 'settled', confirmed_state = 'present'",
			);
			fillPublicationPart(fixture);
			await rename(fixture, HEAD, HEAD2);
			expect(registry(fixture)).toMatchObject([{ path: HEAD2, rev: 5 }]);
			expect(vectors(fixture, ID)).toMatchObject([
				{ rev: 1, desired: "absent", reconcile_state: "open" },
			]);
			expect(openIssues(fixture)).toEqual([["index_debt", PROJECT, ID]]);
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
			expect(openIssues(fixture)).toEqual([
				["unbound", "general", general],
				["unbound", PROJECT, archive],
			]);
			await put(fixture, general, noteText({ scope: "general", source: "x" }));
			expect(registry(fixture)).toEqual([]);
			expect(openIssues(fixture)).toHaveLength(2);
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
			expect(openIssues(fixture)).toEqual([["inactive", PROJECT, ID]]);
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
				{ rev: 1, desired: "absent" },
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
			expect(incremental).toHaveLength(2);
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

	it("writes no memory row, issue or outbox entry for pilot writes", async () => {
		await withTextStore(
			async (fixture) => {
				seedProjects(fixture);
				seedLedger(fixture, { memoryId: ID, path: HEAD });
				const before = ledger(fixture, ID);
				await put(fixture, HEAD, noteText());
				await put(fixture, HEAD, noteText({ status: "retired" }));
				await put(fixture, HEAD2, noteText({ memoryId: ID2 }));
				await put(fixture, `${PROJECT_DIR}${ID3}.md`, "not a memory note");
				await remove(fixture, HEAD);
				expect(isLive(fixture, HEAD)).toBe(false);
				expect(isLive(fixture, HEAD2)).toBe(true);
				expect(ledger(fixture, ID)).toEqual(before);
				expect(registry(fixture)).toEqual([]);
				expect(
					fixture.storage.sql
						.exec("SELECT COUNT(*) AS n FROM memory_vector_state")
						.one().n,
				).toBe(0);
				expect(
					fixture.storage.sql
						.exec("SELECT COUNT(*) AS n FROM memory_issues")
						.one().n,
				).toBe(0);
			},
			undefined,
			undefined,
			undefined,
			false,
		);
	});
});
