// @vitest-environment node
import { readdir, readFile } from "node:fs/promises";
import { APP_CSS } from "@console/app.css";
import { buildConsole, bundleConsole } from "@console-tools/build";
import { CONSOLE_CSS, listSelectors } from "@vaultwire/ui";
import { describe, expect, it } from "vitest";

/** Read one build output file. */
function output(name: string): Promise<string> {
	return readFile(new URL(`../dist/${name}`, import.meta.url), "utf8");
}

describe("console build", () => {
	it("writes the script and the stylesheet that the Worker embeds, and the same text each time", async () => {
		const written = await buildConsole();
		expect(await output("console.js.txt")).toBe(written.script);
		expect(await output("console.css.txt")).toBe(written.style);
		// The Worker names each file by a digest of its text, so the build must not vary.
		expect(await bundleConsole()).toEqual(written);
	});

	it("puts the design system sheet first, then the application rules", async () => {
		const { style } = await bundleConsole();
		expect(style).toBe(`${CONSOLE_CSS}\n${APP_CSS}`);
	});

	it("keeps the schema library and the stylesheet text out of the script", async () => {
		const { script } = await bundleConsole();
		expect(script.includes("ZodError")).toBe(false);
		expect(script.includes(".vw-dial{")).toBe(false);
		expect(script.length).toBeLessThan(200_000);
	});

	it("loads nothing from another origin and runs no text as code or markup", async () => {
		const { script, style } = await bundleConsole();
		const hosts = [...`${script}${style}`.matchAll(/https?:\/\/([^/"'`\s)]+)/g)]
			.map((match) => match[1])
			.filter((host) => host !== "www.w3.org");
		expect(hosts).toEqual([]);
		expect(/@import|url\(/.test(style)).toBe(false);
		expect(/\beval\(|new Function\(|\bimport\(/.test(script)).toBe(false);
	});

	it("never writes markup from text in the application source", async () => {
		const directory = new URL("../src/", import.meta.url);
		const files = (await readdir(directory, { recursive: true })).filter(
			(name) => /\.tsx?$/.test(name),
		);
		expect(files.length).toBeGreaterThan(15);
		const unsafe: string[] = [];
		for (const name of files) {
			const text = await readFile(new URL(name, directory), "utf8");
			if (
				/innerHTML|outerHTML|insertAdjacentHTML|dangerouslySetInnerHTML|document\.write/.test(
					text,
				)
			)
				unsafe.push(name);
		}
		expect(unsafe).toEqual([]);
	});

	it("is a step of each Wrangler configuration, so each Worker bundle has the current files", async () => {
		const directory = new URL("../../worker/", import.meta.url);
		const configs = (await readdir(directory)).filter((name) =>
			/^wrangler.*\.jsonc$/.test(name),
		);
		expect(configs.length).toBeGreaterThanOrEqual(4);
		for (const name of configs) {
			const text = await readFile(new URL(name, directory), "utf8");
			expect(text, name).toContain(
				'"build": { "command": "bun build.ts", "cwd": "../console" }',
			);
		}
	});

	it("names each application class with the design system prefix", () => {
		const foreign = listSelectors(APP_CSS).filter((selector) =>
			[...selector.matchAll(/\.([a-zA-Z_-][\w-]*)/g)].some(
				(match) => !/^(vw-|is-)/.test(match[1] ?? ""),
			),
		);
		expect(foreign).toEqual([]);
	});

	it("gives the device caption its full width in the bar view, so the last-seen time is not cut", () => {
		// The design system sizes that column for a short label. The console shows a state and a time.
		expect(APP_CSS).toContain(
			"@media (min-width:701px){.vw-devices--bars .vw-device{grid-template-columns:26px minmax(0,160px) minmax(60px,1fr) max-content}",
		);
		expect(APP_CSS).toContain(
			".vw-devices--bars .vw-device small{overflow:visible}",
		);
	});

	it("keeps a line of prose near 80 characters", () => {
		for (const rule of [
			".vw-prose{max-width:58ch}",
			"max-width:60ch",
			"max-width:62ch",
		])
			expect(APP_CSS).toContain(rule);
	});
});
