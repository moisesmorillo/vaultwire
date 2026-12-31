/**
 * Measurements screen: the numbers of the current UTC day, the charts of the hourly history for
 * a range that the owner selects, the storage sizes, the clients of today and, folded at the
 * end, the diagnostics of the responding server instance. Each number that needs an explanation
 * has a help button beside it.
 * @packageDocumentation
 */
import type { ApiResult } from "@console/api";
import { BarList, type BarRow } from "@console/charts/bars";
import { Help } from "@console/charts/help";
import {
	binSlots,
	clientTotals,
	HISTORY_RANGES,
	type HistoryRange,
	historyWindow,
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
	DEVICE_TIME_ZONE,
	formatBytes,
	formatCount,
	formatDuration,
	formatHour,
	formatUtcDateTime,
	formatWhole,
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
	Section,
	Segmented,
	Skeleton,
	TableArea,
} from "@console/ui";
import {
	MEASUREMENT_HISTORY_LIMITS,
	type MeasurementHistoryResponse,
	MeasurementHistoryResponseSchema,
	type MeasurementResponse,
	MeasurementResponseSchema,
} from "@vaultwire/protocol";
import { type ComponentChildren, Fragment, type JSX } from "preact";

/** Isolate observation of a measurement response. */
type Isolate = NonNullable<MeasurementResponse["worker_isolate"]>;

/** A storage observation of a measurement response. */
type StorageValue = MeasurementResponse["storage"]["database_bytes"];

/**
 * The history of one range. `main` has each hour of the range. `clients` has the hours with the
 * counts of each client: it is `main` when the range is short enough for client counts, else a
 * second answer for the last hours that the server gives client counts for.
 */
interface History {
	readonly main: MeasurementHistoryResponse;
	readonly clients: MeasurementHistoryResponse;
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
 * The numbers of the current UTC day: requests, feed answer time and read slots. It is a
 * description list. Each term has a help button in place of a note about the kind of number.
 */
function Today({ view }: { view: MeasurementResponse }): JSX.Element {
	const translator = useTranslator();
	const unknown = translator.t("common.unknown");
	/** Show a count, or unknown for a count that the server does not have. */
	const count = (value: number | null) =>
		value === null ? unknown : formatCount(value);
	const isolate = view.worker_isolate;
	const requestsHelp = translator.t("measure.requests.help");
	const facts: TodayFact[] = [
		{
			label: translator.t("measure.rest"),
			help: requestsHelp,
			value: count(view.requests.rest_count),
		},
		{
			label: translator.t("measure.mcp"),
			help: requestsHelp,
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
						held: formatCount(isolate.active_slots),
						limit: formatCount(isolate.limit),
					})
				: unknown,
			extra: <Slots isolate={isolate} />,
		},
	];
	return (
		<dl class="vw-stats" aria-label={translator.t("measure.today")}>
			{facts.map((fact) => (
				<div class="vw-stat" key={fact.label}>
					<dt class="vw-help-row">
						<span>{fact.label}</span>
						<Help subject={fact.label} text={fact.help} />
					</dt>
					<dd>
						{fact.value}
						{fact.extra ? <small>{fact.extra}</small> : null}
					</dd>
				</div>
			))}
		</dl>
	);
}

/**
 * Requests by client over the hours that have client counts, as horizontal stacked bars. The
 * clients are in the order of their totals. The clients that the server did not name are one
 * last row, whatever their total.
 */
