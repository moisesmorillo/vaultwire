/**
 * Build of the owner console application. It writes two text files in `dist/`, which the Worker
 * embeds as text modules: `console.js.txt`, the application script, and `console.css.txt`, the
 * stylesheet. `dist/` is not in the repository. Each Wrangler bundle and each Worker test run
 * starts this build, so a fresh checkout needs no manual step.
 * @packageDocumentation
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const packageDirectory = fileURLToPath(new URL(".", import.meta.url));
const outputDirectory = resolve(packageDirectory, "dist");

/** Text of the two files of one build. */
export interface ConsoleBundle {
	/** Minified ES module of the application, with Preact inside. */
	script: string;
	/** Complete stylesheet: the design system sheet and the rules of the application. */
	style: string;
}

/** Options that the script bundle and the stylesheet bundle share. */
const SHARED_OPTIONS = {
	absWorkingDir: packageDirectory,
	bundle: true,
	format: "esm",
	target: "es2022",
	write: false,
	legalComments: "none",
	logLevel: "silent",
} as const;

/** Bundle the application script. Throws when esbuild reports an error. */
async function bundleScript(): Promise<string> {
	const result = await build({
		...SHARED_OPTIONS,
		entryPoints: [resolve(packageDirectory, "src/main.tsx")],
		platform: "browser",
		minify: true,
		jsx: "automatic",
		jsxImportSource: "preact",
	});
	const text = result.outputFiles[0]?.text;
	if (!text) throw new Error("The console script bundle is empty");
	return text;
}

/**
 * Bundle `src/stylesheet.ts` to a module, load it and read its `STYLESHEET` string. The bundle
 * resolves the workspace aliases, which a direct import from this file cannot do for another
 * workspace. The helper module is removed after the read.
 */
async function bundleStyle(): Promise<string> {
	const result = await build({
		...SHARED_OPTIONS,
		entryPoints: [resolve(packageDirectory, "src/stylesheet.ts")],
		platform: "neutral",
	});
	const text = result.outputFiles[0]?.text;
	if (!text) throw new Error("The console stylesheet bundle is empty");
	const helper = resolve(
		outputDirectory,
		`stylesheet.${process.pid}.${Date.now()}.mjs`,
	);
	await writeFile(helper, text);
	try {
		const loaded: { STYLESHEET?: unknown } = await import(
			pathToFileURL(helper).href
		);
		if (typeof loaded.STYLESHEET !== "string" || loaded.STYLESHEET === "")
			throw new Error("The console stylesheet is empty");
		return loaded.STYLESHEET;
	} finally {
		await rm(helper, { force: true });
	}
}

/** Build the script and the stylesheet in memory. It writes only the temporary style helper. */
export async function bundleConsole(): Promise<ConsoleBundle> {
	await mkdir(outputDirectory, { recursive: true });
	const [script, style] = await Promise.all([bundleScript(), bundleStyle()]);
	return { script, style };
}

/** Build the application and write `dist/console.js.txt` and `dist/console.css.txt`. */
export async function buildConsole(): Promise<ConsoleBundle> {
	const bundle = await bundleConsole();
	await writeFile(resolve(outputDirectory, "console.js.txt"), bundle.script);
	await writeFile(resolve(outputDirectory, "console.css.txt"), bundle.style);
	return bundle;
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	await buildConsole();
}
