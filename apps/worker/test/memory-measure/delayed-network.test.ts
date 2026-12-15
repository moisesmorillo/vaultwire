/**
 * First prompt of each host on a delayed network. The handshake and the recall together take
 * longer than the hook deadline of 1,500 ms, but each one alone does not. So a host injects only
 * when its session start did the handshake before the prompt. The flow without a session start is
 * the negative control. A held capture also outlasts the flush at the turn end, so only the
 * background retry can send it.
 */

import {
	delayedTable,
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

describe("first prompt on a delayed network", () => {
	it("injects after a session start, and not without one", async () => {
		const prepared = await runDelayedNetwork({ network: NETWORK, sessions: 1 });
		const unprepared = await runDelayedNetwork({
			// The seeding sends many captures, so the control does not hold them.
			network: {
				...NETWORK,
				holdMs: { ...NETWORK.holdMs, "/memory/v1/capture": 0 },
			},
			sessions: 1,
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
				// A Pi session ends only after its retry.
				stagedAtEnd: host === "pi" ? 0 : 1,
				stagedAfterRetry: 0,
				failures: 0,
			})),
		);
		expect(unprepared.map((host) => host.firstPromptInjected)).toEqual([
			0, 0, 0,
		]);
		expect(delayedTable(prepared)).toContain("1/1");
	}, 240_000);

	it("injects in Pi print mode, where the prompt follows the session start at once", async () => {
		const [host] = await runDelayedNetwork({
			hosts: ["pi"],
			network: {
				rttMs: 0,
				holdMs: { "/memory/v1/handshake": 600, "/memory/v1/recall": 1_000 },
			},
			sessions: 1,
		});
		expect(host?.firstPromptInjected).toBe(1);
		expect(host?.failures).toBe(0);
	}, 120_000);

	it("delays the connection and each direction with the round-trip time", async () => {
		const [host] = await runDelayedNetwork({
			hosts: ["pi"],
			network: { rttMs: 200, holdMs: {} },
			sessions: 1,
		});
		// TCP connect, TLS and the request each cost one round trip. A pooled connection costs one.
		expect(host?.promptMs[0]).toBeGreaterThanOrEqual(200);
		expect(host?.firstPromptInjected).toBe(1);
	}, 120_000);
});