function ClientsChart(props: {
	history: MeasurementHistoryResponse;
	/** True when the selected range is longer than the range of this chart. */
	shorter: boolean;
}): JSX.Element {
	const translator = useTranslator();
	const { history } = props;
	const totals = clientTotals(history.hours);
	const title = translator.t("measure.chart.clients");
	/** Make the row of one client or of the group of the other clients. */
	const row = (
		key: string,
		name: string,
		code: boolean,
		counts: { rest: number; mcp: number },
	): BarRow => ({
		key,
		name,
		code,
		detail: translator.t("measure.clients.split", {
			rest: formatWhole(translator, counts.rest),
			mcp: formatWhole(translator, counts.mcp),
		}),
		parts: [{ value: counts.rest }, { value: counts.mcp, second: true }],
		value: formatWhole(translator, counts.rest + counts.mcp),
	});
	const rows = totals.clients.map((client) =>
		row(`client:${client.id}`, client.id, true, client),
	);
	if (totals.other)
		rows.push(
			row(
				"other",
				translator.t("measure.clients.unnamed"),
				false,
				totals.other,
			),
		);
	const largest = Math.max(
		0,
		...totals.clients.map((client) => client.rest + client.mcp),
		totals.other ? totals.other.rest + totals.other.mcp : 0,
	);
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
				<p class="vw-empty">{translator.t("measure.chart.clients.empty")}</p>
			) : (
				<BarList label={title} rows={rows} max={largest} />
			)}
		</div>
	);
}

/** Tell if a history answer covers the count of hours of a range. */
function covers(history: History, range: HistoryRange): boolean {
	const { from, to, hour_ms } = history.main;
	return (to - from) / hour_ms === RANGE_HOURS[range];
}

/**
 * The charts of one range, or the reason why they do not show: a first load, a failed load, or
 * a range without data. While a new range loads, the charts of the range before stay, marked as
 * busy, so the page does not jump. They do not stay when the new range fails: old charts under
 * a new range name would be wrong.
 */
