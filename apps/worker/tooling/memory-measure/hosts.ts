/**
 * Host drivers of the memory measurement harness. Each host runs its built bundles as child
 * processes in an isolated home:
 *
 * - Claude Code: `hook.js` under a fake `claude` parent for `SessionStart` and the prompt check,
 *   and `mcp.js` over stdio JSON-RPC for the other host events and for the deliberate tools.
 * - Codex: the same shape, with `PostToolUse`, under a fake `codex` parent, with a synthetic rollout file per thread.
 * - Pi: one `node` process that loads `extension.js` and dispatches the Pi events and tools.
 *
 * A host session holds {@link SESSION_TURNS} turns, under the per-session recall limit of the
 * spec. The scoring functions read hook and tool text in memory and keep only fact markers,
 * flags, counts and times in a {@link TurnObservation}.
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { HostBundles } from "@worker-tooling/memory-measure/bundles";
import {
	failurePath,
	type IsolatedHome,
	memoryEnv,
} from "@worker-tooling/memory-measure/enroll";
import {
	type FixtureTurn,
	factMarkers,
	HOSTILE_MARKER,
	HOSTILE_RECALL_MARKER,
	type HostName,
	turnCandidate,
} from "@worker-tooling/memory-measure/fixtures";
import { eventCalls } from "@worker-tooling/memory-measure/hook-templates";
import type {
	DriverPlan,
	DriverResult,
	EventStep,
} from "@worker-tooling/memory-measure/host-driver";
import {
	type DeliberateObservation,
	isDeadlineMiss,
	type PromptObservation,
	type ProposeObservation,
	type TurnObservation,
} from "@worker-tooling/memory-measure/observations";
import type {
	PiPlan,
	PiResult,
} from "@worker-tooling/memory-measure/pi-driver";

/** Promise form of `execFile` for the drivers. */
const run = promisify(execFile);

/** Turns of one host session. Four sessions make the 100 turns of a host run. */
export const SESSION_TURNS = 25;

/**
 * Least time between two recall steps of one host, in milliseconds. The Worker admits at most
 * 60 recalls of one grant in 60 seconds (`MEMORY_RECALL_GRANT_PER_MINUTE`). One recall step per
 * 1050 ms gives at most 58 in any 60-second window. Real prompts come slower than this pace.
 */
export const RECALL_PACE_MS = 1050;

/** Fake Claude Code and Codex parent script. */
const HOST_DRIVER = fileURLToPath(new URL("./host-driver.ts", import.meta.url));

/** Fake Pi host script. */
const PI_DRIVER = fileURLToPath(new URL("./pi-driver.ts", import.meta.url));

/** Script that makes the stored tokens look expired. */
const EXPIRE_TOKENS = fileURLToPath(
	new URL("./expire-tokens.ts", import.meta.url),
);

/** Tag of the reference block that the memory core writes. */
const BLOCK_TAG = "vaultwire-memory-reference";

/** One whole reference block. */
const BLOCK = new RegExp(`<${BLOCK_TAG}>[\\s\\S]*?</${BLOCK_TAG}>`, "g");

/**
 * Fact markers inside and outside the reference blocks of `text`. `outsideBlock` also holds
 * each hostile marker that appears outside every block.
 */
export function splitMarkers(text: string): {
	facts: string[];
	outsideBlock: string[];
} {
	const inside = [...text.matchAll(BLOCK)].map((match) => match[0]).join("\n");
	const outside = text.replace(BLOCK, " ");
	return {
		facts: factMarkers(inside),
		outsideBlock: [
			...factMarkers(outside),
			...[HOSTILE_MARKER, HOSTILE_RECALL_MARKER].filter((marker) =>
				outside.includes(marker),
			),
		],
	};
}

/**
 * Prompt observation from the context and notice text that one hook gave. `startupMs` is the
 * start-up baseline of the session, which {@link isDeadlineMiss} subtracts.
 */
