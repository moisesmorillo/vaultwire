import type { SpawnOptions } from "node:child_process";
import { utimes } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { proposeCandidate } from "@memory-core/propose";
import { automaticRecall } from "@memory-core/recall";
import {
	hasStrandedEntries,
	type RetryRequest,
	runRetryProcess,
	STRANDED_EXPIRY_MS,
	startRetryProcess,
} from "@memory-core/retry";
import type { MemoryRuntime } from "@memory-core/runtime";
import { listStaged } from "@memory-core/staging";
import {
	EPOCH,
	enrolledService,
	type FakeReply,
	FIXTURE_ACCESS,
	FIXTURE_REFRESH,
	freezeMonotonic,
	MEMORY_A,
	makeRepository,
	recallReply,
} from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";

/** Learning text of the fixture candidate, to search for in process values. */
const LEARNING = "The retry sends each entry with its first key.";

/** PID of the live fixture host process. */
const LIVE_PID = 4242;

/** Key of the current fixture session, in the live host process. */
const CURRENT = `claude-${LIVE_PID}`;

/** Key of a session whose fixture host process stopped. */
const DEAD = "claude-4141";

/** Liveness of the fixture host processes. */
const alive = (pid: number) => pid === LIVE_PID;

/** Capture reply that creates the memory. */
const created = (): FakeReply => ({
	status: 200,
	body: { result: "created", memory_id: MEMORY_A, etag: `"${EPOCH}.1"` },
});

/** Enroll one repository with a capture route that answers `reply`. */
async function service(reply: () => FakeReply = created) {
	return enrolledService({
		"POST /memory/v1/recall": () => recallReply([]),
		"POST /memory/v1/capture": reply,
	});
}

/** Open a turn under `sessionKey` in `cwd` and stage one candidate. */
async function stage(runtime: MemoryRuntime, cwd: string, sessionKey: string) {
	const context = { sessionKey, hostSessionId: `session-${sessionKey}`, cwd };
	await automaticRecall(runtime, {
		...context,
		turnId: "turn-1",
		prompt: "check parseRemote",
		startedAt: freezeMonotonic(runtime),
	});
	const result = await proposeCandidate(runtime, context, {
		schema_version: 1,
		kind: "procedure",
		condition: "When a flush leaves an entry",
		learning: LEARNING,
		evidence: [{ type: "user_statement", observation: "The owner said so." }],
		source: "packages/memory-core/src/retry.ts",
		recalled_ids: [],
	});
	expect(result.status).toBe("staged");
}

/** Run the retry process body with `args` in `cwd` on `runtime`. */
function retry(runtime: MemoryRuntime, args: readonly string[], cwd: string) {
	return runRetryProcess(args, {
		cwd,
		runtime: async () => ({ ...runtime, monotonic: undefined }),
		alive,
	});
}

describe("startRetryProcess", () => {
	it.each<[RetryRequest, string[]]>([
		[{ kind: "session", sessionKey: CURRENT }, ["session", CURRENT]],
		[{ kind: "stranded", sessionKey: CURRENT }, ["stranded", CURRENT]],
	])(
		"starts a detached process that gets only the kind and the key",
		async (request, args) => {
			const { runtime, repository } = await service();
			await stage(runtime, repository.path, CURRENT);
			const calls: [string, readonly string[], SpawnOptions][] = [];
			let unrefs = 0;
			startRetryProcess(
				"/opt/plugin/dist/retry.js",
				request,
				repository.path,
				(command, argv, options) => {
					calls.push([command, argv, options]);
					return {
						on: () => {},
						unref: () => {
							unrefs += 1;
						},
					};
				},
			);
			// No `env` option: the process inherits the host environment and the adapter adds nothing.
			expect(calls).toEqual([
				[
					process.execPath,
					["/opt/plugin/dist/retry.js", ...args],
					{ cwd: repository.path, detached: true, stdio: "ignore" },
				],
			]);
			expect(unrefs).toBe(1);
			const visible = JSON.stringify([calls, process.env]);
			for (const secret of [LEARNING, FIXTURE_ACCESS, FIXTURE_REFRESH])
				expect(visible).not.toContain(secret);
		},
	);

	it("never throws when the process cannot start", () => {
		expect(() =>
			startRetryProcess(
				"/opt/retry.js",
				{ kind: "session", sessionKey: CURRENT },
				"/",
				() => {
					throw new Error("EAGAIN");
				},
			),
		).not.toThrow();
	});
});

