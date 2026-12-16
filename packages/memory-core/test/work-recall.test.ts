import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { withFileLock } from "@memory-core/files";
import { settlePendingFlush } from "@memory-core/flush";
import { automaticRecall, deliberateRecall } from "@memory-core/recall";
import { currentSession, updateSession } from "@memory-core/session";
import {
	enrolledService,
	type FakeHandler,
	freezeMonotonic,
	MEMORY_A,
	MEMORY_B,
	recallReply,
	trackFiles,
	withWorkRecall,
} from "@memory-core/test-fixtures/service";
import { WORK_RECALL_DEADLINE_MS, workRecall } from "@memory-core/work-recall";
import { describe, expect, it } from "vitest";
import { FACTS, FAILURES, FILES } from "./fixtures/failures";
import { LEAKS } from "./fixtures/leaks";

/** Path of the recall route. */
const RECALL = "/memory/v1/recall";

/** Memory that names the fixture failure. */
const SNIPPET = {
	memory_id: MEMORY_A,
	condition: "When ERR_VALVE_SHUT stops the build",
	conclusion: "Run the build with the valve flag.",
};

/** Output of the fixture failure. */
const OUTPUT = "Exit code 1\nERR_VALVE_SHUT at src/valve/open.ts:12";

/** Command of the fixture failure, a known test runner. */
const COMMAND = "bun test";

/** Enrolled session with one open turn, whose prompt names no failure. */
async function openTurn(
	reply: FakeHandler,
	prompt = "Please build the greenhouse project",
) {
	const { service, runtime, repository } = await enrolledService({
		[`POST ${RECALL}`]: reply,
	});
	const session = {
		sessionKey: "claude-1",
		hostSessionId: "session-0001",
		cwd: repository.path,
	};
	await trackFiles(repository.path, FILES);
	const startedAt = freezeMonotonic(runtime);
	/** Open the turn `turnId` with `text`. */
	const turn = (turnId: string, text = prompt) =>
		automaticRecall(runtime, { ...session, turnId, prompt: text, startedAt });
	/** Run one recall for the failed command output `output`. */
	const fail = (output = OUTPUT, failed?: () => Promise<boolean>) =>
		workRecall(runtime, {
			...session,
			command: COMMAND,
			output,
			startedAt,
			failed,
		});
	await turn("turn-1");
	/** Bodies of the recall requests after the prompt of the first turn. */
	const requests = () =>
		service.seen
			.filter((item) => item.path === RECALL)
			.slice(1)
			.map(
				(item) =>
					item.body as { query: string; budget_ms?: number; kind?: string },
			);
	return { runtime, session, turn, fail, requests };
}

/** Reply that gives no match to the first request and `snippets` to the others. */
function afterPrompt(...snippets: Array<typeof SNIPPET>): FakeHandler {
	let calls = 0;
	return () => recallReply(calls++ === 0 ? [] : snippets);
}

