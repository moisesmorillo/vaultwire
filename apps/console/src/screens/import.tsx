/**
 * Import screen: the staged items of one project. The owner selects items and a destination for
 * each, reads the preview of the effects, then publishes. A staged item is not memory before the
 * owner publishes it.
 * @packageDocumentation
 */
import { useConsole } from "@console/context";
import { formatUtcDateTime } from "@console/format";
import { useChanges, useLive } from "@console/hooks";
import { useTranslator } from "@console/i18n";
import { kindText } from "@console/screens/records";
import {
	Button,
	FailureNotice,
	FailureState,
	Heading,
	Link,
	Loaded,
} from "@console/ui";
import {
	MEMORY_IMPORT_SELECTION_MAX,
	OwnerApiImportResultSchema,
	type OwnerApiMemoryImport,
	OwnerApiMemoryImportSchema,
} from "@vaultwire/protocol";
import type { JSX } from "preact";
import { useState } from "preact/hooks";

/** Most items of one import. */
const SELECTION_MAX = MEMORY_IMPORT_SELECTION_MAX;

/** Where a staged item goes. */
const DESTINATIONS = ["project", "general", "discard"] as const;

/** One destination of a staged item. */
type Destination = (typeof DESTINATIONS)[number];

/** One staged item of the API. */
type ImportItem = OwnerApiMemoryImport["items"][number];

/** Tell if a value is a destination. The agent hint is free text from the server. */
function isDestination(value: string): value is Destination {
	return DESTINATIONS.some((destination) => destination === value);
}

/** The stored text and the origin facts of one staged item. */
function ItemText({ item }: { item: ImportItem }): JSX.Element {
	const translator = useTranslator();
	return (
		<span class="vw-record-copy">
			<b>
				<bdi>{item.condition}</bdi>
			</b>
			<bdi>{item.learning}</bdi>
			<small>
				<bdi>
					{translator.t("import.meta", {
						kind: kindText(translator, item.kind),
						origin: item.origin,
						hint: isDestination(item.hint)
							? translator.t(`import.destination.${item.hint}`)
							: item.hint,
						client: item.client,
						time: formatUtcDateTime(translator, item.expires_at),
					})}
				</bdi>
			</small>
		</span>
	);
}

