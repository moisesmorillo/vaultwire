import { fileURLToPath } from "node:url";
import { readViteAliases } from "@vaultwire/tooling/vite-aliases";
import { defineConfig } from "vitest/config";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const aliases = readViteAliases(repositoryRoot, [
	"@protocol/*",
	"@ui/*",
	"@console/test-fixtures/*",
	"@console-tools/build",
	"@console/*",
]);

export default defineConfig({
	resolve: { alias: aliases },
	esbuild: { jsx: "automatic", jsxImportSource: "preact" },
	test: {
		environment: "happy-dom",
		// The device time zone of each test process, so a time string is the same on each machine.
		env: { TZ: "UTC" },
		include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
		passWithNoTests: false,
		testTimeout: 30_000,
	},
});
