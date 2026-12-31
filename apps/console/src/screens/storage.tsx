/**
 * Storage screen: the inventory of unreferenced blobs and the run of one bounded collection
 * batch.
 * @packageDocumentation
 */
import { useConsole } from "@console/context";
import { formatBytes, formatCount } from "@console/format";
import { useChanges, useLive } from "@console/hooks";
import { useTranslator } from "@console/i18n";
import {
	Button,
	Chip,
	Facts,
	FailureNotice,
	Heading,
	Loaded,
	Section,
} from "@console/ui";
import {
	type BlobGcStatus,
	BlobGcStatusSchema,
	OwnerApiBlobGcSchema,
} from "@vaultwire/protocol";
import type { JSX } from "preact";

/** Steps of a collection run, in order. */
const STEPS = ["inventory", "mark", "delete", "clear"] as const;

/** Step that a run phase is at. */
const PHASE_STEP: Readonly<
	Record<BlobGcStatus["phase"], (typeof STEPS)[number]>
> = { idle: "inventory", marking: "mark", deleting: "delete" };

/** The storage screen. */
export function StorageScreen(): JSX.Element {
	const { api, notify } = useConsole();
	const translator = useTranslator();
	const live = useLive("storage", (signal) =>
		api.read("/blob-gc", OwnerApiBlobGcSchema, signal),
	);
	const changes = useChanges(live, "blob-gc");

	/** Run one collection batch, then read the new inventory. */
	const collect = async () => {
		const result = await changes.run("collect", () =>
			api.change("/blob-gc", {}, BlobGcStatusSchema),
		);
		if (result?.ok)
			notify(
				translator.t("storage.done", {
					phase: translator.t(`storage.phase.${result.data.phase}`),
				}),
			);
		// After an unknown result, the change state reads the inventory by itself.
		if (result && !result.ok && result.failure.kind === "unknown") return;
		await live.refresh();
	};

	return (
		<>
			<Heading
				title={translator.t("storage.title")}
				lead={translator.t("storage.lead")}
				live={live}
			/>
			<Loaded live={live}>
				{({ preview, status }) => {
					const marked = {
						count: formatCount(status.marked_count),
						bytes: formatBytes(translator, status.marked_bytes),
					};
					return (
						<>
							<Facts
								label={translator.t("storage.observations")}
								facts={[
									{
										label: translator.t("storage.unreferenced"),
										value: formatCount(preview.count),
									},
									{
										label: translator.t("storage.reclaimable"),
										value: formatBytes(translator, preview.bytes),
									},
									{
										label: translator.t("storage.phase"),
										value: (
											<Chip tone="accent">
												{translator.t(`storage.phase.${status.phase}`)}
											</Chip>
										),
										note: translator.t("storage.marked", marked),
									},
								]}
							/>
							<Section title={translator.t("storage.run")}>
								<div class="vw-prose">
									<p>
										{translator.t("storage.dryRun", {
											count: formatCount(preview.count),
											bytes: formatBytes(translator, preview.bytes),
										})}
									</p>
								</div>
								<ol class="vw-steps" aria-label={translator.t("storage.steps")}>
									{STEPS.map((step) => (
										<li
											key={step}
											class="vw-step"
											aria-current={
												step === PHASE_STEP[status.phase] ? "step" : undefined
											}
										>
											{translator.t(`storage.step.${step}`)}
										</li>
									))}
								</ol>
								<div class="vw-prose">
									<p>{translator.t("storage.markedCounts", marked)}</p>
									{status.delete_state === "idle" ? null : (
										<p class="vw-notice vw-notice--warning">
											{translator.t(`storage.delete.${status.delete_state}`)}
										</p>
									)}
									<p>
										{translator.t(
											status.failure === null
												? "storage.failure.none"
												: "storage.failure.some",
										)}
									</p>
								</div>
								<FailureNotice
									failure={changes.failed?.failure ?? null}
									unverified={changes.unverified}
								/>
								<div class="vw-actions vw-actions--start">
									<Button
										class="vw-btn vw-btn--outline"
										blocked={changes.busy}
										onClick={() => void collect()}
									>
										{changes.pending
											? translator.t("common.working")
											: translator.t("storage.collect")}
									</Button>
								</div>
								<p class="vw-note">{translator.t("storage.batch")}</p>
							</Section>
							<Section title={translator.t("storage.safety")}>
								<p class="vw-note">{translator.t("storage.safety.body")}</p>
							</Section>
						</>
					);
				}}
			</Loaded>
		</>
	);
}
