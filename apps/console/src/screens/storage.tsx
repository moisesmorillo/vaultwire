/**
 * Storage screen: how much space a cleanup of unused attachment files frees, the progress of a
 * cleanup and what uses the storage. Only the owner starts a cleanup. The technical state of the
 * cleanup is in a folded details section.
 *
 * The question before a cleanup keeps the numbers that the owner read when it opened. It ends
 * when the live numbers change or when a cleanup starts in the meantime.
 * @packageDocumentation
 */
import { useConsole } from "@console/context";
import {
	formatAge,
	formatBytes,
	formatInteger,
	formatShare,
} from "@console/format";
import { type Changes, useChanges, useLive } from "@console/hooks";
import { type Translator, useTranslator } from "@console/i18n";
import {
	Age,
	Button,
	ConfirmDialog,
	FailureNotice,
	Heading,
	Loaded,
	Section,
	Tip,
} from "@console/ui";
import {
	BLOB_GC_LIMITS,
	BlobGcStatusSchema,
	type OwnerApiBlobGc,
	OwnerApiBlobGcSchema,
} from "@vaultwire/protocol";
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

/** The count and the size of the unused files that the owner read when the question opened. */
type Review = NonNullable<OwnerApiBlobGc["preview"]>;

/**
 * The report of the automatic cleanup that the owner read when the question opened: its time
 * and its totals. The confirmation sends exactly these values.
 */
interface ReportReview {
	/** Unix time in milliseconds of the report. */
	at: number;
	/** Count of the files that the report selected. */
	count: number;
	/** Bytes of those files. */
	bytes: number;
}

/** The safety rule that ended the last cleanup, as the cleanup facts give it. */
type Refusal = NonNullable<NonNullable<OwnerApiBlobGc["cleanup"]>["refusal"]>;

/** One use of the storage: its name, its help, its size and the level that the bar measures. */
interface Use {
	/** Name of the use. */
	label: string;
	/** Help text in plain words. */
	help: string;
	/** Size in bytes. `null` when the service could not measure it. */
	bytes: number | null;
	/** The level of the server that the bar measures against, with its text. Absent: no bar. */
	level?: { bytes: number; text: string };
	/** A note after the size, for a use without a level. */
	note?: string;
}

/** List the uses of the storage that the service reported. */
function usesOf(
	translator: Translator,
	usage: NonNullable<OwnerApiBlobGc["usage"]>,
): Use[] {
	return [
		{
			label: translator.t("measure.database"),
			help: translator.t("storage.usage.notes.help"),
			bytes: usage.database.bytes,
			level: {
				bytes: usage.database.limit_bytes,
				text: translator.t("storage.usage.limit", {
					limit: formatBytes(translator, usage.database.limit_bytes),
				}),
			},
		},
		{
			label: translator.t("measure.blobs"),
			help: translator.t("storage.usage.attachments.help"),
			bytes: usage.attachments.bytes,
			level: {
				bytes: usage.attachments.warning_bytes,
				text: translator.t("storage.usage.warning", {
					limit: formatBytes(translator, usage.attachments.warning_bytes),
				}),
			},
		},
		{
			label: translator.t("nav.backups"),
			help: translator.t("storage.usage.backups.help"),
			bytes: usage.backups?.bytes ?? null,
			note: usage.backups
				? translator.plural("backups.retained", usage.backups.count, {
						count: formatInteger(translator, usage.backups.count),
					})
				: undefined,
		},
	];
}

