import { copyFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type BuildResult, build } from "esbuild";

const packageDirectory = fileURLToPath(new URL(".", import.meta.url));
const outputDirectory = resolve(packageDirectory, "dist");

/** Build options select the opt-in iPhone diagnostic bundle without changing stable output. */
export interface PluginBuildOptions {
	/** Include the cold-start link probe in a separate diagnostic output directory. */
	iphoneLinkProbe?: boolean;
}

/** Builds the stable plugin or its explicitly enabled, separate diagnostic bundle. */
export async function buildPlugin(
	options: PluginBuildOptions = {},
): Promise<BuildResult> {
	const diagnosticDirectory = options.iphoneLinkProbe
		? resolve(outputDirectory, "iphone-link-probe")
		: outputDirectory;
	await mkdir(diagnosticDirectory, { recursive: true });
	const result = await build({
		entryPoints: [resolve(packageDirectory, "src/main.ts")],
		outfile: resolve(diagnosticDirectory, "main.js"),
		bundle: true,
		format: "cjs",
		platform: "browser",
		target: "es2022",
		minifySyntax: true,
		external: ["obsidian"],
		define: {
			__VAULTWIRE_IPHONE_LINK_PROBE__: String(options.iphoneLinkProbe ?? false),
		},
		metafile: true,
	});
	await copyFile(
		resolve(packageDirectory, "manifest.json"),
		resolve(diagnosticDirectory, "manifest.json"),
	);
	return result;
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	await buildPlugin({
		iphoneLinkProbe: process.argv.includes("--iphone-link-probe"),
	});
}
