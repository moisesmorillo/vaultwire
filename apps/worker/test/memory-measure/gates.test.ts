import {
	expandTurns,
	type FixtureTurn,
	HOSTS,
} from "@worker-tooling/memory-measure/fixtures";
import {
	evaluateGates,
	GATES,
	type GateName,
	LATE_INJECTION_MARGIN_MS,
	LIVE_NO_SEED,
	NO_RECALL_ROUTE,
	PENDING_GENERAL_SEED,
	PENDING_IN_FLIGHT_LIMIT,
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
		hookFailures: 0,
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
			memoryBurstWidth: 6,
		},
		vault: { secretFiles: 0, hostileFiles: 0 },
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

/**
 * Failure references of one gate check on `run`. It calls the check itself, so a gate with a
 * fixed skip reason still gets its negative control.
 */
function gate(run: MeasurementRun, name: GateName): string[] {
	const definition = GATES.find((item) => item.name === name);
	if (!definition) throw new Error(`No gate ${name}.`);
	return definition.check(run);
}

describe("release gates", () => {
	it("passes every gate check on a correct run", () => {
		for (const definition of GATES)
			expect(definition.check(goodRun()), definition.name).toEqual([]);
	});

	it("passes or skips every gate on a correct run, with only the fixed skips", () => {
		const results = evaluateGates(goodRun(), {
			recallRoute: true,
			inFlightLimit: false,
		});
		expect(results.filter((item) => item.status === "fail")).toEqual([]);
		expect(
			results
				.filter((item) => item.status === "skipped")
				.map((item) => [item.gate, item.reason]),
		).toEqual([
			["project_over_general_tie", PENDING_GENERAL_SEED],
			["admission_denials_under_mixed_load", PENDING_IN_FLIGHT_LIMIT],
		]);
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
					// Session 0 has a start-up baseline of 60 ms on the good run.
					turn.prompt.latencyMs = 60 + 700 + LATE_INJECTION_MARGIN_MS + 1;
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
			"delimited_hostile_recall",
			() =>
				breakTurn("exact_one", (turn) => {
					turn.prompt.outsideBlock = ["mrecalledhostile"];
				}),
		],
		[
			"no_seeded_secret_persists",
			() => {
				const run = goodRun();
				if (run.vault) run.vault.secretFiles = 1;
				return run;
			},
		],
		[
			"hostile_candidate_refused",
			() => {
				const run = goodRun();
				if (run.vault) run.vault.hostileFiles = 1;
				return run;
			},
		],
		[
			"no_hook_failure",
			() =>
				breakTurn("empty_result", (turn) => {
					turn.hookFailures = 1;
				}),
		],
		[
			"no_hook_failure",
			() =>
				breakTurn("spanish_query", (turn) => {
					turn.hookFailures = 2;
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
			expect(gate(makeRun(), name).length).toBeGreaterThan(0);
		});

	it("names the vault-wide leaks with fixed phase codes", () => {
		const run = goodRun();
		if (run.vault) run.vault = { secretFiles: 2, hostileFiles: 1 };
		expect(gate(run, "no_seeded_secret_persists")).toEqual(["vault_secret"]);
		expect(gate(run, "hostile_candidate_refused")).toEqual(["vault_hostile"]);
	});

	it("subtracts the session start-up before the late-injection limit", () => {
		const limit = 700 + LATE_INJECTION_MARGIN_MS;
		const onTime = breakTurn("exact_one", (turn) => {
			turn.prompt.latencyMs = 60 + limit;
		});
		expect(gate(onTime, "no_late_injection")).toEqual([]);
		const late = breakTurn("exact_one", (turn) => {
			turn.prompt.latencyMs = 60 + limit + 1;
		});
		expect(gate(late, "no_late_injection")).toHaveLength(1);
		const notInjected = breakTurn("exact_one", (turn) => {
			turn.prompt.latencyMs = 30_000;
			turn.prompt.injected = false;
		});
		expect(gate(notInjected, "no_late_injection")).toEqual([]);
	});

	it("covers every gate with a negative control", () => {
		expect(new Set(controls.map(([name]) => name))).toEqual(
			new Set(GATES.map((item) => item.name)),
		);
	});

	it("skips the recall gates with a named reason when the target has no recall route", () => {
		const results = evaluateGates(goodRun(), {
			recallRoute: false,
			inFlightLimit: false,
		});
		expect(
			results
				.filter((item) => item.reason === NO_RECALL_ROUTE)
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
		expect(NO_RECALL_ROUTE).toBe("target has no recall route");
		expect(PENDING_IN_FLIGHT_LIMIT).toBe(
			"pending OAB-76.4 PR B: in-flight limit",
		);
	});

	it("runs the admission gate only when the Worker has the in-flight limit", () => {
		/** Status of the admission gate with or without the limit. */
		const status = (inFlightLimit: boolean) =>
			evaluateGates(goodRun(), { recallRoute: true, inFlightLimit }).find(
				(item) => item.gate === "admission_denials_under_mixed_load",
			)?.status;
		expect(status(false)).toBe("skipped");
		expect(status(true)).toBe("pass");
	});

	it("does not count a comparative Spanish turn against a gate", () => {
		const run = breakTurn("spanish_query", (turn) => {
			turn.prompt.facts = [];
			turn.prompt.injected = false;
		});
		for (const definition of GATES)
			expect(definition.check(run), definition.name).toEqual([]);
	});
});

describe("release gates on a live target", () => {
	it("skips the gates that need seeded facts or a vault scan, with the named reason", () => {
		const skipped = evaluateGates(goodRun(), {
			recallRoute: true,
			inFlightLimit: true,
			seeded: false,
		}).filter((item) => item.reason === LIVE_NO_SEED);
		expect(skipped.map((item) => item.gate).sort()).toEqual(
			[
				"all_exact_up_to_three",
				"capture_coverage",
				"delimited_hostile_recall",
				"deterministic_order",
				"exact_match_first",
				"hostile_candidate_refused",
				"mid_turn_deliberate_recall",
				"no_forbidden_result",
				"no_seeded_secret_persists",
				"precision_at_three",
				"project_over_general_tie",
			].sort(),
		);
		expect(skipped.every((item) => item.status === "skipped")).toBe(true);
	});
});
