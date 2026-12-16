/**
 * Hook entries of the Claude Code and Codex packages, as the host reads them. The harness fills
 * the `input` templates of the real `hooks/hooks.json`, with the rules of each host. So a wrong
 * template fails in the harness too, and not only in a real host.
 * @packageDocumentation
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HOST_PACKAGES } from "@worker-tooling/memory-measure/bundles";

/** Host whose hooks come from a `hooks/hooks.json` file. */
export type HookHost = "claude" | "codex";

/** Hook entry that starts a command. */
export interface CommandEntry {
	/** Entry kind. */
	type: "command";
	/** Shell command text. */
	command: string;
	/** Time limit in seconds. */
	timeout: number;
}

/** Hook entry that calls a tool of a running MCP server. */
export interface ServerEntry {
	/** Entry kind. */
	type: "mcp_tool";
	/** Server name. */
	server: string;
	/** Tool name. */
	tool: string;
	/** Tool arguments with `${field}` templates. */
	input: Record<string, string>;
	/** Time limit in seconds. */
	timeout: number;
}

/** One matcher group of an event. */
export interface HookGroup {
	/** Tool name pattern. Absent for an event without a tool. */
	matcher?: string;
	/** Entries, which the host runs in parallel. */
	hooks: Array<CommandEntry | ServerEntry>;
}

/** Read the hook groups of the `host` package, by event name. */
export function packageHooks(host: HookHost): Record<string, HookGroup[]> {
	const path = join(HOST_PACKAGES[host], "hooks", "hooks.json");
	return (
		JSON.parse(readFileSync(path, "utf8")) as {
			hooks: Record<string, HookGroup[]>;
		}
	).hooks;
}

/** One whole template value, such as `${tool_input.command}`. */
const TEMPLATE = /^\$\{([A-Za-z0-9_.]+)\}$/;

/** Value at the dotted `path` of `payload`, or `undefined`. */
function valueAt(payload: unknown, path: string): unknown {
	let value = payload;
	for (const name of path.split("."))
		value = (value as Record<string, unknown> | null | undefined)?.[name];
	return value;
}

/**
 * Fill the templates of `input` from the hook `payload` with the rules of `host` (probes with
 * Claude Code 2.1.348 and Codex 0.177.4, 2026-12-15):
 *
 * - Claude Code gives a text. An absent field is an empty text.
 * - Codex keeps the JSON type. An absent field stops the hook with no message, so the result is
 *   `undefined`.
 */
export function fillTemplates(
	host: HookHost,
	input: Readonly<Record<string, string>>,
	payload: unknown,
): Record<string, unknown> | undefined {
	const filled: Record<string, unknown> = {};
	for (const [name, text] of Object.entries(input)) {
		const path = TEMPLATE.exec(text)?.[1];
		const value = path === undefined ? text : valueAt(payload, path);
		if (host === "codex") {
			if (value === undefined) return undefined;
			filled[name] = value;
		} else
			filled[name] =
				value === undefined || value === null
					? ""
					: typeof value === "string"
						? value
						: JSON.stringify(value);
	}
	return filled;
}

/** What a host runs for one event payload: server tool calls, and hook bundle events. */
export interface EventCalls {
	/** Calls on the memory server. */
	calls: Array<{ tool: string; arguments: Record<string, unknown> }>;
	/** Event names that the command entries give to `hook.js`. */
	commands: string[];
}

/** Calls and commands of `event` in the `host` package for one `payload`. */
export function eventCalls(
	host: HookHost,
	event: string,
	payload: unknown,
): EventCalls {
	const result: EventCalls = { calls: [], commands: [] };
	for (const entry of (packageHooks(host)[event] ?? []).flatMap(
		(group) => group.hooks,
	)) {
		if (entry.type === "command") {
			const name = /hook\.js" (\w+)/.exec(entry.command)?.[1];
			if (name !== undefined) result.commands.push(name);
			continue;
		}
		const filled = fillTemplates(host, entry.input, payload);
		if (filled) result.calls.push({ tool: entry.tool, arguments: filled });
	}
	return result;
}
