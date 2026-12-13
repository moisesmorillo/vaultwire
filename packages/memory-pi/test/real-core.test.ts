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
import { afterEach, describe, expect, it } from "vitest";

/** Temporary folders that each test removes after it ends. */
const cleanup: string[] = [];

afterEach(async () => {
	for (const path of cleanup.splice(0))
		await rm(path, { recursive: true, force: true });
});

/** Make one empty temporary folder that the test removes. */
async function tempDir(): Promise<string> {
	const path = await mkdtemp(join(tmpdir(), "vw-memory-pi-"));
	cleanup.push(path);
	return path;
}

/** Make one Git repository with an `origin` remote and one commit, without Git config writes. */
async function unboundRepository(): Promise<string> {
	const path = await tempDir();
	const env = {
		...process.env,
		GIT_AUTHOR_NAME: "Fixture",
		GIT_AUTHOR_EMAIL: "fixture@example.test",
		GIT_COMMITTER_NAME: "Fixture",
		GIT_COMMITTER_EMAIL: "fixture@example.test",
	};
	for (const args of [
		["init", "-q", "-b", "main"],
		["remote", "add", "origin", "git@github.com:example/repo.git"],
		["commit", "-q", "--allow-empty", "-m", "fixture"],
	])
		execFileSync("git", args, { cwd: path, env });
	return path;
}

/**
 * Runtime with temporary directories, a `fetch` that records every call, and a secret store
 * that fails on use. Nothing reaches the network or the user's stores.
 */
async function isolatedRuntime(): Promise<{
	runtime: MemoryRuntime;
	fetches: string[];
}> {
	const fetches: string[] = [];
	const home = await tempDir();
	/** Secret store operation that fails the test path, because an unbound repository needs no token. */
	const refuse = async (): Promise<never> => {
		throw new Error("The secret store must not be used.");
	};
	const runtime: MemoryRuntime = {
		directories: resolveMemoryDirectories({ VAULTWIRE_MEMORY_HOME: home }),
		secrets: { get: refuse, set: refuse, delete: refuse },
		fetch: (async (input: RequestInfo | URL) => {
			fetches.push(String(input));
			throw new Error("No network in tests.");
		}) as unknown as typeof fetch,
		now: () => Date.now(),
		random: (size) => new Uint8Array(size).fill(7),
		openBrowser: async (url) => {
			throw new Error(`No browser in tests: ${url}`);
		},
	};
	return { runtime, fetches };
}

describe("Pi extension with the real core in an unbound repository", () => {
	it("notifies once, refuses the tools, and sends nothing", async () => {
		const cwd = await unboundRepository();
		const { runtime, fetches } = await isolatedRuntime();
		const pi = fakePi();
		registerMemoryExtension(pi, {
			...defaultCore,
			runtime: async () => runtime,
		});
		const ctx = fakeContext("01a27073-fa9b-771d-95ac-4b0cda3ac6b7", cwd);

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
		expect(ctx.notices[0]?.message).toContain("vaultwire-memory enroll");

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
		expect(JSON.parse(proposed?.content[0]?.text ?? "")).toEqual({
			status: "rejected",
			reason: "memory_unavailable",
		});
		const recalled = await pi.tools
			.get("memory_recall")
			?.execute("call-2", { query: "ERR_42" }, undefined, undefined, ctx);
		expect(recalled?.content[0]?.text).toContain("memory_unavailable");

		await pi.emit(
			"tool_result",
			{ toolName: "bash", input: { command: "bun test" }, isError: false },
			ctx,
		);
		await pi.emit("agent_settled", { aborted: false }, ctx);
		await pi.emit("session_shutdown", { reason: "quit" }, ctx);

		expect(ctx.notices).toHaveLength(1);
		expect(fetches).toEqual([]);
	});
});
