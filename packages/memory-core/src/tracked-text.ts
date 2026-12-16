/**
 * Check that a text is already in the tracked files of a checkout. Recall during work sends a
 * path, a test name, or a class or error code that is not public only after this check (agent-memory spec, "Recall when needed"), so data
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
	tests: readonly string[];
	/** Class names and error codes that a tracked source file must hold as whole words. */
	names: readonly string[];
}

/**
 * Extensions of source files. A data or text format such as `json`, `csv`, `sql` or `md` is not
 * one of them, because such a file can hold the name of a person or of a customer.
 */
const SOURCE_EXTENSIONS =
	"ts tsx mts cts js jsx mjs cjs vue svelte astro py pyi go rs rb php java kt kts scala groovy swift c h cc cpp cxx hpp hh m mm cs fs vb dart ex exs erl hs ml clj cljs lua pl pm r jl zig nim sh bash zsh bats ps1".split(
		" ",
	);

/** Git patterns of the tracked source files in the whole checkout. */
const SOURCE_FILES = SOURCE_EXTENSIONS.map((ext) => `:(top,icase)*.${ext}`);

/**
 * Git patterns that find each test file and read fewer files than {@link SOURCE_FILES}. They also
 * find data files, so {@link isTestSource} decides.
 */
const TEST_FILES = [
	":(top,icase)*test*",
	":(top,icase)*spec*",
	":(top,icase)*.rs",
] as const;

/** Path of a source file. */
const SOURCE_PATH = new RegExp(`\\.(?:${SOURCE_EXTENSIONS.join("|")})$`, "i");

/**
 * Whether the source file `path` can hold a test: its path has `test` or `spec` in it, or it is
 * Rust source, which holds its own tests.
 */
function isTestSource(path: string): boolean {
	return SOURCE_PATH.test(path) && /test|spec|\.rs$/i.test(path);
}

/** Environment of the Git commands: pathspecs are plain text, and nothing fetches or locks. */
const GIT_ENVIRONMENT = {
	GIT_NO_LAZY_FETCH: "1",
	GIT_OPTIONAL_LOCKS: "0",
};

/**
 * Texts of `query` that Git tracks in the checkout of `cwd`: the exact path of a tracked file, a
 * test name in a tracked test file ({@link isTestSource}), or a class name or an error code in any
 * tracked source file. It reads the working copy of these files. It gives `null` when Git fails or
 * passes `timeoutMs`. Then no text is known to be tracked, and the caller must send nothing. It
 * starts at most two Git processes, makes no network request and writes nothing.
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
	const texts = [...query.tests, ...query.names];
	const [files, lines] = await Promise.all([
		query.paths.length === 0
			? undefined
			: git(["ls-files", "-z", "--", ...query.paths], {
					GIT_LITERAL_PATHSPECS: "1",
				}),
		texts.length === 0
			? undefined
			: git([
					"grep",
					"--no-color",
					"--no-recurse-submodules",
					"--no-line-number",
					"--no-column",
					"--full-name",
					"-z",
					"-I",
					"-F",
					"-w",
					"-o",
					"-H",
					...texts.flatMap((text) => ["-e", text]),
					"--",
					...(query.names.length === 0 ? TEST_FILES : SOURCE_FILES),
				]),
	]);
	// `git grep` gives 1 when it finds nothing.
	if ((files && files.code !== 0) || (lines && lines.code > 1)) return null;
	const paths = new Set(files?.stdout.split("\0"));
	const inSource = new Set<string>();
	const inTests = new Set<string>();
	// Each line is the path from the top folder, a NUL and the text.
	for (const line of lines?.stdout.split("\n") ?? []) {
		const [path = "", text] = line.split("\0");
		if (text === undefined) continue;
		inSource.add(text);
		if (isTestSource(path)) inTests.add(text.normalize("NFC"));
	}
	return new Set([
		...query.paths.filter((path) => paths.has(path)),
		...query.tests.filter((name) => inTests.has(name)),
		...query.names.filter((name) => inSource.has(name)),
	]);
}
