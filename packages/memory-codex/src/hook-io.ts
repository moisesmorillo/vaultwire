/**
 * Codex hook input and output. Codex 0.175.0 sends one JSON object on standard input for each
 * hook event and reads one JSON object from standard output. The schemas hold only the fields
 * that the probe of 2026-12-13 recorded, and they accept extra fields, so a newer Codex that
 * adds fields does not stop memory.
 * @packageDocumentation
 */
import { z } from "zod";

/** Name of the Codex shell tool in `PostToolUse` input, as the probe recorded it. */
export const CODEX_SHELL_TOOL = "Bash";

/** Fields that every Codex hook event sends. */
const CommonSchema = z.object({
	session_id: z.string().min(1),
	turn_id: z.string().min(1),
	cwd: z.string().min(1),
	/** Thread of a subagent. Its `session_id` is the one of its parent. Absent for a user turn. */
	agent_id: z.string().min(1).optional(),
	/** Rollout file. Null or absent for an ephemeral session, which has no rollout. */
	transcript_path: z
		.string()
		.min(1)
		.nullish()
		.transform((path) => path ?? undefined),
});

/** `UserPromptSubmit` input: the prompt of the user turn. */
const PromptSubmitSchema = CommonSchema.extend({
	hook_event_name: z.literal("UserPromptSubmit"),
	prompt: z.string(),
});

/** `Stop` input. `stop_hook_active` is true when a Stop hook already continued this turn. */
const StopSchema = CommonSchema.extend({
	hook_event_name: z.literal("Stop"),
	stop_hook_active: z.boolean().default(false),
});

/**
 * `PostToolUse` input. Codex sends it for a command that passed and for a command that
 * failed. `tool_response` holds the output only, without the exit code, so this input alone
 * cannot give a test outcome.
 */
const PostToolUseSchema = CommonSchema.extend({
	hook_event_name: z.literal("PostToolUse"),
	tool_name: z.string(),
	tool_input: z.unknown(),
	tool_use_id: z.string().min(1),
	tool_response: z.unknown(),
});

/**
 * `SessionStart` input: a new, resumed, cleared, compacted or forked thread. It has no turn ID,
 * and its `transcript_path` can be null, so the schema does not read it (Codex hook docs).
 */
const SessionStartSchema = CommonSchema.pick({
	session_id: true,
	cwd: true,
}).extend({ hook_event_name: z.literal("SessionStart") });

/** One Codex hook input of an event that the memory package handles. */
const HookInputSchema = z.discriminatedUnion("hook_event_name", [
	SessionStartSchema,
	PromptSubmitSchema,
	StopSchema,
	PostToolUseSchema,
]);

/** Shell command text from a `tool_input` of the shell tool, or `undefined`. */
const ShellInputSchema = z.object({ command: z.string().min(1) });

/** Fields of a parsed hook input that every event has. */
interface SessionBase {
	/** Codex session ID: the thread ID of the user thread, also in an event of a subagent. */
	sessionId: string;
	/** Working directory of the Codex session. */
	cwd: string;
}

/** Fields of a parsed hook input of one turn. */
interface HookBase extends SessionBase {
	/** Codex turn ID. */
	turnId: string;
	/** Whether the input names a subagent. Only a command hook gets that field. */
	subagent: boolean;
	/** Codex rollout file of the session. `undefined` for an ephemeral session. */
	transcriptPath: string | undefined;
}

/** Parsed Codex hook input, one variant for each handled event. */
export type CodexHookInput =
	| (SessionBase & { event: "SessionStart" })
	| (HookBase & { event: "UserPromptSubmit"; prompt: string })
	| (HookBase & { event: "Stop"; stopHookActive: boolean })
	| (HookBase & {
			event: "PostToolUse";
			toolName: string;
			/** Command text for the shell tool. `undefined` for any other tool. */
			command: string | undefined;
			toolUseId: string;
			/** Text of the tool response. Empty when it holds no text. */
			output: string;
	  });

/** Deepest level of a tool response that {@link responseText} reads. */
const MAX_RESPONSE_DEPTH = 4;

/**
 * Text of one tool response. The shell tool gives a text (probe with 0.177.4). The hook docs
 * allow any JSON value, so this function joins each text in a list or an object too.
 */
function responseText(value: unknown, depth = 0): string {
	if (typeof value === "string") return value;
	if (typeof value !== "object" || value === null) return "";
	if (depth >= MAX_RESPONSE_DEPTH) return "";
	return Object.values(value)
		.map((item) => responseText(item, depth + 1))
		.filter((text) => text !== "")
		.join("\n");
}

/**
 * Parse the standard input of one hook process.
 *
 * @param raw - Standard input text.
 * @returns The parsed input, or `undefined` for malformed JSON or a missing field. It is also
 *   `undefined` for an event that the memory package does not handle. The caller then writes
 *   nothing.
 */
export function parseHookInput(raw: string): CodexHookInput | undefined {
	let json: unknown;
	try {
		json = JSON.parse(raw);
	} catch {
		return undefined;
	}
	const parsed = HookInputSchema.safeParse(json);
	if (!parsed.success) return undefined;
	const input = parsed.data;
	const session = { sessionId: input.session_id, cwd: input.cwd };
	if (input.hook_event_name === "SessionStart")
		return { event: "SessionStart", ...session };
	const base = {
		...session,
		turnId: input.turn_id,
		subagent: input.agent_id !== undefined,
		transcriptPath: input.transcript_path,
	};
	switch (input.hook_event_name) {
		case "UserPromptSubmit":
			return { event: "UserPromptSubmit", ...base, prompt: input.prompt };
		case "Stop":
			return {
				event: "Stop",
				...base,
				stopHookActive: input.stop_hook_active,
			};
		case "PostToolUse": {
			const shell =
				input.tool_name === CODEX_SHELL_TOOL
					? ShellInputSchema.safeParse(input.tool_input)
					: undefined;
			return {
				event: "PostToolUse",
				...base,
				toolName: input.tool_name,
				command: shell?.success ? shell.data.command : undefined,
				toolUseId: input.tool_use_id,
				output: responseText(input.tool_response),
			};
		}
	}
}
