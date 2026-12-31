/**
 * Memories screen: the memory records of one project or of general memory as a list whose rows
 * open the full record in a detail window, and the deletion of a selection after a preview that
 * says what happens. The read gives each record of the scope, so the list has no pages.
 * @packageDocumentation
 */
import { useConsole } from "@console/context";
import { formatAge, formatUtcDateTime } from "@console/format";
import { useChanges, useLive } from "@console/hooks";
import { type Translator, useTranslator } from "@console/i18n";
import type { Route } from "@console/router";
import type { TextKey } from "@console/texts";
import {
	Age,
	Button,
	Dialog,
	FailureNotice,
	FailureState,
	findRow,
	Heading,
	Link,
	Loaded,
	Row,
	screenTitle,
	TableArea,
} from "@console/ui";
import {
	MEMORY_RECORD_SELECTION_MAX,
	type OwnerApiMemoryRecords,
	OwnerApiMemoryRecordsSchema,
	type OwnerApiRecordSelection,
	OwnerApiRecordsDeletedSchema,
} from "@vaultwire/protocol";
import type { JSX } from "preact";
import { useRef, useState } from "preact/hooks";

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

/** Properties of the detail window of one record. */
interface RecordDetailProps {
	/** The record of the newest list. `null` when the list does not have it. */
	record: MemoryRecord | null;
	/** Sentence for a record that the list does not have. */
	absent: string;
	/** True while the record is in the selection for a deletion. */
	selected: boolean;
	/** Add the record to the selection, or take it out. `null` when the scope allows no deletion. */
	toggle: (() => void) | null;
	/** Close the window. */
	onClose(): void;
	/** Find the element that gets the focus after the window leaves. */
	restore(): HTMLElement | null;
}

/**
 * The detail window of one record: its full stored text and its facts. It changes nothing by
 * itself. Its one control adds the record to the selection, and the deletion still needs the
 * preview. A record that left the list shows no old text.
 */
function RecordDetail(props: RecordDetailProps): JSX.Element {
	const translator = useTranslator();
	const { record } = props;
	return (
		<Dialog
			detail
			title={record?.condition ?? translator.t("records.column.memory")}
			name={record ? <bdi>{record.condition}</bdi> : undefined}
			onClose={props.onClose}
			restore={props.restore}
		>
			{record ? (
				<>
					<p class="vw-record-text">
						<bdi>{record.learning}</bdi>
					</p>
					<dl class="vw-pairs">
						<dt>{translator.t("records.column.kind")}</dt>
						<dd>{kindText(translator, record.kind)}</dd>
						<dt>{translator.t("records.column.learned")}</dt>
						<dd>
							<Age at={record.learned_at} />
						</dd>
						<dt>{translator.t("records.column.writer")}</dt>
						<dd>
							<bdi>{record.writer}</bdi>
						</dd>
						<dt>{translator.t("records.column.id")}</dt>
						<dd class="vw-mono">{record.memory_id}</dd>
					</dl>
					{props.toggle ? (
						<div class="vw-actions vw-actions--start">
							<Button class="vw-btn vw-btn--outline" onClick={props.toggle}>
								{translator.t(
									props.selected
										? "records.detail.unselect"
										: "records.detail.select",
								)}
							</Button>
						</div>
					) : null}
				</>
			) : (
				<p class="vw-notice" role="status">
					{props.absent}
				</p>
			)}
		</Dialog>
	);
}

/** Route of the memories screen. */
type RecordsRoute = Extract<Route, { screen: "records" }>;

/**
 * The memories screen of one scope. The route names the scope, and the record whose detail is
 * open. The detail shows the record of the newest list, so it never shows text that the list no
 * longer has.
 */
