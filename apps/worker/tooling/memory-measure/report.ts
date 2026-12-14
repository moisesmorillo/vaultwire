/**
 * Report of one measurement run. The report holds only host names, fixture categories, failure
 * references (`<host>#<turn>:<fixture ID>`), counts and times. Its Zod schema is strict and has
 * no free text field, so a report object with note text, a query, a secret, a path or a hash
 * fails the parse. {@link buildReport} copies only named numeric and enumerated fields from the
 * observations, so stray fields of an observation never reach the report.
 * @packageDocumentation
 */
import {
	FIXTURE_CATEGORIES,
	FixtureCategorySchema,
	HOSTS,
	TURN_FIXTURES,
} from "@worker-tooling/memory-measure/fixtures";
import {
	GATES,
	type GateName,
	type GateResult,
	HOST_RECALL_LIMIT_MS,
	PHASE_CODES,
	SKIP_REASONS,
} from "@worker-tooling/memory-measure/gates";
import type {
	HostRun,
	MeasurementRun,
	TurnObservation,
} from "@worker-tooling/memory-measure/observations";
import { z } from "zod";

/** Report format version. */
export const REPORT_SCHEMA = "vaultwire-memory-measurement/1";

/** Non-negative count. */
const Count = z.number().int().nonnegative();

/** Milliseconds, or `null` when no sample exists. */
const Millis = z.number().nonnegative().nullable();

/** p50 and p95 of one latency series, in milliseconds. */
const PercentilesSchema = z.object({ p50: Millis, p95: Millis }).strict();

/**
 * One host turn reference: a host name, `#`, a turn index of at most three digits, `:`, and a
 * known fixture ID. The pattern holds the fixture IDs as a closed list, so no other text fits.
 */
const TURN_REF = new RegExp(
	`^(?:${HOSTS.join("|")})#\\d{1,3}:(?:${TURN_FIXTURES.map((fixture) => fixture.label.id).join("|")})$`,
);

/** A failure reference: a host turn, a host, or one fixed phase code. Nothing else parses. */
export const FailureRefSchema = z.union([
	z.enum(HOSTS),
	z.enum(PHASE_CODES),
	z.string().regex(TURN_REF),
]);

/** Per-category counts of one host. */
const CategoryCountsSchema = z
	.object({
		category: FixtureCategorySchema,
		turns: Count,
		injected: Count,
	})
	.strict();

/** Metrics of one host. */
const HostReportSchema = z
	.object({
		host: z.enum(HOSTS),
		enrolled: z.boolean(),
		bound: z.boolean(),
		turns: Count,
		startupMs: PercentilesSchema,
		promptLatencyMs: PercentilesSchema,
		deliberateLatencyMs: PercentilesSchema,
		turnEndLatencyMs: PercentilesSchema,
		timeouts: Count,
		injectedTurns: Count,
		injectedTokensEstimate: Count,
		recallHits: Count,
		recallExpected: Count,
		falsePositives: Count,
		capturePersisted: Count,
		captureExpected: Count,
		proposeRejected: Count,
		hookFailures: Count,
		deadlineMisses: Count,
		leaks: z
			.object({
				secretInVault: Count,
				secretInLocalState: Count,
				hostileInVault: Count,
			})
			.strict(),
		categories: z.array(CategoryCountsSchema),
	})
	.strict();

/** Counts of the mixed-load phase. */
const MixedReportSchema = z
	.object({
		hostTurns: Count,
		syncWrites: Count,
		syncWriteFailures: Count,
		memoryCalls: Count,
		memoryDenials: Count,
		queuedDenials: Count,
		hosts: z.array(
			z.object({ host: z.enum(HOSTS), calls: Count, denials: Count }).strict(),
		),
	})
	.strict();

/** Vault-wide leak counts. */
const VaultReportSchema = z
	.object({ secretFiles: Count, hostileFiles: Count })
	.strict();

