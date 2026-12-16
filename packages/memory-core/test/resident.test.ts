import { rm, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { activeBinding } from "@memory-core/binding";
import { trackPendingWork } from "@memory-core/flush";
import { noticeShown } from "@memory-core/notices";
import { accessToken } from "@memory-core/oauth";
import { openMissedTurn } from "@memory-core/recall";
import {
	checkResident,
	createTokenKeeper,
	exitWithHost,
	IDLE_REFRESH_LIMIT_MS,
	LATE_START_NOTICE,
	REFRESH_AHEAD_MS,
	residentRuntime,
	SERVER_MISSING_NOTICE,
	serveHostEvents,
} from "@memory-core/resident";
import type { MemoryRuntime } from "@memory-core/runtime";
import { noteSkippedTurn } from "@memory-core/skipped-turn";
import { listBindings, saveBinding } from "@memory-core/store";
import {
	enrolledService,
	FIXTURE_ACCESS,
	FIXTURE_REFRESH,
	makeRepository,
	testRuntime,
} from "@memory-core/test-fixtures/service";
import { describe, expect, it, onTestFinished, vi } from "vitest";

/** Life of a fixture token, in milliseconds. */
const HOUR = 3_600_000;

/** An enrolled repository with a clock that the test moves, and a count of refreshes. */
async function keeperFixture(
	answer: () => number = () => 200,
	error = "server_error",
) {
	let refreshes = 0;
	const fixture = await enrolledService({
		"POST /oauth/token": (request) => {
			const form = request.body as { grant_type?: string };
			if (form.grant_type === "refresh_token") refreshes += 1;
			const status = form.grant_type === "refresh_token" ? answer() : 200;
			return status === 200
				? {
						status,
						body: {
							access_token: `${FIXTURE_ACCESS}${refreshes}`,
							refresh_token: `${FIXTURE_REFRESH}${refreshes}`,
							token_type: "bearer",
							expires_in: HOUR / 1_000,
							scope: "memory:recall memory:capture",
						},
					}
				: { status, body: { error } };
		},
	});
	let now = fixture.runtime.now();
	const runtime: MemoryRuntime = { ...fixture.runtime, now: () => now };
	const keeper = createTokenKeeper(runtime);
	return {
		keeper,
		runtime,
		cwd: fixture.repository.path,
		refreshes: () => refreshes,
		/** Move the clock by `ms` in steps of at most one minute, with a check at each step. */
		async pass(ms: number) {
			for (let left = ms; left > 0; left -= 60_000) {
				now += Math.min(left, 60_000);
				await keeper.check();
			}
		},
		/** Move the clock by `ms` in one step, as a sleep does, then check. */
		async sleep(ms: number) {
			now += ms;
			await keeper.check();
		},
	};
}

describe("createTokenKeeper", () => {
	it("refreshes before the token expires and only once", async () => {
		const fixture = await keeperFixture();
		fixture.keeper.touch(fixture.cwd);
		await fixture.pass(HOUR - REFRESH_AHEAD_MS - 120_000);
		expect(fixture.refreshes()).toBe(0);
		await fixture.pass(240_000);
		expect(fixture.refreshes()).toBe(1);
		await fixture.pass(600_000);
		expect(fixture.refreshes()).toBe(1);
	});

	it("does nothing before the first host event", async () => {
		const fixture = await keeperFixture();
		await fixture.pass(2 * HOUR);
		expect(fixture.refreshes()).toBe(0);
	});

	it("stops after the idle limit and starts again at the next event", async () => {
		const fixture = await keeperFixture();
		fixture.keeper.touch(fixture.cwd);
		await fixture.pass(IDLE_REFRESH_LIMIT_MS + 5 * HOUR);
		const limited = fixture.refreshes();
		expect(limited).toBeLessThanOrEqual(
			Math.ceil(IDLE_REFRESH_LIMIT_MS / (HOUR - REFRESH_AHEAD_MS)),
		);
		fixture.keeper.touch(fixture.cwd);
		await fixture.keeper.check();
		expect(fixture.refreshes()).toBe(limited + 1);
	});

	it("refreshes one time after a sleep, and not at each later sleep", async () => {
		const fixture = await keeperFixture();
		fixture.keeper.touch(fixture.cwd);
		await fixture.sleep(9 * HOUR);
		expect(fixture.refreshes()).toBe(1);
		await fixture.sleep(2 * HOUR);
		await fixture.sleep(2 * HOUR);
		expect(fixture.refreshes()).toBe(1);
	});

	it("tries again after a sleep while the network is not ready", async () => {
		let ready = false;
		const fixture = await keeperFixture(() => (ready ? 200 : 503));
		fixture.keeper.touch(fixture.cwd);
		await fixture.sleep(9 * HOUR);
		expect(fixture.refreshes()).toBe(1);
		ready = true;
		await fixture.pass(120_000);
		expect(fixture.refreshes()).toBe(2);
	});

	it("tries an expired token again soon after a short sleep", async () => {
		let ready = false;
		const fixture = await keeperFixture(() => (ready ? 200 : 503));
		fixture.keeper.touch(fixture.cwd);
		// The session is not idle yet, so this is no case of the wake window.
		await fixture.sleep(70 * 60_000);
		expect(fixture.refreshes()).toBe(1);
		ready = true;
		await fixture.pass(60_000);
		expect(fixture.refreshes()).toBe(2);
	});

	it("sends a refused refresh again only after 10 minutes", async () => {
		const fixture = await keeperFixture(() => 400, "invalid_grant");
		fixture.keeper.touch(fixture.cwd);
		await fixture.pass(HOUR - REFRESH_AHEAD_MS + 9 * 60_000);
		expect(fixture.refreshes()).toBe(1);
		await fixture.pass(HOUR);
		expect(fixture.refreshes()).toBeGreaterThan(1);
		expect(fixture.refreshes()).toBeLessThanOrEqual(7);
	});

	it("gets a token again after one false refusal", async () => {
		let calls = 0;
		const fixture = await keeperFixture(
			() => (calls++ === 0 ? 400 : 200),
			"invalid_grant",
		);
		fixture.keeper.touch(fixture.cwd);
		await fixture.pass(HOUR + 10 * 60_000);
		expect(fixture.refreshes()).toBe(2);
	});

	it("sends no more refreshes after the service does not know the client", async () => {
		const fixture = await keeperFixture(() => 401, "invalid_client");
		fixture.keeper.touch(fixture.cwd);
		await fixture.pass(IDLE_REFRESH_LIMIT_MS);
		expect(fixture.refreshes()).toBe(1);
	});

	it("checks the token at once in another directory", async () => {
		const fixture = await keeperFixture();
		await fixture.pass(HOUR - 60_000);
		const { path } = await makeRepository();
		fixture.keeper.touch(path);
		await fixture.keeper.check();
		expect(fixture.refreshes()).toBe(0);
		fixture.keeper.touch(fixture.cwd);
		await fixture.keeper.check();
		expect(fixture.refreshes()).toBe(1);
	});

	it("waits between two failed refreshes", async () => {
		const fixture = await keeperFixture(() => 503);
		fixture.keeper.touch(fixture.cwd);
		await fixture.pass(HOUR);
		expect(fixture.refreshes()).toBeGreaterThan(0);
		expect(fixture.refreshes()).toBeLessThanOrEqual(4);
	});

	it("spends a refresh token one time when two processes check together", async () => {
		const fixture = await keeperFixture();
		const other = createTokenKeeper(fixture.runtime);
		fixture.keeper.touch(fixture.cwd);
		other.touch(fixture.cwd);
		await fixture.sleep(HOUR - 60_000);
		await other.check();
		expect(fixture.refreshes()).toBe(1);
	});
});

describe("accessToken", () => {
	it("spends a refresh token one time when two refreshes overlap", async () => {
		const { runtime, cwd, refreshes } = await keeperFixture();
		const active = await activeBinding(runtime, cwd);
		if (!active.ok) throw new Error(active.reason);
		const later = { ...runtime, now: () => runtime.now() + HOUR };
		const { binding } = active;
		// Both calls read the old token before one of them gets the lock.
		const tokens = await Promise.all([
			accessToken(later, binding),
			accessToken(later, binding),
		]);
		expect(tokens).toEqual([`${FIXTURE_ACCESS}1`, `${FIXTURE_ACCESS}1`]);
		expect(refreshes()).toBe(1);
	});
});

describe("createTokenKeeper at a wake", () => {
	it("tells its process, so the process closes dead connections", async () => {
		let now = 1_000_000;
		const runtime = await testRuntime({ now: () => now });
		let wakes = 0;
		const keeper = createTokenKeeper(runtime, () => {
			wakes += 1;
		});
		now += 30_000;
		await keeper.check();
		expect(wakes).toBe(0);
		now += 10 * 60_000;
		await keeper.check();
		expect(wakes).toBe(1);
	});
});

describe("checkResident", () => {
	/** Context of the fixture session. */
	const context = (cwd: string) => ({
		sessionKey: "claude-1",
		hostSessionId: "session-0001",
		cwd,
	});

	it("stays silent when the memory server opens the turn during the wait", async () => {
		const { runtime, cwd } = await keeperFixture();
		const check = checkResident(runtime, context(cwd), "t1", {
			firstMs: 5_000,
		});
		await openMissedTurn(runtime, context(cwd), "t1");
		expect(await check).toBeUndefined();
	});

	it("names a late server first, then a missing one, and then stays silent", async () => {
		const { runtime, cwd } = await keeperFixture();
		const limits = { firstMs: 60, nextMs: 60 };
		expect(await checkResident(runtime, context(cwd), "t1", limits)).toBe(
			LATE_START_NOTICE,
		);
		expect(await checkResident(runtime, context(cwd), "t2", limits)).toBe(
			SERVER_MISSING_NOTICE,
		);
		const started = performance.now();
		expect(
			await checkResident(runtime, context(cwd), "t3", {
				firstMs: 5_000,
				nextMs: 5_000,
			}),
		).toBeUndefined();
		// After the notice there is no wait. A wait takes 5 s here.
		expect(performance.now() - started).toBeLessThan(2_000);
	});

	it("does not wait in a repository without enrollment", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		const started = performance.now();
		expect(
			await checkResident(runtime, context(path), "t1", { firstMs: 5_000 }),
		).toBeUndefined();
		expect(performance.now() - started).toBeLessThan(2_000);
	});

	it("stays silent when the server just opened another turn of the session", async () => {
		const { runtime, cwd } = await keeperFixture();
		const limits = { firstMs: 60, nextMs: 60 };
		// The turn below needs some file writes, which can take more than 60 ms on a busy machine.
		const check = checkResident(runtime, context(cwd), "t1", {
			firstMs: 5_000,
		});
		// Two subagents can send their prompts with one session ID. The server lives.
		await openMissedTurn(runtime, context(cwd), "t2");
		expect(await check).toBeUndefined();
		expect(await checkResident(runtime, context(cwd), "t3", limits)).toBe(
			undefined,
		);
		expect(await noticeShown(runtime, "server_missing", "session-0001")).toBe(
			false,
		);
	});

	it("accepts the proof that the server skipped the prompt, for that turn only", async () => {
		const { runtime, cwd } = await keeperFixture();
		const limits = { firstMs: 60, nextMs: 60 };
		const check = checkResident(runtime, context(cwd), "t1", {
			firstMs: 5_000,
		});
		await noteSkippedTurn(runtime, "session-0001", "t1");
		expect(await check).toBeUndefined();
		const other = { ...context(cwd), hostSessionId: "session-0002" };
		for (const [session, turn] of [
			[context(cwd), "t2"],
			[other, "t1"],
		] as const)
			expect(await checkResident(runtime, session, turn, limits)).toBe(
				LATE_START_NOTICE,
			);
	});

	it("waits a shorter time when the session had a turn before", async () => {
		const { runtime, cwd } = await keeperFixture();
		await openMissedTurn(runtime, context(cwd), "t1");
		const state = join(runtime.directories.state, "sessions", "claude-1.json");
		const before = new Date(Date.now() - 60_000);
		await utimes(state, before, before);
		expect(
			await checkResident(runtime, context(cwd), "t2", {
				firstMs: 60_000,
				nextMs: 60,
			}),
		).toBe(SERVER_MISSING_NOTICE);
	});
});