/** The block that shows what uses the storage, each size against the level of the server. */
function Usage(props: {
	usage: NonNullable<OwnerApiBlobGc["usage"]>;
}): JSX.Element {
	const translator = useTranslator();
	return (
		<Section title={translator.t("storage.usage")}>
			<dl class="vw-uses" aria-label={translator.t("storage.usage")}>
				{usesOf(translator, props.usage).map((use) => {
					const size =
						use.bytes === null ? null : formatBytes(translator, use.bytes);
					return (
						<div class="vw-use" key={use.label}>
							<dt>
								{use.label}
								<Tip label={use.label} text={use.help} />
							</dt>
							{use.bytes === null || size === null ? (
								<dd>{translator.t("common.unknown")}</dd>
							) : (
								<dd>
									<span class="vw-use-size">
										<b>{size}</b>
										<span>{use.level?.text ?? use.note}</span>
									</span>
									{use.level ? (
										// biome-ignore lint/a11y/useSemanticElements: the native meter element has no style that is the same in each browser and that the theme tokens control.
										<span
											class={`vw-bar${use.bytes >= use.level.bytes ? " is-high" : ""}`}
											role="meter"
											aria-label={use.label}
											aria-valuemin={0}
											aria-valuemax={use.level.bytes}
											aria-valuenow={Math.min(use.bytes, use.level.bytes)}
											aria-valuetext={`${size} ${use.level.text}`}
											style={{
												"--vw-progress": formatShare(
													use.bytes,
													use.level.bytes,
												),
											}}
										>
											<i />
										</span>
									) : null}
								</dd>
							)}
						</div>
					);
				})}
			</dl>
			<p class="vw-note">
				{translator.t("storage.usage.measured", {
					age: formatAge(translator, props.usage.measured_at),
				})}
			</p>
		</Section>
	);
}

/** Properties of the main card. */
interface FreeCardProps {
	/** The storage facts of the newest read. */
	data: OwnerApiBlobGc;
	/** Changes of the cleanup. */
	changes: Changes;
	/** Open the question before a cleanup. */
	onFree(): void;
	/** Open the question before the owner continues a stopped cleanup. */
	onContinue(): void;
}

/** Properties of the notices below the main card. */
interface NoticesProps {
	/** The cleanup facts of the newest read. */
	cleanup: NonNullable<OwnerApiBlobGc["cleanup"]>;
	/** Changes of the cleanup. */
	changes: Changes;
	/** Open the question before the owner accepts an older database. */
	onAccept(): void;
	/** Open the question before the owner confirms the report of the automatic cleanup. */
	onConfirmReport(): void;
}

/** Give the text of the safety rule that ended the last cleanup. */
function refusalText(translator: Translator, refusal: Refusal): string {
	const values = {
		age: formatAge(translator, refusal.at),
		count: formatInteger(translator, refusal.count),
		listed: formatInteger(translator, refusal.listed),
	};
	if (refusal.kind === "database_restored")
		return translator.t("storage.refused.database");
	if (refusal.kind === "guard_invalid")
		return translator.t("storage.refused.guard");
	if (refusal.kind === "holds_full")
		return translator.t("storage.refused.full", values);
	return translator.t(
		refusal.kind === "too_many"
			? "storage.refused.many"
			: "storage.refused.few",
		values,
	);
}

/** Tell if only the owner can end `refusal`, with the action that accepts the database. */
function needsAccept(refusal: Refusal | null | undefined): boolean {
	return (
		refusal?.kind === "database_restored" || refusal?.kind === "guard_invalid"
	);
}

/**
 * The warnings about the cleanup: the safety rule that ended the last cleanup, and the missing
 * confirmation of the service, which blocks each cleanup. Only a refusal that the owner ends by
 * accepting the database has an action.
 */
function Notices(props: NoticesProps): JSX.Element {
	const translator = useTranslator();
	const { refusal, automatic, report, held_all_until: heldAll } = props.cleanup;
	return (
		<>
			{heldAll !== null ? (
				<div class="vw-notice vw-notice--warning">
					<p>
						{translator.t("storage.held.all", {
							when: formatAge(translator, heldAll),
						})}
					</p>
				</div>
			) : null}
			{refusal ? (
				<div class="vw-notice vw-notice--warning">
					<p>{refusalText(translator, refusal)}</p>
					{needsAccept(refusal) ? (
						<Button
							class="vw-btn vw-btn--outline"
							blocked={props.changes.busy}
							onClick={props.onAccept}
						>
							{translator.t("storage.accept.action")}
						</Button>
					) : null}
				</div>
			) : null}
			{!automatic.confirmed ? (
				<div class="vw-notice vw-notice--warning">
					<p>{translator.t("storage.blocked")}</p>
				</div>
			) : null}
			{/* The automatic cleanup removes no file before the owner confirms its report. */}
			{automatic.enabled &&
			automatic.confirmed &&
			report !== null &&
			props.cleanup.report_state === "waiting" ? (
				<div class="vw-notice vw-notice--warning">
					<p>
						{translator.t("storage.report.waits", {
							files: translator.plural("storage.free.files", report.count, {
								count: formatInteger(translator, report.count),
							}),
							bytes: formatBytes(translator, report.bytes),
							age: formatAge(translator, report.at),
						})}
					</p>
					<Button
						class="vw-btn vw-btn--outline"
						blocked={props.changes.busy}
						onClick={props.onConfirmReport}
					>
						{translator.t("storage.report.action")}
					</Button>
				</div>
			) : null}
		</>
	);
}

