/**
 * Category colors: the colors of the parts of a divided bar, where each part is one category
 * and its neighbour is another. The colors are in the order of the parts, not of the
 * categories: the first part has the first color. Light and dark colors alternate, so two
 * parts in a row have a contrast of 3 or more, and each color has a contrast of 3 or more with
 * the page of each theme of its scheme. Each two colors of a scheme also stay apart for a person
 * with red-green color vision deficiency, so no two parts of one bar look the same. A legend
 * must name each part: the color is never the only sign.
 * @packageDocumentation
 */

/** Count of category colors of each theme. Each becomes `--vw-category-N`, from 1. */
export const CATEGORY_COLOR_COUNT = 7;

/** Category colors of a dark theme: a light color, then a deep one, in turn. */
export const DARK_CATEGORY_COLORS: readonly string[] = [
	"#72e2f9",
	"#7a5fd6",
	"#ffe066",
	"#b5487a",
	"#f4f1e8",
	"#c2410c",
	"#ffb9a6",
];

/** Category colors of a light theme: a middle color, then a deep one, in turn. */
export const LIGHT_CATEGORY_COLORS: readonly string[] = [
	"#008ea8",
	"#2b1a6b",
	"#c46c0c",
	"#062c4f",
	"#d6336c",
	"#4f0f24",
	"#876be0",
];
