/**
 * Assemble the npm package in a folder and pack it. It runs with Bun. It never publishes.
 * @packageDocumentation
 */
import { execFileSync } from "node:child_process";
import { chmod, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { bundledPackages, checkPackage } from "@memory-package/content";
import {
	BUNDLES,
	moveBundlePaths,
	npmManifest,
	PACKAGE_FILES,
	PACKAGE_NAME,
	pluginManifest,
} from "@memory-package/layout";

/** Repository root, the base of every source path. */
const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));

/** Text of one repository file. */
function source(path: string): Promise<string> {
	return readFile(join(repositoryRoot, path), "utf8");
}

/** Version in the workspace manifest of this package. Release Please changes it. */
export async function sourceVersion(): Promise<string> {
	return (
		JSON.parse(await source("packages/memory/package.json")) as {
			version: string;
		}
	).version;
}

/** Write `text` to `path` in `folder` and create its parent folders. */
async function put(folder: string, path: string, text: string): Promise<void> {
	await mkdir(dirname(join(folder, path)), { recursive: true });
	await writeFile(join(folder, path), text);
}

/** Formatted JSON text with a final line break. */
function json(value: unknown): string {
	return `${JSON.stringify(value, null, "\t")}\n`;
}

/**
 * Replace `folder` with the complete package of `version`, check its content, and pack it.
 * Returns the path of the tarball, which is next to `folder`. Throws when a bundle fails or the
 * content check has a finding. Then no tarball exists.
 */
export async function assemblePackage(
	folder: string,
	version: string,
): Promise<string> {
	const tarball = join(dirname(folder), `${PACKAGE_NAME}-${version}.tgz`);
	await rm(tarball, { force: true });
	await rm(folder, { recursive: true, force: true });
	const bundled = new Set<string>();
	for (const { entry, output } of BUNDLES) {
		const result = await Bun.build({
			entrypoints: [join(repositoryRoot, "packages", entry)],
			outdir: folder,
			naming: output,
			target: "node",
			format: "esm",
			metafile: true,
			define: {
				VAULTWIRE_MEMORY_PACKAGE: JSON.stringify(`${PACKAGE_NAME}@${version}`),
			},
		});
		if (!result.success)
			throw new AggregateError(result.logs, `Bundle failed: ${entry}`);
		for (const input of Object.keys(result.metafile?.inputs ?? {}))
			if (input.includes("node_modules/"))
				for (const name of bundledPackages(
					input,
					await readFile(resolve(input), "utf8"),
				))
					bundled.add(name);
	}
	await chmod(join(folder, "dist/cli.js"), 0o755);
	for (const [host, target] of [
		["claude-code", "claude"],
		["codex", "codex"],
	] as const) {
		const root = `packages/memory-${host}`;
		const manifest = `.${target}-plugin/plugin.json`;
		await put(
			folder,
			manifest,
			json(
				pluginManifest(
					JSON.parse(await source(`${root}/${manifest}`)),
					target,
					version,
				),
			),
		);
		for (const [from, to] of [
			["hooks/hooks.json", "hooks.json"],
			[".mcp.json", "mcp.json"],
		] as const)
			await put(
				folder,
				`${target}/${to}`,
				moveBundlePaths(await source(`${root}/${from}`), target),
			);
	}
	for (const [host, target] of [
		["claude-code", "claude"],
		["codex", "codex"],
		["pi", "pi"],
	] as const)
		await cp(
			join(repositoryRoot, `packages/memory-${host}/skills`),
			join(folder, target, "skills"),
			{ recursive: true },
		);
	await put(folder, "package.json", json(npmManifest(version)));
	await put(folder, "LICENSE", await source("LICENSE"));
	for (const name of ["README.md", "THIRD_PARTY_NOTICES.md"])
		await put(folder, name, await source(`packages/memory/${name}`));

	// The MCP servers always hold these two, so an empty list means that the build output changed.
	if (!bundled.has("zod") || !bundled.has("yaml"))
		throw new Error("The build did not report the bundled packages.");
	const findings = await checkPackage(folder, {
		bundled: [...bundled].sort(),
		files: PACKAGE_FILES,
		privateText: [repositoryRoot, homedir()],
	});
	if (findings.length > 0)
		throw new Error(`Package content refused:\n${findings.join("\n")}`);
	execFileSync(
		"npm",
		["pack", "--ignore-scripts", "--pack-destination", dirname(folder)],
		{ cwd: folder, stdio: "pipe" },
	);
	return tarball;
}
