import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { handleHook } from "@memory-claude-code/hooks";
import { proposeCandidate } from "@vaultwire/memory-core";
import {
	EPOCH,
	enrolledService,
	MEMORY_A,
	makeRepository,
	recallReply,
	testRuntime,
} from "@vaultwire/memory-core/testing";
import { describe, expect, it } from "vitest";

/** Host session ID of the fixture Claude Code session. */
const SESSION_ID = "0193b2c4-0000-7000-8000-000000000001";

/** Enroll command that the fixture plugin names. */
const ENROLL_COMMAND = 'node "/opt/plugin/dist/cli.js" enroll';

/** Hook stdin text of `event` with the common fields and `fields`. */
function payload(
	event: string,
	cwd: string,
	fields: Record<string, unknown> = {},
): string {
	return JSON.stringify({
		session_id: SESSION_ID,
		transcript_path: "/dev/null",
		cwd,
		hook_event_name: event,
		...fields,
	});
}

/** Hook environment of the fixture session with `runtime`. */
function environment(
	runtime: Awaited<ReturnType<typeof testRuntime>>,
	overrides: Partial<Parameters<typeof handleHook>[2]> = {},
) {
	return {
		runtime,
		sessionKey: "claude-4242" as string | undefined,
		startedAt: performance.now(),
		enrollCommand: ENROLL_COMMAND,
		...overrides,
	};
}

/** Candidate that cites one observed test command. */
function testCandidate(command: string, outcome: "pass" | "fail") {
	return {
		schema_version: 1,
		kind: "procedure",
		condition: "When the hook wrapper changes",
		learning: "Run the package tests before the commit.",
		evidence: [{ type: "test", command, outcome, observation: "Observed." }],
		source: "packages/memory-claude-code/src/hooks.ts",
		recalled_ids: [],
	};
}

describe("handleHook input rules", () => {
	it("gives no output for malformed JSON, an unknown event or a mismatched event", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		const env = environment(runtime);
		expect(await handleHook("UserPromptSubmit", "{", env)).toBeUndefined();
		expect(
			await handleHook("SessionStart", payload("SessionStart", path), env),
		).toBeUndefined();
		expect(
			await handleHook(
				"UserPromptSubmit",
				payload("Stop", path, { stop_hook_active: false }),
				env,
			),
		).toBeUndefined();
	});

	it("shows one notice per session when no Claude Code process is found", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		const env = environment(runtime, { sessionKey: undefined });
		const input = payload("UserPromptSubmit", path, {
			prompt: "fix parseRemote",
		});
		const first = await handleHook("UserPromptSubmit", input, env);
		expect(first?.systemMessage).toContain("host session not found");
		expect(first?.hookSpecificOutput?.additionalContext).toBe(
			first?.systemMessage,
		);
		expect(await handleHook("UserPromptSubmit", input, env)).toBeUndefined();
		expect(
			await handleHook(
				"Stop",
				payload("Stop", path, { stop_hook_active: false }),
				env,
			),
		).toBeUndefined();
	});

	it("gives no output when a core call throws", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		await writeFile(join(runtime.directories.state), "not a directory");
		expect(
			await handleHook(
				"UserPromptSubmit",
				payload("UserPromptSubmit", path, { prompt: "fix parseRemote" }),
				environment(runtime),
			),
		).toBeUndefined();
	});
});

describe("handleHook in an unbound repository", () => {
	it("shows the enroll notice once per session, to the user and the model", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		const input = payload("UserPromptSubmit", path, {
			prompt: "fix parseRemote",
			prompt_id: "prompt-1",
		});
		const first = await handleHook(
			"UserPromptSubmit",
			input,
			environment(runtime),
		);
		expect(first?.systemMessage).toContain(`\`${ENROLL_COMMAND}\``);
		expect(first?.hookSpecificOutput).toEqual({
			hookEventName: "UserPromptSubmit",
			additionalContext: first?.systemMessage,
		});
		expect(
			await handleHook("UserPromptSubmit", input, environment(runtime)),
		).toBeUndefined();
		expect(
			await handleHook(
				"Stop",
				payload("Stop", path, { stop_hook_active: false }),
				environment(runtime),
			),
		).toBeUndefined();
	});
});

