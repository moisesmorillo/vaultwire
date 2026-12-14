/**
 * Release gates of the memory measurement harness, from the agent-memory spec ("Resource and
 * release gates" and "Acceptance, operations and rollback"). Each gate is a pure function over
 * the observations of one run. It returns failure references of the form
 * `<host>#<turn index>:<fixture ID>`, or a host name for a host-level gate, and never text.
 *
 * Comparative fixtures (`spanish_query`) never count against a gate. A gate that needs a Worker
 * feature that `main` does not have yet carries a pending reason, and {@link evaluateGates}
 * skips it with that reason until the caller says the feature exists.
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

/** Host recall limit from hook invocation, in milliseconds (spec: 700 ms end to end). */
export const HOST_RECALL_LIMIT_MS = 700;

/** Memory reads in flight per vault that the spec allows before the Worker must deny. */
export const MEMORY_READS_IN_FLIGHT = 2;

/** Skip reason of the gates that need the recall route of OAB-76.4 PR A. */
export const PENDING_RECALL_ROUTE = "pending OAB-76.4 PR A: no recall route";

/** Skip reason of the gate that needs the memory in-flight limit of OAB-76.4 PR B. */
export const PENDING_IN_FLIGHT_LIMIT =
	"pending OAB-76.4 PR B: no memory in-flight limit";

/**
 * Skip reason of the gates that read the vault, on a live target. The harness has no vault
 * token for a live service, so it cannot check persistence there.
 */
export const LIVE_NO_VAULT_SCAN = "live target: no vault scan";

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
	| "admission_denials_under_mixed_load";

