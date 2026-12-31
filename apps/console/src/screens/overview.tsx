/**
 * Overview screen: what needs the attention of the owner, the newest vault changes, the devices
 * with their state and last-seen time, the requests of the last 24 hours as a chart, and the
 * clients by kind as one divided bar. It shows only values that the server has. A device
 * indicator shows a state, never a progress value.
 * @packageDocumentation
 */
import type { ApiResult } from "@console/api";
import {
	binSlots,
	historyPath,
	hourSlots,
	RANGE_HOURS,
} from "@console/charts/scale";
import { RequestsChart } from "@console/charts/time-chart";
import { useConsole } from "@console/context";
import {
	chartTimeZone,
	formatCount,
	formatDateTime,
	formatWhole,
} from "@console/format";
import { useLive } from "@console/hooks";
import { type PluralKey, type Translator, useTranslator } from "@console/i18n";
import type { SyncView } from "@console/preferences";
import type { Route } from "@console/router";
import {
	activityPagePath,
	operationText,
	originText,
	PathMark,
	PathName,
} from "@console/screens/activity";
import { backupAttention } from "@console/screens/backups";
import { clientName, shortIds } from "@console/screens/clients";
import type { TextKey } from "@console/texts";
import {
	Age,
	Button,
	failureText,
	Heading,
	Icon,
	Link,
	Loaded,
	Section,
	Skeleton,
} from "@console/ui";
import {
	type ListClientsResult,
	ListClientsResultSchema,
	MEASUREMENT_HISTORY_LIMITS,
	type MeasurementHistoryResponse,
	MeasurementHistoryResponseSchema,
	OWNER_DEFAULT_PAGE_SIZE,
	type OwnerActivityPage,
	OwnerActivityPageSchema,
	type OwnerApiExports,
	OwnerApiExportsAnswerSchema,
	type OwnerApiMemory,
	OwnerApiMemorySchema,
} from "@vaultwire/protocol";
import {
	type ClientForm,
	clientForm,
	clientIcon,
	formIcon,
	type IconName,
} from "@vaultwire/ui";
import type { ComponentChildren, JSX } from "preact";

/**
 * Data of the overview. Each part is the result of its own read, so one failed read hides only
 * its part of the screen. The newest changes and the request history are not here: each has a
 * poller of its own.
 */
interface OverviewData {
	/** First page of registered clients. */
	clients: ApiResult<ListClientsResult>;
	/** First page of export runs, with what the backups need from the owner. */
	exports: ApiResult<OwnerApiExports>;
	/**
	 * Memory state. `"off"` when the deployment has no agent memory. `"unknown"` when the session
	 * facts did not load, so the console does not know and did not ask.
	 */
	memory: ApiResult<OwnerApiMemory> | "off" | "unknown";
}

/** One registered client of the API. */
type OwnerClient = ListClientsResult["clients"][number];

/** Most vault changes that the overview shows. */
const LATEST_CHANGES = 5;

/** One thing that needs the attention of the owner. */
interface Attention {
	/** The sentence that says what needs attention. */
	text: string;
	/** Where the owner handles it. */
	route: Route;
}

/** Give the data of a part, or `null` when its read failed or did not run. */
function dataOf<T>(part: ApiResult<T> | "off" | "unknown"): T | null {
	return typeof part === "object" && part.ok ? part.data : null;
}

/**
 * List what needs attention, from counts and facts that the server gave. The backups need
 * attention when their last run failed or when no complete one is recent.
 */
