import { PassThrough } from "node:stream";
import {
	createHostEvents,
	hostEventPayload,
} from "@memory-claude-code/host-events";
import { readInheritedRecord } from "@memory-claude-code/inherited";
import { createMemoryMcpServer } from "@memory-claude-code/mcp";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import {
	createTokenKeeper,
	type RetryRequest,
	serveHostEvents,
} from "@vaultwire/memory-core";
import {
	enrolledService,
	type FakeReply,
	MEMORY_A,
	recallReply,
	trackFiles,
} from "@vaultwire/memory-core/testing";
import { describe, expect, it } from "vitest";

/** Host session ID of the fixture session. */
const SESSION_ID = "0193b2c4-0000-7000-8000-000000000031";

/** Session key of the fixture session. */
const KEY = "claude-4242";

/** Arguments that the hook templates give, where an absent field is an empty text. */
function templated(
	event: string,
	cwd: string,
	fields: Record<string, string> = {},
) {
	return {
		hook_event_name: event,
		session_id: SESSION_ID,
		cwd,
		transcript_path: "",
		prompt_id: "prompt-1",
		...fields,
	};
}

/** Enrolled service with the event handler of a resident server. */
async function eventFixture(key: string | undefined = KEY) {
	const fixture = await enrolledService({
		"POST /memory/v1/recall": () =>
			recallReply([
				{
					memory_id: MEMORY_A,
					condition: "When parseRemote fails",
					conclusion: "Check the insteadOf rule.",
				},
			]),
	});
	const started: RetryRequest[] = [];
	const handle = createHostEvents({
		runtime: fixture.runtime,
		resolveSessionKey: async () => key,
		keeper: createTokenKeeper(fixture.runtime),
		enrollCommand: "enroll",
		startRetry: (request) => started.push(request),
	});
	return { ...fixture, cwd: fixture.repository.path, handle, started };
}

describe("hostEventPayload", () => {
	it("drops absent fields, keeps an empty prompt and reads the flags", () => {
		expect(
			hostEventPayload({
				...templated("UserPromptSubmit", "/repo"),
				prompt: "",
			}),
		).toMatchObject({ prompt: "", prompt_id: "prompt-1" });
		const payload = hostEventPayload(
			templated("PostToolUse", "/repo", {
				tool_name: "Bash",
				command: "true",
				run_in_background: "true",
				background_task_id: "",
				interrupted: "false",
			}),
		);
		expect(payload).not.toHaveProperty("transcript_path");
		expect(payload).toMatchObject({
			tool_name: "Bash",
			tool_input: { command: "true", run_in_background: true },
			tool_response: { interrupted: false },
		});
	});

	it("gives nothing for a value that is not an object", () => {
		expect(hostEventPayload("text")).toBeUndefined();
	});
});

describe("createHostEvents", () => {
	it("injects the recall of a prompt", async () => {
		const { handle, cwd } = await eventFixture();
		const output = await handle(
			templated("UserPromptSubmit", cwd, { prompt: "fix parseRemote" }),
		);
		expect(output?.hookSpecificOutput?.additionalContext).toContain(MEMORY_A);
	});

	it("counts each event as use of the session", async () => {
		const { runtime, cwd } = await eventFixture();
		const touched: string[] = [];
		let checks = 0;
		const handle = createHostEvents({
			runtime,
			resolveSessionKey: async () => KEY,
			keeper: {
				touch: (path) => touched.push(path),
				check: async () => {
					checks += 1;
				},
				start: () => {},
				stop: () => {},
			},
			enrollCommand: "enroll",
			startRetry: () => {},
		});
		await handle(templated("Stop", cwd));
		expect(touched).toEqual([cwd]);
		expect(checks).toBe(1);
	});

	it("opens the turn of a lost prompt at the next tool event", async () => {
		const { handle, cwd, runtime, service } = await eventFixture();
		await handle(
			templated("PostToolUse", cwd, { tool_name: "Bash", command: "ls" }),
		);
		expect(service.seen).toEqual([]);
		expect(await readInheritedRecord(runtime, KEY, SESSION_ID)).toBeDefined();
	});

	it("does nothing without a session key", async () => {
		const { handle, cwd, service } = await eventFixture("");
		expect(
			await handle(
				templated("UserPromptSubmit", cwd, { prompt: "fix parseRemote" }),
			),
		).toBeUndefined();
		expect(service.seen).toEqual([]);
	});
});