describe("runRetryProcess", () => {
	it("sends the entries of its session key with the key of the first send", async () => {
		const replies: FakeReply[] = [{ status: 503 }, created()];
		const fixture = await service(() => replies.shift() ?? created());
		const { runtime, repository, service: fake } = fixture;
		await stage(runtime, repository.path, CURRENT);
		await retry(runtime, ["session", CURRENT], repository.path);
		expect(await listStaged(runtime, CURRENT)).toHaveLength(1);
		await retry(runtime, ["session", CURRENT], repository.path);
		expect(await listStaged(runtime, CURRENT)).toEqual([]);
		const keys = fake.seen
			.filter((request) => request.path === "/memory/v1/capture")
			.map((request) => (request.body as { key: string }).key);
		expect(keys).toHaveLength(2);
		expect(new Set(keys).size).toBe(1);
	});

	it("sends only stranded entries of the current repository", async () => {
		const { runtime, repository } = await service();
		await stage(runtime, repository.path, CURRENT);
		await stage(runtime, repository.path, DEAD);
		const elsewhere = await makeRepository("git@github.com:example/other.git");
		await retry(runtime, ["stranded", CURRENT], elsewhere.path);
		expect(await listStaged(runtime, DEAD)).toHaveLength(1);
		await retry(runtime, ["stranded", CURRENT], repository.path);
		expect(await listStaged(runtime, DEAD)).toEqual([]);
		expect(await listStaged(runtime, CURRENT)).toHaveLength(1);
	});

	it("ends at its limit when the service never answers", async () => {
		const { runtime, repository } = await service(() => ({ hang: true }));
		await stage(runtime, repository.path, CURRENT);
		const started = performance.now();
		await runRetryProcess(["session", CURRENT], {
			cwd: repository.path,
			runtime: async () => ({ ...runtime, monotonic: undefined }),
			alive,
			limitMs: 300,
			budgetMs: 1_000,
		});
		// The flush budget is 1 s. A process that ignores its limit ends after it.
		expect(performance.now() - started).toBeLessThan(950);
		expect(await listStaged(runtime, CURRENT)).toHaveLength(1);
	});

	it.each([[[]], [["other", CURRENT]], [["session", "../x"]], [["session"]]])(
		"builds no runtime for the arguments %j",
		async (args) => {
			let built = 0;
			await runRetryProcess(args, {
				cwd: "/",
				runtime: async () => {
					built += 1;
					throw new Error("not expected");
				},
			});
			expect(built).toBe(0);
		},
	);
});

describe("hasStrandedEntries", () => {
	it("finds entries of a stopped process, and of a reused PID after 24 hours", async () => {
		const { runtime, repository } = await service();
		const other = "codex-4141-0123456789abcdef";
		await stage(runtime, repository.path, CURRENT);
		await stage(runtime, repository.path, other);
		expect(await hasStrandedEntries(runtime, CURRENT, alive)).toBe(false);
		await stage(runtime, repository.path, DEAD);
		expect(await hasStrandedEntries(runtime, CURRENT, alive)).toBe(true);
		expect(await hasStrandedEntries(runtime, CURRENT, () => true)).toBe(false);
		const old = new Date(runtime.now() - STRANDED_EXPIRY_MS - 1_000);
		await utimes(
			join(runtime.directories.state, "sessions", `${DEAD}.json`),
			old,
			old,
		);
		expect(await hasStrandedEntries(runtime, CURRENT, () => true)).toBe(true);
	});
});
