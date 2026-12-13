import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { type HookEnvironment, handleHook } from "@memory-codex/hooks";
import { readProjectDirectory } from "@memory-codex/project-directory";
import { proposeCandidate } from "@vaultwire/memory-core";
import {
	EPOCH,
	enrolledService,
	MEMORY_A,
	makeRepository,
	recallReply,
	tempDir,
	testRuntime,
} from "@vaultwire/memory-core/testing";
import { describe, expect, it } from "vitest";

/** Codex session ID of the fixture session. */
const SESSION_ID = "01a27070-89f7-7832-a0d6-6b45c63c89dd";

/** Codex turn ID of the fixture turn. */
const TURN_ID = "01a27070-8f51-7021-993c-f5daccfde345";

/** Session key of the fixture Codex process. */
const KEY = "codex-4242";

/** Enroll command that the fixture plugin names. */
const ENROLL = 'node "/opt/plugin/dist/cli.js" enroll';
/** Flush command that the fixture plugin names. */
const FLUSH = 'node "/opt/plugin/dist/cli.js" flush';

/** Hook standard input of `event` in `cwd` with `fields`, in the Codex 0.175.0 shape. */
function payload(
	event: string,
	cwd: string,
	fields: Record<string, unknown> = {},
): string {
	return JSON.stringify({
		session_id: SESSION_ID,
		turn_id: TURN_ID,
		transcript_path: "/nowhere/rollout.jsonl",
		cwd,
		hook_event_name: event,
		model: "fixture",
		permission_mode: "default",
		...fields,
	});
}

/** Codex home with one rollout file that holds `items`, as `[tool_use_id, exit_code]`. */
async function codexHome(items: Array<[string, number]>) {
	const home = await tempDir();
	const directory = join(home, "sessions", "2026", "12", "13");
	await mkdir(directory, { recursive: true });
	const transcript = join(directory, "rollout-fixture.jsonl");
	await writeFile(
		transcript,
		`${items
			.map(([id, code]) =>
				JSON.stringify({
					type: "event_msg",
					payload: {
						type: "item_completed",
						item: { type: "CommandExecution", id, exit_code: code },
					},
				}),
			)
			.join("\n")}\n`,
	);
	return { home, transcript };
}

/** Hook environment of the fixture session. */
function environment(
	runtime: HookEnvironment["runtime"],
	overrides: Partial<HookEnvironment> = {},
): HookEnvironment {
	return {
		runtime,
		session: { ok: true, key: KEY },
		startedAt: performance.now(),
		enrollCommand: ENROLL,
		flushCommand: FLUSH,
		codexHome: "/nowhere",
		...overrides,
	};
}

/** Candidate that cites one observed test command. */
function testCandidate(command: string, outcome: "pass" | "fail") {
	return {
		schema_version: 1,
		kind: "procedure",
		condition: "When the Codex hook wrapper changes",
		learning: "Run the package tests before the commit.",
		evidence: [{ type: "test", command, outcome, observation: "Observed." }],
		source: "packages/memory-codex/src/hooks.ts",
		recalled_ids: [],
	};
}

describe("handleHook input rules", () => {
	it("gives no output for malformed input, an unknown event or a mismatched event", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		const env = environment(runtime);
		expect(await handleHook("UserPromptSubmit", "{", env)).toBeUndefined();
		expect(
			await handleHook("PreCompact", payload("PreCompact", path), env),
		).toBeUndefined();
		expect(
			await handleHook(
				"Stop",
				payload("UserPromptSubmit", path, { prompt: "x" }),
				env,
			),
		).toBeUndefined();
	});

	it("does nothing without a session key", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		expect(
			await handleHook(
				"UserPromptSubmit",
				payload("UserPromptSubmit", path, { prompt: "fix parseRemote" }),
				environment(runtime, {
					session: { ok: false, reason: "codex_process" },
				}),
			),
		).toBeUndefined();
	});
});

describe("handleHook in an unbound repository", () => {
	it("shows the enroll notice with the core command once per session", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		const input = payload("UserPromptSubmit", path, {
			prompt: "fix parseRemote",
		});
		const first = await handleHook(
			"UserPromptSubmit",
			input,
			environment(runtime),
		);
		expect(first?.systemMessage).toContain(`\`${ENROLL}\``);
		expect(first?.hookSpecificOutput).toEqual({
			hookEventName: "UserPromptSubmit",
			additionalContext: first?.systemMessage,
		});
		expect(
			await handleHook("UserPromptSubmit", input, environment(runtime)),
		).toBeUndefined();
	});
});

