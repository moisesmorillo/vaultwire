/**
 * Isolation of the real host programs in the cross-host smoke (`smoke-hosts.ts`). Each host run
 * gets an allow-listed environment and per-invocation flags. They turn off every user setting,
 * hook, plugin, extension, MCP server and connector that the host could load, and load only the
 * memory package from a temporary copy. The functions here are pure, so a test checks the
 * isolation without starting a host.
 *
 * What a host run still reads from the user account: its own login (Claude Code reads its OAuth
 * login from the keychain or from its config folder under `HOME`, Pi reads its auth file under
 * `HOME`), and the host program on `PATH`. Claude Code also keeps its managed settings, which
 * no flag can turn off.
 * @packageDocumentation
 */
import type { HostName } from "@worker-tooling/memory-measure/fixtures";
import {
	type HookGroup,
	packageHooks,
} from "@worker-tooling/memory-measure/hook-templates";

/** Variables of the user environment that a smoke host run gets, when they are set. */
export const SMOKE_ENV_KEYS = [
	"PATH",
	"HOME",
	"USER",
	"LANG",
	"TMPDIR",
] as const;

/** Server name of the memory MCP server in the Claude Code MCP config of the smoke. */
export const CLAUDE_MEMORY_SERVER = "vaultwire-memory";

/**
 * Claude Code flags that the isolation needs. A Claude Code whose help text lacks one cannot
 * run isolated, so the smoke skips its pairs.
 */
export const CLAUDE_REQUIRED_FLAGS = [
	"--setting-sources",
	"--settings",
	"--strict-mcp-config",
	"--mcp-config",
	"--plugin-dir",
	"--disable-slash-commands",
	"--tools",
	"--allowedTools",
] as const;

/** Pi flags that the isolation needs, with the same rule as {@link CLAUDE_REQUIRED_FLAGS}. */
export const PI_REQUIRED_FLAGS = [
	"--no-session",
	"--no-extensions",
	"--no-mcp",
	"--no-skills",
	"--no-prompt-templates",
	"--no-context-files",
	"--no-themes",
	"--no-approve",
	"--tools",
	"--extension",
] as const;

/**
 * Environment of one smoke host run: the {@link SMOKE_ENV_KEYS} that `user` sets, the memory
 * variables of the isolated home, and `ENABLE_CLAUDEAI_MCP_SERVERS=false`, which turns off the
 * claude.ai connectors of Claude Code. No other variable of `user` passes, so no API key, token,
 * `NODE_OPTIONS` or host config folder override reaches the host.
 *
 * The user `HOME` and `PATH` win over the same keys of `memory`. A real host finds its login
 * under `HOME`: with the isolated `HOME` of the harness, Claude Code answers "Not logged in"
 * and Pi finds no auth file. The memory package needs no `HOME`, because
 * `VAULTWIRE_MEMORY_HOME` names its folder.
 */
export function smokeEnv(
	user: Readonly<Record<string, string | undefined>>,
	memory: Readonly<Record<string, string>>,
): Record<string, string> {
	const env: Record<string, string> = {};
	for (const key of SMOKE_ENV_KEYS) {
		const value = user[key];
		if (value !== undefined) env[key] = value;
	}
	const { HOME: _home, PATH: _path, ...memoryOnly } = memory;
	return { ...env, ...memoryOnly, ENABLE_CLAUDEAI_MCP_SERVERS: "false" };
}

/** Claude Code settings of the smoke: the claude.ai connectors stay off. */
export function claudeSettings(): { disableClaudeAiConnectors: true } {
	return { disableClaudeAiConnectors: true };
}

/** Claude Code MCP config of the smoke: only the memory server of the temporary plugin copy. */
export function claudeMcpConfig(mcpPath: string) {
	return {
		mcpServers: {
			[CLAUDE_MEMORY_SERVER]: { command: "node", args: [mcpPath] },
		},
	};
}

/**
 * Claude Code tools of a natural session. `ToolSearch` is there, because Claude Code then hides
 * the text of each MCP tool that does not ask to load always, as in a real installation.
 */
const CLAUDE_WORK_TOOLS = [
	"Bash",
	"Read",
	"Edit",
	"Write",
	"Glob",
	"Grep",
	"Skill",
	"ToolSearch",
] as const;

