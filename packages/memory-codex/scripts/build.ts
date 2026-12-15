/**
 * Bundle the hook entry, the MCP server entry, the program entry and the retry entry of the
 * Codex plugin for Node into `dist/`. Each bundle holds all its code, so a plugin install needs no package
 * install. Run with Bun: `bun scripts/build.ts`.
 * @packageDocumentation
 */
import { fileURLToPath } from "node:url";
import { BUNDLES } from "@memory-codex/bundles";

/** Package root, the base of every path below. */
const packageRoot = fileURLToPath(new URL("../", import.meta.url));

for (const { entry, output } of Object.values(BUNDLES)) {
	const result = await Bun.build({
		entrypoints: [`${packageRoot}${entry}`],
		outdir: `${packageRoot}dist`,
		naming: output,
		target: "node",
		format: "esm",
	});
	if (!result.success) {
		for (const log of result.logs) console.error(log);
		throw new Error(`Bundle failed: ${entry}`);
	}
}