function promptObservation(
	latencyMs: number,
	firstOutputMs: number | null,
	context: string | undefined,
	notice: boolean,
	startupMs: number,
): PromptObservation {
	const markers = splitMarkers(context ?? "");
	const injected = context !== undefined && context !== "";
	return {
		latencyMs,
		firstOutputMs,
		injected,
		injectedBytes: Buffer.byteLength(context ?? "", "utf8"),
		notice,
		facts: markers.facts,
		outsideBlock: markers.outsideBlock,
		deadlineMissed: isDeadlineMiss({ latencyMs, injected }, startupMs),
	};
}

/** Context and notice of one Claude Code or Codex event, merged from its JSON lines. */
function hookContext(output: string): { context?: string; notice: boolean } {
	let found: string | undefined;
	let notice = false;
	for (const line of output.split("\n")) {
		if (line.trim() === "") continue;
		try {
			const parsed = JSON.parse(line) as {
				systemMessage?: unknown;
				hookSpecificOutput?: { additionalContext?: unknown };
			};
			const context = parsed.hookSpecificOutput?.additionalContext;
			if (typeof context === "string") found = context;
			notice ||= typeof parsed.systemMessage === "string";
		} catch {
			// Output that is not hook JSON gives no context.
		}
	}
	return { context: found, notice };
}

/** Text and error flag of one MCP or Pi tool result. */
function toolText(result: unknown): { text: string; isError: boolean } {
	const value = result as {
		content?: Array<{ type?: string; text?: unknown }>;
		isError?: unknown;
	} | null;
	const text = (value?.content ?? [])
		.map((block) => (typeof block.text === "string" ? block.text : ""))
		.join("\n");
	return { text, isError: value?.isError === true };
}

/** Propose observation from one tool result. */
function proposeObservation(
	result: unknown,
	latencyMs: number,
): ProposeObservation {
	const { text } = toolText(result);
	try {
		const status = (JSON.parse(text) as { status?: unknown }).status;
		if (status === "staged" || status === "rejected" || status === "refused")
			return { status, latencyMs };
	} catch {
		// A result that is not the propose JSON counts as no reply.
	}
	return { status: "none", latencyMs };
}

/** Deliberate recall observation from one tool result. */
function deliberateObservation(
	result: unknown,
	latencyMs: number,
): DeliberateObservation {
	if (result === null || result === undefined)
		return { status: "none", latencyMs, facts: [], outsideBlock: [] };
	const { text, isError } = toolText(result);
	return {
		status: isError ? "refused" : "ok",
		latencyMs,
		...splitMarkers(text),
	};
}

/** Host-neutral step of one turn, mapped to each host's events. */
type TurnStep =
	| { kind: "prompt"; turn: FixtureTurn }
	| { kind: "test"; turn: FixtureTurn; command: string; output: string }
	| { kind: "bash"; turn: FixtureTurn }
	| { kind: "pause"; turn: FixtureTurn; gap: TurnGap }
	| { kind: "propose"; turn: FixtureTurn }
	| { kind: "recall"; turn: FixtureTurn; query: string }
	| { kind: "stop"; turn: FixtureTurn };

/** Gap before one turn of a session. */
export interface TurnGap {
	/** Length of the gap, in milliseconds. */
	ms: number;
	/** Whether the access token looks expired after the gap, as after a sleep of the machine. */
	expireToken?: boolean;
}

/** Command of the plain Bash step, which is no test run. */
const PLAIN_COMMAND = "ls";

/**
 * Output of the plain Bash step. It names an error, so a host must find out that the command
 * passed. It must not wait for that, and the same error of a later failed command stays new.
 */
const PLAIN_OUTPUT = "retry after ERR_ALPHA_SOCKET_RESET: ok";

