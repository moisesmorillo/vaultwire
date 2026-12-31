import { DARK_CATEGORY_COLORS } from "@ui/themes/categories";
import type { ThemeDefinition } from "@ui/themes/registry";

/** Nox: midnight blue with cyan accents. The reference theme of the design. */
export const NOX: ThemeDefinition = {
	id: "nox",
	label: "Nox",
	scheme: "dark",
	colors: {
		bg: "#05111e",
		side: "#0b3450",
		panel: "#102435",
		fg: "#edf5ff",
		muted: "#9eb4c9",
		accent: "#72e2f9",
		info: "#72e2f9",
		highlight: "#c5a6ff",
		success: "#70e5c2",
		warning: "#ffc48c",
		danger: "#ffacae",
	},
	categories: DARK_CATEGORY_COLORS,
	swatch: ["#09324e", "#74ecff"],
};
