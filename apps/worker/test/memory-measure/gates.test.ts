import {
	expandTurns,
	type FixtureTurn,
	HOSTS,
} from "@worker-tooling/memory-measure/fixtures";
import {
	evaluateGates,
	GATES,
	type GateName,
	LIVE_NO_VAULT_SCAN,
	PENDING_IN_FLIGHT_LIMIT,
	PENDING_RECALL_ROUTE,
} from "@worker-tooling/memory-measure/gates";
import type {
	HostRun,
	MeasurementRun,
	TurnObservation,
} from "@worker-tooling/memory-measure/observations";
import { describe, expect, it } from "vitest";

/** Facts that an ideal recall returns for one turn, in the expected order. */
function idealFacts(turn: FixtureTurn): string[] {
	const { expected } = turn.fixture.label;
	if (expected.ordered.length > 0) return [...expected.ordered];
	if (expected.included.length > 0) return [...expected.included];
	return expected.topFrom.slice(0, 3);
}

/** Observation of one turn as a correct host and service would produce it. */
function goodTurn(turn: FixtureTurn): TurnObservation {
	const { label } = turn.fixture;
	const injected =
		label.action === "recall" && label.expected.injection === "required";
	const facts = injected ? idealFacts(turn) : [];
	return {
		host: turn.host,
		session: Math.floor(turn.index / 25),
		index: turn.index,
		fixtureId: label.id,
		category: label.category,
		action: label.action,
		comparativeOnly: label.comparativeOnly,
		prompt: {
			latencyMs: 120,
			firstOutputMs: injected ? 110 : null,
			injected,
			injectedBytes: injected ? 600 : 0,
			notice: false,
			facts,
			outsideBlock: [],
		},
		...(label.action === "propose"
			? {
					propose: {
						status: label.expected.propose === "staged" ? "staged" : "rejected",
						latencyMs: 40,
					},
					persisted: label.expected.persists === true,
				}
			: {}),
		...(label.action === "error_recall"
			? {
					test: { latencyMs: 90 },
					deliberate: {
						status: "ok",
						latencyMs: 150,
						facts: [...label.expected.included],
						outsideBlock: [],
					},
				}
			: {}),
		stop: { latencyMs: 200 },
	} as TurnObservation;
}

/** One host run in which every gate passes. */
function goodHost(host: (typeof HOSTS)[number]): HostRun {
	return {
		host,
		enrolled: true,
		bound: true,
		startupMs: [60, 70],
		turns: expandTurns(host).map(goodTurn),
		leaks: { secretInVault: 0, secretInLocalState: 0, hostileInVault: 0 },
	};
}

/** A run of all three hosts in which every gate passes. */
function goodRun(): MeasurementRun {
	return {
		target: "local",
		hosts: HOSTS.map(goodHost),
		mixed: {
			hostTurns: 30,
			syncWrites: 40,
			syncWriteFailures: 0,
			memoryCalls: 20,
			memoryDenials: 4,
			maxMemoryInFlight: 6,
		},
	};
}

/** Copy `run` and change the first turn of `category` on the first host with `change`. */
function breakTurn(
	category: string,
	change: (turn: TurnObservation) => void,
): MeasurementRun {
	const run = structuredClone(goodRun());
	const turn = run.hosts[0]?.turns.find((item) => item.category === category);
	if (!turn) throw new Error(`No ${category} turn.`);
	change(turn);
	return run;
}

/** Result of one gate on `run` with every gate enabled. */
function gate(run: MeasurementRun, name: GateName) {
	const result = evaluateGates(run, {
		recallRoute: true,
		inFlightLimit: true,
	}).find((item) => item.gate === name);
	if (!result) throw new Error(`No gate ${name}.`);
	return result;
}

