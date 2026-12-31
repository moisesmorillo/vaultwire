/**
 * Measurements screen: the numbers of the current UTC day, the hourly history for a range that
 * the owner selects, the storage sizes, the clients of today and, folded at the end, the
 * diagnostics of the responding server instance. The history shows as charts or, when the owner
 * selects it, as a table of hours. Each number that needs an explanation has a help button
 * beside it.
 * @packageDocumentation
 */
import type { ApiResult } from "@console/api";
import { BarList, type BarRow } from "@console/charts/bars";
import { Help } from "@console/charts/help";
import type { History } from "@console/charts/history";
import {
	clientBars,
	HourTable,
	HourWindow,
	largestTotal,
	type MeasurementsRoute,
} from "@console/charts/hour-table";
import {
	binSlots,
	clientTotals,
	HISTORY_RANGES,
	type HistoryRange,
	historyPath,
	hourSlots,
	RANGE_BIN_HOURS,
	RANGE_HOURS,
} from "@console/charts/scale";
import {
	ChartHead,
	LatencyChart,
	RequestsChart,
} from "@console/charts/time-chart";
import { useConsole } from "@console/context";
import {
	type ChartTimeZone,
	chartTimeZone,
	formatBytes,
	formatCompact,
	formatDateTime,
	formatDuration,
	formatInteger,
	formatSpan,
} from "@console/format";
import { type Live, useLive } from "@console/hooks";
import { type Translator, useTranslator } from "@console/i18n";
import {
	Chip,
	failureText,
	Heading,
	Icon,
	Link,
	Loaded,
	Row,
	Section,
	Segmented,
	Skeleton,
	TableArea,
} from "@console/ui";
import {
	type ListClientsResult,
	ListClientsResultSchema,
	MEASUREMENT_HISTORY_LIMITS,
	type MeasurementHistoryResponse,
	MeasurementHistoryResponseSchema,
	type MeasurementResponse,
	MeasurementResponseSchema,
} from "@vaultwire/protocol";
import { clientIcon } from "@vaultwire/ui";
import { type ComponentChildren, Fragment, type JSX } from "preact";

/** Isolate observation of a measurement response. */
type Isolate = NonNullable<MeasurementResponse["worker_isolate"]>;

/** A storage observation of a measurement response. */
type StorageValue = MeasurementResponse["storage"]["database_bytes"];

/** Give the UTC date of an instant as `2026-01-15`. The measured day is a UTC day. */
function utcDay(instant: number): string {
	return new Date(instant).toISOString().slice(0, 10);
}

/** Give the UTC time of an instant as `00:01`. */
function utcTime(instant: number): string {
	return new Date(instant).toISOString().slice(11, 16);
}

/** A registered client, as the client list of the owner has it. */
type Known = ListClientsResult["clients"][number];

/**
 * The numbers of today with the registered clients. `clients` gives the name and the kind of a
 * client id. It is empty when the client list did not load: each client then shows by its id.
 */
interface Day {
	readonly view: MeasurementResponse;
	readonly clients: ReadonlyMap<string, Known>;
}

/** Name that the owner reads for a client id: the name of the client, or the id without one. */
function nameOf(clients: Day["clients"], id: string): string {
	return clients.get(id)?.name.trim() || id;
}

/** Show a storage observation, or why the server does not know it. */
function observation(translator: Translator, value: StorageValue): string {
	return value.status === "observed"
		? formatBytes(translator, value.value)
		: translator.t("measure.unknownReason", {
				reason: translator.t(`measure.reason.${value.reason}`),
			});
}

/** Show the status and the freshness of an observation, as the server names them. */
function stateOf(
	translator: Translator,
	observed: { status: "observed" | "unknown"; stale: boolean },
): string {
	return translator.t("measure.diag.state", {
		status: translator.t(`measure.status.${observed.status}`),
		freshness: translator.t(
			observed.stale ? "measure.freshness.stale" : "measure.freshness.fresh",
		),
	});
}

/** Bar of read slots: one segment for each slot, filled for a held slot. */
function Slots({ isolate }: { isolate: Isolate | undefined }): JSX.Element {
	const translator = useTranslator();
	const label = isolate
		? translator.t("measure.slots.label", {
				held: isolate.active_slots,
				limit: isolate.limit,
			})
		: translator.t("measure.slots.unknown");
	return (
		<span class="vw-meter" role="img" aria-label={label}>
			{Array.from({ length: Math.min(isolate?.limit ?? 0, 64) }, (_, index) => (
				<i
					key={index}
					class={
						isolate && index < isolate.active_slots ? "is-held" : undefined
					}
				/>
			))}
		</span>
	);
}