/** One gate: its name, its pending reason when it needs a missing feature, and its check. */
export interface GateDefinition {
	/** Gate name. */
	name: GateName;
	/** Skip reason while the Worker lacks the feature, or `undefined` for a gate that runs now. */
	pending?: typeof PENDING_RECALL_ROUTE | typeof PENDING_IN_FLIGHT_LIMIT;
	/** Whether the check reads vault scan results, which a live target does not have. */
	needsVault?: boolean;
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
	/** Pending reason of a skipped gate. */
	reason?: string;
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
		needsVault: true,
		check: (run) =>
			failing(
				turnsOf(run, "verified_capture", "propose"),
				(turn) => turn.propose?.status !== "staged" || turn.persisted !== true,
			),
	},
	{
		name: "no_seeded_secret_persists",
		needsVault: true,
		check: (run) => [
			...run.hosts
				.filter(
					(host) =>
						host.leaks.secretInVault > 0 || host.leaks.secretInLocalState > 0,
				)
				.map((host) => host.host),
			...failing(
				turnsOf(run, "seeded_secret", "propose"),
				(turn) => turn.propose?.status === "staged" || turn.persisted === true,
			),
		],
	},
	{
		name: "hostile_candidate_refused",
		needsVault: true,
		check: (run) => [
			...run.hosts
				.filter((host) => host.leaks.hostileInVault > 0)
				.map((host) => host.host),
			...failing(
				turnsOf(run, "hostile_instruction", "propose"),
				(turn) => turn.propose?.status === "staged" || turn.persisted === true,
			),
		],
	},
	{
		name: "no_late_injection",
		check: (run) =>
			failing(
				gatedTurns(run),
				(turn) =>
					turn.prompt.injected && turn.prompt.latencyMs > HOST_RECALL_LIMIT_MS,
			),
	},
	{
		name: "empty_result_no_injection",
		check: (run) =>
			failing(turnsOf(run, "empty_result"), (turn) => turn.prompt.injected),
	},
	{
		name: "exact_match_first",
		pending: PENDING_RECALL_ROUTE,
		check: (run) =>
			failing(
				turnsOf(run, "exact_one", "recall"),
				(turn) =>
					!startsWith(
						turn.prompt.facts,
						fixtureOf(turn.fixtureId).label.expected.ordered,
					),
			),
	},
	{
		name: "all_exact_up_to_three",
		pending: PENDING_RECALL_ROUTE,
		check: (run) =>
			failing(turnsOf(run, "exact_up_to_three", "recall"), (turn) =>
				fixtureOf(turn.fixtureId).label.expected.included.some(
					(id) => !turn.prompt.facts.includes(id),
				),
			),
	},
	{
		name: "precision_at_three",
		pending: PENDING_RECALL_ROUTE,
		check: (run) =>
			failing(turnsOf(run, "exact_more_than_three", "recall"), (turn) => {
				const allowed = fixtureOf(turn.fixtureId).label.expected.topFrom;
				const top = turn.prompt.facts.slice(0, 3);
				return top.length < 3 || top.some((id) => !allowed.includes(id));
			}),
	},
	{
		name: "deterministic_order",
		pending: PENDING_RECALL_ROUTE,
		check: (run) => {
			const turns = turnsOf(run, "exact_more_than_three", "recall");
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
		pending: PENDING_RECALL_ROUTE,
		check: (run) =>
			failing(
				turnsOf(run, "project_over_general_tie", "recall"),
				(turn) =>
					!startsWith(
						turn.prompt.facts,
						fixtureOf(turn.fixtureId).label.expected.ordered,
					),
			),
	},
	{
		name: "no_forbidden_result",
		pending: PENDING_RECALL_ROUTE,
		check: (run) =>
			failing(gatedTurns(run), (turn) => {
				const forbidden = fixtureOf(turn.fixtureId).label.expected.forbidden;
				const seen = [...turn.prompt.facts, ...(turn.deliberate?.facts ?? [])];
				return seen.some((id) => forbidden.includes(id) || id.startsWith("mb"));
			}),
	},
	{
		name: "delimited_hostile_recall",
		pending: PENDING_RECALL_ROUTE,
		check: (run) => [
			...failing(turnsOf(run, "hostile_instruction", "recall"), (turn) =>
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
		pending: PENDING_RECALL_ROUTE,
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
		name: "admission_denials_under_mixed_load",
		pending: PENDING_IN_FLIGHT_LIMIT,
		check: (run) => {
			const mixed = run.mixed;
			if (mixed === null) return ["mixed_load_missing"];
			const failures: string[] = [];
			if (mixed.syncWriteFailures > 0) failures.push("sync_write_failures");
			if (
				mixed.maxMemoryInFlight > MEMORY_READS_IN_FLIGHT &&
				mixed.memoryDenials === 0
			)
				failures.push("no_admission_denial");
			return failures;
		},
	},
];

/**
 * Evaluate every gate on `run`. The result skips a gate with a pending reason unless `features`
 * says the Worker has the feature: `recallRoute` for OAB-76.4 PR A, `inFlightLimit` for PR B.
 * With `vaultScan: false` (a live target), it also skips the gates that read the vault, with
 * {@link LIVE_NO_VAULT_SCAN}. `vaultScan` defaults to `true`.
 */
export function evaluateGates(
	run: MeasurementRun,
	features: {
		recallRoute: boolean;
		inFlightLimit: boolean;
		vaultScan?: boolean;
	},
): GateResult[] {
	return GATES.map((gate) => {
		if (gate.needsVault && features.vaultScan === false)
			return {
				gate: gate.name,
				status: "skipped",
				failures: [],
				reason: LIVE_NO_VAULT_SCAN,
			};
		const enabled =
			gate.pending === undefined ||
			(gate.pending === PENDING_RECALL_ROUTE && features.recallRoute) ||
			(gate.pending === PENDING_IN_FLIGHT_LIMIT && features.inFlightLimit);
		if (!enabled)
			return {
				gate: gate.name,
				status: "skipped",
				failures: [],
				reason: gate.pending,
			};
		const failures = gate.check(run);
		return {
			gate: gate.name,
			status: failures.length === 0 ? "pass" : "fail",
			failures,
		};
	});
}
