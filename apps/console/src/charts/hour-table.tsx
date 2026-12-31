/**
 * Table view of the measurement history: one row for each hour, newest first. It has a filter,
 * pages and the detail window of one hour, and it uses the list pattern of the console. The
 * table shows the answer that the charts read, so a page and a filter never read the service.
 * @packageDocumentation
 */
import { BarList, type BarRow } from "@console/charts/bars";
import {
	clientCount,
	type History,
	type HourClients,
	type HourRow,
	hasRequests,
	hourRows,
	pageOfHours,
} from "@console/charts/history";
import { type ClientTotals, clientTotals } from "@console/charts/scale";
import { useConsole } from "@console/context";
import { formatHour, formatLatency, formatWhole } from "@console/format";
import { type Translator, useTranslator } from "@console/i18n";
import { type Route, rowsOf } from "@console/router";
import {
	Button,
	Dialog,
	findRow,
	Link,
	Pager,
	Row,
	screenTitle,
	TableArea,
} from "@console/ui";
import { OWNER_DEFAULT_PAGE_SIZE } from "@vaultwire/protocol";
import type { JSX } from "preact";
import { useId, useRef } from "preact/hooks";

/** Route of the measurements screen. */
export type MeasurementsRoute = Extract<Route, { screen: "measurements" }>;

/** Give the name that the owner reads for a client id. */
type NameOf = (id: string) => string;

/**
 * Make the bar rows of some client totals: one row for each client. One last row has the
 * clients that the server did not name. `nameOf` gives the name of a client id.
 */
export function clientBars(
	translator: Translator,
	totals: ClientTotals,
	nameOf: NameOf,
): BarRow[] {
	/** Make the row of one client or of the group of the other clients. */
	const row = (
		key: string,
		name: string,
		counts: { rest: number; mcp: number },
	): BarRow => ({
		key,
		name,
		detail: translator.t("measure.clients.split", {
			rest: formatWhole(translator, counts.rest),
			mcp: formatWhole(translator, counts.mcp),
		}),
		parts: [{ value: counts.rest }, { value: counts.mcp, second: true }],
		value: formatWhole(translator, counts.rest + counts.mcp),
	});
	const rows = totals.clients.map((client) =>
		row(`client:${client.id}`, nameOf(client.id), client),
	);
	if (totals.other)
		rows.push(
			row("other", translator.t("measure.clients.unnamed"), totals.other),
		);
	return rows;
}

/** Give the largest total of some client totals, for the scale of their bars. */
export function largestTotal(totals: ClientTotals): number {
	return Math.max(
		0,
		...totals.clients.map((client) => client.rest + client.mcp),
		totals.other ? totals.other.rest + totals.other.mcp : 0,
	);
}

/**
 * Show the bound of the 95th percentile of an hour. `null` is a percentile above `last`, the
 * last bucket bound of the server in milliseconds. `exact` gives the full words of the detail
 * window, and without it the text is the short form of a table cell.
 */
function p95Text(
	translator: Translator,
	p95: number | null,
	last: number,
	exact: boolean,
): string {
	if (p95 === null)
		return translator.t(
			exact ? "measure.table.detail.over" : "measure.above.short",
			{ value: formatLatency(translator, last) },
		);
	const value = formatLatency(translator, p95);
	return exact ? translator.t("measure.table.detail.within", { value }) : value;
}

/** Properties of the detail of one hour. */
interface HourDetailProps {
	/** The hour. `null` for an hour that the range does not hold. */
	row: HourRow | null;
	/** Bucket bounds of the server in milliseconds, in ascending order. */
	bounds: readonly number[];
	/** Count of days that the service gives client counts for. */
	clientDays: number;
	nameOf: NameOf;
}

/** The clients of one hour as bars, or the reason why the hour shows none. */
function HourClientList(props: {
	clients: HourClients;
	clientDays: number;
	nameOf: NameOf;
}): JSX.Element {
	const translator = useTranslator();
	const { clients } = props;
	if (clients.state !== "known")
		return (
			<p class="vw-note">
				{clients.state === "outside"
					? translator.t("measure.table.clients.week", {
							days: props.clientDays,
						})
					: translator.t("measure.chart.clients.failed")}
			</p>
		);
	const all = clientTotals([clients.hour]);
	// A client that the hour names without a request made no request in it.
	const totals = {
		...all,
		clients: all.clients.filter((client) => client.rest + client.mcp > 0),
	};
	const rows = clientBars(translator, totals, props.nameOf);
	if (rows.length === 0)
		return <p class="vw-note">{translator.t("measure.table.clients.none")}</p>;
	return (
		<BarList
			label={translator.t("measure.chart.clients")}
			rows={rows}
			max={largestTotal(totals)}
		/>
	);
}