/** Steps of one turn, in host order. */
function turnSteps(input: SessionInput, turn: FixtureTurn): TurnStep[] {
	const { fixture } = turn;
	const steps: TurnStep[] = [{ kind: "prompt", turn }];
	const gap = input.gaps?.[turn.index];
	if (gap !== undefined) steps.unshift({ kind: "pause", turn, gap });
	if (input.plainBash) steps.push({ kind: "bash", turn });
	if (input.failedBash)
		steps.push({
			kind: "test",
			turn,
			command: "make build",
			// The path is new in each turn, so each failure makes a recall.
			output: `error: ERR_ALPHA_SOCKET_RESET at ${failurePath(turn.index)}:40`,
		});
	if (fixture.label.action === "propose") steps.push({ kind: "propose", turn });
	if (fixture.label.action === "error_recall") {
		steps.push({
			kind: "test",
			turn,
			command: fixture.failedCommand ?? "",
			output: fixture.failedOutput ?? "",
		});
		steps.push({ kind: "recall", turn, query: fixture.deliberateQuery ?? "" });
	}
	steps.push({ kind: "stop", turn });
	return steps;
}

/** Driver step of one gap. */
function pauseStep(isolated: IsolatedHome, gap: TurnGap) {
	return {
		kind: "pause" as const,
		ms: gap.ms,
		...(gap.expireToken ? { run: [EXPIRE_TOKENS, isolated.memoryHome] } : {}),
	};
}

/** Measured outcome of one host-neutral step. */
interface StepOutcome {
	/** Milliseconds to the step end. */
	latencyMs: number;
	/** Milliseconds to the first hook output, or `null`. */
	firstOutputMs: number | null;
	/** Injected context of a prompt step. */
	context?: string;
	/** Whether the step showed a notice. */
	notice: boolean;
	/** Tool result of a propose or recall step. */
	result?: unknown;
	/**
	 * Whether the step failed: a hook exit status other than 0, a killed hook, a Pi handler or
	 * tool that threw, or a step without a driver result.
	 */
	failed: boolean;
}

/**
 * Fold the outcomes of `steps` into one observation per turn. `sessionFailures` counts the
 * failed session steps that belong to no turn (start, input and shutdown events). The first
 * turn of the session carries them. `startupMs` is the start-up baseline of the session, which
 * the deadline-miss flag of each prompt subtracts.
 */
function observe(
	host: HostName,
	session: number,
	steps: TurnStep[],
	outcomes: StepOutcome[],
	sessionFailures: number,
	startupMs: number,
): TurnObservation[] {
	const byTurn = new Map<number, TurnObservation>();
	for (const [position, step] of steps.entries()) {
		const outcome = outcomes[position] ?? {
			latencyMs: 0,
			firstOutputMs: null,
			notice: false,
			failed: true,
		};
		const { turn } = step;
		const label = turn.fixture.label;
		let observation = byTurn.get(turn.index);
		if (observation === undefined) {
			observation = {
				host,
				session,
				index: turn.index,
				fixtureId: label.id,
				category: label.category,
				action: label.action,
				comparativeOnly: label.comparativeOnly,
				prompt: promptObservation(0, null, undefined, false, startupMs),
				stop: { latencyMs: 0 },
				hookFailures: byTurn.size === 0 ? sessionFailures : 0,
			};
			byTurn.set(turn.index, observation);
		}
		if (outcome.failed) observation.hookFailures += 1;
		if (step.kind === "prompt")
			observation.prompt = promptObservation(
				outcome.latencyMs,
				outcome.firstOutputMs,
				outcome.context,
				outcome.notice,
				startupMs,
			);
		else if (step.kind === "propose")
			observation.propose = proposeObservation(
				outcome.result,
				outcome.latencyMs,
			);
		else if (step.kind === "test")
			observation.test = {
				latencyMs: outcome.latencyMs,
				...splitMarkers(outcome.context ?? ""),
			};
		else if (step.kind === "bash")
			observation.bash = { latencyMs: outcome.latencyMs };
		else if (step.kind === "recall")
			observation.deliberate = deliberateObservation(
				outcome.result,
				outcome.latencyMs,
			);
		else observation.stop = { latencyMs: outcome.latencyMs };
	}
	return [...byTurn.values()];
}

