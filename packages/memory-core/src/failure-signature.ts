/**
 * Signature of one failed shell command (agent-memory spec, "Recall when needed"). An allow rule
 * decides what can leave the machine, because no list of forbidden texts is complete. A term is
 * one of these:
 *
 * 1. a failure name with a closed shape ({@link isFailureCode}, {@link isFailureClass}) that is
 *    public ({@link isPublicFailureName}) or that a tracked source file holds;
 * 2. the path of a file that Git tracks in the checkout;
 * 3. the name of a failed test of a known test runner that a tracked test file holds as text.
 *
 * {@link failureCandidates} reads the output and starts no process. {@link failureSignature}
 * then asks Git about the paths, the test names and the failure names that are not public. No model call takes part.
 * @packageDocumentation
 */
import { runsTestRunner } from "@memory-core/commands";
import {
	isCommonFailureName,
	isFailureClass,
	isFailureCode,
	isPublicFailureName,
	isSqlState,
} from "@memory-core/failure-names";
import {
	holdsSecret,
	isSafeTerm,
	isSecretLabel,
	joinLabelPhrases,
} from "@memory-core/query-terms";
import type { CommandRunner } from "@memory-core/secrets";
import { trackedTexts } from "@memory-core/tracked-text";
import { isMemoryIdentifier } from "@vaultwire/protocol";

/** Most characters of the output that the rules read, from its end. */
const MAX_OUTPUT_CHARS = 16 * 1024;

/** Most terms of one signature. */
const MAX_TERMS = 8;

/** Most texts of each kind (paths, test names, failure names) that one check sends to Git. */
const MAX_CHECKED = 32;

/** Longest failed test name, in characters. A longer name is most likely another text. */
const MAX_TEST_NAME = 100;

/** Fewest words of a test name that is not an identifier. A shorter one is a normal phrase. */
const MIN_TEST_WORDS = 3;

/** Longest word that the rules read, so a long one costs no time. */
const MAX_WORD = 300;

/** Longest line that can report a failed test, in characters. */
const MAX_TEST_LINE = 400;

/** Most lines between the number of a Mocha failure and the name of its test. */
const MAX_MOCHA_LINES = 6;

/** One term of a failure signature. */
export interface FailureTerm {
	/** The term as the output gave it. */
	text: string;
	/** Whether the term is a file path. A path alone does not name the failure. */
	path: boolean;
	/** Whether many unrelated failures share the term, so it does not name this one alone. */
	common: boolean;
}

/** Possible terms of one failure. Only public failure names need no check of Git. */
export interface FailureCandidates {
	/** Error codes, in text order. */
	codes: readonly string[];
	/** Names of failed tests. Empty when the command is no known test runner. */
	tests: readonly string[];
	/** Exception classes. */
	classes: readonly string[];
	/** File paths relative to the folder of the command. */
	paths: readonly string[];
}

/** File names that each package has. */
const COMMON_FILE =
	/(?:^|\/)(?:(?:index|main|mod|lib|__init__|setup|conftest|config|package|tsconfig)\.[A-Za-z0-9]+|[\w.-]+\.lock)$/;

/** File path shape: the last part has an extension, or it is a well-known build file. */
const FILE =
	/(?:^|\/)(?:[^/]*[^/.][^/]*\.[A-Za-z0-9]{1,8}|Makefile|Dockerfile|Justfile|Gemfile|Rakefile|Procfile)$/;

