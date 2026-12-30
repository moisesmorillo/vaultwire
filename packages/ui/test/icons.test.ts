import { ICON_NAMES, ICON_PATHS, iconSvg } from "@ui/icons";
import { describe, expect, it } from "vitest";

describe("icons", () => {
	it("has a path of drawing commands for every name", () => {
		expect(ICON_NAMES.length).toBeGreaterThan(20);
		for (const name of ICON_NAMES)
			expect(ICON_PATHS[name], name).toMatch(
				/^[MmLlHhVvQqTtAaZzCcSs0-9 .,-]+$/,
			);
	});

	it("renders a decorative monochrome SVG", () => {
		const svg = iconSvg("check");
		expect(svg).toContain('aria-hidden="true"');
		expect(svg).toContain('class="vw-icon"');
		expect(svg).toContain('stroke="currentColor"');
		expect(svg).toContain(`d="${ICON_PATHS.check}"`);
	});
});
