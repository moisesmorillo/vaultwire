/**
 * Overview screen: what needs the attention of the owner, the devices with their state and
 * last-seen time, the requests of the day and the clients by kind. It shows only values that
 * the server has. A device indicator shows a state, never a progress value.
 * @packageDocumentation
 */
import type { ApiResult } from "@console/api";
import { useConsole } from "@console/context";
import { formatCount, formatUtcDateTime } from "@console/format";
import { useLive } from "@console/hooks";
import { type PluralKey, useTranslator } from "@console/i18n";
import { SYNC_VIEWS, type SyncView } from "@console/preferences";
import type { Route } from "@console/router";
import { clientName } from "@console/screens/clients";
import {
	Facts,
	Heading,
	Icon,
	Link,
	Loaded,
	Section,
	Segmented,
} from "@console/ui";
import type {
	ListClientsResult,
	MeasurementResponse,
	OwnerApiMemory,
} from "@vaultwire/protocol";
import type { IconName } from "@vaultwire/ui";
import type { JSX } from "preact";

/** Data of the overview. */
interface OverviewData {
	/** First page of registered clients. */
	clients: ListClientsResult;
	/** Measurements of the current UTC day. */
	measurements: MeasurementResponse;
	/** Memory state. `null` when the deployment has no agent memory. */
	memory: OwnerApiMemory | null;
}

/** One registered client of the API. */
type OwnerClient = ListClientsResult["clients"][number];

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

/** List what needs attention, from counts that the server gave. An empty list is a good state. */
function attentionOf(data: OverviewData): Attention[] {
	const cleanup = data.clients.clients.reduce(
		(sum, client) => sum + client.cleanup_pending_count,
		0,
	);
	const staged = Object.values(data.memory?.imports ?? {}).reduce(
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
			text: "overview.attention.issues",
			count: data.memory?.issues.issues.length ?? 0,
			route: { screen: "memory" },
		},
		{
			text: "overview.attention.conflicts",
			count: data.memory?.conflicts.length ?? 0,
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

/** The overview screen. */
export function OverviewScreen(): JSX.Element {
	const { api, session, preferences, setPreferences } = useConsole();
	const translator = useTranslator();
	const memory = session?.memory_enabled === true;
	const live = useLive<OverviewData>(
		`overview:${memory}`,
		async (): Promise<ApiResult<OverviewData>> => {
			const [clients, measurements, state] = await Promise.all([
				api.read<ListClientsResult>("/clients"),
				api.read<MeasurementResponse>("/measurements"),
				memory ? api.read<OwnerApiMemory>("/memory") : null,
			]);
			if (!clients.ok) return clients;
			if (!measurements.ok) return measurements;
			if (state && !state.ok) return state;
			return {
				ok: true,
				data: {
					clients: clients.data,
					measurements: measurements.data,
					memory: state?.data ?? null,
				},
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
					const all = data.clients.clients;
					const devices = all.filter((client) => client.kind === "device");
					const requests = data.measurements.requests;
					const kindCount = (kind: OwnerClient["kind"]) =>
						formatCount(all.filter((client) => client.kind === kind).length);
					const listed = translator.t("clients.total.note");
					return (
						<>
							<Section title={translator.t("overview.attention")}>
								{attention.length === 0 ? (
									<p class="vw-empty">
										{translator.t("overview.attention.none")}
									</p>
								) : (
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
								)}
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
								{devices.length === 0 ? (
									<p class="vw-empty">
										{translator.t("overview.devices.empty")}
									</p>
								) : (
									<Devices devices={devices} view={preferences.view} />
								)}
								{data.clients.next_cursor ? (
									<p class="vw-note">{translator.t("overview.devices.more")}</p>
								) : null}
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
								<Facts
									label={translator.t("overview.requests")}
									facts={[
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
										status: requests.status,
										freshness: translator.t(
											requests.stale
												? "measure.freshness.stale"
												: "measure.freshness.fresh",
										),
									})}
								</p>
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
								<Facts
									label={translator.t("overview.clients")}
									facts={(["device", "agent", "app"] as const).map((kind) => ({
										label: translator.t(`kind.${kind}`),
										value: kindCount(kind),
									}))}
								/>
								<p class="vw-note">{listed}</p>
							</Section>
						</>
					);
				}}
			</Loaded>
		</>
	);
}
