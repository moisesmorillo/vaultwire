import { DARK_CATEGORY_COLORS } from "@ui/themes/categories";
import type { ThemeDefinition } from "@ui/themes/registry";

/** Nova: deep violet with lavender accents. */
export const NOVA: ThemeDefinition = {
	id: "nova",
	label: "Nova",
	scheme: "dark",
	colors: {
		bg: "#120f21",
		side: "#493069",
		panel: "#281e3b",
		fg: "#f8f3ff",
		muted: "#bdb2cf",
		accent: "#ccafff",
		info: "#72e2f9",
		highlight: "#c5a6ff",
		success: "#70e5c2",
		warning: "#ffc48c",
		danger: "#ffacae",
	},
	categories: DARK_CATEGORY_COLORS,
	swatch: ["#48305c", "#d7adff"],
};
