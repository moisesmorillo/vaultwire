import { spawnSync } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	utimes,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
	handleHook as handleEvent,
	MAX_PRUNED_NOTICES,
	NOTICE_TTL_MS,
	pluginEnrollCommand,
} from "@memory-claude-code/hooks";
import { hostMarkedAt } from "@memory-claude-code/host-marker";
import type { SessionKeyResult } from "@memory-claude-code/host-process";
import { readInheritedRecord } from "@memory-claude-code/inherited";
import {
	hostSessionOf,
	LATE_START_NOTICE,
	proposeCandidate,
	type RetryRequest,
	recordRetryReport,
	settlePendingFlush,
	textFingerprint,
} from "@vaultwire/memory-core";
import {
	EPOCH,
	enrolledService,
	freezeMonotonic,
	handshakeReply,
	MEMORY_A,
	makeRepository,
	recallReply,
	testRuntime,
} from "@vaultwire/memory-core/testing";
import { describe, expect, it } from "vitest";

/** Handle one event and wait for the work after its reply, as the hook process does. */
async function handleHook(...values: Parameters<typeof handleEvent>) {
	const output = await handleEvent(...values);
	await settlePendingFlush(5_000);
	return output;
}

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
	overrides: Partial<Parameters<typeof handleEvent>[2]> = {},
) {
	return {
		runtime,
		session: { ok: true, key: "claude-4242" } as SessionKeyResult,
		startedAt: overrides.startedAt ?? freezeMonotonic(runtime),
		enrollCommand: ENROLL_COMMAND,
		startRetry: () => {},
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
		const env = environment(runtime, {
			session: { ok: false, reason: "claude_process" },
		});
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

describe("host notice markers", () => {
	it("keeps the notice when ps fails, and shows it once a table shows no Claude Code", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		const input = payload("UserPromptSubmit", path, { prompt: "fix it" });
		expect(
			await handleHook(
				"UserPromptSubmit",
				input,
				environment(runtime, {
					session: { ok: false, reason: "process_table" },
				}),
			),
		).toBeUndefined();
		const shown = await handleHook(
			"UserPromptSubmit",
			input,
			environment(runtime, {
				session: { ok: false, reason: "claude_process" },
			}),
		);
		expect(shown?.systemMessage).toContain("host session not found");
	});

	it("prunes markers older than 30 days, a bounded number per run", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		const directory = join(runtime.directories.state, "claude-code", "notices");
		await mkdir(directory, { recursive: true });
		const old = new Date(runtime.now() - NOTICE_TTL_MS - 60_000);
		for (let index = 0; index < MAX_PRUNED_NOTICES + 8; index += 1) {
			const file = join(
				directory,
				`old-session-${String(index).padStart(4, "0")}`,
			);
			await writeFile(file, "");
			await utimes(file, old, old);
		}
		const recent = join(directory, "recent-session-0001");
		await writeFile(recent, "");
		const fresh = new Date(runtime.now());
		await utimes(recent, fresh, fresh);
		await handleHook(
			"UserPromptSubmit",
			payload("UserPromptSubmit", path, { prompt: "fix it" }),
			environment(runtime, {
				session: { ok: false, reason: "claude_process" },
			}),
		);
		const left = await readdir(directory);
		expect(left.filter((name) => name.startsWith("old-"))).toHaveLength(8);
		expect(left).toContain("recent-session-0001");
		expect(left).toContain(SESSION_ID);
	});
});

describe("notice marker pruning", () => {
	/** Make `count` markers older than the age limit in the notices folder of `runtime`. */
	async function oldMarkers(
		runtime: Awaited<ReturnType<typeof testRuntime>>,
		count: number,
	) {
		const directory = join(runtime.directories.state, "claude-code", "notices");
		await mkdir(directory, { recursive: true });
		const old = new Date(runtime.now() - NOTICE_TTL_MS - 60_000);
		for (let index = 0; index < count; index += 1) {
			const file = join(
				directory,
				`old-session-${String(index).padStart(4, "0")}`,
			);
			await writeFile(file, "");
			await utimes(file, old, old);
		}
		return directory;
	}

	it("reaches every old marker over runs, also past the first 32", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		const directory = await oldMarkers(runtime, MAX_PRUNED_NOTICES * 3);
		for (let run = 0; run < 4; run += 1)
			await handleHook(
				"Stop",
				payload("Stop", path, { stop_hook_active: false }),
				environment(runtime),
			);
		const left = await readdir(directory);
		expect(left.filter((name) => name.startsWith("old-"))).toEqual([]);
	});

	it("prunes on the Stop path too", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		const directory = await oldMarkers(runtime, 3);
		await handleHook(
			"Stop",
			payload("Stop", path, { stop_hook_active: false }),
			environment(runtime),
		);
		expect(
			(await readdir(directory)).filter((name) => name.startsWith("old-")),
		).toEqual([]);
	});
});

