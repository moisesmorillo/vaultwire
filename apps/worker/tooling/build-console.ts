/**
 * Vitest global setup of the Worker suites. The Worker embeds the build output of the owner
 * console, which is not in the repository. This setup builds it before the first test file, so a
 * fresh checkout and a changed console source both test the current application.
 * @packageDocumentation
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** Build the owner console. Throws with the build output when the build fails. */
export default function setup(): void {
	const result = spawnSync("bun", ["build.ts"], {
		cwd: fileURLToPath(new URL("../../console/", import.meta.url)),
		encoding: "utf8",
	});
	if (result.error) throw result.error;
	if (result.status !== 0)
		throw new Error(
			`The owner console build failed:\n${result.stdout}${result.stderr}`,
		);
}