/** A transport that records what the server sends. */
function fakeTransport() {
	const sent: unknown[] = [];
	const passed: unknown[] = [];
	return {
		sent,
		passed,
		transport: {
			onmessage: (message: unknown) => {
				passed.push(message);
			},
			send: async (message: unknown) => {
				sent.push(message);
			},
		},
	};
}

describe("serveHostEvents", () => {
	it("answers a host_event call and passes every other message", async () => {
		const { sent, passed, transport } = fakeTransport();
		serveHostEvents(transport, async (input) => ({
			systemMessage: `${input}`,
		}));
		const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
		transport.onmessage(list);
		transport.onmessage({
			jsonrpc: "2.0",
			id: "a",
			method: "tools/call",
			params: { name: "host_event", arguments: "in" },
		});
		const other = {
			jsonrpc: "2.0",
			id: 2,
			method: "tools/call",
			params: { name: "memory_recall", arguments: {} },
		};
		transport.onmessage(other);
		await expect.poll(() => sent).toHaveLength(1);
		expect(passed).toEqual([list, other]);
		expect(sent[0]).toEqual({
			jsonrpc: "2.0",
			id: "a",
			result: {
				content: [{ type: "text", text: '{"systemMessage":"in"}' }],
			},
		});
	});

	it("gives an empty object for no output and for a failure", async () => {
		const { sent, transport } = fakeTransport();
		let calls = 0;
		serveHostEvents(transport, async () => {
			calls += 1;
			if (calls === 2) throw new Error("private text");
			return undefined;
		});
		for (const id of [1, 2])
			transport.onmessage({
				jsonrpc: "2.0",
				id,
				method: "tools/call",
				params: { name: "host_event" },
			});
		await expect.poll(() => sent).toHaveLength(2);
		for (const message of sent)
			expect(message).toMatchObject({
				result: { content: [{ type: "text", text: "{}" }] },
			});
	});
});

