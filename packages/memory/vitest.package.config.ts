import { fileURLToPath } from "node:url";
import { readViteAliases } from "@vaultwire/tooling/vite-aliases";
import { defineConfig } from "vitest/config";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

/** Vitest configuration of the tarball checks, which the `build` script runs after the build. */
export default defineConfig({
	resolve: { alias: readViteAliases(repositoryRoot, ["@memory-package/*"]) },
	test: {
		include: ["package-test/**/*.test.ts"],
		passWithNoTests: false,
		testTimeout: 60_000,
	},
});
