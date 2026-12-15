/**
 * Process entry of every hook command: `node dist/hook.js <event>`. It follows the hook exit
 * contract of the core: await the result, write it, settle pending core work, then exit 0.
 * The process table read and the runtime build start at module load, in parallel with the input
 * read. Worst case before exit: process table 1 s (two reads), the core call (recall, session
 * preparation and flush 1.5 s each, observer lock wait 2 s), then two settle waits of 5 s each.
 * The transcript read of the first
 * prompt of a host session runs in parallel with the recall and ends 1 s after its own start.
 * @packageDocumentation
 */
import "@memory-claude-code/stdout-guard";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { handleHook, pluginEnrollCommand } from "@memory-claude-code/hooks";
import { hookSessionKey } from "@memory-claude-code/host-process";
import {
	defaultRuntime,
	settlePendingFlush,
	settlePendingRefresh,
	startRetryProcess,
} from "@vaultwire/memory-core";

/** Start of the recall deadline: module evaluation of this entry. */
const startedAt = performance.now();

/** Session key of the Claude Code process above this hook. The read starts now. */
const sessionLookup = hookSessionKey();
sessionLookup.catch(() => {});

/** Memory runtime of this hook. The build starts now. */
const runtimeBuild = defaultRuntime();
runtimeBuild.catch(() => {});

/** Largest hook input that the entry reads, in bytes. A larger input gives no output. */
const MAX_INPUT_BYTES = 4 * 1024 * 1024;

/**
 * Longest wait for each kind of core work after the output, in milliseconds. It is shorter
 * than the 10 s of the core program, so that the hook ends within its timeout. A refresh that
 * runs longer can lose its rotated token, and the repository then needs a new enroll.
 */
const SETTLE_MS = 5_000;

/** Read standard input as UTF-8 text, or `undefined` when it is larger than the limit. */
async function readInput(): Promise<string | undefined> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of process.stdin) {
		size += (chunk as Buffer).byteLength;
		if (size > MAX_INPUT_BYTES) return undefined;
		chunks.push(chunk as Buffer);
	}
	return Buffer.concat(chunks).toString("utf8");
}

/** Run one hook event and return when the output is written and core work settled. */
async function run(): Promise<void> {
	try {
		const input = await readInput();
		if (input === undefined) return;
		const output = await handleHook(process.argv[2] ?? "", input, {
			runtime: await runtimeBuild,
			session: await sessionLookup,
			startedAt,
			enrollCommand: pluginEnrollCommand(
				fileURLToPath(new URL("./cli.js", import.meta.url)),
			),
			startRetry: (request, cwd) =>
				startRetryProcess(
					fileURLToPath(new URL("./retry.js", import.meta.url)),
					request,
					cwd,
				),
		});
		if (output !== undefined)
			await new Promise<void>((resolve) =>
				process.stdout.write(`${JSON.stringify(output)}\n`, () => resolve()),
			);
	} catch {
		// A hook never blocks the host: every failure ends with no output.
	}
	await settlePendingFlush(SETTLE_MS);
	await settlePendingRefresh(SETTLE_MS);
}

await run();
process.exit(0);