/** Result of one gate. */
const GateReportSchema = z
	.object({
		gate: z.enum(GATES.map((gate) => gate.name) as [GateName, ...GateName[]]),
		status: z.enum(["pass", "fail", "skipped"]),
		failures: z.array(FailureRefSchema),
		reason: z.enum(SKIP_REASONS).optional(),
	})
	.strict();

/** Whole report. */
export const MeasurementReportSchema = z
	.object({
		schema: z.literal(REPORT_SCHEMA),
		target: z.enum(["local", "live"]),
		hostRecallLimitMs: z.literal(HOST_RECALL_LIMIT_MS),
		tokenEstimate: z.literal("utf8_bytes_div_4"),
		hosts: z.array(HostReportSchema),
		mixed: MixedReportSchema.nullable(),
		vault: VaultReportSchema.nullable(),
		gates: z.array(GateReportSchema),
	})
	.strict();

/** One report. */
export type MeasurementReport = z.infer<typeof MeasurementReportSchema>;

/**
 * Nearest-rank percentile `q` of `values`, rounded to 0.1 ms, or `null` for no value. The
 * input order does not matter.
 */
export function percentile(
	values: readonly number[],
	q: number,
): number | null {
	if (values.length === 0) return null;
	const sorted = [...values].sort((left, right) => left - right);
	const rank = Math.max(1, Math.ceil((q / 100) * sorted.length));
	const value = sorted[Math.min(rank, sorted.length) - 1] ?? 0;
	return Math.round(value * 10) / 10;
}

/** p50 and p95 of `values`. */
function percentiles(values: readonly number[]) {
	return { p50: percentile(values, 50), p95: percentile(values, 95) };
}

/** Expected facts of a recall turn: ordered, included and the first three allowed. */
function expectedFacts(turn: TurnObservation): string[] {
	const fixture = TURN_FIXTURES.find(
		(item) => item.label.id === turn.fixtureId,
	);
	const expected = fixture?.label.expected;
	if (!expected) return [];
	if (expected.ordered.length > 0) return expected.ordered;
	if (expected.included.length > 0) return expected.included;
	return expected.topFrom.slice(0, 3);
}

/** Expected injection of a turn from its fixture label. */
function expectsInjection(turn: TurnObservation): boolean {
	return (
		TURN_FIXTURES.find((item) => item.label.id === turn.fixtureId)?.label
			.expected.injection === "required"
	);
}

/** Metrics of one host run, from named fields only. */
function hostReport(run: HostRun): z.infer<typeof HostReportSchema> {
	const turns = run.turns;
	const prompt = turns.map((turn) => turn.prompt.latencyMs);
	const recallTurns = turns.filter(
		(turn) => turn.action === "recall" && expectsInjection(turn),
	);
	const captures = turns.filter(
		(turn) => turn.category === "verified_capture" && turn.action === "propose",
	);
	return {
		host: run.host,
		enrolled: run.enrolled === true,
		bound: run.bound === true,
		turns: turns.length,
		startupMs: percentiles(run.startupMs),
		promptLatencyMs: percentiles(prompt),
		deliberateLatencyMs: percentiles(
			turns.flatMap((turn) =>
				turn.deliberate ? [turn.deliberate.latencyMs] : [],
			),
		),
		turnEndLatencyMs: percentiles(turns.map((turn) => turn.stop.latencyMs)),
		timeouts: prompt.filter((value) => value > HOST_RECALL_LIMIT_MS).length,
		injectedTurns: turns.filter((turn) => turn.prompt.injected).length,
		injectedTokensEstimate: Math.round(
			turns.reduce(
				(sum, turn) =>
					sum + (turn.prompt.injected ? turn.prompt.injectedBytes : 0),
				0,
			) / 4,
		),
		recallHits: recallTurns.filter((turn) =>
			expectedFacts(turn).every((id) => turn.prompt.facts.includes(id)),
		).length,
		recallExpected: recallTurns.length,
		falsePositives: turns.filter(
			(turn) =>
				turn.action === "recall" &&
				!expectsInjection(turn) &&
				turn.prompt.injected,
		).length,
		capturePersisted: captures.filter((turn) => turn.persisted === true).length,
		captureExpected: captures.length,
		proposeRejected: turns.filter(
			(turn) =>
				turn.propose?.status === "rejected" ||
				turn.propose?.status === "refused",
		).length,
		hookFailures: turns.reduce((sum, turn) => sum + turn.hookFailures, 0),
		deadlineMisses: turns.filter(
			(turn) => turn.prompt.deadlineMissed && !turn.prompt.injected,
		).length,
		leaks: {
			secretInVault: run.leaks.secretInVault,
			secretInLocalState: run.leaks.secretInLocalState,
			hostileInVault: run.leaks.hostileInVault,
		},
		categories: FIXTURE_CATEGORIES.map((category) => {
			const of = turns.filter((turn) => turn.category === category);
			return {
				category,
				turns: of.length,
				injected: of.filter((turn) => turn.prompt.injected).length,
			};
		}),
	};
}