describe("handleHook in a bound repository", () => {
	it("injects the recalled reference block and records the project directory", async () => {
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
		const output = await handleHook(
			"UserPromptSubmit",
			payload("UserPromptSubmit", repository.path, {
				prompt: "why does parseRemote fail",
			}),
			environment(runtime),
		);
		expect(output?.systemMessage).toBeUndefined();
		expect(output?.hookSpecificOutput?.additionalContext).toContain(
			"Check the insteadOf rule.",
		);
		expect(await readProjectDirectory(runtime, KEY, SESSION_ID)).toBe(
			repository.path,
		);
		expect(
			await readProjectDirectory(
				runtime,
				KEY,
				"01a27070-0000-7000-8000-000000000000",
			),
		).toBeUndefined();
	});

	it("gives no context within the recall budget when the service hangs", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => ({ hang: true }),
		});
		const started = performance.now();
		const output = await handleHook(
			"UserPromptSubmit",
			payload("UserPromptSubmit", repository.path, {
				prompt: "why does parseRemote fail",
			}),
			environment(runtime, { startedAt: started }),
		);
		expect(output).toBeUndefined();
		expect(performance.now() - started).toBeLessThan(1_000);
	});

	it("observes shell outcomes from the rollout, so test evidence stages, and Stop reports the results", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
			"POST /memory/v1/capture": () => ({
				status: 200,
				body: { result: "created", memory_id: MEMORY_A, etag: `"${EPOCH}.1"` },
			}),
		});
		const rollout = await codexHome([
			["exec-pass", 0],
			["exec-fail", 1],
			["exec-masked", 0],
		]);
		const env = environment(runtime, { codexHome: rollout.home });
		await handleHook(
			"UserPromptSubmit",
			payload("UserPromptSubmit", repository.path, { prompt: "add the hook" }),
			env,
		);
		/** One `PostToolUse` call for `command` with `id`. */
		const post = (command: string, id: string, tool = "Bash") =>
			handleHook(
				"PostToolUse",
				payload("PostToolUse", repository.path, {
					tool_name: tool,
					tool_input: { command },
					tool_response: "",
					tool_use_id: id,
					transcript_path: rollout.transcript,
				}),
				env,
			);
		expect(await post("bun run test", "exec-pass")).toBeUndefined();
		await post("bun run lint", "exec-fail");
		await post("bun run e2e || true", "exec-masked");
		await post("bun run build", "exec-absent");
		await post("bun run check", "exec-pass", "apply_patch");
		const context = {
			sessionKey: KEY,
			hostSessionId: SESSION_ID,
			cwd: repository.path,
		};
		/** Status of a proposal that cites `command` with `outcome`. */
		const status = async (command: string, outcome: "pass" | "fail") =>
			(
				await proposeCandidate(
					runtime,
					context,
					testCandidate(command, outcome),
				)
			).status;
		expect(await status("bun run test", "fail")).toBe("rejected");
		expect(await status("bun run e2e || true", "pass")).toBe("rejected");
		expect(await status("bun run build", "pass")).toBe("rejected");
		expect(await status("bun run check", "pass")).toBe("rejected");
		expect(await status("bun run lint", "fail")).toBe("staged");
		expect(await status("bun run test", "pass")).toBe("staged");
		const stop = await handleHook(
			"Stop",
			payload("Stop", repository.path, { stop_hook_active: false }),
			env,
		);
		expect(stop?.systemMessage).toBe("Vaultwire memory: 2 created.");
	});

	it("skips the flush when a Stop hook already continued the turn", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		expect(
			await handleHook(
				"Stop",
				payload("Stop", repository.path, { stop_hook_active: true }),
				environment(runtime),
			),
		).toBeUndefined();
	});

	it("names the core flush command when entries stay staged", async () => {
		const { runtime, repository, service } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
			"POST /memory/v1/capture": () => ({ status: 429 }),
		});
		const rollout = await codexHome([["exec-pass", 0]]);
		const env = environment(runtime, { codexHome: rollout.home });
		await handleHook(
			"UserPromptSubmit",
			payload("UserPromptSubmit", repository.path, { prompt: "add the hook" }),
			env,
		);
		await handleHook(
			"PostToolUse",
			payload("PostToolUse", repository.path, {
				tool_name: "Bash",
				tool_input: { command: "bun run test" },
				tool_response: "",
				tool_use_id: "exec-pass",
				transcript_path: rollout.transcript,
			}),
			env,
		);
		await proposeCandidate(
			runtime,
			{ sessionKey: KEY, hostSessionId: SESSION_ID, cwd: repository.path },
			testCandidate("bun run test", "pass"),
		);
		const stop = await handleHook(
			"Stop",
			payload("Stop", repository.path, { stop_hook_active: false }),
			env,
		);
		expect(stop?.systemMessage).toContain(`\`${FLUSH}\``);
		expect(
			service.seen.some((request) => request.path.endsWith("/capture")),
		).toBe(true);
	});

	it("never writes the rollout content to the memory home", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const rollout = await codexHome([["exec-pass", 0]]);
		const secretLine = JSON.stringify({
			payload: { text: "SECRET-exec-pass" },
		});
		await writeFile(
			rollout.transcript,
			`${secretLine}\n${await readFile(rollout.transcript, "utf8")}`,
		);
		const env = environment(runtime, { codexHome: rollout.home });
		await handleHook(
			"UserPromptSubmit",
			payload("UserPromptSubmit", repository.path, { prompt: "add the hook" }),
			env,
		);
		await handleHook(
			"PostToolUse",
			payload("PostToolUse", repository.path, {
				tool_name: "Bash",
				tool_input: { command: "bun run test" },
				tool_response: "",
				tool_use_id: "exec-pass",
				transcript_path: rollout.transcript,
			}),
			env,
		);
		const { spawnSync } = await import("node:child_process");
		const grep = spawnSync(
			"grep",
			[
				"-r",
				"-l",
				"SECRET",
				runtime.directories.state,
				runtime.directories.config,
			],
			{ encoding: "utf8" },
		);
		expect(grep.stdout).toBe("");
		expect(grep.status).toBe(1);
	});
});
