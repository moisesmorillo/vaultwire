import { DARK_CATEGORY_COLORS } from "@ui/themes/categories";
import type { ThemeDefinition } from "@ui/themes/registry";

/**
 * Rosé Pine, the palette of the console before the design system. `danger` is lighter than the
 * palette color "love" (`#eb6f92`), which does not meet WCAG AA as text on a glass surface.
 */
export const ROSE_PINE: ThemeDefinition = {
	id: "rose-pine",
	label: "Rosé Pine",
	scheme: "dark",
	colors: {
		bg: "#191724",
		side: "#302c49",
		panel: "#26233a",
		fg: "#e0def4",
		muted: "#b8b4d1",
		accent: "#ebbcba",
		info: "#72e2f9",
		highlight: "#c4a7e7",
		success: "#9ccfd8",
		warning: "#f6c177",
		danger: "#f4adc1",
	},
	categories: DARK_CATEGORY_COLORS,
	swatch: ["#191724", "#ebbcba"],
};
