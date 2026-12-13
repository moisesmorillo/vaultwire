import { defineConfig } from "vitest/config";
import { createWorkerTestConfig } from "./tooling/vitest-config";

const base = createWorkerTestConfig(
	"src/index.ts",
	["test/f2/mcp-structured-query-benchmark.test.ts"],
	[],
	"./wrangler.f2.jsonc",
);

/**
 * Run the structured query benchmark. `VAULTWIRE_BENCH=1` enables the long runs. Vitest hides the
 * console of passed tests by default, so `silent: false` shows it, and only table lines pass.
 */
export default defineConfig({
	...base,
	test: {
		...base.test,
		provide: { vaultwireBench: process.env.VAULTWIRE_BENCH === "1" },
		testTimeout: 3_600_000,
		hookTimeout: 600_000,
		silent: false,
		onConsoleLog: (log) =>
			log.includes(" | ") || log.includes("bytes in") ? undefined : false,
	},
});