/**
 * Claude Code arguments of one smoke prompt. `--setting-sources ""` loads no user, project or
 * local settings, so no user hook, plugin or permission rule loads. `--settings` adds only
 * {@link claudeSettings}. `--strict-mcp-config` with `--mcp-config` starts only the memory MCP
 * server. `--plugin-dir` loads the memory hooks from the temporary copy. `--tools ""` turns off
 * every built-in tool, and only the two memory tools are allowed.
 *
 * The session transcript stays on (no `--no-session-persistence`). The memory MCP server reads
 * the transcript before it stages a candidate, to refuse a fact that recall injected. Without a
 * transcript it refuses every candidate with `session_inherited` (`not_ready`). The smoke removes
 * the project folder of its repository afterwards: see {@link claudeProjectFolder}.
 */
export function claudeArgs(options: {
	prompt: string;
	pluginDir: string;
	mcpConfigPath: string;
	settingsPath: string;
	/** Whether the session works in the repository: see {@link CLAUDE_WORK_TOOLS}. */
	work?: boolean;
}): string[] {
	const memoryTools = ["memory_propose", "memory_recall"].map(
		(name) => `mcp__${CLAUDE_MEMORY_SERVER}__${name}`,
	);
	return [
		"-p",
		options.prompt,
		"--setting-sources",
		"",
		"--settings",
		options.settingsPath,
		"--strict-mcp-config",
		"--mcp-config",
		options.mcpConfigPath,
		"--plugin-dir",
		options.pluginDir,
		...(options.work ? [] : ["--disable-slash-commands"]),
		"--tools",
		options.work ? CLAUDE_WORK_TOOLS.join(",") : "",
		"--allowedTools",
		[
			...memoryTools,
			...(options.work
				? ["Read", "Edit", "Write", "Skill", "Bash(bun *)"]
				: []),
		].join(","),
		...(options.work ? ["--output-format", "stream-json", "--verbose"] : []),
	];
}

/**
 * Pi arguments of one smoke prompt: no session file, no discovered extension, MCP server,
 * skill, prompt template, context file or theme, no trust of project files, only the memory
 * extension, and only the two memory tools. `--` ends the options before the prompt.
 */
export function piArgs(options: {
	prompt: string;
	extensionPath: string;
	/** Whether the session works in the repository with the file and shell tools. */
	work?: boolean;
	/** Skill folder of the memory package, for a work session. Absent: no skill. */
	workSkill?: string;
}): string[] {
	return [
		"-p",
		"--no-session",
		"--no-extensions",
		"--no-mcp",
		"--no-skills",
		"--no-prompt-templates",
		"--no-context-files",
		"--no-themes",
		"--no-approve",
		"-e",
		options.extensionPath,
		...(!options.work
			? ["--tools", "memory_propose,memory_recall"]
			: [
					...(options.workSkill === undefined
						? []
						: ["--skill", options.workSkill]),
					"--tools",
					"read,bash,edit,write,memory_propose,memory_recall",
					"--mode",
					"json",
				]),
		"--",
		options.prompt,
	];
}

/**
 * Codex `exec` flags that the isolation needs, with the same rule as
 * {@link CLAUDE_REQUIRED_FLAGS}. The smoke reads them from `codex exec --help`.
 */
export const CODEX_REQUIRED_FLAGS = [
	"--json",
	"--ignore-user-config",
	"--ignore-rules",
	"--sandbox",
	"--enable",
	"--disable",
	"--dangerously-bypass-hook-trust",
	"--config",
] as const;

/** Codex features that the smoke turns off: every feature that could load another tool or source. */
const CODEX_DISABLED_FEATURES = [
	"apps",
	"plugins",
	"memories",
	"browser_use",
	"computer_use",
	"image_generation",
	"multi_agent",
] as const;

/** Codex events whose package hooks the smoke uses. `codex exec` has no need of a start event. */
const CODEX_EVENTS = ["UserPromptSubmit", "Stop", "PostToolUse"] as const;

/** TOML basic string of `value`. JSON string escapes are valid TOML basic string escapes. */
function tomlString(value: string): string {
	return JSON.stringify(value);
}

/** TOML inline table of one hook group of the package, with the bundle at `hookPath`. */
function codexGroup(group: HookGroup, hookPath: string): string {
	const entries = group.hooks.map((entry) => {
		if (entry.type === "command") {
			const name = /hook\.js" (\w+)/.exec(entry.command)?.[1] ?? "";
			const command = tomlString(`node "${hookPath}" ${name}`);
			return `{type="command",command=${command},timeout=${entry.timeout}}`;
		}
		const input = Object.entries(entry.input)
			.map(([key, value]) => `${key}=${tomlString(value)}`)
			.join(",");
		return `{type="mcp_tool",server=${tomlString(entry.server)},tool=${tomlString(entry.tool)},timeout=${entry.timeout},input={${input}}}`;
	});
	const matcher =
		group.matcher === undefined ? "" : `matcher=${tomlString(group.matcher)},`;
	return `{${matcher}hooks=[${entries.join(",")}]}`;
}

