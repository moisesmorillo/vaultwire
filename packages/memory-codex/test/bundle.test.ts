import { execFileSync, spawnSync } from "node:child_process";
import { chmod, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeRepository, tempDir } from "@vaultwire/memory-core/testing";
import { describe, expect, it } from "vitest";

/** Root folder of this package, which is also the Codex plugin root. */
const pluginRoot = fileURLToPath(new URL("../", import.meta.url));

/** Exact `node` executable. */
const NODE = execFileSync("node", ["-p", "process.execPath"], {
	encoding: "utf8",
}).trim();

/** Fake Codex parent script. */
const FAKE_CODEX = join(pluginRoot, "test/fixtures/fake-codex.mjs");

/** One step of the fake Codex parent: `node <args>` with input text or lines. */
interface Step {
	args: string[];
	input?: string;
	lines?: string[];
	responses?: number;
}

/** Environment of every bundle run: a scratch memory home and no other user state. */
function bundleEnv(home: string): NodeJS.ProcessEnv {
	return { PATH: process.env.PATH, VAULTWIRE_MEMORY_HOME: home };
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
async function underCodex(steps: Step[], home: string) {
	const [command, ...prefix] = await codexExecutable();
	const result = spawnSync(
		command ?? "",
		[...prefix, JSON.stringify({ steps })],
		{ encoding: "utf8", timeout: 60_000, env: bundleEnv(home) },
	);
	expect(result.status).toBe(0);
	return JSON.parse(result.stdout) as {
		results: Array<{ status: number | null; stdout: string }>;
	};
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

/** `UserPromptSubmit` input of the Codex 0.175.0 shape in `cwd`. */
function promptInput(cwd: string) {
	return {
		session_id: "01a27070-89f7-7832-a0d6-6b45c63c89dd",
		turn_id: "01a27070-8f51-7021-993c-f5daccfde345",
		transcript_path: "/nowhere/rollout.jsonl",
		cwd,
		hook_event_name: "UserPromptSubmit",
		model: "fixture",
		permission_mode: "default",
		prompt: "fix parseRemote",
	};
}

describe("bundles under node", () => {
	it("exits 0 with no output for empty or malformed hook input", async () => {
		const home = await tempDir();
		const { results } = await underCodex(
			[hookStep("Stop", ""), hookStep("UserPromptSubmit", "{")],
			home,
		);
		for (const result of results)
			expect(result).toEqual({ status: 0, stdout: "" });
	});

	it("shows the enroll notice with the bundled program in an unbound repository", async () => {
		const home = await tempDir();
		const { path } = await makeRepository();
		const { results } = await underCodex(
			[hookStep("UserPromptSubmit", promptInput(path))],
			home,
		);
		expect(results[0]?.status).toBe(0);
		const output = JSON.parse(results[0]?.stdout ?? "{}");
		expect(output.systemMessage).toContain(
			`node "${join(pluginRoot, "dist/cli.js")}" enroll`,
		);
	});

	it("lets the MCP bundle find the session that a hook of the same Codex process stored", async () => {
		const home = await tempDir();
		const { path } = await makeRepository();
		const { results } = await underCodex(
			[
				hookStep("UserPromptSubmit", promptInput(path)),
				{
					args: [join(pluginRoot, "dist/mcp.js")],
					lines: [
						rpc(1, "initialize", {
							protocolVersion: "2025-06-18",
							capabilities: {},
							clientInfo: { name: "codex-mcp-client", version: "0.175.0" },
						}),
						rpc(undefined, "notifications/initialized"),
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
		const replies = (results[1]?.stdout ?? "")
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as Record<string, unknown>);
		const tools = replies.find((reply) => reply.id === 2)?.result as {
			tools: Array<{ name: string }>;
		};
		expect(tools.tools.map((tool) => tool.name).sort()).toEqual([
			"memory_propose",
			"memory_recall",
		]);
		const call = replies.find((reply) => reply.id === 3)?.result as {
			content: Array<{ text: string }>;
		};
		// An unbound repository: the server found the session and its directory.
		expect(JSON.parse(call.content[0]?.text ?? "{}")).toEqual({
			status: "refused",
			reason: "memory_unavailable",
		});
	});
});
