/**
 * Local query-term filter (agent-memory spec, "Recall when needed"). It picks short terms from
 * a prompt with fixed rules and no model call: identifiers, relative file paths, issue keys,
 * error codes, and a few content words. It never forwards the whole prompt, a URL, an absolute
 * path, or a text that `findMemoryTextHazard` refuses.
 * @packageDocumentation
 */
import { isFailureCode } from "@memory-core/failure-names";
import {
	findMemoryTextHazard,
	isMemoryIdentifier,
	MEMORY_QUERY_MAX_BYTES,
	type MemoryTextHazard,
} from "@vaultwire/protocol";

/** Most content words that one query keeps, after the identifiers. */
const MAX_CONTENT_WORDS = 12;

/** Shortest content word, in characters, that a query keeps. */
const MIN_CONTENT_WORD = 4;

/** English and Spanish words that carry no topic. Compared in lower case. */
const STOP_WORDS = new Set(
	(
		"about after again please thanks thank okay sure hello maybe really just also because before being below between both cannot could does doing down during each from have having here into itself just more most myself once only other over same should some such than that their them then there these they this those through under until very what when where which while will with would your yours " +
		"para pero porque como cuando donde desde entre hasta sobre todo todos esta este esto estos estas tiene tienen hacer puede pueden sería sido solo también tengo antes después ahora aquí cual cuál cómo qué quién favor gracias hola necesito quiero"
	).split(" "),
);

/**
 * Words that label a secret, in English, Spanish, German and French. The term after one of them is a value
 * that a prompt gives, so the filter drops it whatever its shape. Compared in lower case,
 * without `:` or `=`.
 */
const SECRET_LABELS = new Set([
	"password",
	"passwd",
	"pwd",
	"token",
	"secret",
	"key",
	"api_key",
	"apikey",
	"api-key",
	"pass",
	"pat",
	"auth",
	"bearer",
	"credentials",
	"contraseña",
	"contrasena",
	"passwort",
	"motdepasse",
	"clave",
	"credencial",
	"credenciales",
	"credential",
	"passphrase",
	"pw",
]);

/** Secret words that a name can hold without a separator, as in `PGPASSWORD`. */
const JOINED_LABEL =
	/(?:password|passwd|passphrase|passwort|contraseña|contrasena|motdepasse|secret|apikey|token)s?$/;

/** French label of three words, also with `_` or `-` between them. */
const LABEL_PHRASE =
	/(?<![\p{L}\p{N}])mots?[ \t_-]+de[ \t_-]+passe(?![\p{L}\p{N}])/giu;

/** `text` with the label `mot de passe` as the one word `motdepasse`, for the word filters. */
export function joinLabelPhrases(text: string): string {
	return text.replace(LABEL_PHRASE, "motdepasse");
}

/**
 * Whether the name `name` labels a secret: one of its segments is a secret word. The segments
 * stand between `_`, `-`, `.` and the capitals of `camelCase`, so `DB_PASSWORD`, `--password`
 * and `authToken` are labels and `keyboard` is none.
 */
export function isSecretLabel(name: string): boolean {
	if (SECRET_LABELS.has(name.toLowerCase())) return true;
	const separated = name
		.replace(/(\p{Ll}|\d)(\p{Lu})/gu, "$1_$2")
		.replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1_$2");
	return joinLabelPhrases(separated)
		.toLowerCase()
		.split(/[_.-]+/)
		.map((segment) => segment.replace(/\d+$/, ""))
		.some(
			(segment) =>
				SECRET_LABELS.has(segment) ||
				SECRET_LABELS.has(segment.replace(/s$/, "")) ||
				JOINED_LABEL.test(segment),
		);
}

/** Words between a secret label and its value, such as `is` in "the token is X". `=` and `:` also link. */
const LABEL_LINKS = new Set([
	..."is are was es era ist war lautet est ->".split(" "),
]);

/**
 * Whether `hazard` is a secret or credential class. `tool_instruction` is not: a prompt that
 * mentions a system prompt or access is a normal request, and its terms hold no secret.
 */
