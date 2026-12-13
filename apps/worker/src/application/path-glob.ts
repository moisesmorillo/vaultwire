/**
 * One compiled glob token.
 * `star` matches any run without `/`. `globstar` matches any run. `globstarSlash` matches an
 * empty run or a run that ends with `/`, so `a/**\/b` also matches `a/b`.
 */
type GlobToken =
	| { kind: "literal"; value: string }
	| { kind: "one" }
	| { kind: "star" }
	| { kind: "globstar" }
	| { kind: "globstarSlash" };

/** A compiled full-path glob. */
export interface PathGlob {
	/** Return true when the whole path matches, compared case-sensitively by code point. */
	matches(path: string): boolean;
}

/** Split a glob into tokens. A run of two or more `*` is one cross-segment wildcard. */
function tokenize(glob: string): GlobToken[] {
	const characters = Array.from(glob);
	const tokens: GlobToken[] = [];
	for (let index = 0; index < characters.length; ) {
		const character = characters[index];
		if (character === "?") {
			tokens.push({ kind: "one" });
			index += 1;
			continue;
		}
		if (character !== "*") {
			tokens.push({ kind: "literal", value: character ?? "" });
			index += 1;
			continue;
		}
		let end = index;
		while (characters[end] === "*") end += 1;
		if (end - index === 1) tokens.push({ kind: "star" });
		else if (characters[end] === "/") {
			tokens.push({ kind: "globstarSlash" });
			end += 1;
		} else tokens.push({ kind: "globstar" });
		index = end;
	}
	return tokens;
}

/** Return true when a token can match the empty string. */
function matchesEmpty(token: GlobToken | undefined): boolean {
	return (
		token?.kind === "star" ||
		token?.kind === "globstar" ||
		token?.kind === "globstarSlash"
	);
}

/**
 * Compile a glob for full-path matching without backtracking.
 * The matcher keeps a set of automaton states. Its work is at most path code points times
 * tokens, for any wildcard layout. `*` stays inside one segment,
 * `**` crosses segments, `?` matches one code point except `/`, and other characters are literal.
 */
export function compilePathGlob(glob: string): PathGlob {
	const tokens = tokenize(glob);
	const size = tokens.length + 1;
	/** Add every state reachable through wildcards that match empty, in token order. */
	const close = (states: Uint8Array) => {
		for (let index = 0; index < tokens.length; index += 1)
			if (states[index] === 1 && matchesEmpty(tokens[index]))
				states[index + 1] = 1;
		return states;
	};
	return {
		/** Advance the state set by one code point at a time and accept at the final token. */
		matches(path) {
			const start = new Uint8Array(size);
			start[0] = 1;
			let current = close(start);
			for (const character of path) {
				const next = new Uint8Array(size);
				for (let index = 0; index < tokens.length; index += 1) {
					if (current[index] !== 1) continue;
					const token = tokens[index];
					if (token === undefined) continue;
					const slash = character === "/";
					if (token.kind === "literal" && token.value === character)
						next[index + 1] = 1;
					else if (token.kind === "one" && !slash) next[index + 1] = 1;
					else if (token.kind === "star" && !slash) next[index] = 1;
					else if (token.kind === "globstar") next[index] = 1;
					else if (token.kind === "globstarSlash") {
						next[index] = 1;
						if (slash) next[index + 1] = 1;
					}
				}
				current = close(next);
				if (!current.includes(1)) return false;
			}
			return current[tokens.length] === 1;
		},
	};
}
