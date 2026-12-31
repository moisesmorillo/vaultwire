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
	formatCount,
	formatStorage,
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
	BlobGcStatusSchema,
	type OwnerApiBlobGc,
	OwnerApiBlobGcSchema,
} from "@vaultwire/protocol";
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

/** The count and the size of the unused files that the owner read when the question opened. */
type Review = OwnerApiBlobGc["preview"];

/** Give the share of `limit` that `bytes` fills, as a CSS percentage of 0 through 100. */
function share(bytes: number, limit: number): string {
	const percent = Math.min(100, Math.max(0, (bytes / limit) * 100));
	return `${Number(percent.toFixed(1))}%`;
}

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
			label: translator.t("storage.usage.notes"),
			help: translator.t("storage.usage.notes.help"),
			bytes: usage.database.bytes,
			level: {
				bytes: usage.database.limit_bytes,
				text: translator.t("storage.usage.limit", {
					limit: formatStorage(translator, usage.database.limit_bytes),
				}),
			},
		},
		{
			label: translator.t("storage.usage.attachments"),
			help: translator.t("storage.usage.attachments.help"),
			bytes: usage.attachments.bytes,
			level: {
				bytes: usage.attachments.warning_bytes,
				text: translator.t("storage.usage.warning", {
					limit: formatStorage(translator, usage.attachments.warning_bytes),
				}),
			},
		},
		{
			label: translator.t("storage.usage.backups"),
			help: translator.t("storage.usage.backups.help"),
			bytes: usage.backups?.bytes ?? null,
			note: usage.backups
				? translator.plural("storage.usage.backups", usage.backups.count, {
						count: formatCount(usage.backups.count),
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
						use.bytes === null ? null : formatStorage(translator, use.bytes);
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
												"--vw-progress": share(use.bytes, use.level.bytes),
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
}

/**
 * The main card. It answers how much space a cleanup frees. While a cleanup runs it shows the
 * progress, and it has no action then. It has one primary action at most.
 */
function FreeCard(props: FreeCardProps): JSX.Element {
	const translator = useTranslator();
	const { preview, status, cleanup } = props.data;
	const id = "vw-free-title";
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
	if (status.delete_state === "unknown")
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
								{ count: formatCount(status.marked_count) },
							)}
						</p>
						<p class="vw-free-help">{translator.t("storage.stopped.do")}</p>
					</>
				) : null}
			</>,
		);
	if (status.phase !== "idle") {
		// Without the cleanup facts, the freed count is not known: the card shows no count.
		const freed = cleanup?.run?.freed_count ?? 0;
		const total = freed + status.marked_count;
		const progress =
			cleanup && status.phase === "deleting" && total > 0
				? translator.plural("storage.run.freed", total, {
						freed: formatCount(freed),
						count: formatCount(total),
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
							style={{ "--vw-progress": share(freed, total) }}
						>
							<i />
						</span>
					</>
				)}
				<p class="vw-free-help">
					{translator.t(
						status.failure === null ? "storage.run.self" : "storage.run.retry",
					)}
				</p>
			</>,
		);
	}
	const last = cleanup?.last ?? null;
	if (preview.count === 0)
		return frame(
			translator.t("storage.none.title"),
			<p class="vw-free-help">
				{!cleanup
					? translator.t("storage.none.nodata")
					: last === null
						? translator.t("storage.none.never")
						: translator.t("storage.last", {
								age: formatAge(translator, last.finished_at),
								bytes: formatBytes(translator, last.freed_bytes),
								files: translator.plural("storage.files", last.freed_count, {
									count: formatCount(last.freed_count),
								}),
							})}
			</p>,
		);
	return frame(
		translator.t("storage.free.value", {
			bytes: formatStorage(translator, preview.bytes),
		}),
		<>
			<p class="vw-free-sub">
				{translator.plural("storage.free.files", preview.count, {
					count: formatCount(preview.count),
				})}
			</p>
			<p class="vw-free-help">{translator.t("storage.free.what")}</p>
		</>,
		<Button
			class="vw-btn vw-btn--primary"
			blocked={props.changes.busy}
			onClick={props.onFree}
		>
			{translator.t("storage.free.action")}
		</Button>,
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
	const data = live.state.data;

	// Say the freed size when a cleanup that this screen showed ends.
	const wasRunning = useRef(false);
	const running = data ? data.status.phase !== "idle" : null;
	const lastFreed = data?.cleanup?.last?.freed_bytes;
	useEffect(() => {
		if (running === null) return;
		if (wasRunning.current && !running && lastFreed !== undefined)
			notify(
				translator.t("storage.done", {
					bytes: formatBytes(translator, lastFreed),
				}),
			);
		wasRunning.current = running;
	}, [running, lastFreed, notify, translator]);

	/**
	 * Send one cleanup request, then read the facts again. With `started`, the request starts a
	 * cleanup that the owner confirmed. Without it, the request runs the next step of a cleanup.
	 */
	const send = async (started: boolean) => {
		const result = await changes.run(started ? "free" : "step", () =>
			// A next step sends `continue`, so the service starts no cleanup when the one that
			// the owner saw ended after the last read.
			api.change(
				"/blob-gc",
				started ? {} : { continue: true },
				BlobGcStatusSchema,
			),
		);
		if (!result) return;
		if (result.ok) {
			setReview(null);
			if (started) notify(translator.t("storage.started"));
		}
		// After an unknown result, the change state reads the facts by itself.
		if (!result.ok && result.failure.kind === "unknown") return;
		await live.refresh();
	};

	/** Tell if facts still show what the owner read when the question opened. */
	const same = (facts: OwnerApiBlobGc | null, read: Review) =>
		facts !== null &&
		facts.status.phase === "idle" &&
		facts.status.delete_state === "idle" &&
		facts.preview.count === read.count &&
		facts.preview.bytes === read.bytes;

	return (
		<>
			<Heading
				title={translator.t("storage.title")}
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
							/>
							{review ? null : (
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
											count: formatCount(status.marked_count),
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
									{cleanup?.last ? (
										<>
											<dt>{translator.t("storage.details.last")}</dt>
											<dd>
												<Age at={cleanup.last.finished_at} />
											</dd>
										</>
									) : null}
								</dl>
								{active && !stopped ? (
									<div class="vw-actions vw-actions--start">
										<Button
											class="vw-btn vw-btn--outline"
											blocked={changes.busy}
											onClick={() => void send(false)}
										>
											{changes.pending === "step"
												? translator.t("common.working")
												: translator.t("storage.details.next")}
										</Button>
									</div>
								) : null}
								<p class="vw-note">{translator.t("storage.details.steps")}</p>
								<p class="vw-note">{translator.t("storage.details.safety")}</p>
							</details>
							{review ? (
								<ConfirmDialog
									title={translator.t("storage.confirm.title", {
										bytes: formatStorage(translator, review.bytes),
									})}
									body={translator.plural(
										"storage.confirm.removes",
										review.count,
										{ count: formatCount(review.count) },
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
										void send(true);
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
