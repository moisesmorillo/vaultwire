import {
	CLAUDE_REQUIRED_FLAGS,
	CODEX_REQUIRED_FLAGS,
	claudeArgs,
	claudeMcpConfig,
	claudeProjectFolder,
	claudeSettings,
	codexAnswer,
	codexArgs,
	isolationGap,
	PI_REQUIRED_FLAGS,
	piArgs,
	SMOKE_ENV_KEYS,
	smokeEnv,
} from "@worker-tooling/memory-measure/smoke-isolation";
import { describe, expect, it } from "vitest";

/** Memory variables of one smoke host run, as the harness passes them. */
const MEMORY = {
	VAULTWIRE_MEMORY_HOME: "/tmp/vw/memory",
	VAULTWIRE_MEMORY_SECRET_STORE: "file",
	NODE_EXTRA_CA_CERTS: "/tmp/vw/ca.pem",
};

describe("cross-host smoke isolation", () => {
	it("passes only allow-listed variables of the user environment", () => {
		const env = smokeEnv(
			{
				PATH: "/usr/bin",
				HOME: "/home/owner",
				USER: "owner",
				LANG: "C.UTF-8",
				TMPDIR: "/tmp",
				ANTHROPIC_API_KEY: "sk-not-passed",
				GITHUB_TOKEN: "not-passed",
				CLAUDE_CONFIG_DIR: "/home/owner/.claude",
				NODE_OPTIONS: "--require /home/owner/hook.js",
			},
			MEMORY,
		);
		expect(Object.keys(env).sort()).toEqual(
			[
				"ENABLE_CLAUDEAI_MCP_SERVERS",
				"HOME",
				"LANG",
				"NODE_EXTRA_CA_CERTS",
				"PATH",
				"TMPDIR",
				"USER",
				"VAULTWIRE_MEMORY_HOME",
				"VAULTWIRE_MEMORY_SECRET_STORE",
			].sort(),
		);
		expect(env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe("false");
		expect(SMOKE_ENV_KEYS).toEqual(["PATH", "HOME", "USER", "LANG", "TMPDIR"]);
	});

	it("keeps the user HOME and PATH when the memory variables carry their own", () => {
		const env = smokeEnv(
			{ PATH: "/usr/bin", HOME: "/home/owner" },
			{ ...MEMORY, HOME: "/tmp/vw/home", PATH: "/tmp/vw/bin" },
		);
		expect(env.HOME).toBe("/home/owner");
		expect(env.PATH).toBe("/usr/bin");
		expect(env.VAULTWIRE_MEMORY_HOME).toBe("/tmp/vw/memory");
	});

	it("drops an allow-listed variable that the user environment does not set", () => {
		const env = smokeEnv({ PATH: "/usr/bin", HOME: "/home/owner" }, MEMORY);
		expect("USER" in env).toBe(false);
		expect("TMPDIR" in env).toBe(false);
	});

	it("starts Claude Code with no user settings, hooks, plugins, MCP servers or connectors", () => {
		const args = claudeArgs({
			prompt: "Synthetic prompt.",
			pluginDir: "/tmp/vw/claude-plugin",
			mcpConfigPath: "/tmp/vw/mcp.json",
			settingsPath: "/tmp/vw/settings.json",
		});
		expect(args.slice(0, 2)).toEqual(["-p", "Synthetic prompt."]);
		/** Value that follows `flag` in the arguments. */
		const after = (flag: string) => args[args.indexOf(flag) + 1];
		expect(after("--setting-sources")).toBe("");
		expect(after("--settings")).toBe("/tmp/vw/settings.json");
		expect(args).toContain("--strict-mcp-config");
		expect(after("--mcp-config")).toBe("/tmp/vw/mcp.json");
		expect(after("--plugin-dir")).toBe("/tmp/vw/claude-plugin");
		expect(args).toContain("--disable-slash-commands");
		// The memory MCP server reads the session transcript before it stages a candidate, so
		// Claude Code must write it.
		expect(args).not.toContain("--no-session-persistence");
		expect(after("--tools")).toBe("");
		expect(after("--allowedTools")).toBe(
			"mcp__vaultwire-memory__memory_propose,mcp__vaultwire-memory__memory_recall",
		);
		expect(args.join(" ")).not.toMatch(/dangerously|bypassPermissions/);
	});

	it("gives file and shell tools only to a natural session, with the same isolation", () => {
		const paths = {
			prompt: "Synthetic prompt.",
			pluginDir: "/tmp/vw/claude-plugin",
			mcpConfigPath: "/tmp/vw/mcp.json",
			settingsPath: "/tmp/vw/settings.json",
		};
		const claude = claudeArgs({ ...paths, work: true }).join(" ");
		expect(claude).toContain("ToolSearch");
		expect(claude).toContain("Bash(bun *)");
		expect(claude).toContain("--strict-mcp-config");
		expect(claude).toContain("--setting-sources");
		expect(claude).not.toMatch(/dangerously|bypassPermissions/);
		const piPaths = {
			prompt: "Synthetic prompt.",
			extensionPath: "/tmp/vw/pi/extension.js",
			work: true,
		};
		const pi = piArgs({ ...piPaths, workSkill: "/tmp/vw/pi/skills" }).join(" ");
		const plain = piArgs(piPaths);
		expect(plain).not.toContain("--skill");
		expect(plain.join(" ")).toContain("read,bash,edit,write,memory_propose");
		expect(pi).toContain("--no-skills");
		expect(pi).toContain("--skill /tmp/vw/pi/skills");
		expect(pi).toContain("read,bash,edit,write,memory_propose");
		const codex = codexArgs({
			prompt: "Synthetic prompt.",
			hookPath: "/tmp/vw/hook.js",
			mcpPath: "/tmp/vw/mcp.js",
			mcpEnv: {},
			work: true,
		});
		expect(codex[codex.indexOf("--sandbox") + 1]).toBe("workspace-write");
		expect(codex).toContain("--ignore-user-config");
	});

	it("writes settings that turn off claude.ai connectors and an MCP config with only memory", () => {
		expect(claudeSettings()).toEqual({ disableClaudeAiConnectors: true });
		expect(claudeMcpConfig("/tmp/vw/claude-plugin/dist/mcp.js")).toEqual({
			mcpServers: {
				"vaultwire-memory": {
					command: "node",
					args: ["/tmp/vw/claude-plugin/dist/mcp.js"],
				},
			},
		});
	});

	it("starts Pi with only the memory extension and no discovery", () => {
		const args = piArgs({
			prompt: "Synthetic prompt.",
			extensionPath: "/tmp/vw/pi/extension.js",
		});
		for (const flag of [
			"-p",
			"--no-session",
			"--no-extensions",
			"--no-mcp",
			"--no-skills",
			"--no-prompt-templates",
			"--no-context-files",
			"--no-themes",
			"--no-approve",
		])
			expect(args, flag).toContain(flag);
		expect(args[args.indexOf("-e") + 1]).toBe("/tmp/vw/pi/extension.js");
		expect(args[args.indexOf("--tools") + 1]).toBe(
			"memory_propose,memory_recall",
		);
		expect(args.at(-2)).toBe("--");
		expect(args.at(-1)).toBe("Synthetic prompt.");
	});

	it("finds the isolation flags that a host help text lacks", () => {
		const claudeHelp = CLAUDE_REQUIRED_FLAGS.join("\n");
		expect(isolationGap("claude", claudeHelp)).toEqual([]);
		expect(
			isolationGap("claude", claudeHelp.replace("--strict-mcp-config", "")),
		).toEqual(["--strict-mcp-config"]);
		const piHelp = PI_REQUIRED_FLAGS.join("\n");
		expect(isolationGap("pi", piHelp)).toEqual([]);
		expect(isolationGap("pi", piHelp.replace("--no-extensions", ""))).toEqual([
			"--no-extensions",
		]);
	});

	it("matches whole option tokens, not text inside a longer option", () => {
		const piHelp = [
			...PI_REQUIRED_FLAGS.filter((flag) => flag !== "--extension"),
			"--no-extensions, -ne  Disable extension discovery",
		].join("\n");
		expect(isolationGap("pi", piHelp)).toEqual(["--extension"]);
		const claudeHelp = [
			...CLAUDE_REQUIRED_FLAGS.filter(
				(flag) => flag !== "--mcp-config" && flag !== "--settings",
			),
			"--strict-mcp-config  Only use MCP servers",
			"--settings-file <path>",
		].join("\n");
		expect(isolationGap("claude", claudeHelp)).toEqual([
			"--settings",
			"--mcp-config",
		]);
	});

	it("accepts the option forms of real help texts", () => {
		const help = [
			"  --extension, -e <path>         Load an extension file",
			"  --allowedTools, --allowed-tools <tools...>",
			"  --tools <tools...>  Built-in tools",
			"  --setting-sources <sources>  Comma-separated list",
			"  --no-session   Don't save session (ephemeral)",
		].join("\n");
		const missing = isolationGap("claude", help);
		expect(missing).not.toContain("--allowedTools");
		expect(missing).not.toContain("--tools");
		expect(missing).not.toContain("--setting-sources");
		expect(isolationGap("pi", help)).not.toContain("--extension");
		expect(isolationGap("pi", help)).not.toContain("--no-session");
	});

	it("names the Claude Code project folder of a smoke repository", () => {
		expect(
			claudeProjectFolder(
				"/home/owner/.claude",
				"/private/var/folders/x/T/vw-measure-smoke-claude-k8PRXn/repos/alpha",
			),
		).toBe(
			"/home/owner/.claude/projects/-private-var-folders-x-T-vw-measure-smoke-claude-k8PRXn-repos-alpha",
		);
		expect(
			claudeProjectFolder("/home/owner/.claude", "/home/owner/work/app.v2"),
		).toBeNull();
	});

	it("starts Codex with no user config or rules, only the memory hooks and MCP server", () => {
		const args = codexArgs({
			prompt: "Synthetic prompt.",
			hookPath: "/tmp/vw/codex/dist/hook.js",
			mcpPath: "/tmp/vw/codex/dist/mcp.js",
			mcpEnv: { VAULTWIRE_MEMORY_HOME: "/tmp/vw/memory" },
		});
		expect(args[0]).toBe("exec");
		expect(args.at(-1)).toBe("Synthetic prompt.");
		expect(args.at(-2)).toBe("--");
		for (const flag of [
			"--json",
			"--ignore-user-config",
			"--ignore-rules",
			"--dangerously-bypass-hook-trust",
		])
			expect(args).toContain(flag);
		expect(args).not.toContain("--ephemeral");
		/** Every value that follows `flag` in the arguments. */
		const values = (flag: string) =>
			args.flatMap((arg, index) => (arg === flag ? [args[index + 1]] : []));
		expect(values("--sandbox")).toEqual(["read-only"]);
		expect(values("--enable")).toEqual(["hooks"]);
		expect(values("--disable").sort()).toEqual(
			[
				"apps",
				"browser_use",
				"computer_use",
				"image_generation",
				"memories",
				"multi_agent",
				"plugins",
			].sort(),
		);
		const config = values("-c");
		/** Override of one hook event. */
		const hook = (event: string) =>
			config.find((item) => item?.startsWith(`hooks.${event}=`)) ?? "";
		/** Server call of one event with its timeout in seconds. */
		const call = (event: string, timeout: number) =>
			`{type="mcp_tool",server="vaultwire-memory",tool="host_event",timeout=${timeout},input={hook_event_name="${event}"`;
		expect(hook("UserPromptSubmit")).toContain(call("UserPromptSubmit", 3));
		expect(hook("UserPromptSubmit")).toContain(
			'{type="command",command="node \\"/tmp/vw/codex/dist/hook.js\\" PromptCheck",timeout=15}',
		);
		expect(hook("Stop")).toContain(call("Stop", 1));
		expect(hook("PostToolUse")).toContain(
			`[{matcher="Bash",hooks=[${call("PostToolUse", 2)}`,
		);
		expect(config).toContain(
			'mcp_servers.vaultwire-memory={command="node",args=["/tmp/vw/codex/dist/mcp.js"],env={VAULTWIRE_MEMORY_HOME="/tmp/vw/memory"},default_tools_approval_mode="approve"}',
		);
		expect(config.filter((item) => item.startsWith("hooks."))).toHaveLength(3);
	});

	it("lists the Codex isolation flags that its exec help must hold", () => {
		expect(CODEX_REQUIRED_FLAGS).toEqual([
			"--json",
			"--ignore-user-config",
			"--ignore-rules",
			"--sandbox",
			"--enable",
			"--disable",
			"--dangerously-bypass-hook-trust",
			"--config",
		]);
		expect(
			isolationGap("codex", "  -c, --config <key=value>\n  --json"),
		).toEqual(
			CODEX_REQUIRED_FLAGS.filter(
				(flag) => flag !== "--json" && flag !== "--config",
			),
		);
	});

	it("takes the last agent message of codex exec JSON events as the answer", () => {
		const events = [
			{ type: "thread.started", thread_id: "t" },
			{
				type: "item.completed",
				item: { type: "agent_message", text: "first" },
			},
			{ type: "item.completed", item: { type: "error", message: "warning" } },
			{
				type: "item.completed",
				item: { type: "agent_message", text: "smk42" },
			},
		]
			.map((event) => JSON.stringify(event))
			.join("\n");
		expect(codexAnswer(events)).toBe("smk42");
		expect(codexAnswer("not json")).toBe("");
	});
});
