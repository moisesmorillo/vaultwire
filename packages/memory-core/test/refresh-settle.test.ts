import { performance } from "node:perf_hooks";
import { settlePendingRefresh } from "@memory-core/oauth";
import { automaticRecall, deliberateRecall } from "@memory-core/recall";
import { readTokens } from "@memory-core/store";
import {
	enrolledService,
	type FakeReply,
	FIXTURE_ACCESS,
	FIXTURE_REFRESH,
	recallReply,
} from "@memory-core/test-fixtures/service";
import { describe, expect, it } from "vitest";

/** Token reply that the fake endpoint gives, with tokens that end in `suffix`. */
function tokens(suffix: string, delayMs?: number): FakeReply {
	return {
		status: 200,
		delayMs,
		body: {
			access_token: `${FIXTURE_ACCESS}${suffix}`,
			refresh_token: `${FIXTURE_REFRESH}${suffix}`,
			token_type: "bearer",
			expires_in: 1,
			scope: "memory:recall memory:capture",
		},
	};
}

/**
 * Enroll with a token endpoint that answers a refresh with `refresh`, run one recall turn, and
 * then start a deliberate recall that stops waiting after 100 ms while its refresh runs on.
 */
async function abandonedRefresh(refresh: FakeReply) {
	const fixture = await enrolledService(
		{
			"POST /memory/v1/recall": () => recallReply([]),
			"POST /oauth/token": (request) =>
				(request.body as { grant_type?: string }).grant_type === "refresh_token"
					? refresh
					: tokens(""),
		},
		{ expiresIn: 1 },
	);
	const context = {
		sessionKey: "claude-1",
		hostSessionId: "session-0001",
		cwd: fixture.repository.path,
		turnId: "turn-1",
		prompt: "parseRemote",
		startedAt: performance.now(),
	};
	await automaticRecall(fixture.runtime, context);
	const later = {
		...fixture.runtime,
		now: () => fixture.runtime.now() + 60_000,
	};
	expect(
		await deliberateRecall(later, context, "parseRemote", { timeoutMs: 100 }),
	).toEqual({ status: "refused", reason: "unavailable" });
	return fixture;
}

describe("settlePendingRefresh", () => {
	it("returns true at once when no refresh runs", async () => {
		const started = performance.now();
		expect(await settlePendingRefresh(3_000)).toBe(true);
		// No refresh runs, so the call returns at once. A wait runs to the 3 s maximum. The 1 s
		// bound leaves room for runner noise and stays far below that maximum.
		expect(performance.now() - started).toBeLessThan(1_000);
	});

	it("waits for a refresh that the caller stopped waiting for, and keeps its tokens", async () => {
		const { runtime } = await abandonedRefresh(tokens("-new", 300));
		expect(await settlePendingRefresh(2_000)).toBe(true);
		const [bindingId] = [...runtime.secrets.secrets.keys()];
		expect((await readTokens(runtime, bindingId ?? ""))?.refresh_token).toBe(
			`${FIXTURE_REFRESH}-new`,
		);
	});

	it("stops after maxMs when the refresh hangs", async () => {
		await abandonedRefresh({ hang: true });
		const started = performance.now();
		expect(await settlePendingRefresh(150)).toBe(false);
		// The maximum is 150 ms and the refresh never ends. Without the maximum the call waits
		// for the 10 s refresh timeout. The 2 s bound leaves room for runner noise.
		expect(performance.now() - started).toBeLessThan(2_000);
	});
});
