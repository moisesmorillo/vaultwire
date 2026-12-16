/**
 * Check that a text is already in the tracked files of a checkout. Recall during work sends a
 * path or a test name only after this check (agent-memory spec, "Recall when needed"), so data
 * that a command printed at run time stays on the machine.
 * @packageDocumentation
 */
import { type CommandRunner, runCommand } from "@memory-core/secrets";

/** Longest wait for the two Git commands of one check, in milliseconds. */
export const TRACKED_TEXT_TIMEOUT_MS = 500;

/** Texts to look for in one checkout. */
export interface TrackedQuery {
	/** Paths relative to the folder of the check. */
	paths: readonly string[];
	/** Test names that a tracked test file must hold as whole words on one line. */
	names: readonly string[];
}

/**
 * Tracked files that can hold a test name, in the whole checkout: each path with `test` or `spec`
 * in it, and Rust source, which holds its own tests. A data file with the name of a person is not
 * one of them, and the search reads less.
 */
const TEST_FILES = [
	":(top,icase)*test*",
	":(top,icase)*spec*",
	":(top)*.rs",
] as const;

/** Environment of the Git commands: pathspecs are plain text, and nothing fetches or locks. */
const GIT_ENVIRONMENT = {
	GIT_NO_LAZY_FETCH: "1",
	GIT_OPTIONAL_LOCKS: "0",
};

/**
 * Texts of `query` that Git tracks in the checkout of `cwd`: the exact path of a tracked file, or
 * a name in the working copy of a tracked test file ({@link TEST_FILES}). It gives `null` when Git fails or passes
 * `timeoutMs`. Then no text is known to be tracked, and the caller must send nothing. It starts
 * at most two Git processes, makes no network request and writes nothing.
 */
export async function trackedTexts(
	cwd: string,
	query: TrackedQuery,
	timeoutMs: number,
	run: CommandRunner = runCommand,
): Promise<ReadonlySet<string> | null> {
	/** Run one read-only Git command in `cwd`. The file monitor hook of the repository is off. */
	const git = (args: readonly string[], env: Record<string, string> = {}) =>
		run("git", ["-c", "core.fsmonitor=false", ...args], {
			cwd,
			timeoutMs,
			env: { ...GIT_ENVIRONMENT, ...env },
		});
	const [files, lines] = await Promise.all([
		query.paths.length === 0
			? undefined
			: git(["ls-files", "-z", "--", ...query.paths], {
					GIT_LITERAL_PATHSPECS: "1",
				}),
		query.names.length === 0
			? undefined
			: git([
					"grep",
					"--no-color",
					"--no-recurse-submodules",
					"--no-line-number",
					"--no-column",
					"-I",
					"-F",
					"-w",
					"-o",
					"-h",
					...query.names.flatMap((name) => ["-e", name]),
					"--",
					...TEST_FILES,
				]),
	]);
	// `git grep` gives 1 when it finds nothing.
	if ((files && files.code !== 0) || (lines && lines.code > 1)) return null;
	const paths = new Set(files?.stdout.split("\0"));
	const names = new Set(
		lines?.stdout.split("\n").map((line) => line.normalize("NFC")),
	);
	return new Set([
		...query.paths.filter((path) => paths.has(path)),
		...query.names.filter((name) => names.has(name)),
	]);
}
