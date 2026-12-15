import {
	expandTurns,
	HOSTS,
	SEED_FACTS,
	seededSecret,
} from "@worker-tooling/memory-measure/fixtures";
import { evaluateGates } from "@worker-tooling/memory-measure/gates";
import type {
	MeasurementRun,
	TurnObservation,
} from "@worker-tooling/memory-measure/observations";
import {
	buildReport,
	FailureRefSchema,
	MeasurementReportSchema,
	percentile,
	summaryTable,
} from "@worker-tooling/memory-measure/report";
import { describe, expect, it } from "vitest";

/** Text that must never reach a report: a secret, note text, a query, a path and a token. */
const FORBIDDEN = [
	seededSecret(),
	SEED_FACTS[0]?.learning ?? "",
	"ERR_ALPHA_SOCKET_RESET",
	"/Users/someone/private/repo",
	"/home/runner/work",
	"Bearer abcdefghijklmnopqrstuvwxyz",
	"vaultwire-memory-reference",
	"0123456789abcdef0123456789abcdef",
];

/**
 * A run whose observations carry stray text fields, as a careless driver could add them. The
 * report builder must copy only its own numeric and enumerated fields.
 */
function leakyRun(): MeasurementRun {
	return {
		target: "local",
		hosts: HOSTS.map((host) => ({
			host,
			enrolled: true,
			bound: true,
			startupMs: [50, 80, 65],
			turns: expandTurns(host).map((turn, index) => {
				const observation = {
					host,
					session: 0,
					index,
					fixtureId: turn.fixture.label.id,
					category: turn.fixture.label.category,
					action: turn.fixture.label.action,
					comparativeOnly: turn.fixture.label.comparativeOnly,
					prompt: {
						latencyMs: 100 + index,
						firstOutputMs: null,
						injected: index % 2 === 0,
						injectedBytes: 400,
						notice: false,
						facts: ["mf01"],
						outsideBlock: [],
						deadlineMissed: index % 2 === 1 && index < 8,
						text: FORBIDDEN.join(" "),
					},
					stop: { latencyMs: 300 },
					hookFailures: index === 3 ? 2 : 0,
					output: FORBIDDEN.join("\n"),
					cwd: "/Users/someone/private/repo",
				};
				return observation as unknown as TurnObservation;
			}),
			leaks: { secretInVault: 0, secretInLocalState: 0, hostileInVault: 0 },
			home: "/Users/someone/private",
		})),
		mixed: {
			hostTurns: 12,
			syncWrites: 30,
			syncWriteFailures: 0,
			memoryCalls: 9,
			memoryDenials: 5,
			queuedDenials: 0,
			hosts: HOSTS.map((host, position) => ({
				host,
				calls: 2,
				denials: position === 2 ? 1 : 2,
				token: "Bearer abcdefghijklmnopqrstuvwxyz",
			})),
		},
		vault: { secretFiles: 0, hostileFiles: 0 },
	};
}

/**
 * Copy `run` and set the prompt latencies of the first host to `latencies`, one per turn from
 * the first turn. The other turns keep their latencies.
 */
function withLatencies(
	run: MeasurementRun,
	latencies: readonly number[],
): MeasurementRun {
	const copy = structuredClone(run);
	for (const [index, value] of latencies.entries()) {
		const turn = copy.hosts[0]?.turns[index];
		if (turn) turn.prompt.latencyMs = value;
	}
	if (copy.hosts[0])
		copy.hosts[0].turns = copy.hosts[0].turns.slice(0, latencies.length);
	return copy;
}

