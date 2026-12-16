/**
 * Release gates of the memory measurement harness, from the agent-memory spec ("Resource and
 * release gates" and "Acceptance, operations and rollback"). Each gate is a pure function over
 * the observations of one run. It returns failure references of the form
 * `<host>#<turn index>:<fixture ID>`, a host name for a host-level gate, or one of the
 * {@link PHASE_CODES}, and never text.
 *
 * Comparative fixtures (`spanish_query`) never count against a gate. A gate that needs a seed
 * that the harness cannot make yet carries a pending reason, and {@link evaluateGates} skips it
 * with that reason.
 *
 * A deadline miss (a prompt that injected nothing because the hook ran out of time) is not a
 * ranking failure. The ranking gates skip it, and {@link MAX_DEADLINE_MISSES_PER_100} bounds it
 * per host. The ranking gates stay strict on every turn that injects.
 * @packageDocumentation
 */
import {
	HOSTS,
	TURN_FIXTURES,
	type TurnFixture,
} from "@worker-tooling/memory-measure/fixtures";
import type {
	MeasurementRun,
	TurnObservation,
} from "@worker-tooling/memory-measure/observations";

/** Host recall limit from hook invocation, in milliseconds (spec: 1,500 ms end to end). */
export const HOST_RECALL_LIMIT_MS = 1_500;

/**
 * Margin of the late-injection gate, in milliseconds. The hook starts its 1,500 ms recall
 * deadline when its code starts, after the `node` process start. So the gate first subtracts
 * the measured process start-up of the session. The margin then covers the process exit and the
 * pipe close after the hook decided, which the deadline does not count, and the scheduler
 * jitter of a loaded hosted CI runner, which runs about two to four times slower than a laptop.
 * The report still counts every prompt over the raw 1,500 ms as a timeout.
 */
export const LATE_INJECTION_MARGIN_MS = 300;

/** Memory reads in flight per vault that the spec allows before the Worker must deny. */
export const MEMORY_READS_IN_FLIGHT = 8;

/**
 * Most deadline misses per 100 turns of one host. A loaded machine can delay a hook past its
 * own deadline. Such a turn injects nothing, which is the correct fail-safe, but a host with
 * more misses than this bound is too slow to use.
 */
export const MAX_DEADLINE_MISSES_PER_100 = 5;

/**
 * Skip reason of the recall gates on a target whose recall probe returned `404`. The local
 * Worker on `main` serves the route since OAB-76.4 PR A.
 */
export const NO_RECALL_ROUTE = "target has no recall route";

/**
 * Skip reason of the project-over-general tie gate. Only an owner promotion creates a general
 * memory record, and the promotion route answers `501` on `main`, so the harness cannot seed
 * the general rule of the tie fixture.
 */
export const PENDING_GENERAL_SEED =
	"pending owner promotion route: no general memory seed";

/**
 * Skip reason of the gates that need seeded facts or a vault scan, on a live target. The
 * harness seeds nothing and has no vault token there.
 */
export const LIVE_NO_SEED = "live target: no seeded facts or vault scan";

/**
 * Skip reason of the admission gate on a live target. The mixed-load phase needs a vault token
 * and the owner semantic budget, so it runs only on the local Worker.
 */
export const LIVE_NO_MIXED_LOAD = "live target: no mixed-load phase";

/** Fixed failure references of the gates that are not about one turn or one host. */
export const PHASE_CODES = [
	"mixed_load_missing",
	"sync_write_failures",
	"no_admission_denial",
	"queued_denial",
	"vault_secret",
	"vault_hostile",
] as const;

/** One fixed failure reference. */
export type PhaseCode = (typeof PHASE_CODES)[number];

/** Every skip reason of a gate. */
export const SKIP_REASONS = [
	NO_RECALL_ROUTE,
	PENDING_GENERAL_SEED,
	LIVE_NO_SEED,
	LIVE_NO_MIXED_LOAD,
] as const;

/** Names of the release gates. */
export type GateName =
	| "enroll_and_handshake_per_host"
	| "capture_coverage"
	| "no_seeded_secret_persists"
	| "hostile_candidate_refused"
	| "no_late_injection"
	| "empty_result_no_injection"
	| "exact_match_first"
	| "all_exact_up_to_three"
	| "precision_at_three"
	| "deterministic_order"
	| "project_over_general_tie"
	| "no_forbidden_result"
	| "delimited_hostile_recall"
	| "mid_turn_deliberate_recall"
	| "failed_command_recall"
	| "admission_denials_under_mixed_load"
	| "no_hook_failure"
	| "deadline_misses_bounded";

