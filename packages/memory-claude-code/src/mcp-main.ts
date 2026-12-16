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
	createServerKeys,
	readProcessTable,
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

/** Session keys of this server. */
const keys = createServerKeys({
	pid: process.pid,
	read: readProcessTable,
	markedAt: (key) => hostMarkedAt(runtime, key),
	writtenAt: (key) => sessionWrittenAt(runtime, key),
});

const server = createMemoryMcpServer({
	runtime,
	resolveSessionKey: keys.proved,
	cwd,
});
const transport = new StdioServerTransport();
await server.connect(transport);
serveHostEvents(
	transport,
	createHostEvents({
		runtime,
		keeper,
		resolveSessionKey: keys.forEvent,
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
