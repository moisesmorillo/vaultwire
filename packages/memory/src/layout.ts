/**
 * Files of the npm package. The three host packages stay the source of the hooks, the MCP
 * configuration, the skills and the code. The build puts each of them in the folder of its host.
 * The package root has no `hooks/hooks.json` and no `.mcp.json`: a host would load them without
 * its manifest, and then run the files of another host.
 * @packageDocumentation
 */

/**
 * Name of the package on npm. The plugin name of the hosts is a different thing and comes from
 * the host packages.
 */
export const PACKAGE_NAME = "vaultwire-memory";

/** Address of the source repository. npm compares it with the repository that publishes. */
export const REPOSITORY = "https://github.com/moisesmorillo/vaultwire";

/** One Node bundle: its entry, relative to `packages/`, and its file in the package. */
export interface PackageBundle {
	/** Source entry relative to `packages/`. */
	entry: string;
	/** Output file relative to the package root. */
	output: string;
}

/** Every bundle. A hook and an MCP server find `retry.js` in their own folder. */
export const BUNDLES: readonly PackageBundle[] = [
	{ entry: "memory/src/cli.ts", output: "dist/cli.js" },
	{ entry: "memory-pi/src/extension.ts", output: "dist/pi/extension.js" },
	...(["claude-code", "codex"] as const).flatMap((host) =>
		["hook", "mcp", "retry"].map((name) => ({
			entry: `memory-${host}/src/${name}-main.ts`,
			output: `dist/${host === "codex" ? host : "claude"}/${name}.js`,
		})),
	),
];

/** Skill files that the build copies and checks for each host. */
const SKILLS = ["claude", "codex", "pi"].flatMap((host) => [
	`${host}/skills/memory-recall/SKILL.md`,
	`${host}/skills/memory-import/SKILL.md`,
]);

/** The exact files of the package. The build fails for one more or one less. */
export const PACKAGE_FILES: readonly string[] = [
	".claude-plugin/plugin.json",
	".codex-plugin/plugin.json",
	"LICENSE",
	"README.md",
	"THIRD_PARTY_NOTICES.md",
	"claude/hooks.json",
	"claude/mcp.json",
	"codex/hooks.json",
	"codex/mcp.json",
	"package.json",
	...SKILLS,
	...BUNDLES.map(({ output }) => output),
];

/** `package.json` of the published package. It has no dependency and no script. */
export function npmManifest(version: string): object {
	return {
		name: PACKAGE_NAME,
		version,
		description:
			"Project memory of a Vaultwire service for Claude Code, Codex and Pi.",
		type: "module",
		license: "MIT",
		homepage: `${REPOSITORY}/tree/main/packages/memory#readme`,
		repository: {
			type: "git",
			url: `git+${REPOSITORY}.git`,
			directory: "packages/memory",
		},
		keywords: ["vaultwire", "claude-code", "codex", "pi-package", "memory"],
		engines: { node: ">=20" },
		bin: { "vaultwire-memory": "dist/cli.js" },
		pi: {
			extensions: ["./dist/pi/extension.js"],
			skills: ["./pi/skills"],
		},
		files: [
			".claude-plugin",
			".codex-plugin",
			"claude",
			"codex",
			"pi",
			"dist",
		].concat("THIRD_PARTY_NOTICES.md"),
	};
}

/**
 * Plugin manifest of one host: the manifest of its host package with the package version and the
 * paths of the host folder `folder`.
 */
export function pluginManifest(
	source: Record<string, unknown>,
	folder: "claude" | "codex",
	version: string,
): Record<string, unknown> {
	return {
		...source,
		version,
		hooks: `./${folder}/hooks.json`,
		mcpServers: `./${folder}/mcp.json`,
		skills: `./${folder}/skills/`,
	};
}

/**
 * Move the bundle paths of a hooks or MCP file from `dist/` to `dist/<folder>/`. Throws when the
 * file names no bundle, because the host package then changed its form.
 */
export function moveBundlePaths(
	text: string,
	folder: "claude" | "codex",
): string {
	const moved = text.replaceAll("/dist/", `/dist/${folder}/`);
	if (moved === text) throw new Error(`No bundle path for ${folder}.`);
	return moved;
}