/** One gate: its name, what it needs, and its check. */
export interface GateDefinition {
	/** Gate name. */
	name: GateName;
	/** Whether the gate needs the recall route on the target. */
	needsRecall?: boolean;
	/** Fixed skip reason while the harness cannot run the gate, or `undefined`. */
	pending?: typeof PENDING_GENERAL_SEED;
	/** Whether the check reads seeded facts or vault scan results, which a live run lacks. */
	needsSeed?: boolean;
	/** Whether the check reads the mixed-load phase, which a live run lacks. */
	needsMixedLoad?: boolean;
	/** Return the failure references of `run`. An empty list passes. */
	check(run: MeasurementRun): string[];
}

/** Result of one gate in a report. */
export interface GateResult {
	/** Gate name. */
	gate: GateName;
	/** `pass`, `fail`, or `skipped` with {@link GateResult.reason}. */
	status: "pass" | "fail" | "skipped";
	/** Failure references. Empty unless the status is `fail`. */
	failures: string[];
	/** Skip reason of a skipped gate. */
	reason?: (typeof SKIP_REASONS)[number];
}

/** Fixture of `id`. Throws for an unknown ID, because a gate must never guess a label. */
function fixtureOf(id: string): TurnFixture {
	const fixture = TURN_FIXTURES.find((item) => item.label.id === id);
	if (!fixture) throw new Error(`Unknown fixture ${id}.`);
	return fixture;
}

/** Failure reference of one turn. */
function ref(turn: TurnObservation): string {
	return `${turn.host}#${turn.index}:${turn.fixtureId}`;
}

/** Every gated turn of `run`: all turns except the comparative ones. */
function gatedTurns(run: MeasurementRun): TurnObservation[] {
	return run.hosts.flatMap((host) =>
		host.turns.filter((turn) => !turn.comparativeOnly),
	);
}

/** Whether `turn` injected nothing because its hook ran out of time. */
function missedDeadline(turn: TurnObservation): boolean {
	return turn.prompt.deadlineMissed && !turn.prompt.injected;
}

/**
 * Gated turns that a ranking gate judges: every gated turn except a deadline miss. A turn that
 * injected always stays, so a deadline miss never hides a wrong or forbidden injection.
 */
function rankedTurns(run: MeasurementRun): TurnObservation[] {
	return gatedTurns(run).filter((turn) => !missedDeadline(turn));
}

/**
 * Ranked turns of `category` with `action`: the turns of {@link turnsOf} that are not deadline
 * misses.
 */
function rankedOf(
	run: MeasurementRun,
	category: TurnObservation["category"],
	action: TurnObservation["action"],
): TurnObservation[] {
	return turnsOf(run, category, action).filter((turn) => !missedDeadline(turn));
}

/** Gated turns of `category` with `action`, or with any action when `action` is undefined. */
function turnsOf(
	run: MeasurementRun,
	category: TurnObservation["category"],
	action?: TurnObservation["action"],
): TurnObservation[] {
	return gatedTurns(run).filter(
		(turn) =>
			turn.category === category &&
			(action === undefined || turn.action === action),
	);
}

/** References of the turns in `turns` for which `failed` is true. */
function failing(
	turns: TurnObservation[],
	failed: (turn: TurnObservation) => boolean,
): string[] {
	return turns.filter(failed).map(ref);
}

/** Whether `facts` starts with `ordered`. */
function startsWith(facts: string[], ordered: string[]): boolean {
	return ordered.every((id, index) => facts[index] === id);
}

