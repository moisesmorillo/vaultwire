import { type History, hourRows, pageOfHours } from "@console/charts/history";
import type {
	MeasurementHistoryHour,
	MeasurementHistoryResponse,
} from "@vaultwire/protocol";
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

/** One observed hour with one client. `counted` adds the client list. */
function observed(
	start: number,
	rest: number,
	counted: boolean,
): MeasurementHistoryHour {
	return {
		hour_start: start,
		status: "observed",
		requests_rest: rest,
		requests_mcp: 0,
		feed_latency: {
			unit: "milliseconds",
			sample_count: 0,
			max: null,
			p95_upper_bound: null,
			bucket_counts: Array.from({ length: 13 }, () => 0),
		},
		...(counted
			? {
					clients: [
						{ client_id: "client-a", requests_rest: rest, requests_mcp: 0 },
					],
					other_clients: { requests_rest: 0, requests_mcp: 0 },
				}
			: {}),
	};
}

/** A history answer of the hours from `from` to `to`. */
function answer(
	from: number,
	to: number,
	hours: MeasurementHistoryHour[],
): MeasurementHistoryResponse {
	return {
		from: from * HOUR,
		to: to * HOUR,
		hour_ms: HOUR,
		retention_hours: 720,
		retained_from: 0,
		client_limit: 32,
		client_range_hours: 168,
		latency_bucket_upper_bounds_ms: [5, 10],
		hours,
	};
}

describe("rows of the hours of a history", () => {
	/** A history of six hours whose client read has the last three, read a moment later. */
	const history: History = {
		main: answer(10, 16, [
			observed(11 * HOUR, 4, false),
			observed(14 * HOUR, 7, false),
			observed(15 * HOUR, 1, false),
		]),
		clients: {
			ok: true,
			data: answer(13, 16, [
				observed(14 * HOUR, 7, true),
				observed(15 * HOUR, 2, true),
			]),
		},
	};

	it("gives one row for each hour, newest first, with the hours without data", () => {
		const rows = hourRows(history);
		expect(rows.map((row) => row.start / HOUR)).toEqual([
			15, 14, 13, 12, 11, 10,
		]);
		expect(rows.map((row) => row.slot.state)).toEqual([
			"observed",
			"observed",
			"absent",
			"absent",
			"observed",
			"absent",
		]);
	});

	it("gives the clients of an hour only when they add up to the total of the hour", () => {
		const rows = hourRows(history);
		// The newest hour got a request between the two reads: 1 in one and 2 in the other.
		expect(rows[0]?.clients).toEqual({ state: "newer" });
		expect(rows[1]?.clients).toMatchObject({ state: "known" });
		// An hour before the hours of the client read, and an hour without data.
		expect(rows[4]?.clients).toEqual({ state: "outside" });
		expect(rows[2]?.clients).toBeNull();
	});

	it("says that the client read failed for each observed hour", () => {
		const failed: History = {
			...history,
			clients: { ok: false, failure: { kind: "offline" } },
		};
		expect(
			hourRows(failed)
				.filter((row) => row.clients)
				.map((row) => row.clients?.state),
		).toEqual(["failed", "failed", "failed"]);
	});
});
