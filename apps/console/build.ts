/**
 * Build of the owner console application. It writes two text files in `dist/`, which the Worker
 * embeds as text modules: `console.js.txt`, the application script, and `console.css.txt`, the
 * stylesheet. `dist/` is not in the repository. Each Wrangler bundle and each Worker test run
 * starts this build, so a fresh checkout needs no manual step.
 * @packageDocumentation
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Lang, parse } from "@ast-grep/napi";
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

/**
 * Prepare the text of one protocol source file for the script bundle. The result has the same
 * exports with the same values. It only lets the bundler remove what the console does not use:
 *
 * - `import { z } from "zod"` becomes a namespace import. `z` is one object that holds each
 *   export of the schema library, so the named form keeps the complete library. The library
 *   exports each member of `z` from its root also.
 * - A top-level constant that a call makes, for example a schema, gets a marker that the call
 *   has no effect when nothing reads its result. Without the marker the script holds each schema
 *   of a file from which the console uses one schema, and the JSON Schema generator of the
 *   library, which only tool listings of the Worker use.
 *
 * The marker is correct only while no constant of the protocol package is made for an effect,
 * for example an entry in a shared registry. {@link PURE_PROTOCOL} has the same condition for a
 * complete module.
 */
export function shakeProtocolSource(text: string): string {
	const calls: [start: number, end: number][] = [];
	for (const statement of parse(Lang.TypeScript, text).root().children()) {
		const declaration =
			statement.kind() === "export_statement"
				? statement.field("declaration")
				: statement;
		if (declaration?.kind() !== "lexical_declaration") continue;
		if (declaration.child(0)?.text() !== "const") continue;
		for (const declarator of declaration.children()) {
			const value = declarator.field("value");
			if (value?.kind() !== "call_expression") continue;
			const { start, end } = value.range();
			// A position that does not give the text of the call would damage the file.
			if (text.slice(start.index, end.index) !== value.text())
				throw new Error("The parser position does not match the source text");
			calls.push([start.index, end.index]);
		}
	}
	let result = text;
	// From the end to the start, so an edit does not move the position of an earlier call.
	for (const [start, end] of calls.reverse())
		result = `${result.slice(0, start)}/* @__PURE__ */ (() => ${result.slice(start, end)})()${result.slice(end)}`;
	return result.replace(
		/^import \{ z \} from "zod";$/m,
		'import * as z from "zod";',
	);
}

/** Gives each source file of the protocol package to {@link shakeProtocolSource}. */
const SHAKE_PROTOCOL: Plugin = {
	name: "shake-protocol",
	/** Load each protocol source file as its prepared text. */
	setup(context) {
		context.onLoad(
			{ filter: /[\\/]packages[\\/]protocol[\\/]src[\\/].*\.ts$/ },
			async (file) => ({
				contents: shakeProtocolSource(await readFile(file.path, "utf8")),
				loader: "ts",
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
		plugins: [PURE_PROTOCOL, ENGLISH_SCHEMA_TEXTS, SHAKE_PROTOCOL],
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
