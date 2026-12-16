import { fileURLToPath } from "node:url";
import { readViteAliases } from "@vaultwire/tooling/vite-aliases";
import { defineConfig } from "vitest/config";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

export default defineConfig({
	resolve: { alias: readViteAliases(repositoryRoot, ["@memory-package/*"]) },
	test: { include: ["test/**/*.test.ts"], passWithNoTests: false },
});