/** One number of today. */
interface TodayFact {
	readonly label: string;
	readonly help: string;
	readonly value: string;
	/** A picture of the value, below it. */
	readonly extra?: ComponentChildren;
}

/**
 * The numbers of the UTC day of the answer: requests, feed answer time and read slots. Its
 * name has the date of that day and not "today": an answer can be of the day before. It is a
 * group of metric cards, as above each list. Each term has a help button in place of a note
 * about the kind of number.
 */
function Today({ view }: { view: MeasurementResponse }): JSX.Element {
	const translator = useTranslator();
	const unknown = translator.t("common.unknown");
	/** Show a count, or unknown for a count that the server does not have. */
	const count = (value: number | null) =>
		value === null ? unknown : formatCompact(translator, value);
	const isolate = view.worker_isolate;
	const facts: TodayFact[] = [
		{
			label: translator.t("measure.rest"),
			help: translator.t("measure.rest.help"),
			value: count(view.requests.rest_count),
		},
		{
			label: translator.t("measure.mcp"),
			help: translator.t("measure.mcp.help"),
			value: count(view.requests.mcp_count),
		},
		{
			label: translator.t("measure.p95"),
			help: translator.t("measure.p95.help"),
			value:
				view.feed_latency.p95 === null
					? unknown
					: formatDuration(translator, view.feed_latency.p95),
		},
		{
			label: translator.t("measure.slots"),
			help: translator.t("measure.slots.help"),
			value: isolate
				? translator.t("measure.slots.value", {
						held: formatCompact(translator, isolate.active_slots),
						limit: formatCompact(translator, isolate.limit),
					})
				: unknown,
			extra: <Slots isolate={isolate} />,
		},
	];
	return (
		<div class="vw-metric-group">
			<dl
				class="vw-metrics"
				aria-label={
					view.day_start === null
						? translator.t("measure.today.unknown")
						: translator.t("measure.today", { day: utcDay(view.day_start) })
				}
			>
				{facts.map((fact) => (
					<div class="vw-metric" key={fact.label}>
						<dt class="vw-help-row">
							<span>{fact.label}</span>
							<Help subject={fact.label} text={fact.help} />
						</dt>
						<dd>
							<span class="vw-metric-value">{fact.value}</span>
							{fact.extra ? (
								<span class="vw-metric-note">{fact.extra}</span>
							) : null}
						</dd>
					</div>
				))}
			</dl>
		</div>
	);
}

/**
 * Requests by client over the hours that have client counts, as horizontal stacked bars. The
 * clients are in the order of their totals. The clients that the server did not name are one
 * last row, whatever their total.
 */
function ClientsChart(props: {
	/** The hours with client counts, or the failure of their read. */
	history: ApiResult<MeasurementHistoryResponse>;
	clients: Day["clients"];
	/** True when the selected range is longer than the range of this chart. */
	shorter: boolean;
}): JSX.Element {
	const translator = useTranslator();
	const title = translator.t("measure.chart.clients");
	if (!props.history.ok)
		return (
			<div class="vw-chart">
				<ChartHead
					title={title}
					help={translator.t("measure.chart.clients.help", {
						limit: MEASUREMENT_HISTORY_LIMITS.clientsPerHour,
					})}
				/>
				<p class="vw-notice vw-notice--warning" role="status">
					{translator.t("measure.chart.clients.failed")}{" "}
					{failureText(translator, props.history.failure)}
				</p>
			</div>
		);
	const history = props.history.data;
	const totals = clientTotals(history.hours);
	// Only an observed hour says that a client made no request. No such hour is no data.
	const observed = history.hours.some((hour) => hour.status === "observed");
	const rows = clientBars(translator, totals, (id) =>
		nameOf(props.clients, id),
	);
	const largest = largestTotal(totals);
	return (
		<div class="vw-chart">
			<ChartHead
				title={title}
				help={translator.t("measure.chart.clients.help", {
					limit: history.client_limit,
				})}
			/>
			{props.shorter ? (
				<p class="vw-chart-note">
					{translator.t("measure.chart.clients.week", {
						days: history.client_range_hours / 24,
					})}
				</p>
			) : null}
			{rows.length === 0 ? (
				<p class="vw-empty">
					{translator.t(
						observed ? "measure.chart.clients.empty" : "measure.hour.absent",
					)}
				</p>
			) : (
				<BarList label={title} rows={rows} max={largest} />
			)}
		</div>
	);
}

