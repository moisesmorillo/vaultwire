/**
 * Backups screen: the packed baseline exports, their schedule, the download of a completed
 * export and the start of a new one.
 * @packageDocumentation
 */
import { useConsole } from "@console/context";
import { formatBytes, formatCount, formatUtcDateTime } from "@console/format";
import { useChanges, useLive } from "@console/hooks";
import { useTranslator } from "@console/i18n";
import {
	Button,
	Facts,
	FailureNotice,
	Heading,
	Icon,
	Loaded,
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

/** The backups screen. */
export function BackupsScreen(): JSX.Element {
	const { api, notify } = useConsole();
	const translator = useTranslator();
	const live = useLive("backups", (signal) =>
		api.read("/exports", OwnerApiExportsSchema, signal),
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
					const bytes = snapshots.reduce(
						(total, snapshot) => total + snapshot.size,
						0,
					);
					return (
						<>
							<Facts
								label={translator.t("backups.schedule")}
								facts={[
									{
										label: translator.t("backups.last"),
										value: formatUtcDateTime(
											translator,
											snapshots[0]?.created_at,
										),
									},
									{
										label: translator.t("backups.next"),
										value: formatUtcDateTime(translator, data.next_run),
									},
									...(snapshots.length === 0
										? []
										: [
												{
													label: translator.t("backups.retained"),
													value: translator.plural(
														"backups.retained",
														snapshots.length,
														{ count: formatCount(snapshots.length) },
													),
													note: formatBytes(translator, bytes),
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
									<TableArea label={translator.t("backups.completed")}>
										<table class="vw-table vw-table--stack">
											<thead>
												<tr>
													<th scope="col">
														{translator.t("backups.column.created")}
													</th>
													<th scope="col" class="vw-num">
														{translator.t("backups.column.size")}
													</th>
													<th scope="col">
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
														<tr
															key={`${snapshot.epoch}/${snapshot.created_at}`}
														>
															<th scope="row" class="vw-cell-head">
																{time}
															</th>
															<td
																class="vw-num"
																data-label={translator.t("backups.column.size")}
															>
																{formatBytes(translator, snapshot.size)}
															</td>
															<td>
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
														</tr>
													);
												})}
											</tbody>
										</table>
									</TableArea>
								)}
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
