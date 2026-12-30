import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { constants } from "node:os";

/** Path of the macOS tool that holds a power assertion while a command runs. */
export const CAFFEINATE = "/usr/bin/caffeinate";

/** Signals that the wrapper sends on to the command, so no process stays after a stop. */
const FORWARDED_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * Give the command line that runs `command` without a system sleep in the middle.
 *
 * On macOS a closed lid starts a cycle of short sleeps. A sleep stops each process, and the
 * timers of the tests expire at the wake. `caffeinate -i -s` holds the idle-sleep and the
 * system-sleep assertions for the life of the command. Limit: macOS applies `-s` only on AC
 * power. On battery with a closed lid, the system can still sleep.
 *
 * `caffeinate` is the path of the tool, or `null` when the machine does not have it. Other
 * platforms, and a Mac without the tool, get the command unchanged.
 */
export function keepAwakeCommand(
	platform: string,
	caffeinate: string | null,
	command: readonly string[],
): string[] {
	if (platform === "darwin" && caffeinate !== null) {
		return [caffeinate, "-i", "-s", ...command];
	}
	return [...command];
}

/**
 * Give the exit code for a command that ended. A command that a signal stopped gives 128 plus
 * the signal number, as a shell does. An unknown signal gives 1.
 */
export function exitCodeOf(
	status: number | null,
	signal: NodeJS.Signals | null,
): number {
	if (status !== null) return status;
	const number = signal === null ? undefined : constants.signals[signal];
	return number === undefined ? 1 : 128 + number;
}

/**
 * Run the command from the arguments and give its exit code. Exit code 2 means no command.
 * Each signal in `FORWARDED_SIGNALS` goes to the command, and the wrapper waits for its end.
 * `caffeinate` overrides the tool path. Tests use it.
 */
export function run(
	argv: readonly string[],
	caffeinate: string | null = existsSync(CAFFEINATE) ? CAFFEINATE : null,
): Promise<number> {
	if (argv.length === 0) {
		console.error("Usage: bun tooling/keep-awake.ts <command> [arguments]");
		return Promise.resolve(2);
	}
	const [file, ...args] = keepAwakeCommand(process.platform, caffeinate, argv);
	return new Promise((resolve) => {
		const child = spawn(file as string, args, { stdio: "inherit" });
		for (const signal of FORWARDED_SIGNALS) {
			process.on(signal, () => child.kill(signal));
		}
		child.on("error", (error) => {
			console.error(error.message);
			resolve(127);
		});
		child.on("exit", (status, signal) => resolve(exitCodeOf(status, signal)));
	});
}

if (import.meta.main) {
	const override = process.env.KEEP_AWAKE_CAFFEINATE;
	const code = await (override === undefined
		? run(process.argv.slice(2))
		: run(process.argv.slice(2), override === "" ? null : override));
	process.exit(code);
}