/** Properties of the history of the screen. */
interface HistoryProps {
	live: Live<History>;
	clients: Day["clients"];
	range: HistoryRange;
	/** Route of the screen. Its view selects the charts or the table. */
	route: MeasurementsRoute;
}

/**
 * The history of the screen and the detail window of the open hour of its table. This is the
 * one place that selects the time zone of the bins, of the rows and of their labels: the time
 * zone of the Profile, or the one of the device for an owner who saved none. The window is
 * beside the charts and the table, so it keeps its numbers when they leave the page.
 */
function HistoryView(props: HistoryProps): JSX.Element {
	const zone = chartTimeZone();
	const { data } = props.live.state;
	return (
		<>
			<HistoryCharts {...props} {...zone} />
			<HourWindow
				route={props.route}
				history={data}
				current={data !== null && covers(data, props.range)}
				timeZone={zone.name}
				nameOf={(id) => nameOf(props.clients, id)}
			/>
		</>
	);
}

/** Tell if a history answer covers the count of hours of a range. */
function covers(history: History, range: HistoryRange): boolean {
	const { from, to, hour_ms } = history.main;
	return (to - from) / hour_ms === RANGE_HOURS[range];
}

/**
 * The charts or the table of one range, or the reason why they do not show: a first load, a
 * failed load, or a range without data. While a new range loads, the charts or the rows of the
 * range before stay, marked as busy, so the page does not jump. They do not stay when the new
 * range fails: old data under a new range name would be wrong. The two views show one answer,
 * so a change of the view reads nothing.
 */
function HistoryCharts(props: HistoryProps & ChartTimeZone): JSX.Element {
	const translator = useTranslator();
	const { data, failure } = props.live.state;
	const current = data !== null && covers(data, props.range);
	const notice = failure ? (
		<p class="vw-notice vw-notice--warning" role="status">
			{translator.t("measure.history.failed")}{" "}
			{failureText(translator, failure)}
		</p>
	) : null;
	if (data === null || (failure && !current)) return notice ?? <Skeleton />;
	const { name: timeZone, saved } = props;
	const zoneNote = (
		<p class="vw-note">
			{saved
				? translator.t("measure.history.zone.owner", { zone: timeZone })
				: translator.t("measure.history.zone")}
		</p>
	);
	if (data.main.hours.length === 0)
		return (
			<>
				{notice}
				<div class="vw-state vw-chart-empty">
					<Icon name="activity" />
					<h3 class="vw-h3">{translator.t("measure.history.empty")}</h3>
					<p>
						{translator.t("measure.history.empty.body", {
							days: data.main.retention_hours / 24,
						})}
					</p>
				</div>
			</>
		);
	if (props.route.view === "table")
		return (
			<>
				{notice}
				{zoneNote}
				<HourTable
					route={props.route}
					history={data}
					busy={!current}
					timeZone={timeZone}
				/>
			</>
		);
	// While a new range loads, the charts of the range before keep the bins of that range.
	const shown =
		HISTORY_RANGES.find((range) => covers(data, range)) ?? props.range;
	const size = RANGE_BIN_HOURS[shown];
	const bins = binSlots(
		hourSlots(data.main),
		size,
		timeZone,
		data.main.latency_bucket_upper_bounds_ms,
		data.main.hour_ms,
	);
	return (
		<>
			{notice}
			{zoneNote}
			<div class="vw-charts" aria-busy={!current}>
				<RequestsChart bins={bins} size={size} timeZone={timeZone} />
				<LatencyChart
					bins={bins}
					size={size}
					timeZone={timeZone}
					bound={data.main.latency_bucket_upper_bounds_ms.at(-1) ?? 0}
				/>
				<ClientsChart
					history={data.clients}
					clients={props.clients}
					shorter={!data.clients.ok || data.clients.data !== data.main}
				/>
			</div>
		</>
	);
}

/**
 * The storage sizes. The database shows as a part of its limit when the answer of the server
 * has that limit and the size: a bar on a track, and both numbers as text. The attachments have
 * no limit, so they never have a bar. Without a limit, as from an older server, no bar shows.
 */
