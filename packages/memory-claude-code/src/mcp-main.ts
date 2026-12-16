/**
 * Process entry of the plugin MCP server: `node dist/mcp.js`. Claude Code starts it with
 * `CLAUDE_PROJECT_DIR`, talks to it over standard input and output, and stops it with the
 * session. So this process can keep a connection open and refresh the token between two
 * prompts. It also takes the host events of the plugin hooks.
 * @packageDocumentation
 */
import "@memory-claude-code/stdout-guard";
import { fileURLToPath } from "node:url";
import { pluginEnrollCommand } from "@memory-claude-code/hooks";
import { createHostEvents } from "@memory-claude-code/host-events";
import { hostMarkedAt } from "@memory-claude-code/host-marker";
import {
	hookSessionKey,
	readProcessTable,
	serverSessionKey,
} from "@memory-claude-code/host-process";
import { createMemoryMcpServer } from "@memory-claude-code/mcp";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import {
	createTokenKeeper,
	exitWithHost,
	residentRuntime,
	serveHostEvents,
	sessionWrittenAt,
	startRetryProcess,
} from "@vaultwire/memory-core";

const { runtime, client, warm } = await residentRuntime();
const cwd = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const keeper = createTokenKeeper(runtime, () => client.close());

/** Session key that a hook proved with a marker or a state file. It never changes. */
let proved: string | undefined;

/** Session key of the nearest host process with a marker or a state file, or `undefined`. */
async function provedKey(): Promise<string | undefined> {
	if (proved !== undefined) return proved;
	const result = await serverSessionKey(
		process.pid,
		readProcessTable,
		async (key) => {
			const times = await Promise.all([
				sessionWrittenAt(runtime, key),
				hostMarkedAt(runtime, key),
			]);
			const known = times.filter((time) => time !== undefined);
			return known.length === 0 ? undefined : Math.max(...known);
		},
	);
	if (result.ok) proved = result.key;
	return proved;
}

const server = createMemoryMcpServer({
	runtime,
	resolveSessionKey: provedKey,
	cwd,
});
const transport = new StdioServerTransport();
await server.connect(transport);
serveHostEvents(
	transport,
	createHostEvents({
		runtime,
		keeper,
		resolveSessionKey: async () => {
			const key = await provedKey();
			if (key !== undefined) return key;
			// Without a marker, the name of the process is enough for one event. The event then
			// writes the state file that proves the key. The inherited `CLAUDE_PID` can be the
			// PID of an outer session, so it is not used.
			const nearest = await hookSessionKey(process.pid, {});
			return nearest.ok ? nearest.key : undefined;
		},
		enrollCommand: pluginEnrollCommand(
			fileURLToPath(new URL("./cli.js", import.meta.url)),
		),
		startRetry: (request, directory) =>
			startRetryProcess(
				fileURLToPath(new URL("./retry.js", import.meta.url)),
				request,
				directory,
			),
	}),
);
exitWithHost(() => {
	keeper.stop();
	client.close();
});
keeper.touch(cwd);
keeper.start();
void keeper.check();
void warm(cwd);