describe("workRecall", () => {
	it("injects the memory of a new failure and sends only its terms", async () => {
		const { runtime, session, fail, requests } = await openTurn(
			afterPrompt(SNIPPET),
		);
		const { context } = await fail();
		expect(context).toContain(SNIPPET.conclusion);
		expect(context).toMatch(/^<vaultwire-memory-reference>/);
		expect(requests()).toHaveLength(1);
		expect(requests()[0]?.query).toBe("ERR_VALVE_SHUT src/valve/open.ts");
		expect(requests()[0]).not.toHaveProperty("budget_ms");
		const state = await currentSession(runtime, session);
		expect(state?.recalled.map((item) => item.memory_id)).toEqual([MEMORY_A]);
		expect(state?.recalled_fingerprints).toHaveLength(2);
		expect(state?.deliberate).toBe(1);
	});

	it("makes no second request for the same failure, also in a later turn", async () => {
		const { turn, fail, requests } = await openTurn(afterPrompt(SNIPPET));
		await fail();
		expect(await fail(`${OUTPUT}:99`)).toEqual({});
		await turn("turn-2", "ok");
		expect(await fail()).toEqual({});
		expect(requests()).toHaveLength(1);
	});

	it("makes one request for two equal failures at the same time", async () => {
		const { fail, requests } = await openTurn(afterPrompt(SNIPPET));
		const results = await Promise.all([fail(), fail()]);
		expect(requests()).toHaveLength(1);
		expect(results.filter((item) => item.context)).toHaveLength(1);
	});

	it("does not repeat the terms of a prompt that had its recall", async () => {
		const { fail, requests } = await openTurn(
			() => recallReply([]),
			"Fix ERR_VALVE_SHUT in src/valve/open.ts",
		);
		expect(await fail()).toEqual({});
		expect(requests()).toHaveLength(0);
	});

	it("does not repeat the terms of the memory tool", async () => {
		const { runtime, session, fail, requests } = await openTurn(() =>
			recallReply([]),
		);
		await deliberateRecall(
			runtime,
			session,
			"ERR_VALVE_SHUT src/valve/open.ts",
		);
		expect(await fail()).toEqual({});
		expect(requests()).toHaveLength(1);
	});

	it("recalls the terms of a prompt whose recall failed", async () => {
		let calls = 0;
		const { fail } = await openTurn(
			() =>
				calls++ === 0
					? { status: 503, body: { error: "unavailable" } }
					: recallReply([SNIPPET]),
			"Fix ERR_VALVE_SHUT",
		);
		expect((await fail()).context).toContain(SNIPPET.conclusion);
	});

	it("gives a snippet that the session already has no second time", async () => {
		const { fail } = await openTurn(() => recallReply([SNIPPET]));
		expect(await fail()).toEqual({});
	});

	it("drops a snippet that holds no term of the failure", async () => {
		const other = {
			memory_id: MEMORY_B,
			condition: "When a build stops in the greenhouse",
			conclusion: "Look at the water pressure.",
		};
		const { runtime, session, fail } = await openTurn(
			afterPrompt(other, SNIPPET),
		);
		const { context } = await fail();
		expect(context).toContain(SNIPPET.conclusion);
		expect(context).not.toContain(other.conclusion);
		const state = await currentSession(runtime, session);
		expect(state?.recalled.map((item) => item.memory_id)).toEqual([MEMORY_A]);
	});

	it("shares two requests of a turn with the memory tool", async () => {
		const { runtime, session, turn, fail, requests } = await openTurn(
			afterPrompt(SNIPPET),
		);
		await deliberateRecall(runtime, session, "src/other.ts");
		await fail("ERR_CASE_ONE");
		expect(await fail("ERR_CASE_TWO")).toEqual({});
		expect(requests()).toHaveLength(2);
		// The refused failure is still new in the next turn.
		await turn("turn-2", "ok");
		await fail("ERR_CASE_TWO");
		expect(requests()).toHaveLength(3);
	});

	it("uses an allowance of its own when the Worker has one", async () => {
		let calls = 0;
		const { runtime, session, turn, fail, requests } = await openTurn(() =>
			withWorkRecall(recallReply(calls++ === 0 ? [] : [SNIPPET])),
		);
		const codes = ["ERR_VALVE_SHUT", "ERR_CASE_ONE", "ERR_CASE_TWO"];
		expect((await fail(codes[0])).context).toContain(SNIPPET.conclusion);
		await fail(codes[1]);
		expect(await fail(codes[2])).toEqual({});
		for (const query of ["src/other.ts", "src/third.ts"])
			expect((await deliberateRecall(runtime, session, query)).status).toBe(
				"ok",
			);
		expect(
			await deliberateRecall(runtime, session, "src/fourth.ts"),
		).toMatchObject({ reason: "turn_limit" });
		expect(requests().map(({ query, kind }) => [query, kind])).toEqual([
			["ERR_VALVE_SHUT", "work"],
			["ERR_CASE_ONE", "work"],
			["src/other.ts", undefined],
			["src/third.ts", undefined],
		]);
		expect(requests()[0]).not.toHaveProperty("budget_ms");
		// The refused failure is still new, and the next turn has a new allowance.
		await turn("turn-2", "ok");
		await fail(codes[2]);
		expect(requests().at(-1)).toMatchObject({ query: codes[2], kind: "work" });
	});

	it("uses the shared allowance again after a rollback of the Worker", async () => {
		let calls = 0;
		const { runtime, session, fail, requests } = await openTurn((request) => {
			calls += 1;
			if (calls === 1) return withWorkRecall(recallReply([]));
			// A released Worker refuses the field and names no feature.
			return "kind" in (request.body as object)
				? { status: 400, body: { error: "invalid_request", message: "No." } }
				: recallReply([SNIPPET]);
		});
		expect(await fail()).toEqual({});
		expect((await fail()).context).toContain(SNIPPET.conclusion);
		expect(requests().map((body) => body.kind)).toEqual(["work", undefined]);
		expect((await currentSession(runtime, session))?.deliberate).toBe(1);
	});

	it("makes no work recall without an open turn", async () => {
		const { runtime, session, fail, requests } = await openTurn(() =>
			withWorkRecall(recallReply([])),
		);
		await updateSession(runtime, session, (state) => ({
			...state,
			turn: null,
		}));
		expect(await fail()).toEqual({});
		expect(requests()).toHaveLength(0);
	});

	it("gives at most three snippets in one turn", async () => {
		/** Memory number `index` about the failure `code`. */
		const about = (code: string, index: number) => ({
			memory_id: `${MEMORY_A.slice(0, -2)}c${index}`,
			condition: `When ${code} happens`,
			conclusion: `Do step ${index}.`,
		});
		let calls = 0;
		const { fail } = await openTurn(() =>
			recallReply(
				[
					[],
					[about("ERR_CASE_ONE", 1), about("ERR_CASE_ONE", 2)],
					[about("ERR_CASE_TWO", 3), about("ERR_CASE_TWO", 4)],
				][calls++] ?? [],
			),
		);
		await fail("ERR_CASE_ONE");
		const { context } = await fail("ERR_CASE_TWO");
		expect(context).toContain("Do step 3.");
		expect(context).not.toContain("Do step 4.");
	});

	it("asks for the exit status only for a new signature", async () => {
		const { fail, requests } = await openTurn(afterPrompt(SNIPPET));
		let asked = 0;
		/** Exit status reader that counts its calls. */
		const failed = (value: boolean) => async () => {
			asked += 1;
			return value;
		};
		expect(await fail("all good", failed(true))).toEqual({});
		expect(asked).toBe(0);
		expect(await fail(OUTPUT, failed(false))).toEqual({});
		expect(asked).toBe(1);
		expect(requests()).toHaveLength(0);
		// A passed command does not use up the signature.
		expect((await fail(OUTPUT, failed(true))).context).toBeDefined();
		await fail(OUTPUT, failed(true));
		expect(asked).toBe(2);
	});

	it("stays silent without an open turn, without enrollment and after a failure", async () => {
		const { runtime, session, fail } = await openTurn(() => ({
			status: 500,
			body: {},
		}));
		expect(await fail()).toEqual({});
		const input = { command: COMMAND, output: OUTPUT, startedAt: 0 };
		expect(
			await workRecall(runtime, {
				...session,
				...input,
				hostSessionId: "session-0002",
			}),
		).toEqual({});
		// The call for another session did not replace the state of this one.
		expect(await currentSession(runtime, session)).toBeDefined();
	});

	it("tells the user one time that the recall limit is reached", async () => {
		let calls = 0;
		const { fail } = await openTurn(() =>
			calls++ === 0
				? recallReply([])
				: { status: 429, body: { error: "capped", message: "No." } },
		);
		expect((await fail()).warning).toContain("recall limit");
		expect(await fail("ERR_CASE_TWO")).toEqual({});
	});

	it("tells the user that the owner revoked the grant during the turn", async () => {
		let calls = 0;
		const { runtime, session } = await openTurn(() =>
			calls++ === 0
				? recallReply([])
				: { status: 401, body: { error: "revoked", message: "No." } },
		);
		const input = {
			...session,
			command: COMMAND,
			startedAt: 0,
			enrollCommand: "node x enroll",
		};
		const first = await workRecall(runtime, { ...input, output: OUTPUT });
		expect(first.warning).toContain("node x enroll");
		const output = "error: ERR_CASE_TWO";
		expect(await workRecall(runtime, { ...input, output })).toEqual({});
		// The process sends nothing more with a refused grant.
		expect(calls).toBe(2);
	});

	it("stops at its own deadline and discards a late result", async () => {
		let calls = 0;
		const { runtime, session } = await openTurn(() =>
			calls++ === 0 ? recallReply([]) : { hang: true },
		);
		runtime.monotonic = undefined;
		const startedAt = performance.now() - WORK_RECALL_DEADLINE_MS + 200;
		expect(
			await workRecall(runtime, {
				...session,
				command: COMMAND,
				output: OUTPUT,
				startedAt,
			}),
		).toEqual({});
		expect(performance.now() - startedAt).toBeLessThan(
			WORK_RECALL_DEADLINE_MS + 300,
		);
	});

	it("waits at most one second", () => {
		expect(WORK_RECALL_DEADLINE_MS).toBe(1_000);
	});

	it("gives the terms back after a late answer, and does not count the snippet as seen", async () => {
		let calls = 0;
		const { runtime, session, fail } = await openTurn(() =>
			calls++ === 1
				? { ...recallReply([SNIPPET]), delayMs: 600 }
				: recallReply(calls === 1 ? [] : [SNIPPET]),
		);
		const startedAt = freezeMonotonic(runtime);
		expect(
			await workRecall(runtime, {
				...session,
				command: COMMAND,
				output: OUTPUT,
				startedAt: startedAt - WORK_RECALL_DEADLINE_MS + 400,
			}),
		).toEqual({});
		await settlePendingFlush(5_000);
		const state = await currentSession(runtime, session);
		expect(state?.recalled_fingerprints).toEqual([]);
		expect((await fail()).context).toContain(SNIPPET.conclusion);
	});

	it("gives the terms back for an answer that comes when the time is over", async () => {
		let calls = 0;
		const { runtime, session, fail } = await openTurn(() =>
			calls++ === 1
				? { ...recallReply([SNIPPET]), delayMs: 600 }
				: recallReply(calls === 1 ? [] : [SNIPPET]),
		);
		const { fetch } = runtime;
		// A network that does not stop for a signal still gives the late answer.
		runtime.fetch = ((input, init) =>
			fetch(input, { ...init, signal: null })) as typeof fetch;
		expect(
			await workRecall(runtime, {
				...session,
				command: COMMAND,
				output: OUTPUT,
				startedAt: 400 - WORK_RECALL_DEADLINE_MS,
			}),
		).toEqual({});
		await settlePendingFlush(5_000);
		expect((await fail()).context).toContain(SNIPPET.conclusion);
	});

	it.each(["sessions", "work"])(
		"does not wait for the %s lock after the deadline, and gives the terms back",
		async (folder) => {
			const gate = Promise.withResolvers<void>();
			let calls = 0;
			const { runtime, session, fail } = await openTurn(() =>
				recallReply(calls++ === 0 ? [] : [SNIPPET]),
			);
			const lock = join(
				runtime.directories.state,
				folder,
				`${session.sessionKey}.json.lock`,
			);
			const { fetch } = runtime;
			let holder: Promise<void> | undefined;
			// Another process takes the lock while the answer is on its way.
			runtime.fetch = (async (input, init) => {
				const reply = await fetch(input, init);
				const held = Promise.withResolvers<void>();
				holder ??= withFileLock(lock, () => {
					held.resolve();
					return gate.promise;
				});
				await held.promise;
				return reply;
			}) as typeof fetch;
			const start = performance.now();
			expect(await fail()).toEqual({});
			expect(performance.now() - start).toBeLessThan(
				WORK_RECALL_DEADLINE_MS + 400,
			);
			gate.resolve();
			await holder;
			await settlePendingFlush(5_000);
			runtime.fetch = fetch;
			const state = await currentSession(runtime, session);
			expect(state?.recalled_fingerprints).toEqual([]);
			expect((await fail()).context).toContain(SNIPPET.conclusion);
		},
	);

	it("sends nothing for a test name or a path that Git does not track", async () => {
		const { fail, requests } = await openTurn(afterPrompt(SNIPPET));
		await fail("(fail) greets Maria Lopez at noon\nTS2339 in src/lopez.ts");
		expect(requests()).toHaveLength(0);
		await fail("(fail) refuses a stale etag\nTS2339 in src/valve/open.ts");
		expect(requests()[0]?.query).toBe(
			"TS2339 refuses a stale etag src/valve/open.ts",
		);
	});

	it("sends nothing when no memory could belong to the failure", async () => {
		const { fail, requests } = await openTurn(afterPrompt(SNIPPET));
		await fail("ENOENT: no such file\nTypeError: x");
		await fail("src/valve/open.ts:14:3 - error: no table");
		expect(requests()).toHaveLength(0);
	});

	it("makes a lost recall new again, and keeps an answered one covered", async () => {
		let calls = 0;
		const { fail, requests } = await openTurn(() =>
			calls++ === 1 ? { status: 500, body: {} } : recallReply([]),
		);
		await fail();
		await fail();
		expect(requests()).toHaveLength(2);
		await fail();
		expect(requests()).toHaveLength(2);
	});
});