describe("host_event in the memory MCP server", () => {
	it("serves the hook call and never lists the tool", async () => {
		const { handle, runtime, cwd, started } = await eventFixture();
		const input = new PassThrough();
		const output = new PassThrough();
		const server = createMemoryMcpServer({
			runtime,
			resolveSessionKey: async () => KEY,
			cwd,
		});
		const transport = new StdioServerTransport(input, output);
		await server.connect(transport);
		serveHostEvents(transport, handle);
		let text = "";
		output.on("data", (chunk: Buffer) => {
			text += chunk.toString("utf8");
		});
		/** Send one request and wait for its result. */
		const request = async (id: number, method: string, params: unknown) => {
			input.write(
				`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
			);
			return expect
				.poll(() =>
					text
						.split("\n")
						.filter(Boolean)
						.map((line) => JSON.parse(line))
						.find((reply) => reply.id === id),
				)
				.toBeDefined()
				.then(
					() =>
						text
							.split("\n")
							.filter(Boolean)
							.map((line) => JSON.parse(line))
							.find((reply) => reply.id === id).result,
				);
		};
		await request(1, "initialize", {
			protocolVersion: "2025-06-18",
			capabilities: {},
			clientInfo: { name: "test", version: "0" },
		});
		const { tools } = await request(2, "tools/list", {});
		expect(tools.map((tool: { name: string }) => tool.name)).toEqual([
			"memory_propose",
			"memory_recall",
			"memory_import",
		]);
		const prompt = await request(3, "tools/call", {
			name: "host_event",
			arguments: templated("UserPromptSubmit", cwd, {
				prompt: "fix parseRemote",
			}),
		});
		expect(
			JSON.parse(prompt.content[0].text).hookSpecificOutput.additionalContext,
		).toContain(MEMORY_A);
		const stop = await request(4, "tools/call", {
			name: "host_event",
			arguments: templated("Stop", cwd),
		});
		expect(stop.content[0].text).toBe("{}");
		expect(started).toEqual([]);
		await server.close();
	});
});

/** Reply with the memory of the fixture failure. */
const KNOWN = recallReply([
	{
		memory_id: MEMORY_A,
		condition: "When ERR_VALVE_SHUT stops a build",
		conclusion: "Start the valve daemon.",
	},
]);

/** Reply of a service that reached its recall limit. */
const CAPPED: FakeReply = {
	status: 429,
	body: { error: "capped", message: "No." },
};

describe("recall during work", () => {
	/** Enrolled session whose service knows one memory after the first prompt. */
	async function workFixture(reply: FakeReply = KNOWN) {
		let calls = 0;
		const fixture = await enrolledService({
			"POST /memory/v1/recall": () => (calls++ === 0 ? recallReply([]) : reply),
		});
		await trackFiles(fixture.repository.path, {
			"src/valve.ts": "fail('ERR_VALVE_SHUT');\n",
		});
		const handle = createHostEvents({
			runtime: fixture.runtime,
			resolveSessionKey: async () => KEY,
			keeper: createTokenKeeper(fixture.runtime),
			enrollCommand: "enroll",
			startRetry: () => {},
		});
		const cwd = fixture.repository.path;
		await handle(
			templated("UserPromptSubmit", cwd, { prompt: "build the greenhouse" }),
		);
		/** Send one failure event of `tool` with `fields`. */
		const fail = (fields: Record<string, string> = {}) =>
			handle(
				templated("PostToolUseFailure", cwd, {
					tool_name: "Bash",
					command: "make build",
					is_interrupt: "false",
					error: "Exit code 2\nError: ERR_VALVE_SHUT",
					...fields,
				}),
			);
		return { ...fixture, cwd, handle, fail };
	}

	it("gives the memory of a new failure to the model", async () => {
		const { fail, service } = await workFixture();
		const output = await fail();
		expect(output).toEqual({
			hookSpecificOutput: {
				hookEventName: "PostToolUseFailure",
				additionalContext: expect.stringContaining("Start the valve daemon."),
			},
		});
		expect(JSON.stringify(service.seen)).not.toContain("make build");
		expect(await fail()).toBeUndefined();
	});

	it("tells the user when a failure finds the recall limit", async () => {
		const { fail } = await workFixture(CAPPED);
		expect(await fail()).toEqual({
			systemMessage: expect.stringContaining("recall limit"),
		});
	});

	it("does nothing for a passed, stopped or background command, or another tool", async () => {
		const { fail, handle, cwd, service } = await workFixture();
		await fail({ is_interrupt: "true" });
		await fail({ run_in_background: "true" });
		await fail({ tool_name: "Read" });
		await handle(
			templated("PostToolUse", cwd, {
				tool_name: "Bash",
				command: "echo ERR_VALVE_SHUT",
				error: "ERR_VALVE_SHUT",
			}),
		);
		expect(
			service.seen.filter((item) => item.path === "/memory/v1/recall"),
		).toHaveLength(1);
	});
});
