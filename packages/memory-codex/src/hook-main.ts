/**
 * Process entry of every hook command: `node dist/hook.js <event>`. It follows the hook exit
 * contract of {@link runHookProcess}: write the output, settle pending core work, then exit 0.
 *
 * The Codex process lookup starts at module load, in parallel with the input read, so the
 * `ps` calls use little of the recall deadline. Worst case before exit: the lookup (300 ms per
 * ancestor), the core call (the local turn start, whose git reads and session lock wait have
 * 2 s timeouts each, then recall within 0.7 s of hook start; flush 1.5 s; observer lock wait
 * 2 s), one exit code retry of 150 ms, the stranded flush after the output (1.5 s), then two
 * settle waits of 5 s each.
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

/** Start of the recall deadline: module evaluation of this entry. */
const startedAt = performance.now();

/** Codex process above this hook. The lookup starts now and never rejects. */
const codexLookup = findCodexProcess(process.pid).catch(() => undefined);

/**
 * Longest wait for each kind of core work after the output, in milliseconds. It is shorter than
 * the 10 s of the core program, so the hook ends within its timeout.
 */
const SETTLE_MS = 5_000;

/** Work that the handler deferred until after the output. */
const deferred: Array<() => Promise<void>> = [];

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
			defer: (work) => deferred.push(work),
		});
	},
	write: (text) =>
		new Promise<void>((resolve) => process.stdout.write(text, () => resolve())),
	afterWrite: async () => {
		for (const work of deferred) await work();
	},
	settleFlush: async () => {
		await settlePendingFlush(SETTLE_MS);
	},
	settleRefresh: async () => {
		await settlePendingRefresh(SETTLE_MS);
	},
});
process.exit(0);