/**
 * Codex arguments of one smoke prompt. `--ignore-user-config` and `--ignore-rules` load no user
 * `config.toml` and no execpolicy rules, while the login still comes from the Codex home. The
 * `-c` overrides add the memory hooks of three events of the package with absolute bundle paths, and the
 * memory MCP server with the memory variables in its environment and tool approval `approve`
 * (`codex exec` rejects every approval request). `--dangerously-bypass-hook-trust` runs these
 * hooks without a stored trust, so the smoke never writes a trust entry. The run is not
 * `--ephemeral`, because the Codex memory MCP server stages a candidate only for a thread with a
 * rollout file. `--json` prints the thread ID, which the cleanup needs. `--` ends the options.
 *
 * Codex still runs the hooks of the user `hooks.json` in its home: no flag turns them off.
 */
export function codexArgs(options: {
	prompt: string;
	hookPath: string;
	mcpPath: string;
	mcpEnv: Readonly<Record<string, string>>;
	/** Whether the session can write in the repository. Default: the sandbox is read-only. */
	work?: boolean;
}): string[] {
	const groups = packageHooks("codex");
	const hooks = CODEX_EVENTS.flatMap((event) => [
		"-c",
		`hooks.${event}=[${(groups[event] ?? []).map((group) => codexGroup(group, options.hookPath)).join(",")}]`,
	]);
	const env = Object.entries(options.mcpEnv)
		.map(([key, value]) => `${key}=${tomlString(value)}`)
		.join(",");
	return [
		"exec",
		"--json",
		"--ignore-user-config",
		"--ignore-rules",
		"--sandbox",
		options.work ? "workspace-write" : "read-only",
		"--enable",
		"hooks",
		"--dangerously-bypass-hook-trust",
		...CODEX_DISABLED_FEATURES.flatMap((feature) => ["--disable", feature]),
		...hooks,
		"-c",
		`mcp_servers.vaultwire-memory={command="node",args=[${tomlString(options.mcpPath)}],env={${env}},default_tools_approval_mode="approve"}`,
		"--",
		options.prompt,
	];
}

/**
 * Answer of one `codex exec --json` run: the text of its last `agent_message` item, or `""`.
 * Lines that are not JSON are skipped.
 */
export function codexAnswer(events: string): string {
	let answer = "";
	for (const line of events.split("\n")) {
		try {
			const event = JSON.parse(line) as {
				type?: unknown;
				item?: { type?: unknown; text?: unknown };
			};
			if (
				event.type === "item.completed" &&
				event.item?.type === "agent_message" &&
				typeof event.item.text === "string"
			)
				answer = event.item.text;
		} catch {
			// Not a JSON event line.
		}
	}
	return answer;
}

/**
 * Required isolation flags of `host` that its help text does not list. A flag counts only as a
 * whole option token: start of text, white space or a comma before it, and the end of text,
 * white space, a comma or `=` after it. So `--extension` does not match inside
 * `--no-extensions`, and `--mcp-config` does not match inside `--strict-mcp-config`.
 */
export function isolationGap(host: HostName, help: string): string[] {
	const tokens = new Set(
		help.split(/[\s,=]+/).filter((token) => token.startsWith("--")),
	);
	const required: readonly string[] =
		host === "claude"
			? CLAUDE_REQUIRED_FLAGS
			: host === "pi"
				? PI_REQUIRED_FLAGS
				: CODEX_REQUIRED_FLAGS;
	return required.filter((flag) => !tokens.has(flag));
}

/** Folder name part that every smoke repository path holds, from `createIsolatedHome`. */
const SMOKE_PATH_MARK = "vw-measure-smoke-";

/**
 * Project folder in which Claude Code keeps the transcripts and the auto memory of a session in
 * `repository`: `<configDir>/projects/<path>`, where `<path>` is the real repository path with
 * each character other than a letter or a digit changed to `-`. Returns `null` for a path that
 * is not a smoke repository, so the smoke never removes another project folder.
 */
export function claudeProjectFolder(
	configDir: string,
	repository: string,
): string | null {
	if (!repository.includes(SMOKE_PATH_MARK)) return null;
	return `${configDir}/projects/${repository.replace(/[^A-Za-z0-9]/g, "-")}`;
}
