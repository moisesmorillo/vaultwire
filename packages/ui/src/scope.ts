/**
 * Selector scoping for the stylesheets of this package. The input is the package's own CSS,
 * not arbitrary CSS: no comments, no strings that hold braces, no nested style rules.
 * A stylesheet that breaks one of these limits is refused where the walk can see it.
 * @packageDocumentation
 */

/** At-rules whose block holds style rules, so the walk goes one level deeper. */
const GROUPING_RULE = /^@(?:media|container|supports)\b/;

/** At-rules whose block holds no style rule, so the walk copies them unchanged. */
const OPAQUE_RULE = /^@(?:-webkit-)?keyframes\b/;

/**
 * Split a selector list at top-level commas. A comma inside parentheses, inside an attribute
 * selector or inside a quoted string stays in its selector.
 */
function splitSelectors(list: string): string[] {
	const selectors: string[] = [];
	let depth = 0;
	let quote = "";
	let start = 0;
	for (let index = 0; index < list.length; index += 1) {
		const char = list[index] ?? "";
		if (char === "\\") {
			// A backslash escapes the next character, also a quote inside a string.
			index += 1;
		} else if (quote) {
			if (char === quote) quote = "";
		} else if (char === '"' || char === "'") quote = char;
		else if (char === "(" || char === "[") depth += 1;
		else if (char === ")" || char === "]") depth -= 1;
		else if (char === "," && depth === 0) {
			selectors.push(list.slice(start, index).trim());
			start = index + 1;
		}
	}
	selectors.push(list.slice(start).trim());
	return selectors;
}

/** Index of the brace that closes the block opened at `open`. Throws when none does. */
function closingBrace(css: string, open: number): number {
	let depth = 0;
	for (let index = open; index < css.length; index += 1) {
		if (css[index] === "{") depth += 1;
		else if (css[index] === "}") {
			depth -= 1;
			if (depth === 0) return index;
		}
	}
	throw new Error("Unbalanced brace in stylesheet");
}

/** One style rule of a stylesheet, for one selector of its selector list. */
export interface StyleRule {
	/** One selector, trimmed. */
	selector: string;
	/** The declaration block of the rule, without its braces. */
	declarations: string;
	/** The preludes of the grouping at-rules around the rule, outermost first. */
	conditions: string[];
}

/**
 * Walk the rules of a stylesheet. `onRule` gets the selector list of each style rule, its
 * declarations and the grouping preludes around it, and returns the replacement selectors.
 * Declarations, grouping preludes and keyframes blocks are copied unchanged.
 * Throws on a comment, on unbalanced braces, and on an at-rule that is neither a grouping rule
 * nor keyframes, because the walk does not know if its block holds selectors.
 */
function mapRules(
	css: string,
	onRule: (
		selectors: string[],
		declarations: string,
		conditions: string[],
	) => string[],
	conditions: string[] = [],
): string {
	if (css.includes("/*"))
		throw new Error("A comment in a stylesheet is not supported");
	let output = "";
	let cursor = 0;
	while (cursor < css.length) {
		const open = css.indexOf("{", cursor);
		if (open === -1) {
			const rest = css.slice(cursor);
			if (rest.includes("}")) throw new Error("Unbalanced brace in stylesheet");
			output += rest;
			break;
		}
		const prelude = css.slice(cursor, open);
		if (prelude.includes("}"))
			throw new Error("Unbalanced brace in stylesheet");
		const close = closingBrace(css, open);
		const body = css.slice(open + 1, close);
		const name = prelude.trim();
		const leading = prelude.slice(
			0,
			prelude.length - prelude.trimStart().length,
		);
		if (GROUPING_RULE.test(name))
			output += `${prelude}{${mapRules(body, onRule, [...conditions, name])}}`;
		else if (OPAQUE_RULE.test(name)) output += `${prelude}{${body}}`;
		else if (name.startsWith("@"))
			throw new Error(`Unsupported at-rule in stylesheet: ${name}`);
		else
			output += `${leading}${onRule(splitSelectors(name), body, conditions).join(",")}{${body}}`;
		cursor = close + 1;
	}
	return output;
}

/**
 * Put `scope` and a descendant combinator before every style-rule selector.
 * Rules inside `@media`, `@container` and `@supports` are scoped. `@keyframes` stay as they are.
 * Throws when {@link listRules} throws.
 */
export function scopeCss(css: string, scope: string): string {
	return mapRules(css, (selectors) =>
		selectors.map((selector) => `${scope} ${selector}`),
	);
}

/**
 * Every style rule of a stylesheet, one entry for each selector, in source order. Keyframe steps
 * are not rules. Throws on a comment, on unbalanced braces and on an unsupported at-rule.
 */
export function listRules(css: string): StyleRule[] {
	const found: StyleRule[] = [];
	mapRules(css, (selectors, declarations, conditions) => {
		for (const selector of selectors)
			found.push({ selector, declarations, conditions });
		return selectors;
	});
	return found;
}

/** Every style-rule selector of a stylesheet, in source order. Throws as {@link listRules} does. */
export function listSelectors(css: string): string[] {
	return listRules(css).map((rule) => rule.selector);
}
