/**
 * Command options, debug output and the host program run of the cross-host smoke
 * (`smoke-hosts.ts`). A test checks them without a host program or a model call.
 *
 * A debug line holds a stage name and named fields only: host names, pair names, reason codes,
 * exit codes, signals and flags. It never holds a prompt, a model answer, host output, a path or
 * a token.
 * @packageDocumentation
 */
import { type ChildProcess, execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { HOSTS, type HostName } from "@worker-tooling/memory-measure/fixtures";
import {
	NATURAL_NAMES,
	type NaturalName,
} from "@worker-tooling/memory-measure/smoke-natural";

/** Most runs of one natural session on one host, because each run costs tokens. */
const MAX_REPEAT = 20;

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
	/** Whether to run the natural sessions (`smoke-natural.ts`) and not the pairs. */
	natural: boolean;
	/** Hosts of the natural sessions, or `null` for all three. */
	hosts: HostName[] | null;
	/** Natural sessions to run, or `null` for all. */
	sessions: NaturalName[] | null;
	/** Whether Claude Code and Pi get the skill of the memory package in a natural session. */
	skill: boolean;
	/** Runs of each natural session on each host. */
	repeat: number;
	/** Absolute folder that gets the host events of each natural session, or `null`. */
	eventsFolder: string | null;
}

/**
 * Parse the smoke arguments: `--debug`, and `--pair <writer>:<reader>` any number of times to
 * run only those pairs (a real model run costs tokens). `--natural` runs the natural sessions, and
 * `--host <host>` and `--session <name>` limit them. `--repeat <n>` runs each one `n` times.
 * `--no-skill` leaves out the skill of the memory package, so only the tool texts guide the model.
 * `--events <folder>` keeps the host events, which hold the text of the model. Throws on an unknown
 * option or value, a pair of one host, or options of the two modes together.
 */
export function parseSmokeArgs(argv: readonly string[]): SmokeOptions {
	const options: SmokeOptions = {
		debug: false,
		pairs: null,
		natural: false,
		hosts: null,
		sessions: null,
		skill: true,
		repeat: 1,
		eventsFolder: null,
	};
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === "--debug") {
			options.debug = true;
			continue;
		}
		if (arg === "--natural") {
			options.natural = true;
			continue;
		}
		if (arg === "--host") {
			index += 1;
			const host = argv[index];
			if (!isHost(host)) throw new Error("--host needs claude, codex or pi.");
			options.hosts = [...(options.hosts ?? []), host];
			continue;
		}
		if (arg === "--no-skill") {
			options.skill = false;
			continue;
		}
		if (arg === "--session") {
			index += 1;
			const session = NATURAL_NAMES.find((name) => name === argv[index]);
			if (session === undefined)
				throw new Error(`--session needs one of ${NATURAL_NAMES.join(", ")}.`);
			options.sessions = [...(options.sessions ?? []), session];
			continue;
		}
		if (arg === "--repeat") {
			index += 1;
			options.repeat = Number(argv[index]);
			if (
				!Number.isInteger(options.repeat) ||
				options.repeat < 1 ||
				options.repeat > MAX_REPEAT
			)
				throw new Error(`--repeat needs a number from 1 to ${MAX_REPEAT}.`);
			continue;
		}
		if (arg === "--events") {
			index += 1;
			const folder = argv[index] ?? "";
			if (!isAbsolute(folder))
				throw new Error("--events needs an absolute path.");
			options.eventsFolder = folder;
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
	const naturalOnly = [
		["--host", options.hosts !== null],
		["--session", options.sessions !== null],
		["--no-skill", !options.skill],
		["--repeat", options.repeat !== 1],
		["--events", options.eventsFolder !== null],
	] as const;
	const misplaced = naturalOnly.find(([, given]) => given);
	if (misplaced && !options.natural)
		throw new Error(`${misplaced[0]} needs --natural.`);
	if (options.pairs !== null && options.natural)
		throw new Error("--pair does not work with --natural.");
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
	/** Standard output of a successful run, else `""`. */
	answer: string;
	/**
	 * Standard output of the run, also of a failed one. Only the cleanup reads it (the Codex
	 * thread IDs). It never reaches the smoke output.
	 */
	output: string;
	/** Exit of the program. */
	exit: HostExit;
}

/**
 * Run one host program and return its standard output and exit. Standard input is closed at
 * once: Pi in print mode reads standard input to its end before it starts, so an open pipe makes
 * it wait until the time limit. A failed run gives an empty answer, and its exit keeps only the
 * fields of {@link hostExit}. {@link stopHostPrograms} can stop the run. It never rejects.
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
	if (stopped)
		return Promise.resolve({
			answer: "",
			output: "",
			exit: { code: null, signal: "SIGTERM", timedOut: false },
		});
	return new Promise((resolve) => {
		let child: ChildProcess | undefined;
		child = execFile(
			program,
			[...args],
			{
				cwd: options.cwd,
				env: options.env,
				timeout: options.timeoutMs,
				maxBuffer: 16 * 1024 * 1024,
			},
			(error, stdout) => {
				if (child) RUNNING.delete(child);
				resolve(
					error
						? { answer: "", output: stdout ?? "", exit: hostExit(error) }
						: { answer: stdout, output: stdout, exit: hostExit(undefined) },
				);
			},
		);
		RUNNING.add(child);
		child.stdin?.end();
	});
}

/**
 * Host programs that {@link runHostProgram} started and that did not exit yet. The signal
 * cleanup of the smoke stops them first, so no program writes a new session file after the
 * cleanup lists its targets.
 */
const RUNNING = new Set<ChildProcess>();

/** Whether {@link stopHostPrograms} ran. After it, {@link runHostProgram} starts no program. */
let stopped = false;

/**
 * Send `SIGTERM` to every running host program and wait until each one exits, at most
 * `graceMs` milliseconds. A program that did not stop by then gets `SIGKILL`. Later calls of
 * {@link runHostProgram} start no program and report `SIGTERM`.
 */
export async function stopHostPrograms(graceMs = 5_000): Promise<void> {
	stopped = true;
	await Promise.all(
		[...RUNNING].map(
			(child) =>
				new Promise<void>((resolve) => {
					if (child.exitCode !== null || child.signalCode !== null) {
						resolve();
						return;
					}
					const timer = setTimeout(() => child.kill("SIGKILL"), graceMs);
					child.once("exit", () => {
						clearTimeout(timer);
						resolve();
					});
					child.kill("SIGTERM");
				}),
		),
	);
}

/** Synthetic fact of one smoke pair. */
export interface PairFact {
	/** Name that the reader prompt asks for, unique per pair. */
	identifier: string;
	/** Value of the fact, unique per pair and run. The reader passes when its answer holds it. */
	marker: string;
}

/**
 * Fact of the pair `writer` to `reader`. The full host names keep the six pairs apart: two
 * writers with one first letter (`claude`, `codex`) and one reader would otherwise share an
 * identifier, and the reader could recall the fact of the other pair. `random` is a number in
 * `[0, 1)`, for example `Math.random()`.
 */
export function pairFact(
	writer: HostName,
	reader: HostName,
	random: number,
): PairFact {
	/** `name` with an upper-case first letter. */
	const title = (name: string) =>
		`${name.charAt(0).toUpperCase()}${name.slice(1)}`;
	return {
		identifier: `smokeMarker${title(writer)}${title(reader)}`,
		marker: `smk${writer}${reader}${Math.floor(random * 1e6)}`,
	};
}
