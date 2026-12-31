/**
 * Content negotiation for an error that has a plain-text body and a styled page.
 * @packageDocumentation
 */

/** One valid media range of an `Accept` header and its quality. */
interface AcceptRange {
	/** Lower-case type, or `*`. */
	type: string;
	/** Lower-case subtype, or `*`. */
	subtype: string;
	/** Quality from 0 through 1. */
	quality: number;
}

/**
 * Longest `Accept` header, in UTF-16 code units, that the negotiation reads. A longer header
 * gives no range: a cut could drop the preference that decides.
 */
const ACCEPT_LIMIT = 1024;

/** Shape of one media type token (RFC 9110 `token`), in lower case. */
const MEDIA_TOKEN = /^[!#$%&'+.^_`|~0-9a-z-]+$/;

/** Shape of a valid quality value. */
const QUALITY = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;

/**
 * Split `text` at each `separator` that is outside a quoted string (RFC 9110 `quoted-string`,
 * with backslash escapes). Returns null when a quoted string does not close.
 */
function splitOutsideQuotes(text: string, separator: string): string[] | null {
	const parts: string[] = [];
	let start = 0;
	let quoted = false;
	for (let index = 0; index < text.length; index++) {
		const character = text[index];
		if (quoted && character === "\\") index++;
		else if (character === '"') quoted = !quoted;
		else if (!quoted && character === separator) {
			parts.push(text.slice(start, index));
			start = index + 1;
		}
	}
	if (quoted) return null;
	parts.push(text.slice(start));
	return parts;
}

/**
 * Parse the media ranges of an `Accept` header that can match a response without parameters.
 *
 * The header is not trusted. A header that is too long, or that has a quoted string that does
 * not close, is ambiguous and gives no range. A comma or a semicolon inside a quoted string is
 * not a delimiter. A malformed range or a malformed quality drops only that range. A range
 * with a parameter other than `q` asks for a narrower type than the pages give, so it does
 * not match and is dropped.
 */
function parseAccept(header: string | null): AcceptRange[] {
	const value = header ?? "";
	if (value.length > ACCEPT_LIMIT) return [];
	const entries = splitOutsideQuotes(value.toLowerCase(), ",");
	if (entries === null) return [];
	const ranges: AcceptRange[] = [];
	for (const entry of entries) {
		const [media = "", ...parameters] = splitOutsideQuotes(entry, ";") ?? [];
		const parts = media.trim().split("/");
		if (parts.length !== 2) continue;
		const [type = "", subtype = ""] = parts;
		const wildcard = type === "*" && subtype === "*";
		const named =
			MEDIA_TOKEN.test(type) &&
			type !== "*" &&
			(subtype === "*" || MEDIA_TOKEN.test(subtype));
		if (!wildcard && !named) continue;
		const trimmed = parameters.map((parameter) => parameter.trim());
		if (trimmed.some((parameter) => !parameter.startsWith("q="))) continue;
		if (trimmed.length > 1) continue;
		const quality = trimmed[0]?.slice(2).trim();
		if (quality !== undefined && !QUALITY.test(quality)) continue;
		ranges.push({ type, subtype, quality: Number(quality ?? "1") });
	}
	return ranges;
}

/**
 * Quality that `ranges` give to one media type. The most specific range that matches decides,
 * as RFC 9110 section 12.5.1 says. No match gives 0.
 */
function qualityOf(ranges: readonly AcceptRange[], media: string): number {
	const [type, subtype] = media.split("/");
	let specificity = -1;
	let quality = 0;
	for (const range of ranges) {
		if (range.type !== "*" && range.type !== type) continue;
		if (range.subtype !== "*" && range.subtype !== subtype) continue;
		const rank = range.type === "*" ? 0 : range.subtype === "*" ? 1 : 2;
		if (rank > specificity) {
			specificity = rank;
			quality = range.quality;
		} else if (rank === specificity) quality = Math.max(quality, range.quality);
	}
	return quality;
}

/**
 * Tell if a client strictly prefers HTML to plain text and to JSON. A browser navigation does.
 * A missing, malformed, ambiguous or too long header, `*\/*`, `text/*` and each tie give
 * false, so a tool or an API client keeps the plain body.
 */
export function prefersHtml(accept: string | null): boolean {
	const ranges = parseAccept(accept);
	const html = qualityOf(ranges, "text/html");
	return (
		html > qualityOf(ranges, "text/plain") &&
		html > qualityOf(ranges, "application/json")
	);
}