function attentionOf(data: OverviewData, translator: Translator): Attention[] {
	const clients = dataOf(data.clients);
	const memory = dataOf(data.memory);
	const exports = dataOf(data.exports);
	const cleanup = (clients?.clients ?? []).reduce(
		(sum, client) => sum + client.cleanup_pending_count,
		0,
	);
	const staged = Object.values(memory?.imports ?? {}).reduce(
		(sum, count) => sum + count,
		0,
	);
	/** One counted sentence, or nothing for a count of zero. */
	const counted = (text: PluralKey, count: number, route: Route) =>
		count > 0 ? [{ text: translator.plural(text, count), route }] : [];
	return [
		...counted("overview.attention.cleanup", cleanup, { screen: "clients" }),
		...(exports ? backupAttention(translator, exports) : []).map((text) => ({
			text,
			route: { screen: "backups" } as const,
		})),
		...counted("overview.attention.issues", memory?.issues.issues.length ?? 0, {
			screen: "memory",
		}),
		...counted("overview.attention.conflicts", memory?.conflicts.length ?? 0, {
			screen: "memory",
		}),
		...counted("overview.attention.imports", staged, { screen: "memory" }),
	];
}

/**
 * Give the text key of each source that the attention list did not read. With one or more, an
 * empty list does not mean that nothing needs attention.
 */
function unreadOf(data: OverviewData): TextKey[] {
	const clients = dataOf(data.clients);
	const unread: TextKey[] = [];
	if (clients === null) unread.push("overview.unread.clients");
	else if (clients.next_cursor !== null)
		unread.push("overview.unread.clientPages");
	if (dataOf(data.exports) === null) unread.push("overview.unread.exports");
	if (data.memory !== "off" && dataOf(data.memory) === null)
		unread.push("overview.unread.memory");
	return unread;
}

/**
 * Show one part of the overview, or say why its read gave no data. The failure state has a
 * control that starts `retry`, the reads of the screen, again.
 */
function Part<T>(props: {
	part: ApiResult<T>;
	retry(): void;
	children(data: T): ComponentChildren;
}): JSX.Element {
	const translator = useTranslator();
	if (props.part.ok) return <>{props.children(props.part.data)}</>;
	return (
		<div class="vw-notice vw-notice--warning" role="status">
			<p>
				{translator.t("overview.part.failed")}{" "}
				{failureText(translator, props.part.failure)}
			</p>
			<Button class="vw-btn vw-btn--outline" onClick={props.retry}>
				{translator.t("common.retry")}
			</Button>
		</div>
	);
}

/**
 * The newest vault changes, each with a link to its detail. The block has its own poller, its own
 * time limit and its own failure state, apart from the reads of the screen. So a slow or failed
 * read of the changes holds no other part, and an answer that does not match the contract fails
 * this block only. The poller stops while the tab is hidden and when the screen leaves.
 */
function LatestChanges(): JSX.Element {
	const { api } = useConsole();
	const translator = useTranslator();
	const live = useLive<OwnerActivityPage>("overview:activity", (signal) =>
		api.read(
			activityPagePath({}, LATEST_CHANGES),
			OwnerActivityPageSchema,
			signal,
		),
	);
	const { data, failure } = live.state;
	const failed = failure ? (
		<p class="vw-notice vw-notice--warning" role="status">
			{translator.t("overview.part.failed")} {failureText(translator, failure)}
		</p>
	) : null;
	if (data === null) return failed ?? <Skeleton />;
	return (
		<>
			{failed}
			{data.entries.length === 0 ? (
				<p class="vw-empty">{translator.t("activity.empty")}</p>
			) : (
				<ul class="vw-changes" aria-label={translator.t("overview.activity")}>
					{data.entries.slice(0, LATEST_CHANGES).map((entry) => (
						<li key={entry.seq}>
							<Link
								route={{ screen: "activity", seq: entry.seq }}
								class="vw-row-link vw-path"
							>
								<PathName path={entry.path} />
							</Link>
							<PathMark path={entry.path} />
							<small>
								{`${operationText(translator, entry)} · ${originText(translator, entry)} · ${formatDateTime(translator, entry.at)}`}
							</small>
						</li>
					))}
				</ul>
			)}
		</>
	);
}

/**
 * The requests of the last 24 hours, by hour, as the chart of the Measurements screen: REST and
 * MCP stacked, with the same value readout, keyboard use and table for a screen reader. The
 * block has its own poller, so a failed history read shows in this block only. An hour without
 * data is a gap in the chart and has no part in the sums below it, so it never reads as zero.
 */
