/**
 * Fake host parent of the memory measurement harness for Claude Code and Codex. The harness
 * starts this file with `node` under a process that the process table shows as `claude` or
 * `codex`, like the package bundle tests do. It starts each hook command as a child, as the real
 * host does, and keeps one MCP server child open for the host events and the deliberate tools.
 *
 * Argument: the path of a JSON plan (see {@link DriverPlan}). Output: one JSON
 * {@link DriverResult} on standard output. The output holds hook and tool text, because the
 * harness reads it in memory to score the turn. The harness never writes that text to a report.
 *
 * Node runs this file with type stripping and without the workspace aliases, so it imports only
 * Node built-ins.
 * @packageDocumentation
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";

/** One hook command: event name and JSON payload on standard input. */
export interface HookStep {
	/** Step kind. */
	kind: "hook";
	/** Hook event name, the argument of `hook.js`. */
	event: string;
	/** Payload that the host writes to standard input. */
	payload: unknown;
	/** Whether the step can make a recall, so the plan pace applies before it. */
	recall?: boolean;
}

/**
 * One event of a running session. The host starts every entry of the event at the same time and
 * waits for all of them, so the step time is the time of the slowest entry.
 */
export interface EventStep {
	/** Step kind. */
	kind: "event";
	/** Tool calls on the open MCP server, with filled templates. */
	calls: Array<{ tool: string; arguments: unknown }>;
	/** Event names for hook bundle children. */
	commands: string[];
	/** Payload that the host writes to the standard input of each hook child. */
	payload: unknown;
	/** Whether the step can make a recall, so the plan pace applies before it. */
	recall?: boolean;
}

/** One gap between two steps. It has no result. */
export interface PauseStep {
	/** Step kind. */
	kind: "pause";
	/** Length of the gap, in milliseconds. */
	ms: number;
	/** Script and arguments that `node` runs in the gap. */
	run?: string[];
	/** A gap starts no recall. */
	recall?: undefined;
}

/** One deliberate tool call on the open MCP server. */
export interface ToolStep {
	/** Step kind. */
	kind: "tool";
	/** MCP tool name. */
	name: string;
	/** Tool arguments. */
	arguments: unknown;
	/** Whether the step can make a recall, so the plan pace applies before it. */
	recall?: boolean;
}

/** Plan of one driver run. */
export interface DriverPlan {
	/** `claude` sets `CLAUDE_PID` to this process. `codex` starts each hook through `/bin/sh -c`. */
	host: "claude" | "codex";
	/** Absolute path of the hook bundle. */
	hookPath: string;
	/** Absolute path of the MCP server bundle, or `null` when the plan has no tool step. */
	mcpPath: string | null;
	/** Steps in order. */
	steps: Array<HookStep | EventStep | ToolStep | PauseStep>;
	/**
	 * Least time between the starts of two recall steps, in milliseconds, counted from the driver
	 * start for the first one. It keeps one grant under the recall limit per minute. The wait is
	 * outside every measured time.
	 */
	paceMs: number;
}

/** Measured result of one step. Times are milliseconds from the child spawn or the request write. */
export interface StepResult {
	/** Step kind. */
	kind: "hook" | "event" | "tool";
	/**
	 * Exit status of a hook child, `null` after a kill. Absent for a tool step. An event step
	 * gives 0 only when each child ended with 0 and the server answered each call.
	 */
	status?: number | null;
	/** Time to the first byte of standard output, or `null` when the hook wrote nothing. */
	firstOutputMs: number | null;
	/** Time to the hook exit or to the tool response. */
	doneMs: number;
	/**
	 * Standard output of the hook, the JSON-RPC result text of the tool, or one JSON line for each
	 * entry of an event that gave output.
	 */
	output: string;
}

/** Output of one driver run. */
export interface DriverResult {
	/** PID of this fake host process. */
	pid: number;
	/** Time of one empty `node` child under this fake host: the host start-up baseline. */
	startupMs: number;
	/** One result per plan step, in order. A pause has no result. */
	results: StepResult[];
}

