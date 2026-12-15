/**
 * Codex hook handlers. Each handler maps one hook input to core calls and to the hook JSON
 * output. A handler never blocks Codex: it gives no `decision`, and every failure gives no
 * output.
 *
 * Every thread of a Codex process has its own session key ({@link threadSessionKey}). So two
 * threads of one process never share a state, a staging store or pending runs.
 * @packageDocumentation
 */
import { performance } from "node:perf_hooks";
import { type CodexHookInput, parseHookInput } from "@memory-codex/hook-io";
import {
	type CodexProcess,
	threadSessionKey,
} from "@memory-codex/host-process";
import {
	closeProjectRecord,
	processAlive,
	pruneDeadThreads,
	readProjectRecord,
	writeProjectRecord,
} from "@memory-codex/project-directory";
import { rolloutInheritance } from "@memory-codex/rollout";
import {
	observeRun,
	resolvePendingRuns,
	type TestRunOptions,
} from "@memory-codex/test-runs";
import {
	automaticRecall,
	flushStaged,
	hasStrandedEntries,
	hostSessionOf,
	leftStaged,
	type MemoryRuntime,
	PREPARE_BUDGET_MS,
	prepareSession,
	type RetryRequest,
	type SessionContext,
	takeRetryReport,
} from "@vaultwire/memory-core";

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

/** Side effects and host values of one hook process. */
export interface HookEnvironment extends TestRunOptions {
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
	/** Liveness check of a Codex PID. The default is a signal 0 probe. */
	alive?: (pid: number) => boolean;
	/** Start the detached retry process of this plugin in `cwd`. It returns at once. */
	startRetry: (request: RetryRequest, cwd: string) => void;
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

/** Add the retry report `line` to the user text of `output`. The model does not get it. */
function withRetryReport(
	output: HookOutput | undefined,
	line: string | undefined,
): HookOutput | undefined {
	if (line === undefined) return output;
	const text = output?.systemMessage;
	return {
		...output,
		systemMessage: text === undefined ? line : `${text} ${line}`,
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
				transcriptPath:
					parsed.event === "SessionStart" ? undefined : parsed.transcriptPath,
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
	const { runtime } = environment;
	switch (input.event) {
		case "SessionStart":
			await startSession(context, environment);
			return undefined;
		case "UserPromptSubmit":
			return promptSubmit(input.turnId, input.prompt, context, environment);
		case "Stop": {
			if (input.stopHookActive) return undefined;
			await resolvePendingRuns(runtime, context, environment, "drop");
			const report = await flushStaged(runtime, context);
			await closeProjectRecord(
				runtime,
				context.sessionKey,
				context.hostSessionId,
			).catch(() => {});
			if (leftStaged(report))
				environment.startRetry(
					{ kind: "session", sessionKey: context.sessionKey },
					context.cwd,
				);
			const line = await takeRetryReport(
				runtime,
				context.sessionKey,
				environment.alive ?? processAlive,
			);
			if (report.message === undefined) return withRetryReport(undefined, line);
			const staged = report.pending.uncertain + report.pending.deferred;
			return withRetryReport(
				{
					systemMessage:
						staged > 0
							? `${report.message} Run \`${environment.flushCommand} --all\` to send the staged entries now.`
							: report.message,
				},
				line,
			);
		}
		case "PostToolUse":
			await resolvePendingRuns(runtime, context, environment, "keep");
			if (input.command !== undefined)
				await observeRun(
					runtime,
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
 * Prepare the thread before its first prompt, within {@link PREPARE_BUDGET_MS} from the start of
 * the hook process. In an enrolled repository it then starts a retry for the staged entries of
 * stopped Codex processes. It writes no project record, so the first prompt still reads the
 * inherited cause from the rollout.
 */
async function startSession(
	context: ThreadContext,
	environment: HookEnvironment,
): Promise<void> {
	const { runtime, startedAt } = environment;
	const clock = runtime.monotonic ?? (() => performance.now());
	const prepared = await prepareSession(runtime, context, {
		budgetMs: startedAt + PREPARE_BUDGET_MS - clock(),
	});
	if (prepared !== "unbound") await retryStranded(context, environment);
}

/** Start a detached retry when a stopped Codex process left staged entries. */
async function retryStranded(
	context: ThreadContext,
	environment: HookEnvironment,
): Promise<void> {
	const found = await hasStrandedEntries(
		environment.runtime,
		context.sessionKey,
		environment.alive ?? processAlive,
	);
	if (found)
		environment.startRetry(
			{ kind: "stranded", sessionKey: context.sessionKey },
			context.cwd,
		);
}

/**
 * Automatic recall of one user turn, and the open project record of the thread. A thread
 * without a project record gets its inherited cause from its rollout, in parallel with the
 * recall, so the check costs no recall time. A session state alone proves no earlier prompt,
 * because `SessionStart` can write it. When no state exists, the `SessionStart` hook did not run,
 * for example without its hook trust. The prompt then starts the retry of stranded entries.
 */
async function promptSubmit(
	turnId: string,
	prompt: string,
	context: ThreadContext,
	environment: HookEnvironment,
): Promise<HookOutput | undefined> {
	const { runtime } = environment;
	const [stored, previous] = await Promise.all([
		hostSessionOf(runtime, context.sessionKey),
		readProjectRecord(runtime, context.sessionKey, context.hostSessionId),
	]);
	const [outcome, inherited, line] = await Promise.all([
		automaticRecall(runtime, {
			...context,
			turnId,
			prompt,
			startedAt: environment.startedAt,
			enrollCommand: environment.enrollCommand,
		}),
		previous !== undefined
			? previous.inherited
			: rolloutInheritance({
					codexHome: environment.codexHome,
					transcriptPath: context.transcriptPath,
					sessionId: context.hostSessionId,
					turnId,
				}).then((cause) => cause ?? null),
		takeRetryReport(
			runtime,
			context.sessionKey,
			environment.alive ?? processAlive,
		),
	]);
	await writeProjectRecord(runtime, context.sessionKey, {
		host_session_id: context.hostSessionId,
		cwd: context.cwd,
		inherited,
		open: true,
	}).catch(() => {});
	await pruneDeadThreads(runtime, environment.alive ?? processAlive);
	if (stored !== context.hostSessionId)
		await retryStranded(context, environment);
	if (outcome.notice)
		return withRetryReport(noticeOutput(outcome.notice), line);
	const output: HookOutput | undefined = outcome.context
		? {
				hookSpecificOutput: {
					hookEventName: "UserPromptSubmit",
					additionalContext: outcome.context,
				},
			}
		: undefined;
	return withRetryReport(output, line);
}
