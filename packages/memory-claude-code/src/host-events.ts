/**
 * Host events in the memory server. The plugin hooks call the hidden `host_event` tool of the
 * server that already runs, so an event costs no new process, and the server keeps its
 * connection and its token ready between two prompts.
 *
 * The arguments come from the templates of `hooks/hooks.json`. Claude Code puts an empty text in
 * the place of a field that the event does not have, and it gives a flag as a text.
 * @packageDocumentation
 */
import { performance } from "node:perf_hooks";
import {
	type HookEnvironment,
	type HookOutput,
	handleHook,
} from "@memory-claude-code/hooks";
import type { TokenKeeper } from "@vaultwire/memory-core";
import { z } from "zod";

/** One template value: an empty text stands for an absent field. */
const FieldSchema = z
	.string()
	.optional()
	.catch(undefined)
	.transform((value) => (value === "" ? undefined : value));

/** One template flag: the text or the value of a boolean, else absent. */
const FlagSchema = z
	.union([z.boolean(), z.enum(["true", "false"])])
	.optional()
	.catch(undefined)
	.transform((value) =>
		value === undefined ? undefined : value === true || value === "true",
	);

/** Arguments of the `host_event` tool, in the form of the hook templates. */
const HostEventArgumentsSchema = z.looseObject({
	hook_event_name: FieldSchema,
	session_id: FieldSchema,
	cwd: FieldSchema,
	transcript_path: FieldSchema,
	prompt_id: FieldSchema,
	/** The prompt text. An empty prompt is a prompt too, so it stays. */
	prompt: z.string().optional().catch(undefined),
	tool_name: FieldSchema,
	command: FieldSchema,
	run_in_background: FlagSchema,
	background_task_id: FieldSchema,
	interrupted: FlagSchema,
	is_interrupt: FlagSchema,
	error: FieldSchema,
});

/**
 * Build the hook payload that `handleHook` reads from the template arguments `input`, or
 * `undefined` for a value that is not an object. The payload schema then checks each event.
 */
export function hostEventPayload(
	input: unknown,
): Record<string, unknown> | undefined {
	const parsed = HostEventArgumentsSchema.safeParse(input);
	if (!parsed.success) return undefined;
	const {
		command,
		run_in_background,
		background_task_id,
		interrupted,
		...fields
	} = parsed.data;
	const payload = {
		...fields,
		tool_input: { command, run_in_background },
		tool_response: { backgroundTaskId: background_task_id, interrupted },
	};
	// The round trip removes each absent field.
	return JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
}

/** Values of the event handler of one memory server. */
export interface HostEventOptions
	extends Pick<
		HookEnvironment,
		"runtime" | "enrollCommand" | "startRetry" | "claudeConfigDir"
	> {
	/** Session key of the Claude Code process above the server, or nothing. */
	resolveSessionKey: () => Promise<string | undefined>;
	/** Token keeper of the server. Each event counts as use of the session. */
	keeper: TokenKeeper;
}

/**
 * Create the handler of the `host_event` calls. It never throws, and it gives no output for an
 * unknown event or without a session key. The recall deadline starts when the event arrives.
 * The token check runs after the event, so it never delays a prompt.
 */
export function createHostEvents(
	options: HostEventOptions,
): (input: unknown) => Promise<HookOutput | undefined> {
	const { runtime, keeper, resolveSessionKey, ...values } = options;
	return async (input) => {
		const startedAt = (runtime.monotonic ?? (() => performance.now()))();
		const payload = hostEventPayload(input);
		if (payload === undefined) return undefined;
		const key = await resolveSessionKey().catch(() => undefined);
		if (!key) return undefined;
		if (typeof payload.cwd === "string") keeper.touch(payload.cwd);
		try {
			return await handleHook(
				String(payload.hook_event_name),
				JSON.stringify(payload),
				{ ...values, runtime, startedAt, session: { ok: true, key } },
			);
		} finally {
			void keeper.check();
		}
	};
}
