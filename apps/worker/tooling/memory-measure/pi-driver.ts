/**
 * Fake Pi host of the memory measurement harness. Pi runs its extensions inside its own
 * long-lived process, so this driver is one `node` process that imports the built extension
 * bundle, gives it a minimal `{ on, registerTool }` API, and then dispatches the Pi events and
 * tool calls of the plan in order. Times start at the event dispatch inside this process.
 *
 * Argument: the path of a JSON plan (see {@link PiPlan}). Output: one JSON {@link PiResult} on
 * standard output. The output holds the injected message and tool text, because the harness
 * reads it in memory to score the turn. The harness never writes that text to a report.
 *
 * Node runs this file with type stripping and without the workspace aliases, so it imports only
 * Node built-ins and the bundle.
 * @packageDocumentation
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

/** One Pi event dispatch. */
export interface PiEventStep {
	/** Step kind. */
	kind: "event";
	/** Pi event name, such as `before_agent_start`. */
	name: string;
	/** Event object. */
	event: unknown;
	/** Whether the step can make a recall, so the plan pace applies before it. */
	recall?: boolean;
}

/** One registered tool call. */
export interface PiToolStep {
	/** Step kind. */
	kind: "tool";
	/** Tool name. */
	name: string;
	/** Tool arguments. */
	arguments: unknown;
	/** Whether the step can make a recall, so the plan pace applies before it. */
	recall?: boolean;
}

/** One gap between two steps. It has no result. */
export interface PiPauseStep {
	/** Step kind. */
	kind: "pause";
	/** Length of the gap, in milliseconds. */
	ms: number;
	/** Script and arguments that `node` runs in the gap. */
	run?: string[];
	/** A gap starts no recall. */
	recall?: undefined;
}

/** Plan of one Pi driver run: one Pi session. */
export interface PiPlan {
	/** Absolute path of `dist/extension.js`. */
	extensionPath: string;
	/** Working directory of the session: the synthetic repository. */
	cwd: string;
	/** Pi session ID. */
	sessionId: string;
	/** Folder of the session files. */
	sessionDir: string;
	/** Steps in order. */
	steps: Array<PiEventStep | PiToolStep | PiPauseStep>;
	/** Least time between the starts of two recall steps, as in the host driver plan. */
	paceMs: number;
	/**
	 * Whether the session starts as `pi -p`: `ctx.hasUI` is `false`, and the first recall step
	 * starts at once, without the pace. Pi waits for the `session_start` handlers, then sends the
	 * prompt without a gap.
	 */
	printMode: boolean;
}

/** Measured result of one step. */
export interface PiStepResult {
	/** Step kind. */
	kind: "event" | "tool";
	/** Milliseconds from the dispatch to the settled result. */
	doneMs: number;
	/** Whether a handler or the tool threw, which a real Pi host reports as an extension error. */
	failed: boolean;
	/**
	 * JSON of the handler results or the tool result, plus the notices that the step showed:
	 * `{ results, notices }` for an event, `{ result, notices }` for a tool.
	 */
	output: string;
}

/** Output of one Pi driver run. */
export interface PiResult {
	/** Milliseconds to import the bundle and run the extension factory: the start-up baseline. */
	startupMs: number;
	/** One result per plan step. A pause has no result. */
	results: PiStepResult[];
}

/** Handler that the extension registers for one event. */
type Handler = (event: unknown, ctx: unknown) => Promise<unknown>;

/** Tool that the extension registers. */
interface Tool {
	/** Tool name. */
	name: string;
	/** Run one call. */
	execute(
		id: string,
		params: unknown,
		signal: AbortSignal | undefined,
		onUpdate: unknown,
		ctx: unknown,
	): Promise<unknown>;
}

/** Run the plan of the file named by the first argument and print the result. */
async function main(): Promise<void> {
	const plan = JSON.parse(
		readFileSync(process.argv[2] ?? "", "utf8"),
	) as PiPlan;
	mkdirSync(plan.sessionDir, { recursive: true });
	const handlers = new Map<string, Handler[]>();
	const tools = new Map<string, Tool>();
	let notices: string[] = [];
	const ctx = {
		cwd: plan.cwd,
		hasUI: !plan.printMode,
		ui: {
			notify: (message: string) => {
				notices.push(message);
			},
		},
		sessionManager: {
			getSessionId: () => plan.sessionId,
			getSessionDir: () => plan.sessionDir,
			getSessionFile: () => join(plan.sessionDir, `${plan.sessionId}.jsonl`),
			getBranch: () => [],
		},
		signal: undefined,
	};
	const started = performance.now();
	const module = (await import(pathToFileURL(plan.extensionPath).href)) as {
		default: (pi: unknown) => void;
	};
	module.default({
		on: (name: string, handler: Handler) => {
			handlers.set(name, [...(handlers.get(name) ?? []), handler]);
		},
		registerTool: (tool: Tool) => {
			tools.set(tool.name, tool);
		},
	});
	const startupMs = performance.now() - started;
	const results: PiStepResult[] = [];
	let call = 0;
	let last = plan.printMode ? Number.NEGATIVE_INFINITY : performance.now();
	for (const step of plan.steps) {
		if (step.recall) {
			const delay = last + plan.paceMs - performance.now();
			if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
			last = performance.now();
		}
		if (step.kind === "pause") {
			await new Promise((resolve) => setTimeout(resolve, step.ms));
			if (step.run) execFileSync("node", step.run);
			continue;
		}
		notices = [];
		const dispatched = performance.now();
		if (step.kind === "event") {
			const outputs: unknown[] = [];
			let failed = false;
			for (const handler of handlers.get(step.name) ?? [])
				try {
					outputs.push(await handler(step.event, ctx));
				} catch {
					failed = true;
				}
			results.push({
				kind: "event",
				doneMs: performance.now() - dispatched,
				failed,
				output: JSON.stringify({ results: outputs, notices }),
			});
			continue;
		}
		call += 1;
		const tool = tools.get(step.name);
		let result: unknown = null;
		let failed = tool === undefined;
		try {
			result = tool
				? await tool.execute(
						`call-${call}`,
						step.arguments,
						undefined,
						undefined,
						ctx,
					)
				: null;
		} catch {
			failed = true;
		}
		results.push({
			kind: "tool",
			doneMs: performance.now() - dispatched,
			failed,
			output: JSON.stringify({ result, notices }),
		});
	}
	const output: PiResult = { startupMs, results };
	await new Promise<void>((resolve) =>
		process.stdout.write(JSON.stringify(output), () => resolve()),
	);
}

await main();
process.exit(0);
