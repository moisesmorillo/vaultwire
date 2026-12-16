/**
 * Command entry of `bun run memory:measure`. Options: `--target local` (default) or
 * `--target <https origin> --confirm-live`, and `--out <folder>` for the JSON report (default: a
 * new temporary folder). The command prints progress and a summary table, writes
 * `memory-measurement-report.json`, and exits with code 1 when a gate fails.
 *
 * `--network delayed` measures the waits that a user feels on a synthetic network instead. It
 * prints three tables, writes no report, and exits with code 1 when a gate of
 * `failedDelayedGates` fails.
 *
 * `--index late` measures the time from a capture to its first semantic match, with an index
 * that serves late. It prints one table, writes no report, and exits with code 1 when a capture
 * misses the goal of 10 seconds.
 *
 * The local target starts the Worker on loopback, and nothing leaves the machine. A live target
 * enrolls each host through the system browser against that service. Only the owner runs it,
 * for the pilot. No test runs it.
 * @packageDocumentation
 */
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	DELAYED_IDLE_MS,
	delayedTable,
	failedDelayedGates,
	gapTable,
	phaseTable,
	runDelayedNetwork,
} from "@worker-tooling/memory-measure/delayed-network";
import { evaluateGates } from "@worker-tooling/memory-measure/gates";
import {
	indexLagTable,
	runIndexLag,
} from "@worker-tooling/memory-measure/index-lag";
import {
	runLiveMeasurement,
	runLocalMeasurement,
} from "@worker-tooling/memory-measure/measure";
import { parseMeasureOptions } from "@worker-tooling/memory-measure/options";
import {
	buildReport,
	summaryTable,
} from "@worker-tooling/memory-measure/report";

/** Run the command and return its exit code. */
async function main(argv: readonly string[]): Promise<number> {
	const options = parseMeasureOptions(argv);
	/** Write one progress line to standard error. */
	const progress = (line: string) =>
		process.stderr.write(`[measure] ${line}\n`);
	if (options.network === "delayed") {
		const hosts = await runDelayedNetwork({
			progress,
			idleMs: DELAYED_IDLE_MS,
		});
		const tables = [delayedTable(hosts), gapTable(hosts), phaseTable(hosts)];
		process.stdout.write(`${tables.join("\n\n")}\n`);
		return hosts.every((host) => failedDelayedGates(host).length === 0) ? 0 : 1;
	}
	if (options.index === "late") {
		const times = await runIndexLag({ progress });
		process.stdout.write(`${indexLagTable(times)}\n`);
		return times.includes(null) ? 1 : 0;
	}
	const result =
		options.target.kind === "local"
			? await runLocalMeasurement({ progress })
			: await runLiveMeasurement(options.target.origin, { progress });
	const gates = evaluateGates(result.run, {
		recallRoute: result.recallRoute,
		seeded: options.target.kind === "local",
	});
	const report = buildReport(result.run, gates);
	const out =
		options.out ?? (await mkdtemp(join(tmpdir(), "vw-measure-report-")));
	await mkdir(out, { recursive: true });
	const path = join(out, "memory-measurement-report.json");
	await writeFile(path, `${JSON.stringify(report, null, "\t")}\n`);
	process.stdout.write(`${summaryTable(report)}\n\nReport: ${path}\n`);
	process.stdout.write(`Run time: ${Math.round(result.durationMs / 1000)} s\n`);
	return gates.some((gate) => gate.status === "fail") ? 1 : 0;
}

try {
	process.exitCode = await main(process.argv.slice(2));
} catch (error) {
	process.stderr.write(
		`[measure] ${error instanceof Error ? error.message : "failed"}\n`,
	);
	process.exitCode = 2;
}
