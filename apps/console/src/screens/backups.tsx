/**
 * Backups screen: the backups of the vault and their schedule. A backup is one packed export of
 * the service. The owner downloads a completed backup and starts a new one. The service gives the runs in pages, in each state:
 * in progress, complete, failed, and complete with a file that the storage removed. The
 * metrics above the table cover each completed export, not only the page.
 *
 * A row opens a detail window with each fact of its run. The detail reads nothing more: its
 * facts come with the list. While a run is in progress, the screen reads the list again in a
 * short time. The row then shows the progress.
 *
 * A service before OAB-127.10 gives no runs. The screen then builds its rows from the completed
 * and the failed exports of that answer, so the owner sees the same backups as before.
 * @packageDocumentation
 */
import { useConsole } from "@console/context";
import {
	formatAge,
	formatBytes,
	formatDateTime,
	formatDuration,
	formatInteger,
	formatSize,
} from "@console/format";
import { useChanges, useLive } from "@console/hooks";
import { type Translator, useTranslator } from "@console/i18n";
import { type Route, rowsOf } from "@console/router";
import {
	Age,
	ageMetric,
	Button,
	Chip,
	Dialog,
	FailureNotice,
	findRow,
	Heading,
	Icon,
	Loaded,
	Metrics,
	Pager,
	Row,
	Section,
	screenTitle,
	TableArea,
} from "@console/ui";
import {
	EXPORT_SCHEDULE,
	type OwnerApiExportRun,
	OwnerApiExportStartedAnswerSchema,
	type OwnerApiExports,
	OwnerApiExportsAnswerSchema,
} from "@vaultwire/protocol";
import type { IconName } from "@vaultwire/ui";
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";

/** Why an export failed, as the API names it. A kind that this console does not know is `unknown`. */
type FailureKind = OwnerApiExports["failed"][number]["kind"];

/**
 * One row of the list. A run of the service has its start time. A row that the screen builds
 * from the answer of a service before OAB-127.10 has none, so it shows no duration.
 */
type BackupRun = Omit<OwnerApiExportRun, "started_at"> & {
	started_at: string | null;
};

/** State color of the chip of a run in each state. A removed copy has the neutral color. */
const STATE_TONES: Readonly<
	Record<
		OwnerApiExportRun["state"],
		"success" | "danger" | "accent" | undefined
	>
> = {
	in_progress: "accent",
	complete: "success",
	failed: "danger",
	removed: undefined,
};

/** Route of the backups screen. */
type BackupsRoute = Extract<Route, { screen: "backups" }>;

/** Cursor of the first page of exports. A route to that page has no cursor. */
const FIRST_PAGE = "v1:0";

/** Most milliseconds between two reads of the list while a run is in progress. */
const RUN_REFRESH = 2_000;

/** Icon of a run in each state. */
const STATE_ICONS: Readonly<Record<OwnerApiExportRun["state"], IconName>> = {
	in_progress: "refresh",
	complete: "check",
	failed: "alert",
	removed: "trash",
};

/** Give the API path of one page of `limit` export runs that starts at `cursor`. */
function exportPagePath(limit: number, cursor: string | undefined): string {
	const query = new URLSearchParams({ limit: String(limit) });
	if (cursor !== undefined) query.set("cursor", cursor);
	return `/exports?${query}`;
}

/** Id of the row of one run: its vault epoch and its identity time. */
function runId(run: BackupRun): string {
	return `${run.epoch}/${run.created_at}`;
}

/**
 * Give the rows of one answer. A service from OAB-127.10 gives them as `runs`. An older service
 * gives one page of completed exports and each failed export: the rows are then those completed
 * exports and, on the first page only, the failed ones, newest first. Such a row has no start
 * time, no end time and no file count.
 */
function runsOf(exports: OwnerApiExports, firstPage: boolean): BackupRun[] {
	if (exports.runs) return exports.runs;
	/** The facts that each row of an older answer lacks. */
	const absent = { started_at: null, finished_at: null, files: null };
	const completed: BackupRun[] = exports.snapshots.map((snapshot) => ({
		...absent,
		...snapshot,
		state: "complete",
		progress: null,
		failure: null,
	}));
	const failed: BackupRun[] = firstPage
		? exports.failed.map((item) => ({
				...absent,
				epoch: "",
				created_at: item.created_at,
				state: "failed",
				size: null,
				progress: null,
				failure: { kind: item.reason ?? item.kind },
				download_url: null,
			}))
		: [];
	return [...completed, ...failed].sort((left, right) =>
		right.created_at.localeCompare(left.created_at),
	);
}

