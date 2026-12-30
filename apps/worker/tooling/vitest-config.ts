import { fileURLToPath } from "node:url";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { readViteAliases } from "@vaultwire/tooling/vite-aliases";
import type { ViteUserConfig as UserConfig } from "vitest/config";

/** Build an official Workers test configuration for one Worker entry and test subset. */
export function createWorkerTestConfig(
	main: string,
	include: string[],
	exclude: string[],
	configPath = "./wrangler.jsonc",
): UserConfig {
	const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
	const aliases = readViteAliases(repositoryRoot, [
		"@worker/test-fixtures/*",
		"@worker/*",
		"@protocol/*",
		"@ui/*",
	]);
	return {
		resolve: { alias: aliases },
		plugins: [cloudflareTest({ main, wrangler: { configPath } })],
		test: {
			fsModuleCache: false,
			globalSetup: [
				fileURLToPath(new URL("./build-console.ts", import.meta.url)),
			],
			include,
			exclude,
		},
	};
}
