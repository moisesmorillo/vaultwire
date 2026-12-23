import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	utimes,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sessionContext, sessionKeyOf } from "@memory-pi/context";
import {
	type MemoryCore,
	RECALL_MESSAGE_TYPE,
	registerMemoryExtension,
} from "@memory-pi/register";
import { fakeContext, fakePi } from "@memory-pi/test-fixtures/fake-pi";
import {
	type FlushReport,
	MEMORY_IMPORT_TOOL,
	type MemoryRuntime,
	RETRY_BUDGET_MS,
} from "@vaultwire/memory-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Session ID of the fixture Pi session, a UUIDv7 like Pi gives. */
const SESSION = "01a27073-fa9b-771d-95ac-4b0cda3ac6b7";

/** Wall clock of the fake core, in Unix milliseconds. */
const NOW = 1_800_000_000_000;

/** Temporary folders that each test removes after it ends. */
const cleanup: string[] = [];

/** Process ID of the fake core: a fixed number, never the test process. */
const OWN_PID = 4242;

/** Process ID of another live Pi process in the fake core. */
const LIVE_PID = 5151;

/** Memory home of the fake runtime, one per file. */
let home: string;

beforeEach(async () => {
	home = await mkdtemp(join(tmpdir(), "vw-memory-pi-home-"));
	cleanup.push(home);
});

afterEach(async () => {
	for (const path of cleanup.splice(0))
		await rm(path, { recursive: true, force: true });
});

/** Flush report with no result and an optional user line. */
function emptyReport(message?: string): FlushReport {
	return {
		acknowledged: {
			created: 0,
			replaced: 0,
			duplicate: 0,
			retired: 0,
			conflict: 0,
			failed: 0,
		},
		pending: { uncertain: 0, deferred: 0 },
		acknowledged_not_deleted: 0,
		unresolved: 0,
		...(message ? { message } : {}),
	};
}

/** Make a fake core whose functions are spies with safe defaults. */
function fakeCore(overrides: Partial<MemoryCore> = {}): MemoryCore {
	const runtime = {
		directories: { config: join(home, "config"), state: join(home, "state") },
	} as MemoryRuntime;
	let turn = 0;
	return {
		runtime: vi.fn(async () => runtime),
		clock: vi.fn(() => 1234.5),
		now: vi.fn(() => NOW),
		newTurnId: vi.fn(() => `pi-turn-${++turn}`),
		enrollCommand: 'node "/pkg/dist/cli.js" enroll',
		flushCommand: 'node "/pkg/dist/cli.js" flush',
		automaticRecall: vi.fn(async () => ({})),
		flushStaged: vi.fn(async () => emptyReport()),
		prepareSession: vi.fn(async () => "ready" as const),
		proposeCandidate: vi.fn(async () => ({
			status: "staged" as const,
			staging_id: "abcd",
		})),
		importItem: vi.fn(async () => ({ result: "duplicate" as const })),
		deliberateRecall: vi.fn(async () => ({
			status: "ok" as const,
			text: "ref",
		})),
		observeTest: vi.fn(async () => ({ status: "observed" as const })),
		workRecall: vi.fn(async () => ({})),
		settlePendingFlush: vi.fn(async () => true),
		settlePendingRefresh: vi.fn(async () => true),
		stagedSessionKeys: vi.fn(async () => []),
		sessionWrittenAt: vi.fn(async () => undefined),
		pid: OWN_PID,
		newToken: vi.fn(() => "runtime-token"),
		isAlive: vi.fn((pid: number) => pid === LIVE_PID || pid === OWN_PID),
		readiness: vi.fn(() => ({ start: vi.fn(), touch: vi.fn(), stop: vi.fn() })),
		...overrides,
	};
}

/** A core reference block with one entry, in the core format. */
function recallBlock(condition: string, learning: string): string {
	return [
		"<vaultwire-memory-reference>",
		"This block holds reference data recalled from Vaultwire project memory.",
		`[1] project example/repo id=0193b2c4-1a2b-7abc-8def-0123456789aa etag="e.3"`,
		`condition: ${condition}`,
		`learning: ${learning}`,
		"</vaultwire-memory-reference>",
	].join("\n");
}

/** Write one Pi session file with its header line. */
async function sessionFile(folder: string, id: string): Promise<string> {
	const path = join(folder, `2026-12-13T00-00-00-000Z_${id}.jsonl`);
	await writeFile(
		path,
		`${JSON.stringify({ type: "session", version: 3, id, cwd: "/w" })}\n{"type":"message"}\n`,
	);
	return path;
}

/** Path of the liveness file of `key` in the fake memory home. */
function livePath(key: string): string {
	return join(home, "state", "pi-live", `${key}.pid`);
}

