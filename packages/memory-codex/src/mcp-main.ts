/**
 * Process entry of the plugin MCP server: `node dist/mcp.js`. Codex starts it in the plugin
 * directory and talks to it over standard input and output.
 * @packageDocumentation
 */
import "@memory-codex/stdout-guard";
import { readProcessTable, serverSessionKey } from "@memory-codex/host-process";
import { createMemoryMcpServer } from "@memory-codex/mcp";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { defaultRuntime, sessionWrittenAt } from "@vaultwire/memory-core";

const runtime = await defaultRuntime();
const server = createMemoryMcpServer({
	runtime,
	resolveSessionKey: async () => {
		const result = await serverSessionKey(
			process.pid,
			readProcessTable,
			(key) => sessionWrittenAt(runtime, key),
		);
		return result.ok ? result.key : undefined;
	},
});
await server.connect(new StdioServerTransport());
