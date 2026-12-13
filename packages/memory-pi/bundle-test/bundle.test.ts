/**
 * Checks of the Pi bundle. The `build` script runs them outside the parallel test phase,
 * because the bundle build loads the CPU enough to break timing tests of other packages. The
 * test builds its own bundle in a temporary folder, so a stale `dist/` cannot pass it.
 */
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Root of this package. */
const packageRoot = fileURLToPath(new URL("../", import.meta.url));

/** Temporary folder of the bundle that this test builds. */
let outDir: string;
/** Path of the bundle in {@link outDir}. */
let bundlePath: string;

beforeAll(async () => {
	outDir = await mkdtemp(join(tmpdir(), "vw-memory-pi-bundle-"));
	bundlePath = join(outDir, "extension.js");
	execFileSync(
		"bun",
		[
			"build",
			"src/extension.ts",
			"--target=node",
			"--format=esm",
			"--outfile",
			bundlePath,
		],
		{ cwd: packageRoot, stdio: "pipe" },
	);
});

afterAll(async () => {
	await rm(outDir, { recursive: true, force: true });
});

/**
 * Module specifiers that `source` loads: static `import` and `export ... from`, dynamic
 * `import()`, `require()` and the bundler helper `__require()`.
 */
export function moduleSpecifiers(source: string): string[] {
	return [
		...source.matchAll(
			/(?:^|[\s;])(?:import|export)\b[^"'`]*?from\s*["']([^"']+)["']/gm,
		),
		...source.matchAll(/(?:^|[\s;])import\s*["']([^"']+)["']/gm),
		...source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g),
		...source.matchAll(/\b(?:__)?require\(\s*["']([^"']+)["']\s*\)/g),
	].map((match) => match[1] ?? "");
}

/**
 * The `node:` name of a built-in module specifier, or `undefined` for any other module. A bare
 * name such as `process`, which CommonJS code in the bundle loads, maps to `node:process` only
 * when Node lists it in `builtinModules`.
 */
export function nodeBuiltin(specifier: string): string | undefined {
	if (specifier.startsWith("node:")) return specifier;
	return builtinModules.includes(specifier) ? `node:${specifier}` : undefined;
}

describe("Pi bundle", () => {
	it("finds every loader form, so the import check cannot miss one", () => {
		expect(
			moduleSpecifiers(
				[
					'import { a } from "node:fs";',
					'export { b } from "zod";',
					'import "side-effect";',
					'await import("node:path");',
					'require("fs");',
					'var x = __require("os");',
				].join("\n"),
			),
		).toEqual(["node:fs", "zod", "side-effect", "node:path", "fs", "os"]);
	});

	it("maps only real bare built-ins to node: names", () => {
		expect(
			["node:fs", "process", "buffer", "zod", "@vaultwire/protocol"].map(
				nodeBuiltin,
			),
		).toEqual(["node:fs", "node:process", "node:buffer", undefined, undefined]);
	});

	it("loads only Node built-ins", async () => {
		const specifiers = moduleSpecifiers(await readFile(bundlePath, "utf8"));
		expect(specifiers.length).toBeGreaterThan(0);
		expect(
			specifiers.filter((name) => nodeBuiltin(name) === undefined),
		).toEqual([]);
	});

	it("loads in Node and registers the events and tools", () => {
		const script = `
const events = [];
const tools = [];
const { default: factory } = await import(${JSON.stringify(pathToFileURL(bundlePath).href)});
await factory({ on: (name) => events.push(name), registerTool: (tool) => tools.push(tool.name) });
console.log(JSON.stringify({ events: events.sort(), tools: tools.sort() }));
`;
		const output = execFileSync("node", ["--input-type=module", "-e", script], {
			encoding: "utf8",
		});
		expect(JSON.parse(output)).toEqual({
			events: [
				"agent_settled",
				"before_agent_start",
				"input",
				"session_shutdown",
				"session_start",
				"tool_result",
			],
			tools: ["memory_propose", "memory_recall"],
		});
	});
});