describe("host_event from a model", () => {
	it("passes a call with the marks of a model call to the MCP server", async () => {
		const { sent, passed, transport } = fakeTransport();
		const threads: unknown[] = [];
		serveHostEvents(transport, async (_input, thread) => {
			threads.push(thread);
			return undefined;
		});
		/** One call of the tool with the metadata `meta`. */
		const call = (id: number, meta: object) => ({
			jsonrpc: "2.0",
			id,
			method: "tools/call",
			params: { name: "host_event", _meta: meta },
		});
		const forged = [
			call(1, { "claudecode/toolUseId": "toolu_1" }),
			call(2, { callId: "call_1", threadId: "a" }),
			call(3, { "x-codex-turn-metadata": {} }),
		];
		for (const message of forged) transport.onmessage(message);
		transport.onmessage(call(4, { threadId: "a", progressToken: 1 }));
		await expect.poll(() => sent).toHaveLength(1);
		expect(passed).toEqual(forged);
		expect(threads).toEqual(["a"]);
	});
});

describe("residentRuntime", () => {
	it("uses the kept connection, and the global client behind a proxy", async () => {
		const direct = await residentRuntime({});
		expect(direct.runtime.fetch).toBe(direct.client.fetch);
		const proxied = await residentRuntime({ NODE_USE_ENV_PROXY: "1" });
		expect(proxied.runtime.fetch).not.toBe(proxied.client.fetch);
	});

	it("warms the single origin of all bindings, and none of two", async () => {
		const { service, runtime: enrolled } = await enrolledService({});
		const home = dirname(enrolled.directories.config);
		const env = { VAULTWIRE_MEMORY_HOME: home };
		vi.stubEnv("VAULTWIRE_MEMORY_HOME", home);
		onTestFinished(() => void vi.unstubAllEnvs());
		const [binding] = await listBindings(enrolled);
		if (!binding) throw new Error("no binding");
		/** Run the warm start of a new process and return the requests that it sent. */
		const warmed = async (more: NodeJS.ProcessEnv = {}) => {
			service.seen.length = 0;
			const { client, warmSingleOrigin } = await residentRuntime({
				...env,
				...more,
			});
			await warmSingleOrigin();
			client.close();
			return service.seen;
		};
		// A second repository with the same service is still one origin.
		await saveBinding(enrolled, {
			...binding,
			binding_id: `${binding.binding_id.slice(0, -1)}0`,
			common_dir: `${binding.common_dir}-two`,
		});
		const [request, ...others] = await warmed();
		expect(others).toEqual([]);
		expect(request?.method).toBe("GET");
		expect(request?.headers.authorization).toBeUndefined();
		expect(JSON.stringify(request)).not.toContain(binding.remote_key);
		expect(await warmed({ NODE_USE_ENV_PROXY: "1" })).toEqual([]);
		await saveBinding(enrolled, {
			...binding,
			origin: "https://other.example",
			common_dir: `${binding.common_dir}-three`,
		});
		expect(await warmed()).toEqual([]);
		// A broken file must not stop the start of the server.
		await writeFile(join(home, "config", "bindings.json"), "{");
		expect(await warmed()).toEqual([]);
		await rm(join(home, "config", "bindings.json"));
		expect(await warmed()).toEqual([]);
	});
});

describe("exitWithHost", () => {
	it("waits for the open work at the end of standard input, then exits", async () => {
		const exit = vi
			.spyOn(process, "exit")
			.mockImplementation((() => {}) as never);
		const listeners = new Map(
			["SIGTERM", "SIGINT"].map((name) => [name, process.listeners(name)]),
		);
		try {
			let stops = 0;
			/** End the open work. */
			let finish: () => void = () => {};
			trackPendingWork(
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
			);
			exitWithHost(() => {
				stops += 1;
				throw new Error("a stop that fails");
			});
			process.stdin.emit("end");
			process.stdin.emit("close");
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(stops).toBe(1);
			expect(exit).not.toHaveBeenCalled();
			finish();
			await expect.poll(() => exit.mock.calls).toEqual([[0]]);
		} finally {
			for (const [name, kept] of listeners)
				for (const listener of process.listeners(name))
					if (!kept.includes(listener)) process.off(name, listener);
			exit.mockRestore();
		}
	});
});
