import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmod, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	enrolledService,
	makeRepository,
	tempDir,
} from "@vaultwire/memory-core/testing";
import { describe, expect, it } from "vitest";

/** Root folder of this package, which is also the Codex plugin root. */
const pluginRoot = fileURLToPath(new URL("../", import.meta.url));

/** Exact `node` executable. */
const NODE = execFileSync("node", ["-p", "process.execPath"], {
	encoding: "utf8",
}).trim();

/**
 * Timeout in milliseconds of each bundle test. One test starts a fake Codex parent, a shell and
 * one or more Node bundle processes with `spawnSync`, and the bundles call `ps`. That takes
 * under 1 s locally, but on a hosted runner that runs all workspaces at once, process start-up
 * alone took more than the 5 s vitest default. It matches the `spawnSync` bound in
 * {@link underCodex}; no assertion depends on the duration.
 */
const BUNDLE_RUN_TIMEOUT_MS = 60_000;

/** Fake Codex parent script. */
const FAKE_CODEX = join(pluginRoot, "test/fixtures/fake-codex.mjs");

/**
 * Most user turns that the enroll notice test sends before the notice must show. The core keeps
 * the 1,500 ms recall deadline from hook start, also for the local enroll check: a late turn gives
 * no output and leaves the notice unmarked, so a later turn shows it. On a loaded hosted runner
 * the first bundle run can miss the deadline (OAB-106); later runs start warm.
 */
const MAX_NOTICE_TURNS = 4;

/** Status and standard output of one child process of the fake Codex parent. */
interface StepResult {
	/** Exit status, or `null` after a kill. */
	status: number | null;
	/** Standard output text. */
	stdout: string;
	/** Results of the nested steps. */
	nested?: StepResult[];
	/** Results of the steps of an `attempts` step, up to the first one with output. */
	attempts?: StepResult[];
}

/** One step of the fake Codex parent: `node <args>` with input text or lines. */
interface Step {
	/** Arguments of `node`. */
	args: string[];
	/** Standard input text, closed after the write. */
	input?: string;
	/** Lines to write, response waits, or nested steps that run while the child runs. */
	lines?: Array<string | { awaitResponses: number } | { step: Step }>;
	/** Number of JSON-RPC responses after which the fake parent stops the child. */
	responses?: number;
}

/** Step of the fake Codex parent that runs `attempts` in order until one writes output. */
interface Attempts {
	/** Steps to try in order. */
	attempts: Step[];
}

/**
 * Environment of every bundle run: a scratch memory home, a scratch Codex home, and no other
 * user state. The bundles run with the real 1.5 s recall deadline.
 */
function bundleEnv(home: string): NodeJS.ProcessEnv {
	return {
		PATH: process.env.PATH,
		VAULTWIRE_MEMORY_HOME: home,
		CODEX_HOME: join(home, "codex"),
	};
}

/**
 * Executable named `codex` that runs the fake Codex parent. On macOS, `ps` shows a symlink to
 * `node` by its own name. On Linux, Node renames its main thread, so a shell script named
 * `codex` stays the parent instead, and `ps` shows the script name.
 */
async function codexExecutable(): Promise<string[]> {
	const bin = await tempDir();
	const path = join(bin, "codex");
	if (process.platform === "darwin") {
		await symlink(NODE, path);
		return [path, FAKE_CODEX];
	}
	await writeFile(path, `#!/bin/sh\n"${NODE}" "${FAKE_CODEX}" "$1"\n`);
	await chmod(path, 0o755);
	return [path];
}

/** Run `steps` under a fake Codex process and return the status and output of each step. */
async function underCodex(steps: Array<Step | Attempts>, home: string) {
	const [command, ...prefix] = await codexExecutable();
	const result = spawnSync(
		command ?? "",
		[...prefix, JSON.stringify({ steps })],
		{ encoding: "utf8", timeout: BUNDLE_RUN_TIMEOUT_MS, env: bundleEnv(home) },
	);
	expect(result.status).toBe(0);
	return JSON.parse(result.stdout) as { results: StepResult[] };
}

/** One hook bundle step for `event` with `payload` on standard input. */
function hookStep(event: string, payload: unknown): Step {
	return {
		args: [join(pluginRoot, "dist/hook.js"), event],
		input: typeof payload === "string" ? payload : JSON.stringify(payload),
	};
}

/** One JSON-RPC line. */
function rpc(id: number | undefined, method: string, params: unknown = {}) {
	return JSON.stringify({
		jsonrpc: "2.0",
		...(id === undefined ? {} : { id }),
		method,
		params,
	});
}

/** `UserPromptSubmit` input of the Codex 0.175.0 shape in `cwd`, for turn `turnId`. */
function promptInput(
	cwd: string,
	turnId = "01a27070-8f51-7021-993c-f5daccfde345",
) {
	return {
		session_id: "01a27070-89f7-7832-a0d6-6b45c63c89dd",
		turn_id: turnId,
		transcript_path: "/nowhere/rollout.jsonl",
		cwd,
		hook_event_name: "UserPromptSubmit",
		model: "fixture",
		permission_mode: "default",
		prompt: "fix parseRemote",
	};
}

