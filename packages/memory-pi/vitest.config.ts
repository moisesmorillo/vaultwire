import { fileURLToPath } from "node:url";
import { readViteAliases } from "@vaultwire/tooling/vite-aliases";
import { defineConfig } from "vitest/config";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
/**
 * Aliases of this package, and the aliases that resolve the transitive source of the public
 * `@vaultwire/memory-core` export. The package source imports the core only through that export.
 */
const aliases = readViteAliases(repositoryRoot, [
	"@memory-pi/test-fixtures/*",
	"@memory-pi/*",
	"@memory-core/*",
	"@protocol/*",
]);

export default defineConfig({
	resolve: { alias: aliases },
	test: {
		include: ["test/**/*.test.ts"],
		passWithNoTests: false,
		testTimeout: 30_000,
	},
});