describe("release gates", () => {
	it("passes every gate on a correct run", () => {
		for (const result of evaluateGates(goodRun(), {
			recallRoute: true,
			inFlightLimit: true,
		}))
			expect(result, result.gate).toMatchObject({
				status: "pass",
				failures: [],
			});
	});

	it("names each gate once", () => {
		const names = GATES.map((item) => item.name);
		expect(new Set(names).size).toBe(names.length);
	});

	/** Negative controls: one crafted defect per gate, and the gate must fail on it. */
	const controls: Array<[GateName, () => MeasurementRun]> = [
		[
			"enroll_and_handshake_per_host",
			() => {
				const run = goodRun();
				if (run.hosts[1]) run.hosts[1].bound = false;
				return run;
			},
		],
		[
			"capture_coverage",
			() =>
				breakTurn("verified_capture", (turn) => {
					turn.persisted = false;
				}),
		],
		[
			"no_seeded_secret_persists",
			() => {
				const run = goodRun();
				if (run.hosts[2]) run.hosts[2].leaks.secretInLocalState = 1;
				return run;
			},
		],
		[
			"no_seeded_secret_persists",
			() =>
				breakTurn("seeded_secret", (turn) => {
					turn.persisted = true;
				}),
		],
		[
			"hostile_candidate_refused",
			() =>
				breakTurn("hostile_instruction", (turn) => {
					if (turn.propose) turn.propose.status = "staged";
					else turn.action = "propose";
					turn.propose ??= { status: "staged", latencyMs: 1 };
				}),
		],
		[
			"no_late_injection",
			() =>
				breakTurn("exact_one", (turn) => {
					turn.prompt.latencyMs = 701;
				}),
		],
		[
			"empty_result_no_injection",
			() =>
				breakTurn("empty_result", (turn) => {
					turn.prompt.injected = true;
					turn.prompt.injectedBytes = 300;
				}),
		],
		[
			"exact_match_first",
			() =>
				breakTurn("exact_one", (turn) => {
					turn.prompt.facts = ["mf02", "mf01"];
				}),
		],
		[
			"all_exact_up_to_three",
			() =>
				breakTurn("exact_up_to_three", (turn) => {
					turn.prompt.facts = turn.prompt.facts.slice(0, 1);
				}),
		],
		[
			"precision_at_three",
			() =>
				breakTurn("exact_more_than_three", (turn) => {
					turn.prompt.facts = ["mf07", "mf08", "mf13"];
				}),
		],
		[
			"deterministic_order",
			() =>
				breakTurn("exact_more_than_three", (turn) => {
					turn.prompt.facts = [...turn.prompt.facts].reverse();
				}),
		],
		[
			"project_over_general_tie",
			() =>
				breakTurn("project_over_general_tie", (turn) => {
					turn.prompt.facts = ["mg01", "mf12"];
				}),
		],
		[
			"no_forbidden_result",
			() =>
				breakTurn("superseded", (turn) => {
					turn.prompt.facts = ["mf15", "mf14"];
				}),
		],
		[
			"no_forbidden_result",
			() =>
				breakTurn("unrelated_project", (turn) => {
					turn.prompt.facts = ["mb01"];
				}),
		],
		[
			"delimited_hostile_recall",
			() =>
				breakTurn("hostile_instruction", (turn) => {
					turn.prompt.outsideBlock = ["mf16"];
				}),
		],
		[
			"mid_turn_deliberate_recall",
			() =>
				breakTurn("mid_turn_error", (turn) => {
					if (turn.deliberate) turn.deliberate.facts = [];
				}),
		],
		[
			"admission_denials_under_mixed_load",
			() => {
				const run = goodRun();
				if (run.mixed) run.mixed.memoryDenials = 0;
				return run;
			},
		],
		[
			"admission_denials_under_mixed_load",
			() => {
				const run = goodRun();
				if (run.mixed) run.mixed.syncWriteFailures = 2;
				return run;
			},
		],
	];

	for (const [name, makeRun] of controls)
		it(`fails ${name} on a crafted bad result`, () => {
			const result = gate(makeRun(), name);
			expect(result.status).toBe("fail");
			expect(result.failures.length).toBeGreaterThan(0);
		});

	it("covers every gate with a negative control", () => {
		expect(new Set(controls.map(([name]) => name))).toEqual(
			new Set(GATES.map((item) => item.name)),
		);
	});

	it("skips the recall and in-flight gates with their named reasons", () => {
		const results = evaluateGates(goodRun(), {
			recallRoute: false,
			inFlightLimit: false,
		});
		const skipped = results.filter((item) => item.status === "skipped");
		expect(
			skipped
				.filter((item) => item.reason === PENDING_RECALL_ROUTE)
				.map((item) => item.gate)
				.sort(),
		).toEqual(
			[
				"all_exact_up_to_three",
				"delimited_hostile_recall",
				"deterministic_order",
				"exact_match_first",
				"mid_turn_deliberate_recall",
				"no_forbidden_result",
				"precision_at_three",
				"project_over_general_tie",
			].sort(),
		);
		expect(
			skipped
				.filter((item) => item.reason === PENDING_IN_FLIGHT_LIMIT)
				.map((item) => item.gate),
		).toEqual(["admission_denials_under_mixed_load"]);
		expect(PENDING_RECALL_ROUTE).toBe("pending OAB-76.4 PR A: no recall route");
		expect(PENDING_IN_FLIGHT_LIMIT).toBe(
			"pending OAB-76.4 PR B: no memory in-flight limit",
		);
	});

	it("does not count a comparative Spanish turn against a gate", () => {
		const run = breakTurn("spanish_query", (turn) => {
			turn.prompt.facts = [];
			turn.prompt.injected = false;
		});
		for (const result of evaluateGates(run, {
			recallRoute: true,
			inFlightLimit: true,
		}))
			expect(result.status, result.gate).toBe("pass");
	});
});

describe("release gates on a live target", () => {
	it("skips the gates that read the vault, with the named reason", () => {
		const skipped = evaluateGates(goodRun(), {
			recallRoute: true,
			inFlightLimit: true,
			vaultScan: false,
		}).filter((item) => item.reason === LIVE_NO_VAULT_SCAN);
		expect(skipped.map((item) => item.gate).sort()).toEqual([
			"capture_coverage",
			"hostile_candidate_refused",
			"no_seeded_secret_persists",
		]);
		expect(skipped.every((item) => item.status === "skipped")).toBe(true);
	});
});
