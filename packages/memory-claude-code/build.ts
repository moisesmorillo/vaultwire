/**
 * Bundle the hook entry, the MCP server entry and the program entry for Node into
 * `dist/hook.js`, `dist/mcp.js` and `dist/cli.js`. Each bundle holds all its code, so a plugin install needs no package
 * install. Run with Bun: `bun build.ts`.
 * @packageDocumentation
 */
import { fileURLToPath } from "node:url";

/** Package root, the base of every path below. */
const packageRoot = fileURLToPath(new URL("./", import.meta.url));

/** Entry files and the bundle name of each. */
const ENTRIES = [
	{ entry: "src/hook-main.ts", name: "hook.js" },
	{ entry: "src/mcp-main.ts", name: "mcp.js" },
	{ entry: "src/cli-main.ts", name: "cli.js" },
];

for (const { entry, name } of ENTRIES) {
	const result = await Bun.build({
		entrypoints: [`${packageRoot}${entry}`],
		outdir: `${packageRoot}dist`,
		naming: name,
		target: "node",
		format: "esm",
	});
	if (!result.success) {
		for (const log of result.logs) console.error(log);
		throw new Error(`Bundle failed: ${entry}`);
	}
}