/**
 * Each number of one hour: the requests, the feed answer times and the clients. The answer
 * times have the count of answers in each time bucket of the server. An hour without data says
 * so and shows no number, because no data is not a zero.
 */
function HourDetail(props: HourDetailProps): JSX.Element {
	const translator = useTranslator();
	const clientsTitle = useId();
	const { row, bounds } = props;
	if (row === null)
		return <p class="vw-notice">{translator.t("measure.table.detail.gone")}</p>;
	const { slot } = row;
	if (slot.state !== "observed")
		return (
			<p class="vw-notice">
				{translator.t(
					slot.state === "absent"
						? "measure.hour.absent"
						: "measure.hour.unknown",
				)}
			</p>
		);
	const last = bounds.at(-1) ?? 0;
	const { latency } = slot;
	/** Name one latency bucket by its bounds. */
	const bucketName = (index: number): string => {
		const to = bounds[index];
		const from = bounds[index - 1];
		const values = {
			from: from === undefined ? "" : formatLatency(translator, from),
			to: to === undefined ? "" : formatLatency(translator, to),
		};
		return translator.t(
			from === undefined
				? "measure.table.bucket.first"
				: to === undefined
					? "measure.table.bucket.last"
					: "measure.table.bucket.middle",
			values,
		);
	};
	return (
		<>
			<dl
				class="vw-pairs"
				aria-label={translator.t("measure.table.detail.numbers")}
			>
				<dt>{translator.t("measure.rest")}</dt>
				<dd>{formatWhole(translator, slot.rest)}</dd>
				<dt>{translator.t("measure.mcp")}</dt>
				<dd>{formatWhole(translator, slot.mcp)}</dd>
				<dt>{translator.t("measure.table.detail.total")}</dt>
				<dd>{formatWhole(translator, slot.rest + slot.mcp)}</dd>
				<dt>{translator.t("measure.series.samples")}</dt>
				<dd>{formatWhole(translator, latency?.samples ?? 0)}</dd>
				{latency ? (
					<>
						<dt>{translator.t("measure.series.p95")}</dt>
						<dd>{p95Text(translator, latency.p95, last, true)}</dd>
						<dt>{translator.t("measure.series.max")}</dt>
						<dd>{formatLatency(translator, latency.max)}</dd>
					</>
				) : null}
			</dl>
			{latency ? (
				<>
					<h3 class="vw-subhead">
						{translator.t("measure.table.detail.buckets")}
					</h3>
					<dl
						class="vw-pairs"
						aria-label={translator.t("measure.table.detail.buckets")}
					>
						{latency.buckets.flatMap((count, index) =>
							count > 0
								? [
										<dt key={`name:${index}`}>{bucketName(index)}</dt>,
										<dd key={`count:${index}`}>
											{formatWhole(translator, count)}
										</dd>,
									]
								: [],
						)}
					</dl>
				</>
			) : (
				<p class="vw-note">{translator.t("measure.hour.noFeed")}</p>
			)}
			<section aria-labelledby={clientsTitle}>
				<h3 id={clientsTitle} class="vw-subhead">
					{translator.t("measure.chart.clients")}
				</h3>
				{row.clients ? (
					<HourClientList
						clients={row.clients}
						clientDays={props.clientDays}
						nameOf={props.nameOf}
					/>
				) : null}
			</section>
		</>
	);
}

