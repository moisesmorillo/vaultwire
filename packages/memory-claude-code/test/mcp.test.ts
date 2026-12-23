import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { handleHook } from "@memory-claude-code/hooks";
import { writeInheritedRecord } from "@memory-claude-code/inherited";
import { createMemoryMcpServer } from "@memory-claude-code/mcp";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import {
	hostSessionOf,
	MEMORY_IMPORT_TOOL,
	MEMORY_PROPOSE_TOOL,
	MEMORY_RECALL_TOOL,
	MEMORY_SERVER_INSTRUCTIONS,
} from "@vaultwire/memory-core";
import {
	enrolledService,
	freezeMonotonic,
	MEMORY_A,
	makeRepository,
	recallReply,
	testRuntime,
} from "@vaultwire/memory-core/testing";
import { afterEach, describe, expect, it } from "vitest";

/** Host session ID of the fixture Claude Code session. */
const SESSION_ID = "0193b2c4-0000-7000-8000-000000000002";

/** Host session ID of a newer session in the same Claude Code process. */
const NEWER_SESSION = "0193b2c4-0000-7000-8000-0000000000ff";

/**
 * Gate in the host session lookup of the server: `hold` makes the next lookup wait after it
 * read the ID, until `release`. `reached` resolves when that lookup waits.
 */
const hostSessionGate = (() => {
	let waiting: Promise<void> | undefined;
	/** Opens the gate for the held lookup. */
	let open: () => void = () => {};
	/** Signals that a held lookup reached the gate. */
	let arrived: () => void = () => {};
	const gate = {
		/** Resolves when a held lookup waits at the gate. */
		reached: Promise.resolve(),
		/** Hold the next lookup at the gate. */
		async hold() {
			gate.reached = new Promise<void>((resolve) => {
				arrived = resolve;
			});
			waiting = new Promise<void>((resolve) => {
				open = resolve;
			});
		},
		/** Let the held lookup go on. */
		release() {
			open();
			waiting = undefined;
		},
		/** Server side of the gate: wait while a lookup is held, else go on at once. */
		async pass() {
			if (waiting === undefined) return;
			arrived();
			await waiting;
		},
	};
	return gate;
})();

/**
 * Claude Code config directory with a project folder, and the transcript path of `sessionId`
 * in it. The transcript file holds `lines`. With `null`, the file does not exist, as at the
 * first prompt of a new process or a fork (probe, 2026-12-13).
 */
async function transcriptOf(sessionId: string, lines: unknown[] | null = []) {
	const configDir = await mkdtemp(join(tmpdir(), "vw-claude-config-"));
	const project = join(configDir, "projects", "-repo");
	await mkdir(project, { recursive: true });
	const path = join(project, `${sessionId}.jsonl`);
	if (lines !== null)
		await writeFile(
			path,
			lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
		);
	return { configDir, path };
}

/**
 * Run one UserPromptSubmit hook that stores the state of `sessionId` under `sessionKey`. The
 * hook reads `transcript`, by default an empty transcript file.
 */
async function startSession(
	runtime: Awaited<ReturnType<typeof testRuntime>>,
	cwd: string,
	sessionKey: string,
	sessionId: string = SESSION_ID,
	transcript?: { configDir: string; path: string },
) {
	const { configDir, path } = transcript ?? (await transcriptOf(sessionId));
	transcriptConfig = configDir;
	await handleHook(
		"UserPromptSubmit",
		JSON.stringify({
			session_id: sessionId,
			transcript_path: path,
			cwd,
			hook_event_name: "UserPromptSubmit",
			prompt: "add the hook wrapper",
			prompt_id: "prompt-1",
		}),
		{
			runtime,
			session: { ok: true, key: sessionKey },
			startedAt: freezeMonotonic(runtime),
			enrollCommand: "vaultwire-memory enroll",
			startRetry: () => {},
			claudeConfigDir: configDir,
		},
	);
}

/** Valid candidate that names `recalled` in `recalled_ids`. */
function candidate(recalled: string[]) {
	return {
		schema_version: 1,
		kind: "convention",
		condition: "When the MCP server needs the session",
		learning: "Read the host session ID that the hooks stored.",
		evidence: [
			{ type: "user_statement", observation: "The owner approved it." },
		],
		source: "packages/memory-claude-code/src/mcp.ts",
		recalled_ids: recalled,
	};
}

/** Config directory of the last transcript that {@link startSession} gave to the hook. */
let transcriptConfig: string | undefined;

/** Close functions of the servers that each test started. */
const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
	for (const close of closers.splice(0)) await close();
});

/**
 * Start the memory MCP server on in-memory streams and return a JSON-RPC client that sends one
 * request and waits for the response with the same ID.
 */