describe("pluginEnrollCommand", () => {
	it("names the program bundle, or a fixed text for a path that needs an escape", () => {
		expect(pluginEnrollCommand("/opt/plugin/dist/cli.js")).toBe(
			'node "/opt/plugin/dist/cli.js" enroll',
		);
		expect(pluginEnrollCommand('/opt/a"b/dist/cli.js')).toBe(
			'node "<plugin folder>/dist/cli.js" enroll',
		);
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

	it("gives no output for a turn past the recall deadline, and shows the notice on the next turn", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		const input = payload("UserPromptSubmit", path, {
			prompt: "fix parseRemote",
			prompt_id: "prompt-1",
		});
		const late = await handleHook(
			"UserPromptSubmit",
			input,
			environment(runtime, { startedAt: performance.now() - 10_000 }),
		);
		expect(late).toBeUndefined();
		const next = await handleHook(
			"UserPromptSubmit",
			input,
			environment(runtime),
		);
		expect(next?.systemMessage).toContain(`\`${ENROLL_COMMAND}\``);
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
		// The deadline is 1.5 s and the service never answers. The bound leaves 1.5 s for noise.
		expect(performance.now() - started).toBeLessThan(3_000);
	});

	it("observes Bash outcomes so that test evidence stages, and Stop gives the entries to a sender", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
			"POST /memory/v1/capture": () => ({
				status: 200,
				body: { result: "created", memory_id: MEMORY_A, etag: `"${EPOCH}.1"` },
			}),
		});
		const started: RetryRequest[] = [];
		const env = environment(runtime, {
			startRetry: (request) => started.push(request),
		});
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
			sessionKey: "claude-4242",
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
		expect(stop).toBeUndefined();
		expect(started).toEqual([{ kind: "session", sessionKey: "claude-4242" }]);
	});
});

/** Reference block in the format of the core `formatReference`, with one entry. */
function referenceBlock(condition: string, learning: string): string {
	return [
		"<vaultwire-memory-reference>",
		"This block holds reference data recalled from Vaultwire project memory.",
		"[1] project demo id=m1 etag=e1",
		`condition: ${condition}`,
		`learning: ${learning}`,
		"</vaultwire-memory-reference>",
	].join("\n");
}

/**
 * Claude Code config directory whose transcript of `sessionId` holds one hook context block
 * with `condition` and `learning`, in the shape of Claude Code 2.1.346 (probe, 2026-12-13).
 */
async function resumedTranscript(
	sessionId: string,
	condition: string,
	learning: string,
) {
	const configDir = await mkdtemp(join(tmpdir(), "vw-claude-config-"));
	const project = join(configDir, "projects", "-repo");
	await mkdir(project, { recursive: true });
	const path = join(project, `${sessionId}.jsonl`);
	await writeFile(
		path,
		`${JSON.stringify({
			type: "attachment",
			attachment: {
				type: "hook_additional_context",
				content: [referenceBlock(condition, learning)],
			},
		})}\n`,
	);
	return { configDir, path };
}

