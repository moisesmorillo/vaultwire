/**
 * First prompt of each host on a delayed network. The handshake and the recall together take
 * longer than the hook deadline of 1,500 ms, but each one alone does not. So a host injects only
 * when its session start did the handshake before the prompt. The flow without a session start is
 * the negative control. A held capture outlasts the session of a plugin host, so only the
 * background process can send it.
 */

import {
	type DelayedHostResult,
	delayedTable,
	failedDelayedGates,
	phaseTable,
	runDelayedNetwork,
} from "@worker-tooling/memory-measure/delayed-network";
import { HOSTS } from "@worker-tooling/memory-measure/fixtures";
import { describe, expect, it } from "vitest";

/** Network of the test: each held request fits its own limit, and no two fit one prompt. */
const NETWORK = {
	rttMs: 0,
	holdMs: {
		"/memory/v1/handshake": 900,
		"/memory/v1/recall": 700,
		"/memory/v1/capture": 1_500,
	},
};

/** Result of one host that meets each gate. */
const GOOD: DelayedHostResult = {
	host: "claude",
	sessions: 1,
	firstPromptInjected: 1,
	expectedInjections: 1,
	injections: 1,
	sessionStartMs: [600],
	promptMs: [300, 310],
	stopMs: [3],
	bashMs: [1],
	failedMs: [300, 320],
	failuresInjected: 1,
	stagedAtEnd: 1,
	stagedAfterRetry: 0,
	failures: 0,
	timings: [],
	gaps: null,
};

describe("delayed network gates", () => {
	it("passes a result under each limit, and names each gate that fails", () => {
		expect(failedDelayedGates(GOOD)).toEqual([]);
		expect(
			failedDelayedGates({
				...GOOD,
				injections: 0,
				promptMs: [600, 1_200],
				stopMs: [200],
				bashMs: [40],
				failedMs: [300, 1_100],
				failuresInjected: 0,
				stagedAfterRetry: 1,
				failures: 1,
			}),
		).toEqual([
			"injections",
			"prompt_p50",
			"prompt_p95",
			"turn_end_p95",
			"bash_p95",
			"failed_p95",
			"failed_injected",
			"staged",
			"failures",
		]);
	});
});

describe("first prompt on a delayed network", () => {
	it("injects after a session start, and not without one", async () => {
		const prepared = await runDelayedNetwork({
			network: NETWORK,
			sessions: 1,
			turns: 2,
		});
		const unprepared = await runDelayedNetwork({
			// The seeding sends many captures, so the control does not hold them.
			network: {
				...NETWORK,
				holdMs: { ...NETWORK.holdMs, "/memory/v1/capture": 0 },
			},
			sessions: 1,
			turns: 2,
			sessionStart: false,
		});
		expect(
			prepared.map(
				({
					host,
					firstPromptInjected,
					stagedAtEnd,
					stagedAfterRetry,
					failures,
				}) => ({
					host,
					firstPromptInjected,
					stagedAtEnd,
					stagedAfterRetry,
					failures,
				}),
			),
		).toEqual(
			HOSTS.map((host) => ({
				host,
				firstPromptInjected: 1,
				// A Pi session ends only after its send.
				stagedAtEnd: host === "pi" ? 0 : 1,
				stagedAfterRetry: 0,
				failures: 0,
			})),
		);
		expect(unprepared.map((host) => host.firstPromptInjected)).toEqual([
			0, 0, 0,
		]);
		expect(delayedTable(prepared)).toContain("1/1");
		for (const host of prepared) {
			// The held capture takes 1,500 ms, and no turn end waits for it.
			expect(Math.max(...host.stopMs)).toBeLessThan(1_000);
			const recalls = host.timings.filter(
				(item) => item.path === "/memory/v1/recall",
			);
			// One recall for each prompt and one for each failed command.
			expect(recalls).toHaveLength(4);
			expect(host.failuresInjected).toBe(1);
			// Each later recall uses the connection of the first one.
			expect(recalls[1]?.reused).toBe(true);
			expect(recalls[0]?.wait_ms).toBeGreaterThanOrEqual(600);
		}
		expect(phaseTable(prepared)).toContain("/memory/v1/recall");
	}, 240_000);

	it("injects in Pi print mode, where the prompt follows the session start at once", async () => {
		const [host] = await runDelayedNetwork({
			hosts: ["pi"],
			network: {
				rttMs: 0,
				holdMs: { "/memory/v1/handshake": 600, "/memory/v1/recall": 1_000 },
			},
			sessions: 1,
			turns: 2,
		});
		expect(host?.firstPromptInjected).toBe(1);
		expect(host?.failures).toBe(0);
	}, 120_000);

	it("keeps the injection after an idle gap and after an expired token", async () => {
		const results = await runDelayedNetwork({
			network: { rttMs: 20, holdMs: {} },
			sessions: 1,
			turns: 2,
			idleMs: 1_000,
		});
		for (const { gaps } of results)
			expect(gaps?.injected).toEqual([true, true, true]);
	}, 240_000);

	it("delays the connection and each direction with the round-trip time", async () => {
		const [host] = await runDelayedNetwork({
			hosts: ["pi"],
			network: { rttMs: 200, holdMs: {} },
			sessions: 1,
			turns: 2,
		});
		// TCP connect, TLS and the request each cost one round trip. A pooled connection costs one.
		expect(host?.promptMs[0]).toBeGreaterThanOrEqual(200);
		expect(host?.firstPromptInjected).toBe(1);
	}, 120_000);
});
