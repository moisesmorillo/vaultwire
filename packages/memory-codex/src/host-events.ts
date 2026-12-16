/**
 * Host events in the memory server. The plugin hooks call the hidden `host_event` tool of the
 * server that already runs, so an event costs no new process, and the server keeps its
 * connection and its token ready between two prompts.
 *
 * The arguments come from the templates of `hooks/hooks.json`. A template that is the whole
 * value keeps its JSON type in Codex, so the arguments have the shape of the hook input. Codex
 * drops a hook with no message when a template names a field that the event does not have. So
 * the file names only fields that each event always has (probe with 0.177.4, 2026-12-15).
 * @packageDocumentation
 */
import { performance } from "node:perf_hooks";
import {
	type HookEnvironment,
	type HookOutput,
	handleHook,
} from "@memory-codex/hooks";
import type { CodexProcess } from "@memory-codex/host-process";
import type { TokenKeeper } from "@vaultwire/memory-core";

/** Values of the event handler of one memory server. */
export interface HostEventOptions
	extends Pick<HookEnvironment, "runtime" | "enrollCommand" | "startRetry"> {
	/** The Codex process above the server, or nothing. */
	resolveCodex: () => Promise<CodexProcess | undefined>;
	/** Token keeper of the server. Each event counts as use of the session. */
	keeper: TokenKeeper;
}

/**
 * Create the handler of the `host_event` calls. It never throws, and it gives no output for an
 * unknown event or without a Codex process. The recall deadline starts when the event arrives.
 * The token check runs after the event, so it never delays a prompt.
 *
 * `threadId` is the thread that Codex names in the call metadata. The template cannot hold
 * `agent_id`, because a user turn does not have that field and Codex would drop its hook.
 */
export function createHostEvents(
	options: HostEventOptions,
): (input: unknown, threadId?: string) => Promise<HookOutput | undefined> {
	const { runtime, keeper, resolveCodex, ...values } = options;
	return async (input, threadId) => {
		const startedAt = (runtime.monotonic ?? (() => performance.now()))();
		if (typeof input !== "object" || input === null) return undefined;
		const { cwd, hook_event_name } = input as Record<string, unknown>;
		if (typeof cwd === "string") keeper.touch(cwd);
		try {
			return await handleHook(String(hook_event_name), JSON.stringify(input), {
				...values,
				runtime,
				startedAt,
				threadId,
				codex: await resolveCodex().catch(() => undefined),
			});
		} finally {
			void keeper.check();
		}
	};
}
