import { sessionContext } from "@memory-pi/context";
import { type MemoryCore, registerMemoryExtension } from "@memory-pi/register";
import { fakeContext, fakePi } from "@memory-pi/test-fixtures/fake-pi";
import type { MemoryRuntime, SessionContext } from "@vaultwire/memory-core";
import { describe, expect, it, vi } from "vitest";

/** Session ID of the fixture Pi session, a UUIDv7 like Pi gives. */
const SESSION = "01a27073-fa9b-771d-95ac-4b0cda3ac6b7";

/** Make a fake core whose functions are spies with safe defaults. */
function fakeCore(overrides: Partial<MemoryCore> = {}): MemoryCore {
	const runtime = {
		directories: { config: "/c", state: "/s" },
	} as MemoryRuntime;
	let turn = 0;
	return {
		runtime: vi.fn(async () => runtime),
		clock: vi.fn(() => 1234.5),
		newTurnId: vi.fn(() => `pi-turn-${++turn}`),
		automaticRecall: vi.fn(async () => ({})),
		flushStaged: vi.fn(async () => ({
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
		})),
		proposeCandidate: vi.fn(async () => ({
			status: "staged" as const,
			staging_id: "abcd",
		})),
		deliberateRecall: vi.fn(async () => ({
			status: "ok" as const,
			text: "ref",
		})),
		observeTest: vi.fn(async () => {}),
		settlePendingFlush: vi.fn(async () => true),
		settlePendingRefresh: vi.fn(async () => true),
		...overrides,
	};
}

describe("registerMemoryExtension", () => {
	it("registers four events and two tools, and starts no runtime", () => {
		const pi = fakePi();
		const core = fakeCore();
		registerMemoryExtension(pi, core);
		expect([...pi.handlers.keys()].sort()).toEqual([
			"agent_settled",
			"before_agent_start",
			"session_shutdown",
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
				customType: "vaultwire-memory",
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
		});
		expect(calls[1]?.[1].turnId).toBe("pi-turn-2");
		expect(ctx.notices).toEqual([]);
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
		const report = {
			acknowledged: {
				created: 1,
				replaced: 0,
				duplicate: 0,
				retired: 0,
				conflict: 0,
				failed: 0,
			},
			pending: { uncertain: 0, deferred: 0 },
			acknowledged_not_deleted: 0,
			unresolved: 0,
			message: "Vaultwire memory: 1 created.",
		};
		const core = fakeCore();
		vi.mocked(core.flushStaged)
			.mockResolvedValueOnce(report)
			.mockResolvedValueOnce({ ...report, message: undefined });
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

	it("observes only bash results and never changes them", async () => {
		const pi = fakePi();
		const core = fakeCore();
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		const results = [
			await pi.emit(
				"tool_result",
				{ toolName: "bash", input: { command: "bun test" }, isError: false },
				ctx,
			),
			await pi.emit(
				"tool_result",
				{ toolName: "bash", input: { command: "exit 3" }, isError: true },
				ctx,
			),
			await pi.emit(
				"tool_result",
				{ toolName: "read", input: { path: "a" }, isError: false },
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
			{ command: "bun test", outcome: "pass" },
			{ command: "exit 3", outcome: "fail" },
		]);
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

	it("passes tool arguments to the core and returns refusals as results", async () => {
		const pi = fakePi();
		const core = fakeCore({
			proposeCandidate: vi.fn(async () => ({
				status: "rejected" as const,
				reason: "memory_unavailable" as const,
			})),
			deliberateRecall: vi
				.fn()
				.mockResolvedValueOnce({ status: "ok", text: "<memory>r</memory>" })
				.mockResolvedValueOnce({ status: "refused", reason: "turn_limit" }),
		});
		registerMemoryExtension(pi, core);
		const ctx = fakeContext(SESSION);
		const candidate = { learning: "x" };
		const proposed = await pi.tools
			.get("memory_propose")
			?.execute("call-1", candidate, undefined, undefined, ctx);
		expect(vi.mocked(core.proposeCandidate).mock.calls[0]?.slice(1)).toEqual([
			sessionContext(ctx),
			candidate,
		]);
		expect(JSON.parse(proposed?.content[0]?.text ?? "")).toEqual({
			status: "rejected",
			reason: "memory_unavailable",
		});
		const recall = pi.tools.get("memory_recall");
		const found = await recall?.execute(
			"call-2",
			{ query: "ERR_42" },
			undefined,
			undefined,
			ctx,
		);
		const refused = await recall?.execute(
			"call-3",
			{ query: "ERR_42" },
			undefined,
			undefined,
			ctx,
		);
		expect(found?.content).toEqual([
			{ type: "text", text: "<memory>r</memory>" },
		]);
		expect(refused?.content[0]?.text).toContain("turn_limit");
		expect(vi.mocked(core.deliberateRecall).mock.calls[0]?.slice(1)).toEqual([
			sessionContext(ctx),
			"ERR_42",
		]);
	});

	it("refuses a recall argument that is not a query object", async () => {
		const pi = fakePi();
		const core = fakeCore();
		registerMemoryExtension(pi, core);
		const result = await pi.tools
			.get("memory_recall")
			?.execute("call-1", { q: 1 }, undefined, undefined, fakeContext(SESSION));
		expect(result?.content[0]?.text).toContain("invalid_arguments");
		expect(core.deliberateRecall).not.toHaveBeenCalled();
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
		const proposed = await pi.tools
			.get("memory_propose")
			?.execute("c", {}, undefined, undefined, ctx);
		expect(proposed?.content[0]?.text).toBeDefined();
	});
});

describe("sessionContext", () => {
	it("keeps a UUID session ID and hashes it into a safe key", () => {
		const context: SessionContext = sessionContext(fakeContext(SESSION, "/w"));
		expect(context.hostSessionId).toBe(SESSION);
		expect(context.cwd).toBe("/w");
		expect(context.sessionKey).toMatch(/^pi-[0-9a-f]{32}$/);
	});

	it("never lets a custom session ID leave the sessions folder", () => {
		for (const id of ["../../etc", "a/b", "x".repeat(300), "short"]) {
			const context = sessionContext(fakeContext(id));
			expect(context.sessionKey).toMatch(/^pi-[0-9a-f]{32}$/);
			expect(context.hostSessionId).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
		}
	});

	it("gives two session IDs two keys", () => {
		const a = sessionContext(fakeContext("session-aaaaaaaa"));
		const b = sessionContext(fakeContext("session-bbbbbbbb"));
		expect(a.sessionKey).not.toBe(b.sessionKey);
	});
});
