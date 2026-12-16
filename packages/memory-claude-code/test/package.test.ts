import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HOST_EVENT_TOOL } from "@vaultwire/memory-core";
import { makeRepository, tempDir } from "@vaultwire/memory-core/testing";
import { describe, expect, it } from "vitest";

/** Root folder of this package, which is also the Claude Code plugin root. */
const pluginRoot = fileURLToPath(new URL("../", import.meta.url));

/** Parse one JSON file of the plugin. */
function readJson<T>(path: string): T {
	return JSON.parse(readFileSync(join(pluginRoot, path), "utf8")) as T;
}

/** One command hook entry of `hooks/hooks.json`. */
interface CommandHook {
	type: "command";
	command: string;
	timeout: number;
}

/** One hook entry of `hooks/hooks.json` that calls a tool of the plugin MCP server. */
interface ServerHook {
	type: "mcp_tool";
	server: string;
	tool: string;
	input: Record<string, string>;
	timeout: number;
}

/** Template of the event field `name` in a hook input. */
const template = (name: string) => `$\{${name}}`;

/** Shape of `hooks/hooks.json`: the event map under the top-level `hooks` key. */
interface HooksFile {
	hooks: Record<
		string,
		Array<{ matcher?: string; hooks: Array<CommandHook | ServerHook> }>
	>;
}

/** Exact `node` executable, so a symlink to it can stand in for Claude Code. */
const NODE = execFileSync("node", ["-p", "process.execPath"], {
	encoding: "utf8",
}).trim();

/** Fake Claude Code parent script. */
const FAKE_CLAUDE = join(pluginRoot, "test/fixtures/fake-claude.mjs");

/**
 * Most user turns that the enroll notice test sends before the notice must show. The core keeps
 * the 1,500 ms recall deadline from hook start, also for the local enroll check: a late turn gives
 * no output and leaves the notice unmarked, so a later turn shows it. On a loaded hosted runner
 * the first bundle run can miss the deadline. Later runs start warm.
 */
const MAX_NOTICE_TURNS = 4;

/** Status and standard output of one child process of the fake Claude Code parent. */
interface StepResult {
	/** Exit status, or `null` after a kill. */
	status: number | null;
	/** Standard output text. */
	stdout: string;
	/** Results of the steps of an `attempts` step, up to the first one with output. */
	attempts?: StepResult[];
}

/** Step of the fake Claude Code parent that runs `attempts` in order until one writes output. */
interface Attempts {
	/** Steps to try in order. */
	attempts: Step[];
}

/** One step of the fake Claude Code parent: `node <args>` with input lines or text. */
interface Step {
	args: string[];
	input?: string;
	lines?: string[];
	responses?: number;
}

/** Environment of every bundle run: a scratch memory home and no other user state. */
function bundleEnv(home: string): NodeJS.ProcessEnv {
	return {
		PATH: process.env.PATH,
		VAULTWIRE_MEMORY_HOME: home,
		CLAUDE_CONFIG_DIR: claudeConfigDir(home),
	};
}

/** Claude Code config directory of the bundle processes: a folder in the test home. */
function claudeConfigDir(home: string): string {
	return join(home, "claude-config");
}

/**
 * Run `steps` under a fake Claude Code process: a symlink to `node` named `claude`. Returns
 * the PID of that process and the exit status and output of each step.
 */
async function underClaude(steps: Array<Step | Attempts>, home: string) {
	const bin = await tempDir();
	await symlink(NODE, join(bin, "claude"));
	const result = spawnSync(
		join(bin, "claude"),
		[FAKE_CLAUDE, JSON.stringify({ steps })],
		{ encoding: "utf8", timeout: 60_000, env: bundleEnv(home) },
	);
	expect(result.status).toBe(0);
	return JSON.parse(result.stdout) as { pid: number; results: StepResult[] };
}

/** One hook bundle step for `event` with `payload` on standard input. */
function hookStep(event: string, payload: unknown): Step {
	return {
		args: [join(pluginRoot, "dist/hook.js"), event],
		input: typeof payload === "string" ? payload : JSON.stringify(payload),
	};
}

/**
 * Run the `UserPromptSubmit` hook bundle as an orphan: a shell starts it in the background
 * and exits, so the system adopts it and no Claude Code process stays above it, even when the
 * tests run inside a Claude Code session. Input comes from `<work>/input.json`. Resolves with
 * the exit status text when `<work>/status-<run>` appears.
 */