function isSecretHazard(hazard: MemoryTextHazard | null): boolean {
	return hazard !== null && hazard !== "tool_instruction";
}

/** Whether `text` holds a secret or a credential shape, so no part of it can leave the machine. */
export function holdsSecret(text: string): boolean {
	return isSecretHazard(findMemoryTextHazard(text));
}

/**
 * Whether one term can leave the machine: no location outside the checkout, no opaque path and
 * no secret shape.
 */
export function isSafeTerm(term: string): boolean {
	return (
		term !== "" &&
		!isLocationLeak(term) &&
		!isOpaquePath(term) &&
		!holdsSecret(term)
	);
}

/** One raw word as a name, an optional `:` or `=`, and the text after it. */
const ASSIGNMENT = /^["'`([{]*([\p{L}\p{N}_.-]+)["'`]*(?:([:=]+)(.*))?$/su;

/**
 * Whether `name` in a prompt labels the word after it. An assignment makes each secret name a
 * label. Without one, a name such as `refreshToken` is normal text of a request. So only a
 * secret word, an option such as `--db-password` and an upper-case name count.
 */
function labelsNextWord(name: string, assigned: boolean): boolean {
	if (!isSecretLabel(name) || isFailureCode(name)) return false;
	return (
		assigned ||
		SECRET_LABELS.has(name.toLowerCase()) ||
		/^--?[a-z]/.test(name) ||
		/^[A-Z][A-Z0-9_]*$/.test(name)
	);
}

/**
 * Reader of raw words in text order. It returns `true` for a word that a secret label names as
 * its value: the word after the label, also with a link word such as `is` between them, a value
 * in the word of the label, and each word of a quoted value.
 */
function secretValueFilter(): (raw: string) => boolean {
	let afterLabel = false;
	let quote: string | undefined;
	/** Keep the quote that opens `value` until a later word closes it. */
	const openQuote = (value: string) => {
		const mark = /^["'`]/.exec(value)?.[0];
		if (mark !== undefined && !value.slice(1).includes(mark)) quote = mark;
	};
	return (raw) => {
		if (quote !== undefined) {
			if (raw.includes(quote)) quote = undefined;
			return true;
		}
		if (afterLabel) {
			const key = labelKey(raw);
			afterLabel = key === "" || LABEL_LINKS.has(key);
			openQuote(raw);
			return true;
		}
		const [, name = "", assigned, value = ""] = ASSIGNMENT.exec(raw) ?? [];
		if (!labelsNextWord(name, assigned !== undefined)) return false;
		afterLabel = value === "";
		openQuote(value);
		return value !== "";
	};
}

/** Characters that trim from both ends of a candidate term. */
const TRIM = /^[\s"'`()[\]{}<>,;:!?¿¡.]+|[\s"'`()[\]{}<>,;:!?¿¡.]+$/g;

/**
 * Whether `term` looks like a path but can be a secret: it holds `/`, mixes upper and lower
 * case, and its last segment has no `.` extension. An AWS secret access key has this shape.
 */
function isOpaquePath(term: string): boolean {
	const last = term.split("/").at(-1) ?? "";
	return (
		term.includes("/") &&
		/[A-Z]/.test(term) &&
		/[a-z]/.test(term) &&
		!/\.[A-Za-z0-9]{1,8}$/.test(last)
	);
}

/** Lower-case label key of one raw word: no quotes, and no trailing `:` or `=`. */
function labelKey(raw: string): string {
	return raw
		.toLowerCase()
		.replace(/^["'`]+/, "")
		.replace(/["'`]*[:=]*$/, "");
}

/** Whether `term` is a URL, an absolute or home path, or a parent-relative path. */
function isLocationLeak(term: string): boolean {
	return (
		/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(term) ||
		term.startsWith("/") ||
		term.startsWith("~") ||
		/^[A-Za-z]:[\\/]/.test(term) ||
		term.includes("\\") ||
		term.split("/").includes("..") ||
		term.includes("@")
	);
}

/** Whether `term` is a plain content word in any script, long enough and not a stop word. */
function isContentWord(term: string): boolean {
	return (
		term.length >= MIN_CONTENT_WORD &&
		/^\p{L}[\p{L}\p{M}'-]*$/u.test(term) &&
		!STOP_WORDS.has(term.toLowerCase())
	);
}

/** Safe terms of one text, each list in text order and without case-insensitive duplicates. */
interface SafeTerms {
	/** Terms that `isMemoryIdentifier` accepts. */
	identifiers: string[];
	/** Content words, at most {@link MAX_CONTENT_WORDS}. */
	words: string[];
}

/** Fewest content words of a prompt without an identifier that justify an automatic recall. */
const MIN_AUTOMATIC_WORDS = 2;

/**
 * Extract the query terms of one prompt, joined by single spaces and capped at 512 UTF-8
 * bytes on a term boundary. Identifiers come first, then content words, each in prompt order,
 * without case-insensitive duplicates.
 *
 * Returns `null`, so the caller sends nothing, when:
 * - `findMemoryTextHazard` finds a secret or credential class in the whole prompt, because a
 *   secret can span several terms. The `tool_instruction` class does not stop the query;
 * - no safe term remains;
 * - the extraction fails.
 *
 * The term after a secret label (`password`, `token`, `key` and similar) drops, also with a
 * link word such as `is` between them. A mixed-case path-like term without an extension drops.
 */
export function extractQueryTerms(prompt: string): string | null {
	return joinTerms(safeTerms(prompt));
}

/**
 * Query terms of one user prompt for the automatic recall, or `null` when the prompt names no
 * topic. The rules of {@link extractQueryTerms} apply. A prompt without an identifier also
 * needs two content words, so a short reply such as "go on" makes no request.
 */
export function extractPromptTerms(prompt: string): string | null {
	const terms = safeTerms(prompt);
	return terms !== null &&
		terms.identifiers.length === 0 &&
		terms.words.length < MIN_AUTOMATIC_WORDS
		? null
		: joinTerms(terms);
}

/**
 * Safe terms of `prompt` by the rules of {@link extractQueryTerms}, or `null` when the text
 * holds a secret or the extraction fails.
 */
function safeTerms(prompt: string): SafeTerms | null {
	try {
		const text = joinLabelPhrases(prompt.normalize("NFC"));
		if (holdsSecret(text)) return null;
		const identifiers: string[] = [];
		const words: string[] = [];
		const seen = new Set<string>();
		const isSecretValue = secretValueFilter();
		for (const raw of text.split(/\s+/)) {
			if (isSecretValue(raw)) continue;
			const term = raw.replace(TRIM, "");
			if (!isSafeTerm(term)) continue;
			const key = term.toLowerCase();
			if (seen.has(key)) continue;
			if (isMemoryIdentifier(term)) {
				seen.add(key);
				identifiers.push(term);
			} else if (isContentWord(term) && words.length < MAX_CONTENT_WORDS) {
				seen.add(key);
				words.push(term);
			}
		}
		return { identifiers, words };
	} catch {
		return null;
	}
}

/** Join `terms`, identifiers first, up to 512 UTF-8 bytes. `null` for no term. */
function joinTerms(terms: SafeTerms | null): string | null {
	return terms === null
		? null
		: joinQuery([...terms.identifiers, ...terms.words]);
}

/**
 * Join `terms` in order with single spaces, up to 512 UTF-8 bytes on a term boundary. `null` for
 * no term.
 */
export function joinQuery(terms: readonly string[]): string | null {
	const encoder = new TextEncoder();
	const kept: string[] = [];
	let bytes = 0;
	for (const term of terms) {
		const size = encoder.encode(term).byteLength + (kept.length > 0 ? 1 : 0);
		if (bytes + size > MEMORY_QUERY_MAX_BYTES) break;
		kept.push(term);
		bytes += size;
	}
	return kept.length > 0 ? kept.join(" ") : null;
}
