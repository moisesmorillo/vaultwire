/**
 * Codex hook handlers. Each handler maps one hook input to core calls and to the hook JSON
 * output. A handler never blocks Codex: it gives no `decision`, and every failure gives no
 * output.
 *
 * Every thread of a Codex process has its own session key ({@link threadSessionKey}). So two
 * threads of one process never share a state, a staging store or pending runs.
 * @packageDocumentation
 */
import { setTimeout as sleep } from "node:timers/promises";
import { type CodexHookInput, parseHookInput } from "@memory-codex/hook-io";
import {
	type CodexProcess,
	threadSessionKey,
} from "@memory-codex/host-process";
import {
	type PendingRun,
	readPendingRuns,
	writePendingRuns,
} from "@memory-codex/pending-runs";
import {
	pruneProjectRecords,
	readProjectRecord,
	writeProjectRecord,
} from "@memory-codex/project-directory";
import { readCommandExitCode, rolloutInherits } from "@memory-codex/rollout";
import {
	automaticRecall,
	classifyTestRun,
	flushStaged,
	hostSessionOf,
	type MemoryRuntime,
	observeTest,
	type SessionContext,
} from "@vaultwire/memory-core";

/** Wait before the one retry of an exit code read, in milliseconds. */
export const EXIT_CODE_RETRY_MS = 150;

/** Hook JSON output that Codex reads from standard output on exit 0. */
export interface HookOutput {
	/** Text that Codex shows to the user. */
	systemMessage?: string;
	/** Context for the model, only for `UserPromptSubmit`. */
	hookSpecificOutput?: {
		hookEventName: "UserPromptSubmit";
		additionalContext: string;
	};
}

/** Reader of the exit code of one shell command, as {@link readCommandExitCode}. */
export type ExitCodeReader = typeof readCommandExitCode;

/** Side effects and host values of one hook process. */
export interface HookEnvironment {
	/** Core runtime. */
	runtime: MemoryRuntime;
	/** The Codex process above the hook. Without it, memory is off. */
	codex: CodexProcess | undefined;
	/** Process entry on the runtime's monotonic clock, the start of the recall deadline. */
	startedAt: number;
	/** Core `enrollCommand` of this plugin, which the enroll notice names. */
	enrollCommand: string;
	/** Core `flushCommand` of this plugin, which the Stop report names for staged entries. */
	flushCommand: string;
	/** Codex home, the root of the rollout files. The default is `$CODEX_HOME`, else `~/.codex`. */
	codexHome?: string;
	/** Wait before the exit code retry. The default is {@link EXIT_CODE_RETRY_MS}. */
	retryDelayMs?: number;
	/** Exit code reader. The default is {@link readCommandExitCode}. */
	readExitCode?: ExitCodeReader;
	/** Liveness check of a Codex PID for the record prune. The default is a signal 0 probe. */
	alive?: (pid: number) => boolean;
}

/** Context of one thread: its session key, its host session ID and its directory. */
interface ThreadContext extends SessionContext {
	/** Rollout file of the thread, when the hook input has one. */
	transcriptPath: string | undefined;
}

/** Output that shows `notice` to the user and gives it to the model as context. */
function noticeOutput(notice: string): HookOutput {
	return {
		systemMessage: notice,
		hookSpecificOutput: {
			hookEventName: "UserPromptSubmit",
			additionalContext: notice,
		},
	};
}

/**
 * Handle one hook event. `event` is the event name from the hook command line, and the input
 * `hook_event_name` must be the same. So a wrong hook entry does nothing. It returns the hook
 * output, or `undefined` for no output. It never throws. Malformed input, an unknown event, no
 * Codex process or a core failure give `undefined`.
 */
export async function handleHook(
	event: string,
	input: string,
	environment: HookEnvironment,
): Promise<HookOutput | undefined> {
	const parsed = parseHookInput(input);
	if (parsed === undefined || parsed.event !== event) return undefined;
	if (environment.codex === undefined) return undefined;
	try {
		return await dispatch(
			parsed,
			{
				sessionKey: threadSessionKey(environment.codex.pid, parsed.sessionId),
				hostSessionId: parsed.sessionId,
				cwd: parsed.cwd,
				transcriptPath: parsed.transcriptPath,
			},
			environment,
		);
	} catch {
		return undefined;
	}
}

/** Run the core calls of one parsed input and build its output. */
async function dispatch(
	input: CodexHookInput,
	context: ThreadContext,
	environment: HookEnvironment,
): Promise<HookOutput | undefined> {
	switch (input.event) {
		case "UserPromptSubmit":
			return promptSubmit(input.turnId, input.prompt, context, environment);
		case "Stop": {
			if (input.stopHookActive) return undefined;
			await resolvePending(context, environment, "drop");
			const report = await flushStaged(environment.runtime, context);
			if (report.message === undefined) return undefined;
			const staged = report.pending.uncertain + report.pending.deferred;
			return {
				systemMessage:
					staged > 0
						? `${report.message} Run \`${environment.flushCommand}\` to send the staged entries now.`
						: report.message,
			};
		}
		case "PostToolUse":
			await resolvePending(context, environment, "keep");
			if (input.command !== undefined)
				await observeRun(
					{
						tool_use_id: input.toolUseId,
						command: input.command,
						transcript_path: input.transcriptPath ?? "",
					},
					context,
					environment,
				);
			return undefined;
	}
}

