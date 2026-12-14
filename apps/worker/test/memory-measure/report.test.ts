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
	MeasurementReportSchema,
	percentile,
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
						text: FORBIDDEN.join(" "),
					},
					stop: { latencyMs: 300 },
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
			memoryDenials: 0,
			maxMemoryInFlight: 3,
		},
	};
}

describe("measurement report", () => {
	it("holds no seeded secret, note text, query, path or token", () => {
		const run = leakyRun();
		const report = buildReport(
			run,
			evaluateGates(run, { recallRoute: false, inFlightLimit: false }),
		);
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
				(value) => value > 700,
			).length,
		);
		expect(claude?.injectedTokensEstimate).toBe(50 * 100);
		expect(report.mixed?.syncWrites).toBe(30);
	});

	it("computes nearest-rank percentiles", () => {
		expect(percentile([], 50)).toBeNull();
		expect(percentile([5], 95)).toBe(5);
		expect(percentile([1, 2, 3, 4], 50)).toBe(2);
		expect(percentile([1, 2, 3, 4], 95)).toBe(4);
	});
});
