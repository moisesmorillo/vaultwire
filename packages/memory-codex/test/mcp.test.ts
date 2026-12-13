import { PassThrough } from "node:stream";
import { handleHook } from "@memory-codex/hooks";
import { createMemoryMcpServer } from "@memory-codex/mcp";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import {
	MEMORY_PROPOSE_TOOL,
	MEMORY_RECALL_TOOL,
} from "@vaultwire/memory-core";
import {
	enrolledService,
	MEMORY_A,
	makeRepository,
	recallReply,
	testRuntime,
} from "@vaultwire/memory-core/testing";
import { afterEach, describe, expect, it } from "vitest";

/** Codex session ID of the fixture session. */
const SESSION_ID = "01a27070-89f7-7832-a0d6-6b45c63c89dd";

/** Codex session ID of a newer session in the same Codex process. */
const NEWER_SESSION = "01a27070-89f7-7832-a0d6-6b45c63c8fff";

/** Session key of the fixture Codex process. */
const KEY = "codex-4242";

/** Fixture runtime type. */
type Runtime = Awaited<ReturnType<typeof testRuntime>>;

/** Run one UserPromptSubmit hook that stores the state of `sessionId` under {@link KEY}. */
async function startSession(
	runtime: Runtime,
	cwd: string,
	sessionId: string = SESSION_ID,
) {
	await handleHook(
		"UserPromptSubmit",
		JSON.stringify({
			session_id: sessionId,
			turn_id: "01a27070-8f51-7021-993c-f5daccfde345",
			transcript_path: "/nowhere/rollout.jsonl",
			cwd,
			hook_event_name: "UserPromptSubmit",
			prompt: "add the hook wrapper",
		}),
		{
			runtime,
			session: { ok: true, key: KEY },
			startedAt: performance.now(),
			enrollCommand: "vaultwire-memory enroll",
			flushCommand: "vaultwire-memory flush",
		},
	);
}

/** One running server over a pipe pair, with a reader for its replies by JSON-RPC ID. */
interface Pipe {
	/** Send one JSON-RPC request and resolve with its reply. */
	call(method: string, params?: unknown): Promise<Record<string, unknown>>;
	/** Write one raw line, for malformed input. */
	sendRaw(line: string): void;
	/** Stop the server. */
	close(): Promise<void>;
}

/** Pipes that the current test opened. */
const open: Pipe[] = [];

afterEach(async () => {
	for (const pipe of open.splice(0)) await pipe.close();
});