describe("bundles under node", { timeout: BUNDLE_RUN_TIMEOUT_MS }, () => {
	it("exits 0 with no output for empty or malformed hook input", async () => {
		const home = await tempDir();
		const { results } = await underCodex(
			[hookStep("Stop", ""), hookStep("UserPromptSubmit", "{")],
			home,
		);
		for (const result of results)
			expect(result).toEqual({ status: 0, stdout: "" });
	});

	it("shows the enroll notice once with the bundled program in an unbound repository", async () => {
		const home = await tempDir();
		const { path } = await makeRepository();
		/** Prompt hook step of user turn `index` of one thread. */
		const turn = (index: number) =>
			hookStep("UserPromptSubmit", promptInput(path, `turn-${index}`));
		const { results } = await underCodex(
			[
				{
					attempts: Array.from({ length: MAX_NOTICE_TURNS }, (_, index) =>
						turn(index),
					),
				},
				turn(MAX_NOTICE_TURNS),
			],
			home,
		);
		const attempts = results[0]?.attempts ?? [];
		const shown = attempts.at(-1);
		// Each turn that missed the deadline ended cleanly with no output, and left the notice
		// unmarked, so a later turn of the same thread showed it.
		for (const late of attempts.slice(0, -1))
			expect(late).toEqual({ status: 0, stdout: "" });
		expect(shown?.status).toBe(0);
		const output = JSON.parse(shown?.stdout || "{}");
		expect(output.systemMessage).toContain(
			`node "${join(pluginRoot, "dist/cli.js")}" enroll`,
		);
		// The shown notice is marked, so the next turn of the thread does not repeat it.
		expect(results[1]).toEqual({ status: 0, stdout: "" });
	});

	it("lets the MCP bundle find the thread that a hook of the same Codex process stored", async () => {
		const home = await tempDir();
		const { path } = await makeRepository();
		const { results } = await underCodex(
			[
				{
					args: [join(pluginRoot, "dist/mcp.js")],
					lines: [
						rpc(1, "initialize", {
							protocolVersion: "2025-06-18",
							capabilities: {},
							clientInfo: { name: "codex-mcp-client", version: "0.175.0" },
						}),
						{ awaitResponses: 1 },
						rpc(undefined, "notifications/initialized"),
						{ step: hookStep("UserPromptSubmit", promptInput(path)) },
						rpc(2, "tools/list"),
						rpc(3, "tools/call", {
							name: "memory_recall",
							arguments: { query: "parseRemote" },
						}),
					],
					responses: 3,
				},
			],
			home,
		);
		expect(results[0]?.nested?.[0]?.status).toBe(0);
		const replies = (results[0]?.stdout ?? "")
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as Record<string, unknown>);
		const tools = replies.find((reply) => reply.id === 2)?.result as {
			tools: Array<{ name: string }>;
		};
		expect(tools.tools.map((tool) => tool.name).sort()).toEqual([
			"memory_import",
			"memory_propose",
			"memory_recall",
		]);
		const call = replies.find((reply) => reply.id === 3)?.result as {
			content: Array<{ text: string }>;
		};
		// An unbound repository: the server found the thread and its directory.
		expect(JSON.parse(call.content[0]?.text ?? "{}")).toEqual({
			status: "refused",
			reason: "memory_unavailable",
		});
	});

	it("opens the connection of the only service before the first event", async () => {
		const { service, runtime } = await enrolledService({});
		// The folder of the server holds no checkout, as in Codex.
		const child = spawn(NODE, [join(pluginRoot, "dist/mcp.js")], {
			cwd: pluginRoot,
			env: bundleEnv(dirname(runtime.directories.config)),
			stdio: ["pipe", "ignore", "ignore"],
		});
		try {
			await expect.poll(() => service.seen.length, { timeout: 30_000 }).toBe(1);
			expect(service.seen[0]?.method).toBe("GET");
			expect(service.seen[0]?.headers.authorization).toBeUndefined();
		} finally {
			child.kill("SIGKILL");
		}
	});

	it("handles a prompt event in the MCP bundle, and lists no event tool", async () => {
		const home = await tempDir();
		const { path } = await makeRepository();
		const { results } = await underCodex(
			[
				{
					args: [join(pluginRoot, "dist/mcp.js")],
					lines: [
						rpc(1, "initialize", {
							protocolVersion: "2025-06-18",
							capabilities: {},
							clientInfo: { name: "codex-mcp-client", version: "0.177.4" },
						}),
						{ awaitResponses: 1 },
						rpc(undefined, "notifications/initialized"),
						rpc(2, "tools/list"),
						rpc(3, "tools/call", {
							name: "host_event",
							arguments: promptInput(path),
						}),
					],
					responses: 3,
				},
			],
			home,
		);
		const text = results[0]?.stdout ?? "";
		expect(text).toContain("memory_recall");
		expect(text).not.toContain("host_event");
		// An unbound repository: the server found the Codex process and ran the event.
		expect(text).toContain("enroll");
	});
});