export function RecordsScreen({ route }: { route: RecordsRoute }) {
	const { api, navigate, notify } = useConsole();
	const translator = useTranslator();
	const { scope, record: openId } = route;
	const listRoute: RecordsRoute = { screen: "records", scope };
	/**
	 * Close the detail. A detail that opened from the list goes back to the list entry of the
	 * history, so Back does not open it again. A detail from a direct URL replaces its entry.
	 */
	const close = () => {
		if ((history.state as { opened?: boolean } | null)?.opened) history.back();
		else navigate(listRoute, { replace: true });
	};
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
	// The ids that a list of this screen showed. An id that no list showed is not a record that
	// left: the URL can name a record of another scope.
	const seen = useRef(new Set<string>());
	for (const record of view?.records ?? []) seen.current.add(record.memory_id);
	/** Copy the project id, and say the result. A browser can refuse the copy. */
	const copyId = async () => {
		try {
			await navigator.clipboard.writeText(scope ?? "");
			notify(translator.t("records.project.copied"));
		} catch {
			notify(translator.t("records.project.refused"));
		}
	};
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
			{view && scope !== "general" ? (
				<p class="vw-idline">
					<span class="vw-muted">{translator.t("records.project.id")}</span>
					<code class="vw-mono">{scope}</code>
					<Button
						class="vw-btn vw-btn--link"
						aria-label={translator.t("records.project.copy.label")}
						onClick={() => void copyId()}
					>
						{translator.t("records.project.copy")}
					</Button>
				</p>
			) : null}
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
								<TableArea plain label={translator.t("records.title")}>
									<table
										class={`vw-table vw-table--rows${data.suspended ? " vw-table--plain" : ""}`}
									>
										<thead>
											<tr>
												<th scope="col">
													{translator.t("records.column.memory")}
												</th>
												<th scope="col">
													{translator.t("records.column.kind")}
												</th>
												<th scope="col">
													{translator.t("records.column.learned")}
												</th>
												<th scope="col">
													{translator.t("records.column.writer")}
												</th>
											</tr>
										</thead>
										<tbody>
											{data.records.map((record) => {
												const detail: RecordsRoute = {
													...listRoute,
													record: record.memory_id,
												};
												// A second detail replaces the first one and keeps what the entry
												// was: a detail from the list, or one of a direct link.
												const opened =
													openId === undefined ||
													(history.state as { opened?: boolean } | null)
														?.opened === true;
												const replace = openId !== undefined;
												const isOpen = record.memory_id === openId;
												return (
													<Row
														key={record.memory_id}
														id={record.memory_id}
														selected={isOpen}
														onOpen={() => navigate(detail, { opened, replace })}
													>
														<th scope="row" class="vw-cell-head">
															<span class="vw-cell-title vw-cell-title--top">
																{data.suspended ? null : (
																	// The label gives the small control a touch target of 44 px.
																	<label class="vw-pick">
																		<input
																			type="checkbox"
																			class="vw-check"
																			aria-label={translator.t(
																				"records.select",
																				{
																					condition: record.condition,
																				},
																			)}
																			checked={selected.has(record.memory_id)}
																			onChange={() => toggle(record.memory_id)}
																		/>
																	</label>
																)}
																<span class="vw-cell-main">
																	<Link
																		route={detail}
																		class="vw-row-link"
																		current={isOpen ? "true" : undefined}
																		skipTab
																		opened={opened}
																		replace={replace}
																	>
																		<bdi>{record.condition}</bdi>
																	</Link>
																	<span class="vw-only-desk vw-clamp">
																		<bdi>{record.learning}</bdi>
																	</span>
																</span>
															</span>
														</th>
														<td class="vw-fact">
															<span class="vw-cell-label">
																{`${translator.t("records.column.kind")}: `}
															</span>
															{kindText(translator, record.kind)}
														</td>
														<td class="vw-fact vw-when">
															<span class="vw-cell-label">
																{`${translator.t("records.column.learned")}: `}
															</span>
															<span class="vw-only-desk">
																{formatUtcDateTime(
																	translator,
																	record.learned_at,
																)}
															</span>
															<span class="vw-only-phone">
																{formatAge(translator, record.learned_at)}
															</span>
														</td>
														<td class="vw-fact vw-fact--fill">
															<span class="vw-cell-label">
																{`${translator.t("records.column.writer")}: `}
															</span>
															<bdi>{record.writer}</bdi>
														</td>
													</Row>
												);
											})}
										</tbody>
									</table>
								</TableArea>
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
							{openId === undefined ? null : (
								<RecordDetail
									record={
										data.records.find(
											(record) => record.memory_id === openId,
										) ?? null
									}
									absent={translator.t(
										seen.current.has(openId)
											? "records.detail.gone"
											: scope === "general"
												? "records.detail.absent.general"
												: "records.detail.absent.project",
									)}
									selected={selected.has(openId)}
									toggle={data.suspended ? null : () => toggle(openId)}
									onClose={close}
									restore={() => findRow(openId) ?? screenTitle()}
								/>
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
