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

/** Number of characters of an `Accept` header that the negotiation reads. */
const ACCEPT_LIMIT = 1024;

/** Shape of one media type token (RFC 9110 `token`), in lower case. */
const MEDIA_TOKEN = /^[!#$%&'+.^_`|~0-9a-z-]+$/;

/** Shape of a valid quality value. */
const QUALITY = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;

/**
 * Parse the valid media ranges of an `Accept` header. A malformed range or a malformed quality
 * drops only that range. The header is not trusted, so the function reads a bounded prefix.
 */
function parseAccept(header: string | null): AcceptRange[] {
	const ranges: AcceptRange[] = [];
	for (const entry of (header ?? "")
		.slice(0, ACCEPT_LIMIT)
		.toLowerCase()
		.split(",")) {
		const [media = "", ...parameters] = entry.split(";");
		const parts = media.trim().split("/");
		if (parts.length !== 2) continue;
		const [type = "", subtype = ""] = parts;
		const wildcard = type === "*" && subtype === "*";
		const named =
			MEDIA_TOKEN.test(type) &&
			type !== "*" &&
			(subtype === "*" || MEDIA_TOKEN.test(subtype));
		if (!wildcard && !named) continue;
		const qualities = parameters
			.map((parameter) => parameter.trim())
			.filter((parameter) => parameter.startsWith("q="))
			.map((parameter) => parameter.slice(2).trim());
		if (qualities.length > 1) continue;
		const quality = qualities[0];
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
 * A missing or malformed header, `*\/*`, `text/*` and each tie give false, so a tool or an
 * API client keeps the plain body.
 */
export function prefersHtml(accept: string | null): boolean {
	const ranges = parseAccept(accept);
	const html = qualityOf(ranges, "text/html");
	return (
		html > qualityOf(ranges, "text/plain") &&
		html > qualityOf(ranges, "application/json")
	);
}
