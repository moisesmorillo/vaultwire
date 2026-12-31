import { LIGHT_CATEGORY_COLORS } from "@ui/themes/categories";
import type { ThemeDefinition } from "@ui/themes/registry";

/**
 * Alba: the light counterpart of Nox. The text and state colors are a little darker than in the
 * design prototype, so they meet WCAG AA as text on a glass surface.
 */
export const ALBA: ThemeDefinition = {
	id: "alba",
	label: "Alba",
	scheme: "light",
	colors: {
		bg: "#f3f8fd",
		side: "#b4daef",
		panel: "#ffffff",
		fg: "#142938",
		muted: "#455f72",
		accent: "#006881",
		info: "#00687e",
		highlight: "#6d4da7",
		success: "#076248",
		warning: "#81480e",
		danger: "#98303d",
	},
	categories: LIGHT_CATEGORY_COLORS,
	swatch: ["#f5fcff", "#93cfe6"],
};
