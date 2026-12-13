import { performance } from "node:perf_hooks";
import { automaticRecall, settlePendingFlush } from "@memory-core/index";
import { readSession } from "@memory-core/session";
import {
	freezeMonotonic,
	makeRepository,
	testRuntime,
} from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";

describe("automaticRecall pending work", () => {
	it("lets the settle wait for the turn-start write, and marks the notice only when returned", async () => {
		const runtime = await testRuntime();
		const { path: unbound } = await makeRepository();
		const turn = {
			sessionKey: "claude-1",
			hostSessionId: "session-0001",
			cwd: unbound,
			turnId: "turn-1",
			prompt: "fix parseRemote",
		};
		const late = await automaticRecall(runtime, {
			...turn,
			startedAt: performance.now() - 10_000,
		});
		expect(late).toEqual({});
		expect(await settlePendingFlush(5_000)).toBe(true);
		const afterLate = await readSession(runtime, "claude-1");
		expect(afterLate?.turn).toEqual({ index: 1, id: "turn-1" });
		expect(afterLate?.notice_shown).toBe(false);
		const shown = await automaticRecall(runtime, {
			...turn,
			turnId: "turn-2",
			startedAt: freezeMonotonic(runtime),
		});
		expect(shown.notice).toContain("vaultwire-memory enroll");
		expect(await settlePendingFlush(5_000)).toBe(true);
		expect((await readSession(runtime, "claude-1"))?.notice_shown).toBe(true);
		expect(
			await automaticRecall(runtime, {
				...turn,
				turnId: "turn-3",
				startedAt: freezeMonotonic(runtime),
			}),
		).toEqual({});
	});
});
