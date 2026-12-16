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
import type { PendingRun } from "@memory-codex/pending-runs";
import {
	closeProjectRecord,
	listProcessRecords,
	processAlive,
	pruneDeadThreads,
	readProjectRecord,
	touchProjectRecord,
	writeProjectRecord,
} from "@memory-codex/project-directory";
import { type InheritCause, rolloutInheritance } from "@memory-codex/rollout";
import {
	exitCodeReader,
	observeRun,
	resolvePendingRuns,
	type TestRunOptions,
} from "@memory-codex/test-runs";
import {
	automaticRecall,
	checkResident,
	handOffStaged,
	hasStrandedEntries,
	hostSessionOf,
	type MemoryRuntime,
	noteSkippedTurn,
	openMissedTurn,
	PREPARE_BUDGET_MS,
	prepareSession,
	type RetryRequest,
	type SessionContext,
	takeSendReport,
	turnStarted,
	workRecall,
} from "@vaultwire/memory-core";

/** Hook JSON output that Codex reads from standard output on exit 0. */
export interface HookOutput {
	/** Text that Codex shows to the user. */
	systemMessage?: string;
	/** Context for the model. */
	hookSpecificOutput?: {
		hookEventName: "UserPromptSubmit" | "PostToolUse";
		additionalContext: string;
	};
}

/** Side effects and host values of one hook process. */
export interface HookEnvironment extends TestRunOptions {
	/** Core runtime. */
	runtime: MemoryRuntime;
	/** The Codex process above the hook. Without it, memory is off. */
	codex: CodexProcess | undefined;
	/**
	 * Thread of the event, when Codex names it. A command hook gets `agent_id` in its input, and
	 * the memory server gets this value from the metadata of the call.
	 */
	threadId?: string;
	/** Process entry on the runtime's monotonic clock, the start of the recall deadline. */
	startedAt: number;
	/** Core `enrollCommand` of this plugin, which the enroll notice names. */
	enrollCommand: string;
	/** Liveness check of a Codex PID. The default is a signal 0 probe. */
	alive?: (pid: number) => boolean;
	/** Start the detached retry process of this plugin in `cwd`. It returns at once. */
	startRetry: (request: RetryRequest, cwd: string) => void;
	/** Waits of the {@link PROMPT_CHECK} event. Tests set short ones. */
	checkLimits?: { firstMs?: number; nextMs?: number };
}

/**
 * Name of the check that runs as a command hook beside the prompt event of the memory server.
 * It reads the same `UserPromptSubmit` input.
 */
export const PROMPT_CHECK = "PromptCheck";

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

/** Add `lines` to the user text of `output`. The model does not get them. */
function withUserLines(
	output: HookOutput | undefined,
	...lines: Array<string | undefined>
): HookOutput | undefined {
	const text = [output?.systemMessage, ...lines]
		.filter((line) => line !== undefined)
		.join(" ");
	return text === "" ? output : { ...output, systemMessage: text };
}

/**
 * Handle one hook event. `event` is the event name from the hook command line, and the input
 * `hook_event_name` must be the same. So a wrong hook entry does nothing. It returns the hook
 * output, or `undefined` for no output. It never throws. Malformed input, an unknown event, no
 * Codex process or a core failure give `undefined`. {@link PROMPT_CHECK} takes a
 * `UserPromptSubmit` input and only checks the memory server.
 *
 * Codex sends the events of a subagent with the session ID of its parent. The parent waits in
 * an open turn, so the prompt of a subagent opens no turn and runs no automatic recall, and its
 * end closes nothing. The tools of the subagent work in the turn of the parent. A review thread
 * works in the same way. The server leaves a marker for each prompt that it skips, because the
 * command hook of a review has no field that names the thread.
 */
export async function handleHook(
	event: string,
	input: string,
	environment: HookEnvironment,
): Promise<HookOutput | undefined> {
	const check = event === PROMPT_CHECK;
	const parsed = parseHookInput(input);
	if (parsed?.event !== (check ? "UserPromptSubmit" : event)) return undefined;
	const { codex, threadId } = environment;
	if (parsed === undefined || codex === undefined) return undefined;
	const subagent =
		(threadId !== undefined && threadId !== parsed.sessionId) ||
		(parsed.event !== "SessionStart" && parsed.subagent);
	const context = {
		sessionKey: threadSessionKey(codex.pid, parsed.sessionId),
		hostSessionId: parsed.sessionId,
		cwd: parsed.cwd,
		transcriptPath:
			parsed.event === "SessionStart" ? undefined : parsed.transcriptPath,
	};
	try {
		// A new server starts for each subagent, and a slow start must give no line. A review thread
		// has no mark here, so the check finds the marker of its server.
		if (check && subagent) return undefined;
		if (check && parsed.event === "UserPromptSubmit")
			return withUserLines(
				undefined,
				await checkResident(
					environment.runtime,
					context,
					parsed.turnId,
					environment.checkLimits,
				),
			);
		if (subagent && parsed.event !== "PostToolUse") {
			const { runtime } = environment;
			if (parsed.event === "UserPromptSubmit")
				await noteSkippedTurn(runtime, context.hostSessionId, parsed.turnId);
			await touchProjectRecord(runtime, context.sessionKey);
			return undefined;
		}
		return await dispatch(parsed, context, codex, environment, subagent);
	} catch {
		return undefined;
	}
}

