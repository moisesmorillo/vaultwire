import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BUNDLES } from "@memory-codex/bundles";
import { CODEX_SHELL_TOOL } from "@memory-codex/hook-io";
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

	it("runs the hook bundle for the four memory events", () => {
		const hooks = readJson(plugin.hooks as string).hooks as Record<
			string,
			{
				matcher?: string;
				hooks: { type: string; command: string; timeout: number }[];
			}[]
		>;
		expect(Object.keys(hooks).sort()).toEqual([
			"PostToolUse",
			"SessionStart",
			"Stop",
			"UserPromptSubmit",
		]);
		for (const [event, groups] of Object.entries(hooks)) {
			const entries = groups.flatMap((group) => group.hooks);
			expect(entries).toHaveLength(1);
			expect(entries[0]).toMatchObject({
				type: "command",
				command: hookCommand(event),
			});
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
