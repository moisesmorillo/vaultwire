/**
 * Fresh host bundles for one measurement run. The harness builds its own copies of the host
 * package bundles into a temporary folder with `bun build`, like the Pi bundle test does. So a
 * run never uses a stale `dist/` folder, and it does not depend on the order in which the
 * workspace scripts build the packages.
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { HostName } from "@worker-tooling/memory-measure/fixtures";

/** Promise form of `execFile` for `bun build`. */
const run = promisify(execFile);

/** Repository root. */
export const REPOSITORY_ROOT = fileURLToPath(
	new URL("../../../../", import.meta.url),
);

/** Package folder of each host. */
export const HOST_PACKAGES: Readonly<Record<HostName, string>> = {
	claude: join(REPOSITORY_ROOT, "packages", "memory-claude-code"),
	codex: join(REPOSITORY_ROOT, "packages", "memory-codex"),
	pi: join(REPOSITORY_ROOT, "packages", "memory-pi"),
};

/** Built bundle paths of one host. `hook` and `mcp` are absent for Pi, `extension` for others. */
export interface HostBundles {
	/** Folder of the bundles, which plays the `dist/` folder of the package. */
	dist: string;
	/** Program bundle, `vaultwire-memory` with `enroll`, `status` and `flush`. */
	cli: string;
	/** Hook command bundle of Claude Code and Codex. */
	hook?: string;
	/** MCP server bundle of Claude Code and Codex. */
	mcp?: string;
	/** Detached retry bundle of Claude Code and Codex, which `hook.js` starts from its folder. */
	retry?: string;
	/** Pi extension bundle. */
	extension?: string;
}

/** Entry files of each host, by bundle name. */
const ENTRIES: Readonly<Record<HostName, Record<string, string>>> = {
	claude: {
		hook: "src/hook-main.ts",
		mcp: "src/mcp-main.ts",
		cli: "src/cli-main.ts",
		retry: "src/retry-main.ts",
	},
	codex: {
		hook: "src/hook-main.ts",
		mcp: "src/mcp-main.ts",
		cli: "src/cli-main.ts",
		retry: "src/retry-main.ts",
	},
	pi: { extension: "src/extension.ts", cli: "src/cli-main.ts" },
};

/**
 * Build the bundles of `host` into `<out>/<host>/dist` with `bun build --target=node`, from the
 * package folder so Bun resolves the workspace aliases. Throws when a build fails.
 */
export async function buildHostBundles(
	host: HostName,
	out: string,
): Promise<HostBundles> {
	const dist = join(out, host, "dist");
	await mkdir(dist, { recursive: true });
	const bundles: HostBundles = { dist, cli: join(dist, "cli.js") };
	for (const [name, entry] of Object.entries(ENTRIES[host])) {
		const outfile = join(dist, `${name}.js`);
		await run(
			"bun",
			["build", entry, "--target=node", "--format=esm", "--outfile", outfile],
			{ cwd: HOST_PACKAGES[host], maxBuffer: 16 * 1024 * 1024 },
		);
		(bundles as unknown as Record<string, string>)[name] = outfile;
	}
	return bundles;
}