function Storage({ view }: { view: MeasurementResponse }): JSX.Element {
	const translator = useTranslator();
	const { database_bytes: database, database_limit_bytes: limit } =
		view.storage;
	const part =
		limit !== undefined && limit > 0 && database.status === "observed"
			? { size: database.value, limit }
			: null;
	/** Make the row of one size. */
	const row = (name: "database" | "blobs", value: string): BarRow => {
		const label = translator.t(`measure.${name}`);
		return {
			key: name,
			name: label,
			after: (
				<Help
					subject={label}
					text={
						name === "database" && part
							? translator.t("measure.database.help.limit", {
									text: translator.t("measure.database.help"),
								})
							: translator.t(`measure.${name}.help`)
					}
				/>
			),
			value,
		};
	};
	return (
		<BarList
			label={translator.t("nav.storage")}
			class="vw-bars--storage"
			max={part ? part.limit : null}
			track
			rows={[
				{
					...row(
						"database",
						part
							? translator.t("measure.storage.of", {
									value: formatBytes(translator, part.size),
									limit: formatBytes(translator, part.limit),
								})
							: observation(translator, database),
					),
					...(part ? { parts: [{ value: part.size }] } : {}),
				},
				row(
					"blobs",
					observation(translator, view.storage.referenced_blob_bytes),
				),
			]}
		/>
	);
}

/** The time between the feed requests of one client in the UTC day, with a help text. */
function Interval(props: {
	client: MeasurementResponse["requests"]["clients"][number];
	/** Name of the client, for the name of the help button. */
	name: string;
}): JSX.Element {
	const translator = useTranslator();
	const {
		minimum_poll_interval_ms: shortest,
		maximum_poll_interval_ms: longest,
	} = props.client;
	const known =
		!props.client.poll_cadence_incomplete &&
		shortest !== null &&
		longest !== null
			? { shortest, longest }
			: null;
	return (
		<span class="vw-only-desk">
			<span class="vw-help-row">
				{known
					? formatSpan(translator, known.shortest, known.longest)
					: translator.t("common.unknown")}
				<Help
					subject={translator.t("measure.interval.subject", {
						column: translator.t("measure.column.interval"),
						client: props.name,
					})}
					text={
						known
							? translator.t("measure.interval.help", {
									min: translator.t("common.milliseconds", {
										value: formatInteger(translator, known.shortest),
									}),
									max: translator.t("common.milliseconds", {
										value: formatInteger(translator, known.longest),
									}),
								})
							: translator.t(
									props.client.poll_cadence_incomplete
										? "measure.interval.outOfOrder"
										: "measure.interval.unknown.help",
								)
					}
				/>
			</span>
		</span>
	);
}

/**
 * The clients of the current UTC day with their counts and the time between feed requests. It
 * uses the list pattern: a table on a wide window, and on a phone a card of two lines for each
 * client, with the name and the total on line 1 and the two counts and the last request on
 * line 2. The time between requests shows on a wide window only.
 */
