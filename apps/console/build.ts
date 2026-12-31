/**
 * Build of the owner console application. It writes two text files in `dist/`, which the Worker
 * embeds as text modules: `console.js.txt`, the application script, and `console.css.txt`, the
 * stylesheet. `dist/` is not in the repository. Each Wrangler bundle and each Worker test run
 * starts this build, so a fresh checkout needs no manual step.
 * @packageDocumentation
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Lang, parse, type SgNode } from "@ast-grep/napi";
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

/** A protocol source file that {@link shakeProtocolSource} prepared. */
export interface ShakenSource {
	/** Text for the bundler. Its exports and their values are the ones of the source. */
	text: string;
	/** Count of top-level constants that got the marker. */
	calls: number;
	/** Count of imports of the schema library that became a namespace import, 0 or 1. */
	imports: number;
}

/**
 * Functions of the protocol package that only build a schema or a JSON Schema document from
 * their arguments. A top-level constant may hold the result of one and get the marker of
 * {@link shakeProtocolSource}. Add a name here only after a read of the function: it must
 * change nothing outside its result.
 */
const PURE_PROTOCOL_HELPERS: readonly string[] = [
	"exportBodySchemas",
	"toAdditiveOutputJsonSchema",
	"transferUrlSchema",
];

/**
 * Tell if the call that makes a top-level constant may get the marker. The call must start
 * with the schema library (`z.object(…)`), with a schema constant (`NameSchema.extend(…)`),
 * with `Object.freeze`, or with a function of {@link PURE_PROTOCOL_HELPERS}. `call` is the
 * source text of the call.
 */