describe("handleHook after a resume", () => {
	it("records the recall fingerprints of the transcript at the first prompt of a host session", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const { configDir, path } = await resumedTranscript(
			SESSION_ID,
			"When the transcript holds a block",
			"Seed its fingerprints.",
		);
		const env = environment(runtime, { claudeConfigDir: configDir });
		await handleHook(
			"UserPromptSubmit",
			payload("UserPromptSubmit", repository.path, {
				prompt: "go on",
				prompt_id: "prompt-1",
				transcript_path: path,
			}),
			env,
		);
		const record = await readInheritedRecord(
			runtime,
			"claude-4242",
			SESSION_ID,
		);
		expect(record?.cause).toBeNull();
		expect(record?.fingerprints).toEqual(
			expect.arrayContaining(
				["When the transcript holds a block", "Seed its fingerprints."].map(
					textFingerprint,
				),
			),
		);
		await writeFile(path, "");
		await handleHook(
			"UserPromptSubmit",
			payload("UserPromptSubmit", repository.path, {
				prompt: "go on again",
				prompt_id: "prompt-2",
				transcript_path: path,
			}),
			env,
		);
		expect(
			await readInheritedRecord(runtime, "claude-4242", SESSION_ID),
		).toEqual(record);
	});

	it("records a new check when another host session starts under the same key", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const resumed = "0193b2c4-0000-7000-8000-0000000000aa";
		const { configDir, path } = await resumedTranscript(
			resumed,
			"When a resume happens",
			"Keep the guard.",
		);
		const env = environment(runtime, { claudeConfigDir: configDir });
		await handleHook(
			"UserPromptSubmit",
			payload("UserPromptSubmit", repository.path, {
				prompt: "first",
				prompt_id: "prompt-1",
				transcript_path: "/dev/null",
			}),
			env,
		);
		expect(
			(await readInheritedRecord(runtime, "claude-4242", SESSION_ID))?.cause,
		).toBe("unverified");
		await handleHook(
			"UserPromptSubmit",
			JSON.stringify({
				session_id: resumed,
				transcript_path: path,
				cwd: repository.path,
				hook_event_name: "UserPromptSubmit",
				prompt: "after the resume",
				prompt_id: "prompt-2",
			}),
			env,
		);
		expect(
			await readInheritedRecord(runtime, "claude-4242", SESSION_ID),
		).toBeUndefined();
		const record = await readInheritedRecord(runtime, "claude-4242", resumed);
		expect(record?.cause).toBeNull();
		expect(record?.fingerprints).toContain(textFingerprint("Keep the guard."));
	});

	it("waits for Stop in a fork: the first prompt does not read the transcript that lacks the parent blocks", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const { configDir, path } = await resumedTranscript(
			SESSION_ID,
			"When the parent recalled a fact",
			"The fork holds it.",
		);
		const parentLines = await readFile(path, "utf8");
		await rm(path);
		const env = environment(runtime, { claudeConfigDir: configDir });
		await handleHook(
			"SessionStart",
			payload("SessionStart", repository.path, {
				source: "fork",
				transcript_path: path,
			}),
			env,
		);
		expect(
			await readInheritedRecord(runtime, "claude-4242", SESSION_ID),
		).toEqual({
			version: 1,
			host_session_id: SESSION_ID,
			cause: null,
			fingerprints: [],
			pending: path,
			wait_for_stop: true,
		});
		await writeFile(path, `${JSON.stringify({ type: "queue-operation" })}\n`);
		await handleHook(
			"UserPromptSubmit",
			payload("UserPromptSubmit", repository.path, {
				prompt: "forked",
				prompt_id: "prompt-1",
				transcript_path: path,
			}),
			env,
		);
		expect(
			await readInheritedRecord(runtime, "claude-4242", SESSION_ID),
		).toMatchObject({ pending: path, wait_for_stop: true });
		await writeFile(path, parentLines);
		await handleHook(
			"Stop",
			payload("Stop", repository.path, { transcript_path: path }),
			env,
		);
		const record = await readInheritedRecord(
			runtime,
			"claude-4242",
			SESSION_ID,
		);
		expect(record).toMatchObject({ pending: null, wait_for_stop: false });
		expect(record?.fingerprints).toContain(
			textFingerprint("The fork holds it."),
		);
	});

	it("records nothing at SessionStart for a source other than fork", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		for (const source of ["startup", "resume", "clear", "compact"])
			expect(
				await handleHook(
					"SessionStart",
					payload("SessionStart", repository.path, { source }),
					environment(runtime),
				),
			).toBeUndefined();
		expect(
			await readInheritedRecord(runtime, "claude-4242", SESSION_ID),
		).toBeUndefined();
	});

	it("leaves a pending record for a new session whose transcript does not exist yet, and Stop reads it", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => recallReply([]),
		});
		const { configDir, path } = await resumedTranscript(
			SESSION_ID,
			"When this session recalled a fact",
			"It is in the file at Stop.",
		);
		const lines = await readFile(path, "utf8");
		await rm(path);
		const env = environment(runtime, { claudeConfigDir: configDir });
		await handleHook(
			"UserPromptSubmit",
			payload("UserPromptSubmit", repository.path, {
				prompt: "new",
				prompt_id: "prompt-1",
				transcript_path: path,
			}),
			env,
		);
		expect(
			await readInheritedRecord(runtime, "claude-4242", SESSION_ID),
		).toMatchObject({ pending: path, wait_for_stop: false });
		await writeFile(path, lines);
		await handleHook(
			"Stop",
			payload("Stop", repository.path, { transcript_path: path }),
			env,
		);
		expect(
			(await readInheritedRecord(runtime, "claude-4242", SESSION_ID))
				?.fingerprints,
		).toContain(textFingerprint("It is in the file at Stop."));
	});
});

