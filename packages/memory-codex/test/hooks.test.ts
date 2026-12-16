import { spawnSync } from "node:child_process";
import {
	appendFile,
	mkdir,
	readFile,
	utimes,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { type HookEnvironment, handleHook } from "@memory-codex/hooks";
import { threadSessionKey } from "@memory-codex/host-process";
import { readPendingRuns } from "@memory-codex/pending-runs";
import {
	listProcessRecords,
	readProjectRecord,
} from "@memory-codex/project-directory";
import { readCommandExitCode } from "@memory-codex/rollout";
import {
	automaticRecall,
	enroll,
	LATE_START_NOTICE,
	type MemoryRuntime,
	proposeCandidate,
	type RetryRequest,
	recordRetryReport,
	stagedSessionKeys,
} from "@vaultwire/memory-core";
import {
	EPOCH,
	enrolledService,
	type FakeReply,
	freezeMonotonic,
	handshakeReply,
	MEMORY_A,
	makeRepository,
	recallReply,
	tempDir,
	testRuntime,
	trackFiles,
} from "@vaultwire/memory-core/testing";
import { describe, expect, it } from "vitest";

/** Codex session ID of the first fixture thread. */
const SID_A = "01a27070-89f7-7832-a0d6-6b45c63c89dd";

/** Codex session ID of the second fixture thread in the same Codex process. */
const SID_B = "01a27070-89f7-7832-a0d6-6b45c63cbbbb";

/** Codex turn ID of the fixture turn. */
const TURN = "01a27070-8f51-7021-993c-f5daccfde345";

/** PID of the fixture Codex process. */
const CODEX_PID = 4242;

/** PID of a fixture Codex process that stopped. */
const DEAD_PID = 4141;

/** Enroll command that the fixture plugin names. */
const ENROLL = 'node "/opt/plugin/dist/cli.js" enroll';

/** Session key of the fixture thread `sessionId`. */
const keyOf = (sessionId: string) => threadSessionKey(CODEX_PID, sessionId);

/** One fixture Codex home with one rollout file per thread. */
interface CodexHome {
	/** Codex home folder. */
	home: string;
	/** Rollout path of `sessionId`. */
	transcript(sessionId: string): string;
	/** Add `[tool_use_id, exit_code]` items to the rollout of `sessionId`. */
	complete(sessionId: string, items: Array<[string, number]>): Promise<void>;
}

/** Make a Codex home with a new rollout (only `session_meta`) for each of `sessions`. */
async function codexHome(
	sessions: string[] = [SID_A, SID_B],
	meta: (sessionId: string) => Record<string, unknown> = (id) => ({ id }),
): Promise<CodexHome> {
	const home = await tempDir();
	const directory = join(home, "sessions", "2026", "12", "13");
	await mkdir(directory, { recursive: true });
	/** Rollout path of `sessionId`. */
	const transcript = (sessionId: string) =>
		join(directory, `rollout-2026-12-13T12-25-54-${sessionId}.jsonl`);
	for (const sessionId of sessions)
		await writeFile(
			transcript(sessionId),
			`${JSON.stringify({ type: "session_meta", payload: meta(sessionId) })}\n`,
		);
	return {
		home,
		transcript,
		complete: async (sessionId, items) => {
			for (const [id, code] of items)
				await appendFile(
					transcript(sessionId),
					`${JSON.stringify({
						type: "event_msg",
						payload: {
							type: "item_completed",
							item: { type: "CommandExecution", id, exit_code: code },
						},
					})}\n`,
				);
		},
	};
}

/** Hook standard input of `event` for `sessionId` in `cwd`, in the Codex 0.175.0 shape. */
function payload(
	event: string,
	cwd: string,
	sessionId: string,
	fields: Record<string, unknown> = {},
): string {
	return JSON.stringify({
		session_id: sessionId,
		turn_id: TURN,
		cwd,
		hook_event_name: event,
		model: "fixture",
		permission_mode: "default",
		...fields,
	});
}

/** Hook environment of the fixture Codex process. */
function environment(
	runtime: MemoryRuntime,
	codex: CodexHome | undefined,
	overrides: Partial<HookEnvironment> = {},
): HookEnvironment {
	return {
		runtime,
		codex: { pid: CODEX_PID },
		startedAt: overrides.startedAt ?? freezeMonotonic(runtime),
		enrollCommand: ENROLL,
		codexHome: codex?.home ?? "/nowhere",
		startRetry: () => {},
		alive: (pid) => pid === CODEX_PID,
		...overrides,
	};
}

/** Stored core state of the session key `key`, or `undefined`. */
async function storedState(runtime: MemoryRuntime, key: string) {
	const path = join(runtime.directories.state, "sessions", `${key}.json`);
	return readFile(path, "utf8").then(
		(text) =>
			JSON.parse(text) as {
				turn: { index: number } | null;
				deliberate: number;
				recalled: unknown[];
			},
		() => undefined,
	);
}

/** Run the `UserPromptSubmit` hook of `sessionId` in `cwd`. */
function prompt(
	env: HookEnvironment,
	cwd: string,
	sessionId: string,
	codex: CodexHome | undefined,
) {
	return handleHook(
		"UserPromptSubmit",
		payload("UserPromptSubmit", cwd, sessionId, {
			prompt: "fix parseRemote",
			...(codex ? { transcript_path: codex.transcript(sessionId) } : {}),
		}),
		env,
	);
}

/** Run the `SessionStart` hook of `sessionId` in `cwd`. Its input has no turn ID. */
function sessionStart(env: HookEnvironment, cwd: string, sessionId: string) {
	return handleHook(
		"SessionStart",
		payload("SessionStart", cwd, sessionId, {
			turn_id: undefined,
			transcript_path: null,
			source: "startup",
		}),
		env,
	);
}

/** Run the `PostToolUse` hook of `sessionId` for one shell `command` with `id`. */
function post(
	env: HookEnvironment,
	cwd: string,
	sessionId: string,
	command: string,
	id: string,
	codex: CodexHome | undefined,
) {
	return handleHook(
		"PostToolUse",
		payload("PostToolUse", cwd, sessionId, {
			tool_name: "Bash",
			tool_input: { command },
			tool_response: "",
			tool_use_id: id,
			...(codex ? { transcript_path: codex.transcript(sessionId) } : {}),
		}),
		env,
	);
}

/** Run the `Stop` hook of `sessionId`. */
function stop(env: HookEnvironment, cwd: string, sessionId: string) {
	return handleHook(
		"Stop",
		payload("Stop", cwd, sessionId, { stop_hook_active: false }),
		env,
	);
}

/** Candidate that cites one observed test command. */
function testCandidate(command: string, outcome: "pass" | "fail") {
	return {
		schema_version: 1,
		kind: "procedure",
		condition: "When the Codex hook wrapper changes",
		learning: "Run the package tests before the commit.",
		evidence: [{ type: "test", command, outcome, observation: "Observed." }],
		source: "packages/memory-codex/src/hooks.ts",
		recalled_ids: [],
	};
}

/** Status of a proposal of `sessionId` in `cwd` that cites `command` with `outcome`. */
async function proposal(
	runtime: MemoryRuntime,
	cwd: string,
	sessionId: string,
	command: string,
	outcome: "pass" | "fail",
) {
	return (
		await proposeCandidate(
			runtime,
			{ sessionKey: keyOf(sessionId), hostSessionId: sessionId, cwd },
			testCandidate(command, outcome),
		)
	).status;
}

/** Capture route that answers `created` and counts the calls. */
function countingCapture(counter: { calls: number }) {
	return () => {
		counter.calls += 1;
		return {
			status: 200,
			body: { result: "created", memory_id: MEMORY_A, etag: `"${EPOCH}.1"` },
		};
	};
}

describe("handleHook input rules", () => {
	it("gives no output for malformed input, an unknown event or a mismatched event", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		const env = environment(runtime, undefined);
		expect(await handleHook("UserPromptSubmit", "{", env)).toBeUndefined();
		expect(
			await handleHook("PreCompact", payload("PreCompact", path, SID_A), env),
		).toBeUndefined();
		expect(
			await handleHook(
				"Stop",
				payload("UserPromptSubmit", path, SID_A, { prompt: "x" }),
				env,
			),
		).toBeUndefined();
	});

	it("does nothing without a Codex process", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		expect(
			await prompt(
				environment(runtime, undefined, { codex: undefined }),
				path,
				SID_A,
				undefined,
			),
		).toBeUndefined();
	});
});

