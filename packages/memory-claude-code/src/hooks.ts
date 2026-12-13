/**
 * Claude Code hook handlers. Each handler maps one hook payload to one core call and to the
 * hook JSON output. A handler never blocks the host: it gives no `decision`, and every
 * failure gives no output.
 * @packageDocumentation
 */
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	bashRun,
	type HookEventName,
	type HookPayload,
	HookPayloadSchema,
} from "@memory-claude-code/payloads";
import {
	automaticRecall,
	flushStaged,
	type MemoryRuntime,
	observeTest,
	type SessionContext,
} from "@vaultwire/memory-core";

/** Notice when no Claude Code process is found above the hook process. */
export const NO_HOST_NOTICE =
	"Vaultwire memory is off: host session not found. The plugin found no Claude Code process above its hook, so it cannot share state with its memory tools.";

/** Host session IDs that can name a notice marker file. */
const MARKER_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

/** Hook JSON output that Claude Code reads from standard output on exit 0. */
export interface HookOutput {
	/** Warning text that Claude Code shows to the user. */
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
	/** Session key of the nearest Claude Code process. Absent means memory is off. */
	sessionKey: string | undefined;
	/** Process entry on the runtime's monotonic clock, the start of the recall deadline. */
	startedAt: number;
	/** Enroll command of this plugin, which the enroll notice names. */
	enrollCommand: string;
	/** Turn ID when the payload has no `prompt_id`. Defaults to a random UUID. */
	turnId?: () => string;
}

/** Hook events that this plugin handles. */
const HANDLED_EVENTS: ReadonlySet<string> = new Set<HookEventName>([
	"UserPromptSubmit",
	"Stop",
	"PostToolUse",
	"PostToolUseFailure",
]);

/** Parse `input` as JSON, or `undefined` for malformed text. */
function parseJson(input: string): unknown {
	try {
		return JSON.parse(input);
	} catch {
		return undefined;
	}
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
 * True the first time that it runs for `hostSessionId`. A `0600` marker file in
 * `<state>/claude-code/notices` records the notice, created with the exclusive flag, so two
 * hooks cannot both show it. An ID that cannot name a file, or a write failure, gives false.
 */
async function firstNotice(
	runtime: MemoryRuntime,
	hostSessionId: string,
): Promise<boolean> {
	if (!MARKER_ID_PATTERN.test(hostSessionId)) return false;
	const directory = join(runtime.directories.state, "claude-code", "notices");
	try {
		await mkdir(directory, { recursive: true, mode: 0o700 });
		await writeFile(join(directory, hostSessionId), "", {
			flag: "wx",
			mode: 0o600,
		});
		return true;
	} catch {
		return false;
	}
}

/**
 * Handle one hook event. `event` is the event name from the hook command line. The payload
 * `hook_event_name` must be the same, so a wrong hook entry does nothing. Returns the hook
 * output, or `undefined` for no output. It never throws: malformed input, an unknown event or a
 * core failure give `undefined`. Without a session key, `UserPromptSubmit` shows
 * {@link NO_HOST_NOTICE} once per host session, and other events do nothing.
 */
export async function handleHook(
	event: string,
	input: string,
	environment: HookEnvironment,
): Promise<HookOutput | undefined> {
	if (!HANDLED_EVENTS.has(event)) return undefined;
	const parsed = HookPayloadSchema.safeParse(parseJson(input));
	if (!parsed.success || parsed.data.hook_event_name !== event)
		return undefined;
	try {
		if (environment.sessionKey === undefined)
			return event === "UserPromptSubmit" &&
				(await firstNotice(environment.runtime, parsed.data.session_id))
				? noticeOutput(NO_HOST_NOTICE)
				: undefined;
		return await dispatch(
			parsed.data,
			{
				sessionKey: environment.sessionKey,
				hostSessionId: parsed.data.session_id,
				cwd: parsed.data.cwd,
			},
			environment,
		);
	} catch {
		return undefined;
	}
}

/** Run the core call of one parsed payload and build its output. */
async function dispatch(
	payload: HookPayload,
	context: SessionContext,
	environment: HookEnvironment,
): Promise<HookOutput | undefined> {
	const { runtime } = environment;
	switch (payload.hook_event_name) {
		case "UserPromptSubmit": {
			const outcome = await automaticRecall(runtime, {
				...context,
				turnId: payload.prompt_id ?? (environment.turnId ?? randomUUID)(),
				prompt: payload.prompt,
				startedAt: environment.startedAt,
				enrollCommand: environment.enrollCommand,
			});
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
			const report = await flushStaged(runtime, context);
			return report.message ? { systemMessage: report.message } : undefined;
		}
		case "PostToolUse":
		case "PostToolUseFailure": {
			const failure = payload.hook_event_name === "PostToolUseFailure";
			const run = bashRun(
				payload.tool_name,
				payload.tool_input,
				failure ? undefined : payload.tool_response,
				failure ? payload.is_interrupt : undefined,
			);
			if (run !== undefined)
				await observeTest(runtime, context, {
					...run,
					outcome: failure ? "fail" : "pass",
				});
			return undefined;
		}
	}
}
