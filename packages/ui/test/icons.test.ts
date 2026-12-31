import {
	type ClientForm,
	clientForm,
	clientIcon,
	formIcon,
	ICON_NAMES,
	ICON_PATHS,
	iconSvg,
} from "@ui/icons";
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

	it("gives a client form the icon that a client of that form has", () => {
		const clients = [
			{ kind: "device", name: "Synthetic iPhone" },
			{ kind: "device", name: "Reading tablet" },
			{ kind: "device", name: "Studio laptop" },
			{ kind: "device", name: "Synthetic" },
			{ kind: "agent", name: "Research agent" },
			{ kind: "app", name: "Notes app" },
			{ kind: null, name: "Legacy" },
		] as const;
		const forms: ClientForm[] = clients.map(clientForm);
		expect(forms).toEqual([
			"phone",
			"tablet",
			"laptop",
			"device",
			"agent",
			"app",
			"unknown",
		]);
		expect(forms.map(formIcon)).toEqual(clients.map(clientIcon));
		expect(new Set(forms.map(formIcon)).size).toBe(7);
	});
});
