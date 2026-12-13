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
	FLUSH_BUDGET_MS,
	flushStaged,
	hostSessionOf,
	type MemoryRuntime,
	type SessionContext,
	sessionWrittenAt,
	stagedSessionKeys,
} from "@vaultwire/memory-core";

/**
 * A staged key of a live Codex PID counts as stranded when its core state is older than this
 * many milliseconds: 24 hours. The PID then most likely names another process.
 */
export const STRANDED_EXPIRY_MS = 24 * 60 * 60_000;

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
	/**
	 * Run `work` after the hook output is written, before the process ends. Without it, the
	 * handler awaits the work before it returns.
	 */
	defer?: (work: () => Promise<void>) => void;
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
	const { runtime } = environment;
	switch (input.event) {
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
			if (report.message === undefined) return undefined;
			const staged = report.pending.uncertain + report.pending.deferred;
			return {
				systemMessage:
					staged > 0
						? `${report.message} Run \`${environment.flushCommand} --all\` to send the staged entries now.`
						: report.message,
			};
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
 * Automatic recall of one user turn, and the open project record of the thread. A thread that
 * this process sees for the first time gets its inherited cause from its rollout, in parallel
 * with the recall, so the check costs no recall time. At that first prompt, the hook also
 * sends the staged entries of stopped Codex processes, after the output.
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
		previous !== undefined
			? previous.inherited
			: known
				? null
				: rolloutInheritance({
						codexHome: environment.codexHome,
						transcriptPath: context.transcriptPath,
						sessionId: context.hostSessionId,
						turnId,
					}).then((cause) => cause ?? null),
	]);
	await writeProjectRecord(runtime, context.sessionKey, {
		host_session_id: context.hostSessionId,
		cwd: context.cwd,
		inherited,
		open: true,
	}).catch(() => {});
	const alive = environment.alive ?? processAlive;
	await pruneDeadThreads(runtime, alive);
	if (!known) {
		/** Flush of stopped Codex processes. It never rejects. */
		const work = () =>
			flushStrandedThreads(runtime, context, alive).catch(() => {});
		if (environment.defer) environment.defer(work);
		else await work();
	}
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

/** Codex PID in a thread session key, or `undefined` for a key of another form. */
function pidOfKey(sessionKey: string): number | undefined {
	const match = /^codex-(\d{1,10})-[0-9a-f]{16}$/.exec(sessionKey);
	return match ? Number(match[1]) : undefined;
}

/**
 * Send the staged entries of threads whose Codex process stopped, within the core flush
 * budget. A key is stranded when its PID is gone, or when its core state is older than
 * {@link STRANDED_EXPIRY_MS}. The current key never counts. The flush sends only entries of
 * the binding of `context.cwd`, so entries of other repositories wait for a thread there.
 */
async function flushStrandedThreads(
	runtime: MemoryRuntime,
	context: ThreadContext,
	alive: (pid: number) => boolean,
): Promise<void> {
	const deadline = performance.now() + FLUSH_BUDGET_MS;
	/** True when the flush budget is over. */
	const expired = () => performance.now() >= deadline;
	const keys = await stagedSessionKeys(runtime, { prefix: "codex-", expired });
	for (const key of keys) {
		if (expired()) return;
		const pid = pidOfKey(key);
		if (pid === undefined || key === context.sessionKey) continue;
		if (alive(pid)) {
			const writtenAt = await sessionWrittenAt(runtime, key);
			if (
				writtenAt === undefined ||
				runtime.now() - writtenAt < STRANDED_EXPIRY_MS
			)
				continue;
		}
		await flushStaged(
			runtime,
			{ sessionKey: key, hostSessionId: key, cwd: context.cwd },
			{
				budgetMs: Math.max(1, Math.floor(deadline - performance.now())),
				currentBindingOnly: true,
			},
		);
	}
}
