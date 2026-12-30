import { negotiateLocale, PAGES_CSS, THEMES } from "@vaultwire/ui";
import { describe, expect, it } from "vitest";

describe("design system package", () => {
	it("resolves in this workspace with its themes, sheets and languages", () => {
		expect(THEMES.length).toBeGreaterThanOrEqual(6);
		expect(PAGES_CSS).toContain("--vw-edge");
		expect(negotiateLocale("es-MX")).toBe("es");
	});
});