describe("handleHook in an unbound repository", () => {
	it("shows the enroll notice once per thread, and a resume in the same process keeps it", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		const codex = await codexHome();
		const env = environment(runtime, codex);
		const first = await prompt(env, path, SID_A, codex);
		expect(first?.systemMessage).toContain(`\`${ENROLL}\``);
		expect(first?.hookSpecificOutput).toEqual({
			hookEventName: "UserPromptSubmit",
			additionalContext: first?.systemMessage,
		});
		expect((await prompt(env, path, SID_B, codex))?.systemMessage).toContain(
			ENROLL,
		);
		expect(await prompt(env, path, SID_A, codex)).toBeUndefined();
		expect(await readProjectRecord(runtime, keyOf(SID_A), SID_A)).toEqual({
			host_session_id: SID_A,
			cwd: path,
			inherited: null,
			open: true,
		});
		await stop(env, path, SID_A);
		expect((await readProjectRecord(runtime, keyOf(SID_A), SID_A))?.open).toBe(
			false,
		);
	});

	it("gives no output for a turn past the recall deadline, and shows the notice on the next turn", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		const codex = await codexHome();
		const late = await prompt(
			environment(runtime, codex, { startedAt: performance.now() - 10_000 }),
			path,
			SID_A,
			codex,
		);
		expect(late).toBeUndefined();
		const next = await prompt(environment(runtime, codex), path, SID_A, codex);
		expect(next?.systemMessage).toContain(`\`${ENROLL}\``);
	});
});

