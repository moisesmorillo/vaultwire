/**
 * Shared rules for memory query terms (agent-memory spec, "Recall when needed"). The host
 * filter and the server ranking use the same identifier rule, so a term that the host keeps as
 * an identifier is the term that the server matches exactly.
 * @packageDocumentation
 */

/** Most terms that the server reads from one recall query. Later terms are ignored. */
export const MEMORY_QUERY_MAX_TERMS = 32;

/** Characters that trim from both ends of a candidate term. */
const TRIM = /^[\s"'`()[\]{}<>,;:!?¿¡.]+|[\s"'`()[\]{}<>,;:!?¿¡.]+$/g;

/**
 * Whether `term` is an identifier or a file path worth an exact match: camelCase,
 * PascalCase with two capitals, snake_case, dotted names, `--flags`, issue keys such as
 * `OAB-76`, error codes such as `ENOENT` or `TS2345`, or a relative path with `/` or an
 * extension. The check is case-sensitive and never throws.
 */
export function isMemoryIdentifier(term: string): boolean {
	return (
		/^[a-z]+[A-Z][A-Za-z0-9]*$/.test(term) ||
		/^[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*$/.test(term) ||
		/^[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+$/.test(term) ||
		/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(term) ||
		/^--?[a-z][a-z0-9-]+$/.test(term) ||
		/^[A-Z]{2,}-\d+(?:\.\d+)*$/.test(term) ||
		/^(?:E[A-Z]{3,}|[A-Z]{2,4}\d{3,5})$/.test(term) ||
		/^[\w.-]+(?:\/[\w.-]+)+$/.test(term) ||
		/^[\w-]+\.[A-Za-z0-9]{1,8}$/.test(term)
	);
}

/** One term of a recall query. `identifier` terms match exactly and case-sensitively. */
export type MemoryQueryTerm = Readonly<{
	/** The term in NFC, without surrounding punctuation. */
	text: string;
	/** Whether {@link isMemoryIdentifier} accepts the term. */
	identifier: boolean;
}>;

/**
 * Split one recall query into terms, in query order: NFC, split on white space, trim
 * surrounding punctuation, remove a leading `./` or `/`, and drop empty terms. So `./src/x.ts`
 * and `/src/x.ts` give the identifier `src/x.ts`. An identifier is a duplicate only when its
 * text is identical. Another term is a duplicate when it is equal in lower case. At most
 * {@link MEMORY_QUERY_MAX_TERMS} terms remain. The function applies no secret check: the host
 * filter runs before the query leaves the machine.
 */
export function memoryQueryTerms(query: string): MemoryQueryTerm[] {
	const terms: MemoryQueryTerm[] = [];
	const seen = new Set<string>();
	for (const raw of query.normalize("NFC").split(/\s+/)) {
		if (terms.length >= MEMORY_QUERY_MAX_TERMS) break;
		const text = raw.replace(TRIM, "").replace(/^\/+/, "");
		if (text === "") continue;
		const identifier = isMemoryIdentifier(text);
		const key = identifier ? `i:${text}` : `w:${text.toLowerCase()}`;
		if (seen.has(key)) continue;
		seen.add(key);
		terms.push({ text, identifier });
	}
	return terms;
}
