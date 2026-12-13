/**
 * Process entry of the plugin MCP server: `node dist/mcp.js`. Claude Code starts it with
 * `CLAUDE_PROJECT_DIR` and talks to it over standard input and output.
 * @packageDocumentation
 */
import "@memory-claude-code/stdout-guard";
import { hostSessionKey } from "@memory-claude-code/host-process";
import { createMemoryMcpServer } from "@memory-claude-code/mcp";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { defaultRuntime } from "@vaultwire/memory-core";

const server = createMemoryMcpServer({
	runtime: await defaultRuntime(),
	sessionKey: await hostSessionKey(),
	cwd: process.env.CLAUDE_PROJECT_DIR || process.cwd(),
});
await server.connect(new StdioServerTransport());