describe("handleHook in a bound repository", () => {
	it("injects the recalled reference block", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () =>
				recallReply([
					{
						memory_id: MEMORY_A,
						condition: "When parseRemote fails",
						conclusion: "Check the insteadOf rule.",
					},
				]),
		});
		const codex = await codexHome();
		const output = await prompt(
			environment(runtime, codex),
			repository.path,
			SID_A,
			codex,
		);
		expect(output?.systemMessage).toBeUndefined();
		expect(output?.hookSpecificOutput?.additionalContext).toContain(
			"Check the insteadOf rule.",
		);
	});

	it("gives no context within the recall budget when the service hangs", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => ({ hang: true }),
		});
		const codex = await codexHome();
		const started = performance.now();
		const output = await prompt(
			environment(runtime, codex, { startedAt: started }),
			repository.path,
			SID_A,
			codex,
		);
		expect(output).toBeUndefined();
		// The deadline is 1.5 s and the service never answers. The bound leaves 1.5 s for noise.
		expect(performance.now() - started).toBeLessThan(3_000);
	});

	it("stores the fork as the inherited cause", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const codex = await codexHome([SID_A], (id) => ({
			id,
			forked_from_id: "01a270e7-9402-7812-85d1-99c1da3d94be",
		}));
		await prompt(environment(runtime, codex), repository.path, SID_A, codex);
		expect(
			(await readProjectRecord(runtime, keyOf(SID_A), SID_A))?.inherited,
		).toBe("forked");
	});

	it("keeps two interleaved threads of one Codex process apart", async () => {
		const counter = { calls: 0 };
		const { runtime, repository, service } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
			"POST /memory/v1/capture": countingCapture(counter),
		});
		const other = await makeRepository();
		const second = await enroll(runtime, {
			cwd: other.path,
			origin: service.origin,
			timeoutMs: 5_000,
		});
		expect(second.status).toBe("enrolled");
		const codex = await codexHome();
		await codex.complete(SID_A, [["exec-a", 0]]);
		await codex.complete(SID_B, [["exec-b", 1]]);
		const retries: RetryRequest[] = [];
		const env = environment(runtime, codex, {
			startRetry: (request) => retries.push(request),
		});
		await prompt(env, repository.path, SID_A, codex);
		await prompt(env, other.path, SID_B, codex);
		await post(env, repository.path, SID_A, "bun run test", "exec-a", codex);
		await post(env, other.path, SID_B, "bun run lint", "exec-b", codex);
		await prompt(env, repository.path, SID_A, codex);
		expect(
			await proposal(runtime, repository.path, SID_A, "bun run lint", "fail"),
		).toBe("rejected");
		expect(
			await proposal(runtime, repository.path, SID_A, "bun run test", "pass"),
		).toBe("staged");
		expect(
			await proposal(runtime, other.path, SID_B, "bun run lint", "fail"),
		).toBe("staged");
		expect(await stop(env, repository.path, SID_A)).toBeUndefined();
		expect(retries).toEqual([{ kind: "session", sessionKey: keyOf(SID_A) }]);
		expect(await stop(env, other.path, SID_B)).toBeUndefined();
		expect(retries[1]).toEqual({ kind: "session", sessionKey: keyOf(SID_B) });
		// The sender process sends the entries. The hook does not.
		expect(counter.calls).toBe(0);
	});

	it("reads the rollout only for a test command that the core classifier accepts", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const codex = await codexHome();
		const reads: string[] = [];
		const env = environment(runtime, codex, {
			readExitCode: async (query) => {
				reads.push(query.toolUseId);
				return 0;
			},
		});
		await prompt(env, repository.path, SID_A, codex);
		await post(
			env,
			repository.path,
			SID_A,
			"bun run e2e || true",
			"exec-masked",
			codex,
		);
		await post(env, repository.path, SID_A, "ls -la", "exec-ls", codex);
		await post(env, repository.path, SID_A, "bun run test", "exec-test", codex);
		expect(reads).toEqual(["exec-test"]);
	});

	it("does not wait for an absent exit code, and reads it again at the next event", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const codex = await codexHome();
		const reads: string[] = [];
		const env = environment(runtime, codex, {
			readExitCode: async (query) => {
				reads.push(query.toolUseId);
				return reads.length === 1 ? undefined : 0;
			},
		});
		const cwd = repository.path;
		await prompt(env, cwd, SID_A, codex);
		await post(env, cwd, SID_A, "bun run test", "exec-1", codex);
		expect(reads).toEqual(["exec-1"]);
		expect(await readPendingRuns(runtime, keyOf(SID_A))).toHaveLength(1);
		await post(env, cwd, SID_A, "ls", "exec-2", codex);
		expect(reads).toEqual(["exec-1", "exec-1"]);
		expect(await readPendingRuns(runtime, keyOf(SID_A))).toEqual([]);
		expect(await proposal(runtime, cwd, SID_A, "bun run test", "pass")).toBe(
			"staged",
		);
	});

	it("starts a retry for the staged entries of a stopped Codex process, one time per thread", async () => {
		const counter = { calls: 0 };
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
			"POST /memory/v1/capture": countingCapture(counter),
		});
		const codex = await codexHome();
		const deadKey = threadSessionKey(DEAD_PID, SID_A);
		const liveKey = threadSessionKey(CODEX_PID, SID_B);
		for (const [key, sessionId] of [
			[deadKey, SID_A],
			[liveKey, SID_B],
		] as const) {
			await automaticRecall(runtime, {
				sessionKey: key,
				hostSessionId: sessionId,
				cwd: repository.path,
				turnId: TURN,
				prompt: "x",
				startedAt: freezeMonotonic(runtime),
			});
			expect(
				(
					await proposeCandidate(
						runtime,
						{ sessionKey: key, hostSessionId: sessionId, cwd: repository.path },
						{
							...testCandidate("bun run test", "pass"),
							evidence: [
								{ type: "user_statement", observation: "The owner said so." },
							],
						},
					)
				).status,
			).toBe("staged");
		}
		const retries: [RetryRequest, string][] = [];
		const env = environment(runtime, codex, {
			startRetry: (request, cwd) => retries.push([request, cwd]),
		});
		const third = "01a27070-89f7-7832-a0d6-6b45c63ccccc";
		await writeFile(
			codex.transcript(third),
			`${JSON.stringify({ type: "session_meta", payload: { id: third } })}\n`,
		);
		const request = { kind: "stranded", sessionKey: keyOf(third) };
		await sessionStart(env, repository.path, third);
		expect(retries).toEqual([[request, repository.path]]);
		// The prompt starts it only for a thread whose SessionStart hook did not run.
		await prompt(env, repository.path, third, codex);
		expect(retries).toHaveLength(1);
		const fourth = "01a27070-89f7-7832-a0d6-6b45c63cdddd";
		await prompt(env, repository.path, fourth, undefined);
		await prompt(env, repository.path, fourth, undefined);
		expect(retries.slice(1)).toEqual([
			[{ kind: "stranded", sessionKey: keyOf(fourth) }, repository.path],
		]);
		// No hook sends the entries itself.
		expect(counter.calls).toBe(0);
		expect(await stagedSessionKeys(runtime, { prefix: "codex-" })).toEqual(
			[deadKey, liveKey].sort(),
		);
	});

	it("runs the handshake at SessionStart, so the first prompt sends only the recall", async () => {
		const { service, runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const codex = await codexHome();
		const env = environment(runtime, codex);
		expect(await sessionStart(env, repository.path, SID_A)).toBeUndefined();
		expect(service.seen.map((request) => request.path)).toEqual([
			"/memory/v1/handshake",
		]);
		service.seen.length = 0;
		await prompt(env, repository.path, SID_A, codex);
		expect(service.seen.map((request) => request.path)).toEqual([
			"/memory/v1/recall",
		]);
		expect(
			(await readProjectRecord(runtime, keyOf(SID_A), SID_A))?.inherited,
		).toBeNull();
	});

	it("ends SessionStart at 1,500 ms from the process start when the service hangs", async () => {
		let hang = false;
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/handshake": () =>
				hang ? { hang: true } : handshakeReply(),
		});
		hang = true;
		const begin = performance.now();
		await sessionStart(
			environment(runtime, undefined, {
				startedAt: performance.now() - 1_200,
			}),
			repository.path,
			SID_A,
		);
		// 300 ms are left. A handler that starts a new budget ends after 1.5 s.
		expect(performance.now() - begin).toBeLessThan(1_300);
	});

	it("starts no stranded retry at SessionStart in an unbound checkout", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const context = {
			sessionKey: threadSessionKey(DEAD_PID, SID_A),
			hostSessionId: SID_A,
			cwd: repository.path,
		};
		await automaticRecall(runtime, {
			...context,
			turnId: TURN,
			prompt: "x",
			startedAt: freezeMonotonic(runtime),
		});
		const staged = await proposeCandidate(runtime, context, {
			...testCandidate("bun run test", "pass"),
			evidence: [{ type: "user_statement", observation: "The owner said so." }],
		});
		expect(staged.status).toBe("staged");
		const retries: RetryRequest[] = [];
		const env = environment(runtime, undefined, {
			startRetry: (request) => retries.push(request),
		});
		const { path } = await makeRepository("git@github.com:example/other.git");
		await sessionStart(env, path, SID_B);
		expect(retries).toEqual([]);
		await sessionStart(env, repository.path, SID_B);
		expect(retries).toHaveLength(1);
	});

	it("shows the report of a background send once, at the next prompt", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const codex = await codexHome();
		const env = environment(runtime, codex);
		const report = {
			acknowledged: {
				created: 0,
				replaced: 0,
				duplicate: 0,
				retired: 0,
				conflict: 1,
				failed: 0,
			},
			pending: { uncertain: 0, deferred: 0 },
			acknowledged_not_deleted: 0,
			unresolved: 0,
		};
		const shown = {
			systemMessage: "Vaultwire memory: 1 conflict.",
		};
		const cwd = repository.path;
		await recordRetryReport(runtime, keyOf(SID_A), report);
		expect(await prompt(env, cwd, SID_A, codex)).toEqual(shown);
		expect(await prompt(env, cwd, SID_A, codex)).toBeUndefined();
	});

	it("still finds the earlier turns of a thread that SessionStart prepared", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const codex = await codexHome([SID_A], (id) => ({
			id,
			forked_from_id: SID_B,
		}));
		const env = environment(runtime, codex);
		await sessionStart(env, repository.path, SID_A);
		await prompt(env, repository.path, SID_A, codex);
		expect(
			(await readProjectRecord(runtime, keyOf(SID_A), SID_A))?.inherited,
		).toBe("forked");
	});

	it("starts a sender at Stop only for a staged entry", async () => {
		const counter = { calls: 0 };
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
			"POST /memory/v1/capture": countingCapture(counter),
		});
		const codex = await codexHome();
		await codex.complete(SID_A, [["exec-pass", 0]]);
		const retries: unknown[] = [];
		const env = environment(runtime, codex, {
			startRetry: (request, cwd) => retries.push([request, cwd]),
		});
		const cwd = repository.path;
		await prompt(env, cwd, SID_A, codex);
		await stop(env, cwd, SID_A);
		expect(retries).toEqual([]);
		await prompt(env, cwd, SID_A, codex);
		await post(env, cwd, SID_A, "bun run test", "exec-pass", codex);
		await proposal(runtime, cwd, SID_A, "bun run test", "pass");
		expect(await stop(env, cwd, SID_A)).toBeUndefined();
		expect(retries).toEqual([
			[{ kind: "session", sessionKey: keyOf(SID_A) }, cwd],
		]);
		expect(counter.calls).toBe(0);
	});

	it("opens the turn of a lost prompt at the next tool event", async () => {
		const { runtime, repository, service } = await enrolledService({});
		const codex = await codexHome();
		const env = environment(runtime, codex);
		await post(env, repository.path, SID_A, "ls", "exec-a", codex);
		expect(
			(await listProcessRecords(runtime, CODEX_PID)).map(({ key, open }) => [
				key,
				open,
			]),
		).toEqual([[keyOf(SID_A), true]]);
		expect(service.seen).toEqual([]);
		// A second thread, such as a subagent, gets no turn while the first one works. With two
		// open threads, the server could not name the caller of a tool.
		await post(env, repository.path, SID_B, "ls", "exec-b", codex);
		expect(await listProcessRecords(runtime, CODEX_PID)).toHaveLength(1);
	});

	it("shows a recall limit to the user only", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => ({
				status: 429,
				body: { error: "capped", message: "Recall limit." },
			}),
		});
		const codex = await codexHome();
		const env = environment(runtime, codex);
		const output = await prompt(env, repository.path, SID_A, codex);
		expect(output?.systemMessage).toContain("recall limit");
		expect(output?.hookSpecificOutput).toBeUndefined();
	});

	it("checks beside the prompt that the memory server opened the turn", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const codex = await codexHome();
		const env = environment(runtime, codex, {
			checkLimits: { firstMs: 60, nextMs: 60 },
		});
		const input = payload("UserPromptSubmit", repository.path, SID_A, {
			prompt: "fix parseRemote",
		});
		expect(await handleHook("PromptCheck", input, env)).toEqual({
			systemMessage: LATE_START_NOTICE,
		});
		await prompt(env, repository.path, SID_A, codex);
		expect(await handleHook("PromptCheck", input, env)).toBeUndefined();
	});

	it("keeps the open turn of the parent when a subagent of the session gets its prompt", async () => {
		const { runtime, repository, service } = await enrolledService({
			"POST /memory/v1/recall": () =>
				recallReply([
					{
						memory_id: MEMORY_A,
						condition: "When parseRemote fails",
						conclusion: "Check the insteadOf rule.",
					},
				]),
		});
		const codex = await codexHome();
		await prompt(environment(runtime, codex), repository.path, SID_A, codex);
		const before = await storedState(runtime, keyOf(SID_A));
		expect(before?.recalled).toHaveLength(1);
		const sent = service.seen.length;
		const path = join(
			runtime.directories.state,
			"codex",
			"projects",
			`${keyOf(SID_A)}.json`,
		);
		const old = new Date(Date.now() - 60_000);
		await utimes(path, old, old);
		// Codex gives the subagent the session ID of its parent and a thread of its own.
		const child = environment(runtime, codex, { threadId: SID_B });
		for (const [event, fields] of [
			["UserPromptSubmit", { prompt: "fix parseRemote" }],
			["Stop", { stop_hook_active: false }],
		] as const)
			expect(
				await handleHook(
					event,
					payload(event, repository.path, SID_A, {
						turn_id: "01a27c73-12bb-71c0-80ef-86e10f2c3340",
						transcript_path: codex.transcript(SID_B),
						...fields,
					}),
					child,
				),
			).toBeUndefined();
		expect(await storedState(runtime, keyOf(SID_A))).toEqual(before);
		expect(service.seen).toHaveLength(sent);
		// The server of the subagent started later. The record is now new enough for its tools.
		const [record] = await listProcessRecords(runtime, CODEX_PID);
		expect(record?.open).toBe(true);
		expect(record?.writtenAt).toBeGreaterThan(old.getTime() + 30_000);
	});

	it("opens no turn from a tool event of a subagent", async () => {
		const { runtime, repository } = await enrolledService({});
		const codex = await codexHome();
		const child = environment(runtime, codex, { threadId: SID_B });
		await post(child, repository.path, SID_A, "ls", "exec-1", codex);
		expect((await storedState(runtime, keyOf(SID_A)))?.turn ?? null).toBeNull();
		expect(await listProcessRecords(runtime, CODEX_PID)).toEqual([]);
	});

	it("gives no false line for a review thread, whose command hook names no subagent", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const codex = await codexHome();
		const limits = { checkLimits: { firstMs: 60, nextMs: 60 } };
		const server = environment(runtime, codex, { threadId: SID_B });
		const command = environment(runtime, codex, limits);
		/** Send the prompt of one review to the server, and then run the check beside it. */
		const review = async (turnId: string) => {
			const input = payload("UserPromptSubmit", repository.path, SID_A, {
				turn_id: turnId,
				prompt: "review the diff",
			});
			expect(
				await handleHook("UserPromptSubmit", input, server),
			).toBeUndefined();
			expect(await handleHook("PromptCheck", input, command)).toBeUndefined();
		};
		// A review in a new session, and a second one.
		await review("review-1");
		await review("review-2");
		// A review after a turn of the user, a minute later.
		await prompt(environment(runtime, codex), repository.path, SID_A, codex);
		const state = join(
			runtime.directories.state,
			"sessions",
			`${keyOf(SID_A)}.json`,
		);
		const old = new Date(Date.now() - 60_000);
		await utimes(state, old, old);
		await review("review-3");
		expect((await storedState(runtime, keyOf(SID_A)))?.turn?.index).toBe(1);
		// A prompt that the server did not take still gets the line.
		const lost = payload("UserPromptSubmit", repository.path, SID_A, {
			turn_id: "review-4",
			prompt: "x",
		});
		expect(
			(await handleHook("PromptCheck", lost, command))?.systemMessage,
		).toContain("does not answer");
	});

	it("never checks the memory server for the prompt of a subagent", async () => {
		const { runtime, repository } = await enrolledService({});
		const codex = await codexHome();
		const env = environment(runtime, codex, {
			checkLimits: { firstMs: 60, nextMs: 60 },
		});
		const input = payload("UserPromptSubmit", repository.path, SID_A, {
			agent_id: SID_B,
			agent_type: "default",
			prompt: "fix parseRemote",
		});
		expect(await handleHook("PromptCheck", input, env)).toBeUndefined();
	});

	it("keeps memory on in an ephemeral session, whose transcript path is null", async () => {
		const { runtime, repository, service } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		await handleHook(
			"UserPromptSubmit",
			payload("UserPromptSubmit", repository.path, SID_A, {
				prompt: "fix parseRemote",
				transcript_path: null,
			}),
			environment(runtime, undefined),
		);
		expect(service.seen.map((request) => request.path)).toContain(
			"/memory/v1/recall",
		);
	});

	it("keeps a test run without an exit code as pending, and resolves it on the next hook", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const codex = await codexHome();
		const env = environment(runtime, codex);
		await prompt(env, repository.path, SID_A, codex);
		await post(env, repository.path, SID_A, "bun run test", "exec-long", codex);
		expect(
			(await readPendingRuns(runtime, keyOf(SID_A))).map(
				(run) => run.tool_use_id,
			),
		).toEqual(["exec-long"]);
		expect(
			await proposal(runtime, repository.path, SID_A, "bun run test", "pass"),
		).toBe("rejected");
		await codex.complete(SID_A, [["exec-long", 0]]);
		await post(env, repository.path, SID_A, "ls", "exec-ls", codex);
		expect(await readPendingRuns(runtime, keyOf(SID_A))).toEqual([]);
		expect(
			await proposal(runtime, repository.path, SID_A, "bun run test", "pass"),
		).toBe("staged");
	});

	it("drops a pending run that Stop cannot resolve, and records nothing for it", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const codex = await codexHome();
		const env = environment(runtime, codex);
		await prompt(env, repository.path, SID_A, codex);
		await post(
			env,
			repository.path,
			SID_A,
			"bun run test",
			"exec-never",
			codex,
		);
		await stop(env, repository.path, SID_A);
		expect(await readPendingRuns(runtime, keyOf(SID_A))).toEqual([]);
		expect(
			await proposal(runtime, repository.path, SID_A, "bun run test", "pass"),
		).toBe("rejected");
	});

	it("records nothing for an ephemeral session without a rollout, and stores no_rollout", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const env = environment(runtime, undefined);
		await prompt(env, repository.path, SID_A, undefined);
		expect(
			await post(
				env,
				repository.path,
				SID_A,
				"bun run test",
				"exec-1",
				undefined,
			),
		).toBeUndefined();
		expect(await readPendingRuns(runtime, keyOf(SID_A))).toEqual([]);
		expect(
			(await readProjectRecord(runtime, keyOf(SID_A), SID_A))?.inherited,
		).toBe("no_rollout");
	});

	it("skips the flush when a Stop hook already continued the turn", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		expect(
			await handleHook(
				"Stop",
				payload("Stop", repository.path, SID_A, { stop_hook_active: true }),
				environment(runtime, undefined),
			),
		).toBeUndefined();
	});

	it("never writes the rollout content to the memory home", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const codex = await codexHome();
		const path = codex.transcript(SID_A);
		await appendFile(
			path,
			`${JSON.stringify({ payload: { text: "SECRET-exec-pass" } })}\n`,
		);
		await codex.complete(SID_A, [["exec-pass", 0]]);
		expect(await readFile(path, "utf8")).toContain("SECRET");
		const env = environment(runtime, codex);
		await prompt(env, repository.path, SID_A, codex);
		await post(env, repository.path, SID_A, "bun run test", "exec-pass", codex);
		const grep = spawnSync(
			"grep",
			[
				"-r",
				"-l",
				"SECRET",
				runtime.directories.state,
				runtime.directories.config,
			],
			{ encoding: "utf8" },
		);
		expect(grep.stdout).toBe("");
		expect(grep.status).toBe(1);
	});
});

