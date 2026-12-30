import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderPluginStylesheet } from "@plugin/ui/stylesheet";
import { type BuildResult, build } from "esbuild";

const packageDirectory = fileURLToPath(new URL(".", import.meta.url));
const outputDirectory = resolve(packageDirectory, "dist");

/**
 * Builds the browser-targeted CommonJS plugin bundle, copies its manifest and writes
 * `styles.css`. Obsidian loads the three files from the plugin folder.
 */
export async function buildPlugin(): Promise<BuildResult> {
	await mkdir(outputDirectory, { recursive: true });
	const result = await build({
		entryPoints: [resolve(packageDirectory, "src/main.ts")],
		outfile: resolve(outputDirectory, "main.js"),
		bundle: true,
		format: "cjs",
		platform: "browser",
		target: "es2022",
		external: ["obsidian"],
		metafile: true,
	});
	await copyFile(
		resolve(packageDirectory, "manifest.json"),
		resolve(outputDirectory, "manifest.json"),
	);
	await writeFile(
		resolve(outputDirectory, "styles.css"),
		renderPluginStylesheet(),
		"utf8",
	);
	return result;
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	await buildPlugin();
}