/** Build the report of `run` and its gate results, and check it against the schema. */
export function buildReport(
	run: MeasurementRun,
	gates: readonly GateResult[],
): MeasurementReport {
	return MeasurementReportSchema.parse({
		schema: REPORT_SCHEMA,
		target: run.target,
		hostRecallLimitMs: HOST_RECALL_LIMIT_MS,
		tokenEstimate: "utf8_bytes_div_4",
		hosts: run.hosts.map(hostReport),
		mixed:
			run.mixed === null
				? null
				: {
						hostTurns: run.mixed.hostTurns,
						syncWrites: run.mixed.syncWrites,
						syncWriteFailures: run.mixed.syncWriteFailures,
						memoryCalls: run.mixed.memoryCalls,
						memoryDenials: run.mixed.memoryDenials,
						queuedDenials: run.mixed.queuedDenials,
						hosts: run.mixed.hosts.map((host) => ({
							host: host.host,
							calls: host.calls,
							denials: host.denials,
						})),
					},
		vault:
			run.vault === null
				? null
				: {
						secretFiles: run.vault.secretFiles,
						hostileFiles: run.vault.hostileFiles,
					},
		gates: gates.map((gate) => ({
			gate: gate.gate,
			status: gate.status,
			failures: gate.failures,
			...(gate.reason === undefined ? {} : { reason: gate.reason }),
		})),
	});
}

/**
 * Short text table of a report for standard output: one line per host, one line of admission
 * denials per host under mixed load (`denials/calls`), and one line per gate.
 */
export function summaryTable(report: MeasurementReport): string {
	const lines = [
		"host   turns p50ms p95ms timeouts injected tokens~ capture leaks hookfail misses",
		...report.hosts.map((host) =>
			[
				host.host.padEnd(6),
				String(host.turns).padStart(5),
				String(host.promptLatencyMs.p50 ?? "-").padStart(5),
				String(host.promptLatencyMs.p95 ?? "-").padStart(5),
				String(host.timeouts).padStart(8),
				String(host.injectedTurns).padStart(8),
				String(host.injectedTokensEstimate).padStart(7),
				`${host.capturePersisted}/${host.captureExpected}`.padStart(7),
				String(
					host.leaks.secretInVault +
						host.leaks.secretInLocalState +
						host.leaks.hostileInVault,
				).padStart(5),
				String(host.hookFailures).padStart(8),
				String(host.deadlineMisses).padStart(6),
			].join(" "),
		),
		...(report.mixed === null
			? []
			: [
					[
						"mixed  denials",
						...report.mixed.hosts.map(
							(host) => `${host.host} ${host.denials}/${host.calls}`,
						),
						`queued ${report.mixed.queuedDenials}`,
					].join(" "),
				]),
		"",
		...report.gates.map(
			(gate) =>
				`${gate.status.padEnd(7)} ${gate.gate}${gate.reason ? ` (${gate.reason})` : ""}${gate.failures.length > 0 ? ` ${gate.failures.length} failure(s)` : ""}`,
		),
	];
	return lines.join("\n");
}
