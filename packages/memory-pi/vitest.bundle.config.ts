import { defineConfig } from "vitest/config";

/** Vitest configuration of the bundle checks, which the `build` script runs after the bundle. */
export default defineConfig({
	test: {
		include: ["bundle-test/**/*.test.ts"],
		passWithNoTests: false,
		testTimeout: 30_000,
	},
});
