import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

/** Path of the macOS tool that holds a power assertion while a command runs. */
const CAFFEINATE = "/usr/bin/caffeinate";

/**
 * Give the command line that runs `command` without a system sleep in the middle.
 *
 * On macOS a closed lid starts a cycle of short sleeps. A sleep stops each process, and the
 * timers of the tests expire at the wake. `caffeinate -i -s` holds the idle-sleep and the
 * system-sleep assertions for the life of the command. Other platforms, and a Mac without
 * the tool, get the command unchanged.
 */
export function keepAwakeCommand(
	platform: string,
	hasCaffeinate: boolean,
	command: readonly string[],
): string[] {
	if (platform === "darwin" && hasCaffeinate) {
		return ["caffeinate", "-i", "-s", ...command];
	}
	return [...command];
}

/**
 * Run the command from the arguments and give its exit code. Exit code 2 means no command.
 * A command that a signal stops gives exit code 1.
 */
function main(argv: readonly string[]): number {
	if (argv.length === 0) {
		console.error("Usage: bun tooling/keep-awake.ts <command> [arguments]");
		return 2;
	}
	const [file, ...args] = keepAwakeCommand(
		process.platform,
		existsSync(CAFFEINATE),
		argv,
	);
	const result = spawnSync(file as string, args, { stdio: "inherit" });
	if (result.error) {
		console.error(result.error.message);
		return 1;
	}
	return result.status ?? 1;
}

if (import.meta.main) {
	process.exit(main(process.argv.slice(2)));
}
