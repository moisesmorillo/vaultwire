import { fileURLToPath } from "node:url";
import { readViteAliases } from "@vaultwire/tooling/vite-aliases";
import { defineConfig } from "vitest/config";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const aliases = readViteAliases(repositoryRoot, [
	"@protocol/*",
	"@plugin/*",
	"@plugin-tools/build",
]);

export default defineConfig({
	define: {
		__VAULTWIRE_IPHONE_LINK_PROBE__: "true",
	},
	resolve: {
		alias: [
			...aliases,
			{
				find: "obsidian",
				replacement: fileURLToPath(
					new URL("./test/obsidian.ts", import.meta.url),
				),
			},
		],
	},
	test: {
		include: ["test/**/*.test.ts"],
		testTimeout: 30_000,
	},
});