/** The import screen of one project. */
export function ImportScreen({ project }: { project: string | undefined }) {
	const { api, notify } = useConsole();
	const translator = useTranslator();
	const live = useLive(`import:${project ?? ""}`, (signal) =>
		api.read(
			`/memory/import?project=${encodeURIComponent(project ?? "")}`,
			OwnerApiMemoryImportSchema,
			signal,
		),
	);
	const changes = useChanges(live, `import:${project ?? ""}`);
	const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
	const [destinations, setDestinations] = useState<
		Readonly<Record<string, Destination>>
	>({});
	const [preview, setPreview] = useState<OwnerApiMemoryImport | null>(null);
	const [general, setGeneral] = useState(false);
	const view = live.state.data;

	/** Destination of an item: the choice of the owner, else the hint of the agent. */
	const destinationOf = (item: ImportItem): Destination =>
		destinations[item.id] ?? (isDestination(item.hint) ? item.hint : "project");
	const chosen = (view?.items ?? []).filter((item) => selected.has(item.id));

	/** Ask the server for the effect of each selected item. Nothing changes. */
	const askPreview = async () => {
		if (!view) return;
		const result = await changes.run("preview", () =>
			api.change(
				"/memory/import/preview",
				{
					project: view.project,
					epoch: view.epoch,
					items: chosen.map((item) => ({
						id: item.id,
						destination: destinationOf(item),
					})),
				},
				OwnerApiMemoryImportSchema,
			),
		);
		if (result?.ok) {
			setGeneral(false);
			setPreview(result.data);
		} else await live.refresh();
	};

	/** Publish the preview. The binding makes the server refuse a selection that changed. */
	const publish = async () => {
		if (!preview || moved) return;
		const needsGeneral = preview.items.some(
			(item) => item.choice?.destination === "general",
		);
		const result = await changes.run("publish", () =>
			api.change(
				"/memory/import/publish",
				{
					project: preview.project,
					epoch: preview.epoch,
					items: preview.items.map((item) => ({
						id: item.id,
						destination: item.choice?.destination ?? "discard",
					})),
					binding: preview.binding,
					...(needsGeneral ? { confirm_general: general } : {}),
				},
				OwnerApiImportResultSchema,
			),
		);
		if (!result) return;
		if (result.ok) {
			const { counts } = result.data;
			notify(
				translator.t("import.published", {
					project: counts.published_project,
					general: counts.published_general,
					duplicate: counts.duplicate,
					retired: counts.retired,
					discarded: counts.discarded,
				}),
			);
			setSelected(new Set());
		} else if (result.failure.kind !== "refused") {
			// The request did not get an answer, so the preview stays for one more try.
			return;
		}
		// After a refusal, the list shows the current items and the notice says why.
		setPreview(null);
		await live.refresh();
	};

	/** Add an item to the selection, or take it out. */
	const toggle = (id: string) => {
		const next = new Set(selected);
		if (!next.delete(id)) next.add(id);
		setSelected(next);
	};

	// The preview shows staged items and their effects. When the list no longer has one of
	// them, or the vault epoch moved, the owner did not read what a publication would now do.
	const moved =
		preview !== null &&
		view !== null &&
		changes.pending !== "publish" &&
		(view.epoch !== preview.epoch ||
			preview.items.some(
				(item) => !view.items.some((current) => current.id === item.id),
			));
	const failure = live.state.failure;
	const suspended =
		failure?.kind === "refused" && failure.code === "import_suspended";
	// A refusal of the read says that no list exists for the owner to act on.
	const refusedRead =
		failure?.kind === "refused" &&
		(suspended || (view === null && failure.status === 404));
	const needsGeneral =
		preview?.items.some((item) => item.choice?.destination === "general") ??
		false;
	return (
		<>
			<p class="vw-crumbs">
				<Link
					route={{ screen: "memory", tab: "import" }}
					class="vw-btn vw-btn--link"
				>
					{translator.t("records.back")}
				</Link>
			</p>
			<Heading
				key={preview ? "preview" : "list"}
				focus={preview !== null}
				title={translator.t(preview ? "import.preview.title" : "import.title")}
				lead={view?.label}
				live={live}
			/>
			{refusedRead && failure ? (
				<FailureState
					failure={failure}
					retry={() => void live.refresh()}
					loading={live.state.loading}
				>
					{suspended ? (
						<Link route={{ screen: "memory" }} class="vw-btn vw-btn--outline">
							{translator.t("import.suspended.memory")}
						</Link>
					) : null}
				</FailureState>
			) : preview ? (
				<form
					onSubmit={(event) => {
						event.preventDefault();
						void publish();
					}}
				>
					<ul class="vw-records">
						{preview.items.map((item) => (
							<li key={item.id} class="vw-record vw-record--stack">
								<ItemText item={item} />
								{item.choice ? (
									<p>
										{translator.t(
											`import.destination.${item.choice.destination}`,
										)}
										: {translator.t(`import.effect.${item.choice.effect}`)}
									</p>
								) : null}
							</li>
						))}
					</ul>
					<FailureNotice
						failure={changes.failed?.failure ?? null}
						unverified={changes.unverified}
					/>
					{moved ? (
						<p class="vw-notice vw-notice--warning" role="alert">
							{translator.t("import.review.changed")}
						</p>
					) : null}
					{needsGeneral && !moved ? (
						<label class="vw-row vw-confirm">
							<input
								type="checkbox"
								class="vw-check"
								required
								checked={general}
								onChange={(event) => setGeneral(event.currentTarget.checked)}
							/>
							{translator.t("import.confirmGeneral")}
						</label>
					) : null}
					<div class="vw-actions vw-actions--start">
						{moved ? null : (
							<Button
								type="submit"
								class="vw-btn vw-btn--primary"
								blocked={changes.busy}
							>
								{changes.pending === "publish"
									? translator.t("common.working")
									: translator.t("import.confirm")}
							</Button>
						)}
						<button
							type="button"
							class="vw-btn vw-btn--outline"
							onClick={() => {
								setPreview(null);
								changes.clear();
							}}
						>
							{translator.t("import.back")}
						</button>
					</div>
				</form>
			) : (
				<Loaded live={live}>
					{(data) => (
						<>
							<FailureNotice
								failure={changes.failed?.failure ?? null}
								unverified={changes.unverified}
							/>
							{data.more > 0 ? (
								<p class="vw-note">
									{translator.t("import.more", { count: data.more })}
								</p>
							) : null}
							{data.items.length === 0 ? (
								<p class="vw-empty">{translator.t("import.empty")}</p>
							) : (
								<>
									<ul class="vw-records">
										{data.items.map((item) => (
											<li key={item.id} class="vw-record vw-record--stack">
												<label class="vw-record-choice">
													<input
														type="checkbox"
														class="vw-check"
														checked={selected.has(item.id)}
														onChange={() => toggle(item.id)}
													/>
													<ItemText item={item} />
												</label>
												<label class="vw-row vw-record-side">
													<span class="vw-muted">
														{translator.t("import.destination")}
													</span>
													<select
														class="vw-select"
														aria-label={translator.t("import.destination.for", {
															condition: item.condition,
														})}
														value={destinationOf(item)}
														onChange={(event) => {
															const { value } = event.currentTarget;
															if (isDestination(value))
																setDestinations({
																	...destinations,
																	[item.id]: value,
																});
														}}
													>
														{DESTINATIONS.map((destination) => (
															<option key={destination} value={destination}>
																{translator.t(
																	`import.destination.${destination}`,
																)}
															</option>
														))}
													</select>
												</label>
											</li>
										))}
									</ul>
									<div class="vw-actionbar">
										<span aria-live="polite">
											{translator.plural("import.selected", chosen.length)}
										</span>
										<Button
											class="vw-btn vw-btn--primary"
											blocked={
												chosen.length === 0 ||
												chosen.length > SELECTION_MAX ||
												changes.busy
											}
											onClick={() => void askPreview()}
										>
											{changes.pending === "preview"
												? translator.t("common.working")
												: translator.t("import.preview")}
										</Button>
									</div>
								</>
							)}
						</>
					)}
				</Loaded>
			)}
		</>
	);
}
