/**
 * Memories screen: the memory records of one project or of general memory, and the deletion of
 * a selection after a preview that says what happens.
 * @packageDocumentation
 */
import { useConsole } from "@console/context";
import { formatUtcDateTime } from "@console/format";
import { useChanges, useLive } from "@console/hooks";
import { type Translator, useTranslator } from "@console/i18n";
import type { TextKey } from "@console/texts";
import {
	Button,
	Dialog,
	FailureNotice,
	FailureState,
	Heading,
	Link,
	Loaded,
} from "@console/ui";
import {
	MEMORY_RECORD_SELECTION_MAX,
	type OwnerApiMemoryRecords,
	OwnerApiMemoryRecordsSchema,
	type OwnerApiRecordSelection,
	OwnerApiRecordsDeletedSchema,
} from "@vaultwire/protocol";
import type { JSX } from "preact";
import { useState } from "preact/hooks";

/** Most records of one deletion. */
const SELECTION_MAX = MEMORY_RECORD_SELECTION_MAX;

/** One memory record of the API. */
type MemoryRecord = OwnerApiMemoryRecords["records"][number];

/** Text of a memory kind. A kind that the console does not know shows as the server names it. */
export function kindText(translator: Translator, kind: string): string {
	const key = `memory.kind.${kind}`;
	return translator.has(key) ? translator.t(key as TextKey) : kind;
}

/** The stored text of one record. It is what an agent reads, so it shows as it is. */
function RecordText({ record }: { record: MemoryRecord }): JSX.Element {
	const translator = useTranslator();
	return (
		<span class="vw-record-copy">
			<b>
				<bdi>{record.condition}</bdi>
			</b>
			<bdi>{record.learning}</bdi>
			<small>
				<bdi>
					{translator.t("records.meta", {
						kind: kindText(translator, record.kind),
						time: formatUtcDateTime(translator, record.learned_at),
						writer: record.writer,
					})}
				</bdi>
			</small>
		</span>
	);
}