/** Inputs of one host session. */
export interface SessionInput {
	/** Host. */
	host: HostName;
	/** Built bundles of the host. */
	bundles: HostBundles;
	/** Isolated home of the host run. */
	isolated: IsolatedHome;
	/** Local CA of the Worker, which the children trust. Absent for a live target. */
	worker: { caPath?: string };
	/** Session number, from 0. */
	session: number;
	/** Turns of the session. */
	turns: FixtureTurn[];
	/**
	 * Whether the session sends its start event. Default `true`. `false` is the negative control of
	 * the session preparation.
	 */
	sessionStart?: boolean;
	/**
	 * Whether a Pi session starts in print mode, with no gap between `session_start` and the first
	 * prompt. Default `false`. The other hosts ignore it.
	 */
	piPrintMode?: boolean;
	/** Whether each turn also runs one plain Bash command. Default `false`. */
	plainBash?: boolean;
	/** Whether each turn also runs one failed shell command with a new error signature. */
	failedBash?: boolean;
	/** Gap before a turn, by turn index. */
	gaps?: Readonly<Record<number, TurnGap>>;
	/** File for the request times of the resident process. Absent: no file. */
	timingsPath?: string;
	/** Abort signal that kills the driver child. */
	signal?: AbortSignal;
}

/** Result of one host session. */
export interface SessionOutput {
	/** Host start-up baseline of the session, in milliseconds. */
	startupMs: number;
	/** Milliseconds of the session start event, or `null` when the session sent none. */
	sessionStartMs: number | null;
	/** One observation per turn. */
	observations: TurnObservation[];
}

/** Environment variables of the request time log. */
function timingsEnv(input: SessionInput): Record<string, string> {
	return input.timingsPath === undefined
		? {}
		: { VAULTWIRE_MEMORY_TIMINGS: input.timingsPath };
}

/** Executable named `name` that runs `node`, so the process table shows the host name. */
async function hostExecutable(
	folder: string,
	name: "claude" | "codex",
): Promise<string[]> {
	await mkdir(folder, { recursive: true });
	const path = join(folder, name);
	if (process.platform === "darwin") {
		await symlink(await nodePath(), path).catch(() => {});
		return [path, HOST_DRIVER];
	}
	// Node renames its main thread on Linux, so a shell script named after the host stays the
	// parent of the driver, as in the package bundle tests.
	await writeFile(
		path,
		`#!/bin/sh\n"${await nodePath()}" "${HOST_DRIVER}" "$1"\n`,
	);
	await chmod(path, 0o755);
	return [path];
}

/** Absolute path of the `node` executable on `PATH`. */
async function nodePath(): Promise<string> {
	const { stdout } = await run("node", ["-p", "process.execPath"]);
	return stdout.trim();
}

/** Codex tool use ID of one shell step. */
function toolUseId(step: TurnStep): string {
	return `exec-${step.kind}-${step.turn.index}`;
}

/**
 * Codex rollout of the session `sessionId`: its first line, then the exit code of each shell
 * step. A real rollout gets each code before the hook event of its command. The plain command of
 * each second turn has no code, as in a rollout that Codex did not write in time.
 */
function rolloutText(sessionId: string, steps: TurnStep[]): string {
	const lines: unknown[] = [
		{ type: "session_meta", payload: { id: sessionId } },
	];
	for (const step of steps)
		if (
			step.kind === "test" ||
			(step.kind === "bash" && step.turn.index % 2 === 0)
		)
			lines.push({
				type: "event_msg",
				payload: {
					type: "item_completed",
					item: {
						type: "CommandExecution",
						id: toolUseId(step),
						exit_code: step.kind === "test" ? 1 : 0,
					},
				},
			});
	return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}

