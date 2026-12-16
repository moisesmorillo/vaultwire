/**
 * Test evidence of one Codex thread from its shell runs. The hooks and the MCP server share
 * it. The exit code comes from the rollout, with the limits of {@link readCommandExitCode}. A
 * run whose exit code is not in the rollout yet stays pending, at most
 * `MAX_PENDING_RUNS` per thread.
 * @packageDocumentation
 */
import { setTimeout as sleep } from "node:timers/promises";
import {
	type PendingRun,
	readPendingRuns,
	writePendingRuns,
} from "@memory-codex/pending-runs";
import { readCommandExitCode } from "@memory-codex/rollout";
import {
	classifyTestRun,
	type MemoryRuntime,
	observeTest,
	type SessionContext,
} from "@vaultwire/memory-core";

/** Wait before the one retry of an exit code read, in milliseconds. */
export const EXIT_CODE_RETRY_MS = 150;

/** Reader of the exit code of one shell command, as {@link readCommandExitCode}. */
export type ExitCodeReader = typeof readCommandExitCode;

/** Rollout access of one process. */
export interface TestRunOptions {
	/** Codex home, the root of the rollout files. The default is `$CODEX_HOME`, else `~/.codex`. */
	codexHome?: string;
	/** Wait before the exit code retry. The default is {@link EXIT_CODE_RETRY_MS}. */
	retryDelayMs?: number;
	/** Exit code reader. The default is {@link readCommandExitCode}. */
	readExitCode?: ExitCodeReader;
}

/**
 * Read the exit code of `run`, or `undefined` when the rollout has none. The rollout file has the
 * name of its thread, so a run of a subagent needs that thread and not the session.
 */
function exitCodeOf(
	run: PendingRun,
	context: SessionContext,
	options: TestRunOptions,
): Promise<number | undefined> {
	return (options.readExitCode ?? readCommandExitCode)({
		codexHome: options.codexHome,
		transcriptPath: run.transcript_path,
		sessionId: run.thread_id ?? context.hostSessionId,
		toolUseId: run.tool_use_id,
	});
}

/** Record the outcome of `run` with exit code `exitCode` through the core observer. */
async function record(
	runtime: MemoryRuntime,
	run: PendingRun,
	exitCode: number,
	context: SessionContext,
): Promise<void> {
	await observeTest(runtime, context, {
		command: run.command,
		outcome: exitCode === 0 ? "pass" : "fail",
	});
}

/**
 * Reader of the exit code of one shell run. The first call reads the rollout, with one retry
 * after the retry wait. Later calls give the same result, so two users of the code read the
 * rollout one time.
 */
export function exitCodeReader(
	run: PendingRun,
	context: SessionContext,
	options: TestRunOptions,
): () => Promise<number | undefined> {
	let reading: Promise<number | undefined> | undefined;
	/** Read the code, and read it again after the wait when it is absent. */
	const read = async () => {
		if (run.transcript_path === "") return undefined;
		const code = await exitCodeOf(run, context, options);
		if (code !== undefined) return code;
		await sleep(options.retryDelayMs ?? EXIT_CODE_RETRY_MS);
		return exitCodeOf(run, context, options);
	};
	return () => {
		reading ??= read();
		return reading;
	};
}

/**
 * Observe one shell run. The core classifier decides first, so a command that is no test
 * evidence reads no rollout here. A run without an exit code from `readCode` becomes pending. A
 * run without a rollout path records nothing.
 */
export async function observeRun(
	runtime: MemoryRuntime,
	run: PendingRun,
	context: SessionContext,
	readCode: () => Promise<number | undefined>,
): Promise<void> {
	if (run.transcript_path === "") return;
	if (classifyTestRun({ command: run.command, outcome: "pass" }) !== null)
		return;
	const exitCode = await readCode();
	if (exitCode !== undefined) {
		await record(runtime, run, exitCode, context);
		return;
	}
	const pending = await readPendingRuns(runtime, context.sessionKey);
	await writePendingRuns(runtime, context.sessionKey, [
		...pending.filter((entry) => entry.tool_use_id !== run.tool_use_id),
		run,
	]);
}

/**
 * Read the exit code of each pending run of the thread again, and record each one that the
 * rollout now has. With `keep`, the other runs stay pending. With `drop`, the other runs go,
 * and the observer gets nothing for them. Each read has the rollout limits, so the work is
 * bounded by `MAX_PENDING_RUNS` reads.
 */
export async function resolvePendingRuns(
	runtime: MemoryRuntime,
	context: SessionContext,
	options: TestRunOptions,
	unresolved: "keep" | "drop",
): Promise<void> {
	const pending = await readPendingRuns(runtime, context.sessionKey);
	if (pending.length === 0) return;
	const left: PendingRun[] = [];
	for (const run of pending) {
		const exitCode = await exitCodeOf(run, context, options);
		if (exitCode !== undefined) await record(runtime, run, exitCode, context);
		else left.push(run);
	}
	await writePendingRuns(
		runtime,
		context.sessionKey,
		unresolved === "keep" ? left : [],
	);
}
