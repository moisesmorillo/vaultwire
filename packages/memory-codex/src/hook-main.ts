/**
 * Process entry of every hook command: `node dist/hook.js <event>`. It follows the hook exit
 * contract of {@link runHookProcess}: write the output, settle pending core work, then exit 0.
 *
 * The Codex process lookup starts at module load, in parallel with the input read, so the
 * `ps` calls use little of the recall deadline. Worst case before exit: the lookup (300 ms per
 * ancestor), the core call (recall, session preparation and flush 1.5 s each, observer lock
 * wait 2 s), one exit code retry of 150 ms, then two settle waits of 5 s each.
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
	startRetryProcess,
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
			startRetry: (request, cwd) =>
				startRetryProcess(
					fileURLToPath(new URL("./retry.js", import.meta.url)),
					request,
					cwd,
				),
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
