/**
 * Text forms of hostile input that the owner reads: a vault path and a line of a note. A path
 * or a note can hold a character that does not show or that changes the text direction. Such a
 * character can make one path read as another path, or hide a part of a line.
 * @packageDocumentation
 */

/**
 * Characters that a shown path never holds: controls, format characters (which include the
 * direction controls, the zero-width characters and the tag characters), private-use and
 * unassigned code points, lone surrogates, and the line and paragraph separators.
 */
const HIDDEN_IN_PATH = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}]/gu;

/**
 * Characters of a note line that show as their code: the C0 and C1 controls except the tab, and
 * the direction controls. A zero-width joiner stays, because an emoji sequence needs it and it
 * cannot change the order of the text.
 */
const CONTROL_IN_LINE = /(?!\t)[\p{Cc}\p{Bidi_Control}]/gu;

/** A path in the form that the screen shows. */
export interface SafePath {
	/** The path without its hidden characters. Empty when the path had no other character. */
	readonly text: string;
	/**
	 * True when the path held one hidden character or more. The screen then marks the path, so
	 * two paths with the same `text` are not the same path for the owner.
	 */
	readonly hidden: boolean;
}

/**
 * Give the form of a vault path that cannot read as another path. It removes each hidden
 * character and says if it removed one. It changes no visible character, so a path in another
 * script stays as it is. It does not find two visible characters that look the same.
 */
export function safePath(path: string): SafePath {
	const text = path.replace(HIDDEN_IN_PATH, "");
	return { text, hidden: text !== path };
}

/**
 * Give a note line with each control and direction character as a visible code, such as
 * `⟨U+202E⟩`. The line then reads in its stored order, and the owner sees that the character is
 * there.
 */
export function visibleControls(line: string): string {
	return line.replace(
		CONTROL_IN_LINE,
		(character) =>
			`⟨U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`,
	);
}
