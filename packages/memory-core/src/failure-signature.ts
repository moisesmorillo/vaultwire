/**
 * Signature of one failed shell command (agent-memory spec, "Recall when needed"). Fixed local
 * rules read the end of the command output and keep a few terms that name the failure: error
 * codes, failed test names, exception classes and paths in the checkout. Nothing else of the
 * output leaves this module. No model call takes part.
 * @packageDocumentation
 */
import {
	holdsSecret,
	isSafeTerm,
	secretValueFilter,
} from "@memory-core/query-terms";
import { isMemoryIdentifier } from "@vaultwire/protocol";

/** Most characters of the output that the rules read, from its end. */
const MAX_OUTPUT_CHARS = 16 * 1024;

/** Most terms of one signature. */
const MAX_TERMS = 8;

/** Longest failed test name, in characters. A longer name is most likely another text. */
const MAX_TEST_NAME = 100;

/** Fewest words of a test name that is not an identifier. A shorter one is a normal phrase. */
const MIN_TEST_WORDS = 3;

/** One term of a failure signature. */
export interface FailureTerm {
	/** The term as the output gave it. */
	text: string;
	/** Whether many unrelated failures share the term, so it does not name this one alone. */
	common: boolean;
}

/** Upper-case words that look like an error code and are none. */
const NOT_CODES = new Set(
	"ERROR ERRORS ERRORED EXPECTED EXIT EXITED EXCEPTION EXCEPTIONS EMPTY ENABLED ENTER EVERY EACH ELSE EVENT EVENTS EXISTS EXAMPLE EXTRA EITHER EXECUTE EXECUTED EXECUTING EXPORT EXTERNAL UTF-8 UTF-16 SHA-1 SHA-256 SHA-512 ISO-8601 SHA256 SHA512".split(
		" ",
	),
);

/** Codes, classes and file names that many unrelated failures share. */
const COMMON = new Set(
	(
		"EACCES EADDRINUSE EAGAIN EBADF EBUSY ECANCELED ECONNABORTED ECONNREFUSED ECONNRESET EEXIST EHOSTUNREACH EINVAL EIO EISDIR ELIFECYCLE EMFILE ENOENT ENOMEM ENOSPC ENOTDIR ENOTEMPTY ENOTFOUND EPERM EPIPE ERESOLVE ETIMEDOUT EUSAGE " +
		"MODULE_NOT_FOUND ERR_MODULE_NOT_FOUND ERR_ASSERTION ERR_INVALID_ARG_TYPE ERR_UNHANDLED_REJECTION ERR_TEST_FAILURE NODE_ENV NODE_OPTIONS NODE_MODULES " +
		"AggregateError AssertionError AttributeError ConnectionError EnvironmentError EvalError FileNotFoundError ImportError IndentationError IndexError KeyError ModuleNotFoundError NameError NotImplementedError OSError PermissionError RangeError RecursionError ReferenceError RuntimeError StopIteration SyntaxError SystemError TabError TimeoutError TypeError URIError UnicodeDecodeError UnicodeEncodeError ValueError ZeroDivisionError ZodError " +
		"ClassNotFoundException IOException IllegalArgumentException IllegalStateException IndexOutOfBoundsException NullPointerException NullReferenceException RuntimeException UnsupportedOperationException"
	).split(" "),
);

/** Compiler codes: one code covers each error of its kind in any file. */
const COMPILER_CODE = /^(?:TS\d{4,5}|E\d{4}|CS\d{4}|[A-Z]\d{3})$/;

/** File names that each package has. */
const COMMON_FILE =
	/(?:^|\/)(?:index|main|mod|lib|__init__|setup|config|package|tsconfig)\.[A-Za-z0-9]+$/;