function isPureCall(call: string): boolean {
	const head = /^[A-Za-z_$][\w$]*/.exec(call)?.[0] ?? "";
	return (
		head === "z" ||
		/^[A-Z]\w*Schema$/.test(head) ||
		/^Object\s*\.\s*freeze\s*\(/.test(call) ||
		PURE_PROTOCOL_HELPERS.includes(head)
	);
}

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
 * complete module. So the function refuses what it does not know, and a new form needs a
 * decision here. It throws an error that names `name`, the file, when:
 *
 * - a call that makes a top-level constant is not one that {@link isPureCall} accepts,
 * - the file imports a value from the schema library in a form other than
 *   `import { z } from "zod"`, which would keep the complete library again without a sign,
 * - a position of the parser does not give the text of its node.
 */
export function shakeProtocolSource(
	text: string,
	name = "source",
): ShakenSource {
	const edits: [start: number, end: number, replacement: string][] = [];
	let calls = 0;
	let imports = 0;
	/** Record the replacement of the text of one node, after a check of its position. */
	const replace = (node: SgNode, replacement: string) => {
		const { start, end } = node.range();
		// A position that does not give the text of the node would damage the file.
		if (text.slice(start.index, end.index) !== node.text())
			throw new Error(`${name}: the parser position does not match the text`);
		edits.push([start.index, end.index, replacement]);
	};
	for (const statement of parse(Lang.TypeScript, text).root().children()) {
		if (statement.kind() === "import_statement") {
			const line = statement.text();
			if (statement.field("source")?.text().slice(1, -1) !== "zod") continue;
			if (/^import\s+type\b/.test(line)) continue;
			if (line !== 'import { z } from "zod";')
				throw new Error(
					`${name}: the import of the schema library has a form that the console build does not know: ${line}`,
				);
			replace(statement, 'import * as z from "zod";');
			imports += 1;
			continue;
		}
		const declaration =
			statement.kind() === "export_statement"
				? statement.field("declaration")
				: statement;
		if (declaration?.kind() !== "lexical_declaration") continue;
		if (declaration.child(0)?.text() !== "const") continue;
		for (const declarator of declaration.children()) {
			const value = declarator.field("value");
			if (value?.kind() !== "call_expression") continue;
			const call = value.text();
			if (!isPureCall(call))
				throw new Error(
					`${name}: the constant ${declarator.field("name")?.text()} comes from a call that the console build does not know to be free of effects: ${call.slice(0, 60)}`,
				);
			replace(value, `/* @__PURE__ */ (() => ${call})()`);
			calls += 1;
		}
	}
	let result = text;
	// From the end to the start, so an edit does not move the position of an earlier one.
	edits.sort((first, second) => second[0] - first[0]);
	for (const [start, end, replacement] of edits)
		result = `${result.slice(0, start)}${replacement}${result.slice(end)}`;
	return { text: result, calls, imports };
}

/**
 * Gives each source file of the protocol package to {@link shakeProtocolSource}. A build in
 * which no constant got the marker or no import changed fails: the step then does nothing, and
 * the script would grow without another sign.
 */
const SHAKE_PROTOCOL: Plugin = {
	name: "shake-protocol",
	/** Load each protocol source file as its prepared text, and count what changed. */
	setup(context) {
		let calls = 0;
		let imports = 0;
		context.onStart(() => {
			calls = 0;
			imports = 0;
		});
		context.onLoad(
			{ filter: /[\\/]packages[\\/]protocol[\\/]src[\\/].*\.ts$/ },
			async (file) => {
				const shaken = shakeProtocolSource(
					await readFile(file.path, "utf8"),
					relative(packageDirectory, file.path),
				);
				calls += shaken.calls;
				imports += shaken.imports;
				return { contents: shaken.text, loader: "ts" };
			},
		);
		context.onEnd(() =>
			calls > 0 && imports > 0
				? null
				: {
						errors: [
							{
								text: `The console build prepared no protocol source: ${calls} marked constants and ${imports} rewritten imports of the schema library. Both must be above zero.`,
							},
						],
					},
		);
	},
};

/**
 * Remove the calls that link each schema of the library to its JSON Schema generator. `text` is
 * the source of the module of the library that defines the schemas. The console only parses, and
 * the bundler keeps the generator while each schema can call it. A call of `toJSONSchema` in the
 * console then fails, because its method is not there. The function that reads the limits of a
 * schema stays. Throws when the text has no such call, because the step would then do nothing.
 */
export function dropJsonSchemaLinks(text: string): string {
	let links = 0;
	const result = text.replace(
		/processors\.\w+Processor\(inst, ctx, json, params\)|create(?:Standard|To)JSONSchemaMethod\(this, (?:"input"|"output"|\{\})\)/g,
		() => {
			links += 1;
			return "undefined";
		},
	);
	if (links === 0)
		throw new Error(
			"The schema library has no link to the JSON Schema generator that the console build knows",
		);
	return result;
}

/**
 * Gives the schema module of the library to {@link dropJsonSchemaLinks}. It is not one of
 * {@link SCRIPT_PLUGINS}: a bundle of the complete protocol package makes JSON Schema documents
 * when it loads, and the console script does not hold those constants.
 */
const NO_JSON_SCHEMA: Plugin = {
	name: "no-json-schema",
	/** Load the schema module of the library without the links. */
	setup(context) {
		context.onLoad(
			{ filter: /[\\/]zod[\\/]v4[\\/]classic[\\/]schemas\.js$/ },
			async (file) => ({
				contents: dropJsonSchemaLinks(await readFile(file.path, "utf8")),
				loader: "js",
			}),
		);
	},
};

/**
 * Plugins of the script bundle, in their order. {@link PURE_PROTOCOL} is still necessary after
 * {@link SHAKE_PROTOCOL}: without it the script has 44,229 characters more, because a file
 * also holds statements that are not constants.
 *
 * An earlier plugin replaced the language index of the schema library with one that has English
 * only. The namespace import of {@link shakeProtocolSource} made it redundant: the bundler now
 * removes the language object, and the script was the same byte for byte with and without that
 * plugin. A build test keeps the other languages out of the script.
 */
export const SCRIPT_PLUGINS: readonly Plugin[] = [
	PURE_PROTOCOL,
	SHAKE_PROTOCOL,
];

/** Bundle the application script. Throws when esbuild reports an error. */
async function bundleScript(): Promise<string> {
	const result = await build({
		...SHARED_OPTIONS,
		entryPoints: [resolve(packageDirectory, "src/main.tsx")],
		platform: "browser",
		plugins: [...SCRIPT_PLUGINS, NO_JSON_SCHEMA],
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
