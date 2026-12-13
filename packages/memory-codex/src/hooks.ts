/**
 * Codex hook handlers. Each handler maps one hook input to one core call and to the hook JSON
 * output. A handler never blocks Codex: it gives no `decision`, and every failure gives no
 * output.
 * @packageDocumentation
 */
import { type CodexHookInput, parseHookInput } from "@memory-codex/hook-io";
import type { SessionKeyResult } from "@memory-codex/host-process";
import { writeProjectDirectory } from "@memory-codex/project-directory";
import { readCommandExitCode } from "@memory-codex/rollout-exit";
import {
	automaticRecall,
	flushStaged,
	type MemoryRuntime,
	observeTest,
	type SessionContext,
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
export interface HookEnvironment {
	/** Core runtime. */
	runtime: MemoryRuntime;
	/** Session key of this Codex process, or why it has none. Without a key, memory is off. */
	session: SessionKeyResult;
	/** Process entry on the runtime's monotonic clock, the start of the recall deadline. */
	startedAt: number;
	/** Core `enrollCommand` of this plugin, which the enroll notice names. */
	enrollCommand: string;
	/** Core `flushCommand` of this plugin, which the Stop report names for staged entries. */
	flushCommand: string;
	/** Codex home, the root of the rollout files. The default is `$CODEX_HOME`, else `~/.codex`. */
	codexHome?: string;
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
 * `hook_event_name` must be the same, so a wrong hook entry does nothing. It returns the hook
 * output, or `undefined` for no output. It never throws. Malformed input, an unknown event, a
 * missing session key or a core failure give `undefined`.
 */
export async function handleHook(
	event: string,
	input: string,
	environment: HookEnvironment,
): Promise<HookOutput | undefined> {
	const parsed = parseHookInput(input);
	if (parsed === undefined || parsed.event !== event) return undefined;
	const { session } = environment;
	if (!session.ok) return undefined;
	try {
		return await dispatch(
			parsed,
			{
				sessionKey: session.key,
				hostSessionId: parsed.sessionId,
				cwd: parsed.cwd,
			},
			environment,
		);
	} catch {
		return undefined;
	}
}

/** Run the core call of one parsed input and build its output. */
async function dispatch(
	input: CodexHookInput,
	context: SessionContext,
	environment: HookEnvironment,
): Promise<HookOutput | undefined> {
	const { runtime } = environment;
	switch (input.event) {
		case "UserPromptSubmit": {
			const outcome = await automaticRecall(runtime, {
				...context,
				turnId: input.turnId,
				prompt: input.prompt,
				startedAt: environment.startedAt,
				enrollCommand: environment.enrollCommand,
			});
			// The MCP server reads this record after the core wrote the session state.
			await writeProjectDirectory(
				runtime,
				context.sessionKey,
				context.hostSessionId,
				context.cwd,
			).catch(() => {});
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
		case "Stop": {
			if (input.stopHookActive) return undefined;
			const report = await flushStaged(runtime, context);
			if (report.message === undefined) return undefined;
			const staged = report.pending.uncertain + report.pending.deferred;
			return {
				systemMessage:
					staged > 0
						? `${report.message} Run \`${environment.flushCommand}\` to send the staged entries now.`
						: report.message,
			};
		}
		case "PostToolUse": {
			if (input.command === undefined) return undefined;
			const exitCode = await readCommandExitCode({
				codexHome: environment.codexHome,
				transcriptPath: input.transcriptPath,
				toolUseId: input.toolUseId,
			});
			if (exitCode === undefined) return undefined;
			await observeTest(runtime, context, {
				command: input.command,
				outcome: exitCode === 0 ? "pass" : "fail",
			});
			return undefined;
		}
	}
}
