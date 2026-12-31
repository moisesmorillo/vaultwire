/**
 * Table view of the measurement history: one row for each hour, newest first. It has a filter,
 * pages and the detail window of one hour. It uses the list pattern of the console. The
 * table shows the answer that the charts read, so a page and a filter never read the service.
 * @packageDocumentation
 */
import { BarList, type BarRow } from "@console/charts/bars";
import { Help } from "@console/charts/help";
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
import {
	formatCompact,
	formatDuration,
	formatHour,
	zoneOffset,
} from "@console/format";
import { type Translator, useTranslator } from "@console/i18n";
import { type Route, rowsOf } from "@console/router";
import {
	Button,
	Dialog,
	failureText,
	findRow,
	Link,
	Pager,
	Row,
	Skeleton,
	screenTitle,
	TableArea,
} from "@console/ui";
import {
	MEASUREMENT_HISTORY_LIMITS,
	OWNER_DEFAULT_PAGE_SIZE,
} from "@vaultwire/protocol";
import type { JSX } from "preact";
import { useId, useRef } from "preact/hooks";

/** Route of the measurements screen. */
export type MeasurementsRoute = Extract<Route, { screen: "measurements" }>;

/** Give the name that the owner reads for a client id. */
type NameOf = (id: string) => string;

/** Length of one hour of the history in milliseconds. */
const HOUR_MS = MEASUREMENT_HISTORY_LIMITS.hourMs;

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
			rest: formatCompact(translator, counts.rest),
			mcp: formatCompact(translator, counts.mcp),
		}),
		parts: [{ value: counts.rest }, { value: counts.mcp, second: true }],
		value: formatCompact(translator, counts.rest + counts.mcp),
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
 * Name the hour that starts at `start` by its day and its time in the time zone `timeZone`.
 * `start` is a Unix time in milliseconds. On the day that a clock goes back, two hours in a row
 * have one local time. Each of the two names then ends with its distance from UTC: `(UTC-4)`.
 */
export function hourName(
	translator: Translator,
	start: number,
	timeZone: string,
): string {
	/** Give the plain name of an hour. */
	const plain = (at: number) => formatHour(translator, at, timeZone).full;
	const name = plain(start);
	if (name !== plain(start - HOUR_MS) && name !== plain(start + HOUR_MS))
		return name;
	const offset = zoneOffset(timeZone, start);
	return offset === null ? name : `${name} (${offset})`;
}

/**
 * Show the bound of the 95th percentile of an hour: `≤ 20 ms`. The server gives a time that the
 * percentile does not exceed, so the text is never a plain time. `null` is a percentile above
 * `last`, the last bucket bound of the server in milliseconds.
 */
function p95Text(
	translator: Translator,
	p95: number | null,
	last: number,
): string {
	return p95 === null
		? translator.t("measure.above.short", {
				value: formatDuration(translator, last),
			})
		: translator.t("measure.table.atMost", {
				value: formatDuration(translator, p95),
			});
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
					: translator.t(
							clients.state === "newer"
								? "measure.table.clients.newer"
								: "measure.chart.clients.failed",
						)}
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

/** The data of the detail of one hour, as the last read that had the hour gave it. */
interface HourSnapshot {
	/** The hour. */
	readonly row: HourRow;
	/** Bucket bounds of the server in milliseconds, in ascending order. */
	readonly bounds: readonly number[];
	/** Count of days that the service gives client counts for. */
	readonly clientDays: number;
}

/**
 * Each number of one hour: the requests, the feed answer times and the clients. The answer
 * times have the count of answers in each time bucket of the server. An hour without data says
 * so and shows no number, because no data is not a zero.
 */