/**
 * Give the time that a run took: from its start to its end, or to `now` while it runs. `now` is
 * in milliseconds since the epoch. `null` for a row without a start time, and for an ended row
 * without an end time.
 */
function runTime(
	translator: Translator,
	run: BackupRun,
	now: number,
): string | null {
	if (run.started_at === null) return null;
	if (run.finished_at === null && run.state !== "in_progress") return null;
	const end = run.finished_at === null ? now : Date.parse(run.finished_at);
	return formatDuration(translator, end - Date.parse(run.started_at));
}

/**
 * Give the sentences that say why the backups need the owner. The causes are: the last run
 * failed, the newest complete backup is old, or none is complete. An answer without the
 * attention facts gives no sentence.
 */
export function backupAttention(
	translator: Translator,
	exports: OwnerApiExports,
): string[] {
	const { attention } = exports;
	if (!attention) return [];
	const sentences: string[] = [];
	const failed = attention.last_failed;
	if (failed)
		sentences.push(
			translator.t("backups.attention.failed", {
				// The age counts from the time when the run failed, not from its start.
				age: formatAge(translator, failed.failed_at),
				kind: translator.t(`backups.kind.${failed.kind}`),
			}),
		);
	const latest = exports.completed?.latest_created_at ?? null;
	if (attention.stale)
		sentences.push(
			latest === null
				? translator.t("backups.attention.none")
				: translator.t("backups.attention.stale", {
						age: formatAge(translator, latest),
						hours: EXPORT_SCHEDULE.intervalHours,
					}),
		);
	return sentences;
}

/** The progress bar of a run in progress. Nothing for a run with no bytes to copy. */
function ProgressBar(props: {
	run: BackupRun;
	class?: string;
}): JSX.Element | null {
	const translator = useTranslator();
	const { progress } = props.run;
	if (!progress || progress.bytes_total === 0) return null;
	return (
		<progress
			class={`vw-progress${props.class ? ` ${props.class}` : ""}`}
			value={progress.bytes_done}
			max={progress.bytes_total}
			aria-label={translator.t("backups.progress.label", {
				time: formatDateTime(translator, props.run.created_at),
			})}
		/>
	);
}

/**
 * The download link of a complete run. Nothing for a run without a download. With `short`, a
 * phone shows only the icon, so the facts of a row have room. The link keeps its full name.
 */
function Download(props: {
	run: BackupRun;
	short?: boolean;
}): JSX.Element | null {
	const translator = useTranslator();
	const { run } = props;
	if (run.download_url === null) return null;
	return (
		<a
			class="vw-btn vw-btn--outline"
			href={run.download_url}
			aria-label={translator.t("backups.download.label", {
				time: formatDateTime(translator, run.created_at),
			})}
		>
			<Icon name="download" />
			{props.short ? (
				<span class="vw-only-desk">{translator.t("backups.download")}</span>
			) : (
				translator.t("backups.download")
			)}
		</a>
	);
}

