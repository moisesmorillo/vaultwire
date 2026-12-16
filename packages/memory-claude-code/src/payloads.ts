/**
 * Claude Code hook input that this plugin reads. Claude Code owns these shapes (hooks page of
 * the Claude Code docs), so they are not Vaultwire protocol shapes. Each schema keeps unknown
 * fields, because a newer host can add fields at any time.
 * @packageDocumentation
 */
import { z } from "zod";

/** Fields that every hook event of Claude Code sends on standard input. */
const CommonPayloadSchema = z.looseObject({
	/** Host session ID. A `/clear` starts a new one in the same host process. */
	session_id: z.string(),
	/** Working directory of the host when it called the hook. */
	cwd: z.string(),
	/**
	 * Path of the session transcript, `<config>/projects/<folder>/<session_id>.jsonl`. A
	 * resume keeps the session ID and the path (probe, 2026-12-13).
	 */
	transcript_path: z.string().optional(),
	/**
	 * ID of the user prompt of this turn. The docs say that it is absent until the first user
	 * input.
	 */
	prompt_id: z.string().min(1).optional(),
});

/** `UserPromptSubmit`: the prompt text. */
export const UserPromptSubmitPayloadSchema = CommonPayloadSchema.extend({
	hook_event_name: z.literal("UserPromptSubmit"),
	prompt: z.string(),
});

/**
 * `SessionStart`: the start of a host session. `source` is `startup`, `resume`, `clear`,
 * `compact` or `fork`. `claude -p --resume <id> --fork-session` gives `fork` (probe,
 * 2026-12-13).
 */
export const SessionStartPayloadSchema = CommonPayloadSchema.extend({
	hook_event_name: z.literal("SessionStart"),
	source: z.string().optional(),
});

/** `Stop`: the end of one assistant turn. */
export const StopPayloadSchema = CommonPayloadSchema.extend({
	hook_event_name: z.literal("Stop"),
});

/** Bash tool input: the command text and the background flag. Other fields pass. */
const BashInputSchema = z.looseObject({
	command: z.string(),
	run_in_background: z.boolean().optional(),
});

/**
 * Bash tool response fields of an unfinished command: a background task ID, or an interrupt.
 * Probe on 2.1.346: a background call gives `backgroundTaskId` and `backgroundOutputPath`.
 * Other fields pass.
 */
const BashResponseSchema = z.looseObject({
	backgroundTaskId: z.string().optional(),
	interrupted: z.boolean().optional(),
});

/** `PostToolUse`: a tool call that ended without a failure. Bash exits with code 0. */
export const PostToolUsePayloadSchema = CommonPayloadSchema.extend({
	hook_event_name: z.literal("PostToolUse"),
	tool_name: z.string(),
	tool_input: z.unknown(),
	tool_response: z.unknown().optional(),
});

/**
 * `PostToolUseFailure`: a started tool call that failed. Bash fails with a non-zero exit code.
 * `is_interrupt` is true when the user stopped the call, which says nothing about the command.
 */
export const PostToolUseFailurePayloadSchema = CommonPayloadSchema.extend({
	hook_event_name: z.literal("PostToolUseFailure"),
	tool_name: z.string(),
	tool_input: z.unknown(),
	is_interrupt: z.boolean().optional(),
	/** `Exit code N`, then the command output (probe with 2.1.348, 2026-12-15). */
	error: z.string().optional(),
});

/** Every hook payload that the plugin handles, by `hook_event_name`. */
export const HookPayloadSchema = z.discriminatedUnion("hook_event_name", [
	SessionStartPayloadSchema,
	UserPromptSubmitPayloadSchema,
	StopPayloadSchema,
	PostToolUsePayloadSchema,
	PostToolUseFailurePayloadSchema,
]);

/** One parsed hook payload. */
export type HookPayload = z.infer<typeof HookPayloadSchema>;

/** Name of one hook event that the plugin handles. */
export type HookEventName = HookPayload["hook_event_name"];

/** Raw fields of one Bash call for the core test run classifier. */
export interface BashRun {
	/** Command text. */
	command: string;
	/** True for `run_in_background`, or a `backgroundTaskId` in the response. */
	background: boolean;
	/** True for `is_interrupt` of the failure event, or `interrupted` in the response. */
	interrupted: boolean;
}

/**
 * Raw fields of a Bash call, or `undefined` for another tool or a Bash input without a command.
 * The core decides with `classifyTestRun` whether the run is evidence.
 */
export function bashRun(
	toolName: string,
	toolInput: unknown,
	toolResponse: unknown,
	isInterrupt: boolean | undefined,
): BashRun | undefined {
	if (toolName !== "Bash") return undefined;
	const input = BashInputSchema.safeParse(toolInput);
	if (!input.success) return undefined;
	const response = BashResponseSchema.safeParse(toolResponse ?? {});
	const data = response.success ? response.data : {};
	return {
		command: input.data.command,
		background:
			input.data.run_in_background === true ||
			data.backgroundTaskId !== undefined,
		interrupted: isInterrupt === true || data.interrupted === true,
	};
}
