import { performance } from "node:perf_hooks";
import { settlePendingFlush } from "@memory-core/flush";
import { prepareSession } from "@memory-core/prepare";
import { automaticRecall } from "@memory-core/recall";
import { readSession } from "@memory-core/session";
import {
	EPOCH,
	enrolledService,
	freezeMonotonic,
	handshakeReply,
	MEMORY_A,
	makeRepository,
	recallReply,
	testRuntime,
} from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";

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