/** Failed test lines of the common runners. The first group is the name, or its full path. */
const FAILED_TESTS: readonly RegExp[] = [
	/^\s*--- FAIL: (\S+)/,
	/^FAILED \S+?::(\S+)/,
	/^test (\S+) \.\.\. FAILED/,
	/^\s*not ok \d+ -? ?(.+?)(?: # .*)?$/,
	/^\s*\(fail\) (.+?)(?: \[[\d.]+ ?m?s\])?$/,
	/^\s*FAIL\s+(?:\|[^|]+\|\s+)?\S+ > (.+)$/,
	/^\s*[×✗✖✕] (.+?)(?:\s+\(?\d+(?:\.\d+)? ?m?s\)?)?$/,
	/^\s*● (.+)$/,
];

/** Terminal color and style codes. */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g");

/** Names of one line, for the label filter. `/`, `:`, `=` and quotes end a name. */
const NAME = /[\p{L}\p{N}_.-]+/gu;

/** Texts of at most 300 characters between two equal quotes, after a character that is not part of a word. */
const QUOTED = /(?<![\p{L}\p{N}])(["'`])([^"'`]{1,300})\1/gu;

/**
 * Position in `line` after the first name that labels a secret, or `undefined`. A public failure
 * name such as `ERR_TOKEN_EXPIRED` and a part of a path are no labels, except before `=`.
 */
function labelEnd(line: string): number | undefined {
	for (const match of line.matchAll(NAME)) {
		const end = match.index + match[0].length;
		const name = match[0].replace(/[.-]+$/, "");
		if (!isSecretLabel(name)) continue;
		const rest = line.slice(end);
		const assigned = /^["'`]?\s*(?:=|:(?!\d|:))/.test(rest);
		const inPath = line[match.index - 1] === "/" || rest.startsWith("/");
		if (inPath && !assigned) continue;
		const last = name.split(".").at(-1) ?? "";
		if (
			(isFailureCode(last) || isFailureClass(last)) &&
			!/^["'`]?\s*=/.test(rest)
		)
			continue;
		return end;
	}
	return undefined;
}

/** One line after the label filter. */
interface VisibleLine {
	/** Text that the rules can read. */
	text: string;
	/** Whether a secret label cut the end of the line. */
	cut: boolean;
}

/**
 * Lines of `text` without the values of secret labels. The rest of a line after a label goes
 * away. The next line also goes away when the label has no value on its line, or when the line
 * continues with `\`.
 */
function visibleLines(text: string): VisibleLine[] {
	const lines: VisibleLine[] = [];
	let hidden = false;
	for (const line of text.split("\n")) {
		if (hidden) {
			hidden = line.trim() === "" || /\\\s*$/.test(line);
			continue;
		}
		const end = labelEnd(line);
		if (end === undefined) {
			lines.push({ text: line, cut: false });
			continue;
		}
		const value = line.slice(end);
		hidden = /\\\s*$/.test(value) || !/[\p{L}\p{N}]/u.test(value);
		lines.push({ text: line.slice(0, end), cut: true });
	}
	return lines;
}

/** Name of the failed test that the runner line `line` reports, or `undefined`. */
function reportedTest(line: string): string | undefined {
	for (const pattern of FAILED_TESTS) {
		const name = pattern.exec(line)?.[1];
		if (name !== undefined) return name;
	}
	return undefined;
}

/**
 * Test names of `lines` in the form that the source code has: the last part of a name path, with
 * no parameters. A Go subtest gives its test function and its name with spaces. A subtest name with
 * a secret word stays out. A cut line gives only a name of one word, because the rest of a phrase
 * went away.
 */
function failedTests(lines: readonly VisibleLine[]): string[] {
	const names: string[] = [];
	let mocha = 0;
	for (const { text, cut } of lines) {
		if (text.length > MAX_TEST_LINE) continue;
		mocha = /^\s*\d+\) \S/.test(text) ? MAX_MOCHA_LINES : mocha - 1;
		const inMocha = mocha > 0 ? /^\s{4,}(\S.*):$/.exec(text)?.[1] : undefined;
		if (inMocha !== undefined) mocha = 0;
		const full = inMocha ?? reportedTest(text);
		if (full === undefined) continue;
		const last = (full.split(/ > | › |::/).at(-1) ?? "").trim();
		const single = !/\s/.test(last);
		const parts = single ? last.replace(/\[.*$/, "").split("/") : [last];
		const [first = "", ...subtests] = parts;
		if (single || !cut) names.push(first);
		const plain = subtests.filter((part) => !isSecretLabel(part));
		names.push(...plain.map((part) => part.replaceAll("_", " ")));
	}
	return names.filter((name) => {
		const words = name.split(/\s+/);
		return (
			name.length <= MAX_TEST_NAME &&
			words.every(isSafeTerm) &&
			(words.length === 1
				? isMemoryIdentifier(name)
				: words.length >= MIN_TEST_WORDS)
		);
	});
}

/** `word` without a leading `./`, a line and column number, and the punctuation after it. */
function bareWord(word: string): string {
	return word
		.trim()
		.replace(/^\.\//, "")
		.replace(/::.*$/, "")
		.replace(/(?::\d+)*[.:!?]*$/, "");
}

/** Whether `word` can be the path of a tracked file. */
function isFilePath(word: string): boolean {
	return (
		FILE.test(word) &&
		!word.includes(":") &&
		!/(?:^|\/)node_modules\//.test(word) &&
		isSafeTerm(word)
	);
}

/** End of `output` in the form that the rules read. A cut first line goes away. */
function readableEnd(output: string, cwd: string): string {
	const cut = output.length > MAX_OUTPUT_CHARS;
	const end = cut ? output.slice(-MAX_OUTPUT_CHARS) : output;
	const folder = `${cwd.replace(/\/+$/, "")}/`;
	return joinLabelPhrases(
		(cut ? end.slice(end.indexOf("\n") + 1) : end)
			.replace(ANSI, "")
			.replace(/\r\n?/g, "\n")
			.normalize("NFC")
			.replaceAll(`file://${folder}`, "")
			.replaceAll(folder, ""),
	);
}

/**
 * Possible terms of a failed `command` from its `output`. A text that holds a secret gives none.
 * The value of a secret label goes away before any other rule. The text after `SQLSTATE` is the
 * only code without a prefix of its own. A path in the folder `cwd` gets its relative form. It
 * never throws.
 */
export function failureCandidates(
	output: string,
	cwd: string,
	command: string,
): FailureCandidates {
	const codes = new Set<string>();
	const classes = new Set<string>();
	const paths = new Set<string>();
	const text = readableEnd(output, cwd);
	if (holdsSecret(text))
		return { codes: [], tests: [], classes: [], paths: [] };
	const lines = visibleLines(text);
	for (const line of lines) {
		// A quoted path can hold spaces, so it goes out before the split into words.
		const words = line.text.replace(QUOTED, (whole, _quote, quoted: string) => {
			if (!quoted.includes("/")) return whole;
			const path = bareWord(quoted);
			if (isFilePath(path)) paths.add(path);
			return " ";
		});
		let afterSqlState = false;
		for (const raw of words.split(/[\s()[\]{}<>"'`,;|=]+/)) {
			const word = raw.length > MAX_WORD ? "" : bareWord(raw);
			if (word === "") continue;
			const last = /^[\w.]+$/.test(word) ? (word.split(".").at(-1) ?? "") : "";
			if (isFailureCode(word) || (afterSqlState && isSqlState(word)))
				codes.add(word);
			else if (isFailureClass(last)) classes.add(last);
			else if (isFilePath(word)) paths.add(word);
			afterSqlState = word === "SQLSTATE";
		}
	}
	return {
		codes: [...codes],
		tests: runsTestRunner(command)
			? [...new Set(failedTests(lines))].slice(0, MAX_CHECKED)
			: [],
		classes: [...classes],
		// A path with a folder says more than a bare file name.
		paths: [...paths]
			.sort((a, b) => Number(b.includes("/")) - Number(a.includes("/")))
			.slice(0, MAX_CHECKED),
	};
}

/**
 * All texts of `candidates` in the order of a signature, or none when they cannot name a failure
 * even if Git tracks each one. So a file list or a common code starts no more work.
 */
export function candidateTexts(candidates: FailureCandidates): string[] {
	const { codes, tests, classes, paths } = candidates;
	return namesFailure(candidateTerms(candidates))
		? [...codes, ...tests, ...classes, ...paths]
		: [];
}

/** Terms of `candidates` in the order of a signature: codes, tests, classes and paths. */
function candidateTerms(candidates: FailureCandidates): FailureTerm[] {
	/** Term for the public name `text`. */
	const named = (text: string): FailureTerm => ({
		text,
		path: false,
		common: isCommonFailureName(text),
	});
	return [
		...candidates.codes.map(named),
		...candidates.tests.map((text) => ({ text, path: false, common: false })),
		...candidates.classes.map(named),
		...candidates.paths.map((text) => ({
			text,
			path: true,
			common: COMMON_FILE.test(text),
		})),
	];
}

/**
 * Signature of a failure, at most eight terms: codes first, then test names, classes and paths.
 * Git must know each path, each test name and each failure name that is not public in the checkout
 * of `cwd`. It gives no term at all when Git fails or passes `timeoutMs`, and when no memory could pass {@link matchesFailure}.
 */
export async function failureSignature(
	candidates: FailureCandidates,
	cwd: string,
	timeoutMs: number,
	run?: CommandRunner,
): Promise<FailureTerm[]> {
	const { codes, classes, tests, paths } = candidates;
	const names = [...codes, ...classes].filter(
		(name) => !isPublicFailureName(name),
	);
	const tracked = await trackedTexts(
		cwd,
		{ paths, tests, names: names.slice(0, MAX_CHECKED) },
		timeoutMs,
		run,
	);
	if (tracked === null) return [];
	const local = new Set([...tests, ...paths, ...names]);
	const signature = candidateTerms(candidates)
		.filter(({ text }) => !local.has(text) || tracked.has(text))
		.slice(0, MAX_TERMS);
	return namesFailure(signature) ? signature : [];
}

/**
 * Whether the terms `held` together name one failure: a name that is not common, or a path that
 * is not common with a name of the same failure.
 */
function namesFailure(held: readonly FailureTerm[]): boolean {
	const names = held.filter((term) => !term.path);
	return (
		names.some((term) => !term.common) ||
		(names.length > 0 && held.some((term) => term.path && !term.common))
	);
}

/**
 * Whether `text` holds `term` as a whole: `ERR_A` is not in `ERR_A_B`, and `src/a.ts` is not in
 * `apps/src/a.ts`. A test name of several words ignores case and white space.
 */
export function holdsTerm(text: string, term: string): boolean {
	const phrase = /\s/.test(term);
	const body = term
		.split(/\s+/)
		.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
		.join("\\s+");
	const before = term.includes("/") ? "(?<![\\w./-])" : "(?<![\\w-])";
	const after = term.includes("/") ? "(?![\\w/-])" : "(?![\\w-])";
	return new RegExp(`${before}${body}${after}`, phrase ? "iu" : "u").test(text);
}

/**
 * Precision rule of recall during work: whether a memory with `text` belongs to the failure.
 * The text must hold a term of `fresh`, the new terms. The terms that it holds must also name
 * the failure: one name that is not common, or a path and a name. Common names alone never do.
 */
export function matchesFailure(
	text: string,
	signature: readonly FailureTerm[],
	fresh: ReadonlySet<string>,
): boolean {
	const held = signature.filter((term) => holdsTerm(text, term.text));
	return held.some((term) => fresh.has(term.text)) && namesFailure(held);
}
