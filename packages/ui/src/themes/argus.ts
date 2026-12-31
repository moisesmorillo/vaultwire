import { DARK_CATEGORY_COLORS } from "@ui/themes/categories";
import type { ThemeDefinition } from "@ui/themes/registry";

/**
 * Argus: dark green with jade accents. `highlight` and `danger` are a little lighter than in
 * the design prototype, so they meet WCAG AA as text on a glass surface.
 */
export const ARGUS: ThemeDefinition = {
	id: "argus",
	label: "Argus",
	scheme: "dark",
	colors: {
		bg: "#061815",
		side: "#104336",
		panel: "#102e28",
		fg: "#ecfff8",
		muted: "#a3bfb6",
		accent: "#72edba",
		info: "#72e2f9",
		highlight: "#c7a9ff",
		success: "#70e5c2",
		warning: "#ffc48c",
		danger: "#ffb5b7",
	},
	categories: DARK_CATEGORY_COLORS,
	swatch: ["#0e4539", "#71eac0"],
};
