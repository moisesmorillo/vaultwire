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
	Facts,
	FailureNotice,
	Heading,
	Icon,
	Loaded,
	Section,
} from "@console/ui";
import type {
	ExportOperationResult,
	OwnerApiExports,
} from "@vaultwire/protocol";
import type { JSX } from "preact";
import { useState } from "preact/hooks";

/** The backups screen. */
export function BackupsScreen(): JSX.Element {
	const { api, notify } = useConsole();
	const translator = useTranslator();
	const changes = useChanges();
	const live = useLive("backups", () => api.read<OwnerApiExports>("/exports"));
	const [failedKind, setFailedKind] = useState<string | null>(null);

	/** Start one export now. The list shows it when it is complete. */
	const create = async () => {
		setFailedKind(null);
		const result = await changes.run("create", () =>
			api.change<ExportOperationResult>("/exports", {}),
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
				<button
					type="button"
					class="vw-btn vw-btn--primary"
					disabled={changes.pending !== null}
					onClick={() => void create()}
				>
					{changes.pending
						? translator.t("common.working")
						: translator.t("backups.create")}
				</button>
			</Heading>
			<FailureNotice failure={changes.failed?.failure ?? null} />
			{failedKind ? (
				<p class="vw-notice vw-notice--danger" role="alert">
					{translator.t("backups.failedNow", { kind: failedKind })}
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
									<div class="vw-table-wrap">
										<table class="vw-table">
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
															<td>{time}</td>
															<td class="vw-num">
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
									</div>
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
												<code>{failure.kind}</code>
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