function HistoryCharts(props: {
	live: Live<History>;
	range: HistoryRange;
}): JSX.Element {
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
	// While a new range loads, the charts of the range before keep the bins of that range.
	const shown =
		HISTORY_RANGES.find((range) => covers(data, range)) ?? props.range;
	const size = RANGE_BIN_HOURS[shown];
	// A bin starts at a multiple of its size on the clock of the hour labels.
	const bins = binSlots(
		hourSlots(data.main),
		size,
		(start) => formatHour(translator, start, DEVICE_TIME_ZONE).hour,
		data.main.latency_bucket_upper_bounds_ms,
		data.main.hour_ms,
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
	return (
		<>
			{notice}
			<p class="vw-note">{translator.t("measure.history.zone")}</p>
			<div class="vw-charts" aria-busy={!current}>
				<RequestsChart bins={bins} size={size} />
				<LatencyChart
					bins={bins}
					size={size}
					bound={data.main.latency_bucket_upper_bounds_ms.at(-1) ?? 0}
				/>
				<ClientsChart
					history={data.clients}
					shorter={data.clients !== data.main}
				/>
			</div>
		</>
	);
}

/**
 * The storage sizes as horizontal bars on one scale. The answer of the server has no limit for
 * these sizes, so a bar shows a size beside the other size and never a part of a capacity. One
 * known size alone has nothing to compare with, so then no bar shows.
 */
function Storage({ view }: { view: MeasurementResponse }): JSX.Element {
	const translator = useTranslator();
	const sizes: readonly (readonly ["database" | "blobs", StorageValue])[] = [
		["database", view.storage.database_bytes],
		["blobs", view.storage.referenced_blob_bytes],
	];
	const known = sizes.flatMap(([, size]) =>
		size.status === "observed" ? [size.value] : [],
	);
	return (
		<BarList
			label={translator.t("measure.storage")}
			class="vw-bars--storage"
			max={known.length === sizes.length ? Math.max(...known) : null}
			rows={sizes.map(([name, size]) => {
				const label = translator.t(`measure.${name}`);
				return {
					key: name,
					name: label,
					after: (
						<Help subject={label} text={translator.t(`measure.${name}.help`)} />
					),
					...(size.status === "observed"
						? { parts: [{ value: size.value }] }
						: {}),
					value: observation(translator, size),
				};
			})}
		/>
	);
}

/** The clients of the current UTC day with their counts and the time between feed requests. */
function ClientsToday({ view }: { view: MeasurementResponse }): JSX.Element {
	const translator = useTranslator();
	if (view.requests.clients.length === 0)
		return <p class="vw-empty">{translator.t("measure.clients.empty")}</p>;
	return (
		<TableArea label={translator.t("measure.clients")}>
			<table class="vw-table vw-table--stack">
				<thead>
					<tr>
						<th scope="col">{translator.t("measure.column.client")}</th>
						<th scope="col" class="vw-num">
							REST
						</th>
						<th scope="col" class="vw-num">
							MCP
						</th>
						<th scope="col" class="vw-num">
							{translator.t("measure.column.total")}
						</th>
						<th scope="col">{translator.t("measure.column.lastFeed")}</th>
						<th scope="col">{translator.t("measure.column.interval")}</th>
					</tr>
				</thead>
				<tbody>
					{view.requests.clients.map((client) => (
						<tr key={client.client_id}>
							<th scope="row" class="vw-cell-head vw-mono">
								{client.client_id}
							</th>
							<td class="vw-num" data-label="REST">
								{formatCount(client.requests_rest)}
							</td>
							<td class="vw-num" data-label="MCP">
								{formatCount(client.requests_mcp)}
							</td>
							<td
								class="vw-num"
								data-label={translator.t("measure.column.total")}
							>
								{formatCount(client.requests_rest + client.requests_mcp)}
							</td>
							<td data-label={translator.t("measure.column.lastFeed")}>
								{formatUtcDateTime(translator, client.last_feed_request_at)}
							</td>
							<td data-label={translator.t("measure.column.interval")}>
								{client.poll_cadence_incomplete
									? translator.t("measure.interval.outOfOrder")
									: client.minimum_poll_interval_ms === null &&
											client.maximum_poll_interval_ms === null
										? translator.t("measure.interval.unknown")
										: translator.t("measure.interval", {
												min:
													client.minimum_poll_interval_ms ??
													translator.t("measure.interval.unknown"),
												max:
													client.maximum_poll_interval_ms ??
													translator.t("measure.interval.unknown"),
											})}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</TableArea>
	);
}

/** One fact of the diagnostics. */
interface DiagnosticFact {
	readonly label: string;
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
		return [{ label: translator.t("measure.diag.isolate"), value: unknown }];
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
			value: isolate.isolate_id,
			code: true,
			note: translator.t("measure.diag.isolate.note"),
		},
		{
			label: translator.t("measure.diag.slots"),
			value: translator.t("measure.diag.slots.value", {
				active: isolate.active_slots,
				available: isolate.available_slots,
				limit: isolate.limit,
			}),
		},
		{
			label: translator.t("measure.diag.deadline"),
			value: formatDuration(translator, isolate.deadline_ms),
		},
		{
			label: translator.t("measure.diag.expired"),
			value: formatWhole(translator, isolate.expired_count),
		},
		{
			label: translator.t("measure.diag.leases"),
			value:
				rest === undefined || mcp === undefined
					? unknown
					: translator.t("measure.diag.leases.value", { rest, mcp }),
		},
		{
			label: translator.t("measure.diag.oldest"),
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
			value: formatWhole(translator, reclaimed),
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
			from: formatUtcDateTime(translator, from),
			to: formatUtcDateTime(translator, to),
		});
	const latency = view.feed_latency;
	const facts: DiagnosticFact[] = [
		{
			label: translator.t("measure.diag.window"),
			value: span(
				view.day_start,
				view.day_end === null ? null : view.day_end - 60_000,
			),
		},
		{
			label: translator.t("measure.diag.observed"),
			value: span(view.observed_from, view.observed_through),
		},
		{
			label: translator.t("measure.diag.coverage"),
			value: translator.t(`measure.coverage.${view.coverage}`),
		},
		{
			label: translator.t("measure.diag.requests"),
			value: stateOf(translator, view.requests),
		},
		{
			label: translator.t("measure.diag.latency"),
			value: stateOf(translator, latency),
		},
		{
			label: translator.t("measure.diag.samples"),
			value: translator.t("measure.samples.value", {
				count: formatCount(latency.sample_count),
				total: formatCount(latency.total_sample_count),
			}),
			note: translator.t(
				latency.total_sample_count > latency.sample_count
					? "measure.samples.capped"
					: "measure.samples.open",
			),
		},
		{
			label: translator.t("measure.diag.sampleSpan"),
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
						<dt>{fact.label}</dt>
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

/** Properties of the body of the screen. */
interface MeasurementsProps {
	view: MeasurementResponse;
	range: HistoryRange;
	history: Live<History>;
}

/** The body of the screen for one measurement response. */
function Measurements(props: MeasurementsProps): JSX.Element {
	const translator = useTranslator();
	const { navigate } = useConsole();
	const { view, range } = props;
	return (
		<>
			<Today view={view} />
			<Section
				title={translator.t("measure.history")}
				tools={
					<Segmented
						label={translator.t("measure.range")}
						choices={HISTORY_RANGES.map((value) => ({
							value,
							label: translator.t(`measure.range.${value}`),
						}))}
						value={range}
						onChange={(next) =>
							navigate(
								next === HISTORY_RANGES[0]
									? { screen: "measurements" }
									: { screen: "measurements", range: next },
								{ replace: true },
							)
						}
					/>
				}
			>
				<HistoryCharts live={props.history} range={range} />
			</Section>
			<Section
				title={translator.t("measure.storage")}
				note={translator.t("measure.storage.note")}
			>
				<Storage view={view} />
			</Section>
			<Section
				title={translator.t("measure.clients")}
				tools={
					<Link route={{ screen: "clients" }} class="vw-btn vw-btn--link">
						{translator.t("measure.clients.link")}
					</Link>
				}
			>
				<ClientsToday view={view} />
			</Section>
			<Diagnostics view={view} />
		</>
	);
}

/**
 * The measurements screen. It has two reads with their own pollers: the numbers of today, and
 * the history of the range in the URL. A new range starts a new history read and stops the old
 * one, so a late answer of a range that the owner left never shows. The client counts come with
 * the history when the range is short enough, else from a second read of the last hours that
 * the server gives client counts for.
 */
export function MeasurementsScreen(): JSX.Element {
	const { api, route } = useConsole();
	const translator = useTranslator();
	const range =
		(route.screen === "measurements" ? route.range : undefined) ??
		HISTORY_RANGES[0];
	const live = useLive("measurements", (signal) =>
		api.read("/measurements", MeasurementResponseSchema, signal),
	);
	const history = useLive<History>(
		`measurements:history:${range}`,
		async (signal): Promise<ApiResult<History>> => {
			const { hourMs, clientRangeHours } = MEASUREMENT_HISTORY_LIMITS;
			const now = Date.now();
			/** Read the last `hours` hours, with or without the counts of each client. */
			const read = (hours: number, clients: boolean) => {
				const { from, to } = historyWindow(hours, now, hourMs);
				return api.read(
					`/measurements/history?from=${from}&to=${to}&clients=${clients ? 1 : 0}`,
					MeasurementHistoryResponseSchema,
					signal,
				);
			};
			const hours = RANGE_HOURS[range];
			const withClients = hours <= clientRangeHours;
			const main = await read(hours, withClients);
			if (!main.ok) return main;
			if (withClients)
				return { ok: true, data: { main: main.data, clients: main.data } };
			const clients = await read(clientRangeHours, true);
			if (!clients.ok) return clients;
			return { ok: true, data: { main: main.data, clients: clients.data } };
		},
		true,
	);
	const stale = live.state.data?.requests.stale;
	return (
		<>
			<Heading title={translator.t("measure.title")} live={live}>
				{stale === undefined ? null : (
					<Chip tone={stale ? "warning" : "success"}>
						{translator.t(stale ? "measure.stale" : "measure.fresh")}
					</Chip>
				)}
			</Heading>
			<Loaded live={live}>
				{(view) => <Measurements view={view} range={range} history={history} />}
			</Loaded>
		</>
	);
}
