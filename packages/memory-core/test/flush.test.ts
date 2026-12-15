import { writeFileSync } from "node:fs";
import { rm, utimes, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { runCli } from "@memory-core/cli";
import {
	flushStaged,
	leftStaged,
	settlePendingFlush,
} from "@memory-core/flush";
import { proposeCandidate } from "@memory-core/propose";
import { automaticRecall } from "@memory-core/recall";
import type { MemoryRuntime } from "@memory-core/runtime";
import { readSession, updateSession } from "@memory-core/session";
import { listStaged, listUnresolved, updateStaged } from "@memory-core/staging";
import {
	EPOCH,
	enrolledService,
	type FakeHandler,
	type FakeReply,
	FIXTURE_ACCESS,
	FIXTURE_REFRESH,
	MEMORY_A,
	MEMORY_B,
	recallReply,
} from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";

/** Session context of the fixture host session in `cwd`. */
function session(cwd: string) {
	return { sessionKey: "claude-1", hostSessionId: "session-0001", cwd };
}

/**
 * Enroll, run one recall turn, and stage one candidate. The capture route answers `reply`.
 * `routes` adds or replaces fake service routes, and `expiresIn` sets the token lifetime.
 */
async function stagedOne(
	reply: () => FakeReply,
	routes: Record<string, FakeHandler> = {},
	expiresIn?: number,
) {
	const fixture = await enrolledService(
		{
			"POST /memory/v1/recall": () => recallReply([]),
			"POST /memory/v1/capture": reply,
			...routes,
		},
		{ expiresIn },
	);
	const context = session(fixture.repository.path);
	await automaticRecall(fixture.runtime, {
		...context,
		turnId: "turn-1",
		prompt: "check parseRemote",
		startedAt: performance.now(),
	});
	const staged = await proposeCandidate(fixture.runtime, context, {
		schema_version: 1,
		kind: "procedure",
		condition: "When the flush runs",
		learning: "It reports acknowledged results only.",
		evidence: [{ type: "user_statement", observation: "The owner said so." }],
		source: "packages/memory-core/src/flush.ts",
		recalled_ids: [],
	});
	if (staged.status !== "staged") throw new Error(staged.reason);
	fixture.service.seen.length = 0;
	return { ...fixture, context };
}

/** Capture reply that creates the memory. */
const CREATED = () => ({
	status: 200,
	body: { result: "created", memory_id: MEMORY_A, etag: `"${EPOCH}.1"` },
});

/** Remove the epoch of every staged entry, as a propose before the first handshake does. */
async function withoutEpoch(runtime: MemoryRuntime): Promise<void> {
	await updateStaged(runtime, "claude-1", (entries) => ({
		entries: entries.map((entry) => ({ ...entry, epoch: null })),
		result: undefined,
	}));
}

describe("flushStaged", () => {
	it("sends the persisted request with the adapter fields and deletes a created entry", async () => {
		const { service, runtime, context } = await stagedOne(() => ({
			status: 200,
			body: { result: "created", memory_id: MEMORY_A, etag: `"${EPOCH}.1"` },
		}));
		const [before] = await listStaged(runtime, "claude-1");
		const report = await flushStaged(runtime, context);
		expect(report.acknowledged.created).toBe(1);
		expect(report.message).toBe("Vaultwire memory: 1 created.");
		expect(report.message).not.toMatch(/saved/i);
		const capture = service.seen.find(
			(request) => request.path === "/memory/v1/capture",
		);
		expect(capture?.headers.authorization).toBe(`Bearer ${FIXTURE_ACCESS}`);
		expect(capture?.body).toMatchObject({
			intent: "create",
			session: "session-0001",
			epoch: EPOCH,
			key: before?.key,
			turn: "turn-1",
			recalled_ids: [],
			candidate: {
				schema_version: 1,
				kind: "procedure",
				condition: "When the flush runs",
				learning: "It reports acknowledged results only.",
				evidence: [
					{ type: "user_statement", observation: "The owner said so." },
				],
				source: "packages/memory-core/src/flush.ts",
			},
			attestation: [{ type: "user_statement", observed_turn: "turn-1" }],
		});
		expect(capture?.body).not.toHaveProperty("candidate.recalled_ids");
		expect(capture?.body).not.toHaveProperty("candidate.fact");
		expect(await listStaged(runtime, "claude-1")).toHaveLength(0);
	});

	it.each([
		[
			"duplicate",
			{
				status: 200,
				body: {
					result: "duplicate",
					memory_id: MEMORY_A,
					etag: `"${EPOCH}.1"`,
				},
			},
			"duplicate",
			"deleted",
		],
		[
			"retired",
			{ status: 200, body: { result: "retired" } },
			"retired",
			"deleted",
		],
		[
			"conflict",
			{
				status: 412,
				body: { error: "conflict", message: "x", conflict_id: MEMORY_B },
			},
			"conflict",
			"deleted",
		],
		[
			"a stale epoch",
			{ status: 409, body: { error: "epoch_mismatch", message: "x" } },
			"failed",
			"deleted",
		],
		[
			"an invalid candidate",
			{ status: 422, body: { error: "invalid_candidate", message: "x" } },
			"failed",
			"deleted",
		],
		[
			"conflict capacity",
			{ status: 429, body: { error: "conflict_capacity", message: "x" } },
			"deferred",
			"kept",
		],
		[
			"an operation in progress",
			{ status: 409, body: { error: "idempotency_in_progress", message: "x" } },
			"uncertain",
			"kept",
		],
		["a server error", { status: 503, body: {} }, "uncertain", "kept"],
		[
			"memory capacity",
			{ status: 507, body: { error: "memory_capacity", message: "x" } },
			"deferred",
			"kept",
		],
		[
			"an invalid request",
			{ status: 400, body: { error: "invalid_request", message: "x" } },
			"failed",
			"deleted",
		],
		[
			"a malformed success",
			{ status: 200, body: { result: "saved" } },
			"uncertain",
			"kept",
		],
		[
			"an expired operation",
			{ status: 409, body: { error: "operation_expired", message: "x" } },
			"unresolved",
			"unresolved",
		],
	])("maps %s", async (_name, reply, outcome, fate) => {
		const { runtime, context } = await stagedOne(() => reply as FakeReply);
		const report = await flushStaged(runtime, context);
		const counts = {
			...report.acknowledged,
			...report.pending,
			unresolved: report.unresolved,
		};
		expect(counts[outcome as keyof typeof counts]).toBe(1);
		const staged = await listStaged(runtime, "claude-1");
		const unresolved = await listUnresolved(runtime);
		expect({ deleted: [0, 0], kept: [1, 0], unresolved: [0, 1] }[fate]).toEqual(
			[staged.length, unresolved.length],
		);
	});

	it("keeps an uncertain entry with its original key and ends within its budget", async () => {
		let calls = 0;
		const { service, runtime, context } = await stagedOne(() => {
			calls += 1;
			return calls === 1
				? { hang: true }
				: {
						status: 200,
						body: {
							result: "created",
							memory_id: MEMORY_A,
							etag: `"${EPOCH}.1"`,
						},
					};
		});
		const started = performance.now();
		const first = await flushStaged(runtime, context, { budgetMs: 300 });
		// The budget is 300 ms and the endpoint never answers. Without the budget the flush runs
		// to the 1.5 s default. The 1.2 s bound leaves 900 ms for runner noise and stays below it.
		expect(performance.now() - started).toBeLessThan(1_200);
		expect(first.pending.uncertain).toBe(1);
		expect(first.message).toBe("Vaultwire memory: 1 uncertain.");
		const second = await flushStaged(runtime, context, { budgetMs: 1_000 });
		expect(second.acknowledged.created).toBe(1);
		const keys = service.seen
			.filter((request) => request.path === "/memory/v1/capture")
			.map((request) => (request.body as { key: string }).key);
		expect(keys).toHaveLength(2);
		expect(keys[0]).toBe(keys[1]);
	});

	it("sends an entry with no epoch under the ready identity, without a handshake", async () => {
		const { service, runtime, context } = await stagedOne(CREATED);
		await withoutEpoch(runtime);
		const report = await flushStaged(runtime, context);
		expect(report.acknowledged.created).toBe(1);
		expect(service.seen.map((request) => request.path)).toEqual([
			"/memory/v1/capture",
		]);
	});

	it.each([
		["another binding", { binding_id: "f".repeat(32) }],
		["another grant", { client_id: "client2" }],
	])("runs a handshake when the identity has %s", async (_name, other) => {
		const { service, runtime, context } = await stagedOne(CREATED);
		await withoutEpoch(runtime);
		await updateSession(runtime, context, (state) => ({
			...state,
			identity: state.identity && { ...state.identity, ...other },
		}));
		await flushStaged(runtime, context);
		expect(service.seen.map((request) => request.path)).toEqual([
			"/memory/v1/handshake",
			"/memory/v1/capture",
		]);
	});

	it("runs a handshake when the state belongs to another host session", async () => {
		const { service, runtime, context } = await stagedOne(CREATED);
		await withoutEpoch(runtime);
		const identity = (await readSession(runtime, "claude-1"))?.identity ?? null;
		expect(identity).not.toBeNull();
		await updateSession(
			runtime,
			{ ...context, hostSessionId: "session-0002" },
			(state) => ({ ...state, identity }),
		);
		await flushStaged(runtime, context);
		expect(service.seen.map((request) => request.path)).toEqual([
			"/memory/v1/handshake",
			"/memory/v1/capture",
		]);
	});

	it("stores the identity of its handshake only for the binding of the session", async () => {
		const { runtime, context } = await stagedOne(CREATED);
		await withoutEpoch(runtime);
		await updateSession(runtime, context, (state) => ({
			...state,
			binding_id: "f".repeat(32),
			identity: null,
		}));
		expect((await flushStaged(runtime, context)).acknowledged.created).toBe(1);
		expect((await readSession(runtime, "claude-1"))?.identity).toBeNull();
	});

	it("never replaces a fixed identity or the identity of a stopped session", async () => {
		for (const change of ["fixed", "stopped"] as const) {
			const { runtime, context } = await stagedOne(CREATED);
			await withoutEpoch(runtime);
			const before = await updateSession(runtime, context, (state) =>
				change === "fixed"
					? {
							...state,
							identity: state.identity && {
								...state.identity,
								client_id: "client2",
							},
						}
					: { ...state, identity: null, stopped: "project_changed" },
			);
			expect((await flushStaged(runtime, context)).acknowledged.created).toBe(
				1,
			);
			expect((await readSession(runtime, "claude-1"))?.identity).toEqual(
				before.identity,
			);
		}
	});

	it("keeps the identity of its handshake for the next prompt", async () => {
		const { service, runtime, context } = await stagedOne(CREATED);
		await withoutEpoch(runtime);
		await updateSession(runtime, context, (state) => ({
			...state,
			identity: null,
		}));
		await flushStaged(runtime, context);
		await automaticRecall(runtime, {
			...context,
			turnId: "turn-2",
			prompt: "check parseRemote",
			startedAt: performance.now(),
		});
		expect(
			service.seen.filter((request) => request.path === "/memory/v1/handshake"),
		).toHaveLength(1);
	});

	it("sends an entry once when two flushes of one session key run together", async () => {
		const { service, runtime, context } = await stagedOne(() => ({
			...CREATED(),
			delayMs: 150,
		}));
		const reports = await Promise.all([
			flushStaged(runtime, context),
			flushStaged(runtime, context),
		]);
		expect(
			service.seen.filter((request) => request.path === "/memory/v1/capture"),
		).toHaveLength(1);
		expect(reports.map((report) => report.message).sort()).toEqual([
			"Vaultwire memory: 1 created.",
			undefined,
		]);
		expect(await listStaged(runtime, "claude-1")).toEqual([]);
	});

	it("reports the entries as deferred when another flush holds the key past the budget", async () => {
		const { service, runtime, context } = await stagedOne(CREATED);
		const lock = join(
			runtime.directories.state,
			"staging",
			"claude-1.flush.lock",
		);
		await writeFile(
			lock,
			JSON.stringify({ pid: process.pid, host: hostname(), token: "other" }),
		);
		const report = await flushStaged(runtime, context, { budgetMs: 200 });
		expect(report.pending).toEqual({ uncertain: 0, deferred: 1 });
		expect(service.seen).toEqual([]);
	});

	it("reports nothing when nothing is staged", async () => {
		const { runtime, context } = await stagedOne(() => ({
			status: 200,
			body: { result: "retired" },
		}));
		await flushStaged(runtime, context);
		const report = await flushStaged(runtime, context);
		expect(report.message).toBeUndefined();
	});

	it("ends within its budget when the token endpoint hangs during a refresh", async () => {
		const { runtime, context } = await stagedOne(
			() => ({ status: 200, body: { result: "retired" } }),
			{
				"POST /oauth/token": (request) =>
					(request.body as { grant_type?: string }).grant_type ===
					"refresh_token"
						? { hang: true }
						: {
								status: 200,
								body: {
									access_token: FIXTURE_ACCESS,
									refresh_token: FIXTURE_REFRESH,
									token_type: "bearer",
									expires_in: 1,
									scope: "memory:recall memory:capture",
								},
							},
			},
			1,
		);
		const later = { ...runtime, now: () => runtime.now() + 60_000 };
		const started = performance.now();
		const report = await flushStaged(later, context, { budgetMs: 300 });
		// The budget is 300 ms. Without it the flush runs to the 1.5 s default at the earliest.
		// The 1.2 s bound leaves 900 ms for runner noise and stays below it.
		expect(performance.now() - started).toBeLessThan(1_200);
		expect(report.pending.deferred).toBe(1);
		expect(report.message).toBe("Vaultwire memory: 1 deferred.");
		expect(await listStaged(runtime, "claude-1")).toHaveLength(1);
	});

	it("ends within its budget while another process holds the refresh lock", async () => {
		const { runtime, context } = await stagedOne(
			() => ({ status: 200, body: { result: "retired" } }),
			{},
			1,
		);
		const [entry] = await listStaged(runtime, "claude-1");
		const lock = join(
			runtime.directories.state,
			"locks",
			`${entry?.binding_id}.refresh.lock`,
		);
		await writeFile(
			lock,
			JSON.stringify({ pid: process.pid, host: hostname(), token: "other" }),
		);
		const later = { ...runtime, now: () => runtime.now() + 60_000 };
		const started = performance.now();
		const report = await flushStaged(later, context, { budgetMs: 300 });
		// The budget is 300 ms. Without it the flush runs to the 1.5 s default at the earliest.
		// The 1.2 s bound leaves 900 ms for runner noise and stays below it.
		expect(performance.now() - started).toBeLessThan(1_200);
		expect(report.pending.deferred).toBe(1);
	});

	it("returns true at once from settlePendingFlush when no flush runs", async () => {
		expect(await settlePendingFlush(0)).toBe(true);
	});

	it("moves an entry whose binding is gone to the owner list", async () => {
		const { runtime, context, service } = await stagedOne(() => ({
			status: 201,
			body: {},
		}));
		await writeFile(
			join(runtime.directories.config, "bindings.json"),
			'{"version":1,"bindings":[]}',
			{ mode: 0o600 },
		);
		const report = await flushStaged(runtime, context);
		expect(report.unresolved).toBe(1);
		expect(report.pending).toEqual({ uncertain: 0, deferred: 0 });
		expect(report.message).toBe("Vaultwire memory: 1 need owner review.");
		expect(await listStaged(runtime, context.sessionKey)).toEqual([]);
		expect((await listUnresolved(runtime)).map((item) => item.reason)).toEqual([
			"binding_removed",
		]);
		expect(service.seen).toEqual([]);
	});

	it("sends and counts only entries of the current binding with currentBindingOnly", async () => {
		const { runtime, context, service } = await stagedOne(() => ({
			status: 429,
			body: { error: "conflict_capacity", message: "x" },
		}));
		const elsewhere = await flushStaged(
			runtime,
			{ ...context, cwd: runtime.directories.state },
			{ currentBindingOnly: true },
		);
		expect(elsewhere.message).toBeUndefined();
		expect(elsewhere.pending).toEqual({ uncertain: 0, deferred: 0 });
		expect(service.seen).toEqual([]);
		expect(await listStaged(runtime, context.sessionKey)).toHaveLength(1);
		const here = await flushStaged(runtime, context, {
			currentBindingOnly: true,
		});
		expect(here.message).toBe("Vaultwire memory: 1 deferred.");
	});

	it("reports uncertain and deferred entries separately", async () => {
		const { runtime, context } = await stagedOne(() => ({
			status: 429,
			body: { error: "conflict_capacity", message: "x" },
		}));
		const deferred = await flushStaged(runtime, context);
		expect(deferred.message).toBe("Vaultwire memory: 1 deferred.");
	});

	it("reports an acknowledged entry that the deadline kept staged as acknowledged", async () => {
		let lock = "";
		const { runtime, context } = await stagedOne(() => {
			writeFileSync(
				lock,
				JSON.stringify({ pid: process.pid, host: hostname(), token: "other" }),
			);
			return {
				status: 200,
				body: { result: "created", memory_id: MEMORY_A, etag: `"${EPOCH}.1"` },
			};
		});
		lock = join(runtime.directories.state, "staging", "claude-1.json.lock");
		const report = await flushStaged(runtime, context, { budgetMs: 400 });
		const started = performance.now();
		expect(await settlePendingFlush(3_000)).toBe(true);
		// A settled flush returns at once. A wait for the pending work runs to the 3 s maximum.
		// The 1 s bound leaves room for runner noise and stays far below that maximum.
		expect(performance.now() - started).toBeLessThan(1_000);
		await rm(lock);
		expect(await listStaged(runtime, "claude-1")).toHaveLength(1);
		expect(report.acknowledged.created).toBe(1);
		expect(report.acknowledged_not_deleted).toBe(1);
		expect(report.pending).toEqual({ uncertain: 0, deferred: 0 });
		expect(report.message).toBe(
			"Vaultwire memory: 1 created, 1 acknowledged but still staged.",
		);
	});
});

describe("leftStaged", () => {
	it.each([
		["nothing", { uncertain: 0, deferred: 0 }, 0, false],
		["only uncertain", { uncertain: 1, deferred: 0 }, 0, true],
		["only deferred", { uncertain: 0, deferred: 1 }, 0, true],
		["only not deleted", { uncertain: 0, deferred: 0 }, 1, true],
	])("reports %s", (_name, pending, notDeleted, expected) => {
		expect(
			leftStaged({
				acknowledged: {
					created: 1,
					replaced: 0,
					duplicate: 0,
					retired: 0,
					conflict: 0,
					failed: 0,
				},
				pending,
				acknowledged_not_deleted: notDeleted,
				unresolved: 1,
			}),
		).toBe(expected);
	});
});

describe("vaultwire-memory flush", () => {
	/** Set the core state of `claude-1` to `ageMs` before the runtime clock. */
	async function stateAge(
		runtime: Awaited<ReturnType<typeof stagedOne>>["runtime"],
		ageMs: number,
	) {
		const at = new Date(runtime.now() - ageMs);
		await utimes(
			join(runtime.directories.state, "sessions", "claude-1.json"),
			at,
			at,
		);
	}

	/** Capture reply that creates the memory. */
	const created = () => ({
		status: 200,
		body: { result: "created", memory_id: MEMORY_A, etag: `"${EPOCH}.1"` },
	});

	it("skips a key whose state changed in the last 5 minutes and reports it", async () => {
		const { runtime, context, service } = await stagedOne(created);
		await stateAge(runtime, 60_000);
		const lines: string[] = [];
		const output = { print: (line: string) => lines.push(line) };
		expect(await runCli(["flush"], runtime, { cwd: context.cwd, output })).toBe(
			0,
		);
		expect(lines).toEqual([
			"Skipped 1 session active in the last 5 minutes. Run flush --all to send it too.",
		]);
		expect(service.seen).toEqual([]);
		expect(await listStaged(runtime, "claude-1")).toHaveLength(1);
	});

	it("sends a key whose state is older than 5 minutes", async () => {
		const { runtime, context } = await stagedOne(created);
		await stateAge(runtime, 6 * 60_000);
		const lines: string[] = [];
		const output = { print: (line: string) => lines.push(line) };
		await runCli(["flush"], runtime, { cwd: context.cwd, output });
		expect(lines).toEqual(["Vaultwire memory: 1 created."]);
		expect(await listStaged(runtime, "claude-1")).toEqual([]);
	});

	it("sends a recently active key with --all", async () => {
		const { runtime, context } = await stagedOne(created);
		await stateAge(runtime, 1_000);
		const lines: string[] = [];
		const output = { print: (line: string) => lines.push(line) };
		await runCli(["flush", "--all"], runtime, { cwd: context.cwd, output });
		expect(lines).toEqual(["Vaultwire memory: 1 created."]);
		expect(await listStaged(runtime, "claude-1")).toEqual([]);
	});
});
