import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { handleHook } from "@memory-codex/hooks";
import { threadSessionKey } from "@memory-codex/host-process";
import { createMemoryMcpServer, resolveThreadKey } from "@memory-codex/mcp";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import {
	MEMORY_IMPORT_TOOL,
	MEMORY_PROPOSE_TOOL,
	MEMORY_RECALL_TOOL,
	MEMORY_SERVER_INSTRUCTIONS,
	type MemoryRuntime,
	stagedSessionKeys,
} from "@vaultwire/memory-core";
import {
	enrolledService,
	freezeMonotonic,
	MEMORY_A,
	recallReply,
	tempDir,
	testRuntime,
} from "@vaultwire/memory-core/testing";
import { afterEach, describe, expect, it } from "vitest";

/** Codex session ID of the first fixture thread. */
const SID_A = "01a27070-89f7-7832-a0d6-6b45c63c89dd";

/** Codex session ID of a second thread of the same Codex process. */
const SID_B = "01a27070-89f7-7832-a0d6-6b45c63cbbbb";

/** PID of the fixture Codex process. */
const CODEX_PID = 4242;

/** Codex home with a fresh rollout for each fixture thread, and a forked one for `forked`. */
async function codexHome(forked: string[] = []) {
	const home = await tempDir();
	const directory = join(home, "sessions", "2026", "12", "13");
	await mkdir(directory, { recursive: true });
	/** Rollout path of `sessionId`. */
	const transcript = (sessionId: string) =>
		join(directory, `rollout-2026-12-13T12-25-54-${sessionId}.jsonl`);
	for (const sessionId of [SID_A, SID_B])
		await writeFile(
			transcript(sessionId),
			`${JSON.stringify({
				type: "session_meta",
				payload: {
					id: sessionId,
					...(forked.includes(sessionId)
						? { forked_from_id: "01a270e7-9402-7812-85d1-99c1da3d94be" }
						: {}),
				},
			})}\n`,
		);
	return { home, transcript };
}

/** Run one UserPromptSubmit hook of `sessionId` in `cwd` under the fixture Codex process. */
async function startThread(
	runtime: MemoryRuntime,
	cwd: string,
	codex: Awaited<ReturnType<typeof codexHome>>,
	sessionId: string = SID_A,
) {
	await handleHook(
		"UserPromptSubmit",
		JSON.stringify({
			session_id: sessionId,
			turn_id: "01a27070-8f51-7021-993c-f5daccfde345",
			transcript_path: codex.transcript(sessionId),
			cwd,
			hook_event_name: "UserPromptSubmit",
			prompt: "add the hook wrapper",
		}),
		hookEnv(runtime, codex),
	);
}

/** Hook environment of the fixture Codex process. */
function hookEnv(
	runtime: MemoryRuntime,
	codex: Awaited<ReturnType<typeof codexHome>>,
) {
	return {
		runtime,
		codex: { pid: CODEX_PID },
		startedAt: freezeMonotonic(runtime),
		enrollCommand: "vaultwire-memory enroll",
		flushCommand: "vaultwire-memory flush",
		codexHome: codex.home,
		startRetry: () => {},
		alive: () => true,
	};
}

