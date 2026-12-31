/**
 * Measurements screen: the request, latency, storage and isolate observations of the current
 * UTC day, with the limits of each number.
 * @packageDocumentation
 */
import { useConsole } from "@console/context";
import {
	formatBytes,
	formatCount,
	formatDuration,
	formatUtcDateTime,
	formatUtcTime,
} from "@console/format";
import { useLive } from "@console/hooks";
import { type Translator, useTranslator } from "@console/i18n";
import {
	Chip,
	Facts,
	Heading,
	Link,
	Loaded,
	Section,
	TableArea,
} from "@console/ui";
import {
	type MeasurementResponse,
	MeasurementResponseSchema,
} from "@vaultwire/protocol";
import type { JSX } from "preact";

/** Isolate observation of a measurement response. */
type Isolate = NonNullable<MeasurementResponse["worker_isolate"]>;

/** Show a storage observation, or why the server does not know it. */
function observation(
	translator: Translator,
	value: MeasurementResponse["storage"]["database_bytes"],
): string {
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
): { status: string; freshness: string } {
	return {
		status: translator.t(`measure.status.${observed.status}`),
		freshness: translator.t(
			observed.stale ? "measure.freshness.stale" : "measure.freshness.fresh",
		),
	};
}

/** Sentence about the leases that the physical read pool holds. */
function holdsText(translator: Translator, isolate: Isolate | undefined) {
	if (
		isolate?.held_rest_slots === undefined ||
		isolate.held_mcp_slots === undefined
	)
		return translator.t("measure.about.holds.unknown");
	const oldest = isolate.oldest_rest_lease
		? translator.t("measure.about.holds.oldest", {
				route: isolate.oldest_rest_lease.route,
				age: formatDuration(translator, isolate.oldest_rest_lease.age_ms),
			})
		: translator.t("measure.about.holds.none");
	const bytes =
		isolate.rest_read_bytes === undefined || isolate.shared_bytes === undefined
			? translator.t("measure.interval.unknown")
			: translator.t("measure.about.holds.bytes", {
					rest: formatBytes(translator, isolate.rest_read_bytes),
					shared: formatBytes(translator, isolate.shared_bytes),
				});
	const held = translator.t("measure.about.holds", {
		rest: isolate.held_rest_slots,
		mcp: isolate.held_mcp_slots,
		oldest,
		bytes,
	});
	if (
		isolate.reclaimed_unsettled_count === undefined ||
		isolate.reclaim_grace_ms === undefined
	)
		return held;
	return `${held} ${translator.t("measure.about.holds.reclaimed", {
		grace: formatDuration(translator, isolate.reclaim_grace_ms),
		count: isolate.reclaimed_unsettled_count,
	})}`;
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

/** The body of the screen for one measurement response. */
function Measurements({ view }: { view: MeasurementResponse }): JSX.Element {
	const translator = useTranslator();
	const unknown = translator.t("common.unknown");
	const count = (value: number | null) =>
		value === null ? unknown : formatCount(value);
	const requests = stateOf(translator, view.requests);
	const latency = stateOf(translator, view.feed_latency);
	const capped =
		view.feed_latency.total_sample_count > view.feed_latency.sample_count;
	const isolate = view.worker_isolate;
	const range = (
		from: number | null | undefined,
		to: number | null | undefined,
	) =>
		translator.t("measure.about.range", {
			from: formatUtcDateTime(translator, from),
			to: formatUtcDateTime(translator, to),
		});
	return (
		<>
			<p class="vw-note">
				{translator.t("measure.window", {
					start: formatUtcTime(translator, view.day_start),
					end: formatUtcTime(
						translator,
						view.day_end === null ? null : view.day_end - 60_000,
					),
					from: formatUtcTime(translator, view.observed_from),
					through: formatUtcTime(translator, view.observed_through),
					coverage: translator.t(`measure.coverage.${view.coverage}`),
				})}{" "}
				{translator.t("measure.note", latency)}
			</p>
			<Facts
				label={translator.t("measure.requests")}
				facts={[
					{
						label: translator.t("measure.rest"),
						value: count(view.requests.rest_count),
						note: translator.t("measure.lowerBound", requests),
					},
					{
						label: translator.t("measure.mcp"),
						value: count(view.requests.mcp_count),
						note: translator.t("measure.lowerBound", requests),
					},
					{
						label: translator.t("measure.p95"),
						value:
							view.feed_latency.p95 === null
								? unknown
								: formatDuration(translator, view.feed_latency.p95),
						note: translator.t("measure.p95.note", latency),
					},
					{
						label: translator.t("measure.samples"),
						value: translator.t("measure.samples.value", {
							count: formatCount(view.feed_latency.sample_count),
							total: formatCount(view.feed_latency.total_sample_count),
						}),
						note: translator.t(
							capped ? "measure.samples.capped" : "measure.samples.open",
						),
					},
				]}
			/>
			<Facts
				label={translator.t("measure.storage")}
				facts={[
					{
						label: translator.t("measure.database"),
						value: observation(translator, view.storage.database_bytes),
						note: translator.t("measure.database.note"),
					},
					{
						label: translator.t("measure.blobs"),
						value: observation(translator, view.storage.referenced_blob_bytes),
						note: translator.t("measure.blobs.note"),
					},
					{
						label: translator.t("measure.slots"),
						value: isolate
							? translator.t("measure.slots.value", {
									held: formatCount(isolate.active_slots),
									limit: formatCount(isolate.limit),
								})
							: unknown,
						note: (
							<>
								<Slots isolate={isolate} />
								{translator.t("measure.slots.note")}
							</>
						),
					},
					{
						label: translator.t("measure.leases"),
						value:
							isolate?.held_rest_slots === undefined
								? unknown
								: formatCount(isolate.held_rest_slots),
						note: translator.t("measure.leases.note"),
					},
				]}
			/>
			<Section
				title={translator.t("measure.clients")}
				tools={
					<Link route={{ screen: "clients" }} class="vw-btn vw-btn--link">
						{translator.t("measure.clients.link")}
					</Link>
				}
			>
				{view.requests.clients.length === 0 ? (
					<p class="vw-empty">{translator.t("measure.clients.empty")}</p>
				) : (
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
											{formatUtcDateTime(
												translator,
												client.last_feed_request_at,
											)}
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
				)}
			</Section>
			<Section title={translator.t("measure.about")}>
				<div class="vw-prose">
					<p>
						{translator.t("measure.about.windows", {
							requests: range(
								view.requests.observed_from,
								view.requests.observed_through,
							),
							...latency,
							samples: range(
								view.feed_latency.first_sample_at,
								view.feed_latency.last_sample_at,
							),
						})}
					</p>
					<p>{translator.t("measure.about.p95")}</p>
					<p>
						{translator.t(
							capped ? "measure.about.capped" : "measure.about.open",
						)}
					</p>
					<p>{translator.t("measure.about.storage")}</p>
					<p>
						{isolate
							? translator.t("measure.about.isolate", {
									id: isolate.isolate_id,
									active: isolate.active_slots,
									available: isolate.available_slots,
									limit: isolate.limit,
									deadline: formatDuration(translator, isolate.deadline_ms),
									expired: isolate.expired_count,
								})
							: translator.t("measure.about.isolate.unknown")}
					</p>
					<p>{holdsText(translator, isolate)}</p>
					<p>
						<a href="/owner/measurements?format=json">
							{translator.t("measure.json")}
						</a>
					</p>
				</div>
			</Section>
		</>
	);
}

/** The measurements screen. */
export function MeasurementsScreen(): JSX.Element {
	const { api } = useConsole();
	const translator = useTranslator();
	const live = useLive("measurements", (signal) =>
		api.read("/measurements", MeasurementResponseSchema, signal),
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
			<Loaded live={live}>{(view) => <Measurements view={view} />}</Loaded>
		</>
	);
}