/**
 * The main card. It answers how much space a cleanup frees. While a cleanup runs it shows the
 * progress, and it has no action then. It has one primary action at most.
 */
function FreeCard(props: FreeCardProps): JSX.Element {
	const translator = useTranslator();
	const { preview, status, cleanup } = props.data;
	const id = "vw-free-title";
	// One reading of the clock for each time that this card compares and shows.
	const now = Date.now();
	/** The card with its title, its lines and its optional action. */
	const frame = (
		title: string,
		lines: JSX.Element,
		action: JSX.Element | null = null,
	) => (
		<section class="vw-free" aria-labelledby={id}>
			<div class="vw-free-copy">
				<h2 id={id} class="vw-h2">
					{title}
				</h2>
				{lines}
			</div>
			{action}
		</section>
	);
	if (status.delete_state === "unknown") {
		// The service gives the time from which a request of the owner continues the cleanup.
		const continueAt = cleanup?.stopped?.continue_at ?? null;
		const ready = continueAt !== null && continueAt <= now;
		return frame(
			translator.t("storage.stopped.title"),
			<>
				<p class="vw-free-help">{translator.t("storage.stopped.body")}</p>
				{status.marked_count > 0 ? (
					<>
						<p class="vw-free-help">
							{translator.plural(
								"storage.stopped.uploads",
								status.marked_count,
								{ count: formatInteger(translator, status.marked_count) },
							)}
						</p>
						<p class="vw-free-help">{translator.t("storage.stopped.do")}</p>
					</>
				) : null}
				{continueAt === null ? null : (
					<p class="vw-free-help">
						{ready
							? translator.t("storage.stopped.ready")
							: translator.t("storage.stopped.wait", {
									when: formatAge(translator, continueAt, now),
								})}
					</p>
				)}
			</>,
			// Without the confirmation of the service, no request continues a cleanup.
			ready && cleanup?.automatic.confirmed !== false ? (
				<Button
					class="vw-btn vw-btn--outline"
					blocked={props.changes.busy}
					onClick={props.onContinue}
				>
					{translator.t("storage.stopped.action")}
				</Button>
			) : null,
		);
	}
	if (status.phase !== "idle") {
		// Without the cleanup facts, the freed count is not known: the card shows no count.
		const freed = cleanup?.run?.freed_count ?? 0;
		const total = freed + status.marked_count;
		const progress =
			cleanup && status.phase === "deleting" && total > 0
				? translator.plural("storage.run.freed", total, {
						freed: formatInteger(translator, freed),
						count: formatInteger(translator, total),
					})
				: null;
		return frame(
			translator.t("storage.run.title"),
			<>
				{progress === null ? (
					<p class="vw-free-sub">
						{translator.t(
							status.phase === "deleting"
								? "storage.run.removing"
								: "storage.run.checking",
						)}
					</p>
				) : (
					<>
						<p class="vw-free-sub">{progress}</p>
						<span
							class="vw-bar"
							role="progressbar"
							aria-label={progress}
							aria-valuemin={0}
							aria-valuemax={total}
							aria-valuenow={freed}
							style={{ "--vw-progress": formatShare(freed, total) }}
						>
							<i />
						</span>
					</>
				)}
				<p class="vw-free-help">
					{status.failure === null
						? translator.t("storage.run.self")
						: !cleanup?.retry
							? translator.t("storage.run.retry")
							: cleanup.retry.next_at === null
								? translator.t("storage.run.limit", {
										count: formatInteger(translator, cleanup.retry.failures),
									})
								: cleanup.retry.next_at <= now
									? // The time of the try came: the text names no time in the past.
										translator.t("storage.run.retry")
									: translator.t("storage.run.retry.at", {
											when: formatAge(translator, cleanup.retry.next_at, now),
										})}
				</p>
			</>,
		);
	}
	const last = cleanup?.last ?? null;
	// The line of the next automatic cleanup, only while the service has its two settings and
	// a planned time. A planned time that came shows no line: the run starts at the next alarm.
	const planned =
		cleanup?.automatic.enabled && cleanup.automatic.confirmed
			? cleanup.automatic.next_at
			: null;
	const report = cleanup?.report ?? null;
	const automatic = (
		<>
			{planned === null || planned === undefined || planned <= now ? null : (
				<p class="vw-free-help">
					{translator.t("storage.auto", {
						when: formatAge(translator, planned, now),
					})}
				</p>
			)}
			{report === null ? null : (
				<p class="vw-free-help">
					{translator.t("storage.report", {
						age: formatAge(translator, report.at, now),
						files: translator.plural("storage.free.files", report.count, {
							count: formatInteger(translator, report.count),
						}),
						bytes: formatBytes(translator, report.bytes),
						listed: formatInteger(translator, report.listed),
					})}
					{cleanup?.report_state === "confirmed"
						? ` ${translator.t("storage.report.confirmed", {
								night: formatInteger(translator, BLOB_GC_LIMITS.nightCap),
							})}`
						: null}
				</p>
			)}
		</>
	);
	if (preview === null)
		return frame(
			translator.t("storage.nocount.title"),
			<>
				<p class="vw-free-help">{translator.t("storage.nocount.body")}</p>
				{automatic}
			</>,
		);
	if (preview.count === 0)
		return frame(
			translator.t("storage.none.title"),
			<>
				<p class="vw-free-help">
					{!cleanup
						? translator.t("storage.none.nodata")
						: last === null
							? translator.t("storage.none.never")
							: translator.t("storage.last", {
									age: formatAge(translator, last.finished_at),
									bytes: formatBytes(translator, last.freed_bytes),
									files: translator.plural("storage.files", last.freed_count, {
										count: formatInteger(translator, last.freed_count),
									}),
								})}
				</p>
				{automatic}
			</>,
		);
	return frame(
		translator.t("storage.free.value", {
			bytes: formatBytes(translator, preview.bytes),
		}),
		<>
			<p class="vw-free-sub">
				{translator.plural("storage.free.files", preview.count, {
					count: formatInteger(translator, preview.count),
				})}
			</p>
			<p class="vw-free-help">{translator.t("storage.free.what")}</p>
			{automatic}
		</>,
		// The service refuses each start on a database that the owner must accept first, and
		// without its confirmation. The card then offers none.
		needsAccept(cleanup?.refusal) ||
			cleanup?.refusal?.kind === "holds_full" ||
			cleanup?.automatic.confirmed === false ? null : (
			<Button
				class="vw-btn vw-btn--primary"
				blocked={props.changes.busy}
				onClick={props.onFree}
			>
				{translator.t("storage.free.action")}
			</Button>
		),
	);
}