describe("data flow of recall during work", () => {
	it.each(Object.entries(LEAKS))(
		"sends nothing of the value: %s",
		async (_name, { output, secret }) => {
			const { fail, requests } = await openTurn(afterPrompt());
			await fail(`${output}\nerror: ERR_VALVE_SHUT`);
			expect(requests()).toHaveLength(1);
			expect(requests()[0]?.query).toBe("ERR_VALVE_SHUT");
			const body = JSON.stringify(requests());
			for (const part of secret) expect(body).not.toContain(part);
		},
	);
});

describe("precision of recall during work", () => {
	/**
	 * Reply like the service: the facts that share most words with the query first, then other
	 * facts up to three, as a semantic match can give them.
	 */
	const service: FakeHandler = (request) => {
		const words = (request.body as { query: string }).query.split(" ");
		/** Number of query words that `fact` holds. */
		const score = (fact: (typeof FACTS)[number]) =>
			words.filter((word) =>
				`${fact.condition} ${fact.conclusion}`.includes(word),
			).length;
		return recallReply(
			[...FACTS].sort((a, b) => score(b) - score(a)).slice(0, 3),
		);
	};

	/** Conclusions that one failure injects in a new session. */
	async function injected(output: string): Promise<string[]> {
		let calls = 0;
		const { fail } = await openTurn((request) =>
			calls++ === 0 ? recallReply([]) : service(request),
		);
		const { context } = await fail(output);
		return FACTS.filter((fact) => context?.includes(fact.conclusion)).map(
			(fact) => fact.conclusion,
		);
	}

	it("finds at least 18 of 20 failures with a memory, and nothing wrong", async () => {
		const known = FAILURES.filter((item) => item.fact !== null);
		expect(known).toHaveLength(20);
		let hits = 0;
		for (const { output, fact } of known) {
			const found = await injected(output);
			const expected = FACTS[fact ?? -1]?.conclusion;
			expect(found.filter((text) => text !== expected)).toEqual([]);
			hits += found.length;
		}
		expect(hits).toBeGreaterThanOrEqual(18);
	}, 60_000);

	it("injects nothing in 20 failures without a memory", async () => {
		const unknown = FAILURES.filter((item) => item.fact === null);
		expect(unknown).toHaveLength(20);
		for (const { output } of unknown)
			expect({ output, found: await injected(output) }).toEqual({
				output,
				found: [],
			});
	}, 60_000);
});