/** Run the Stop hook of `sessionId` in `cwd`, which ends the turn of the thread. */
async function stopThread(
	runtime: MemoryRuntime,
	cwd: string,
	codex: Awaited<ReturnType<typeof codexHome>>,
	sessionId: string,
) {
	await handleHook(
		"Stop",
		JSON.stringify({
			session_id: sessionId,
			turn_id: "01a27070-8f51-7021-993c-f5daccfde345",
			transcript_path: codex.transcript(sessionId),
			cwd,
			hook_event_name: "Stop",
			stop_hook_active: false,
		}),
		hookEnv(runtime, codex),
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

/**
 * Start the server for the fixture Codex process, as if it started at `startedAt`, and
 * initialize it as Codex 0.175.0 does.
 */
async function start(
	runtime: MemoryRuntime,
	startedAt = 0,
	codex?: Awaited<ReturnType<typeof codexHome>>,
) {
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
		resolveSessionKey: () =>
			resolveThreadKey(runtime, { pid: CODEX_PID }, startedAt),
		testRuns: { codexHome: codex?.home },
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

/** Parsed JSON of the first text block of a `tools/call` reply. */
function replyJson(reply: Record<string, unknown>): unknown {
	return JSON.parse(replyText(reply));
}

/** Candidate that cites the user statement of the current turn. */
const CANDIDATE = {
	schema_version: 1,
	kind: "convention",
	condition: "When a Codex hook changes",
	learning: "Keep the hook output empty on every failure.",
	evidence: [{ type: "user_statement", observation: "The owner said so." }],
	source: "packages/memory-codex/src/hooks.ts",
	recalled_ids: [],
};

/** Service with one recalled memory. */
function recallService() {
	return enrolledService({
		"POST /memory/v1/recall": () =>
			recallReply([
				{
					memory_id: MEMORY_A,
					condition: "When parseRemote fails",
					conclusion: "Check the insteadOf rule.",
				},
			]),
	});
}

describe("createMemoryMcpServer", () => {
	it("answers the Codex discover request and lists the two core tools", async () => {
		const pipe = await start(await testRuntime());
		expect((await pipe.call("server/discover")).jsonrpc).toBe("2.0");
		expect(
			await pipe.call("initialize", {
				protocolVersion: "2025-06-18",
				capabilities: {},
				clientInfo: { name: "test", version: "0" },
			}),
		).toMatchObject({ result: { instructions: MEMORY_SERVER_INSTRUCTIONS } });
		const tools = (
			(await pipe.call("tools/list")).result as {
				tools: Array<{
					name: string;
					description: string;
					annotations?: { readOnlyHint?: boolean };
				}>;
			}
		).tools;
		expect(tools.find((tool) => tool.name === "memory_import")).toMatchObject({
			name: "memory_import",
			inputSchema: MEMORY_IMPORT_TOOL.inputSchema,
			description: MEMORY_IMPORT_TOOL.description,
		});
		const propose = tools.find((tool) => tool.name === "memory_propose");
		const recall = tools.find((tool) => tool.name === "memory_recall");
		expect(propose?.description).toBe(MEMORY_PROPOSE_TOOL.description);
		expect(recall?.description).toBe(MEMORY_RECALL_TOOL.description);
		expect(recall?.annotations?.readOnlyHint).toBe(true);
		expect(propose?.annotations?.readOnlyHint).not.toBe(true);
	});

	it("refuses with session_not_started before a hook stored a thread", async () => {
		const pipe = await start(await testRuntime());
		const reply = await pipe.call("tools/call", {
			name: "memory_propose",
			arguments: CANDIDATE,
		});
		expect(reply.result).toMatchObject({ isError: true });
		expect(replyJson(reply)).toEqual({
			status: "rejected",
			reason: "session_not_started",
		});
	});

	it("stages a candidate in the project directory that the hook recorded", async () => {
		const { runtime, repository } = await recallService();
		const codex = await codexHome();
		await startThread(runtime, repository.path, codex);
		const pipe = await start(runtime);
		const reply = await pipe.call("tools/call", {
			name: "memory_propose",
			arguments: CANDIDATE,
		});
		expect((replyJson(reply) as { status: string }).status).toBe("staged");
	});

	it("refuses with session_ambiguous when two threads of the process wrote since the start", async () => {
		const { runtime, repository } = await recallService();
		const codex = await codexHome();
		await startThread(runtime, repository.path, codex, SID_A);
		await startThread(runtime, repository.path, codex, SID_B);
		const pipe = await start(runtime);
		for (const name of ["memory_propose", "memory_recall"]) {
			const reply = await pipe.call("tools/call", {
				name,
				arguments: name === "memory_propose" ? CANDIDATE : { query: "x" },
			});
			expect((replyJson(reply) as { reason: string }).reason).toBe(
				"session_ambiguous",
			);
			expect(replyText(reply)).not.toContain("Check the insteadOf rule.");
		}
	});

	it("resolves the new thread after /new in one process", async () => {
		const { runtime, repository } = await recallService();
		const codex = await codexHome();
		await startThread(runtime, repository.path, codex, SID_A);
		await stopThread(runtime, repository.path, codex, SID_A);
		await startThread(runtime, repository.path, codex, SID_B);
		const pipe = await start(runtime);
		const reply = await pipe.call("tools/call", {
			name: "memory_propose",
			arguments: CANDIDATE,
		});
		expect((replyJson(reply) as { status: string }).status).toBe("staged");
		expect(await stagedSessionKeys(runtime)).toEqual([
			threadSessionKey(CODEX_PID, SID_B),
		]);
	});

	it("refuses during a subagent turn and resolves the parent after the subagent stops", async () => {
		const { runtime, repository } = await recallService();
		const codex = await codexHome();
		await startThread(runtime, repository.path, codex, SID_A);
		await startThread(runtime, repository.path, codex, SID_B);
		const pipe = await start(runtime);
		const during = await pipe.call("tools/call", {
			name: "memory_propose",
			arguments: CANDIDATE,
		});
		expect((replyJson(during) as { reason: string }).reason).toBe(
			"session_ambiguous",
		);
		await stopThread(runtime, repository.path, codex, SID_B);
		const after = await pipe.call("tools/call", {
			name: "memory_propose",
			arguments: CANDIDATE,
		});
		expect((replyJson(after) as { status: string }).status).toBe("staged");
		expect(await stagedSessionKeys(runtime)).toEqual([
			threadSessionKey(CODEX_PID, SID_A),
		]);
	});

	it("after a server restart, never gives an idle thread the turn of another", async () => {
		const { runtime, repository } = await recallService();
		const codex = await codexHome();
		await startThread(runtime, repository.path, codex, SID_A);
		await stopThread(runtime, repository.path, codex, SID_A);
		const pipe = await start(runtime, Date.now());
		const idle = await pipe.call("tools/call", {
			name: "memory_propose",
			arguments: CANDIDATE,
		});
		expect((replyJson(idle) as { reason: string }).reason).toBe(
			"session_not_started",
		);
		await startThread(runtime, repository.path, codex, SID_B);
		const reply = await pipe.call("tools/call", {
			name: "memory_propose",
			arguments: CANDIDATE,
		});
		expect((replyJson(reply) as { status: string }).status).toBe("staged");
		expect(await stagedSessionKeys(runtime)).toEqual([
			threadSessionKey(CODEX_PID, SID_B),
		]);
	});

	it("reads a pending test run again before memory_propose, so the long run is attested", async () => {
		const { runtime, repository } = await recallService();
		const codex = await codexHome();
		await startThread(runtime, repository.path, codex, SID_A);
		await handleHook(
			"PostToolUse",
			JSON.stringify({
				session_id: SID_A,
				turn_id: "01a27070-8f51-7021-993c-f5daccfde345",
				transcript_path: codex.transcript(SID_A),
				cwd: repository.path,
				hook_event_name: "PostToolUse",
				tool_name: "Bash",
				tool_input: { command: "bun run test" },
				tool_response: "",
				tool_use_id: "exec-long",
			}),
			hookEnv(runtime, codex),
		);
		await appendFile(
			codex.transcript(SID_A),
			`${JSON.stringify({
				type: "event_msg",
				payload: {
					type: "item_completed",
					item: { type: "CommandExecution", id: "exec-long", exit_code: 0 },
				},
			})}\n`,
		);
		const pipe = await start(runtime, 0, codex);
		const reply = await pipe.call("tools/call", {
			name: "memory_propose",
			arguments: {
				...CANDIDATE,
				evidence: [
					{
						type: "test",
						command: "bun run test",
						outcome: "pass",
						observation: "The tests passed.",
					},
				],
			},
		});
		expect((replyJson(reply) as { status: string }).status).toBe("staged");
	});

	it("ignores a thread that wrote its record before the server started", async () => {
		const { runtime, repository } = await recallService();
		const codex = await codexHome();
		await startThread(runtime, repository.path, codex, SID_B);
		const pipe = await start(runtime, Date.now() + 5_000);
		const reply = await pipe.call("tools/call", {
			name: "memory_recall",
			arguments: { query: "parseRemote" },
		});
		expect((replyJson(reply) as { reason: string }).reason).toBe(
			"session_not_started",
		);
	});

	it("refuses memory_propose with session_inherited in a forked thread, and still recalls", async () => {
		const { runtime, repository } = await recallService();
		const codex = await codexHome([SID_A]);
		await startThread(runtime, repository.path, codex);
		const pipe = await start(runtime);
		const propose = await pipe.call("tools/call", {
			name: "memory_propose",
			arguments: CANDIDATE,
		});
		expect(replyJson(propose)).toEqual({
			status: "rejected",
			reason: "session_inherited",
			cause: "forked",
			message: expect.stringContaining("This thread is a fork."),
		});
		const recall = await pipe.call("tools/call", {
			name: "memory_recall",
			arguments: { query: "parseRemote" },
		});
		expect(replyText(recall)).toContain("Check the insteadOf rule.");
	});

	it("gives the core refusal for bad recall input and keeps serving after a malformed line", async () => {
		const { runtime, repository } = await recallService();
		const codex = await codexHome();
		await startThread(runtime, repository.path, codex);
		const pipe = await start(runtime);
		pipe.sendRaw("{not json");
		const reply = await pipe.call("tools/call", {
			name: "memory_recall",
			arguments: { query: 42 },
		});
		expect(replyJson(reply)).toEqual({
			status: "refused",
			reason: "invalid_input",
		});
	});
});
