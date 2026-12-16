import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultCore } from "@memory-pi/core";
import { registerMemoryExtension } from "@memory-pi/register";
import { fakeContext, fakePi } from "@memory-pi/test-fixtures/fake-pi";
import {
	type MemoryRuntime,
	resolveMemoryDirectories,
} from "@vaultwire/memory-core";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Temporary folders that each test removes after it ends. */
const cleanup: string[] = [];

afterEach(async () => {
	vi.unstubAllEnvs();
	for (const path of cleanup.splice(0))
		await rm(path, { recursive: true, force: true });
});

/** Make one empty temporary folder that the test removes. */
async function tempDir(): Promise<string> {
	const path = await mkdtemp(join(tmpdir(), "vw-memory-pi-"));
	cleanup.push(path);
	return path;
}

/**
 * Git environment of the test: no global or system config and a temporary `HOME`, so no Git
 * config of the user changes what the core sees.
 */
function isolatedGitEnv(home: string): Record<string, string> {
	return {
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_NOSYSTEM: "1",
		HOME: home,
		GIT_AUTHOR_NAME: "Fixture",
		GIT_AUTHOR_EMAIL: "fixture@example.test",
		GIT_COMMITTER_NAME: "Fixture",
		GIT_COMMITTER_EMAIL: "fixture@example.test",
	};
}

/** Make one Git repository with an `origin` remote and one commit, without Git config writes. */
async function unboundRepository(home: string): Promise<string> {
	const path = await tempDir();
	const env = { ...process.env, ...isolatedGitEnv(home) };
	for (const args of [
		["init", "-q", "-b", "main"],
		["remote", "add", "origin", "git@github.com:example/repo.git"],
		["commit", "-q", "--allow-empty", "-m", "fixture"],
	])
		execFileSync("git", args, { cwd: path, env });
	return path;
}

/** Calls that the isolated runtime recorded. Each list must stay empty in an unbound repository. */
interface RuntimeCalls {
	/** URLs passed to `fetch`. */
	fetches: string[];
	/** Secret store operations and accounts. */
	secrets: string[];
	/** URLs passed to `openBrowser`. */
	browsers: string[];
}

/**
 * Runtime with temporary directories that records every `fetch`, secret store and browser
 * call. `fetch` fails, so nothing reaches the network, the user's stores or a browser.
 */
async function isolatedRuntime(): Promise<{
	runtime: MemoryRuntime;
	calls: RuntimeCalls;
}> {
	const calls: RuntimeCalls = { fetches: [], secrets: [], browsers: [] };
	const home = await tempDir();
	const runtime: MemoryRuntime = {
		directories: resolveMemoryDirectories({ VAULTWIRE_MEMORY_HOME: home }),
		secrets: {
			/** Record one secret read and find nothing. */
			get: async (account) => {
				calls.secrets.push(`get:${account}`);
				return undefined;
			},
			/** Record one secret write. */
			set: async (account) => {
				calls.secrets.push(`set:${account}`);
			},
			/** Record one secret delete. */
			delete: async (account) => {
				calls.secrets.push(`delete:${account}`);
				return false;
			},
		},
		fetch: (async (input: RequestInfo | URL) => {
			calls.fetches.push(String(input));
			throw new Error("No network in tests.");
		}) as unknown as typeof fetch,
		now: () => Date.now(),
		random: (size) => new Uint8Array(size).fill(7),
		openBrowser: async (url) => {
			calls.browsers.push(url);
		},
	};
	return { runtime, calls };
}

describe("Pi extension with the real core in an unbound repository", () => {
	it("notifies once, refuses the tools, and sends nothing", async () => {
		const home = await tempDir();
		for (const [name, value] of Object.entries(isolatedGitEnv(home)))
			vi.stubEnv(name, value);
		const cwd = await unboundRepository(home);
		const { runtime, calls } = await isolatedRuntime();
		const pi = fakePi();
		registerMemoryExtension(pi, {
			...defaultCore,
			runtime: async () => runtime,
		});
		const ctx = fakeContext("01a27073-fa9b-771d-95ac-4b0cda3ac6b7", { cwd });

		const first = await pi.emit(
			"before_agent_start",
			{ messageType: "user", prompt: "fix ERR_42 in src/app.ts" },
			ctx,
		);
		const second = await pi.emit(
			"before_agent_start",
			{ messageType: "user", prompt: "again ERR_42" },
			ctx,
		);
		expect(first).toBeUndefined();
		expect(second).toBeUndefined();
		expect(ctx.notices).toHaveLength(1);
		expect(ctx.notices[0]?.message).toContain(defaultCore.enrollCommand);
		expect(defaultCore.enrollCommand).toMatch(/^node ".*\/cli\.js" enroll$/);

		const proposed = await pi.tools.get("memory_propose")?.execute(
			"call-1",
			{
				schema_version: 1,
				kind: "convention",
				condition: "When a Pi hook needs the session",
				learning: "Hash the Pi session ID into the local session key.",
				evidence: [
					{ type: "user_statement", observation: "The owner confirmed it." },
				],
				source: "packages/memory-pi/src/context.ts",
				recalled_ids: [],
			},
			undefined,
			undefined,
			ctx,
		);
		expect(proposed).toEqual({
			content: [
				{
					type: "text",
					text: '{"status":"rejected","reason":"memory_unavailable"}',
				},
			],
			details: {},
			isError: true,
		});
		const recalled = await pi.tools
			.get("memory_recall")
			?.execute("call-2", { query: "ERR_42" }, undefined, undefined, ctx);
		expect(recalled).toEqual({
			content: [
				{
					type: "text",
					text: '{"status":"refused","reason":"memory_unavailable"}',
				},
			],
			details: {},
			isError: true,
		});

		await pi.emit(
			"tool_result",
			{ toolName: "bash", input: { command: "bun test" }, isError: false },
			ctx,
		);
		await pi.emit("agent_settled", { aborted: false }, ctx);
		await pi.emit("session_shutdown", { reason: "quit" }, ctx);

		expect(ctx.notices).toHaveLength(1);
		expect(calls).toEqual({ fetches: [], secrets: [], browsers: [] });
	});
});

describe("readiness of the production core", () => {
	it("starts one timer that does not keep the process, and none after a stop", async () => {
		const home = await tempDir();
		vi.stubEnv("VAULTWIRE_MEMORY_HOME", home);
		const timers = vi.spyOn(globalThis, "setInterval");
		try {
			const open = defaultCore.readiness(await defaultCore.runtime());
			open.start(home);
			expect(timers).toHaveBeenCalledTimes(1);
			const timer = timers.mock.results[0]?.value as NodeJS.Timeout;
			expect(timer.hasRef()).toBe(false);
			open.stop();
			const ended = defaultCore.readiness(await defaultCore.runtime());
			// The preparation of a short session can end after its shutdown.
			ended.stop();
			ended.start(home);
			expect(timers).toHaveBeenCalledTimes(1);
		} finally {
			timers.mockRestore();
		}
	});
});