describe("handleHook in a bound repository", () => {
	it("injects the recalled reference block as additional context", async () => {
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
				prompt_id: "prompt-1",
			}),
			environment(runtime),
		);
		expect(output?.systemMessage).toBeUndefined();
		expect(output?.hookSpecificOutput?.hookEventName).toBe("UserPromptSubmit");
		expect(output?.hookSpecificOutput?.additionalContext).toContain(
			"Check the insteadOf rule.",
		);
		expect(output?.hookSpecificOutput?.additionalContext).toContain(MEMORY_A);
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
				prompt_id: "prompt-1",
			}),
			environment(runtime, { startedAt: started }),
		);
		expect(output).toBeUndefined();
		expect(performance.now() - started).toBeLessThan(1_000);
	});

	it("observes Bash outcomes so that test evidence stages, and Stop reports acknowledged results", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
			"POST /memory/v1/capture": () => ({
				status: 200,
				body: { result: "created", memory_id: MEMORY_A, etag: `"${EPOCH}.1"` },
			}),
		});
		const env = environment(runtime);
		await handleHook(
			"UserPromptSubmit",
			payload("UserPromptSubmit", repository.path, {
				prompt: "add the hook wrapper",
				prompt_id: "prompt-1",
			}),
			env,
		);
		expect(
			await handleHook(
				"PostToolUse",
				payload("PostToolUse", repository.path, {
					tool_name: "Bash",
					tool_input: { command: "bun run test" },
					tool_response: { stdout: "ok" },
					tool_use_id: "tool-1",
				}),
				env,
			),
		).toBeUndefined();
		await handleHook(
			"PostToolUseFailure",
			payload("PostToolUseFailure", repository.path, {
				tool_name: "Bash",
				tool_input: { command: "bun run lint" },
				error: "Exit code 1",
				is_interrupt: false,
				tool_use_id: "tool-2",
			}),
			env,
		);
		await handleHook(
			"PostToolUseFailure",
			payload("PostToolUseFailure", repository.path, {
				tool_name: "Bash",
				tool_input: { command: "bun run build" },
				error: "Interrupted",
				is_interrupt: true,
				tool_use_id: "tool-3",
			}),
			env,
		);
		for (const fields of [
			{ tool_name: "Read", tool_input: { command: "bun run e2e" } },
			{ tool_name: "Bash", tool_input: { description: "no command" } },
			{
				tool_name: "Bash",
				tool_input: { command: "bun run e2e", run_in_background: true },
			},
			{
				tool_name: "Bash",
				tool_input: { command: "bun run e2e" },
				tool_response: { backgroundTaskId: "task-1" },
			},
			{
				tool_name: "Bash",
				tool_input: { command: "bun run e2e" },
				tool_response: { interrupted: true },
			},
			{ tool_name: "Bash", tool_input: { command: "bun run e2e | tee x" } },
			{ tool_name: "Bash", tool_input: { command: "bun run e2e || true" } },
		])
			expect(
				await handleHook(
					"PostToolUse",
					payload("PostToolUse", repository.path, {
						tool_use_id: "tool-x",
						...fields,
					}),
					env,
				),
			).toBeUndefined();
		const context = {
			sessionKey: env.sessionKey as string,
			hostSessionId: SESSION_ID,
			cwd: repository.path,
		};
		expect(
			(
				await proposeCandidate(
					runtime,
					context,
					testCandidate("bun run lint", "pass"),
				)
			).status,
		).toBe("rejected");
		expect(
			(
				await proposeCandidate(
					runtime,
					context,
					testCandidate("bun run build", "fail"),
				)
			).status,
		).toBe("rejected");
		expect(
			(
				await proposeCandidate(
					runtime,
					context,
					testCandidate("bun run lint", "fail"),
				)
			).status,
		).toBe("staged");
		expect(
			(
				await proposeCandidate(
					runtime,
					context,
					testCandidate("bun run test", "pass"),
				)
			).status,
		).toBe("staged");
		expect(
			(
				await proposeCandidate(
					runtime,
					context,
					testCandidate("bun run e2e", "pass"),
				)
			).status,
		).toBe("rejected");
		const stop = await handleHook(
			"Stop",
			payload("Stop", repository.path, { stop_hook_active: false }),
			env,
		);
		expect(stop).toEqual({ systemMessage: "Vaultwire memory: 2 created." });
	});
});
