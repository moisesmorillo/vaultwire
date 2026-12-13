/**
 * Process entry of every hook command: `node dist/hook.js <event>`. It follows the hook exit
 * contract of {@link runHookProcess}: write the output, settle pending core work, then exit 0.
 *
 * The Codex process lookup starts at module load, in parallel with the input read, so the
 * `ps` calls use little of the recall deadline. Worst case before exit: the lookup (300 ms per
 * ancestor), the core call (recall 0.7 s, flush 1.5 s, observer lock wait 2 s), one exit code
 * retry of 150 ms, then two settle waits of 5 s each.
 * @packageDocumentation
 */
import "@memory-codex/stdout-guard";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { readLimitedInput, runHookProcess } from "@memory-codex/hook-runner";
import { handleHook } from "@memory-codex/hooks";
import { findCodexProcess } from "@memory-codex/host-process";
import { programCommands } from "@memory-codex/program";
import {
	defaultRuntime,
	settlePendingFlush,
	settlePendingRefresh,
} from "@vaultwire/memory-core";

/**
 * Environment variable for tests only: milliseconds to add to the recall deadline, at most
 * {@link MAX_TEST_SLACK_MS}. A bundle test under full parallel load needs more than 0.7 s to
 * start Node. Codex never sets it.
 */
const TEST_SLACK_VARIABLE = "VAULTWIRE_MEMORY_CODEX_TEST_DEADLINE_SLACK_MS";

/** Largest test slack of the recall deadline, in milliseconds. */
const MAX_TEST_SLACK_MS = 10_000;

/** Test slack of the recall deadline from {@link TEST_SLACK_VARIABLE}, else 0. */
function testSlack(): number {
	const value = Number(process.env[TEST_SLACK_VARIABLE] ?? "0");
	return Number.isFinite(value) && value > 0
		? Math.min(value, MAX_TEST_SLACK_MS)
		: 0;
}

/** Start of the recall deadline: module evaluation of this entry, plus the test slack. */
const startedAt = performance.now() + testSlack();

/** Codex process above this hook. The lookup starts now and never rejects. */
const codexLookup = findCodexProcess(process.pid).catch(() => undefined);

/**
 * Longest wait for each kind of core work after the output, in milliseconds. It is shorter than
 * the 10 s of the core program, so the hook ends within its timeout.
 */
const SETTLE_MS = 5_000;

await runHookProcess({
	readInput: () => readLimitedInput(process.stdin),
	handle: async (input) => {
		const commands = programCommands(
			fileURLToPath(new URL("./cli.js", import.meta.url)),
		);
		return handleHook(process.argv[2] ?? "", input, {
			runtime: await defaultRuntime(),
			codex: await codexLookup,
			startedAt,
			enrollCommand: commands.enroll,
			flushCommand: commands.flush,
		});
	},
	write: (text) =>
		new Promise<void>((resolve) => process.stdout.write(text, () => resolve())),
	settleFlush: async () => {
		await settlePendingFlush(SETTLE_MS);
	},
	settleRefresh: async () => {
		await settlePendingRefresh(SETTLE_MS);
	},
});
process.exit(0);