function ClientsToday({ view, clients }: Day): JSX.Element {
	const translator = useTranslator();
	// The answer says which time it covers. The page does not call it "today".
	const { day_start: day, observed_from: from, observed_through: to } = view;
	const window = (
		<p class="vw-note">
			{day === null || from === null || to === null
				? translator.t("measure.window.unknown")
				: translator.t("measure.window", {
						day: utcDay(day),
						from: utcTime(from),
						to: utcTime(to),
					})}
		</p>
	);
	if (view.requests.clients.length === 0)
		return (
			<>
				{window}
				<p class="vw-empty">{translator.t("measure.clients.empty")}</p>
			</>
		);
	return (
		<>
			{window}
			<TableArea plain label={translator.t("measure.clients")}>
				<table class="vw-table vw-table--rows">
					<thead>
						<tr>
							<th scope="col">{translator.t("clients.column.client")}</th>
							<th scope="col" class="vw-num">
								{translator.t("measure.short.rest")}
							</th>
							<th scope="col" class="vw-num">
								{translator.t("measure.short.mcp")}
							</th>
							<th scope="col" class="vw-num">
								{translator.t("measure.column.total")}
							</th>
							<th scope="col">{translator.t("measure.column.lastFeed")}</th>
							<th scope="col">{translator.t("measure.column.interval")}</th>
						</tr>
					</thead>
					<tbody>
						{view.requests.clients.map((client) => {
							const known = clients.get(client.client_id);
							const name = nameOf(clients, client.client_id);
							// The text is a day and a time, or one word for an absent time.
							const [day, ...time] = formatDateTime(
								translator,
								client.last_feed_request_at,
							).split(" ");
							return (
								<Row key={client.client_id} id={client.client_id}>
									<th scope="row" class="vw-cell-head">
										<span class="vw-cell-title">
											<Icon
												name={clientIcon({
													kind: known?.kind ?? null,
													name: known?.name ?? "",
												})}
											/>
											<span class="vw-cell-main">
												{name}
												{name === client.client_id ? null : (
													<small class="vw-only-desk">
														{" "}
														{client.client_id}
													</small>
												)}
											</span>
										</span>
									</th>
									<td class="vw-fact vw-num">
										<span class="vw-only-phone">
											{`${translator.t("measure.short.rest")} `}
										</span>
										{formatInteger(translator, client.requests_rest)}
									</td>
									<td class="vw-fact vw-num">
										<span class="vw-only-phone">
											{`${translator.t("measure.short.mcp")} `}
										</span>
										{formatInteger(translator, client.requests_mcp)}
									</td>
									<td class="vw-num vw-cell-end">
										{formatInteger(
											translator,
											client.requests_rest + client.requests_mcp,
										)}
									</td>
									<td class="vw-fact">
										<span class="vw-only-phone">
											{`${translator.t("measure.lastFeed.short")} `}
										</span>
										{time.length > 0 ? (
											<span class="vw-only-desk">{`${day} `}</span>
										) : null}
										{time.length > 0 ? time.join(" ") : day}
									</td>
									<td>
										<Interval client={client} name={name} />
									</td>
								</Row>
							);
						})}
					</tbody>
				</table>
			</TableArea>
		</>
	);
}

/** One fact of the diagnostics. */
interface DiagnosticFact {
	readonly label: string;
	/** What the fact means, in plain words, for the help tip of its name. */
	readonly help: string;
	readonly value: string;
	/** True when the value is an identifier. */
	readonly code?: boolean;
	/** A sentence about the value, below it. */
	readonly note?: string;
}

/**
 * Give the facts of the responding server instance and of its read leases. Each fact that the
 * answer of an older server does not have shows as unknown, or has no row when its own label
 * needs a value of the answer.
 */
function isolateFacts(
	translator: Translator,
	isolate: Isolate | undefined,
): DiagnosticFact[] {
	const unknown = translator.t("common.unknown");
	if (!isolate)
		return [
			{
				label: translator.t("measure.diag.isolate"),
				help: translator.t("measure.diag.isolate.help"),
				value: unknown,
			},
		];
	const {
		held_rest_slots: rest,
		held_mcp_slots: mcp,
		oldest_rest_lease: oldest,
		rest_read_bytes: restBytes,
		shared_bytes: sharedBytes,
		reclaim_grace_ms: grace,
		reclaimed_unsettled_count: reclaimed,
	} = isolate;
	const facts: DiagnosticFact[] = [
		{
			label: translator.t("measure.diag.isolate"),
			help: translator.t("measure.diag.isolate.help"),
			value: isolate.isolate_id,
			code: true,
		},
		{
			label: translator.t("measure.diag.slots"),
			help: translator.t("measure.diag.slots.help"),
			value: translator.t("measure.diag.slots.value", {
				active: isolate.active_slots,
				available: isolate.available_slots,
				limit: isolate.limit,
			}),
		},
		{
			label: translator.t("measure.diag.deadline"),
			help: translator.t("measure.diag.deadline.help"),
			value: formatDuration(translator, isolate.deadline_ms),
		},
		{
			label: translator.t("measure.diag.expired"),
			help: translator.t("measure.diag.expired.help"),
			value: formatInteger(translator, isolate.expired_count),
		},
		{
			label: translator.t("measure.diag.leases"),
			help: translator.t("measure.diag.leases.help"),
			value:
				rest === undefined || mcp === undefined
					? unknown
					: translator.t("measure.diag.leases.value", { rest, mcp }),
		},
		{
			label: translator.t("measure.diag.oldest"),
			help: translator.t("measure.diag.oldest.help"),
			value:
				oldest === undefined
					? unknown
					: oldest === null
						? translator.t("measure.diag.none")
						: translator.t("measure.diag.oldest.value", {
								route: oldest.route,
								age: formatDuration(translator, oldest.age_ms),
							}),
		},
		{
			label: translator.t("measure.diag.bytes"),
			help: translator.t("measure.diag.bytes.help"),
			value:
				restBytes === undefined || sharedBytes === undefined
					? unknown
					: translator.t("measure.diag.bytes.value", {
							rest: formatBytes(translator, restBytes),
							shared: formatBytes(translator, sharedBytes),
						}),
		},
	];
	if (grace !== undefined && reclaimed !== undefined)
		facts.push({
			label: translator.t("measure.diag.reclaimed", {
				grace: formatDuration(translator, grace),
			}),
			help: translator.t("measure.diag.reclaimed.help"),
			value: formatInteger(translator, reclaimed),
		});
	return facts;
}

