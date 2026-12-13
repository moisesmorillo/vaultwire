/**
 * Process entry of the plugin MCP server: `node dist/mcp.js`. Codex starts it in the plugin
 * directory and talks to it over standard input and output.
 *
 * The server counts only thread records that a hook wrote after the server started. So a
 * record of an earlier Codex process with the same PID never counts.
 * @packageDocumentation
 */
import "@memory-codex/stdout-guard";
import {
	type CodexProcess,
	findCodexProcess,
} from "@memory-codex/host-process";
import { createMemoryMcpServer, resolveThreadKey } from "@memory-codex/mcp";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { defaultRuntime } from "@vaultwire/memory-core";

/** Server start in epoch milliseconds. */
const serverStartedAt = Date.now();

const runtime = await defaultRuntime();

/** Codex process above the server, kept after the first lookup that finds it. */
let codex: CodexProcess | undefined;

const server = createMemoryMcpServer({
	runtime,
	resolveSessionKey: async () => {
		codex ??= await findCodexProcess(process.pid).catch(() => undefined);
		return codex === undefined
			? { status: "none" }
			: resolveThreadKey(runtime, codex, serverStartedAt);
	},
});
await server.connect(new StdioServerTransport());
