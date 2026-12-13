/**
 * Checks of the built Pi bundle. The `build` script runs them after `bun build`, outside the
 * parallel test phase, because the bundle build loads the CPU enough to break timing tests of
 * other packages.
 */
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

/** Root of this package. */
const packageRoot = fileURLToPath(new URL("../", import.meta.url));

/** Path of the bundle that the `build` script wrote just before this test. */
const bundlePath = join(packageRoot, "dist", "extension.js");

describe("Pi bundle", () => {
	it("imports only Node built-ins", async () => {
		const source = await readFile(bundlePath, "utf8");
		const specifiers = [
			...source.matchAll(
				/(?:^|[\s;])(?:import|export)\b[^"'`]*?from\s*["']([^"']+)["']/gm,
			),
			...source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g),
			...source.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g),
		].map((match) => match[1]);
		expect(specifiers.length).toBeGreaterThan(0);
		expect(specifiers.filter((name) => !name?.startsWith("node:"))).toEqual([]);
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
				"session_shutdown",
				"tool_result",
			],
			tools: ["memory_propose", "memory_recall"],
		});
	});
});