function HourDetail(props: {
	snapshot: HourSnapshot;
	nameOf: NameOf;
}): JSX.Element {
	const translator = useTranslator();
	const clientsTitle = useId();
	const { row, bounds } = props.snapshot;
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
		return translator.t(
			from === undefined
				? "measure.table.bucket.first"
				: to === undefined
					? "measure.table.bucket.last"
					: "measure.table.bucket.middle",
			{
				from: from === undefined ? "" : formatDuration(translator, from),
				to: to === undefined ? "" : formatDuration(translator, to),
			},
		);
	};
	return (
		<>
			<dl
				class="vw-pairs"
				aria-label={translator.t("measure.table.detail.numbers")}
			>
				<dt>{translator.t("measure.rest")}</dt>
				<dd>{formatCompact(translator, slot.rest)}</dd>
				<dt>{translator.t("measure.mcp")}</dt>
				<dd>{formatCompact(translator, slot.mcp)}</dd>
				<dt>{translator.t("measure.table.detail.total")}</dt>
				<dd>{formatCompact(translator, slot.rest + slot.mcp)}</dd>
				<dt>{translator.t("measure.series.samples")}</dt>
				<dd>{formatCompact(translator, latency?.samples ?? 0)}</dd>
				{latency ? (
					<>
						<dt>{translator.t("measure.series.p95")}</dt>
						<dd>{p95Text(translator, latency.p95, last)}</dd>
						<dt>{translator.t("measure.series.max")}</dt>
						<dd>{formatDuration(translator, latency.max)}</dd>
					</>
				) : null}
			</dl>
			{latency ? (
				<>
					<h3 class="vw-hours-subhead">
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
											{formatCompact(translator, count)}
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
				<h3 id={clientsTitle} class="vw-hours-subhead">
					{translator.t("measure.chart.clients")}
				</h3>
				{row.clients ? (
					<HourClientList
						clients={row.clients}
						clientDays={props.snapshot.clientDays}
						nameOf={props.nameOf}
					/>
				) : null}
			</section>
		</>
	);
}

/** Tell if the current history entry is a detail that opened from the table. See `navigate`. */
function openedFromTable(): boolean {
	return (history.state as { opened?: boolean } | null)?.opened === true;
}

/** Properties of the detail window of one hour. */
interface HourWindowProps {
	/** Route of the screen. The window shows for a table route with an open hour. */
	route: MeasurementsRoute;
	/** The history that the screen has now. `null` before the first answer. */
	history: History | null;
	/** True when `history` is the answer of the range of the route. */
	current: boolean;
	/** IANA name of the time zone of the hour names. */
	timeZone: string;
	nameOf: NameOf;
}

/**
 * The detail window of the hour in the URL. It keeps the numbers of the last read that had the
 * hour. So the window stays open with its numbers when a poll moves the hour out of the range.
 * It also stays when a later read fails and when the range has no data left. It then says that
 * the hour left the range. The window is apart from the table, because the table leaves the
 * page in those cases. A close goes back to the table entry of the history, or replaces a
 * direct link.
 */
export function HourWindow(props: HourWindowProps): JSX.Element | null {
	const translator = useTranslator();
	const { navigate } = useConsole();
	const kept = useRef<HourSnapshot | null>(null);
	const { route, history: data } = props;
	const hour = route.view === "table" ? route.hour : undefined;
	if (hour === undefined) {
		kept.current = null;
		return null;
	}
	if (kept.current?.row.start !== hour) kept.current = null;
	const row = data
		? hourRows(data).find((item) => item.start === hour)
		: undefined;
	// An hour that had numbers keeps them when a later read has no record of it.
	const found =
		row && (row.slot.state === "observed" || kept.current === null)
			? row
			: undefined;
	if (data && found)
		kept.current = {
			row: found,
			bounds: data.main.latency_bucket_upper_bounds_ms,
			clientDays: data.main.client_range_hours / 24,
		};
	const snapshot = kept.current;
	/** Close the detail. A detail that opened from the table goes back to the table entry. */
	const close = () => {
		if (openedFromTable()) history.back();
		else navigate({ ...route, hour: undefined }, { replace: true });
	};
	return (
		<Dialog
			title={translator.t("measure.table.detail.title", {
				start: hourName(translator, hour, props.timeZone),
				end: formatHour(translator, hour + HOUR_MS, props.timeZone).time,
			})}
			detail
			onClose={close}
			// A poll or a filter can remove the row while the detail is open.
			restore={() => findRow(String(hour)) ?? screenTitle()}
		>
			<div class="vw-hours-detail">
				{snapshot === null ? (
					// No read gave the hour: the first read runs, or it failed.
					data === null ? (
						<Skeleton />
					) : (
						<p class="vw-notice">{translator.t("measure.table.detail.gone")}</p>
					)
				) : (
					<>
						{props.current && !found ? (
							<p class="vw-notice" role="status">
								{translator.t("measure.table.detail.gone")}
							</p>
						) : null}
						<HourDetail snapshot={snapshot} nameOf={props.nameOf} />
					</>
				)}
			</div>
		</Dialog>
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
				<span class="vw-only-phone">
					{`${translator.t("measure.short.rest")} `}
				</span>
				{formatCompact(translator, slot.rest)}
			</td>
			<td class="vw-fact vw-num">
				<span class="vw-only-phone">
					{`${translator.t("measure.short.mcp")} `}
				</span>
				{formatCompact(translator, slot.mcp)}
			</td>
			<td class="vw-fact vw-num">
				<span class="vw-only-phone">
					{`${translator.t("measure.table.p95.short")} `}
				</span>
				{slot.latency
					? p95Text(translator, slot.latency.p95, props.last)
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
								: formatCompact(translator, counted.count)}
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
	/** IANA name of the time zone of the hour names. */
	timeZone: string;
}

/**
 * The table of the hours with its filter and its pages. The filter and the row count apply at
 * once and start at the newest hour. The page is a cursor of an hour in the URL, so a poll
 * keeps the hours of the page. The URL also holds the cursors of the pages before it. So
 * "Previous" returns the exact page that the owner left, also after a newer hour arrived.
 * "Previous" goes toward the newest hour and "Next" toward the oldest one.
 */
export function HourTable(props: HourTableProps): JSX.Element {
	const translator = useTranslator();
	const { navigate } = useConsole();
	const { route, history: data, busy, timeZone } = props;
	const all = hourRows(data);
	const listed = route.requests ? all.filter(hasRequests) : all;
	const page = pageOfHours(listed, route.before, rowsOf(route));
	const last = data.main.latency_bucket_upper_bounds_ms.at(-1) ?? 0;
	/** The route of the table without a page and without an open hour. */
	const list: MeasurementsRoute = {
		screen: "measurements",
		range: route.range,
		view: "table",
		requests: route.requests,
		size: route.size,
	};
	const here: MeasurementsRoute = {
		...list,
		before: route.before,
		trail: route.trail,
	};
	const trail = route.trail ?? [];
	const left = trail.at(-1);
	const earlier = trail.slice(0, -1);
	// The page that the owner left, when the URL has it. A direct link has no trail, so its
	// page before comes from the rows.
	const previous: MeasurementsRoute | null =
		left === undefined
			? page.previous && { ...list, ...page.previous }
			: left === 0
				? list
				: {
						...list,
						before: left,
						trail: earlier.length > 0 ? earlier : undefined,
					};
	const next: MeasurementsRoute | null =
		page.next === null
			? null
			: { ...list, before: page.next, trail: [...trail, route.before ?? 0] };
	const empty = page.rows.length === 0;
	return (
		<div class="vw-wrap vw-feed" aria-busy={busy ? "true" : "false"}>
			{data.clients.ok ? null : (
				<p class="vw-notice vw-notice--warning" role="status">
					{translator.t("measure.chart.clients.failed")}{" "}
					{failureText(translator, data.clients.failure)}
				</p>
			)}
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
								from: formatCompact(translator, page.first + 1),
								to: formatCompact(translator, page.first + page.rows.length),
								total: formatCompact(translator, page.total),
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
									{translator.t("measure.short.rest")}
								</th>
								<th scope="col" class="vw-num">
									{translator.t("measure.short.mcp")}
								</th>
								<th scope="col" class="vw-num">
									<span class="vw-help-row vw-hours-help">
										{translator.t("measure.short.p95")}
										<Help
											subject={translator.t("measure.p95")}
											text={translator.t("measure.table.p95.help")}
										/>
									</span>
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
								const name = hourName(translator, row.start, timeZone);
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
					{translator.t("measure.table.clients.week", {
						days: data.main.client_range_hours / 24,
					})}
				</p>
			) : null}
			{previous || next || route.before || route.size ? (
				<Pager
					blocked={busy}
					previous={previous}
					next={next}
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
		</div>
	);
}