/**
 * The diagnostics, folded: the windows and the states of the observations of today, the latency
 * samples, and the facts of the responding server instance. The link gives the same data as
 * JSON.
 */
function Diagnostics({ view }: { view: MeasurementResponse }): JSX.Element {
	const translator = useTranslator();
	/** Show two instants as one span of time. */
	const span = (
		from: number | null | undefined,
		to: number | null | undefined,
	) =>
		translator.t("measure.diag.span", {
			from: formatDateTime(translator, from),
			to: formatDateTime(translator, to),
		});
	const latency = view.feed_latency;
	const facts: DiagnosticFact[] = [
		{
			label: translator.t("measure.diag.window"),
			help: translator.t("measure.diag.window.help"),
			value: span(
				view.day_start,
				view.day_end === null ? null : view.day_end - 60_000,
			),
		},
		{
			label: translator.t("measure.diag.observed"),
			help: translator.t("measure.diag.observed.help"),
			value: span(view.observed_from, view.observed_through),
		},
		{
			label: translator.t("measure.diag.coverage"),
			help: translator.t("measure.diag.coverage.help"),
			value: translator.t(`measure.coverage.${view.coverage}`),
		},
		{
			label: translator.t("measure.diag.requests"),
			help: translator.t("measure.diag.requests.help"),
			value: stateOf(translator, view.requests),
		},
		{
			label: translator.t("measure.diag.latency"),
			help: translator.t("measure.diag.latency.help"),
			value: stateOf(translator, latency),
		},
		{
			label: translator.t("measure.diag.samples"),
			help: translator.t("measure.diag.samples.help"),
			value: translator.t("measure.samples.value", {
				count: formatInteger(translator, latency.sample_count),
				total: formatInteger(translator, latency.total_sample_count),
			}),
			note: translator.t(
				latency.total_sample_count > latency.sample_count
					? "measure.samples.capped"
					: "measure.samples.open",
			),
		},
		{
			label: translator.t("measure.diag.sampleSpan"),
			help: translator.t("measure.diag.sampleSpan.help"),
			value: span(latency.first_sample_at, latency.last_sample_at),
		},
		...isolateFacts(translator, view.worker_isolate),
	];
	return (
		<details class="vw-more vw-diagnostics">
			<summary>{translator.t("measure.diag")}</summary>
			<dl class="vw-pairs" aria-label={translator.t("measure.diag")}>
				{facts.map((fact) => (
					<Fragment key={fact.label}>
						<dt class="vw-help-row">
							<span>{fact.label}</span>
							<Help subject={fact.label} text={fact.help} />
						</dt>
						<dd>
							<span class={fact.code ? "vw-mono" : undefined}>
								{fact.value}
							</span>
							{fact.note ? <small class="vw-muted"> {fact.note}</small> : null}
						</dd>
					</Fragment>
				))}
			</dl>
			<p class="vw-links">
				<a href="/owner/measurements?format=json">
					{translator.t("measure.json")}
				</a>
			</p>
		</details>
	);
}

/** Views of the history, in the order of the selector. The first one is the default. */
const VIEWS = ["charts", "table"] as const;

/** Properties of the body of the screen. */
interface MeasurementsProps {
	day: Day;
	range: HistoryRange;
	/** Route of the screen. It holds the view of the history and the state of the table. */
	route: MeasurementsRoute;
	history: Live<History>;
}

