/**
 * Command options, debug output and the host program run of the cross-host smoke
 * (`smoke-hosts.ts`). A test checks them without a host program or a model call.
 *
 * A debug line holds a stage name and named fields only: host names, pair names, reason codes,
 * exit codes, signals and flags. It never holds a prompt, a model answer, host output, a path or
 * a token.
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { HOSTS, type HostName } from "@worker-tooling/memory-measure/fixtures";

/** One writer and reader pair. */
export interface SmokePair {
	/** Host that captures the fact. */
	writer: HostName;
	/** Host that must recall it. */
	reader: HostName;
}

/** Options of one smoke run. */
export interface SmokeOptions {
	/** Whether to print one debug line per stage and host step. */
	debug: boolean;
	/** Pairs to run, or `null` for all six. */
	pairs: SmokePair[] | null;
}

/**
 * Parse the smoke arguments: `--debug`, and `--pair <writer>:<reader>` any number of times to
 * run only those pairs (a real model run costs tokens). Throws on an unknown option, an unknown
 * host or a pair of one host.
 */
export function parseSmokeArgs(argv: readonly string[]): SmokeOptions {
	const options: SmokeOptions = { debug: false, pairs: null };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === "--debug") {
			options.debug = true;
			continue;
		}
		if (arg !== "--pair") throw new Error(`Unknown option ${arg}.`);
		const [writer, reader, ...rest] = (argv[index + 1] ?? "").split(":");
		index += 1;
		if (
			rest.length > 0 ||
			!isHost(writer) ||
			!isHost(reader) ||
			writer === reader
		)
			throw new Error(
				"--pair needs <writer>:<reader> with two different hosts.",
			);
		options.pairs = [...(options.pairs ?? []), { writer, reader }];
	}
	return options;
}

/** Whether `value` names a host. */
function isHost(value: string | undefined): value is HostName {
	return HOSTS.some((host) => host === value);
}

/** Exit of one host program run, without its output. */
export interface HostExit {
	/** Exit code, or `null` when the process ended by a signal or did not start. */
	code: number | null;
	/** Signal that ended the process, or `null`. */
	signal: string | null;
	/** Whether the run passed its time limit and was killed. */
	timedOut: boolean;
}

/**
 * Exit of one `execFile` run: `undefined` for a success, else the rejection error. Only the exit
 * code, the signal and the kill flag pass. The message, stdout and stderr of the error can hold
 * the prompt, the answer or a secret, so they never pass. A string code (a spawn error such as
 * `ENOENT`) gives `null`.
 */
export function hostExit(error: unknown): HostExit {
	if (error === undefined) return { code: 0, signal: null, timedOut: false };
	const failure = error as {
		code?: unknown;
		signal?: unknown;
		killed?: unknown;
	};
	return {
		code: typeof failure.code === "number" ? failure.code : null,
		signal: typeof failure.signal === "string" ? failure.signal : null,
		timedOut: failure.killed === true,
	};
}

/** Field value of a debug line: a name, a count or a flag, never free text. */
type DebugValue = string | number | boolean | null;

/** One debug line: `[smoke] <stage>` and each field as `name=value`. */
export function debugLine(
	stage: string,
	fields: Readonly<Record<string, DebugValue>>,
): string {
	return [
		`[smoke] ${stage}`,
		...Object.entries(fields).map(([name, value]) => `${name}=${value}`),
	].join(" ");
}

/** Answer and exit of one host program run. The answer is `""` when the run failed. */
export interface HostRunResult {
	/** Standard output of the program. */
	answer: string;
	/** Exit of the program. */
	exit: HostExit;
}

/**
 * Run one host program and return its standard output and exit. Standard input is closed at
 * once: Pi in print mode reads standard input to its end before it starts, so an open pipe makes
 * it wait until the time limit. A failed run gives no output, and its exit keeps only the fields
 * of {@link hostExit}. It never rejects.
 */
export function runHostProgram(
	program: string,
	args: readonly string[],
	options: {
		cwd: string;
		env: Record<string, string>;
		timeoutMs: number;
	},
): Promise<HostRunResult> {
	return new Promise((resolve) => {
		const child = execFile(
			program,
			[...args],
			{
				cwd: options.cwd,
				env: options.env,
				timeout: options.timeoutMs,
				maxBuffer: 16 * 1024 * 1024,
			},
			(error, stdout) =>
				resolve(
					error
						? { answer: "", exit: hostExit(error) }
						: { answer: stdout, exit: hostExit(undefined) },
				),
		);
		child.stdin?.end();
	});
}