function LastRequests(): JSX.Element {
	const { api } = useConsole();
	const translator = useTranslator();
	const live = useLive<MeasurementHistoryResponse>(
		"overview:history",
		(signal) =>
			api.read(
				historyPath(
					RANGE_HOURS["24h"],
					Date.now(),
					MEASUREMENT_HISTORY_LIMITS.hourMs,
					false,
				),
				MeasurementHistoryResponseSchema,
				signal,
			),
	);
	const { data, failure } = live.state;
	const failed = failure ? (
		<p class="vw-notice vw-notice--warning" role="status">
			{translator.t("measure.history.failed")}{" "}
			{failureText(translator, failure)}
		</p>
	) : null;
	if (data === null) return failed ?? <Skeleton />;
	if (data.hours.length === 0)
		return (
			<>
				{failed}
				<p class="vw-empty">{translator.t("measure.history.empty")}</p>
			</>
		);
	// The time zone of the hours is the one of the Measurements screen: the time zone of the
	// Profile, or the one of the device for an owner who saved none.
	const { name: timeZone, saved } = chartTimeZone();
	const bins = binSlots(
		hourSlots(data),
		1,
		timeZone,
		data.latency_bucket_upper_bounds_ms,
		data.hour_ms,
	);
	const observed = bins.filter((bin) => bin.state === "observed");
	const newest = observed.at(-1);
	/** Add one count of the observed hours, and show the sum in full. */
	const sum = (count: (bin: (typeof bins)[number]) => number) =>
		formatWhole(
			translator,
			observed.reduce((total, bin) => total + count(bin), 0),
		);
	return (
		<>
			{failed}
			<RequestsChart bins={bins} size={1} timeZone={timeZone} />
			<p class="vw-note">
				{observed.length > 0
					? `${translator.t("overview.requests.sum", {
							rest: sum((bin) => bin.rest),
							mcp: sum((bin) => bin.mcp),
						})} `
					: null}
				{newest
					? `${translator.t("overview.requests.newest", {
							time: formatDateTime(translator, newest.start),
						})} `
					: null}
				{saved
					? translator.t("measure.history.zone.owner", { zone: timeZone })
					: translator.t("measure.history.zone")}
			</p>
		</>
	);
}

/** The client forms, in the order of the parts of the bar of {@link Kinds}. */
const FORMS: readonly ClientForm[] = [
	"laptop",
	"phone",
	"tablet",
	"device",
	"agent",
	"app",
	"unknown",
];

/**
 * The clients of one page by kind, as one divided bar with a legend. The kind of a client is
 * its form, from the one function that also selects its icon. Each part of the bar is as wide
 * as the count of its kind, and a kind without a client has no part. The legend has the icon,
 * the name and the count of each kind, in the order of the parts, so the tone of a part is not
 * the only sign of its kind. The bar is decoration for assistive technology.
 */
function Kinds({ clients }: { clients: readonly OwnerClient[] }): JSX.Element {
	const translator = useTranslator();
	const title = translator.t("overview.clients");
	const kinds = FORMS.map((form) => ({
		form,
		count: clients.filter((client) => clientForm(client) === form).length,
	})).filter((kind) => kind.count > 0);
	if (kinds.length === 0)
		return <p class="vw-empty">{translator.t("clients.empty")}</p>;
	/**
	 * Give the place of an edge of a part, in tenths of a percent of the bar: the share of the
	 * clients before the edge. The width of a part is the distance of its two edges, so the
	 * widths add to exactly 100 percent and a part ends where the next part starts.
	 */
	const edge = (before: number) => Math.round((before / clients.length) * 1000);
	let start = 0;
	return (
		<>
			<svg class="vw-kinds-bar" aria-hidden="true">
				{kinds.map((kind, index) => {
					const x = start;
					start += kind.count;
					return (
						<rect
							key={kind.form}
							class={`vw-kinds-part vw-kinds-part--${index}`}
							x={`${edge(x) / 10}%`}
							width={`${(edge(start) - edge(x)) / 10}%`}
							height="12"
							rx="2"
						/>
					);
				})}
			</svg>
			<ul class="vw-kinds" aria-label={title}>
				{kinds.map((kind, index) => (
					<li key={kind.form}>
						<svg class="vw-kinds-key" viewBox="0 0 12 12" aria-hidden="true">
							<rect
								class={`vw-kinds-part vw-kinds-part--${index}`}
								width="12"
								height="12"
								rx="2"
							/>
						</svg>
						<Icon name={formIcon(kind.form)} />
						<span>{translator.t(`form.${kind.form}`)}</span>
						<b>{formatCount(kind.count)}</b>
					</li>
				))}
			</ul>
		</>
	);
}