/** The memories screen of one scope. */
export function RecordsScreen({ scope }: { scope: string | undefined }) {
	const { api, notify } = useConsole();
	const translator = useTranslator();
	const live = useLive(`records:${scope ?? ""}`, (signal) =>
		api.read(
			`/memory/records?scope=${encodeURIComponent(scope ?? "")}`,
			OwnerApiMemoryRecordsSchema,
			signal,
		),
	);
	const changes = useChanges(live, `records:${scope ?? ""}`);
	const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
	const [preview, setPreview] = useState<OwnerApiMemoryRecords | null>(null);
	const view = live.state.data;
	const chosen = (view?.records ?? []).filter((record) =>
		selected.has(record.memory_id),
	);

	/** Body of a preview or a deletion: the scope, the epoch and the exact record revisions. */
	const selection = (
		records: readonly MemoryRecord[],
		epoch: string,
	): OwnerApiRecordSelection => ({
		scope: (scope ?? "") as OwnerApiRecordSelection["scope"],
		epoch,
		items: records.map((record) => ({
			memory_id: record.memory_id,
			ledger_rev: record.ledger_rev,
		})),
	});

	/** Ask the server what the selection holds now. Nothing changes. */
	const askPreview = async () => {
		if (!view) return;
		const result = await changes.run("preview", () =>
			api.change(
				"/memory/records/preview",
				selection(chosen, view.epoch),
				OwnerApiMemoryRecordsSchema,
			),
		);
		if (result?.ok) setPreview(result.data);
		else await live.refresh();
	};

	/** Delete the records of the preview, at the revisions that the preview showed. */
	const remove = async () => {
		if (!preview) return;
		const result = await changes.run("delete", () =>
			api.change(
				"/memory/records/delete",
				selection(preview.records, preview.epoch),
				OwnerApiRecordsDeletedSchema,
			),
		);
		if (!result) return;
		if (result.ok) {
			notify(translator.plural("records.deleted", result.data.deleted));
			setSelected(new Set());
		} else if (result.failure.kind !== "refused") {
			// The request did not get an answer, so the preview stays for one more try.
			return;
		}
		// After a refusal, the list shows the current memories and the notice says why.
		setPreview(null);
		await live.refresh();
	};

	/** Add a record to the selection, or take it out. */
	const toggle = (memoryId: string) => {
		const next = new Set(selected);
		if (!next.delete(memoryId)) next.add(memoryId);
		setSelected(next);
	};

	// The preview shows records at exact revisions. When the list no longer has one of them at
	// that revision, the owner did not read what a deletion would now act on.
	const moved =
		preview !== null &&
		view !== null &&
		changes.pending !== "delete" &&
		(view.epoch !== preview.epoch ||
			view.suspended ||
			preview.records.some(
				(record) =>
					!view.records.some(
						(current) =>
							current.memory_id === record.memory_id &&
							current.ledger_rev === record.ledger_rev,
					),
			));
	const failure = live.state.failure;
	const missing =
		view === null && failure?.kind === "refused" && failure.status === 404;
	return (
		<>
			<p class="vw-crumbs">
				<Link route={{ screen: "memory" }} class="vw-btn vw-btn--link">
					{translator.t("records.back")}
				</Link>
			</p>
			<Heading
				title={translator.t("records.title")}
				lead={
					view
						? translator.plural("records.count", view.records.length, {
								label: view.label,
							})
						: undefined
				}
				live={live}
			/>
			{missing && failure ? (
				<FailureState
					failure={failure}
					retry={() => void live.refresh()}
					loading={live.state.loading}
				/>
			) : (
				<Loaded live={live}>
					{(data) => (
						<>
							{data.suspended ? (
								<p class="vw-notice vw-notice--warning" role="status">
									{translator.t("records.suspended")}
								</p>
							) : null}
							{data.complete ? null : (
								<p class="vw-notice" role="status">
									{translator.t("records.incomplete")}
								</p>
							)}
							{data.suppressed > 0 ? (
								<p class="vw-notice" role="status">
									{translator.plural("records.suppressed", data.suppressed)}
								</p>
							) : null}
							{preview === null ? (
								<FailureNotice
									failure={changes.failed?.failure ?? null}
									unverified={changes.unverified}
								/>
							) : null}
							<p class="vw-note">
								{translator.t("records.reads")}
								{data.records.length > SELECTION_MAX
									? ` ${translator.t("records.limit")}`
									: ""}
							</p>
							{data.records.length === 0 ? (
								<p class="vw-empty">{translator.t("records.empty")}</p>
							) : (
								<ul class="vw-records">
									{data.records.map((record) => (
										<li key={record.memory_id} class="vw-record">
											{data.suspended ? (
												<RecordText record={record} />
											) : (
												<label class="vw-record-choice">
													<input
														type="checkbox"
														class="vw-check"
														checked={selected.has(record.memory_id)}
														onChange={() => toggle(record.memory_id)}
													/>
													<RecordText record={record} />
												</label>
											)}
										</li>
									))}
								</ul>
							)}
							{data.suspended || data.records.length === 0 ? null : (
								<div class="vw-actionbar">
									<span aria-live="polite">
										{translator.plural("records.selected", chosen.length)}
									</span>
									<Button
										class="vw-btn vw-btn--danger"
										blocked={
											chosen.length === 0 ||
											chosen.length > SELECTION_MAX ||
											changes.busy
										}
										onClick={() => void askPreview()}
									>
										{changes.pending === "preview"
											? translator.t("common.working")
											: translator.t("records.preview")}
									</Button>
								</div>
							)}
						</>
					)}
				</Loaded>
			)}
			{preview ? (
				<Dialog
					wide
					title={translator.plural(
						"records.delete.title",
						preview.records.length,
					)}
					onClose={() => {
						setPreview(null);
						changes.clear();
					}}
				>
					<p class="vw-muted">
						<bdi>{preview.label}</bdi>
					</p>
					<h3 class="vw-h3 vw-subhead">
						{translator.t("records.delete.selected")}
					</h3>
					<ul class="vw-records">
						{preview.records.map((record) => (
							<li key={record.memory_id} class="vw-record">
								<RecordText record={record} />
							</li>
						))}
					</ul>
					<h3 class="vw-h3 vw-subhead">
						{translator.t("records.delete.effects")}
					</h3>
					<ul class="vw-list vw-list--marks">
						<li>{translator.t("records.delete.effect1")}</li>
						<li>{translator.t("records.delete.effect2")}</li>
						<li>{translator.t("records.delete.effect3")}</li>
						<li>{translator.t("records.delete.effect4")}</li>
					</ul>
					<FailureNotice
						failure={changes.failed?.failure ?? null}
						unverified={changes.unverified}
					/>
					{moved ? (
						<p class="vw-notice vw-notice--warning" role="alert">
							{translator.t("records.review.changed")}
						</p>
					) : null}
					<div class="vw-actions">
						<button
							type="button"
							class="vw-btn vw-btn--outline"
							onClick={() => {
								setPreview(null);
								changes.clear();
							}}
						>
							{translator.t(moved ? "common.close" : "common.cancel")}
						</button>
						{moved ? null : (
							<Button
								class="vw-btn vw-btn--danger"
								blocked={changes.busy}
								onClick={() => void remove()}
							>
								{changes.pending === "delete"
									? translator.t("common.working")
									: translator.plural(
											"records.delete.confirm",
											preview.records.length,
											{ label: preview.label },
										)}
							</Button>
						)}
					</div>
				</Dialog>
			) : null}
		</>
	);
}