/** The facts of one run in its detail window, with the download of a complete one. */
function RunDetails(props: { run: BackupRun }): JSX.Element {
	const translator = useTranslator();
	const { run } = props;
	const { progress } = run;
	const time = runTime(translator, run, Date.now());
	return (
		<>
			<dl class="vw-pairs">
				<dt>{translator.t("common.state")}</dt>
				<dd>{translator.t(`backups.state.${run.state}`)}</dd>
				{run.started_at === null ? null : (
					<>
						<dt>{translator.t("backups.detail.started")}</dt>
						<dd>
							<Age at={run.started_at} />
						</dd>
					</>
				)}
				{run.finished_at === null ? null : (
					<>
						<dt>{translator.t("backups.detail.ended")}</dt>
						<dd>
							<Age at={run.finished_at} />
						</dd>
					</>
				)}
				{time === null ? null : (
					<>
						<dt>{translator.t("backups.column.duration")}</dt>
						<dd>{time}</dd>
					</>
				)}
				{run.size === null ? null : (
					<>
						<dt>{translator.t("backups.column.size")}</dt>
						<dd>{formatBytes(translator, run.size)}</dd>
					</>
				)}
				{progress ? (
					<>
						<dt>{translator.t("backups.detail.files")}</dt>
						<dd>
							{translator.t("backups.of", {
								done: formatInteger(translator, progress.files_done),
								total: formatInteger(translator, progress.files_total),
							})}
						</dd>
						<dt>{translator.t("backups.detail.data")}</dt>
						<dd>
							{translator.t("backups.of", {
								done: formatSize(translator, progress.bytes_done),
								total: formatSize(translator, progress.bytes_total),
							})}
						</dd>
					</>
				) : run.files === null ? null : (
					<>
						<dt>{translator.t("backups.detail.files")}</dt>
						<dd>{formatInteger(translator, run.files)}</dd>
					</>
				)}
				{run.state !== "failed" ? null : (
					<>
						<dt>{translator.t("backups.detail.reason")}</dt>
						<dd>
							{translator.t(`backups.kind.${run.failure?.kind ?? "unknown"}`)}
						</dd>
					</>
				)}
			</dl>
			<ProgressBar run={run} />
			{run.state === "removed" ? (
				<p class="vw-note">{translator.t("backups.detail.removed")}</p>
			) : null}
			{run.download_url === null ? null : (
				<div class="vw-actions vw-actions--start">
					<Download run={run} />
				</div>
			)}
		</>
	);
}