/**
 * The device indicators in one view. Each device links to its client details and has the icon
 * of its form. `short` has a short id for each client whose name another client of the page
 * also has, so two devices with one name differ. The id is outside the element of the name,
 * which shows two lines at most: a ring has the id on a line of its own, and a bar has it
 * before the state. No rule cuts the id, so a long name cannot hide it. The last-seen time is
 * an age, with the exact time in its title.
 */
export function Devices(props: {
	devices: readonly OwnerClient[];
	view: SyncView;
	short?: ReadonlyMap<string, string>;
}): JSX.Element {
	const translator = useTranslator();
	return (
		<div class={`vw-devices vw-devices--${props.view}`}>
			{props.devices.map((device) => {
				const active = device.active_grant_count > 0;
				const state = translator.t(
					device.grant_count === 0
						? "clients.state.none"
						: active
							? "common.active"
							: "common.revoked",
				);
				const short = props.short?.get(device.client_id);
				const bars = props.view === "bars";
				const name = <b>{clientName(device)}</b>;
				const id =
					short === undefined ? null : (
						<span class="vw-device-id">{short}</span>
					);
				const icon = <Icon name={clientIcon(device)} />;
				const facts = (
					<small>
						{bars && id ? <>{id} · </> : null}
						{state} ·{" "}
						<Age
							short
							at={device.last_seen_at}
							absent={translator.t("overview.devices.neverSeen")}
						/>
					</small>
				);
				return (
					<Link
						key={device.client_id}
						route={{ screen: "clients", clientId: device.client_id }}
						class="vw-btn vw-device"
					>
						{bars ? (
							<>
								{icon}
								{name}
								<span class={`vw-track${active ? " is-active" : ""}`} />
								{facts}
							</>
						) : (
							<>
								<span class={`vw-dial${active ? " is-live" : ""}`}>{icon}</span>
								<span class="vw-caption">
									{name}
									{id}
									{facts}
								</span>
							</>
						)}
					</Link>
				);
			})}
		</div>
	);
}

