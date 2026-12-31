/**
 * The hours of a measurement history as the rows of a table: one row for each hour, newest
 * first, with the clients of the hour when a read gave them, and one page of those rows. This
 * module draws nothing and reads no clock.
 * @packageDocumentation
 */
import type { ApiResult } from "@console/api";
import { type HourSlot, hourSlots } from "@console/charts/scale";
import type {
	MeasurementHistoryHour,
	MeasurementHistoryResponse,
} from "@vaultwire/protocol";

/**
 * The history of one range. `main` has each hour of the range. `clients` has the hours with the
 * counts of each client: it is `main` when the range is short enough for client counts, else a
 * second answer for the last hours that the server gives client counts for.
 */
export interface History {
	readonly main: MeasurementHistoryResponse;
	/** A failure when the second read failed. The charts of `main` show without it. */
	readonly clients: ApiResult<MeasurementHistoryResponse>;
}

/**
 * What the table knows about the clients of one hour. `known` has the entry of the hour from
 * the read with client counts. `outside` is an hour before the hours of that read. `failed` is
 * an hour whose client read failed. `newer` is an hour whose client counts do not add up to its
 * totals: the two reads of a long range run at two times, and the hour got a request between
 * them. The table then shows no client count, because the parts would not match the total.
 */
export type HourClients =
	| { readonly state: "known"; readonly hour: MeasurementHistoryHour }
	| { readonly state: "outside" }
	| { readonly state: "newer" }
	| { readonly state: "failed" };

/** One hour of the table. */
export interface HourRow {
	/** Start of the hour, in Unix milliseconds. It is the identity of the row. */
	readonly start: number;
	/** The observations of the hour, or the reason why it has none. */
	readonly slot: HourSlot;
	/** The clients of the hour. `null` for an hour that is not observed. */
	readonly clients: HourClients | null;
}

/**
 * Give one row for each hour of the range of a history, newest first. An observed hour gets its
 * clients from the answer with client counts, when that answer covers the hour.
 */
export function hourRows(history: History): HourRow[] {
	const counted = history.clients.ok ? history.clients.data : null;
	const byStart = new Map(
		(counted?.hours ?? []).map((hour) => [hour.hour_start, hour]),
	);
	/** Give the clients of one observed hour with `rest` and `mcp` requests. */
	const clientsOf = (start: number, rest: number, mcp: number): HourClients => {
		if (!counted) return { state: "failed" };
		if (start < counted.from) return { state: "outside" };
		const hour = byStart.get(start);
		// An answer without the client lists, as for `clients=0`, knows no client of the hour.
		if (hour?.status !== "observed" || hour.clients === undefined)
			return { state: "failed" };
		return hour.requests_rest === rest && hour.requests_mcp === mcp
			? { state: "known", hour }
			: { state: "newer" };
	};
	return hourSlots(history.main)
		.reverse()
		.map((slot) => ({
			start: slot.start,
			slot,
			clients:
				slot.state === "observed"
					? clientsOf(slot.start, slot.rest, slot.mcp)
					: null,
		}));
}

/** Tell if a row is an observed hour with one request or more. */
export function hasRequests(row: HourRow): boolean {
	return row.slot.state === "observed" && row.slot.rest + row.slot.mcp > 0;
}

/**
 * Count the clients that made a request in an hour. `more` is true when the hour also has
 * requests of clients past the client bound, so the count is a lower bound.
 */
export function clientCount(hour: MeasurementHistoryHour): {
	count: number;
	more: boolean;
} {
	if (hour.status !== "observed") return { count: 0, more: false };
	const other = hour.other_clients;
	return {
		count: (hour.clients ?? []).filter(
			(client) => client.requests_rest + client.requests_mcp > 0,
		).length,
		more: other !== undefined && other.requests_rest + other.requests_mcp > 0,
	};
}

/** One page of rows that are in the order of their hours, newest first. */
export interface HourPage<Row> {
	/** The rows of the page. */
	readonly rows: readonly Row[];
	/** Index of the first row of the page in the list. It is the row count for an empty page. */
	readonly first: number;
	/** Count of rows of the list. */
	readonly total: number;
	/**
	 * Place of the page before this one: its cursor, or no cursor for the first page. `null`
	 * when this page is the first one.
	 */
	readonly previous: { readonly before?: number } | null;
	/** Cursor of the page after this one. `null` when this page holds the oldest row. */
	readonly next: number | null;
}

/**
 * Give one page of `size` rows. `rows` is newest first. The page starts at the first row whose
 * hour starts before `before`, a Unix time in milliseconds, or at the newest row without it. A
 * cursor is an hour and not a row number, so a page keeps its hours when a newer hour arrives.
 */
export function pageOfHours<Row extends { readonly start: number }>(
	rows: readonly Row[],
	before: number | undefined,
	size: number,
): HourPage<Row> {
	const found =
		before === undefined ? 0 : rows.findIndex((row) => row.start < before);
	const first = found === -1 ? rows.length : found;
	const end = first + size;
	const earlier = first - size;
	// The row above the page before gives the cursor of that page.
	const above = earlier > 0 ? rows[earlier - 1] : undefined;
	return {
		rows: rows.slice(first, end),
		first,
		total: rows.length,
		previous: first === 0 ? null : above ? { before: above.start } : {},
		next: end < rows.length ? (rows[end - 1]?.start ?? null) : null,
	};
}