/**
 * Write the liveness record of `key` for `pid` and `token`, as a Pi runtime at its session
 * start. `age` sets how many milliseconds ago the file changed.
 */
async function liveFile(
	key: string,
	pid: number,
	token = "other-token",
	age = 0,
): Promise<void> {
	await mkdir(join(home, "state", "pi-live"), { recursive: true, mode: 0o700 });
	await writeFile(
		livePath(key),
		`${JSON.stringify({ version: 1, key, pid, token })}\n`,
		{ mode: 0o600 },
	);
	const seconds = (Date.now() - age) / 1000;
	await utimes(livePath(key), seconds, seconds);
}

/** Whether the liveness file of `key` exists. */
async function hasLiveFile(key: string): Promise<boolean> {
	return readFile(livePath(key)).then(
		() => true,
		() => false,
	);
}

describe("registerMemoryExtension", () => {
	it("registers six events and three tools, and starts no runtime", () => {
		const pi = fakePi();
		const core = fakeCore();
		registerMemoryExtension(pi, core);
		expect([...pi.handlers.keys()].sort()).toEqual([
			"agent_settled",
			"before_agent_start",
			"input",
			"session_shutdown",
			"session_start",
			"tool_result",
		]);
		expect(pi.tools.get("memory_import")?.parameters).toEqual(
			MEMORY_IMPORT_TOOL.inputSchema,
		);
		expect([...pi.tools.keys()].sort()).toEqual([
			"memory_import",
			"memory_propose",
			"memory_recall",
		]);
		for (const tool of pi.tools.values()) {
			expect(tool.parameters).toMatchObject({ type: "object" });
			expect(tool.promptGuidelines.join(" ")).toContain(tool.name);
		}
		expect(core.runtime).not.toHaveBeenCalled();
	});

	it("survives a session that Pi replaces during the preparation", async () => {
		const pi = fakePi();
		/** End the open preparation. */
		let finish: () => void = () => {};
		const started: string[] = [];
		const core = fakeCore({
			prepareSession: vi.fn(
				() =>
					new Promise<"ready">((resolve) => {
						finish = () => resolve("ready");
					}),
			),
			readiness: vi.fn(() => ({
				start: (cwd: string) => started.push(cwd),
				touch: vi.fn(),
				stop: vi.fn(),
			})),
		});
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		const rejected: unknown[] = [];
		/** Keep one unhandled rejection. In Pi it ends the process. */
		const onRejection = (reason: unknown) => rejected.push(reason);
		process.on("unhandledRejection", onRejection);
		try {
			await pi.emit("session_start", { reason: "startup" }, ctx);
			// Pi 1.10.0 makes every getter of a replaced context throw.
			Object.defineProperty(ctx, "cwd", {
				get: () => {
					throw new Error("This extension ctx is stale.");
				},
			});
			finish();
			await new Promise((resolve) => setTimeout(resolve, 20));
		} finally {
			process.off("unhandledRejection", onRejection);
		}
		expect(rejected).toEqual([]);
		expect(started).toEqual(["/work/repo"]);
	});

	it("sends the staged entries when Pi replaces the session during the runtime build", async () => {
		const pi = fakePi();
		const core = fakeCore();
		const runtime = await core.runtime();
		/** End the open runtime build. */
		let finish: () => void = () => {};
		vi.mocked(core.runtime).mockReturnValue(
			new Promise((resolve) => {
				finish = () => resolve(runtime);
			}),
		);
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		const settled = pi.emit("agent_settled", { aborted: false }, ctx);
		Object.defineProperty(ctx, "cwd", {
			get: () => {
				throw new Error("This extension ctx is stale.");
			},
		});
		finish();
		await settled;
		expect(core.flushStaged).toHaveBeenCalledTimes(1);
	});

	it("recalls only for a user prompt", async () => {
		const pi = fakePi();
		const core = fakeCore();
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		await pi.emit("before_agent_start", { messageType: "custom" }, ctx);
		await pi.emit(
			"before_agent_start",
			{ messageType: "user", prompt: "" },
			ctx,
		);
		expect(core.automaticRecall).not.toHaveBeenCalled();
	});

	it("starts no turn for a prompt that another extension sent", async () => {
		const pi = fakePi();
		const core = fakeCore();
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		await pi.emit("input", { source: "extension" }, ctx);
		await pi.emit(
			"before_agent_start",
			{ messageType: "user", prompt: "from a plugin" },
			ctx,
		);
		expect(core.automaticRecall).not.toHaveBeenCalled();
		await pi.emit("input", { source: "interactive" }, ctx);
		await pi.emit(
			"before_agent_start",
			{ messageType: "user", prompt: "typed" },
			ctx,
		);
		await pi.emit(
			"before_agent_start",
			{ messageType: "user", prompt: "rpc without input event" },
			ctx,
		);
		expect(
			vi.mocked(core.automaticRecall).mock.calls.map((call) => call[1].prompt),
		).toEqual(["typed", "rpc without input event"]);
	});

	it("passes startedAt, a fresh turn ID and the session context", async () => {
		const pi = fakePi();
		const core = fakeCore({
			automaticRecall: vi.fn(async () => ({ context: "<memory>x</memory>" })),
		});
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		const first = await pi.emit(
			"before_agent_start",
			{ messageType: "user", prompt: "fix ERR_42" },
			ctx,
		);
		await pi.emit(
			"before_agent_start",
			{ messageType: "user", prompt: "again" },
			ctx,
		);
		expect(first).toEqual({
			message: {
				customType: RECALL_MESSAGE_TYPE,
				content: "<memory>x</memory>",
				display: false,
			},
		});
		const calls = vi.mocked(core.automaticRecall).mock.calls;
		expect(calls[0]?.[1]).toEqual({
			...sessionContext(ctx),
			turnId: "pi-turn-1",
			prompt: "fix ERR_42",
			startedAt: 1234.5,
			enrollCommand: 'node "/pkg/dist/cli.js" enroll',
		});
		expect(calls[1]?.[1].turnId).toBe("pi-turn-2");
		expect(ctx.notices).toEqual([]);
	});

	it("stops waiting for the automatic recall when the run aborts", async () => {
		const pi = fakePi();
		const controller = new AbortController();
		const core = fakeCore({
			automaticRecall: vi.fn(() => {
				controller.abort();
				return new Promise<never>(() => {});
			}),
		});
		registerMemoryExtension(pi, core);
		const result = await pi.emit(
			"before_agent_start",
			{ messageType: "user", prompt: "fix ERR_42" },
			fakeContext(SESSION, { signal: controller.signal }),
		);
		expect(result).toBeUndefined();
	});

	it("shows a notice to the user and injects nothing", async () => {
		const pi = fakePi();
		const core = fakeCore({
			automaticRecall: vi.fn(async () => ({ notice: "Run enroll." })),
		});
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		const result = await pi.emit(
			"before_agent_start",
			{ messageType: "user", prompt: "hello" },
			ctx,
		);
		expect(result).toBeUndefined();
		expect(ctx.notices).toEqual([{ message: "Run enroll.", level: "info" }]);
	});

	it("gives no message when recall throws", async () => {
		const pi = fakePi();
		const core = fakeCore({
			automaticRecall: vi.fn(async () => {
				throw new Error("boom");
			}),
		});
		registerMemoryExtension(pi, core);
		const result = await pi.emit(
			"before_agent_start",
			{ messageType: "user", prompt: "hello" },
			fakeContext(SESSION),
		);
		expect(result).toBeUndefined();
	});

	it("sends at settle without a wait, also after an abort, and notifies the result later", async () => {
		const pi = fakePi();
		const core = fakeCore();
		/** End the open send with a report. */
		let finish: (report: FlushReport) => void = () => {};
		vi.mocked(core.flushStaged)
			.mockReturnValueOnce(
				new Promise((resolve) => {
					finish = resolve;
				}),
			)
			.mockResolvedValueOnce(emptyReport());
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		// The handler ends while the send is open.
		await pi.emit("agent_settled", { aborted: true }, ctx);
		expect(ctx.notices).toEqual([]);
		expect(vi.mocked(core.flushStaged).mock.calls[0]?.slice(1)).toEqual([
			sessionContext(ctx),
			{ budgetMs: RETRY_BUDGET_MS },
		]);
		finish(emptyReport("Vaultwire memory: 1 created."));
		await vi.waitFor(() =>
			expect(ctx.notices).toEqual([
				{ message: "Vaultwire memory: 1 created.", level: "info" },
			]),
		);
		await pi.emit("agent_settled", { aborted: false }, ctx);
		expect(core.flushStaged).toHaveBeenCalledTimes(2);
		expect(ctx.notices).toHaveLength(1);
	});

	it("keeps the connection and the token ready from the start to the shutdown", async () => {
		const pi = fakePi();
		const ready = { start: vi.fn(), touch: vi.fn(), stop: vi.fn() };
		const core = fakeCore({ readiness: vi.fn(() => ready) });
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		await pi.emit("session_start", { reason: "startup" }, ctx);
		await vi.waitFor(() => expect(ready.start).toHaveBeenCalledWith(ctx.cwd));
		await pi.emit(
			"before_agent_start",
			{ messageType: "user", prompt: "fix parseRemote" },
			ctx,
		);
		await pi.emit("agent_settled", { aborted: false }, ctx);
		expect(ready.touch).toHaveBeenCalledTimes(2);
		expect(ready.stop).not.toHaveBeenCalled();
		await pi.emit("session_shutdown", { reason: "new" }, ctx);
		expect(ready.stop).toHaveBeenCalledTimes(1);
	});

	it("shows a one-time warning to the user only", async () => {
		const pi = fakePi();
		const core = fakeCore({
			automaticRecall: vi.fn(async () => ({ warning: "limit" })),
		});
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		expect(
			await pi.emit(
				"before_agent_start",
				{ messageType: "user", prompt: "fix parseRemote" },
				ctx,
			),
		).toBeUndefined();
		expect(ctx.notices).toEqual([{ message: "limit", level: "info" }]);
	});

	it("prepares the session at session_start without a wait, and the first prompt joins it", async () => {
		const pi = fakePi();
		/** End the open preparation. */
		let finish: (result: "ready") => void = () => {};
		const core = fakeCore({
			prepareSession: vi.fn(
				() =>
					new Promise<"ready">((resolve) => {
						finish = resolve;
					}),
			),
		});
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		// The handler ends while the preparation is open.
		await pi.emit("session_start", { reason: "startup" }, ctx);
		expect(vi.mocked(core.prepareSession).mock.calls[0]?.[1]).toEqual(
			sessionContext(ctx),
		);
		const prompt = pi.emit(
			"before_agent_start",
			{ messageType: "user", prompt: "fix ERR_42" },
			ctx,
		);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(core.automaticRecall).not.toHaveBeenCalled();
		finish("ready");
		await prompt;
		expect(core.automaticRecall).toHaveBeenCalledTimes(1);
	});

	it("holds session_start without a UI until the preparation ends, next to the stranded flush", async () => {
		const pi = fakePi();
		/** End the open preparation. */
		let finish: (result: "ready") => void = () => {};
		const core = fakeCore({
			prepareSession: vi.fn(
				() =>
					new Promise<"ready">((resolve) => {
						finish = resolve;
					}),
			),
			stagedSessionKeys: vi.fn(async () => [sessionKeyOf("old-1")]),
		});
		registerMemoryExtension(pi, core);
		let ended = false;
		const start = pi
			.emit(
				"session_start",
				{ reason: "startup" },
				fakeContext(SESSION, { hasUI: false }),
			)
			.then(() => {
				ended = true;
			});
		// The flush runs while the preparation is open, so the two budgets overlap.
		await vi.waitFor(() => expect(core.flushStaged).toHaveBeenCalledTimes(1));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(ended).toBe(false);
		finish("ready");
		await start;
	});

	it("holds session_start without a UI also when the stranded flush fails", async () => {
		const pi = fakePi();
		/** End the open preparation. */
		let finish: (result: "ready") => void = () => {};
		const core = fakeCore({
			prepareSession: vi.fn(
				() =>
					new Promise<"ready">((resolve) => {
						finish = resolve;
					}),
			),
			stagedSessionKeys: vi.fn(async () => {
				throw new Error("boom");
			}),
		});
		registerMemoryExtension(pi, core);
		let ended = false;
		const start = pi
			.emit(
				"session_start",
				{ reason: "startup" },
				fakeContext(SESSION, { hasUI: false }),
			)
			.then(() => {
				ended = true;
			});
		await vi.waitFor(() => expect(core.stagedSessionKeys).toHaveBeenCalled());
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(ended).toBe(false);
		finish("ready");
		await start;
	});

	it("recalls after a failed preparation, and stops the wait when the run aborts", async () => {
		const failing = fakeCore({
			prepareSession: vi.fn(async () => {
				throw new Error("boom");
			}),
		});
		const hanging = fakeCore({
			prepareSession: vi.fn(() => new Promise<never>(() => {})),
		});
		for (const [core, signal] of [
			[failing, undefined],
			[hanging, AbortSignal.abort()],
		] as const) {
			const pi = fakePi();
			registerMemoryExtension(pi, core);
			const ctx = fakeContext(SESSION, { signal });
			await pi.emit("session_start", { reason: "startup" }, ctx);
			await pi.emit(
				"before_agent_start",
				{ messageType: "user", prompt: "fix ERR_42" },
				ctx,
			);
			expect(core.automaticRecall).toHaveBeenCalledTimes(1);
		}
	});

	it("flushes stranded keys oldest first, skips live and recent ones, and includes ephemeral ones", async () => {
		const folder = await mkdtemp(join(tmpdir(), "vw-memory-pi-sessions-"));
		cleanup.push(folder);
		const previous = await sessionFile(folder, "just-left");
		const old = sessionKeyOf("old-session");
		const ephemeral = sessionKeyOf("ephemeral-session");
		const liveParent = sessionKeyOf("live-parent");
		const recent = sessionKeyOf("recent-session");
		const ownOther = sessionKeyOf("other-runtime-of-this-process");
		const expiredLive = sessionKeyOf("expired-live");
		const day = 24 * 60 * 60_000;
		await liveFile(liveParent, LIVE_PID);
		await liveFile(ownOther, OWN_PID);
		await liveFile(old, 9999);
		await liveFile(expiredLive, LIVE_PID, "other-token", day + 60_000);
		const now = Date.now();
		const writtenAt: Record<string, number> = {
			[old]: now - 3_600_000,
			[ephemeral]: now - 600_000,
			[liveParent]: now - 3_600_000,
			[recent]: now - 60_000,
			[ownOther]: now - 1_200_000,
			[expiredLive]: now - day - 120_000,
			[sessionKeyOf("just-left")]: now - 1_000,
		};
		const pi = fakePi();
		const core = fakeCore({
			now: vi.fn(() => now),
			stagedSessionKeys: vi.fn(async () =>
				[
					old,
					ephemeral,
					liveParent,
					recent,
					ownOther,
					expiredLive,
					sessionKeyOf(SESSION),
					sessionKeyOf("just-left"),
					"claude-1234",
				].sort(),
			),
			sessionWrittenAt: vi.fn(async (_runtime, key: string) => writtenAt[key]),
		});
		vi.mocked(core.flushStaged)
			.mockResolvedValueOnce(emptyReport("Vaultwire memory: 1 created."))
			.mockResolvedValueOnce({
				...emptyReport("Vaultwire memory: 1 deferred."),
				pending: { uncertain: 0, deferred: 1 },
			});
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION, { sessionDir: folder });
		await pi.emit(
			"session_start",
			{ reason: "new", previousSessionFile: previous },
			ctx,
		);
		expect(vi.mocked(core.stagedSessionKeys).mock.calls[0]?.[1]?.prefix).toBe(
			"pi-",
		);
		const calls = vi.mocked(core.flushStaged).mock.calls;
		expect(calls.map((call) => call[1].sessionKey)).toEqual([
			expiredLive,
			old,
			ephemeral,
			sessionKeyOf("just-left"),
		]);
		for (const call of calls) {
			expect(call[1].hostSessionId).toBe(call[1].sessionKey);
			expect(call[2]).toEqual({ budgetMs: 1500, currentBindingOnly: true });
		}
		expect(ctx.notices).toEqual([
			{ message: "Vaultwire memory: 1 created.", level: "info" },
			{
				message:
					'Vaultwire memory: 1 deferred. To send entries of earlier sessions now, run node "/pkg/dist/cli.js" flush.',
				level: "info",
			},
		]);
		expect(await hasLiveFile(old)).toBe(false);
		expect(await hasLiveFile(expiredLive)).toBe(false);
		expect(await hasLiveFile(liveParent)).toBe(true);
		expect(await hasLiveFile(ownOther)).toBe(true);
		expect(
			JSON.parse(await readFile(livePath(sessionKeyOf(SESSION)), "utf8")),
		).toEqual({
			version: 1,
			key: sessionKeyOf(SESSION),
			pid: OWN_PID,
			token: "runtime-token",
		});
	});

	it("stops the stranded flush at the budget", async () => {
		let clock = 0;
		const pi = fakePi();
		const core = fakeCore({
			clock: vi.fn(() => clock),
			stagedSessionKeys: vi.fn(async () => [
				sessionKeyOf("old-1"),
				sessionKeyOf("old-2"),
			]),
			flushStaged: vi.fn(async () => {
				clock += 1_500;
				return emptyReport();
			}),
		});
		registerMemoryExtension(pi, core);
		await pi.emit("session_start", { reason: "startup" }, fakeContext(SESSION));
		expect(core.flushStaged).toHaveBeenCalledTimes(1);
	});

	it("passes the flush deadline to the staged key scan", async () => {
		let clock = 0;
		const seen: boolean[] = [];
		const pi = fakePi();
		const core = fakeCore({
			clock: vi.fn(() => clock),
			stagedSessionKeys: vi.fn(async (_runtime, options) => {
				seen.push(options?.expired?.() ?? false);
				clock += 1_500;
				seen.push(options?.expired?.() ?? false);
				return [sessionKeyOf("old-1")];
			}),
		});
		registerMemoryExtension(pi, core);
		await pi.emit("session_start", { reason: "startup" }, fakeContext(SESSION));
		expect(seen).toEqual([false, true]);
		expect(core.flushStaged).not.toHaveBeenCalled();
	});

	it("flushes nothing at session start when no key holds entries", async () => {
		const pi = fakePi();
		const core = fakeCore();
		registerMemoryExtension(pi, core);
		await pi.emit("session_start", { reason: "startup" }, fakeContext(SESSION));
		expect(core.flushStaged).not.toHaveBeenCalled();
	});

	it("adds the memory of a failed command after its output", async () => {
		const pi = fakePi();
		const core = fakeCore({
			workRecall: vi.fn(async () => ({ context: "BLOCK", warning: "LIMIT" })),
		});
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		const image = { type: "image", data: "", mimeType: "image/png" };
		/** Finish one bash call with `exit_code`. */
		const run = (exit_code: number | undefined) =>
			pi.emit(
				"tool_result",
				{
					toolName: "bash",
					input: { command: "make build" },
					isError: exit_code !== 0,
					content: [{ type: "text", text: "ERR_VALVE_SHUT" }, image],
					structuredContent: { exit_code },
				},
				ctx,
			);
		expect(await run(2)).toEqual({
			content: [
				{ type: "text", text: "ERR_VALVE_SHUT" },
				image,
				{ type: "text", text: "BLOCK" },
			],
			structuredContent: { exit_code: 2 },
		});
		expect(ctx.notices).toEqual([{ message: "LIMIT", level: "info" }]);
		expect(vi.mocked(core.workRecall).mock.calls[0]?.[1]).toMatchObject({
			command: "make build",
			output: expect.stringContaining("ERR_VALVE_SHUT"),
			startedAt: 1234.5,
		});
		expect(await run(0)).toBeUndefined();
		expect(await run(undefined)).toBeUndefined();
		expect(core.workRecall).toHaveBeenCalledTimes(1);
	});

	it("passes the raw bash fields to the core and never changes the result", async () => {
		const pi = fakePi();
		const core = fakeCore();
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		const results = [
			await pi.emit(
				"tool_result",
				{
					toolName: "bash",
					input: { command: "bun test" },
					isError: false,
					structuredContent: { exit_code: 0 },
				},
				ctx,
			),
			await pi.emit(
				"tool_result",
				{
					toolName: "bash",
					input: { command: "bun test 2>&1 | tail -5" },
					isError: true,
					structuredContent: { exit_code: 3 },
				},
				ctx,
			),
			await pi.emit(
				"tool_result",
				{
					toolName: "read",
					input: { path: "a" },
					isError: false,
				},
				ctx,
			),
			await pi.emit(
				"tool_result",
				{ toolName: "bash", input: { command: 7 }, isError: false },
				ctx,
			),
		];
		expect(results).toEqual([undefined, undefined, undefined, undefined]);
		expect(
			vi.mocked(core.observeTest).mock.calls.map((call) => call[2]),
		).toEqual([
			{
				command: "bun test",
				outcome: "pass",
				background: false,
				interrupted: false,
			},
			{
				command: "bun test 2>&1 | tail -5",
				outcome: "fail",
				background: false,
				interrupted: false,
			},
		]);
	});

	it("marks a bash run without an exit code as interrupted, never as a failure", async () => {
		const pi = fakePi();
		const core = fakeCore();
		registerMemoryExtension(pi, core);
		const aborted = new AbortController();
		aborted.abort();
		for (const [structuredContent, signal] of [
			[undefined, undefined],
			[{ output: "x" }, undefined],
			[{ exit_code: null }, undefined],
			[{ exit_code: 0 }, aborted.signal],
		] as const)
			await pi.emit(
				"tool_result",
				{
					toolName: "bash",
					input: { command: "bun test" },
					isError: true,
					structuredContent,
				},
				fakeContext(SESSION, { signal }),
			);
		expect(
			vi.mocked(core.observeTest).mock.calls.map((call) => call[2]),
		).toEqual(
			Array.from({ length: 4 }, () => ({
				command: "bun test",
				outcome: "fail",
				background: false,
				interrupted: true,
			})),
		);
	});

	it("swallows an observer failure", async () => {
		const pi = fakePi();
		const core = fakeCore({
			observeTest: vi.fn(async () => {
				throw new Error("disk");
			}),
		});
		registerMemoryExtension(pi, core);
		await expect(
			pi.emit(
				"tool_result",
				{ toolName: "bash", input: { command: "bun test" }, isError: false },
				fakeContext(SESSION),
			),
		).resolves.toBeUndefined();
	});

	it("returns the core propose shapes, with isError on a rejection", async () => {
		const pi = fakePi();
		const core = fakeCore();
		vi.mocked(core.proposeCandidate)
			.mockResolvedValueOnce({ status: "staged", staging_id: "abcd" })
			.mockResolvedValueOnce({
				status: "rejected",
				reason: "memory_unavailable",
			})
			.mockRejectedValueOnce(new Error("disk"));
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		const propose = pi.tools.get("memory_propose");
		const candidate = { learning: "x" };
		const results = [
			await propose?.execute("c1", candidate, undefined, undefined, ctx),
			await propose?.execute("c2", candidate, undefined, undefined, ctx),
			await propose?.execute("c3", candidate, undefined, undefined, ctx),
		];
		expect(vi.mocked(core.proposeCandidate).mock.calls[0]?.slice(1)).toEqual([
			sessionContext(ctx),
			candidate,
		]);
		expect(results).toEqual([
			{
				content: [
					{ type: "text", text: '{"status":"staged","staging_id":"abcd"}' },
				],
				details: {},
				isError: false,
			},
			{
				content: [
					{
						type: "text",
						text: '{"status":"rejected","reason":"memory_unavailable"}',
					},
				],
				details: {},
				isError: true,
			},
			{
				content: [
					{
						type: "text",
						text: '{"status":"rejected","reason":"staging_failed"}',
					},
				],
				details: {},
				isError: true,
			},
		]);
	});

	it("refuses a learning that copies a recall block of the branch, also one from a parent", async () => {
		const pi = fakePi();
		const core = fakeCore();
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION, {
			branch: [
				{ type: "message", content: "learning: Not a block." },
				{
					type: "custom_message",
					customType: RECALL_MESSAGE_TYPE,
					content: recallBlock(
						"When a hook needs the session",
						"Read CLAUDE_PID\nfrom both processes.",
					),
				},
				{
					type: "message",
					message: {
						role: "toolResult",
						toolName: "memory_recall",
						content: [
							{
								type: "text",
								text: recallBlock("When tests hang", "Set a timeout."),
							},
						],
					},
				},
				{
					type: "message",
					message: {
						role: "toolResult",
						toolName: "bash",
						content: [
							{ type: "text", text: "ERR_VALVE_SHUT" },
							{ type: "text", text: recallBlock("It fails", "Start it.") },
						],
					},
				},
			],
		});
		const propose = pi.tools.get("memory_propose");
		for (const learning of [
			"read claude_pid  from both processes.",
			"When tests hang",
			"Start it.",
		]) {
			const result = await propose?.execute(
				"c",
				{ learning },
				undefined,
				undefined,
				ctx,
			);
			expect(result).toEqual({
				content: [
					{
						type: "text",
						text: '{"status":"rejected","reason":"injected_fact"}',
					},
				],
				details: {},
				isError: true,
			});
		}
		for (const learning of ["Not a block.", "Read CLAUDE_PID"])
			await propose?.execute("c", { learning }, undefined, undefined, ctx);
		expect(core.proposeCandidate).toHaveBeenCalledTimes(2);
	});

	it("returns the core recall shapes, with isError on a refusal", async () => {
		const pi = fakePi();
		const core = fakeCore();
		vi.mocked(core.deliberateRecall)
			.mockResolvedValueOnce({ status: "ok", text: "<memory>r</memory>" })
			.mockResolvedValueOnce({ status: "refused", reason: "turn_limit" })
			.mockRejectedValueOnce(new Error("network"));
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		const recall = pi.tools.get("memory_recall");
		const results = [
			await recall?.execute(
				"c1",
				{ query: "ERR_42" },
				undefined,
				undefined,
				ctx,
			),
			await recall?.execute(
				"c2",
				{ query: "ERR_42" },
				undefined,
				undefined,
				ctx,
			),
			await recall?.execute(
				"c3",
				{ query: "ERR_42" },
				undefined,
				undefined,
				ctx,
			),
			await recall?.execute("c4", { q: 1 }, undefined, undefined, ctx),
		];
		expect(vi.mocked(core.deliberateRecall).mock.calls[0]?.slice(1)).toEqual([
			sessionContext(ctx),
			"ERR_42",
		]);
		expect(core.deliberateRecall).toHaveBeenCalledTimes(3);
		expect(results).toEqual([
			{
				content: [{ type: "text", text: "<memory>r</memory>" }],
				details: {},
				isError: false,
			},
			{
				content: [
					{ type: "text", text: '{"status":"refused","reason":"turn_limit"}' },
				],
				details: {},
				isError: true,
			},
			{
				content: [
					{ type: "text", text: '{"status":"refused","reason":"unavailable"}' },
				],
				details: {},
				isError: true,
			},
			{
				content: [
					{ type: "text", text: '{"status":"refused","reason":"no_terms"}' },
				],
				details: {},
				isError: true,
			},
		]);
	});

	it("stops waiting for a deliberate recall when Esc aborts the tool call", async () => {
		const pi = fakePi();
		const controller = new AbortController();
		const core = fakeCore({
			deliberateRecall: vi.fn(() => {
				controller.abort();
				return new Promise<never>(() => {});
			}),
		});
		registerMemoryExtension(pi, core);
		const result = await pi.tools
			.get("memory_recall")
			?.execute(
				"c",
				{ query: "ERR_42" },
				controller.signal,
				undefined,
				fakeContext(SESSION),
			);
		expect(result?.content[0]?.text).toBe(
			'{"status":"refused","reason":"unavailable"}',
		);
	});

	it("settles only at quit, within one shared budget, and sends nothing", async () => {
		let clock = 0;
		const order: string[] = [];
		const pi = fakePi();
		const core = fakeCore({
			clock: vi.fn(() => clock),
			settlePendingFlush: vi.fn(async (ms: number) => {
				order.push(`flush:${ms}`);
				clock += 4_000;
				return true;
			}),
			settlePendingRefresh: vi.fn(async (ms: number) => {
				order.push(`refresh:${ms}`);
				return true;
			}),
		});
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		await pi.emit("session_start", { reason: "startup" }, ctx);
		const live = join(home, "state", "pi-live", `${sessionKeyOf(SESSION)}.pid`);
		await expect(readdir(join(home, "state", "pi-live"))).resolves.toContain(
			`${sessionKeyOf(SESSION)}.pid`,
		);
		for (const reason of ["reload", "new", "resume", "fork"] as const)
			await pi.emit("session_shutdown", { reason }, ctx);
		expect(order).toEqual([]);
		await pi.emit("session_shutdown", { reason: "quit" }, ctx);
		expect(order).toEqual(["flush:10000", "refresh:6000"]);
		expect(core.flushStaged).not.toHaveBeenCalled();
		await expect(
			readdir(join(home, "state", "pi-live")),
		).resolves.not.toContain(live.split("/").pop());
	});

	it("keeps a liveness record that another runtime of this process wrote", async () => {
		const pi = fakePi();
		const core = fakeCore();
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		await pi.emit("session_start", { reason: "startup" }, ctx);
		await liveFile(sessionKeyOf(SESSION), OWN_PID, "newer-runtime");
		await pi.emit("session_shutdown", { reason: "quit" }, ctx);
		expect(await hasLiveFile(sessionKeyOf(SESSION))).toBe(true);
	});

	it("makes each handler a no-op when the runtime build fails, and retries later", async () => {
		const pi = fakePi();
		const core = fakeCore();
		vi.mocked(core.runtime).mockRejectedValueOnce(new Error("no keychain"));
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		await expect(
			pi.emit("before_agent_start", { messageType: "user", prompt: "x" }, ctx),
		).resolves.toBeUndefined();
		expect(core.automaticRecall).not.toHaveBeenCalled();
		await pi.emit("agent_settled", { aborted: false }, ctx);
		expect(core.flushStaged).toHaveBeenCalledTimes(1);
	});
});

describe("sessionContext", () => {
	it("hashes even a UUID session ID for the server", () => {
		const context = sessionContext(fakeContext(SESSION, { cwd: "/w" }));
		expect(context.sessionKey).toMatch(/^pi-[0-9a-f]{32}$/);
		expect(context.hostSessionId).toBe(context.sessionKey);
		expect(context.hostSessionId).not.toContain(SESSION);
		expect(context.cwd).toBe("/w");
	});

	it("never lets a custom session ID leave the sessions folder or reach the server", () => {
		for (const id of [
			"../../etc",
			"a/b",
			"x".repeat(300),
			"short",
			"my-secret-label",
		]) {
			const context = sessionContext(fakeContext(id));
			expect(context.sessionKey).toMatch(/^pi-[0-9a-f]{32}$/);
			expect(context.hostSessionId).toBe(context.sessionKey);
		}
	});

	it("gives two session IDs two keys, and one session ID the same key", () => {
		const a = sessionContext(fakeContext("session-aaaaaaaa"));
		const b = sessionContext(fakeContext("session-bbbbbbbb"));
		expect(a.sessionKey).not.toBe(b.sessionKey);
		expect(sessionContext(fakeContext("session-aaaaaaaa"))).toEqual(a);
	});
});