/** The overview screen. */
export function OverviewScreen(): JSX.Element {
	const { api, session, preferences } = useConsole();
	const translator = useTranslator();
	const memory =
		session === null ? "unknown" : session.memory_enabled ? "on" : "off";
	const live = useLive<OverviewData>(
		`overview:${memory}`,
		async (signal): Promise<ApiResult<OverviewData>> => {
			const [clients, exports, read] = await Promise.all([
				api.read("/clients", ListClientsResultSchema, signal),
				api.read(
					`/exports?limit=${OWNER_DEFAULT_PAGE_SIZE}`,
					OwnerApiExportsAnswerSchema,
					signal,
				),
				memory === "on"
					? api.read("/memory", OwnerApiMemorySchema, signal)
					: null,
			]);
			const state: OverviewData["memory"] =
				read ?? (memory === "off" ? "off" : "unknown");
			// An ended session, a version difference and no network are states of the complete
			// screen: no section can load then. Each other failure stays in its own section.
			const ended = [clients, exports, ...(read ? [read] : [])].find(
				(part) =>
					!part.ok &&
					["session", "mismatch", "offline"].includes(part.failure.kind),
			);
			if (ended && !ended.ok) return ended;
			return {
				ok: true,
				data: { clients, exports, memory: state },
			};
		},
	);
	return (
		<>
			<Heading title={translator.t("overview.title")} live={live} />
			<Loaded live={live}>
				{(data) => {
					const attention = attentionOf(data, translator);
					const unread = unreadOf(data);
					// Count of the clients that the console read, for the texts that name it.
					const count = dataOf(data.clients)?.clients.length ?? 0;
					return (
						<>
							<Section title={translator.t("overview.attention")}>
								{attention.length > 0 ? (
									<ul class="vw-attention">
										{attention.map((item) => (
											<li key={item.text}>
												<Icon name="alert" />
												<span class="vw-wrap">{item.text}</span>
												<Link
													route={item.route}
													class="vw-btn vw-btn--outline vw-push"
												>
													{translator.t("overview.attention.review")}
												</Link>
											</li>
										))}
									</ul>
								) : unread.length === 0 ? (
									<p class="vw-empty">
										{translator.t("overview.attention.none")}
									</p>
								) : null}
								{unread.length > 0 ? (
									<>
										<p class="vw-notice vw-notice--warning" role="status">
											{translator.t(
												attention.length > 0
													? "overview.unread.more"
													: "overview.unread.none",
												{
													list: new Intl.ListFormat(translator.locale).format(
														unread.map((key) => translator.t(key, { count })),
													),
												},
											)}
										</p>
										{unread.includes("overview.unread.clientPages") ? (
											<Link
												route={{ screen: "clients" }}
												class="vw-btn vw-btn--outline"
											>
												{translator.t("overview.clients.manage")}
											</Link>
										) : null}
									</>
								) : null}
							</Section>
							<Section
								title={translator.t("overview.activity")}
								tools={
									<Link
										route={{ screen: "activity" }}
										class="vw-btn vw-btn--link"
									>
										{translator.t("overview.activity.all")}
									</Link>
								}
							>
								<LatestChanges />
							</Section>
							<Section title={translator.t("overview.devices")}>
								<Part part={data.clients} retry={() => void live.refresh()}>
									{(clients) => {
										const devices = clients.clients.filter(
											(client) => client.kind === "device",
										);
										const more = clients.next_cursor !== null;
										return (
											<>
												{devices.length === 0 ? (
													<p class="vw-empty">
														{translator.t(
															more
																? "overview.devices.emptyPage"
																: "overview.devices.empty",
															{ count },
														)}
													</p>
												) : (
													<Devices
														devices={devices}
														view={preferences.view}
														short={shortIds(clients.clients)}
													/>
												)}
												{more && devices.length > 0 ? (
													<p class="vw-note">
														{translator.t("overview.devices.more", { count })}
													</p>
												) : null}
											</>
										);
									}}
								</Part>
							</Section>
							<Section
								title={translator.t("overview.requests")}
								tools={
									<Link
										route={{ screen: "measurements" }}
										class="vw-btn vw-btn--link"
									>
										{translator.t("overview.requests.more")}
									</Link>
								}
							>
								<LastRequests />
							</Section>
							<Section
								title={translator.t("overview.clients")}
								tools={
									<Link
										route={{ screen: "clients" }}
										class="vw-btn vw-btn--link"
									>
										{translator.t("overview.clients.manage")}
									</Link>
								}
							>
								<Part part={data.clients} retry={() => void live.refresh()}>
									{(clients) => (
										<>
											<Kinds clients={clients.clients} />
											{clients.next_cursor === null ? null : (
												<p class="vw-note">
													{translator.t("overview.clients.note", {
														count: clients.clients.length,
													})}
												</p>
											)}
										</>
									)}
								</Part>
							</Section>
						</>
					);
				}}
			</Loaded>
		</>
	);
}
