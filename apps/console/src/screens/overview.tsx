/**
 * Overview screen: what needs the attention of the owner, the devices with their state and
 * last-seen time, the requests of the day and the clients by kind. It shows only values that
 * the server has. A device indicator shows a state, never a progress value.
 * @packageDocumentation
 */
import type { ApiFailure, ApiResult } from "@console/api";
import { useConsole } from "@console/context";
import { formatCount, formatUtcDateTime } from "@console/format";
import { useLive } from "@console/hooks";
import { type PluralKey, useTranslator } from "@console/i18n";
import { SYNC_VIEWS, type SyncView } from "@console/preferences";
import type { Route } from "@console/router";
import {
	activityPagePath,
	operationText,
	originText,
	PathMark,
	PathName,
} from "@console/screens/activity";
import { clientName } from "@console/screens/clients";
import type { TextKey } from "@console/texts";
import {
	failureText,
	Heading,
	Icon,
	Link,
	Loaded,
	Metrics,
	Section,
	Segmented,
	Skeleton,
} from "@console/ui";
import {
	type ListClientsResult,
	ListClientsResultSchema,
	type MeasurementResponse,
	MeasurementResponseSchema,
	type OwnerActivityPage,
	OwnerActivityPageSchema,
	type OwnerApiExports,
	OwnerApiExportsSchema,
	type OwnerApiMemory,
	OwnerApiMemorySchema,
} from "@vaultwire/protocol";
import type { IconName } from "@vaultwire/ui";
import type { ComponentChildren, JSX } from "preact";

/**
 * Data of the overview. Each part is the result of its own read, so one failed read hides only
 * its part of the screen.
 */
interface OverviewData {
	/** First page of registered clients. */
	clients: ApiResult<ListClientsResult>;
	/** Measurements of the current UTC day. */
	measurements: ApiResult<MeasurementResponse>;
	/** Completed and failed exports. */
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

/** Icon of each device view in the view control. */
export const VIEW_ICONS: Readonly<Record<SyncView, IconName>> = {
	bars: "bars",
	compact: "rings",
	large: "ring",
};

/** One thing that needs the attention of the owner. */
interface Attention {
	/** Base key of the counted sentence. */
	text: PluralKey;
	/** Count of the sentence. */
	count: number;
	/** Where the owner handles it. */
	route: Route;
}

/** Give the data of a part, or `null` when its read failed or did not run. */
function dataOf<T>(part: ApiResult<T> | "off" | "unknown"): T | null {
	return typeof part === "object" && part.ok ? part.data : null;
}

/** List what needs attention, from counts that the server gave. */
function attentionOf(data: OverviewData): Attention[] {
	const clients = dataOf(data.clients);
	const memory = dataOf(data.memory);
	const cleanup = (clients?.clients ?? []).reduce(
		(sum, client) => sum + client.cleanup_pending_count,
		0,
	);
	const staged = Object.values(memory?.imports ?? {}).reduce(
		(sum, count) => sum + count,
		0,
	);
	const items: Attention[] = [
		{
			text: "overview.attention.cleanup",
			count: cleanup,
			route: { screen: "clients" },
		},
		{
			text: "overview.attention.exports",
			count: dataOf(data.exports)?.failed.length ?? 0,
			route: { screen: "backups" },
		},
		{
			text: "overview.attention.issues",
			count: memory?.issues.issues.length ?? 0,
			route: { screen: "memory" },
		},
		{
			text: "overview.attention.conflicts",
			count: memory?.conflicts.length ?? 0,
			route: { screen: "memory" },
		},
		{
			text: "overview.attention.imports",
			count: staged,
			route: { screen: "memory" },
		},
	];
	return items.filter((item) => item.count > 0);
}

/**
 * Name each source that the attention list did not read. With one or more, an empty list does
 * not mean that nothing needs attention.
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

/** Show one part of the overview, or say why its read gave no data. */
function Part<T>(props: {
	part: ApiResult<T>;
	children(data: T): ComponentChildren;
}): JSX.Element {
	const translator = useTranslator();
	if (props.part.ok) return <>{props.children(props.part.data)}</>;
	return (
		<p class="vw-notice vw-notice--warning" role="status">
			{translator.t("overview.part.failed")}{" "}
			{failureText(translator, props.part.failure)}
		</p>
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
								{`${operationText(translator, entry)} · ${originText(translator, entry)} · ${formatUtcDateTime(translator, entry.at)}`}
							</small>
						</li>
					))}
				</ul>
			)}
		</>
	);
}

