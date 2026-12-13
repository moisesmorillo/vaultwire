/**
 * Node bundles of the Codex plugin. `bun build --target=node` makes one file in `dist/` for
 * each entry, so the installed plugin runs with `node` and needs no package install. The
 * plugin manifests name these output files.
 * @packageDocumentation
 */

/** One bundle: the source entry, relative to the package, and the output file in `dist/`. */
export interface BundleSpec {
	/** Source entry relative to the package directory. */
	entry: string;
	/** Output file name in `dist/`. */
	output: string;
}

/** The three bundles: the hook process, the stdio MCP server and the `vaultwire-memory` program. */
export const BUNDLES = {
	hook: { entry: "src/hook-main.ts", output: "hook.js" },
	mcp: { entry: "src/mcp-main.ts", output: "mcp.js" },
	cli: { entry: "src/cli-main.ts", output: "cli.js" },
} as const satisfies Record<string, BundleSpec>;
