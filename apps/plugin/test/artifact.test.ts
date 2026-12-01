import { existsSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { resolve } from "node:path";
import { buildPlugin } from "@plugin-tools/build";
import { describe, expect, it } from "vitest";

const outputDirectory = resolve(import.meta.dirname, "../dist");

describe("production plugin artifact", () => {
	it("emits a stable bundle without the diagnostic action and a separate opt-in package", async () => {
		const result = await buildPlugin();
		const diagnosticDirectory = resolve(outputDirectory, "iphone-link-probe");
		const diagnosticResult = await buildPlugin({ iphoneLinkProbe: true });
		const stableBundle = readFileSync(
			resolve(outputDirectory, "main.js"),
			"utf8",
		);
		const diagnosticBundle = readFileSync(
			resolve(diagnosticDirectory, "main.js"),
			"utf8",
		);
		const manifest = JSON.parse(
			readFileSync(resolve(outputDirectory, "manifest.json"), "utf8"),
		);
		const bundle = readFileSync(resolve(outputDirectory, "main.js"), "utf8");
		const metafile = result.metafile;
		if (!metafile)
			throw new Error("esbuild did not return the requested metafile");
		const builtinNames = new Set(
			builtinModules.map((name) => name.replace(/^node:/, "")),
		);
		/** Detects Node builtin imports and their subpaths in the emitted plugin artifact. */
		const isBuiltin = (specifier: string) =>
			specifier.startsWith("node:") ||
			builtinNames.has(specifier) ||
			[...builtinNames].some((name) => specifier.startsWith(`${name}/`));

		expect(existsSync(resolve(outputDirectory, "main.js"))).toBe(true);
		expect(existsSync(resolve(outputDirectory, "manifest.json"))).toBe(true);
		expect(manifest.id).toBe("vaultwire");
		expect(manifest.name).toBe("Vaultwire");
		expect(manifest.description).toBe(
			"Self-hosted vault sync and storage, with MCP tools for AI agents.",
		);
		expect(manifest.minAppVersion).toBe("1.13.0");
		expect(manifest.isDesktopOnly).toBe(false);
		const sourceManifest = JSON.parse(
			readFileSync(resolve(import.meta.dirname, "../manifest.json"), "utf8"),
		) as { version: string };
		expect(manifest.version).toBe(sourceManifest.version);
		expect(bundle).toMatch(/module\.exports|exports\./);
		expect(stableBundle).not.toContain("vaultwire/iphone-link-probe");
		expect(diagnosticBundle).toContain("vaultwire/iphone-link-probe");
		expect(existsSync(resolve(diagnosticDirectory, "manifest.json"))).toBe(
			true,
		);
		const diagnosticMetafile = diagnosticResult.metafile;
		if (!diagnosticMetafile)
			throw new Error("esbuild did not return the diagnostic metafile");
		const diagnosticRuntimeImports = Object.values(
			diagnosticMetafile.outputs,
		).flatMap((output) => output.imports);
		expect(
			diagnosticRuntimeImports
				.filter((item) => item.external)
				.map((item) => item.path),
		).toEqual(["obsidian", "obsidian"]);
		expect(diagnosticRuntimeImports.some((item) => isBuiltin(item.path))).toBe(
			false,
		);

		const runtimeImports = Object.values(metafile.outputs).flatMap(
			(output) => output.imports,
		);
		expect(
			runtimeImports.filter((item) => item.external).map((item) => item.path),
		).toEqual(["obsidian", "obsidian"]);
		expect(runtimeImports.some((item) => isBuiltin(item.path))).toBe(false);
		expect(
			Object.keys(metafile.inputs).some((input) =>
				/(^|\/)(node:|electron|bun:|node_modules\/(@types\/node|typescript\/))/i.test(
					input,
				),
			),
		).toBe(false);
	});
});
