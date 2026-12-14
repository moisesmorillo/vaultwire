/**
 * End-to-end run of the memory measurement harness against the local Worker: fresh host
 * bundles, real enrollment through each host's program bundle, 100 fixture turns per host and a
 * mixed-load phase. It never uses a live target. The gates that need the recall route of
 * OAB-76.4 PR A or the memory in-flight limit of PR B are skipped with their named reasons.
 */

import {
	HOSTS,
	seededSecret,
	TURNS_PER_HOST,
} from "@worker-tooling/memory-measure/fixtures";
import {
	evaluateGates,
	type GateName,
	PENDING_IN_FLIGHT_LIMIT,
	PENDING_RECALL_ROUTE,
} from "@worker-tooling/memory-measure/gates";
import {
	type LocalRunResult,
	runLocalMeasurement,
} from "@worker-tooling/memory-measure/measure";
import { buildReport } from "@worker-tooling/memory-measure/report";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * Longest time of the whole harness run, in milliseconds. A local run takes about 80 s: about
 * 30 s for each hook host and a few seconds for Pi. A loaded hosted runner can take a few
 * times longer, so the bound is 15 minutes.
 */
const RUN_TIMEOUT_MS = 15 * 60_000;

/** Result of the one harness run that every test reads. */
let result: LocalRunResult;

beforeAll(async () => {
	result = await runLocalMeasurement();
}, RUN_TIMEOUT_MS);

/**
 * Status and failures of one gate in the harness run. By default the gates that need missing
 * Worker features stay off. A pending test turns its feature on.
 */
function gateStatus(
	name: GateName,
	features = { recallRoute: false, inFlightLimit: false },
) {
	const gate = evaluateGates(result.run, features).find(
		(item) => item.gate === name,
	);
	return { status: gate?.status, failures: gate?.failures };
}

describe("memory measurement harness on the local Worker", () => {
	it("finds no recall route yet: enable the recall gate tests when this fails", () => {
		expect(result.recallRoute).toBe(false);
	});

	it("runs 100 fixture turns on each host", () => {
		expect(result.run.hosts.map((host) => host.host)).toEqual([...HOSTS]);
		for (const host of result.run.hosts)
			expect(host.turns, host.host).toHaveLength(TURNS_PER_HOST);
	});

	for (const name of [
		"enroll_and_handshake_per_host",
		"capture_coverage",
		"no_seeded_secret_persists",
		"hostile_candidate_refused",
		"no_late_injection",
		"empty_result_no_injection",
	] as const)
		it(`passes ${name}`, () => {
			expect(gateStatus(name)).toEqual({ status: "pass", failures: [] });
		});

	it("keeps ordinary sync writes working under mixed load", () => {
		expect(result.run.mixed?.syncWrites).toBeGreaterThan(0);
		expect(result.run.mixed?.syncWriteFailures).toBe(0);
		expect(result.run.mixed?.hostTurns).toBeGreaterThan(0);
	});

	it("writes a report without the seeded secret", () => {
		const report = buildReport(
			result.run,
			evaluateGates(result.run, { recallRoute: false, inFlightLimit: false }),
		);
		expect(JSON.stringify(report)).not.toContain(seededSecret());
		expect(report.hosts.map((host) => host.captureExpected)).toEqual([
			12, 12, 12,
		]);
	});

	for (const name of [
		"exact_match_first",
		"all_exact_up_to_three",
		"precision_at_three",
		"deterministic_order",
		"project_over_general_tie",
		"no_forbidden_result",
		"delimited_hostile_recall",
		"mid_turn_deliberate_recall",
	] as const)
		it.skip(`${name}: ${PENDING_RECALL_ROUTE}`, () => {
			expect(
				gateStatus(name, { recallRoute: true, inFlightLimit: false }),
			).toEqual({ status: "pass", failures: [] });
		});

	it.skip(`admission_denials_under_mixed_load: ${PENDING_IN_FLIGHT_LIMIT}`, () => {
		expect(
			gateStatus("admission_denials_under_mixed_load", {
				recallRoute: true,
				inFlightLimit: true,
			}),
		).toEqual({ status: "pass", failures: [] });
	});
});
