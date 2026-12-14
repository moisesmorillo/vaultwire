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

/** Variables of the user environment that a smoke host run gets, when they are set. */
export const SMOKE_ENV_KEYS = [
	"PATH",
	"HOME",
	"USER",
	"LANG",
	"TMPDIR",
] as const;

/** Server name of the memory MCP server in the Claude Code MCP config of the smoke. */
const CLAUDE_MEMORY_SERVER = "vaultwire-memory";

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
}): string[] {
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
		"--disable-slash-commands",
		"--tools",
		"",
		"--allowedTools",
		[
			`mcp__${CLAUDE_MEMORY_SERVER}__memory_propose`,
			`mcp__${CLAUDE_MEMORY_SERVER}__memory_recall`,
		].join(","),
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
		"--tools",
		"memory_propose,memory_recall",
		"--",
		options.prompt,
	];
}

/**
 * Required isolation flags of `host` that its help text does not list. A flag counts only as a
 * whole option token: start of text, white space or a comma before it, and the end of text,
 * white space, a comma or `=` after it. So `--extension` does not match inside
 * `--no-extensions`, and `--mcp-config` does not match inside `--strict-mcp-config`.
 */
export function isolationGap(host: "claude" | "pi", help: string): string[] {
	const tokens = new Set(
		help.split(/[\s,=]+/).filter((token) => token.startsWith("--")),
	);
	const required =
		host === "claude" ? CLAUDE_REQUIRED_FLAGS : PI_REQUIRED_FLAGS;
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