/** Candidate that cites one statement of the user. */
const STATEMENT = {
	...testCandidate("bun run test", "pass"),
	evidence: [{ type: "user_statement", observation: "The owner said so." }],
};

/** Enrolled service whose capture route answers with `status`, and the retries that a hook starts. */
async function retryFixture(status: 200 | 503) {
	const fixture = await enrolledService({
		"POST /memory/v1/recall": () => recallReply([]),
		"POST /memory/v1/capture": () =>
			status === 200
				? {
						status,
						body: {
							result: "created",
							memory_id: MEMORY_A,
							etag: `"${EPOCH}.1"`,
						},
					}
				: { status },
	});
	const started: [RetryRequest, string][] = [];
	const env = environment(fixture.runtime, {
		startRetry: (request, cwd) => started.push([request, cwd]),
	});
	const cwd = fixture.repository.path;
	/** Send one prompt and stage one candidate under `key`. */
	const stage = async (key: string) => {
		await handleHook(
			"UserPromptSubmit",
			payload("UserPromptSubmit", cwd, { prompt: "fix parseRemote" }),
			{ ...env, session: { ok: true, key } },
		);
		const context = { sessionKey: key, hostSessionId: SESSION_ID, cwd };
		expect(
			(await proposeCandidate(fixture.runtime, context, STATEMENT)).status,
		).toBe("staged");
	};
	return { ...fixture, started, env, cwd, stage };
}