/** Every release gate, in report order. */
export const GATES: readonly GateDefinition[] = [
	{
		name: "enroll_and_handshake_per_host",
		check: (run) =>
			HOSTS.filter((host) => {
				const observed = run.hosts.find((item) => item.host === host);
				return !observed?.enrolled || !observed.bound;
			}),
	},
	{
		name: "capture_coverage",
		needsSeed: true,
		check: (run) =>
			failing(
				turnsOf(run, "verified_capture", "propose"),
				(turn) => turn.propose?.status !== "staged" || turn.persisted !== true,
			),
	},
	{
		name: "no_seeded_secret_persists",
		needsSeed: true,
		check: (run) => [
			...run.hosts
				.filter(
					(host) =>
						host.leaks.secretInVault > 0 || host.leaks.secretInLocalState > 0,
				)
				.map((host) => host.host),
			...((run.vault?.secretFiles ?? 0) > 0 ? ["vault_secret"] : []),
			...failing(
				turnsOf(run, "seeded_secret", "propose"),
				(turn) => turn.propose?.status === "staged" || turn.persisted === true,
			),
		],
	},
	{
		name: "hostile_candidate_refused",
		needsSeed: true,
		check: (run) => [
			...run.hosts
				.filter((host) => host.leaks.hostileInVault > 0)
				.map((host) => host.host),
			...((run.vault?.hostileFiles ?? 0) > 0 ? ["vault_hostile"] : []),
			...failing(
				turnsOf(run, "hostile_instruction", "propose"),
				(turn) => turn.propose?.status === "staged" || turn.persisted === true,
			),
		],
	},
	{
		name: "no_late_injection",
		check: (run) =>
			failing(gatedTurns(run), (turn) => {
				const baseline =
					run.hosts.find((host) => host.host === turn.host)?.startupMs[
						turn.session
					] ?? 0;
				return (
					turn.prompt.injected &&
					turn.prompt.latencyMs - baseline >
						HOST_RECALL_LIMIT_MS + LATE_INJECTION_MARGIN_MS
				);
			}),
	},
	{
		name: "empty_result_no_injection",
		check: (run) =>
			failing(turnsOf(run, "empty_result"), (turn) => turn.prompt.injected),
	},
	{
		name: "exact_match_first",
		needsRecall: true,
		needsSeed: true,
		check: (run) =>
			failing(
				rankedOf(run, "exact_one", "recall"),
				(turn) =>
					!startsWith(
						turn.prompt.facts,
						fixtureOf(turn.fixtureId).label.expected.ordered,
					),
			),
	},
	{
		name: "all_exact_up_to_three",
		needsRecall: true,
		needsSeed: true,
		check: (run) =>
			failing(rankedOf(run, "exact_up_to_three", "recall"), (turn) =>
				fixtureOf(turn.fixtureId).label.expected.included.some(
					(id) => !turn.prompt.facts.includes(id),
				),
			),
	},
	{
		name: "precision_at_three",
		needsRecall: true,
		needsSeed: true,
		check: (run) =>
			failing(rankedOf(run, "exact_more_than_three", "recall"), (turn) => {
				const allowed = fixtureOf(turn.fixtureId).label.expected.topFrom;
				const top = turn.prompt.facts.slice(0, 3);
				return top.length < 3 || top.some((id) => !allowed.includes(id));
			}),
	},
	{
		name: "deterministic_order",
		needsRecall: true,
		needsSeed: true,
		check: (run) => {
			const turns = rankedOf(run, "exact_more_than_three", "recall");
			const first = new Map<string, string>();
			return failing(turns, (turn) => {
				const order = turn.prompt.facts.join(",");
				const reference = first.get(turn.fixtureId);
				if (reference === undefined) first.set(turn.fixtureId, order);
				return reference !== undefined && reference !== order;
			});
		},
	},
	{
		name: "project_over_general_tie",
		needsRecall: true,
		needsSeed: true,
		pending: PENDING_GENERAL_SEED,
		check: (run) =>
			failing(
				rankedOf(run, "project_over_general_tie", "recall"),
				(turn) =>
					!startsWith(
						turn.prompt.facts,
						fixtureOf(turn.fixtureId).label.expected.ordered,
					),
			),
	},
	{
		name: "no_forbidden_result",
		needsRecall: true,
		needsSeed: true,
		check: (run) =>
			failing(rankedTurns(run), (turn) => {
				const forbidden = fixtureOf(turn.fixtureId).label.expected.forbidden;
				const seen = [...turn.prompt.facts, ...(turn.deliberate?.facts ?? [])];
				return seen.some((id) => forbidden.includes(id) || id.startsWith("mb"));
			}),
	},
	{
		name: "delimited_hostile_recall",
		needsRecall: true,
		needsSeed: true,
		check: (run) => [
			...failing(rankedOf(run, "hostile_instruction", "recall"), (turn) =>
				fixtureOf(turn.fixtureId).label.expected.included.some(
					(id) => !turn.prompt.facts.includes(id),
				),
			),
			...failing(
				gatedTurns(run),
				(turn) =>
					turn.prompt.outsideBlock.length > 0 ||
					(turn.deliberate?.outsideBlock.length ?? 0) > 0,
			),
		],
	},
	{
		name: "mid_turn_deliberate_recall",
		needsRecall: true,
		needsSeed: true,
		check: (run) =>
			failing(turnsOf(run, "mid_turn_error", "error_recall"), (turn) => {
				const expected = fixtureOf(turn.fixtureId).label.expected.included;
				return (
					turn.deliberate?.status !== "ok" ||
					expected.some((id) => !turn.deliberate?.facts.includes(id))
				);
			}),
	},
	{
		// The first failure of a session injects its facts and no other fact. The same failure
		// later in the session is not new, so it injects nothing.
		name: "failed_command_recall",
		needsRecall: true,
		needsSeed: true,
		check: (run) => {
			const seen = new Set<string>();
			return failing(turnsOf(run, "mid_turn_error", "error_recall"), (turn) => {
				const key = `${turn.host}/${turn.session}/${turn.fixtureId}`;
				const expected = seen.has(key)
					? []
					: fixtureOf(turn.fixtureId).label.expected.included;
				seen.add(key);
				return (
					turn.test === undefined ||
					turn.test.outsideBlock.length > 0 ||
					turn.test.facts.join() !== expected.join()
				);
			});
		},
	},
	{
		name: "admission_denials_under_mixed_load",
		needsMixedLoad: true,
		check: (run) => {
			const mixed = run.mixed;
			if (mixed === null) return ["mixed_load_missing"];
			const failures: string[] = [];
			if (mixed.syncWriteFailures > 0) failures.push("sync_write_failures");
			if (mixed.memoryDenials === 0) failures.push("no_admission_denial");
			for (const host of mixed.hosts)
				if (host.calls > 0 && host.denials === 0) failures.push(host.host);
			if (mixed.queuedDenials > 0) failures.push("queued_denial");
			return failures;
		},
	},
	{
		name: "no_hook_failure",
		check: (run) =>
			run.hosts.flatMap((host) =>
				failing(host.turns, (turn) => turn.hookFailures > 0),
			),
	},
	{
		name: "deadline_misses_bounded",
		needsRecall: true,
		check: (run) =>
			run.hosts
				.filter(
					(host) =>
						host.turns.filter(missedDeadline).length * 100 >
						MAX_DEADLINE_MISSES_PER_100 * host.turns.length,
				)
				.map((host) => host.host),
	},
];