/** Error code shapes: `ERR_X`, `PAY_4417`, `ENOENT`, `TS2345` and `PAY-1042`. */
const CODE =
	/^(?:[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|E[A-Z]{3,}|[A-Z]{1,5}\d{3,6}|[A-Z]{2,10}-\d+)$/;

/** Exception class shape. A bare `Error` or `Exception` names nothing. */
const CLASS = /^[A-Z][A-Za-z0-9]+(?:Error|Exception|Failure|Panic)$/;

/** Relative file path shape: at least one folder, and a file extension. */
const PATH = /^(?:[\w@.-]+\/)+[\w.-]+\.[A-Za-z0-9]{1,8}$/;

/** Failed test lines of the common runners. The first group is the name, or its full path. */
const FAILED_TESTS: readonly RegExp[] = [
	/^\s*--- FAIL: (\S+)/,
	/^FAILED \S+?::(\S+)/,
	/^test (\S+) \.\.\. FAILED/,
	/^\s*\(fail\) (.+?)(?: \[[\d.]+ ?m?s\])?$/,
	/^\s*FAIL\s+\S+ > (.+)$/,
	/^\s*[×✗✖✕] (.+?)(?:\s+\(?\d+(?:\.\d+)? ?m?s\)?)?$/,
	/^\s*● (.+)$/,
];

/** Terminal color and style codes. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape character starts each code.
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/** Whether `text` alone does not name one failure. */
function isCommon(text: string): boolean {
	return COMMON.has(text) || COMPILER_CODE.test(text) || COMMON_FILE.test(text);
}

/** Name of the failed test that `line` reports, or `undefined`. */
function failedTest(line: string): string | undefined {
	for (const pattern of FAILED_TESTS) {
		const full = pattern.exec(line)?.[1];
		if (full === undefined) continue;
		const name = (full.split(/ > | › |::/).at(-1) ?? "")
			.replace(/\[[^\]]*\]$/, "")
			.trim();
		const words = name.split(/\s+/);
		const named =
			words.length === 1
				? isMemoryIdentifier(name)
				: words.length >= MIN_TEST_WORDS;
		return named && name.length <= MAX_TEST_NAME && words.every(isSafeTerm)
			? name
			: undefined;
	}
	return undefined;
}

/** End of `output` in the form that the rules read. A cut first line goes away. */
function readableEnd(output: string, cwd: string): string {
	const cut = output.length > MAX_OUTPUT_CHARS;
	const end = cut ? output.slice(-MAX_OUTPUT_CHARS) : output;
	return (cut ? end.slice(end.indexOf("\n") + 1) : end)
		.replace(ANSI, "")
		.normalize("NFC")
		.replaceAll(`${cwd.replace(/\/+$/, "")}/`, "");
}

/**
 * Signature of a failed command from its `output`, at most eight terms: error codes first, then
 * failed test names, exception classes and paths, each in text order. A path in the checkout at
 * `cwd` gets its relative form. Other absolute paths, `node_modules`, `node:` names and URLs go
 * away. A text that holds a secret gives no term. It never throws.
 */
export function failureSignature(output: string, cwd: string): FailureTerm[] {
	const text = readableEnd(output, cwd);
	if (holdsSecret(text)) return [];
	const codes = new Set<string>();
	const tests = new Set<string>();
	const classes = new Set<string>();
	const paths = new Set<string>();
	const isSecretValue = secretValueFilter();
	for (const line of text.split("\n")) {
		const test = failedTest(line);
		if (test !== undefined) tests.add(test);
		for (const raw of line.split(/[\s()[\]{}<>"'`,;|]+/)) {
			if (raw === "" || isSecretValue(raw)) continue;
			const word = raw
				.replace(/^\.\//, "")
				.replace(/::.*$/, "")
				.replace(/(?::\d+)*[.:!?]*$/, "");
			if (!isSafeTerm(word)) continue;
			const last = word.split(".").at(-1) ?? "";
			if (CODE.test(word) && !NOT_CODES.has(word)) codes.add(word);
			else if (CLASS.test(last)) classes.add(last);
			else if (PATH.test(word) && !/(?:^|\/)node_modules\//.test(word))
				paths.add(word);
		}
	}
	return [...codes, ...tests, ...classes, ...paths]
		.slice(0, MAX_TERMS)
		.map((term) => ({ text: term, common: isCommon(term) }));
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
 * The text must hold a term of `fresh`, the new terms. It must also hold a term that is not
 * common, or a second term of the `signature`.
 */
export function matchesFailure(
	text: string,
	signature: readonly FailureTerm[],
	fresh: ReadonlySet<string>,
): boolean {
	const held = signature.filter((term) => holdsTerm(text, term.text));
	return (
		held.some((term) => fresh.has(term.text)) &&
		(held.length >= 2 || held.some((term) => !term.common))
	);
}