/** Longest time of one hook child before the driver kills it, in milliseconds. */
const HOOK_KILL_MS = 30_000;
/** Longest wait for one MCP response, in milliseconds. */
const TOOL_WAIT_MS = 30_000;

/** Environment of each child: this environment, plus `CLAUDE_PID` under the Claude Code host. */
function childEnv(plan: DriverPlan): NodeJS.ProcessEnv {
	return plan.host === "claude"
		? { ...process.env, CLAUDE_PID: String(process.pid) }
		: process.env;
}

/** Start `node <args>` as the host does: directly for Claude Code, through `/bin/sh -c` for Codex. */
function startNode(plan: DriverPlan, args: string[]) {
	if (plan.host === "claude")
		return spawn("node", args, {
			stdio: ["pipe", "pipe", "ignore"],
			env: childEnv(plan),
		});
	const quoted = args.map((arg) => `'${arg.replaceAll("'", "'\\''")}'`);
	return spawn("/bin/sh", ["-c", `node ${quoted.join(" ")}; exit $?`], {
		stdio: ["pipe", "pipe", "ignore"],
		env: childEnv(plan),
	});
}

/** Run one hook child with `input` and resolve with its timing and output. */
function runHook(
	plan: DriverPlan,
	args: string[],
	input: string,
): Promise<StepResult> {
	return new Promise((resolve) => {
		const started = performance.now();
		const child = startNode(plan, args);
		let output = "";
		let firstOutputMs: number | null = null;
		const timer = setTimeout(() => child.kill("SIGKILL"), HOOK_KILL_MS);
		child.stdout.on("data", (chunk: Buffer) => {
			firstOutputMs ??= performance.now() - started;
			output += chunk.toString("utf8");
		});
		child.on("close", (status) => {
			clearTimeout(timer);
			resolve({
				kind: "hook",
				status,
				firstOutputMs,
				doneMs: performance.now() - started,
				output,
			});
		});
		child.stdin.on("error", () => {});
		child.stdin.end(input);
	});
}

/** One open MCP server child with a line reader of its JSON-RPC responses. */
interface McpSession {
	/** Send one request and resolve with the raw response line, or `""` at the wait limit. */
	request(method: string, params: unknown): Promise<string>;
	/** Send one notification. */
	notify(method: string, params?: unknown): void;
	/** Stop the child. */
	close(): void;
}

