/**
 * Build of the owner console application. It writes two text files in `dist/`, which the Worker
 * embeds as text modules: `console.js.txt`, the application script, and `console.css.txt`, the
 * stylesheet. `dist/` is not in the repository. Each Wrangler bundle and each Worker test run
 * starts this build, so a fresh checkout needs no manual step.
 * @packageDocumentation
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build, type Plugin } from "esbuild";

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

/** Marks a resolve request that {@link PURE_PROTOCOL} sent, so it does not handle it again. */
const RESOLVED = Symbol("resolved by pure-protocol");

/**
 * Tells esbuild that a module of the protocol package has no effect at import. The console uses
 * some schemas only. Without this, the script holds each schema of the package, because the
 * package does not declare `sideEffects`.
 */
const PURE_PROTOCOL: Plugin = {
	name: "pure-protocol",
	/** Resolve each protocol import with the default rules, then mark it as free of effects. */
	setup(context) {
		context.onResolve(
			{ filter: /^@(protocol\/|vaultwire\/protocol$)/ },
			async (request) => {
				if (request.pluginData === RESOLVED) return undefined;
				const found = await context.resolve(request.path, {
					kind: request.kind,
					importer: request.importer,
					resolveDir: request.resolveDir,
					pluginData: RESOLVED,
				});
				return { ...found, sideEffects: false };
			},
		);
	},
};

/**
 * Keeps only the English error texts of the schema library. The library exports each language
 * in one namespace object, so the bundle would hold about 40 languages that the console never
 * shows: it shows its own texts for a failure, not the texts of the library.
 */
const ENGLISH_SCHEMA_TEXTS: Plugin = {
	name: "english-schema-texts",
	/** Replace the language index of the library with one that has English only. */
	setup(context) {
		context.onLoad(
			{ filter: /[\\/]zod[\\/]v4[\\/]locales[\\/]index\.js$/ },
			(file) => ({
				contents: 'export { default as en } from "./en.js";',
				resolveDir: dirname(file.path),
				loader: "js",
			}),
		);
	},
};

/** Bundle the application script. Throws when esbuild reports an error. */
async function bundleScript(): Promise<string> {
	const result = await build({
		...SHARED_OPTIONS,
		entryPoints: [resolve(packageDirectory, "src/main.tsx")],
		platform: "browser",
		plugins: [PURE_PROTOCOL, ENGLISH_SCHEMA_TEXTS],
		metafile: process.env.CONSOLE_BUILD_META !== undefined,
		minify: true,
		jsx: "automatic",
		jsxImportSource: "preact",
	});
	const text = result.outputFiles[0]?.text;
	if (!text) throw new Error("The console script bundle is empty");
	if (result.metafile && process.env.CONSOLE_BUILD_META)
		await writeFile(
			process.env.CONSOLE_BUILD_META,
			JSON.stringify(result.metafile),
		);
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