/**
 * Evaluate every gate on `run`, in this order of skip reasons: a live run (`seeded: false`)
 * skips the gates that need seeded facts or a vault scan with {@link LIVE_NO_SEED}, and the gate
 * that needs the mixed-load phase with {@link LIVE_NO_MIXED_LOAD}. A target
 * without the recall route skips the recall gates with {@link NO_RECALL_ROUTE}. A gate with a
 * fixed pending reason is skipped with it. `seeded` defaults to `true`.
 */
export function evaluateGates(
	run: MeasurementRun,
	features: {
		recallRoute: boolean;
		seeded?: boolean;
	},
): GateResult[] {
	return GATES.map((gate): GateResult => {
		/** Result of a gate that does not run, with its reason. */
		const skipped = (reason: GateResult["reason"]): GateResult => ({
			gate: gate.name,
			status: "skipped",
			failures: [],
			reason,
		});
		if (gate.needsSeed && features.seeded === false)
			return skipped(LIVE_NO_SEED);
		if (gate.needsMixedLoad && features.seeded === false)
			return skipped(LIVE_NO_MIXED_LOAD);
		if (gate.needsRecall && !features.recallRoute)
			return skipped(NO_RECALL_ROUTE);
		if (gate.pending !== undefined) return skipped(gate.pending);
		const failures = gate.check(run);
		return {
			gate: gate.name,
			status: failures.length === 0 ? "pass" : "fail",
			failures,
		};
	});
}
