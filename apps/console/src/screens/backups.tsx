/**
 * Backups screen: the packed baseline exports, their schedule, the download of a completed
 * export and the start of a new one. The service gives the completed exports in pages. The
 * metrics above the table cover each completed export, not only the page.
 *
 * A row of this list has no detail: the service gives no fact of an export that the row does not
 * show. The download link is the one action of a row.
 * @packageDocumentation
 */
import { useConsole } from "@console/context";
import { formatBytes, formatCount, formatUtcDateTime } from "@console/format";
import { useChanges, useLive } from "@console/hooks";
import { useTranslator } from "@console/i18n";
import { type Route, rowsOf } from "@console/router";
import {
	ageMetric,
	Button,
	FailureNotice,
	Heading,
	Icon,
	Loaded,
	Metrics,
	Pager,
	Row,
	Section,
	TableArea,
} from "@console/ui";
import {
	ExportOperationResultSchema,
	type OwnerApiExports,
	OwnerApiExportsSchema,
} from "@vaultwire/protocol";
import type { JSX } from "preact";
import { useState } from "preact/hooks";

/** Why an export failed, as the API names it. */
type FailureKind = OwnerApiExports["failed"][number]["kind"];

/** Route of the backups screen. */
type BackupsRoute = Extract<Route, { screen: "backups" }>;

/** Cursor of the first page of exports. A route to that page has no cursor. */
const FIRST_PAGE = "v1:0";

/** Give the API path of one page of `limit` completed exports that starts at `cursor`. */
function exportPagePath(limit: number, cursor: string | undefined): string {
	const query = new URLSearchParams({ limit: String(limit) });
	if (cursor !== undefined) query.set("cursor", cursor);
	return `/exports?${query}`;
}

/** The backups screen. */
export function BackupsScreen({ route }: { route: BackupsRoute }): JSX.Element {
	const { api, notify } = useConsole();
	const translator = useTranslator();
	const size = rowsOf(route);
	const live = useLive(`backups:${size}:${route.cursor ?? ""}`, (signal) =>
		api.read(exportPagePath(size, route.cursor), OwnerApiExportsSchema, signal),
	);
	const changes = useChanges(live, "exports");
	const [failedKind, setFailedKind] = useState<FailureKind | null>(null);

	/** Start one export now. The list shows it when it is complete. */
	const create = async () => {
		setFailedKind(null);
		const result = await changes.run("create", () =>
			api.change("/exports", {}, ExportOperationResultSchema),
		);
		if (!result?.ok) return;
		if (result.data.status === "failed")
			setFailedKind(result.data.failure?.kind ?? "unknown");
		else notify(translator.t("backups.started"));
		await live.refresh();
	};

	return (
		<>
			<Heading
				title={translator.t("backups.title")}
				lead={translator.t("backups.lead")}
				live={live}
			>
				<Button
					class="vw-btn vw-btn--primary"
					blocked={changes.busy}
					onClick={() => void create()}
				>
					{changes.pending
						? translator.t("common.working")
						: translator.t("backups.create")}
				</Button>
			</Heading>
			<FailureNotice
				failure={changes.failed?.failure ?? null}
				unverified={changes.unverified}
			/>
			{failedKind ? (
				<p class="vw-notice vw-notice--danger" role="alert">
					{translator.t("backups.failedNow", {
						kind: translator.t(`backups.kind.${failedKind}`),
					})}
				</p>
			) : null}
			<Loaded live={live}>
				{(data) => {
					const { snapshots } = data;
					// An answer without the totals holds each completed export in `snapshots`.
					const completed = data.completed ?? {
						count: snapshots.length,
						bytes: snapshots.reduce(
							(total, snapshot) => total + snapshot.size,
							0,
						),
						latest_created_at: snapshots[0]?.created_at ?? null,
					};
					const previous = data.previous_cursor ?? null;
					const previousRoute: BackupsRoute | null =
						previous !== null
							? {
									screen: "backups",
									size: route.size,
									cursor: previous === FIRST_PAGE ? undefined : previous,
								}
							: route.cursor !== undefined
								? { screen: "backups", size: route.size }
								: null;
					return (
						<>
							<Metrics
								label={translator.t("backups.schedule")}
								metrics={[
									ageMetric(
										translator,
										translator.t("backups.last"),
										completed.latest_created_at,
										{ absent: translator.t("common.never") },
									),
									ageMetric(
										translator,
										translator.t("backups.next"),
										data.next_run,
										{
											help: translator.t("backups.help.next"),
											short: translator.t("backups.next.short"),
										},
									),
									...(completed.count === 0
										? []
										: [
												{
													label: translator.t("backups.retained"),
													value: translator.plural(
														"backups.retained",
														completed.count,
														{ count: formatCount(completed.count) },
													),
													note: formatBytes(translator, completed.bytes),
													help: translator.t("backups.help.retained"),
												},
											]),
								]}
							/>
							<Section title={translator.t("backups.completed")}>
								{snapshots.length === 0 ? (
									<p class="vw-empty">
										{translator.t("backups.completed.empty")}
									</p>
								) : (
									<TableArea plain label={translator.t("backups.completed")}>
										<table class="vw-table vw-table--rows">
											<thead>
												<tr>
													<th scope="col">
														{translator.t("backups.column.created")}
													</th>
													<th scope="col" class="vw-num">
														{translator.t("backups.column.size")}
													</th>
													<th scope="col" class="vw-cell-end">
														{translator.t("backups.column.download")}
													</th>
												</tr>
											</thead>
											<tbody>
												{snapshots.map((snapshot) => {
													const time = formatUtcDateTime(
														translator,
														snapshot.created_at,
													);
													return (
														<Row
															key={`${snapshot.epoch}/${snapshot.created_at}`}
															id={`${snapshot.epoch}/${snapshot.created_at}`}
														>
															<th scope="row" class="vw-cell-head">
																<span class="vw-cell-title">
																	<Icon name="archive" />
																	<span class="vw-cell-main">{time}</span>
																</span>
															</th>
															<td class="vw-fact vw-num">
																<span class="vw-cell-label">
																	{`${translator.t("backups.column.size")}: `}
																</span>
																{formatBytes(translator, snapshot.size)}
															</td>
															<td class="vw-cell-end vw-cell-end--action">
																<a
																	class="vw-btn vw-btn--outline"
																	href={snapshot.download_url}
																	aria-label={translator.t(
																		"backups.download.label",
																		{ time },
																	)}
																>
																	<Icon name="download" />
																	{translator.t("backups.download")}
																</a>
															</td>
														</Row>
													);
												})}
											</tbody>
										</table>
									</TableArea>
								)}
								{previousRoute || data.next_cursor || route.size ? (
									<Pager
										previous={previousRoute}
										next={
											data.next_cursor
												? {
														screen: "backups",
														size: route.size,
														cursor: data.next_cursor,
													}
												: null
										}
										size={size}
										resize={(next) => ({ screen: "backups", size: next })}
									/>
								) : null}
							</Section>
							<Section title={translator.t("backups.failed")}>
								{data.failed.length === 0 ? (
									<p class="vw-empty">{translator.t("backups.failed.empty")}</p>
								) : (
									<ul class="vw-list">
										{data.failed.map((failure) => (
											<li key={failure.created_at}>
												{formatUtcDateTime(translator, failure.created_at)} —{" "}
												{translator.t(`backups.kind.${failure.kind}`)}{" "}
												<code class="vw-muted">{failure.kind}</code>
											</li>
										))}
									</ul>
								)}
							</Section>
						</>
					);
				}}
			</Loaded>
		</>
	);
}