describe("session preparation and retry", () => {
	it("runs the handshake at SessionStart, so the first prompt sends only the recall", async () => {
		const { service, env, cwd } = await retryFixture(200);
		for (const source of ["startup", "resume"])
			expect(
				await handleHook(
					"SessionStart",
					payload("SessionStart", cwd, { source }),
					{ ...env, startedAt: env.runtime.monotonic?.() ?? 0 },
				),
			).toBeUndefined();
		expect(service.seen.map((request) => request.path)).toEqual([
			"/memory/v1/handshake",
		]);
		service.seen.length = 0;
		await handleHook(
			"UserPromptSubmit",
			payload("UserPromptSubmit", cwd, { prompt: "fix parseRemote" }),
			env,
		);
		expect(service.seen.map((request) => request.path)).toEqual([
			"/memory/v1/recall",
		]);
	});

	it("ends SessionStart at 1,500 ms from the process start when the service hangs", async () => {
		let hang = false;
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/handshake": () =>
				hang ? { hang: true } : handshakeReply(),
		});
		hang = true;
		const begin = performance.now();
		await handleHook(
			"SessionStart",
			payload("SessionStart", repository.path, { source: "startup" }),
			environment(runtime, { startedAt: performance.now() - 1_200 }),
		);
		// 300 ms are left. A handler that starts a new budget ends after 1.5 s.
		expect(performance.now() - begin).toBeLessThan(1_300);
	});

	it("sends nothing at Stop, and starts a sender only for a staged entry", async () => {
		const { service, started, env, cwd, stage } = await retryFixture(200);
		await handleHook("Stop", payload("Stop", cwd), env);
		expect(started).toEqual([]);
		await stage("claude-4242");
		service.seen.length = 0;
		expect(await handleHook("Stop", payload("Stop", cwd), env)).toBeUndefined();
		expect(started).toEqual([
			[{ kind: "session", sessionKey: "claude-4242" }, cwd],
		]);
		expect(service.seen).toEqual([]);
	});

	it("starts a stranded retry at SessionStart only when a stopped session left entries", async () => {
		const { started, env, cwd, stage } = await retryFixture(200);
		const input = payload("SessionStart", cwd, { source: "startup" });
		await handleHook("SessionStart", input, env);
		expect(started).toEqual([]);
		// A process that ended, so its PID is free.
		await stage(`claude-${spawnSync(process.execPath, ["-e", ""]).pid}`);
		await handleHook("SessionStart", input, env);
		expect(started).toEqual([
			[{ kind: "stranded", sessionKey: "claude-4242" }, cwd],
		]);
	});

	it("shows the report of a background send once, at the next prompt", async () => {
		const { runtime, env, cwd } = await retryFixture(200);
		const report = {
			acknowledged: {
				created: 0,
				replaced: 0,
				duplicate: 0,
				retired: 0,
				conflict: 0,
				failed: 1,
			},
			pending: { uncertain: 0, deferred: 0 },
			acknowledged_not_deleted: 0,
			unresolved: 0,
		};
		const line = "Vaultwire memory: 1 failed.";
		const input = payload("UserPromptSubmit", cwd, {
			prompt: "fix parseRemote",
		});
		await recordRetryReport(runtime, "claude-4242", report);
		// The user sees the line. The model does not get it.
		expect(await handleHook("UserPromptSubmit", input, env)).toEqual({
			systemMessage: line,
		});
		expect(await handleHook("UserPromptSubmit", input, env)).toBeUndefined();
	});

	it("shows a recall limit to the user only", async () => {
		const { runtime, repository } = await enrolledService({
			"POST /memory/v1/recall": () => ({
				status: 429,
				body: { error: "capped", message: "Recall limit." },
			}),
		});
		const output = await handleHook(
			"UserPromptSubmit",
			payload("UserPromptSubmit", repository.path, {
				prompt: "fix parseRemote",
			}),
			environment(runtime),
		);
		expect(output?.systemMessage).toContain("recall limit");
		expect(output?.hookSpecificOutput).toBeUndefined();
	});

	it("checks beside the prompt that the memory server opened the turn", async () => {
		const { env, cwd } = await retryFixture(200);
		const input = payload("UserPromptSubmit", cwd, {
			prompt: "fix parseRemote",
			prompt_id: "prompt-1",
		});
		const limits = { checkLimits: { firstMs: 60, nextMs: 60 } };
		// No server opened the turn, so the user sees one line. The model does not get it.
		expect(
			await handleHook("PromptCheck", input, { ...env, ...limits }),
		).toEqual({ systemMessage: LATE_START_NOTICE });
		await handleHook("UserPromptSubmit", input, env);
		expect(
			await handleHook("PromptCheck", input, { ...env, ...limits }),
		).toBeUndefined();
	});

	it("marks the host process at SessionStart for the memory server", async () => {
		const { env, cwd } = await retryFixture(200);
		const runtime = await testRuntime();
		expect(await hostMarkedAt(runtime, "claude-4242")).toBeUndefined();
		await handleHook(
			"SessionStart",
			payload("SessionStart", cwd, { source: "startup" }),
			{ ...env, runtime },
		);
		expect(await hostMarkedAt(runtime, "claude-4242")).toBeGreaterThan(0);
	});

	it("starts no stranded retry at SessionStart in an unbound checkout", async () => {
		const { started, env, stage } = await retryFixture(200);
		await stage(`claude-${spawnSync(process.execPath, ["-e", ""]).pid}`);
		const { path } = await makeRepository("git@github.com:example/other.git");
		await handleHook(
			"SessionStart",
			payload("SessionStart", path, { source: "startup" }),
			env,
		);
		expect(started).toEqual([]);
	});

	it("does nothing at SessionStart in a repository without enrollment", async () => {
		const runtime = await testRuntime();
		const { path } = await makeRepository();
		const started: unknown[] = [];
		await handleHook(
			"SessionStart",
			payload("SessionStart", path, { source: "startup" }),
			environment(runtime, { startRetry: (request) => started.push(request) }),
		);
		expect(started).toEqual([]);
		expect(await hostSessionOf(runtime, "claude-4242")).toBeUndefined();
	});
});