/** The cells of one hour after its name: its numbers, or one sentence for an hour without them. */
function HourCells(props: { row: HourRow; last: number }): JSX.Element {
	const translator = useTranslator();
	const { slot, clients } = props.row;
	if (slot.state !== "observed")
		return (
			<td class="vw-fact" colSpan={4}>
				{translator.t(
					slot.state === "absent"
						? "measure.table.absent"
						: "measure.hour.unknown",
				)}
			</td>
		);
	const counted = clients?.state === "known" ? clientCount(clients.hour) : null;
	return (
		<>
			<td class="vw-fact vw-num">
				<span class="vw-only-phone">REST </span>
				{formatWhole(translator, slot.rest)}
			</td>
			<td class="vw-fact vw-num">
				<span class="vw-only-phone">MCP </span>
				{formatWhole(translator, slot.mcp)}
			</td>
			<td class="vw-fact vw-num">
				<span class="vw-only-phone">
					{`${translator.t("measure.table.p95.short")} `}
				</span>
				{slot.latency
					? p95Text(translator, slot.latency.p95, props.last, false)
					: translator.t("measure.table.noFeed")}
			</td>
			<td class="vw-num vw-cell-end">
				{counted ? (
					<>
						<span class="vw-only-desk">
							{counted.more
								? translator.t("measure.table.clients.more", {
										count: counted.count,
									})
								: formatWhole(translator, counted.count)}
						</span>
						<span class="vw-only-phone">
							{translator.plural(
								counted.more
									? "measure.table.clients.moreCount"
									: "measure.table.clients.count",
								counted.count,
							)}
						</span>
					</>
				) : (
					<>
						<span class="vw-only-desk" aria-hidden="true">
							—
						</span>
						<span class="vw-sr">
							{` ${translator.t("measure.table.unavailable")}`}
						</span>
					</>
				)}
			</td>
		</>
	);
}

/** Tell if the current history entry is a detail that opened from the table. See `navigate`. */
function openedFromTable(): boolean {
	return (history.state as { opened?: boolean } | null)?.opened === true;
}

/** Properties of the table view. */
interface HourTableProps {
	/** Route of the screen. It holds the filter, the page and the open hour. */
	route: MeasurementsRoute;
	/** The history that shows. While a new range loads, it is the history of the range before. */
	history: History;
	/**
	 * True while `history` is of the range before and the read of the range of the route runs.
	 * The rows then open no detail and the paging is blocked. Each control keeps its place in the
	 * focus order.
	 */
	busy: boolean;
	/** Time zone of the hour names: an IANA name, or `undefined` for the zone of the device. */
	timeZone: string | undefined;
	nameOf: NameOf;
}

/**
 * The table of the hours with its filter, its pages and the detail of one hour. The filter and
 * the row count apply at once and start at the newest hour. The page is a cursor of an hour in
 * the URL, so a poll keeps the hours of the page. The open detail keeps the last numbers of its
 * hour when a poll moves that hour out of the range. "Previous" goes toward the newest hour and
 * "Next" toward the oldest one.
 */
