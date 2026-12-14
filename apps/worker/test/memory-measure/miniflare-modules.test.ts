import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundleModules } from "@worker-tooling/miniflare-modules";
import { afterEach, describe, expect, it } from "vitest";

/** Temporary bundle folders to remove after each test. */
const folders: string[] = [];

afterEach(async () => {
	for (const folder of folders.splice(0))
		await rm(folder, { recursive: true, force: true });
});

describe("Miniflare module list of a Wrangler dry-run bundle", () => {
	it("lists the entry first, assets as Data or Text, and skips maps and the README", async () => {
		const bundle = await mkdtemp(join(tmpdir(), "vw-modules-"));
		folders.push(bundle);
		for (const name of [
			"a1b2-logo.png",
			"index.js",
			"index.js.map",
			"c3d4-favicon.ico",
			"e5f6-guide.md",
			"README.md",
		])
			await writeFile(join(bundle, name), "x");
		const modules = await bundleModules(bundle);
		expect(modules[0]).toEqual({
			type: "ESModule",
			path: join(bundle, "index.js"),
		});
		expect(
			modules
				.slice(1)
				.map((module) => [module.type, module.path.slice(bundle.length + 1)])
				.sort(),
		).toEqual([
			["Data", "a1b2-logo.png"],
			["Data", "c3d4-favicon.ico"],
			["Text", "e5f6-guide.md"],
		]);
	});

	it("throws when the bundle has no index.js entry", async () => {
		const bundle = await mkdtemp(join(tmpdir(), "vw-modules-"));
		folders.push(bundle);
		await writeFile(join(bundle, "other.js"), "x");
		await expect(bundleModules(bundle)).rejects.toThrow(/index\.js/);
	});
});
