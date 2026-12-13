import { fileURLToPath } from "node:url";
import { readViteAliases } from "@vaultwire/tooling/vite-aliases";
import { defineConfig } from "vitest/config";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const aliases = readViteAliases(repositoryRoot, [
	"@memory-core/test-fixtures/*",
	"@memory-core/*",
	"@protocol/*",
]);

export default defineConfig({
	resolve: { alias: aliases },
	test: {
		include: ["test/**/*.test.ts"],
		passWithNoTests: false,
	},
});