export function HourTable(props: HourTableProps): JSX.Element {
	const translator = useTranslator();
	const { navigate } = useConsole();
	const { route, history: data, busy, timeZone } = props;
	const hourMs = data.main.hour_ms;
	const all = hourRows(data);
	const listed = route.requests ? all.filter(hasRequests) : all;
	const page = pageOfHours(listed, route.before, rowsOf(route));
	const last = data.main.latency_bucket_upper_bounds_ms.at(-1) ?? 0;
	const clientDays = data.main.client_range_hours / 24;
	/** The route of the table without a page and without an open hour. */
	const list: MeasurementsRoute = {
		screen: "measurements",
		range: route.range,
		view: "table",
		requests: route.requests,
		size: route.size,
	};
	const here: MeasurementsRoute = { ...list, before: route.before };
	// The open hour keeps its last row, so a poll that drops the hour does not empty the detail.
	const kept = useRef<HourRow | null>(null);
	const found =
		route.hour === undefined
			? null
			: (all.find((row) => row.start === route.hour) ?? null);
	if (route.hour === undefined || kept.current?.start !== route.hour)
		kept.current = null;
	if (found) kept.current = found;
	const open = found ?? kept.current;
	/** Name an hour by its day and its time. */
	const nameOfHour = (start: number) =>
		formatHour(translator, start, timeZone).full;
	/** Close the detail. A detail that opened from the table goes back to the table entry. */
	const close = () => {
		if (openedFromTable()) history.back();
		else navigate(here, { replace: true });
	};
	const empty = page.rows.length === 0;
	return (
		<div class="vw-wrap vw-feed" aria-busy={busy ? "true" : "false"}>
			<div class="vw-hours-tools">
				<label class="vw-hours-filter">
					<input
						type="checkbox"
						class="vw-check"
						checked={route.requests === true}
						onChange={(event) =>
							// A new filter starts at the newest hour and replaces the history entry.
							navigate(
								{
									...list,
									requests: event.currentTarget.checked ? true : undefined,
								},
								{ replace: true },
							)
						}
					/>
					<span>{translator.t("measure.table.requests")}</span>
				</label>
				<p class="vw-hours-count" role="status">
					{empty
						? translator.t(
								page.total === 0
									? "measure.table.empty.filtered"
									: "measure.table.empty.page",
							)
						: translator.t("measure.table.count", {
								from: formatWhole(translator, page.first + 1),
								to: formatWhole(translator, page.first + page.rows.length),
								total: formatWhole(translator, page.total),
							})}
				</p>
			</div>
			{empty ? null : (
				<TableArea plain label={translator.t("measure.table")}>
					<table class="vw-table vw-table--rows vw-table--plain">
						<thead>
							<tr>
								<th scope="col">{translator.t("measure.table.hour")}</th>
								<th scope="col" class="vw-num">
									{translator.t("measure.rest")}
								</th>
								<th scope="col" class="vw-num">
									{translator.t("measure.mcp")}
								</th>
								<th scope="col" class="vw-num">
									{translator.t("measure.p95")}
								</th>
								<th scope="col" class="vw-num">
									{translator.t("measure.table.clients")}
								</th>
							</tr>
						</thead>
						<tbody>
							{page.rows.map((row) => {
								const detail: MeasurementsRoute = { ...here, hour: row.start };
								const selected = row.start === route.hour;
								const name = nameOfHour(row.start);
								const opens = row.slot.state === "observed";
								return (
									<Row
										key={row.start}
										id={String(row.start)}
										selected={selected}
										blocked={busy}
										onOpen={
											opens
												? () => navigate(detail, { opened: true })
												: undefined
										}
									>
										<th scope="row" class="vw-cell-head">
											{opens && !busy ? (
												<Link
													route={detail}
													class="vw-row-link"
													current={selected ? "true" : undefined}
													skipTab
													opened
												>
													{name}
												</Link>
											) : (
												// A row that is not current, or has no data, has no link to a detail.
												<span class={opens ? "vw-row-link" : undefined}>
													{name}
												</span>
											)}
										</th>
										<HourCells row={row} last={last} />
									</Row>
								);
							})}
						</tbody>
					</table>
				</TableArea>
			)}
			{page.rows.some((row) => row.clients?.state === "outside") ? (
				<p class="vw-note vw-hours-note">
					{translator.t("measure.table.clients.week", { days: clientDays })}
				</p>
			) : null}
			{page.previous || page.next !== null || route.before || route.size ? (
				<Pager
					blocked={busy}
					previous={page.previous ? { ...list, ...page.previous } : null}
					next={page.next === null ? null : { ...list, before: page.next }}
					size={rowsOf(route)}
					resize={(size) => ({
						...list,
						size: size === OWNER_DEFAULT_PAGE_SIZE ? undefined : size,
					})}
				>
					{route.before === undefined ? null : busy ? (
						<Button class="vw-btn vw-btn--outline" blocked>
							{translator.t("measure.table.newest")}
						</Button>
					) : (
						<Link route={list} class="vw-btn vw-btn--outline">
							{translator.t("measure.table.newest")}
						</Link>
					)}
				</Pager>
			) : null}
			{route.hour === undefined ? null : (
				<Dialog
					title={translator.t("measure.table.detail.title", {
						start: nameOfHour(route.hour),
						end: formatHour(translator, route.hour + hourMs, timeZone).time,
					})}
					detail
					onClose={close}
					// A poll or a filter can remove the row while the detail is open.
					restore={() => findRow(String(route.hour)) ?? screenTitle()}
				>
					<HourDetail
						row={open}
						bounds={data.main.latency_bucket_upper_bounds_ms}
						clientDays={clientDays}
						nameOf={props.nameOf}
					/>
				</Dialog>
			)}
		</div>
	);
}