/** Start the server with `runtime` and `key`, and initialize it as Codex 0.175.0 does. */
async function start(runtime: Runtime, key: string | undefined = KEY) {
	const input = new PassThrough();
	const output = new PassThrough();
	const waiters = new Map<number, (value: Record<string, unknown>) => void>();
	let buffer = "";
	output.on("data", (chunk: Buffer) => {
		buffer += chunk.toString("utf8");
		for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
			const message = JSON.parse(buffer.slice(0, end)) as Record<
				string,
				unknown
			>;
			buffer = buffer.slice(end + 1);
			if (typeof message.id === "number") waiters.get(message.id)?.(message);
		}
	});
	const server = createMemoryMcpServer({
		runtime,
		resolveSessionKey: async () => key,
	});
	await server.connect(new StdioServerTransport(input, output));
	let next = 1;
	const pipe: Pipe = {
		call: (method, params = {}) => {
			const id = next;
			next += 1;
			const reply = new Promise<Record<string, unknown>>((resolve) =>
				waiters.set(id, resolve),
			);
			input.write(
				`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
			);
			return reply;
		},
		sendRaw: (line) => input.write(`${line}\n`),
		close: () => server.close(),
	};
	open.push(pipe);
	await pipe.call("initialize", {
		protocolVersion: "2025-06-18",
		capabilities: {},
		clientInfo: {
			name: "codex-mcp-client",
			title: "Codex",
			version: "0.175.0",
		},
	});
	input.write(
		`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
	);
	return pipe;
}

/** Text of the first content block of a `tools/call` reply. */
function replyText(reply: Record<string, unknown>): string {
	const result = reply.result as { content: Array<{ text: string }> };
	return result.content[0]?.text ?? "";
}

/** Candidate that cites the user statement of the current turn. */
const CANDIDATE = {
	schema_version: 1,
	kind: "convention",
	condition: "When a Codex hook changes",
	learning: "Keep the hook output empty on every failure.",
	evidence: [
		{ type: "user_statement", observation: "The user asked for empty output." },
	],
	source: "packages/memory-codex/src/hooks.ts",
	recalled_ids: [],
};

describe("createMemoryMcpServer", () => {
	it("answers the Codex discover request and lists the two core tools", async () => {
		const pipe = await start(await testRuntime());
		expect((await pipe.call("server/discover")).jsonrpc).toBe("2.0");
		const tools = (
			(await pipe.call("tools/list")).result as {
				tools: Array<{ name: string; description: string }>;
			}
		).tools;
		expect(tools.map((tool) => tool.name).sort()).toEqual([
			"memory_propose",
			"memory_recall",
		]);
		expect(
			tools.find((tool) => tool.name === "memory_propose")?.description,
		).toBe(MEMORY_PROPOSE_TOOL.description);
		expect(
			tools.find((tool) => tool.name === "memory_recall")?.description,
		).toBe(MEMORY_RECALL_TOOL.description);
	});

	it("refuses with session_not_started before a hook stored the session", async () => {
		const runtime = await testRuntime();
		const pipe = await start(runtime);
		const reply = await pipe.call("tools/call", {
			name: "memory_propose",
			arguments: CANDIDATE,
		});
		expect(reply.result).toMatchObject({ isError: true });
		expect(JSON.parse(replyText(reply))).toEqual({
			status: "rejected",
			reason: "session_not_started",
		});
		const none = await start(runtime, undefined);
		const recall = await none.call("tools/call", {
			name: "memory_recall",
			arguments: { query: "parseRemote" },
		});
		expect(JSON.parse(replyText(recall))).toEqual({
			status: "refused",
			reason: "session_not_started",
		});
	});

	it("stages a candidate in the project directory that the hook recorded", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		await startSession(runtime, repository.path);
		const pipe = await start(runtime);
		const reply = await pipe.call("tools/call", {
			name: "memory_propose",
			arguments: CANDIDATE,
		});
		expect(JSON.parse(replyText(reply)).status).toBe("staged");
	});

	it("follows a newer session of the same Codex process", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () =>
				recallReply([
					{
						memory_id: MEMORY_A,
						condition: "When parseRemote fails",
						conclusion: "Check the insteadOf rule.",
					},
				]),
		});
		await startSession(runtime, repository.path);
		const pipe = await start(runtime);
		const other = await makeRepository();
		await startSession(runtime, other.path, NEWER_SESSION);
		const reply = await pipe.call("tools/call", {
			name: "memory_recall",
			arguments: { query: "parseRemote" },
		});
		expect(reply.result).toMatchObject({ isError: true });
		expect(replyText(reply)).not.toContain("Check the insteadOf rule.");
	});

	it("returns a recall reference block for a bound session", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () =>
				recallReply([
					{
						memory_id: MEMORY_A,
						condition: "When parseRemote fails",
						conclusion: "Check the insteadOf rule.",
					},
				]),
		});
		await startSession(runtime, repository.path);
		const pipe = await start(runtime);
		const reply = await pipe.call("tools/call", {
			name: "memory_recall",
			arguments: { query: "parseRemote" },
		});
		expect(replyText(reply)).toContain("Check the insteadOf rule.");
	});

	it("gives the core refusal for bad recall input and keeps serving after a malformed line", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		await startSession(runtime, repository.path);
		const pipe = await start(runtime);
		pipe.sendRaw("{not json");
		const reply = await pipe.call("tools/call", {
			name: "memory_recall",
			arguments: { query: 42 },
		});
		expect(JSON.parse(replyText(reply))).toEqual({
			status: "refused",
			reason: "invalid_input",
		});
	});
});
