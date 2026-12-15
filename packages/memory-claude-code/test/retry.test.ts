import { execFileSync, spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	automaticRecall,
	proposeCandidate,
	stagedSessionKeys,
} from "@vaultwire/memory-core";
import {
	EPOCH,
	enrolledService,
	type FakeReply,
	FIXTURE_ACCESS,
	FIXTURE_REFRESH,
	freezeMonotonic,
	MEMORY_A,
	processEnvironment,
	recallReply,
} from "@vaultwire/memory-core/testing";
import { describe, expect, it, vi } from "vitest";

/** Root folder of this package, which holds the built bundles. */
const pluginRoot = fileURLToPath(new URL("../", import.meta.url));

/** Retry bundle that the hook starts. */
const RETRY = join(pluginRoot, "dist/retry.js");

/** Learning text of the fixture candidate, to search for outside the staging store. */
const LEARNING = "The detached process sends what the hook left.";

/** Longest wait for a real process, in milliseconds. No assertion depends on the duration. */
const WAIT = { timeout: 20_000, interval: 25 };

/** Capture reply that creates the memory after `delayMs`. */
const created = (delayMs = 0): FakeReply => ({
	status: 200,
	delayMs,
	body: { result: "created", memory_id: MEMORY_A, etag: `"${EPOCH}.1"` },
});

/** Run `command` and resolve with its standard output when it ends. */
function run(
	command: string,
	args: string[],
	env: NodeJS.ProcessEnv,
	cwd: string,
): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, { cwd, env });
		let output = "";
		child.stdout.on("data", (chunk: Buffer) => {
			output += chunk.toString("utf8");
		});
		child.on("error", reject);
		child.on("close", () => resolve(output));
	});
}

/** PIDs of the live retry processes for `key`. */
function retryPids(key: string): number[] {
	return execFileSync("ps", ["-Ao", "pid=,command="], { encoding: "utf8" })
		.split("\n")
		.filter((line) => line.includes(`${RETRY} session ${key}`))
		.map((line) => Number.parseInt(line, 10));
}

/** Text of every file below `directory`, by path. */
async function fileTexts(directory: string): Promise<Map<string, string>> {
	const entries = await readdir(directory, {
		recursive: true,
		withFileTypes: true,
	});
	const texts = new Map<string, string>();
	for (const entry of entries) {
		const path = join(entry.parentPath, entry.name);
		if (entry.isFile()) texts.set(path, await readFile(path, "utf8"));
	}
	return texts;
}

/** Enrolled service with one staged entry under `key`, and the environment of a real process. */
async function stagedFixture(key: string, capture: () => FakeReply) {
	const fixture = await enrolledService({
		"POST /memory/v1/recall": () => recallReply([]),
		"POST /memory/v1/capture": capture,
	});
	const { runtime, repository, service } = fixture;
	const context = {
		sessionKey: key,
		hostSessionId: "0193b2c4-0000-7000-8000-000000000001",
		cwd: repository.path,
	};
	await automaticRecall(runtime, {
		...context,
		turnId: "turn-1",
		prompt: "check parseRemote",
		startedAt: freezeMonotonic(runtime),
	});
	const staged = await proposeCandidate(runtime, context, {
		schema_version: 1,
		kind: "procedure",
		condition: "When a Stop hook leaves an entry",
		learning: LEARNING,
		evidence: [{ type: "user_statement", observation: "The owner said so." }],
		source: "packages/memory-claude-code/src/retry-main.ts",
		recalled_ids: [],
	});
	expect(staged.status).toBe("staged");
	return {
		runtime,
		context,
		env: {
			PATH: process.env.PATH,
			...(await processEnvironment(runtime)),
		} as NodeJS.ProcessEnv,
		/** Operation keys of the capture requests, in order. */
		keys: () =>
			service.seen
				.filter((request) => request.path === "/memory/v1/capture")
				.map((request) => (request.body as { key: string }).key),
	};
}

describe("detached retry process", { timeout: 60_000 }, () => {
	it("outlives Claude Code, sends the entry with its first key, shows no secret, and ends", async () => {
		// The fixture stages under the key of the test process, and the fake Claude Code gives
		// that PID as `CLAUDE_PID`, because it is an ancestor of the hook.
		const key = `claude-${process.pid}`;
		let calls = 0;
		const { runtime, context, env, keys } = await stagedFixture(key, () => {
			calls += 1;
			return calls === 1 ? { hang: true } : created(1_000);
		});
		const hook = join(pluginRoot, "dist/hook.js");
		const output = await run(
			"node",
			[
				"-e",
				`const child = require("node:child_process").spawnSync("node", [${JSON.stringify(hook)}, "Stop"], { input: process.env.HOOK_INPUT, encoding: "utf8" }); process.stdout.write(child.stdout);`,
			],
			{
				...env,
				CLAUDE_PID: String(process.pid),
				HOOK_INPUT: JSON.stringify({
					session_id: context.hostSessionId,
					cwd: context.cwd,
					hook_event_name: "Stop",
				}),
			},
			context.cwd,
		);
		// The hook and its parent ended, and the first send had no answer.
		expect(JSON.parse(output).systemMessage).toBe(
			"Vaultwire memory: 1 uncertain.",
		);
		const pids = await vi.waitFor(() => {
			expect(calls).toBe(2);
			const found = retryPids(key);
			expect(found).toHaveLength(1);
			return found;
		}, WAIT);
		const visible = execFileSync(
			"ps",
			["eww", "-o", "command=", "-p", String(pids[0])],
			{ encoding: "utf8" },
		);
		for (const secret of [LEARNING, FIXTURE_ACCESS, FIXTURE_REFRESH])
			expect(visible).not.toContain(secret);
		await vi.waitFor(() => expect(retryPids(key)).toEqual([]), WAIT);
		expect(await stagedSessionKeys(runtime)).toEqual([]);
		expect(new Set(keys()).size).toBe(1);
		expect(keys()).toHaveLength(2);
		const home = env.VAULTWIRE_MEMORY_HOME ?? "";
		for (const [path, text] of await fileTexts(home)) {
			expect(text).not.toContain(LEARNING);
			if (!path.includes("/state/secrets/"))
				expect(text).not.toContain(FIXTURE_ACCESS);
		}
	});

	it("sends one request when two retry processes run together", async () => {
		const key = "claude-4242";
		const { runtime, context, env, keys } = await stagedFixture(key, () =>
			created(1_500),
		);
		/** One retry process for the key. It resolves when the process ends. */
		const retry = () => run("node", [RETRY, "session", key], env, context.cwd);
		expect(await Promise.all([retry(), retry()])).toEqual(["", ""]);
		expect(keys()).toHaveLength(1);
		expect(await stagedSessionKeys(runtime)).toEqual([]);
	});
});