/** Reply with the memory of the fixture failure. */
const KNOWN = recallReply([
	{
		memory_id: MEMORY_A,
		condition: "When ERR_VALVE_SHUT stops a build",
		conclusion: "Start the valve daemon.",
	},
]);

/** Reply of a service that reached its recall limit. */
const CAPPED: FakeReply = {
	status: 429,
	body: { error: "capped", message: "No." },
};

describe("recall during work", () => {
	/** Open turn of thread A whose service knows one memory after the first prompt. */
	async function workFixture(reply: FakeReply = KNOWN) {
		let calls = 0;
		const fixture = await enrolledService({
			"POST /memory/v1/recall": () => (calls++ === 0 ? recallReply([]) : reply),
		});
		await trackFiles(fixture.repository.path, {
			"src/valve.ts": "fail('ERR_VALVE_SHUT');\n",
		});
		const codex = await codexHome();
		let reads = 0;
		const env = environment(fixture.runtime, codex, {
			readExitCode: async (query) => {
				reads += 1;
				return readCommandExitCode(query);
			},
		});
		const cwd = fixture.repository.path;
		await prompt(env, cwd, SID_A, codex);
		/** Finish one shell command with `output` and `code`. No code: the rollout has none. */
		const run = async (
			id: string,
			output: unknown,
			code: number | undefined,
			command = "make build",
		) => {
			if (code !== undefined) await codex.complete(SID_A, [[id, code]]);
			return handleHook(
				"PostToolUse",
				payload("PostToolUse", cwd, SID_A, {
					tool_name: "Bash",
					tool_input: { command },
					tool_response: output,
					tool_use_id: id,
					transcript_path: codex.transcript(SID_A),
				}),
				env,
			);
		};
		return { ...fixture, codex, run, reads: () => reads };
	}

	it("gives the memory of a new failure to the model", async () => {
		const { run } = await workFixture();
		expect(await run("exec-1", "Error: ERR_VALVE_SHUT\n", 2)).toEqual({
			hookSpecificOutput: {
				hookEventName: "PostToolUse",
				additionalContext: expect.stringContaining("Start the valve daemon."),
			},
		});
	});

	it("tells the user when a failure finds the recall limit", async () => {
		const { run } = await workFixture(CAPPED);
		expect(await run("exec-1", "Error: ERR_VALVE_SHUT\n", 2)).toEqual({
			systemMessage: expect.stringContaining("recall limit"),
		});
	});

	it("gives the memory of a new failure to the subagent that ran the command", async () => {
		const { runtime, repository, codex } = await workFixture();
		await codex.complete(SID_B, [["exec-1", 2]]);
		const output = await handleHook(
			"PostToolUse",
			payload("PostToolUse", repository.path, SID_A, {
				turn_id: "01a27c73-12bb-71c0-80ef-86e10f2c3340",
				tool_name: "Bash",
				tool_input: { command: "make build" },
				tool_response: "Error: ERR_VALVE_SHUT",
				tool_use_id: "exec-1",
				transcript_path: codex.transcript(SID_B),
			}),
			environment(runtime, codex, { threadId: SID_B }),
		);
		expect(output?.hookSpecificOutput?.additionalContext).toContain(
			"Start the valve daemon.",
		);
		const state = await storedState(runtime, keyOf(SID_A));
		expect(state?.turn?.index).toBe(1);
		expect(state?.deliberate).toBe(1);
	});

	it("takes the test run of a subagent as evidence, also when its exit code comes later", async () => {
		const { runtime, repository, codex } = await workFixture();
		const child = environment(runtime, codex, { threadId: SID_B });
		/** Finish one shell command of the subagent. Its rollout has no exit code yet. */
		const send = (id: string, command: string) =>
			handleHook(
				"PostToolUse",
				payload("PostToolUse", repository.path, SID_A, {
					tool_name: "Bash",
					tool_input: { command },
					tool_response: "",
					tool_use_id: id,
					transcript_path: codex.transcript(SID_B),
				}),
				child,
			);
		await send("exec-1", "bun run test");
		expect(await readPendingRuns(runtime, keyOf(SID_A))).toHaveLength(1);
		await codex.complete(SID_B, [["exec-1", 0]]);
		await send("exec-2", "ls");
		expect(await readPendingRuns(runtime, keyOf(SID_A))).toEqual([]);
	});

	it("reads the text of a structured response", async () => {
		const { run } = await workFixture();
		const response = [{ type: "text", text: "start\nERR_VALVE_SHUT\nend" }];
		expect(await run("exec-1", response, 1)).toBeDefined();
	});

	it("does nothing for a passed command or an unknown exit code", async () => {
		const { run, service } = await workFixture();
		expect(await run("exec-1", "ERR_VALVE_SHUT", 0)).toBeUndefined();
		expect(await run("exec-2", "ERR_VALVE_SHUT", undefined)).toBeUndefined();
		expect(
			service.seen.filter((item) => item.path === "/memory/v1/recall"),
		).toHaveLength(1);
	});

	it("does not wait for the exit code of a command with an error in its output", async () => {
		const { run, reads, service } = await workFixture();
		expect(await run("exec-1", "ERR_VALVE_SHUT", undefined)).toBeUndefined();
		expect(reads()).toBe(1);
		// The same error of a later failed command is still new.
		expect(await run("exec-2", "ERR_VALVE_SHUT", 1)).toBeDefined();
		expect(
			service.seen.filter((item) => item.path === "/memory/v1/recall"),
		).toHaveLength(2);
	});

	it("reads the rollout only for a signature or a test command, and one time", async () => {
		const { run, reads } = await workFixture();
		await run("exec-1", "a.txt\nb.txt", 0, "ls");
		expect(reads()).toBe(0);
		await run("exec-2", "ERR_VALVE_SHUT", 1, "bun test");
		expect(reads()).toBe(1);
	});
});
