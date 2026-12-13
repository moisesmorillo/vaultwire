import { defineConfig } from "vitest/config";
import { createWorkerTestConfig } from "./tooling/vitest-config";

/**
 * Production-entry tests whose Vault object runs with `MEMORY_ENABLED`, so a capture writes
 * and projects a pilot note. Its own Wrangler configuration keeps the flag out of the other
 * F2 suites.
 */
export default defineConfig(
	createWorkerTestConfig(
		"src/index.ts",
		["test/f2-memory/**/*.test.ts"],
		[],
		"./wrangler.f2-memory.jsonc",
	),
);