async function connect(
	options: Omit<
		Parameters<typeof createMemoryMcpServer>[0],
		"resolveSessionKey"
	> & {
		sessionKey?: string;
		resolveSessionKey?: () => Promise<string | undefined>;
	},
	onInitialize: (result: Record<string, unknown>) => void = () => {},
) {
	const input = new PassThrough();
	const output = new PassThrough();
	const { sessionKey, ...rest } = options;
	const server = createMemoryMcpServer({
		resolveSessionKey: async () => sessionKey,
		claudeConfigDir: transcriptConfig,
		...rest,
		afterHostSession: () => hostSessionGate.pass(),
	});
	await server.connect(new StdioServerTransport(input, output));
	closers.push(() => server.close());
	const waiting = new Map<number, (message: unknown) => void>();
	let buffer = "";
	output.on("data", (chunk: Buffer) => {
		buffer += chunk.toString("utf8");
		let index = buffer.indexOf("\n");
		while (index >= 0) {
			const line = buffer.slice(0, index);
			buffer = buffer.slice(index + 1);
			const message = JSON.parse(line) as { id?: number };
			if (typeof message.id === "number") waiting.get(message.id)?.(message);
			index = buffer.indexOf("\n");
		}
	});
	let next = 0;
	/** Send one request and resolve with its `result`. */
	const request = (method: string, params: unknown) =>
		new Promise<Record<string, unknown>>((resolve, reject) => {
			next += 1;
			waiting.set(next, (message) => {
				const reply = message as {
					result?: Record<string, unknown>;
					error?: unknown;
				};
				if (reply.result) resolve(reply.result);
				else reject(new Error(JSON.stringify(reply.error)));
			});
			input.write(
				`${JSON.stringify({ jsonrpc: "2.0", id: next, method, params })}\n`,
			);
		});
	onInitialize(
		await request("initialize", {
			protocolVersion: "2025-06-18",
			capabilities: {},
			clientInfo: { name: "test", version: "0" },
		}),
	);
	input.write(
		`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
	);
	return request;
}

/** Text and error flag of one `tools/call` result. */
function toolText(result: Record<string, unknown>) {
	const content = result.content as Array<{ type: string; text: string }>;
	return { text: content[0]?.text ?? "", isError: result.isError === true };
}

describe("memory MCP server", () => {
	it("lists all three tools with the core definitions", async () => {
		const runtime = await testRuntime();
		const request = await connect({
			runtime,
			sessionKey: "claude-1",
			cwd: "/",
		});
		const { tools } = (await request("tools/list", {})) as {
			tools: Array<{ name: string; description: string }>;
		};
		expect(tools.find((tool) => tool.name === "memory_import")).toMatchObject(
			MEMORY_IMPORT_TOOL,
		);
		expect(tools.map((tool) => tool.name).sort()).toEqual([
			"memory_import",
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

	it("always loads only proposal and recall, and gives the instructions", async () => {
		const runtime = await testRuntime();
		let instructions: unknown;
		const request = await connect(
			{ runtime, sessionKey: "claude-1", cwd: "/" },
			(result) => {
				instructions = result.instructions;
			},
		);
		const { tools } = (await request("tools/list", {})) as {
			tools: Array<{ _meta?: Record<string, unknown> }>;
		};
		expect(tools.map((tool) => tool._meta)).toEqual([
			{ "anthropic/alwaysLoad": true },
			{ "anthropic/alwaysLoad": true },
			undefined,
		]);
		expect(instructions).toBe(MEMORY_SERVER_INSTRUCTIONS);
	});

	it("refuses both tools with session_not_started before any hook stored the session, and without a key", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		for (const sessionKey of ["claude-1", undefined]) {
			const request = await connect({ runtime, sessionKey, cwd: path });
			for (const [name, args] of [
				["memory_recall", { query: "parseRemote" }],
				["memory_propose", { schema_version: 1 }],
			] as const) {
				const result = toolText(
					await request("tools/call", { name, arguments: args }),
				);
				expect(result.isError).toBe(true);
				expect(JSON.parse(result.text)).toMatchObject({
					reason: "session_not_started",
				});
			}
		}
	});

	it("resolves the session key again on each call, because a first key can be a guess", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		await startSession(runtime, path, "claude-9");
		const answers = [undefined, "claude-9"];
		let calls = 0;
		const request = await connect({
			runtime,
			cwd: path,
			resolveSessionKey: async () => answers[Math.min(calls++, 1)],
		});
		/** Call memory_recall once and return the parsed result text. */
		const call = async () =>
			JSON.parse(
				toolText(
					await request("tools/call", {
						name: "memory_recall",
						arguments: { query: "parseRemote" },
					}),
				).text,
			) as { reason: string };
		expect((await call()).reason).toBe("session_not_started");
		expect((await call()).reason).toBe("memory_unavailable");
		expect((await call()).reason).toBe("memory_unavailable");
		expect(calls).toBe(3);
	});

	it("refuses memory_propose with memory_unavailable in a repository without enrollment", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		await startSession(runtime, path, "claude-3");
		const request = await connect({
			runtime,
			sessionKey: "claude-3",
			cwd: path,
		});
		const result = toolText(
			await request("tools/call", {
				name: "memory_propose",
				arguments: candidate([]),
			}),
		);
		expect(result.isError).toBe(true);
		expect(JSON.parse(result.text)).toEqual({
			status: "rejected",
			reason: "memory_unavailable",
		});
	});

	it("returns the core rejection JSON for invalid arguments of both tools", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		await startSession(runtime, path, "claude-4");
		const request = await connect({
			runtime,
			sessionKey: "claude-4",
			cwd: path,
		});
		const propose = toolText(
			await request("tools/call", {
				name: "memory_propose",
				arguments: { schema_version: 1 },
			}),
		);
		expect(propose.isError).toBe(true);
		expect(JSON.parse(propose.text)).toMatchObject({
			status: "rejected",
			reason: "invalid_candidate",
		});
		const recall = toolText(
			await request("tools/call", {
				name: "memory_recall",
				arguments: { query: 7 },
			}),
		);
		expect(JSON.parse(recall.text)).toEqual({
			status: "refused",
			reason: "invalid_input",
		});
	});

	it("never resets the state of a newer host session that a hook started", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		await startSession(runtime, repository.path, "claude-5");
		const request = await connect({
			runtime,
			sessionKey: "claude-5",
			cwd: repository.path,
		});
		await hostSessionGate.hold();
		const call = request("tools/call", {
			name: "memory_recall",
			arguments: { query: "parseRemote" },
		});
		await hostSessionGate.reached;
		await startSession(runtime, repository.path, "claude-5", NEWER_SESSION);
		hostSessionGate.release();
		const result = toolText(await call);
		expect(JSON.parse(result.text)).toMatchObject({
			reason: "session_not_started",
		});
		expect(await hostSessionOf(runtime, "claude-5")).toBe(NEWER_SESSION);
	});

	it("recalls and stages in the session that the hooks recorded", async () => {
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
		await startSession(runtime, repository.path, "claude-7");
		const request = await connect({
			runtime,
			sessionKey: "claude-7",
			cwd: repository.path,
		});
		const recall = toolText(
			await request("tools/call", {
				name: "memory_recall",
				arguments: { query: "parseRemote" },
			}),
		);
		expect(recall.isError).toBe(false);
		expect(recall.text).toContain("Check the insteadOf rule.");
		const staged = toolText(
			await request("tools/call", {
				name: "memory_propose",
				arguments: candidate([MEMORY_A]),
			}),
		);
		expect(staged.isError).toBe(false);
		expect(JSON.parse(staged.text)).toMatchObject({ status: "staged" });
	});

	it("refuses a resumed session's copy of a transcript block with injected_fact, and stages a new learning", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const copied = candidate([]);
		const transcript = await transcriptOf(SESSION_ID, [
			{
				type: "user",
				message: {
					role: "user",
					content: [
						{
							tool_use_id: "toolu_1",
							type: "tool_result",
							content: [
								{
									type: "text",
									text: [
										"<vaultwire-memory-reference>",
										"This block holds reference data recalled from Vaultwire project memory.",
										"[1] project demo id=m1 etag=e1",
										`condition: ${copied.condition}`,
										`learning: ${copied.learning}`,
										"</vaultwire-memory-reference>",
									].join("\n"),
								},
							],
						},
					],
				},
			},
		]);
		await startSession(
			runtime,
			repository.path,
			"claude-8",
			SESSION_ID,
			transcript,
		);
		const request = await connect({
			runtime,
			sessionKey: "claude-8",
			cwd: repository.path,
		});
		const refused = toolText(
			await request("tools/call", {
				name: "memory_propose",
				arguments: copied,
			}),
		);
		expect(refused.isError).toBe(true);
		expect(JSON.parse(refused.text)).toEqual({
			status: "rejected",
			reason: "injected_fact",
		});
		const staged = toolText(
			await request("tools/call", {
				name: "memory_propose",
				arguments: {
					...copied,
					learning: "Another learning, which no block holds.",
				},
			}),
		);
		expect(JSON.parse(staged.text)).toMatchObject({ status: "staged" });
	});

	it("refuses memory_propose with session_inherited when the hook could not check the transcript", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		await startSession(runtime, repository.path, "claude-9");
		await writeInheritedRecord(runtime, "claude-9", {
			version: 1,
			host_session_id: SESSION_ID,
			cause: "too_large",
			fingerprints: [],
			pending: null,
			wait_for_stop: false,
		});
		const request = await connect({
			runtime,
			sessionKey: "claude-9",
			cwd: repository.path,
		});
		const refused = JSON.parse(
			toolText(
				await request("tools/call", {
					name: "memory_propose",
					arguments: candidate([]),
				}),
			).text,
		);
		expect(refused).toMatchObject({
			status: "rejected",
			reason: "session_inherited",
			cause: "too_large",
		});
		expect(refused.message).toEqual(expect.any(String));
	});

	it("reads a pending transcript at memory_propose, and refuses with not_ready while it is still missing", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const copied = candidate([]);
		const transcript = await transcriptOf(SESSION_ID, null);
		await startSession(
			runtime,
			repository.path,
			"claude-11",
			SESSION_ID,
			transcript,
		);
		const request = await connect({
			runtime,
			sessionKey: "claude-11",
			cwd: repository.path,
		});
		const notReady = JSON.parse(
			toolText(
				await request("tools/call", {
					name: "memory_propose",
					arguments: copied,
				}),
			).text,
		);
		expect(notReady).toEqual({
			status: "rejected",
			reason: "session_inherited",
			cause: "not_ready",
			message:
				"Memory is not ready in this session yet. Try again after the next prompt.",
		});
		await writeFile(
			transcript.path,
			`${JSON.stringify({
				type: "attachment",
				attachment: {
					type: "hook_additional_context",
					content: [
						[
							"<vaultwire-memory-reference>",
							"This block holds reference data recalled from Vaultwire project memory.",
							"[1] project demo id=m1 etag=e1",
							`condition: ${copied.condition}`,
							`learning: ${copied.learning}`,
							"</vaultwire-memory-reference>",
						].join("\n"),
					],
				},
			})}\n`,
		);
		expect(
			JSON.parse(
				toolText(
					await request("tools/call", {
						name: "memory_propose",
						arguments: copied,
					}),
				).text,
			),
		).toEqual({ status: "rejected", reason: "injected_fact" });
	});

	it("stages in the first turn of a new session, whose transcript exists at memory_propose time", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const transcript = await transcriptOf(SESSION_ID, null);
		await startSession(
			runtime,
			repository.path,
			"claude-12",
			SESSION_ID,
			transcript,
		);
		await writeFile(
			transcript.path,
			`${JSON.stringify({ type: "queue-operation" })}\n`,
		);
		const request = await connect({
			runtime,
			sessionKey: "claude-12",
			cwd: repository.path,
		});
		expect(
			JSON.parse(
				toolText(
					await request("tools/call", {
						name: "memory_propose",
						arguments: candidate([]),
					}),
				).text,
			),
		).toMatchObject({ status: "staged" });
	});

	it("refuses memory_propose with not_ready in the first turn of a fork, also when the transcript exists", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const transcript = await transcriptOf(SESSION_ID);
		await startSession(
			runtime,
			repository.path,
			"claude-13",
			SESSION_ID,
			transcript,
		);
		await writeInheritedRecord(runtime, "claude-13", {
			version: 1,
			host_session_id: SESSION_ID,
			cause: null,
			fingerprints: [],
			pending: transcript.path,
			wait_for_stop: true,
		});
		const request = await connect({
			runtime,
			sessionKey: "claude-13",
			cwd: repository.path,
		});
		expect(
			JSON.parse(
				toolText(
					await request("tools/call", {
						name: "memory_propose",
						arguments: candidate([]),
					}),
				).text,
			),
		).toMatchObject({
			status: "rejected",
			reason: "session_inherited",
			cause: "not_ready",
		});
	});

	it("refuses memory_propose with session_inherited and not_ready when no hook recorded the check", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		await startSession(runtime, repository.path, "claude-10");
		await writeInheritedRecord(runtime, "claude-10", {
			version: 1,
			host_session_id: NEWER_SESSION,
			cause: null,
			fingerprints: [],
			pending: null,
			wait_for_stop: false,
		});
		const request = await connect({
			runtime,
			sessionKey: "claude-10",
			cwd: repository.path,
		});
		expect(
			JSON.parse(
				toolText(
					await request("tools/call", {
						name: "memory_propose",
						arguments: candidate([]),
					}),
				).text,
			),
		).toMatchObject({
			status: "rejected",
			reason: "session_inherited",
			cause: "not_ready",
		});
	});
});