describe("measurement report", () => {
	it("holds no seeded secret, note text, query, path or token", () => {
		const run = leakyRun();
		const report = buildReport(run, evaluateGates(run, { recallRoute: false }));
		const serialized = JSON.stringify(report);
		for (const text of FORBIDDEN) expect(serialized).not.toContain(text);
		expect(MeasurementReportSchema.parse(report)).toEqual(report);
	});

	it("refuses a report object with a free text field", () => {
		const run = leakyRun();
		const report = buildReport(run, []);
		expect(
			MeasurementReportSchema.safeParse({ ...report, note: "free text" })
				.success,
		).toBe(false);
		const host = report.hosts[0];
		expect(
			MeasurementReportSchema.safeParse({
				...report,
				hosts: [{ ...host, fixture: "/Users/someone" }],
			}).success,
		).toBe(false);
	});

	it("reports per-host percentiles, timeouts and the token estimate", () => {
		const run = leakyRun();
		const report = buildReport(run, []);
		const claude = report.hosts.find((host) => host.host === "claude");
		expect(claude?.turns).toBe(100);
		expect(claude?.promptLatencyMs.p50).toBe(
			percentile(
				Array.from({ length: 100 }, (_, index) => 100 + index),
				50,
			),
		);
		expect(claude?.timeouts).toBe(
			Array.from({ length: 100 }, (_, index) => 100 + index).filter(
				(value) => value > 1_500,
			).length,
		);
		expect(claude?.injectedTokensEstimate).toBe(50 * 100);
		expect(report.mixed?.syncWrites).toBe(30);
	});

	it("counts a timeout only above the 1,500 ms limit and keeps literal percentiles", () => {
		const report = buildReport(
			withLatencies(leakyRun(), [1_499, 1_500, 1_501, 30_000]),
			[],
		);
		const claude = report.hosts[0];
		expect(claude?.host).toBe("claude");
		expect(claude?.turns).toBe(4);
		expect(claude?.timeouts).toBe(2);
		expect(claude?.promptLatencyMs).toEqual({ p50: 1_500, p95: 30_000 });
	});

	it("reports no timeout and the top latency at 1,500 ms exactly", () => {
		const report = buildReport(
			withLatencies(leakyRun(), [100, 1_499.94, 1_500, 1_500]),
			[],
		);
		expect(report.hosts[0]?.timeouts).toBe(0);
		expect(report.hosts[0]?.promptLatencyMs).toEqual({
			p50: 1_499.9,
			p95: 1_500,
		});
	});

	it("counts the deadline misses of each host and shows them in the summary", () => {
		const report = buildReport(leakyRun(), []);
		expect(report.hosts.map((host) => host.deadlineMisses)).toEqual([4, 4, 4]);
		const summary = summaryTable(report).split("\n");
		expect(summary[0]).toMatch(/ misses$/);
		expect(summary[1]).toMatch(/ 4$/);
	});

	it("reports the admission denials of each host under mixed load", () => {
		const report = buildReport(leakyRun(), []);
		expect(report.mixed).toEqual({
			hostTurns: 12,
			syncWrites: 30,
			syncWriteFailures: 0,
			memoryCalls: 9,
			memoryDenials: 5,
			queuedDenials: 0,
			hosts: [
				{ host: "claude", calls: 2, denials: 2 },
				{ host: "codex", calls: 2, denials: 2 },
				{ host: "pi", calls: 2, denials: 1 },
			],
		});
		expect(summaryTable(report)).toContain(
			"mixed  denials claude 2/2 codex 2/2 pi 1/2 queued 0",
		);
	});

	it("sums the hook failures of each host", () => {
		const report = buildReport(leakyRun(), []);
		expect(report.hosts.map((host) => host.hookFailures)).toEqual([2, 2, 2]);
	});

	it("accepts only host turn references with a known fixture, hosts and phase codes", () => {
		for (const ref of [
			"claude",
			"pi#7:exact-one-lock",
			"codex#99:secret-candidate",
			"vault_secret",
			"no_admission_denial",
			"queued_denial",
		])
			expect(FailureRefSchema.safeParse(ref).success, ref).toBe(true);
		for (const ref of [
			"claude#7:free-text-here",
			"pi#1234:exact-one-lock",
			"someone#1:exact-one-lock",
			"sync_write_failure_text",
			"/Users/someone",
			seededSecret(),
		])
			expect(FailureRefSchema.safeParse(ref).success, ref).toBe(false);
	});

	it("computes nearest-rank percentiles", () => {
		expect(percentile([], 50)).toBeNull();
		expect(percentile([5], 95)).toBe(5);
		expect(percentile([1, 2, 3, 4], 50)).toBe(2);
		expect(percentile([1, 2, 3, 4], 95)).toBe(4);
	});
});