/**
 * Automatic recall of one user turn, and the project record of the thread. A thread that this
 * process sees for the first time gets the inherited flag from its rollout, in parallel with the
 * recall, so the check costs no recall time.
 */
async function promptSubmit(
	turnId: string,
	prompt: string,
	context: ThreadContext,
	environment: HookEnvironment,
): Promise<HookOutput | undefined> {
	const { runtime } = environment;
	const known =
		(await hostSessionOf(runtime, context.sessionKey)) ===
		context.hostSessionId;
	const previous = known
		? await readProjectRecord(
				runtime,
				context.sessionKey,
				context.hostSessionId,
			)
		: undefined;
	const [outcome, inherited] = await Promise.all([
		automaticRecall(runtime, {
			...context,
			turnId,
			prompt,
			startedAt: environment.startedAt,
			enrollCommand: environment.enrollCommand,
		}),
		previous?.inherited ??
			(known
				? false
				: rolloutInherits({
						codexHome: environment.codexHome,
						transcriptPath: context.transcriptPath,
						sessionId: context.hostSessionId,
						turnId,
					})),
	]);
	await writeProjectRecord(runtime, context.sessionKey, {
		host_session_id: context.hostSessionId,
		cwd: context.cwd,
		inherited,
	}).catch(() => {});
	await pruneProjectRecords(runtime, environment.alive);
	if (outcome.notice) return noticeOutput(outcome.notice);
	return outcome.context
		? {
				hookSpecificOutput: {
					hookEventName: "UserPromptSubmit",
					additionalContext: outcome.context,
				},
			}
		: undefined;
}

/** Read the exit code of `run`, or `undefined` when the rollout has none. */
function exitCodeOf(
	run: PendingRun,
	context: ThreadContext,
	environment: HookEnvironment,
): Promise<number | undefined> {
	return (environment.readExitCode ?? readCommandExitCode)({
		codexHome: environment.codexHome,
		transcriptPath: run.transcript_path,
		sessionId: context.hostSessionId,
		toolUseId: run.tool_use_id,
	});
}

/** Record the outcome of `run` with exit code `exitCode` through the core observer. */
async function record(
	run: PendingRun,
	exitCode: number,
	context: ThreadContext,
	environment: HookEnvironment,
): Promise<void> {
	await observeTest(environment.runtime, context, {
		command: run.command,
		outcome: exitCode === 0 ? "pass" : "fail",
	});
}

/**
 * Observe one shell run. The core classifier decides first, so the hook reads the rollout only
 * for a test command whose exit status it can use. A missing exit code gets one retry after
 * the retry wait, and then the run becomes pending. A session without a rollout records
 * nothing.
 */
async function observeRun(
	run: PendingRun,
	context: ThreadContext,
	environment: HookEnvironment,
): Promise<void> {
	if (run.transcript_path === "") return;
	if (classifyTestRun({ command: run.command, outcome: "pass" }) !== null)
		return;
	let exitCode = await exitCodeOf(run, context, environment);
	if (exitCode === undefined) {
		await sleep(environment.retryDelayMs ?? EXIT_CODE_RETRY_MS);
		exitCode = await exitCodeOf(run, context, environment);
	}
	if (exitCode !== undefined) {
		await record(run, exitCode, context, environment);
		return;
	}
	const pending = await readPendingRuns(
		environment.runtime,
		context.sessionKey,
	);
	await writePendingRuns(environment.runtime, context.sessionKey, [
		...pending.filter((entry) => entry.tool_use_id !== run.tool_use_id),
		run,
	]);
}

/**
 * Read the exit code of each pending run of the thread again, and record each one that the
 * rollout now has. With `keep`, the other runs stay pending. With `drop`, the other runs go,
 * and nothing is recorded for them.
 */
async function resolvePending(
	context: ThreadContext,
	environment: HookEnvironment,
	unresolved: "keep" | "drop",
): Promise<void> {
	const pending = await readPendingRuns(
		environment.runtime,
		context.sessionKey,
	);
	if (pending.length === 0) return;
	const left: PendingRun[] = [];
	for (const run of pending) {
		const exitCode = await exitCodeOf(run, context, environment);
		if (exitCode !== undefined)
			await record(run, exitCode, context, environment);
		else left.push(run);
	}
	await writePendingRuns(
		environment.runtime,
		context.sessionKey,
		unresolved === "keep" ? left : [],
	);
}