async function orphanHook(work: string, run: string, home: string) {
	const script = `(sleep 0.5; node "$1" UserPromptSubmit < "$2/input.json" > "$2/out-$3"; echo $? > "$2/status-$3.tmp"; mv "$2/status-$3.tmp" "$2/status-$3") >/dev/null 2>&1 &`;
	spawnSync(
		"/bin/sh",
		["-c", script, "sh", join(pluginRoot, "dist/hook.js"), work, run],
		{ env: bundleEnv(home) },
	);
	const statusPath = join(work, `status-${run}`);
	for (let attempt = 0; attempt < 200; attempt += 1) {
		if (existsSync(statusPath))
			return (await readFile(statusPath, "utf8")).trim();
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error("The orphan hook did not end.");
}

/**
 * `UserPromptSubmit` payload of `sessionId` in `cwd`. With `home`, it names a transcript in the
 * Claude Code config directory of the bundle processes. The caller creates that file.
 */
function promptPayload(cwd: string, sessionId: string, home?: string) {
	return {
		session_id: sessionId,
		...(home === undefined
			? {}
			: {
					transcript_path: join(
						claudeConfigDir(home),
						"projects",
						"-repo",
						`${sessionId}.jsonl`,
					),
				}),
		cwd,
		hook_event_name: "UserPromptSubmit",
		prompt: "fix parseRemote",
		prompt_id: "prompt-1",
	};
}

/** One JSON-RPC request line. */
function rpc(id: number | undefined, method: string, params: unknown = {}) {
	return JSON.stringify({
		jsonrpc: "2.0",
		...(id === undefined ? {} : { id }),
		method,
		params,
	});
}

describe("plugin manifests", () => {
	it("ships a local marketplace that lists this package as the plugin", () => {
		const marketplace = readJson<{
			name: string;
			plugins: Array<{ name: string; source: string }>;
		}>(".claude-plugin/marketplace.json");
		expect(marketplace.name).toBe("vaultwire-local");
		expect(marketplace.plugins).toEqual([
			expect.objectContaining({
				name: readJson<{ name: string }>(".claude-plugin/plugin.json").name,
				source: "./",
			}),
		]);
	});

	it("names the plugin and wraps the hook events in the top-level hooks key", () => {
		expect(readJson<{ name: string }>(".claude-plugin/plugin.json").name).toBe(
			"vaultwire-memory",
		);
		const { hooks } = readJson<HooksFile>("hooks/hooks.json");
		expect(Object.keys(hooks).sort()).toEqual([
			"PostToolUse",
			"PostToolUseFailure",
			"SessionStart",
			"Stop",
			"UserPromptSubmit",
		]);
		expect(hooks.PostToolUse?.[0]?.matcher).toBe("Bash");
		expect(hooks.PostToolUseFailure?.[0]?.matcher).toBe("Bash");
		const server = `plugin:${readJson<{ name: string }>(".claude-plugin/plugin.json").name}:${Object.keys(readJson<{ mcpServers: object }>(".mcp.json").mcpServers)[0]}`;
		const commands: Array<[string, string]> = [];
		for (const [event, groups] of Object.entries(hooks))
			for (const hook of groups.flatMap((group) => group.hooks)) {
				if (hook.type === "command") {
					commands.push([event, hook.command]);
					continue;
				}
				expect(hook).toMatchObject({
					server,
					tool: HOST_EVENT_TOOL,
					timeout: { UserPromptSubmit: 3, PostToolUseFailure: 2 }[event] ?? 1,
				});
				expect(hook.input).toMatchObject({
					hook_event_name: event,
					session_id: template("session_id"),
					cwd: template("cwd"),
					transcript_path: template("transcript_path"),
					prompt_id: template("prompt_id"),
				});
			}
		/** Command line of one hook bundle run. */
		const command = (name: string) =>
			`command -v node >/dev/null 2>&1 && node "\${CLAUDE_PLUGIN_ROOT}/dist/hook.js" ${name} || true`;
		// The host starts the server at launch, so the first event cannot use it.
		expect(commands).toEqual([
			["SessionStart", command("SessionStart")],
			["UserPromptSubmit", command("PromptCheck")],
		]);
	});

	it("ends a hook command with exit 0 when node is not on PATH", async () => {
		const { hooks } = readJson<HooksFile>("hooks/hooks.json");
		const hook = hooks.SessionStart?.[0]?.hooks[0];
		const command = hook?.type === "command" ? hook.command : "";
		expect(command).not.toBe("");
		const result = spawnSync("/bin/sh", ["-c", command], {
			input: "{}",
			encoding: "utf8",
			env: { PATH: "", CLAUDE_PLUGIN_ROOT: pluginRoot },
		});
		expect(result.status).toBe(0);
		expect(result.stdout).toBe("");
		expect(result.stderr).toBe("");
	});

	it("starts the MCP server from the built bundle in the plugin root", () => {
		const { mcpServers } = readJson<{
			mcpServers: Record<string, { command: string; args: string[] }>;
		}>(".mcp.json");
		expect(mcpServers["vaultwire-memory"]).toEqual({
			command: "node",
			args: [`\${CLAUDE_PLUGIN_ROOT}/dist/mcp.js`],
		});
	});

	it("ships the memory-recall skill with its frontmatter", () => {
		const skill = readFileSync(
			join(pluginRoot, "skills/memory-recall/SKILL.md"),
			"utf8",
		);
		expect(skill).toMatch(/^---\nname: memory-recall\ndescription: .+\n---\n/);
	});
});

describe("source imports", () => {
	it("never imports the test-only core export from production source", () => {
		const sourceRoot = join(pluginRoot, "src");
		for (const file of readdirSync(sourceRoot)) {
			const text = readFileSync(join(sourceRoot, file), "utf8");
			expect(text).not.toMatch(/memory-core\/testing|test-fixtures/);
			expect(text).not.toMatch(/from "@memory-core\//);
		}
	});
});

describe("built bundles", () => {
	it("builds the hook, MCP server, program and retry bundles", () => {
		for (const file of ["hook.js", "mcp.js", "cli.js", "retry.js"])
			expect(existsSync(join(pluginRoot, "dist", file))).toBe(true);
	});

	it("shows the enroll notice once under Claude Code, naming the program bundle", async () => {
		const home = await tempDir();
		const { path } = await makeRepository();
		const payload = promptPayload(path, "0193b2c4-0000-7000-8000-000000000003");
		const { results } = await underClaude(
			[
				{
					attempts: Array.from({ length: MAX_NOTICE_TURNS }, () =>
						hookStep("UserPromptSubmit", payload),
					),
				},
				hookStep("UserPromptSubmit", payload),
				hookStep("Stop", "not json"),
			],
			home,
		);
		const [turns, second, broken] = results;
		const attempts = turns?.attempts ?? [];
		const first = attempts.at(-1);
		// Each turn that missed the deadline ended cleanly with no output, and left the notice
		// unmarked, so a later turn of the same session showed it.
		for (const late of attempts.slice(0, -1))
			expect(late).toEqual({ status: 0, stdout: "" });
		expect(first?.status).toBe(0);
		const output = JSON.parse(first?.stdout || "{}") as {
			systemMessage: string;
			hookSpecificOutput: { hookEventName: string; additionalContext: string };
		};
		expect(output.systemMessage).toContain(
			`\`node "${join(pluginRoot, "dist", "cli.js")}" enroll\``,
		);
		expect(output.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
		// The shown notice is marked, so the next turn of the session does not repeat it.
		expect(second).toEqual({ status: 0, stdout: "" });
		expect(broken).toEqual({ status: 0, stdout: "" });
	});

	it("shows the host notice once when no Claude Code process is above the hook", async () => {
		const home = await tempDir();
		const { path } = await makeRepository();
		const work = await tempDir();
		await writeFile(
			join(work, "input.json"),
			JSON.stringify(
				promptPayload(path, "0193b2c4-0000-7000-8000-000000000004"),
			),
		);
		const outputs = [];
		for (const run of ["1", "2"]) {
			const status = await orphanHook(work, run, home);
			expect(status).toBe("0");
			outputs.push(await readFile(join(work, `out-${run}`), "utf8"));
		}
		expect(
			(JSON.parse(outputs[0] ?? "") as { systemMessage: string }).systemMessage,
		).toContain("host session not found");
		expect(outputs[1]).toBe("");
	});

	it("ends with exit 0 and no output when the core throws", async () => {
		const home = join(await tempDir(), "file");
		await writeFile(home, "not a directory");
		const { path } = await makeRepository();
		const { results } = await underClaude(
			[
				hookStep(
					"UserPromptSubmit",
					promptPayload(path, "0193b2c4-0000-7000-8000-000000000005"),
				),
			],
			home,
		);
		expect(results[0]).toEqual({ status: 0, stdout: "" });
	});

	it("shares the session between a hook and the MCP server under one Claude Code process", async () => {
		const home = await tempDir();
		const { path } = await makeRepository();
		const prompt = promptPayload(
			path,
			"0193b2c4-0000-7000-8000-000000000006",
			home,
		);
		const transcript = prompt.transcript_path ?? "";
		await mkdir(dirname(transcript), { recursive: true });
		await writeFile(transcript, "");
		const { results } = await underClaude(
			[
				hookStep("UserPromptSubmit", prompt),
				{
					args: [join(pluginRoot, "dist/mcp.js")],
					lines: [
						rpc(1, "initialize", {
							protocolVersion: "2025-06-18",
							capabilities: {},
							clientInfo: { name: "test", version: "0" },
						}),
						rpc(undefined, "notifications/initialized"),
						rpc(2, "tools/call", {
							name: "memory_propose",
							arguments: { schema_version: 1 },
						}),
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
		const lines = (results[1]?.stdout ?? "").trim().split("\n");
		const replies = lines.map(
			(line) =>
				JSON.parse(line) as {
					id: number;
					result: {
						serverInfo?: { name: string };
						content?: Array<{ text: string }>;
					};
				},
		);
		const byId = new Map(replies.map((reply) => [reply.id, reply.result]));
		expect(byId.get(1)?.serverInfo?.name).toBe("vaultwire-memory");
		expect(JSON.parse(byId.get(2)?.content?.[0]?.text ?? "")).toMatchObject({
			status: "rejected",
			reason: "invalid_candidate",
		});
		expect(JSON.parse(byId.get(3)?.content?.[0]?.text ?? "")).toEqual({
			status: "refused",
			reason: "memory_unavailable",
		});
	});

	it("runs the program bundle with node and prints the usage", () => {
		const result = spawnSync("node", [join(pluginRoot, "dist/cli.js")], {
			encoding: "utf8",
			timeout: 20_000,
			env: bundleEnv("/nonexistent-vaultwire-memory-home"),
		});
		expect(result.status).toBe(2);
		expect(result.stdout).toContain("enroll");
	});
});
