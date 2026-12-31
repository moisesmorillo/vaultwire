/**
 * Text forms of hostile input that the owner reads: a vault path and a line of a note. A path
 * or a note can hold a character that does not show or that changes the text direction. Such a
 * character can make one path read as another path, or hide a part of a line. The forms show
 * each such character as a visible code, such as `⟨U+202E⟩`.
 * @packageDocumentation
 */

/** First character of a visible code. A path that holds it shows it as a code too. */
const CODE_START = "\u27E8";

/**
 * Characters that a path shows as a code: controls, format characters, private-use and
 * unassigned code points, lone surrogates, the line and paragraph separators, each
 * default-ignorable code point (which adds the variation selectors, the combining grapheme
 * joiner and the Hangul fillers), the direction controls, the blank Braille pattern, each space
 * that is not the plain space, and {@link CODE_START}. {@link LOST_SPACES} adds the plain spaces
 * that a page does not show.
 */
const CODED_IN_PATH =
	/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Bidi_Control}\u2800\u27E8]|(?! )\p{Zs}/u;

/**
 * Plain spaces that a page does not show in one part of a path: a run at the start, a run at the
 * end, and a run of two or more. HTML shows a run of spaces as one space and drops the spaces at
 * the end of a line, so `my  plan.md` would read as `my plan.md`.
 */
const LOST_SPACES = /^ +| +$| {2,}/;

/** One pass over a part of a path: the lost spaces first, then each coded character. */
const CODED_IN_PART = new RegExp(
	`${LOST_SPACES.source}|${CODED_IN_PATH.source}`,
	"gu",
);

/**
 * One alternative for each part of a note line that needs a decision. The first group is an
 * emoji sequence: pictographs with their variation selector or skin tone, joined by zero-width
 * joiners, or a keycap. It stays as it is, because its joiners and selectors change how it
 * shows and hold no text. A tag character is never a part of it. The second group is a
 * character that shows as a code: a control except the tab, a direction control, a
 * default-ignorable code point, a line or paragraph separator, or a lone surrogate.
 */
const PART_OF_LINE =
	/(\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*|[0-9#*]\uFE0F\u20E3)|((?!\t)[\p{Cc}\p{Bidi_Control}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\p{Cs}])/gu;

/** A path in the form that the screen shows. */
export interface SafePath {
	/**
	 * The path with each hidden or direction character as its code. Two different paths have two
	 * different texts.
	 */
	readonly text: string;
	/**
	 * True when the path held one hidden or direction character or more, or a plain space that a
	 * page does not show.
	 */
	readonly hidden: boolean;
}

/** Give the visible code of the first code point of `character`, such as `⟨U+200B⟩`. */
function codeOf(character: string): string {
	return `${CODE_START}U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`;
}

/**
 * Give the form of a vault path, or of a part of one, that cannot read as another path. Each
 * hidden or direction character shows as its code, also the joiner and the selector of an emoji,
 * because a path is an identity. A plain space shows as `⟨U+0020⟩` beside another plain space and
 * at the start or the end of a part between two slashes, where a page does not show it. So the
 * result of a whole path is the results of its parts with slashes between them. The start
 * character of a code shows as a code too, so no path can spell the code of another path. The
 * function changes no other visible character, so a path in another script stays as it is. It
 * does not find two visible characters that look the same.
 */
export function safePath(path: string): SafePath {
	let hidden = false;
	const text = path
		.split("/")
		.map((part) =>
			part.replace(CODED_IN_PART, (match) => {
				if (match !== CODE_START) hidden = true;
				// A match of plain spaces can hold more than one space. Each other match is one character.
				return match.startsWith(" ")
					? codeOf(" ").repeat(match.length)
					: codeOf(match);
			}),
		)
		.join("/");
	return { text, hidden };
}

/**
 * Give a note line with each control, direction and default-ignorable character as a visible
 * code. The line then reads in its stored order, and the owner sees text that an agent or a
 * person hid in it, such as tag characters or a zero-width space. The joiner and the selector of
 * an emoji sequence stay. A tab and each visible space stay.
 */
export function visibleControls(line: string): string {
	return line.replace(
		PART_OF_LINE,
		(match, emoji: string | undefined) => emoji ?? codeOf(match),
	);
}
