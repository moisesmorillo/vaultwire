import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sessionContext, sessionKeyOf } from "@memory-pi/context";
import {
	type MemoryCore,
	RECALL_MESSAGE_TYPE,
	registerMemoryExtension,
} from "@memory-pi/register";
import { fakeContext, fakePi } from "@memory-pi/test-fixtures/fake-pi";
import type { FlushReport, MemoryRuntime } from "@vaultwire/memory-core";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Session ID of the fixture Pi session, a UUIDv7 like Pi gives. */
const SESSION = "01a27073-fa9b-771d-95ac-4b0cda3ac6b7";

/** Wall clock of the fake core, in Unix milliseconds. */
const NOW = 1_800_000_000_000;

/** Temporary folders that each test removes after it ends. */
const cleanup: string[] = [];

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
		directories: { config: "/c", state: "/s" },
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
		proposeCandidate: vi.fn(async () => ({
			status: "staged" as const,
			staging_id: "abcd",
		})),
		deliberateRecall: vi.fn(async () => ({
			status: "ok" as const,
			text: "ref",
		})),
		observeTest: vi.fn(async () => ({ status: "observed" as const })),
		settlePendingFlush: vi.fn(async () => true),
		settlePendingRefresh: vi.fn(async () => true),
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

/** Write one Pi session file with a header line and set its change time. */
async function sessionFile(
	folder: string,
	id: string,
	mtime: number,
): Promise<string> {
	const path = join(folder, `${id}.jsonl`);
	await writeFile(
		path,
		`${JSON.stringify({ type: "session", version: 3, id, cwd: "/w" })}\n{"type":"message"}\n`,
	);
	await utimes(path, mtime / 1000, mtime / 1000);
	return path;
}

describe("registerMemoryExtension", () => {
	it("registers six events and two tools, and starts no runtime", () => {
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
		expect([...pi.tools.keys()].sort()).toEqual([
			"memory_propose",
			"memory_recall",
		]);
		for (const tool of pi.tools.values()) {
			expect(tool.parameters).toMatchObject({ type: "object" });
			expect(tool.promptGuidelines.join(" ")).toContain(tool.name);
		}
		expect(core.runtime).not.toHaveBeenCalled();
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

	it("flushes at settle, also after an abort, and notifies only a message", async () => {
		const pi = fakePi();
		const core = fakeCore();
		vi.mocked(core.flushStaged)
			.mockResolvedValueOnce(emptyReport("Vaultwire memory: 1 created."))
			.mockResolvedValueOnce(emptyReport());
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		await pi.emit("agent_settled", { aborted: true }, ctx);
		await pi.emit("agent_settled", { aborted: false }, ctx);
		expect(core.flushStaged).toHaveBeenCalledTimes(2);
		expect(vi.mocked(core.flushStaged).mock.calls[0]?.[1]).toEqual(
			sessionContext(ctx),
		);
		expect(vi.mocked(core.flushStaged).mock.calls[0]?.[2]).toBeUndefined();
		expect(ctx.notices).toEqual([
			{ message: "Vaultwire memory: 1 created.", level: "info" },
		]);
	});

	it("flushes the stranded entries of earlier sessions at session start, oldest first", async () => {
		const folder = await mkdtemp(join(tmpdir(), "vw-memory-pi-sessions-"));
		cleanup.push(folder);
		const current = await sessionFile(folder, SESSION, NOW);
		await sessionFile(folder, "old-session-1", NOW - 3_600_000);
		await sessionFile(folder, "old-session-2", NOW - 600_000);
		await sessionFile(folder, "live-session", NOW - 60_000);
		const previous = await sessionFile(folder, "just-left", NOW - 1_000);
		await writeFile(join(folder, "broken.jsonl"), "not json\n");
		await utimes(
			join(folder, "broken.jsonl"),
			(NOW - 3_600_000) / 1000,
			(NOW - 3_600_000) / 1000,
		);
		const pi = fakePi();
		const core = fakeCore();
		vi.mocked(core.flushStaged)
			.mockResolvedValueOnce(emptyReport("Vaultwire memory: 1 created."))
			.mockResolvedValueOnce({
				...emptyReport("Vaultwire memory: 1 deferred."),
				pending: { uncertain: 0, deferred: 1 },
			});
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION, {
			sessionDir: folder,
			sessionFile: current,
		});
		await pi.emit(
			"session_start",
			{ reason: "new", previousSessionFile: previous },
			ctx,
		);
		const calls = vi.mocked(core.flushStaged).mock.calls;
		expect(calls.map((call) => call[1].sessionKey)).toEqual([
			sessionKeyOf("old-session-1"),
			sessionKeyOf("old-session-2"),
			sessionKeyOf("just-left"),
		]);
		for (const call of calls) {
			expect(call[1].hostSessionId).toBe(call[1].sessionKey);
			expect(call[2]?.budgetMs).toBe(1500);
		}
		expect(ctx.notices).toEqual([
			{ message: "Vaultwire memory: 1 created.", level: "info" },
			{
				message:
					'Vaultwire memory: 1 deferred. To send entries of earlier sessions now, run node "/pkg/dist/cli.js" flush.',
				level: "info",
			},
		]);
	});

	it("stops the stranded flush at the budget", async () => {
		const folder = await mkdtemp(join(tmpdir(), "vw-memory-pi-sessions-"));
		cleanup.push(folder);
		await sessionFile(folder, "old-session-1", NOW - 3_600_000);
		await sessionFile(folder, "old-session-2", NOW - 600_000);
		let clock = 0;
		const pi = fakePi();
		const core = fakeCore({
			clock: vi.fn(() => clock),
			flushStaged: vi.fn(async () => {
				clock += 1_500;
				return emptyReport();
			}),
		});
		registerMemoryExtension(pi, core);
		await pi.emit(
			"session_start",
			{ reason: "startup" },
			fakeContext(SESSION, { sessionDir: folder }),
		);
		expect(core.flushStaged).toHaveBeenCalledTimes(1);
	});

	it("never flushes at session start without a session folder", async () => {
		const pi = fakePi();
		const core = fakeCore();
		registerMemoryExtension(pi, core);
		await pi.emit("session_start", { reason: "startup" }, fakeContext(SESSION));
		expect(core.flushStaged).not.toHaveBeenCalled();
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
					type: "custom_message",
					customType: RECALL_MESSAGE_TYPE,
					content: [
						{
							type: "text",
							text: recallBlock("When tests hang", "Set a timeout."),
						},
					],
				},
			],
		});
		const propose = pi.tools.get("memory_propose");
		for (const learning of [
			"read claude_pid  from both processes.",
			"When tests hang",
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

	it("settles at shutdown in order and sends nothing", async () => {
		const pi = fakePi();
		const order: string[] = [];
		const core = fakeCore({
			settlePendingFlush: vi.fn(async (ms: number) => {
				order.push(`flush:${ms}`);
				return true;
			}),
			settlePendingRefresh: vi.fn(async (ms: number) => {
				order.push(`refresh:${ms}`);
				return true;
			}),
		});
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		await pi.emit("session_shutdown", { reason: "quit" }, ctx);
		await pi.emit("session_shutdown", { reason: "quit" }, ctx);
		expect(order).toEqual([
			"flush:10000",
			"refresh:10000",
			"flush:10000",
			"refresh:10000",
		]);
		expect(core.flushStaged).not.toHaveBeenCalled();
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
