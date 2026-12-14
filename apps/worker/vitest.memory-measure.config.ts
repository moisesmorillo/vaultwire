import { fileURLToPath } from "node:url";
import { readViteAliases } from "@vaultwire/tooling/vite-aliases";
import { defineConfig } from "vitest/config";

/** Repository root, the base of the alias paths. */
const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

/**
 * Vitest configuration of the memory measurement harness tests (OAB-76.7). They run in Node,
 * outside the Workers pool, because the harness starts a local workerd through Miniflare and
 * runs the host bundles as child processes. The harness test runs 100 turns per host, so the
 * test timeout is long. The file pool keeps one harness run at a time.
 */
export default defineConfig({
	resolve: {
		alias: readViteAliases(repositoryRoot, [
			"@worker-tooling/*",
			"@protocol/*",
		]),
	},
	test: {
		environment: "node",
		include: ["test/memory-measure/**/*.test.ts"],
		fileParallelism: false,
		testTimeout: 20_000,
		hookTimeout: 120_000,
	},
});