/** The backups screen. */
export function BackupsScreen({ route }: { route: BackupsRoute }): JSX.Element {
	const { api, notify, pollInterval } = useConsole();
	const translator = useTranslator();
	const size = rowsOf(route);
	const live = useLive(`backups:${size}:${route.cursor ?? ""}`, (signal) =>
		api.read(
			exportPagePath(size, route.cursor),
			OwnerApiExportsAnswerSchema,
			signal,
		),
	);
	const changes = useChanges(live, "exports");
	const [failedKind, setFailedKind] = useState<FailureKind | null>(null);
	/** Id of the run whose detail is open. `null` when no detail is open. */
	const [openId, setOpenId] = useState<string | null>(null);
	const { data: shown, failure, loadedAt } = live.state;
	const running =
		failure === null &&
		(shown?.runs ?? []).some((run) => run.state === "in_progress");
	const { refresh } = live;
	// A run in progress changes each second. The screen reads again soon after each good read,
	// and not after a failed one: the poller then waits longer by itself. `loadedAt` changes
	// with each good read, so each one starts a new wait. In a hidden tab the poller sends no
	// request for this call. It reads when the tab shows again, and the wait starts again.
	useEffect(() => {
		if (!running || pollInterval <= 0) return;
		const timer = setTimeout(
			() => void refresh(),
			Math.min(RUN_REFRESH, pollInterval),
		);
		return () => clearTimeout(timer);
	}, [running, pollInterval, loadedAt, refresh]);

	/** Start one export now. The list shows it as a run in progress. */
	const create = async () => {
		setFailedKind(null);
		const result = await changes.run("create", () =>
			api.change("/exports", {}, OwnerApiExportStartedAnswerSchema),
		);
		if (!result?.ok) return;
		const failed = result.data.failure;
		// `reason` is the exact kind. `kind` is the value that an older console accepts.
		if (result.data.status === "failed")
			setFailedKind(failed?.reason ?? failed?.kind ?? "unknown");
		else notify(translator.t("backups.started"));
		await live.refresh();
	};

	return (
		<>
			<Heading
				title={translator.t("nav.backups")}
				lead={translator.t("backups.lead", {
					hours: EXPORT_SCHEDULE.intervalHours,
				})}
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
					const runs = runsOf(data, route.cursor === undefined);
					const completed = data.completed ?? {
						count: 0,
						bytes: 0,
						latest_created_at: null,
					};
					const retained = data.retained ?? completed;
					const attention = backupAttention(translator, data);
					const open = runs.find((run) => runId(run) === openId) ?? null;
					const now = Date.now();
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
							{attention.length === 0 ? null : (
								<div class="vw-notice vw-notice--warning" role="status">
									<p>
										<strong>{translator.t("overview.attention")}</strong>
									</p>
									{attention.map((sentence) => (
										<p key={sentence}>{sentence}</p>
									))}
								</div>
							)}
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
											help: translator.t("backups.help.next", {
												hours: EXPORT_SCHEDULE.intervalHours,
											}),
											short: translator.t("backups.next.short"),
										},
									),
									...(retained.count === 0
										? []
										: [
												{
													label: translator.t("backups.retained"),
													value: translator.plural(
														"backups.retained",
														retained.count,
														{
															count: formatInteger(translator, retained.count),
														},
													),
													note: formatBytes(translator, retained.bytes),
													help: translator.t("backups.help.retained"),
												},
											]),
								]}
							/>
							<Section title={translator.t("measure.history")}>
								{runs.length === 0 ? (
									<p class="vw-empty">
										{translator.t("backups.completed.empty")}
									</p>
								) : (
									<TableArea plain label={translator.t("measure.history")}>
										<table class="vw-table vw-table--rows">
											<thead>
												<tr>
													<th scope="col">
														{translator.t("backups.column.created")}
													</th>
													<th scope="col">{translator.t("common.state")}</th>
													<th scope="col" class="vw-num">
														{translator.t("backups.column.duration")}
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
												{runs.map((run) => {
													const id = runId(run);
													const { progress } = run;
													const time = runTime(translator, run, now);
													return (
														<Row
															key={id}
															id={id}
															selected={id === openId}
															onOpen={() => setOpenId(id)}
														>
															<th scope="row" class="vw-cell-head">
																<span class="vw-cell-title">
																	<Icon name="archive" />
																	<span class="vw-cell-main">
																		{/* The row is the Tab stop. This button is the control that assistive technology finds. */}
																		<button
																			type="button"
																			class="vw-row-link"
																			tabIndex={-1}
																			aria-haspopup="dialog"
																			onClick={() => setOpenId(id)}
																		>
																			{formatDateTime(
																				translator,
																				run.created_at,
																			)}
																		</button>
																	</span>
																</span>
															</th>
															<td class="vw-fact">
																<span class="vw-cell-label">
																	{`${translator.t("common.state")}: `}
																</span>
																<Chip
																	tone={STATE_TONES[run.state]}
																	icon={STATE_ICONS[run.state]}
																>
																	{translator.t(`backups.state.${run.state}`)}
																</Chip>
																{progress ? (
																	<>
																		{" · "}
																		{translator.t("backups.progress", {
																			done: formatInteger(
																				translator,
																				progress.files_done,
																			),
																			total: formatInteger(
																				translator,
																				progress.files_total,
																			),
																		})}
																		<ProgressBar
																			run={run}
																			class="vw-only-desk"
																		/>
																	</>
																) : null}
															</td>
															<td
																class={
																	time === null ? "vw-num" : "vw-fact vw-num"
																}
															>
																{time === null ? null : (
																	<>
																		<span class="vw-cell-label">
																			{`${translator.t("backups.column.duration")}: `}
																		</span>
																		{time}
																	</>
																)}
															</td>
															<td
																class={
																	run.size === null
																		? "vw-num"
																		: "vw-fact vw-num"
																}
															>
																{run.size === null ? null : (
																	<>
																		<span class="vw-cell-label">
																			{`${translator.t("backups.column.size")}: `}
																		</span>
																		{formatBytes(translator, run.size)}
																	</>
																)}
															</td>
															<td class="vw-cell-end vw-cell-end--action">
																<Download run={run} short />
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
							{open === null ? null : (
								<Dialog
									title={translator.t("backups.detail", {
										time: formatDateTime(translator, open.created_at),
									})}
									detail
									icon={STATE_ICONS[open.state]}
									onClose={() => setOpenId(null)}
									restore={() => findRow(runId(open)) ?? screenTitle()}
								>
									<RunDetails run={open} />
								</Dialog>
							)}
						</>
					);
				}}
			</Loaded>
		</>
	);
}
