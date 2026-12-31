import { LIGHT_CATEGORY_COLORS } from "@ui/themes/categories";
import type { ThemeDefinition } from "@ui/themes/registry";

/**
 * Rosé Pine Dawn, the light variant of Rosé Pine. The text and state colors are a little darker
 * than in the design prototype, so they meet WCAG AA as text on a glass surface.
 */
export const ROSE_PINE_DAWN: ThemeDefinition = {
	id: "rose-pine-dawn",
	label: "Rosé Pine Dawn",
	scheme: "light",
	colors: {
		bg: "#faf4ed",
		side: "#efdad7",
		panel: "#fffaf3",
		fg: "#504c66",
		muted: "#5f5c77",
		accent: "#974362",
		info: "#00687e",
		highlight: "#73518f",
		success: "#245d75",
		warning: "#7e4906",
		danger: "#982f51",
	},
	categories: LIGHT_CATEGORY_COLORS,
	swatch: ["#faf4ed", "#ce889b"],
};