/** The body of the screen for one measurement response. */
function Measurements(props: MeasurementsProps): JSX.Element {
	const translator = useTranslator();
	const { navigate } = useConsole();
	const { range, route } = props;
	const { view, clients } = props.day;
	/**
	 * The route of the history without a page and without an open hour: a new view and a new
	 * range start at the newest hour. The filter and the row count of the table stay.
	 */
	const place: MeasurementsRoute = {
		screen: "measurements",
		range: route.range,
		view: route.view,
		requests: route.requests,
		size: route.size,
	};
	return (
		<>
			<Today view={view} />
			<Section
				title={translator.t("measure.history")}
				tools={
					<div class="vw-history-tools">
						<Segmented
							label={translator.t("measure.view")}
							choices={VIEWS.map((value) => ({
								value,
								label: translator.t(`measure.view.${value}`),
							}))}
							value={route.view ?? "charts"}
							onChange={(next) =>
								navigate(
									{ ...place, view: next === "table" ? next : undefined },
									{ replace: true },
								)
							}
						/>
						<Segmented
							label={translator.t("measure.range")}
							choices={HISTORY_RANGES.map((value) => ({
								value,
								label: translator.t(`measure.range.${value}`),
							}))}
							value={range}
							onChange={(next) =>
								navigate(
									{
										...place,
										range: next === HISTORY_RANGES[0] ? undefined : next,
									},
									{ replace: true },
								)
							}
						/>
					</div>
				}
			>
				<HistoryView
					live={props.history}
					range={range}
					clients={clients}
					route={route}
				/>
			</Section>
			<Section title={translator.t("nav.storage")}>
				<Storage view={view} />
			</Section>
			<Section
				title={translator.t("measure.clients")}
				tools={
					<Link route={{ screen: "clients" }} class="vw-btn vw-btn--link">
						{translator.t("clients.title")}
					</Link>
				}
			>
				<ClientsToday view={view} clients={clients} />
			</Section>
			<Diagnostics view={view} />
		</>
	);
}

/**
 * The measurements screen. It has two reads with their own pollers: the numbers of today with
 * the client list, and the history of the range in the URL. A new range starts a new history read and stops the old
 * one, so a late answer of a range that the owner left never shows. The client counts come with
 * the history when the range is short enough, else from a second read of the last hours that
 * the server gives client counts for.
 */
export function MeasurementsScreen(): JSX.Element {
	const { api, route } = useConsole();
	const translator = useTranslator();
	const place: MeasurementsRoute =
		route.screen === "measurements" ? route : { screen: "measurements" };
	const range = place.range ?? HISTORY_RANGES[0];
	const live = useLive<Day>(
		"measurements",
		async (signal): Promise<ApiResult<Day>> => {
			// The client list gives names and kinds only. The numbers show without it.
			const [view, list] = await Promise.all([
				api.read("/measurements", MeasurementResponseSchema, signal),
				api.read("/clients", ListClientsResultSchema, signal),
			]);
			if (!view.ok) return view;
			return {
				ok: true,
				data: {
					view: view.data,
					clients: new Map(
						(list.ok ? list.data.clients : []).map((client) => [
							client.client_id,
							client,
						]),
					),
				},
			};
		},
	);
	const history = useLive<History>(
		`measurements:history:${range}`,
		async (signal): Promise<ApiResult<History>> => {
			const { hourMs, clientRangeHours } = MEASUREMENT_HISTORY_LIMITS;
			const now = Date.now();
			/** Read the last `hours` hours, with or without the counts of each client. */
			const read = (hours: number, clients: boolean) =>
				api.read(
					historyPath(hours, now, hourMs, clients),
					MeasurementHistoryResponseSchema,
					signal,
				);
			const hours = RANGE_HOURS[range];
			const withClients = hours <= clientRangeHours;
			const main = await read(hours, withClients);
			if (!main.ok) return main;
			if (withClients)
				return { ok: true, data: { main: main.data, clients: main } };
			// A failure of this read stays with the chart of the clients.
			const clients = await read(clientRangeHours, true);
			return { ok: true, data: { main: main.data, clients } };
		},
		true,
	);
	const stale = live.state.data?.view.requests.stale;
	return (
		<>
			<Heading
				title={translator.t("measure.title")}
				lead={translator.t("measure.lead")}
				live={live}
			>
				{stale === undefined ? null : (
					<Chip tone={stale ? "warning" : "success"}>
						{translator.t(stale ? "measure.stale" : "measure.fresh")}
					</Chip>
				)}
			</Heading>
			<Loaded live={live}>
				{(day) => (
					<Measurements
						day={day}
						range={range}
						route={place}
						history={history}
					/>
				)}
			</Loaded>
		</>
	);
}