/**
 * Run the core calls of one parsed input and build its output. For a `subagent`, only the tool
 * events come here: they give test evidence to the session, and never open a turn.
 */
async function dispatch(
	input: CodexHookInput,
	context: ThreadContext,
	codex: CodexProcess,
	environment: HookEnvironment,
	subagent: boolean,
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
			await closeProjectRecord(
				runtime,
				context.sessionKey,
				context.hostSessionId,
			).catch(() => {});
			await handOffStaged(runtime, context.sessionKey, (request) =>
				environment.startRetry(request, context.cwd),
			);
			return undefined;
		}
		case "PostToolUse":
			if (!subagent)
				await openLostTurn(input.turnId, context, codex, environment);
			await resolvePendingRuns(runtime, context, environment, "keep");
			return input.command === undefined
				? undefined
				: shellRun(
						{
							tool_use_id: input.toolUseId,
							command: input.command,
							transcript_path: input.transcriptPath ?? "",
							...(subagent ? { thread_id: environment.threadId } : {}),
						},
						input.output,
						context,
						environment,
					);
	}
}

/**
 * Record one finished shell run as test evidence, and recall the memory of a new failure in its
 * `output`. The event does not say that a command failed. So the recall reads the exit code from
 * the rollout one time, and only for an output with a possible new failure term. A run without an
 * exit code gets no recall and does not wait, so a passed command never waits.
 */
async function shellRun(
	run: PendingRun,
	output: string,
	context: ThreadContext,
	environment: HookEnvironment,
): Promise<HookOutput | undefined> {
	const { runtime } = environment;
	const exitCode = exitCodeReader(run, context, environment);
	const [, outcome] = await Promise.all([
		observeRun(runtime, run, context, exitCode),
		workRecall(runtime, {
			sessionKey: context.sessionKey,
			hostSessionId: context.hostSessionId,
			cwd: context.cwd,
			command: run.command,
			output,
			startedAt: environment.startedAt,
			enrollCommand: environment.enrollCommand,
			failed: async () => ((await exitCode()) ?? 0) !== 0,
		}),
	]);
	return withUserLines(
		outcome.context
			? {
					hookSpecificOutput: {
						hookEventName: "PostToolUse",
						additionalContext: outcome.context,
					},
				}
			: undefined,
		outcome.warning,
	);
}

/**
 * Open the turn of a thread whose prompt event was lost, for example because the memory server
 * was not ready in time. It does nothing while another thread of `codex` has an open record,
 * because a second open record would make each tool call of the first thread ambiguous.
 */
async function openLostTurn(
	turnId: string,
	context: ThreadContext,
	codex: CodexProcess,
	environment: HookEnvironment,
): Promise<void> {
	const { runtime } = environment;
	if ((await turnStarted(runtime, context, turnId)) !== "no_turn") return;
	const records = await listProcessRecords(runtime, codex.pid);
	if (records.some((record) => record.open)) return;
	if (!(await openMissedTurn(runtime, context, turnId))) return;
	await writeProjectRecord(runtime, context.sessionKey, {
		host_session_id: context.hostSessionId,
		cwd: context.cwd,
		inherited: await inheritedCause(turnId, context, environment),
		open: true,
	});
}

/** Inherited cause of the thread from its rollout, or `null` for a new thread. */
async function inheritedCause(
	turnId: string,
	context: ThreadContext,
	environment: HookEnvironment,
): Promise<InheritCause | null> {
	const cause = await rolloutInheritance({
		codexHome: environment.codexHome,
		transcriptPath: context.transcriptPath,
		sessionId: context.hostSessionId,
		turnId,
	});
	return cause ?? null;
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
			: inheritedCause(turnId, context, environment),
		takeSendReport(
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
	if (outcome.notice) return withUserLines(noticeOutput(outcome.notice), line);
	const output: HookOutput | undefined = outcome.context
		? {
				hookSpecificOutput: {
					hookEventName: "UserPromptSubmit",
					additionalContext: outcome.context,
				},
			}
		: undefined;
	return withUserLines(output, outcome.warning, line);
}
