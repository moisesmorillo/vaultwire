import { pageOfHours } from "@console/charts/history";
import { describe, expect, it } from "vitest";

/** Length of one hour in milliseconds. */
const HOUR = 3_600_000;

/** One hundred hours, newest first. The newest one starts at hour 100. */
const ROWS = Array.from({ length: 100 }, (_, index) => ({
	start: (100 - index) * HOUR,
}));

/** Start of the row at an index of {@link ROWS}. */
const startAt = (index: number) => ROWS[index]?.start ?? 0;

describe("page of the hours of a history", () => {
	it("gives the newest hours without a cursor, and the cursor of the next page", () => {
		const page = pageOfHours(ROWS, undefined, 50);
		expect(page.rows).toEqual(ROWS.slice(0, 50));
		expect(page).toMatchObject({
			first: 0,
			total: 100,
			previous: null,
			next: startAt(49),
		});
	});

	it("starts a page below its cursor, and goes back to the first page without a cursor", () => {
		const page = pageOfHours(ROWS, startAt(49), 50);
		expect(page.rows).toEqual(ROWS.slice(50));
		expect(page).toMatchObject({ first: 50, previous: {}, next: null });
	});

	it("gives the cursor of the page before a page that is not the second one", () => {
		const page = pageOfHours(ROWS, startAt(59), 30);
		expect(page.rows).toEqual(ROWS.slice(60, 90));
		expect(page).toMatchObject({
			first: 60,
			previous: { before: startAt(29) },
			next: startAt(89),
		});
		// The cursor of the page before gives the 30 rows before this page.
		expect(pageOfHours(ROWS, startAt(29), 30).rows).toEqual(ROWS.slice(30, 60));
	});

	it("keeps the place of a page when a newer hour arrives", () => {
		const cursor = startAt(49);
		const newer = [{ start: 101 * HOUR }, ...ROWS];
		expect(pageOfHours(newer, cursor, 50).rows).toEqual(
			pageOfHours(ROWS, cursor, 50).rows,
		);
	});

	it("gives no row, and a page before, for a cursor below each hour", () => {
		const page = pageOfHours(ROWS, HOUR, 50);
		expect(page.rows).toEqual([]);
		expect(page).toMatchObject({
			first: 100,
			previous: { before: startAt(49) },
			next: null,
		});
	});

	it("gives the first page for a cursor above each hour", () => {
		const page = pageOfHours(ROWS, 500 * HOUR, 50);
		expect(page.rows).toEqual(ROWS.slice(0, 50));
		expect(page.previous).toBeNull();
	});

	it("gives an empty first page for no hours", () => {
		expect(pageOfHours([], undefined, 50)).toEqual({
			rows: [],
			first: 0,
			total: 0,
			previous: null,
			next: null,
		});
	});
});
