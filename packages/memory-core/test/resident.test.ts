import { performance } from "node:perf_hooks";
import { openMissedTurn } from "@memory-core/recall";
import {
	checkResident,
	createTokenKeeper,
	IDLE_REFRESH_LIMIT_MS,
	LATE_START_NOTICE,
	REFRESH_AHEAD_MS,
	SERVER_MISSING_NOTICE,
	serveHostEvents,
} from "@memory-core/resident";
import type { MemoryRuntime } from "@memory-core/runtime";
import {
	enrolledService,
	FIXTURE_ACCESS,
	FIXTURE_REFRESH,
	makeRepository,
	testRuntime,
} from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";

/** Life of a fixture token, in milliseconds. */
const HOUR = 3_600_000;

/** An enrolled repository with a clock that the test moves, and a count of refreshes. */
async function keeperFixture(answer: () => number = () => 200) {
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
				: { status, body: { error: "server_error" } };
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

	it("waits a shorter time when the session had a turn before", async () => {
		const { runtime, cwd } = await keeperFixture();
		await openMissedTurn(runtime, context(cwd), "t1");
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