/** The device indicators in one view. Each device links to its client details. */
export function Devices(props: {
	devices: readonly OwnerClient[];
	view: SyncView;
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
				const seen =
					device.last_seen_at === null
						? translator.t("overview.devices.neverSeen")
						: translator.t("overview.devices.lastSeen", {
								time: formatUtcDateTime(translator, device.last_seen_at),
							});
				const name = <b>{clientName(device)}</b>;
				const facts = (
					<small>
						{state} · {seen}
					</small>
				);
				return (
					<Link
						key={device.client_id}
						route={{ screen: "clients", clientId: device.client_id }}
						class="vw-btn vw-device"
					>
						{props.view === "bars" ? (
							<>
								<Icon name="laptop" />
								{name}
								<span class={`vw-track${active ? " is-active" : ""}`} />
								{facts}
							</>
						) : (
							<>
								<span class={`vw-dial${active ? " is-live" : ""}`}>
									<Icon name="laptop" />
								</span>
								<span class="vw-caption">
									{name}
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

/** Failure of the first read that failed. `null` when one read or more gave data. */
function totalFailure(parts: readonly ApiResult<unknown>[]): ApiFailure | null {
	if (parts.some((part) => part.ok)) return null;
	const first = parts.find((part) => !part.ok);
	return first && !first.ok ? first.failure : null;
}

/** The overview screen. */
export function OverviewScreen(): JSX.Element {
	const { api, session, preferences, setPreferences } = useConsole();
	const translator = useTranslator();
	const memory =
		session === null ? "unknown" : session.memory_enabled ? "on" : "off";
	const live = useLive<OverviewData>(
		`overview:${memory}`,
		async (signal): Promise<ApiResult<OverviewData>> => {
			const [clients, measurements, exports, read] = await Promise.all([
				api.read("/clients", ListClientsResultSchema, signal),
				api.read("/measurements", MeasurementResponseSchema, signal),
				api.read("/exports", OwnerApiExportsSchema, signal),
				memory === "on"
					? api.read("/memory", OwnerApiMemorySchema, signal)
					: null,
			]);
			const state: OverviewData["memory"] =
				read ?? (memory === "off" ? "off" : "unknown");
			const parts = [clients, measurements, exports];
			// An ended session, a version difference and a complete outage are states of the
			// complete screen. Only a page reload recovers the first two.
			const ended = [...parts, ...(read ? [read] : [])].find(
				(part) =>
					!part.ok &&
					(part.failure.kind === "session" || part.failure.kind === "mismatch"),
			);
			if (ended && !ended.ok) return ended;
			const failure = totalFailure(parts);
			if (failure) return { ok: false, failure };
			return {
				ok: true,
				data: { clients, measurements, exports, memory: state },
			};
		},
	);
	const unknown = translator.t("common.unknown");
	return (
		<>
			<Heading title={translator.t("overview.title")} live={live} />
			<Loaded live={live}>
				{(data) => {
					const attention = attentionOf(data);
					const unread = unreadOf(data);
					const listed = translator.t("overview.clients.note");
					return (
						<>
							<Section title={translator.t("overview.attention")}>
								{attention.length > 0 ? (
									<ul class="vw-attention">
										{attention.map((item) => (
											<li key={item.text}>
												<Icon name="alert" />
												<span class="vw-wrap">
													{translator.plural(item.text, item.count)}
												</span>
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
									<div class="vw-notice vw-notice--warning" role="status">
										<p>
											{translator.t(
												attention.length > 0
													? "overview.unread.more"
													: "overview.unread.none",
											)}
										</p>
										<ul class="vw-list vw-list--marks">
											{unread.map((key) => (
												<li key={key}>{translator.t(key)}</li>
											))}
										</ul>
										{unread.includes("overview.unread.clientPages") ? (
											<Link
												route={{ screen: "clients" }}
												class="vw-btn vw-btn--outline"
											>
												{translator.t("overview.clients.manage")}
											</Link>
										) : null}
									</div>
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
							<Section
								title={translator.t("overview.devices")}
								tools={
									<Segmented
										compact
										label={translator.t("overview.devices.view")}
										value={preferences.view}
										onChange={(view) =>
											setPreferences({ ...preferences, view })
										}
										choices={SYNC_VIEWS.map((view) => ({
											value: view,
											label: translator.t(`view.${view}`),
											icon: VIEW_ICONS[view],
										}))}
									/>
								}
							>
								<Part part={data.clients}>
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
														)}
													</p>
												) : (
													<Devices devices={devices} view={preferences.view} />
												)}
												{more ? (
													<p class="vw-note">
														{translator.t("overview.devices.more")}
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
								<Part part={data.measurements}>
									{({ requests }) => (
										<>
											<Metrics
												label={translator.t("overview.requests")}
												metrics={[
													{
														label: translator.t("measure.rest"),
														value:
															requests.rest_count === null
																? unknown
																: formatCount(requests.rest_count),
													},
													{
														label: translator.t("measure.mcp"),
														value:
															requests.mcp_count === null
																? unknown
																: formatCount(requests.mcp_count),
													},
												]}
											/>
											<p class="vw-note">
												{translator.t("measure.lowerBound", {
													status: translator.t(
														`measure.status.${requests.status}`,
													),
													freshness: translator.t(
														requests.stale
															? "measure.freshness.stale"
															: "measure.freshness.fresh",
													),
												})}
											</p>
										</>
									)}
								</Part>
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
								<Part part={data.clients}>
									{(clients) => (
										<>
											<Metrics
												label={translator.t("overview.clients")}
												metrics={(["device", "agent", "app"] as const).map(
													(kind) => ({
														label: translator.t(`kind.${kind}`),
														value: formatCount(
															clients.clients.filter(
																(client) => client.kind === kind,
															).length,
														),
													}),
												)}
											/>
											<p class="vw-note">{listed}</p>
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