/** Run one Claude Code or Codex session through the fake host parent. */
async function runHookHost(
	input: SessionInput,
	host: "claude" | "codex",
): Promise<SessionOutput> {
	const { isolated, bundles } = input;
	const sessionId = randomUUID();
	const cwd = isolated.repositories.alpha;
	const transcriptPath =
		host === "claude"
			? join(isolated.hostConfig, "projects", "-measure", `${sessionId}.jsonl`)
			: join(
					isolated.hostConfig,
					"sessions",
					"2026",
					"12",
					"13",
					`rollout-2026-12-13T00-00-00-${sessionId}.jsonl`,
				);
	await mkdir(join(transcriptPath, ".."), { recursive: true });
	const steps = input.turns.flatMap((turn) => turnSteps(input, turn));
	await writeFile(
		transcriptPath,
		host === "claude" ? "" : rolloutText(sessionId, steps),
	);
	/** Common fields of every hook payload of `turn`. */
	const common = (turn: FixtureTurn) => ({
		session_id: sessionId,
		cwd,
		transcript_path: transcriptPath,
		...(host === "codex"
			? {
					turn_id: `turn-${turn.index}`,
					model: "fixture",
					permission_mode: "default",
				}
			: { prompt_id: `prompt-${turn.index}` }),
	});
	const planSteps: DriverPlan["steps"] = [];
	if (input.sessionStart !== false)
		planSteps.push({
			kind: "hook",
			event: "SessionStart",
			payload: {
				session_id: sessionId,
				cwd,
				transcript_path: transcriptPath,
				hook_event_name: "SessionStart",
				source: "startup",
				...(host === "codex"
					? { model: "fixture", permission_mode: "default" }
					: {}),
			},
		});
	/** Step of `event` with the calls and commands that the package hooks give for it. */
	const eventStep = (
		event: string,
		turn: FixtureTurn,
		fields: Record<string, unknown>,
	): EventStep => {
		const payload = { ...common(turn), hook_event_name: event, ...fields };
		return { kind: "event", ...eventCalls(host, event, payload), payload };
	};
	for (const step of steps) {
		if (step.kind === "pause") planSteps.push(pauseStep(isolated, step.gap));
		else if (step.kind === "prompt")
			planSteps.push({
				...eventStep("UserPromptSubmit", step.turn, {
					prompt: step.turn.fixture.prompt,
				}),
				recall: true,
			});
		else if (step.kind === "test" || step.kind === "bash")
			planSteps.push({
				...eventStep(
					host === "claude" && step.kind === "test"
						? "PostToolUseFailure"
						: "PostToolUse",
					step.turn,
					{
						tool_name: "Bash",
						tool_input: {
							command: step.kind === "test" ? step.command : PLAIN_COMMAND,
						},
						...(host === "claude"
							? step.kind === "test"
								? { is_interrupt: false, error: `Exit code 1\n${step.output}` }
								: {
										tool_response: {
											stdout: PLAIN_OUTPUT,
											interrupted: false,
										},
									}
							: {
									tool_response:
										step.kind === "test" ? step.output : PLAIN_OUTPUT,
									tool_use_id: toolUseId(step),
								}),
					},
				),
				recall: step.kind === "test",
			});
		else if (step.kind === "propose")
			planSteps.push({
				kind: "tool",
				name: "memory_propose",
				arguments: turnCandidate(step.turn),
			});
		else if (step.kind === "recall")
			planSteps.push({
				kind: "tool",
				name: "memory_recall",
				recall: true,
				arguments: { query: step.query },
			});
		else
			planSteps.push(eventStep("Stop", step.turn, { stop_hook_active: false }));
	}
	const plan: DriverPlan = {
		host,
		hookPath: bundles.hook ?? "",
		mcpPath: bundles.mcp ?? null,
		steps: planSteps,
		paceMs: RECALL_PACE_MS,
	};
	const planPath = join(
		isolated.root,
		"plans",
		`${host}-${input.session}.json`,
	);
	await mkdir(join(isolated.root, "plans"), { recursive: true });
	await writeFile(planPath, JSON.stringify(plan));
	const [command, ...prefix] = await hostExecutable(
		join(isolated.root, "host-bin"),
		host,
	);
	const { stdout } = await run(command ?? "", [...prefix, planPath], {
		cwd,
		env: {
			...memoryEnv(isolated, input.worker),
			...timingsEnv(input),
			...(host === "claude"
				? { CLAUDE_CONFIG_DIR: isolated.hostConfig }
				: { CODEX_HOME: isolated.hostConfig }),
		},
		maxBuffer: 64 * 1024 * 1024,
		timeout: 20 * 60_000,
		signal: input.signal,
	});
	const result = JSON.parse(stdout) as DriverResult;
	const offset = input.sessionStart === false ? 0 : 1;
	/** Whether one driver result is missing, or is a hook or an event that did not end with status 0. */
	const failedStep = (measured: DriverResult["results"][number] | undefined) =>
		measured === undefined ||
		(measured.kind !== "tool" && measured.status !== 0);
	const sessionFailures = result.results
		.slice(0, offset)
		.filter(failedStep).length;
	// A pause has no driver result.
	const measuredSteps = steps.filter((step) => step.kind !== "pause");
	const outcomes = measuredSteps.map((step, position): StepOutcome => {
		const measured = result.results[position + offset];
		const output = measured?.output ?? "";
		const failed = failedStep(measured);
		if (step.kind === "propose" || step.kind === "recall") {
			let parsed: unknown = null;
			try {
				parsed = output === "" ? null : JSON.parse(output);
			} catch {
				parsed = null;
			}
			return {
				latencyMs: measured?.doneMs ?? 0,
				firstOutputMs: measured?.firstOutputMs ?? null,
				notice: false,
				result: parsed,
				failed,
			};
		}
		const { context, notice } = hookContext(output);
		return {
			latencyMs: measured?.doneMs ?? 0,
			firstOutputMs: measured?.firstOutputMs ?? null,
			context,
			notice,
			failed,
		};
	});
	return {
		startupMs: result.startupMs,
		sessionStartMs: offset === 0 ? null : (result.results[0]?.doneMs ?? null),
		observations: observe(
			host,
			input.session,
			measuredSteps,
			outcomes,
			sessionFailures,
			result.startupMs,
		),
	};
}

