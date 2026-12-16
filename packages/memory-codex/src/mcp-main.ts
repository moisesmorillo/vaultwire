/**
 * Process entry of the plugin MCP server: `node dist/mcp.js`. Codex starts it in the plugin
 * directory, talks to it over standard input and output, and stops it with the session. So this
 * process can keep a connection open and refresh the token between two prompts. It also takes
 * the host events of the plugin hooks.
 *
 * Codex does not give the server the directory of the session. So the server opens its
 * connection at the start only when all enrollments of this machine name one service. With none
 * or with more services, it opens the connection at the first event.
 *
 * The server counts only thread records that were written after the server started. So a
 * record of an earlier Codex process with the same PID never counts.
 * @packageDocumentation
 */
import "@memory-codex/stdout-guard";
import { fileURLToPath } from "node:url";
import { createHostEvents } from "@memory-codex/host-events";
import {
	type CodexProcess,
	findCodexProcess,
} from "@memory-codex/host-process";
import { createMemoryMcpServer, resolveThreadKey } from "@memory-codex/mcp";
import { programCommands } from "@memory-codex/program";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import {
	createTokenKeeper,
	exitWithHost,
	residentRuntime,
	serveHostEvents,
	startRetryProcess,
} from "@vaultwire/memory-core";

/** Server start in epoch milliseconds. */
const serverStartedAt = Date.now();

/** Codex process above the server, kept after the first lookup that finds it. */
let codex: CodexProcess | undefined;

/** Find the Codex process above the server one time, and keep it. */
async function resolveCodex(): Promise<CodexProcess | undefined> {
	codex ??= await findCodexProcess(process.pid).catch(() => undefined);
	return codex;
}

/** First lookup. It starts now, so the first prompt does not wait for it. */
const firstLookup = resolveCodex();
const { runtime, client, warmSingleOrigin } = await residentRuntime();
// The start does not wait for it. A first prompt takes the connection that opens here.
void warmSingleOrigin();
const keeper = createTokenKeeper(runtime, () => client.close());

const server = createMemoryMcpServer({
	runtime,
	resolveSessionKey: async () => {
		const found = (await firstLookup) ?? (await resolveCodex());
		return found === undefined
			? { status: "none" }
			: resolveThreadKey(runtime, found, serverStartedAt);
	},
});
const transport = new StdioServerTransport();
await server.connect(transport);
serveHostEvents(
	transport,
	createHostEvents({
		runtime,
		keeper,
		resolveCodex: async () => (await firstLookup) ?? (await resolveCodex()),
		enrollCommand: programCommands(
			fileURLToPath(new URL("./cli.js", import.meta.url)),
		).enroll,
		startRetry: (request, cwd) =>
			startRetryProcess(
				fileURLToPath(new URL("./retry.js", import.meta.url)),
				request,
				cwd,
			),
	}),
);
exitWithHost(() => {
	keeper.stop();
	client.close();
});
keeper.start();
