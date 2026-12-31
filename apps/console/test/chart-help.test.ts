import { type Box, placeTip } from "@console/charts/help";
import { describe, expect, it } from "vitest";

/** A phone window. */
const VIEW = { width: 390, height: 800 };

/** Size of a help text. */
const TIP = { width: 260, height: 110 };

/** A help button of 24 px at a place. */
const button = (left: number, top: number): Box => ({
	left,
	top,
	width: 24,
	height: 24,
});

/** Tell if two boxes share a point. */
function overlaps(a: Box, b: Box): boolean {
	return (
		a.left < b.left + b.width &&
		b.left < a.left + a.width &&
		a.top < b.top + b.height &&
		b.top < a.top + a.height
	);
}

describe("place of a help text", () => {
	it("goes below its button, centered on it", () => {
		expect(
			placeTip(button(183, 100), TIP, { width: 1280, height: 800 }, []),
		).toEqual({
			left: 183 + 12 - 130,
			top: 100 + 24 + 8,
		});
	});

	it("stays inside the window at each side", () => {
		expect(placeTip(button(360, 100), TIP, VIEW, []).left).toBe(390 - 8 - 260);
		expect(placeTip(button(4, 100), TIP, VIEW, []).left).toBe(8);
	});

	it("goes above its button when it would cover another help button below", () => {
		const place = placeTip(button(120, 300), TIP, VIEW, [button(120, 390)]);
		expect(place.top).toBe(300 - 8 - 110);
	});

	it("goes above its button when the window has no room below", () => {
		expect(placeTip(button(120, 740), TIP, VIEW, []).top).toBe(740 - 8 - 110);
	});

	it("never covers another help button, also in a grid of facts near the top of the window", () => {
		// Two rows of two facts. No room above the first row, and the second row is below it.
		const grid = [
			button(120, 40),
			button(300, 40),
			button(120, 130),
			button(300, 130),
		];
		for (const anchor of grid) {
			const others = grid.filter((other) => other !== anchor);
			const place = placeTip(anchor, TIP, VIEW, others);
			const box = { ...place, ...TIP };
			for (const other of others)
				expect(overlaps(box, other), JSON.stringify({ anchor, place })).toBe(
					false,
				);
			expect(overlaps(box, anchor)).toBe(false);
			expect(place.left).toBeGreaterThanOrEqual(8);
			expect(place.left + TIP.width).toBeLessThanOrEqual(VIEW.width - 8);
		}
	});
});