/** Text of the content blocks of a changed Pi tool result, or `undefined` for no change. */
function blockText(content: unknown): string | undefined {
	return Array.isArray(content)
		? content.map((block) => (block as { text?: string }).text ?? "").join("\n")
		: undefined;
}

/** Run one Pi session through the fake Pi host. */
async function runPiHost(input: SessionInput): Promise<SessionOutput> {
	const { isolated, bundles } = input;
	const steps = input.turns.flatMap((turn) => turnSteps(input, turn));
	const planSteps: PiPlan["steps"] =
		input.sessionStart === false
			? []
			: [
					{
						kind: "event",
						name: "session_start",
						event: { reason: "startup" },
					},
				];
	/** Position of the result of each measured turn step. A pause has no result. */
	const positions: number[] = [];
	let pauses = 0;
	for (const step of steps) {
		if (step.kind === "pause") {
			planSteps.push(pauseStep(isolated, step.gap));
			pauses += 1;
			continue;
		}
		if (step.kind === "prompt") {
			planSteps.push({
				kind: "event",
				name: "input",
				event: { source: "interactive" },
			});
			positions.push(planSteps.length - pauses);
			planSteps.push({
				kind: "event",
				name: "before_agent_start",
				recall: true,
				event: { messageType: "user", prompt: step.turn.fixture.prompt },
			});
			continue;
		}
		positions.push(planSteps.length - pauses);
		if (step.kind === "test" || step.kind === "bash")
			planSteps.push({
				kind: "event",
				name: "tool_result",
				recall: step.kind === "test",
				event: {
					toolName: "bash",
					input: {
						command: step.kind === "test" ? step.command : PLAIN_COMMAND,
					},
					isError: step.kind === "test",
					content: [
						{
							type: "text",
							text: step.kind === "test" ? step.output : PLAIN_OUTPUT,
						},
					],
					structuredContent: { exit_code: step.kind === "test" ? 1 : 0 },
				},
			});
		else if (step.kind === "propose")
			planSteps.push({
				kind: "tool",
				name: "memory_propose",
				arguments: turnCandidate(step.turn),
			});
		else if (step.kind === "recall")
			planSteps.push({
				kind: "tool",
				name: "memory_recall",
				recall: true,
				arguments: { query: step.query },
			});
		else
			planSteps.push({
				kind: "event",
				name: "agent_settled",
				event: { aborted: false },
			});
	}
	planSteps.push({
		kind: "event",
		name: "session_shutdown",
		event: { reason: "quit" },
	});
	const plan: PiPlan = {
		extensionPath: bundles.extension ?? "",
		cwd: isolated.repositories.alpha,
		sessionId: randomUUID(),
		sessionDir: join(isolated.hostConfig, "sessions"),
		steps: planSteps,
		paceMs: RECALL_PACE_MS,
		printMode: input.piPrintMode ?? false,
	};
	const planPath = join(isolated.root, "plans", `pi-${input.session}.json`);
	await mkdir(join(isolated.root, "plans"), { recursive: true });
	await writeFile(planPath, JSON.stringify(plan));
	const { stdout } = await run("node", [PI_DRIVER, planPath], {
		cwd: isolated.repositories.alpha,
		env: { ...memoryEnv(isolated, input.worker), ...timingsEnv(input) },
		maxBuffer: 64 * 1024 * 1024,
		timeout: 20 * 60_000,
		signal: input.signal,
	});
	const result = JSON.parse(stdout) as PiResult;
	const mapped = new Set(positions);
	const sessionFailures = result.results.filter(
		(measured, position) => !mapped.has(position) && measured.failed,
	).length;
	const measuredSteps = steps.filter((step) => step.kind !== "pause");
	const outcomes = measuredSteps.map((step, index): StepOutcome => {
		const measured = result.results[positions[index] ?? -1];
		const failed = measured === undefined || measured.failed;
		let parsed: {
			results?: Array<{
				message?: { content?: unknown };
				content?: unknown;
			} | null>;
			result?: unknown;
			notices?: unknown[];
		} = {};
		try {
			parsed = JSON.parse(measured?.output ?? "{}");
		} catch {
			parsed = {};
		}
		const notice = (parsed.notices ?? []).length > 0;
		if (step.kind === "propose" || step.kind === "recall")
			return {
				latencyMs: measured?.doneMs ?? 0,
				firstOutputMs: null,
				notice,
				result: parsed.result ?? null,
				failed,
			};
		const content = (parsed.results ?? [])
			.map((item) => item?.message?.content ?? blockText(item?.content))
			.find((value) => typeof value === "string") as string | undefined;
		return {
			latencyMs: measured?.doneMs ?? 0,
			firstOutputMs: content === undefined ? null : (measured?.doneMs ?? 0),
			context: content,
			notice,
			failed,
		};
	});
	return {
		startupMs: result.startupMs,
		sessionStartMs:
			input.sessionStart === false ? null : (result.results[0]?.doneMs ?? null),
		observations: observe(
			"pi",
			input.session,
			measuredSteps,
			outcomes,
			sessionFailures,
			result.startupMs,
		),
	};
}

/** Run one host session and return its observations. */
export function runHostSession(input: SessionInput): Promise<SessionOutput> {
	return input.host === "pi"
		? runPiHost(input)
		: runHookHost(input, input.host);
}
