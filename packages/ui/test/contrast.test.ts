import { contrastRatio } from "@ui/contrast";
import { describe, expect, it } from "vitest";

describe("contrastRatio", () => {
	it("returns the WCAG limits for black and white", () => {
		expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
		expect(contrastRatio("#ffffff", "#ffffff")).toBe(1);
	});

	it("is symmetric and matches a known pair", () => {
		expect(contrastRatio("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
		expect(contrastRatio("#ffffff", "#767676")).toBeCloseTo(4.54, 2);
	});

	it("rejects a value that is not a six-digit hex color", () => {
		expect(() => contrastRatio("#fff", "#000000")).toThrow(/hex/);
		expect(() => contrastRatio("red", "#000000")).toThrow(/hex/);
	});
});
