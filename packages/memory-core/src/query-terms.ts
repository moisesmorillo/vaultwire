/**
 * Local query-term filter (agent-memory spec, "Recall when needed"). It picks short terms from
 * a prompt with fixed rules and no model call: identifiers, relative file paths, issue keys,
 * error codes, and a few content words. It never forwards the whole prompt, a URL, an absolute
 * path, or a text that `findMemoryTextHazard` refuses.
 * @packageDocumentation
 */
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
 * Words that label a secret, in English and Spanish. The term after one of them is a value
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
	"clave",
	"credencial",
	"credenciales",
]);

/** Words between a secret label and its value, such as `is` in "the token is X". */
const LABEL_LINKS = new Set(["is", "are", "was", "es", "era", "=", ":", "->"]);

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

/**
 * Reader of raw words in text order. It returns `true` for a word that a secret label names as
 * its value, also with a link word such as `is` between them.
 */
export function secretValueFilter(): (raw: string) => boolean {
	let afterLabel = false;
	return (raw) => {
		const label = labelKey(raw);
		if (afterLabel) {
			afterLabel = LABEL_LINKS.has(label);
			return true;
		}
		afterLabel = SECRET_LABELS.has(label);
		return false;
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
		const text = prompt.normalize("NFC");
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
