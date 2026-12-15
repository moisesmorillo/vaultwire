import { performance } from "node:perf_hooks";
import { activeBinding, sessionIdentity } from "@memory-core/binding";
import { settlePendingFlush } from "@memory-core/flush";
import { prepareSession } from "@memory-core/prepare";
import { automaticRecall } from "@memory-core/recall";
import { readSession } from "@memory-core/session";
import {
	EPOCH,
	enrolledService,
	FIXTURE_ACCESS,
	freezeMonotonic,
	handshakeReply,
	MEMORY_A,
	makeRepository,
	recallReply,
	testRuntime,
} from "@memory-core/test-fixtures/service";
import { describe, expect, it, vi } from "vitest";

/** Session context of the fixture host session in `cwd`. */
function session(cwd: string) {
	return { sessionKey: "claude-1", hostSessionId: "session-0001", cwd };
}

/** Paths of the requests that the fake service saw. */
const paths = (seen: readonly { path: string }[]) =>
	seen.map((request) => request.path);

describe("prepareSession", () => {
	it("leaves only the recall request to the first prompt, and starts no turn", async () => {
		const { service, runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () =>
				recallReply([
					{ memory_id: MEMORY_A, condition: "When X", conclusion: "Do Y." },
				]),
		});
		const context = session(repository.path);
		expect(await prepareSession(runtime, context)).toBe("ready");
		expect(paths(service.seen)).toEqual(["/memory/v1/handshake"]);
		const prepared = await readSession(runtime, "claude-1");
		expect(prepared).toMatchObject({
			turn: null,
			binding_id: null,
			identity: { epoch: EPOCH },
		});
		const first = await automaticRecall(runtime, {
			...context,
			turnId: "turn-1",
			prompt: "check parseRemote",
			startedAt: freezeMonotonic(runtime),
		});
		expect(first.context).toContain("Do Y.");
		expect(paths(service.seen)).toEqual([
			"/memory/v1/handshake",
			"/memory/v1/recall",
		]);
		expect((await readSession(runtime, "claude-1"))?.turn?.index).toBe(1);
	});

	it("sends nothing again for a session that has its identity", async () => {
		const { service, runtime, repository } = await enrolledService({});
		const context = session(repository.path);
		await prepareSession(runtime, context);
		expect(await prepareSession(runtime, context)).toBe("ready");
		expect(paths(service.seen)).toEqual(["/memory/v1/handshake"]);
	});

	it("writes no state in a repository without enrollment", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		expect(await prepareSession(runtime, session(path))).toBe("unbound");
		expect(await readSession(runtime, "claude-1")).toBeUndefined();
	});

	it("ends at its budget and stores nothing when the handshake hangs", async () => {
		let enrolled = false;
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/handshake": () =>
				enrolled ? { hang: true } : handshakeReply(),
		});
		enrolled = true;
		const started = performance.now();
		expect(
			await prepareSession(runtime, session(repository.path), {
				budgetMs: 300,
			}),
		).toBe("unavailable");
		// The handshake never answers. The 1.2 s bound leaves 900 ms for runner noise and stays
		// below the 1.5 s default budget.
		expect(performance.now() - started).toBeLessThan(1_200);
		expect(await settlePendingFlush(5_000)).toBe(true);
		expect(await readSession(runtime, "claude-1")).toBeUndefined();
	});

	it("lets the first prompt replace the identity of another repository", async () => {
		const first = await enrolledService({});
		await prepareSession(first.runtime, session(first.repository.path));
		const other = await makeRepository("git@github.com:example/other.git");
		const { enroll } = await import("@memory-core/enroll");
		const enrolled = await enroll(first.runtime, {
			cwd: other.path,
			origin: first.service.origin,
			timeoutMs: 5_000,
		});
		expect(enrolled.status).toBe("enrolled");
		first.service.seen.length = 0;
		await automaticRecall(first.runtime, {
			...session(other.path),
			turnId: "turn-1",
			prompt: "check parseRemote",
			startedAt: freezeMonotonic(first.runtime),
		});
		expect(paths(first.service.seen)).toEqual([
			"/memory/v1/handshake",
			"/memory/v1/recall",
		]);
		const state = await readSession(first.runtime, "claude-1");
		expect(state?.stopped).toBeNull();
		expect(state?.identity?.binding_id).toBe(state?.binding_id);
	});

	it("refuses a late identity when the first prompt fixed another repository", async () => {
		let handshakes = 0;
		const { service, runtime, repository } = await enrolledService({
			"POST /memory/v1/handshake": () => {
				handshakes += 1;
				// Two enrollments, then the slow preparation, then a failure for the first prompt.
				if (handshakes === 3) return { ...handshakeReply(), delayMs: 500 };
				return handshakes === 4 ? { status: 503 } : handshakeReply();
			},
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const other = await makeRepository("git@github.com:example/other.git");
		const { enroll } = await import("@memory-core/enroll");
		await enroll(runtime, {
			cwd: other.path,
			origin: service.origin,
			timeoutMs: 5_000,
		});
		expect(handshakes).toBe(2);
		const late = prepareSession(runtime, session(repository.path));
		await vi.waitFor(() => expect(handshakes).toBe(3));
		const turn = {
			...session(other.path),
			turnId: "turn-1",
			prompt: "check parseRemote",
		};
		await automaticRecall(runtime, {
			...turn,
			startedAt: performance.now(),
		});
		expect(handshakes).toBe(4);
		expect(await late).toBe("unavailable");
		const state = await readSession(runtime, "claude-1");
		expect(state?.binding_id).not.toBeNull();
		expect(state?.identity).toBeNull();
		service.seen.length = 0;
		await automaticRecall(runtime, {
			...turn,
			turnId: "turn-2",
			startedAt: performance.now(),
		});
		expect(paths(service.seen)).toEqual([
			"/memory/v1/handshake",
			"/memory/v1/recall",
		]);
	});

	it("stores no identity when the budget ends as the handshake reply arrives", async () => {
		const { service, runtime, repository } = await enrolledService({});
		const active = await activeBinding(runtime, repository.path);
		if (!active.ok) throw new Error(active.reason);
		const controller = new AbortController();
		const aborting: typeof runtime = {
			...runtime,
			fetch: (async (...call: Parameters<typeof fetch>) => {
				const response = await runtime.fetch(...call);
				const text = await response.text();
				const reply = new Response(text, { status: response.status });
				reply.text = async () => {
					controller.abort();
					return text;
				};
				return reply;
			}) as typeof fetch,
		};
		expect(
			await sessionIdentity(
				aborting,
				session(repository.path),
				active.binding,
				FIXTURE_ACCESS,
				5_000,
				controller.signal,
			),
		).toBeNull();
		expect(paths(service.seen)).toEqual(["/memory/v1/handshake"]);
		expect(await readSession(runtime, "claude-1")).toBeUndefined();
	});

	it("does not prepare a session that belongs to another repository", async () => {
		const { service, runtime, repository } = await enrolledService({
			"POST /memory/v1/handshake": () => handshakeReply(),
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const { path } = await makeRepository("git@github.com:example/other.git");
		await automaticRecall(runtime, {
			...session(path),
			turnId: "turn-1",
			prompt: "check parseRemote",
			startedAt: freezeMonotonic(runtime),
		});
		await automaticRecall(runtime, {
			...session(repository.path),
			turnId: "turn-2",
			prompt: "check parseRemote",
			startedAt: freezeMonotonic(runtime),
		});
		service.seen.length = 0;
		expect(await prepareSession(runtime, session(path))).toBe("unbound");
		expect(service.seen).toEqual([]);
	});
});
