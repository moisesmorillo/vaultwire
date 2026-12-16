/**
 * End-to-end run of the memory measurement harness against the local Worker: fresh host
 * bundles, real enrollment through each host's program bundle, 100 fixture turns per host and a
 * mixed-load phase. It never uses a live target. One gate stays skipped with its named reason:
 * the project-over-general tie (no general memory seed without the owner promotion route).
 */

import {
	HOSTS,
	seededSecret,
	TURNS_PER_HOST,
} from "@worker-tooling/memory-measure/fixtures";
import {
	evaluateGates,
	type GateName,
	PENDING_GENERAL_SEED,
} from "@worker-tooling/memory-measure/gates";
import {
	type LocalRunResult,
	runLocalMeasurement,
} from "@worker-tooling/memory-measure/measure";
import { buildReport } from "@worker-tooling/memory-measure/report";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * Longest time of the whole harness run, in milliseconds. A local run takes about 135 s: the
 * three hosts run at the same time, and the recall pace of about one recall per second keeps
 * each grant under the recall limit per minute. A loaded hosted runner can take a few times
 * longer, so the bound is 15 minutes.
 */
const RUN_TIMEOUT_MS = 15 * 60_000;

/** Result of the one harness run that every test reads. */
let result: LocalRunResult;

beforeAll(async () => {
	result = await runLocalMeasurement();
}, RUN_TIMEOUT_MS);

/** Status and failures of one gate in the harness run. The recall route comes from its probe. */
function gateResult(name: GateName) {
	const gate = evaluateGates(result.run, {
		recallRoute: result.recallRoute,
	}).find((item) => item.gate === name);
	return { status: gate?.status, failures: gate?.failures };
}

describe("memory measurement harness on the local Worker", () => {
	it("finds the recall route of OAB-76.4 PR A", () => {
		expect(result.recallRoute).toBe(true);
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
		"exact_match_first",
		"all_exact_up_to_three",
		"precision_at_three",
		"deterministic_order",
		"no_forbidden_result",
		"delimited_hostile_recall",
		"mid_turn_deliberate_recall",
		"failed_command_recall",
		"admission_denials_under_mixed_load",
		"no_hook_failure",
		"deadline_misses_bounded",
	] as const)
		it(`passes ${name}`, () => {
			expect(gateResult(name)).toEqual({ status: "pass", failures: [] });
		});

	it("keeps ordinary sync writes working under mixed load", () => {
		expect(result.run.mixed?.syncWrites).toBeGreaterThan(0);
		expect(result.run.mixed?.syncWriteFailures).toBe(0);
		expect(result.run.mixed?.hostTurns).toBeGreaterThan(0);
	});

	it("denies memory reads of every host at once under mixed load", () => {
		const mixed = result.run.mixed;
		expect(mixed?.hosts.map((host) => host.host)).toEqual([...HOSTS]);
		for (const host of mixed?.hosts ?? [])
			expect(host.denials, host.host).toBeGreaterThan(0);
		expect(mixed?.queuedDenials).toBe(0);
	});

	it("writes a report without the seeded secret and with recall hits", () => {
		const report = buildReport(
			result.run,
			evaluateGates(result.run, { recallRoute: result.recallRoute }),
		);
		expect(JSON.stringify(report)).not.toContain(seededSecret());
		expect(report.hosts.map((host) => host.captureExpected)).toEqual([
			12, 12, 12,
		]);
		for (const host of report.hosts)
			expect(host.recallHits, host.host).toBeGreaterThan(0);
		expect(report.vault).toEqual({ secretFiles: 0, hostileFiles: 0 });
	});

	it.skip(`project_over_general_tie: ${PENDING_GENERAL_SEED}`, () => {
		expect(gateResult("project_over_general_tie").status).toBe("pass");
	});
});