/** The storage screen. */
export function StorageScreen(): JSX.Element {
	const { api, notify } = useConsole();
	const translator = useTranslator();
	const live = useLive("storage", (signal) =>
		api.read("/blob-gc", OwnerApiBlobGcSchema, signal),
	);
	const changes = useChanges(live, "blob-gc");
	const [review, setReview] = useState<Review | null>(null);
	// The question before the owner continues a stopped cleanup.
	const [resume, setResume] = useState(false);
	// The question before the owner accepts an older database for the cleanup.
	const [accept, setAccept] = useState(false);
	// The report of the automatic cleanup that the owner read when its question opened.
	const [reportReview, setReportReview] = useState<ReportReview | null>(null);
	const data = live.state.data;

	// Say the freed size when a cleanup that this screen showed ends. A cleanup that removed
	// nothing keeps the facts of the earlier one: only a new end time is a new result.
	const wasRunning = useRef(false);
	const endBefore = useRef<number | null>(null);
	const running = data ? data.status.phase !== "idle" : null;
	const lastFreed = data?.cleanup?.last?.freed_bytes;
	const lastEnd = data?.cleanup?.last?.finished_at ?? null;
	useEffect(() => {
		if (running === null) return;
		if (
			wasRunning.current &&
			!running &&
			lastFreed !== undefined &&
			lastEnd !== endBefore.current
		)
			notify(
				translator.t("storage.done", {
					bytes: formatBytes(translator, lastFreed),
				}),
			);
		wasRunning.current = running;
		endBefore.current = lastEnd;
	}, [running, lastFreed, lastEnd, notify, translator]);

	/**
	 * Send one cleanup request, then read the facts again. With `confirmed`, the request starts
	 * a cleanup with the numbers that the owner confirmed. Without it, the request runs the next
	 * step of a cleanup. `kind` names the change for the busy state. The request that continues
	 * a stopped cleanup is the same one: the service releases the stop only after its wait.
	 * With `kind` "accept", the request accepts the database and starts nothing.
	 */
	const send = async (
		confirmed: Review | null,
		kind = confirmed ? "free" : "step",
		report: ReportReview | null = null,
	) => {
		const result = await changes.run(kind, () =>
			// A next step sends `continue`, so the service starts no cleanup when the one that
			// the owner saw ended after the last read.
			api.change(
				"/blob-gc",
				report
					? { confirm_report: report }
					: kind === "accept"
						? { accept_database: true }
						: confirmed
							? { confirm: confirmed }
							: { continue: true },
				BlobGcStatusSchema,
			),
		);
		if (!result) return;
		if (result.ok) {
			setReview(null);
			setResume(false);
			setAccept(false);
			setReportReview(null);
			// Only the refreshed report can show confirmation. The POST gives only the phase.
			// A safety rule of the service can refuse the start: the answer then has no cleanup.
			if (confirmed && result.data.phase !== "idle")
				notify(translator.t("storage.started"));
			if (kind === "accept") notify(translator.t("storage.accepted"));
		}
		if (
			!result.ok &&
			result.failure.kind === "refused" &&
			result.failure.code === "blob_gc_report_changed"
		)
			setReportReview(null);
		// After an unknown result, the change state reads the facts by itself.
		if (!result.ok && result.failure.kind === "unknown") return;
		await live.refresh();
	};

	/** Tell if facts still show what the owner read when the question opened. */
	const same = (facts: OwnerApiBlobGc | null, read: Review) =>
		facts !== null &&
		facts.status.phase === "idle" &&
		facts.status.delete_state === "idle" &&
		facts.preview?.count === read.count &&
		facts.preview.bytes === read.bytes;

	/** Tell if facts still show the report that the owner read, without a confirmation. */
	const sameReport = (facts: OwnerApiBlobGc | null, read: ReportReview) => {
		const report = facts?.cleanup?.report;
		return (
			report !== null &&
			report !== undefined &&
			facts?.cleanup?.report_state === "waiting" &&
			report.at === read.at &&
			report.count === read.count &&
			report.bytes === read.bytes
		);
	};

	return (
		<>
			<Heading
				title={translator.t("nav.storage")}
				lead={translator.t("storage.lead")}
				live={live}
			/>
			<Loaded live={live}>
				{(facts) => {
					const { status, cleanup } = facts;
					const stopped = status.delete_state === "unknown";
					const active = status.phase !== "idle";
					return (
						<>
							<FreeCard
								data={facts}
								changes={changes}
								onFree={() => {
									changes.clear();
									setReview(facts.preview);
								}}
								onContinue={() => {
									changes.clear();
									setResume(true);
								}}
							/>
							{cleanup ? (
								<Notices
									cleanup={cleanup}
									changes={changes}
									onAccept={() => {
										changes.clear();
										setAccept(true);
									}}
									onConfirmReport={() => {
										changes.clear();
										// The question keeps the report that the owner read.
										const shown = cleanup.report;
										if (shown)
											setReportReview({
												at: shown.at,
												count: shown.count,
												bytes: shown.bytes,
											});
									}}
								/>
							) : null}
							{review || resume || accept || reportReview ? null : (
								<FailureNotice
									failure={changes.failed?.failure ?? null}
									unverified={changes.unverified}
								/>
							)}
							{facts.usage ? <Usage usage={facts.usage} /> : null}
							<details class="vw-more vw-more--page">
								<summary>{translator.t("storage.details")}</summary>
								<dl class="vw-pairs">
									<dt>{translator.t("common.state")}</dt>
									<dd>{translator.t(`storage.phase.${status.phase}`)}</dd>
									<dt>{translator.t("storage.details.selected")}</dt>
									<dd>
										{translator.t("storage.details.selected.value", {
											count: formatInteger(translator, status.marked_count),
											bytes: formatBytes(translator, status.marked_bytes),
										})}
									</dd>
									<dt>{translator.t("storage.details.request")}</dt>
									<dd>
										{translator.t(`storage.delete.${status.delete_state}`)}
									</dd>
									<dt>{translator.t("storage.details.step")}</dt>
									<dd>
										{translator.t(
											status.failure === null
												? "storage.failure.none"
												: "storage.failure.some",
										)}
									</dd>
									{cleanup ? (
										<>
											<dt>{translator.t("storage.details.auto")}</dt>
											<dd>
												{translator.t(
													!cleanup.automatic.confirmed
														? "storage.auto.unconfirmed"
														: cleanup.automatic.enabled
															? "storage.auto.on"
															: "storage.auto.off",
												)}
											</dd>
											<dt>{translator.t("storage.details.held")}</dt>
											<dd>
												{cleanup.held_count === null
													? translator.t("common.unknown")
													: formatInteger(translator, cleanup.held_count)}
											</dd>
										</>
									) : null}
									{cleanup?.last ? (
										<>
											<dt>{translator.t("storage.details.last")}</dt>
											<dd>
												<Age at={cleanup.last.finished_at} />
											</dd>
										</>
									) : null}
								</dl>
								{cleanup && cleanup.held.length > 0 ? (
									<details class="vw-more">
										<summary>{translator.t("storage.held.show")}</summary>
										<ul>
											{cleanup.held.map((held) => (
												<li key={held.hash}>
													{translator.t("storage.held.item", {
														id: held.hash.slice(0, 12),
														when: formatAge(translator, held.release_at),
													})}
												</li>
											))}
										</ul>
										{cleanup.held_count !== null &&
										cleanup.held_count > cleanup.held.length ? (
											<p class="vw-note">
												{translator.t("storage.held.more", {
													shown: formatInteger(translator, cleanup.held.length),
													count: formatInteger(translator, cleanup.held_count),
												})}
											</p>
										) : null}
									</details>
								) : null}
								{active &&
								!stopped &&
								cleanup?.automatic.confirmed !== false ? (
									<div class="vw-actions vw-actions--start">
										<Button
											class="vw-btn vw-btn--outline"
											blocked={changes.busy}
											onClick={() => void send(null)}
										>
											{changes.pending === "step"
												? translator.t("common.working")
												: translator.t("storage.details.next")}
										</Button>
									</div>
								) : null}
								<p class="vw-note">{translator.t("storage.details.steps")}</p>
								<p class="vw-note">{translator.t("storage.details.safety")}</p>
								<p class="vw-note">
									{translator.t("storage.details.limits", {
										max: formatInteger(translator, BLOB_GC_LIMITS.maxCount),
										floor: formatInteger(translator, BLOB_GC_LIMITS.shareFloor),
										divisor: formatInteger(
											translator,
											BLOB_GC_LIMITS.shareDivisor,
										),
										night: formatInteger(translator, BLOB_GC_LIMITS.nightCap),
									})}{" "}
									{translator.t("storage.report.margin")}
								</p>
								<p class="vw-note">
									{translator.t("storage.details.held.note")}
								</p>
							</details>
							{accept ? (
								<ConfirmDialog
									title={translator.t("storage.accept.title")}
									body={translator.t(
										cleanup?.refusal?.kind === "guard_invalid"
											? "storage.accept.guard"
											: "storage.accept.body",
									)}
									notes={[
										translator.t("storage.accept.when"),
										translator.t("storage.confirm.undo"),
									]}
									confirm={translator.t("storage.accept.action")}
									pending={changes.pending === "accept"}
									failure={changes.failed?.failure ?? null}
									unverified={changes.unverified}
									invalid={
										needsAccept(cleanup?.refusal) || changes.pending !== null
											? undefined
											: translator.t("storage.confirm.changed")
									}
									onClose={() => setAccept(false)}
									onConfirm={() => {
										// The newest facts can be ahead of the render that the owner saw.
										if (!needsAccept(live.peek().data?.cleanup?.refusal))
											return;
										void send(null, "accept");
									}}
								/>
							) : null}
							{reportReview ? (
								<ConfirmDialog
									title={translator.t("storage.report.title")}
									body={translator.t("storage.report.body", {
										files: translator.plural(
											"storage.free.files",
											reportReview.count,
											{ count: formatInteger(translator, reportReview.count) },
										),
										bytes: formatBytes(translator, reportReview.bytes),
										night: formatInteger(translator, BLOB_GC_LIMITS.nightCap),
									})}
									notes={[
										translator.t("storage.report.retired"),
										translator.t("storage.report.permanent"),
										translator.t("storage.report.margin"),
									]}
									confirm={translator.t("storage.report.action")}
									pending={changes.pending === "report"}
									failure={changes.failed?.failure ?? null}
									unverified={changes.unverified}
									invalid={
										sameReport(facts, reportReview) || changes.pending !== null
											? undefined
											: translator.t("storage.confirm.changed")
									}
									onClose={() => setReportReview(null)}
									onConfirm={() => {
										// The newest facts can be ahead of the render that the owner saw.
										if (!sameReport(live.peek().data, reportReview)) return;
										void send(null, "report", reportReview);
									}}
								/>
							) : null}
							{resume ? (
								<ConfirmDialog
									title={translator.t("storage.resume.title")}
									body={translator.plural(
										"storage.resume.body",
										status.marked_count,
										{ count: formatInteger(translator, status.marked_count) },
									)}
									notes={[translator.t("storage.resume.risk")]}
									confirm={translator.t("storage.stopped.action")}
									pending={changes.pending === "resume"}
									failure={changes.failed?.failure ?? null}
									unverified={changes.unverified}
									invalid={
										stopped || changes.pending !== null
											? undefined
											: translator.t("storage.confirm.changed")
									}
									onClose={() => setResume(false)}
									onConfirm={() => {
										// The newest facts can be ahead of the render that the owner saw.
										if (live.peek().data?.status.delete_state !== "unknown")
											return;
										void send(null, "resume");
									}}
								/>
							) : null}
							{review ? (
								<ConfirmDialog
									title={translator.t("storage.confirm.title", {
										bytes: formatBytes(translator, review.bytes),
									})}
									body={translator.plural(
										"storage.confirm.removes",
										review.count,
										{ count: formatInteger(translator, review.count) },
									)}
									notes={[
										translator.t("storage.confirm.keeps"),
										translator.t("storage.confirm.undo"),
									]}
									confirm={translator.t("storage.free.action")}
									pending={changes.pending === "free"}
									failure={changes.failed?.failure ?? null}
									unverified={changes.unverified}
									invalid={
										// While a request runs, the facts can change through that request.
										same(facts, review) || changes.pending !== null
											? undefined
											: translator.t("storage.confirm.changed")
									}
									onClose={() => setReview(null)}
									onConfirm={() => {
										// The newest facts can be ahead of the render that the owner saw.
										if (!same(live.peek().data, review)) return;
										void send(review);
									}}
								/>
							) : null}
						</>
					);
				}}
			</Loaded>
		</>
	);
}