/** Start the MCP server bundle and complete the `initialize` handshake. */
async function openMcp(plan: DriverPlan, path: string): Promise<McpSession> {
	const child = startNode(plan, [path]);
	let buffer = "";
	let nextId = 1;
	const waiting = new Map<number, (line: string) => void>();
	child.stdout.on("data", (chunk: Buffer) => {
		buffer += chunk.toString("utf8");
		let end = buffer.indexOf("\n");
		while (end >= 0) {
			const line = buffer.slice(0, end);
			buffer = buffer.slice(end + 1);
			end = buffer.indexOf("\n");
			try {
				const id = (JSON.parse(line) as { id?: unknown }).id;
				if (typeof id === "number") waiting.get(id)?.(line);
			} catch {
				// A line that is not JSON-RPC is not a response.
			}
		}
	});
	child.stdin.on("error", () => {});
	const session: McpSession = {
		request: (method, params) =>
			new Promise((resolve) => {
				const id = nextId++;
				const timer = setTimeout(() => {
					waiting.delete(id);
					resolve("");
				}, TOOL_WAIT_MS);
				waiting.set(id, (line) => {
					clearTimeout(timer);
					waiting.delete(id);
					resolve(line);
				});
				child.stdin.write(
					`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
				);
			}),
		notify: (method, params = {}) => {
			child.stdin.write(
				`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`,
			);
		},
		close: () => {
			child.stdin.end();
			child.kill("SIGTERM");
		},
	};
	await session.request("initialize", {
		protocolVersion: "2025-06-18",
		capabilities: {},
		clientInfo: {
			name: plan.host === "claude" ? "claude-code" : "codex-mcp-client",
			version: "0.0.0-measure",
		},
	});
	session.notify("notifications/initialized");
	return session;
}

/** Text of a `tools/call` response line: the JSON of its result, or `""` on no response. */
function toolOutput(line: string): string {
	if (line === "") return "";
	try {
		const parsed = JSON.parse(line) as { result?: unknown; error?: unknown };
		return JSON.stringify(parsed.result ?? { error: parsed.error });
	} catch {
		return "";
	}
}

/** Hook output text in one `host_event` result line, or `""` for no output. */
function eventOutput(line: string): string {
	try {
		const { content } = JSON.parse(toolOutput(line)) as {
			content?: Array<{ text?: string }>;
		};
		const text = content?.[0]?.text ?? "";
		return text === "{}" ? "" : text;
	} catch {
		return "";
	}
}

/** Run every entry of one event at the same time and resolve when the last one ends. */
async function runEvent(
	plan: DriverPlan,
	mcp: McpSession,
	step: EventStep,
): Promise<StepResult> {
	const started = performance.now();
	const input = JSON.stringify(step.payload);
	const [children, replies] = await Promise.all([
		Promise.all(
			step.commands.map((name) => runHook(plan, [plan.hookPath, name], input)),
		),
		Promise.all(
			step.calls.map((call) =>
				mcp.request("tools/call", {
					name: call.tool,
					arguments: call.arguments,
				}),
			),
		),
	]);
	const doneMs = performance.now() - started;
	const output = [
		...replies.map(eventOutput),
		...children.map((child) => child.output.trim()),
	]
		.filter((text) => text !== "")
		.join("\n");
	const failed =
		step.calls.length === 0 ||
		replies.includes("") ||
		children.some((child) => child.status !== 0);
	return {
		kind: "event",
		status: failed ? 1 : 0,
		firstOutputMs: output === "" ? null : doneMs,
		doneMs,
		output,
	};
}

/** Pace of the recall steps of one plan. */
interface Pace {
	/**
	 * Resolve when `paceMs` passed since the previous recall step started, or since the pace
	 * started for the first one. Then mark this recall step as started.
	 */
	wait(): Promise<void>;
}

/** Create the {@link Pace} of one plan. Its clock starts now. */
function createPace(paceMs: number): Pace {
	let last = performance.now();
	return {
		wait: async () => {
			const delay = last + paceMs - performance.now();
			if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
			last = performance.now();
		},
	};
}

/** Run the plan of the file named by the first argument and print the result. */
async function main(): Promise<void> {
	const plan = JSON.parse(
		readFileSync(process.argv[2] ?? "", "utf8"),
	) as DriverPlan;
	const pace = createPace(plan.paceMs);
	const baseline = performance.now();
	await runHook(plan, ["-e", ""], "");
	const startupMs = performance.now() - baseline;
	// Like the real hosts, the MCP server starts with the session, before the first hook.
	const mcp =
		plan.mcpPath === null ? undefined : await openMcp(plan, plan.mcpPath);
	const results: StepResult[] = [];
	try {
		for (const step of plan.steps) {
			if (step.recall) await pace.wait();
			if (step.kind === "pause") {
				await new Promise((resolve) => setTimeout(resolve, step.ms));
				if (step.run) await runHook(plan, step.run, "");
				continue;
			}
			if (step.kind === "hook") {
				results.push(
					await runHook(
						plan,
						[plan.hookPath, step.event],
						JSON.stringify(step.payload),
					),
				);
				continue;
			}
			if (mcp === undefined) throw new Error("The plan has no MCP server.");
			if (step.kind === "event") {
				results.push(await runEvent(plan, mcp, step));
				continue;
			}
			const started = performance.now();
			const line = await mcp.request("tools/call", {
				name: step.name,
				arguments: step.arguments,
			});
			const doneMs = performance.now() - started;
			results.push({
				kind: "tool",
				firstOutputMs: doneMs,
				doneMs,
				output: toolOutput(line),
			});
		}
	} finally {
		mcp?.close();
	}
	const result: DriverResult = { pid: process.pid, startupMs, results };
	await new Promise<void>((resolve) =>
		process.stdout.write(JSON.stringify(result), () => resolve()),
	);
}

await main();
process.exit(0);
