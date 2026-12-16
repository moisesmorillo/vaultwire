import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BUNDLES } from "@memory-codex/bundles";
import { CODEX_SHELL_TOOL, parseHookInput } from "@memory-codex/hook-io";
import { HOST_EVENT_TOOL } from "@vaultwire/memory-core";
import { describe, expect, it } from "vitest";

/** Absolute path of a file in this package. */
const packagePath = (path: string) =>
	fileURLToPath(new URL(`../${path}`, import.meta.url));

/** Parsed JSON file of this package. */
const readJson = (path: string) =>
	JSON.parse(readFileSync(packagePath(path), "utf8")) as Record<
		string,
		unknown
	>;

/**
 * Hook command of `event`: it runs the hook bundle from the installed plugin directory, and
 * it exits 0 when `node` is missing, so a host without Node never sees a hook failure.
 */
const hookCommand = (event: string) =>
	`command -v node >/dev/null 2>&1 && node "$PLUGIN_ROOT/dist/${BUNDLES.hook.output}" ${event} || true`;

describe("Codex plugin manifests", () => {
	const plugin = readJson(".codex-plugin/plugin.json");

	it("references the hooks file, the MCP file and a skill that exist", () => {
		expect(plugin.name).toBe("vaultwire-memory");
		for (const key of ["hooks", "mcpServers"] as const) {
			const path = plugin[key];
			expect(typeof path).toBe("string");
			expect(existsSync(packagePath(path as string))).toBe(true);
		}
		expect(
			existsSync(
				packagePath(`${plugin.skills as string}memory-recall/SKILL.md`),
			),
		).toBe(true);
	});

	it("sends the events to the memory server, and the first event to the hook bundle", () => {
		const hooks = readJson(plugin.hooks as string).hooks as Record<
			string,
			{ matcher?: string; hooks: Record<string, unknown>[] }[]
		>;
		/** Entries of `event` that the hook bundle handles. */
		const commandsOf = (event: string) =>
			(hooks[event] ?? [])
				.flatMap((group) => group.hooks)
				.filter((hook) => hook.type === "command")
				.map((hook) => hook.command);
		expect(Object.keys(hooks).sort()).toEqual([
			"PostToolUse",
			"SessionStart",
			"Stop",
			"UserPromptSubmit",
		]);
		expect(commandsOf("SessionStart")).toEqual([hookCommand("SessionStart")]);
		expect(commandsOf("UserPromptSubmit")).toEqual([
			hookCommand("PromptCheck"),
		]);
		/** Fields of the recorded payloads, so that each template has a value in Codex. */
		const recorded = readJson("test/fixtures/codex-0.175.0-hooks.json");
		for (const [event, fixture] of [
			["UserPromptSubmit", "userPromptSubmit"],
			["PostToolUse", "postToolUsePass"],
			["Stop", "stop"],
		] as const) {
			const calls = (hooks[event] ?? [])
				.flatMap((group) => group.hooks)
				.filter((hook) => hook.type === "mcp_tool");
			expect(calls).toHaveLength(1);
			expect(calls[0]).toMatchObject({
				server: Object.keys(
					readJson(plugin.mcpServers as string).mcpServers as object,
				)[0],
				tool: HOST_EVENT_TOOL,
				timeout: { UserPromptSubmit: 3, PostToolUse: 2, Stop: 1 }[event],
			});
			const input = calls[0]?.input as Record<string, string>;
			const fields = Object.fromEntries(
				Object.entries(input).filter(([name]) => name !== "hook_event_name"),
			);
			expect(input.hook_event_name).toBe(event);
			// Codex drops a hook with no message when its template names an absent field.
			const payload = recorded[fixture] as Record<string, unknown>;
			for (const [name, value] of Object.entries(fields)) {
				expect(value).toBe(`$\{${name}}`);
				expect(payload).toHaveProperty(name);
			}
			// A filled template is a payload that the plugin reads.
			const filled = Object.fromEntries(
				Object.keys(fields).map((name) => [name, payload[name]]),
			);
			expect(
				parseHookInput(JSON.stringify({ hook_event_name: event, ...filled })),
			).toEqual(parseHookInput(JSON.stringify(payload)));
		}
		expect(hooks.PostToolUse?.[0]?.matcher).toBe(CODEX_SHELL_TOOL);
	});

	it("starts the MCP bundle from the plugin directory", () => {
		const servers = readJson(plugin.mcpServers as string).mcpServers;
		expect(servers).toEqual({
			"vaultwire-memory": {
				command: "node",
				args: [`./dist/${BUNDLES.mcp.output}`],
				cwd: ".",
			},
		});
	});

	it("ships a local marketplace that lists this package as the plugin", () => {
		const marketplace = readJson(".agents/plugins/marketplace.json");
		expect(marketplace.name).toBe("vaultwire-local");
		expect(marketplace.plugins).toEqual([
			expect.objectContaining({
				name: plugin.name,
				source: { source: "local", path: "./" },
			}),
		]);
	});

	it("builds each bundle from a source entry that exists", () => {
		for (const bundle of Object.values(BUNDLES)) {
			expect(existsSync(packagePath(bundle.entry))).toBe(true);
		}
	});
});
