import type {
	SyncCapacity,
	SyncStatusProjection,
} from "@plugin/sync/sync-status";
import {
	captureFocusId,
	createActionButton,
	createElement,
	createIcon,
	restoreFocus,
} from "@plugin/ui/dom";
import {
	createPluginText,
	type PluginText,
	type TextKey,
} from "@plugin/ui/texts";
import { DEFAULT_LOCALE_ID, type IconName } from "@vaultwire/ui";

/** Keyboard actions the status panel can request from its lifecycle owner. */
export interface SyncStatusActions {
	/** Starts one immediate serialized recovery and sync cycle. */
	syncNow(): void;
	/** Fences polling and effect admission while retaining queued event intent. */
	pause(): void;
	/** Waits for prior work and resumes queued event intent and recovery. */
	resume(): void;
	/** Starts browser authorization for a revoked or disconnected device. */
	reconnect(): void;
	/** Opens a local path without changing its synchronization authority. */
	openPath(path: string): void;
	/** Lists too-large in-scope paths only after the owner asks to see them. */
	unsupportedFiles(): string[];
	/** Lists excluded vault paths only after the owner asks to see them. */
	excludedFiles(): string[];
	/** Transfers one exact durable observation into the outgoing operation queue. */
	confirmCoexistence(id: string): void;
	/** Clears one decision without changing the server or unavailable-path state. */
	keepServerState(id: string): void;
	/** Requests durable removal of one exact attention item. */
	dismissAttention(key: string): void;
	/** Requests durable removal of exact informational attention reasons only. */
	dismissInformationalAttention(): void;
}

/** One projected sync state, as {@link SyncStatusProjection} names it. */
type SyncState = SyncStatusProjection["state"];

/** How the hero shows one sync state. */
interface StateView {
	/** Catalog key of the state name that the owner reads. */
	label: TextKey;
	/** Icon inside the dial. */
	icon: IconName;
	/** State classes of the dial. An empty string gives the neutral dial. */
	dial: string;
}

/**
 * Presentation of each sync state. The dial turns only while a cycle runs. It never shows a
 * percentage, because the plugin has no measured progress.
 */
const STATE_VIEWS: Record<SyncState, StateView> = {
	settled: { label: "stateSettled", icon: "check", dial: "" },
	syncing: { label: "stateSyncing", icon: "activity", dial: "is-live is-busy" },
	pending: { label: "statePending", icon: "activity", dial: "" },
	paused: { label: "statePaused", icon: "pause", dial: "" },
	attention: { label: "stateAttention", icon: "alert", dial: "is-warning" },
	disconnected: { label: "stateDisconnected", icon: "key", dial: "" },
	revoked: { label: "stateRevoked", icon: "key", dial: "is-danger" },
	"backup failed": {
		label: "stateBackupFailed",
		icon: "alert",
		dial: "is-warning",
	},
};

/** The two file categories that the owner can list on request. */
type FileListKind = "unsupported" | "excluded";

/**
 * States in which sync runs or can run without an owner decision. Only in these states can the
 * panel say that nothing needs attention.
 */
const CALM_STATES: ReadonlySet<SyncState> = new Set([
	"settled",
	"syncing",
	"pending",
]);

/** The three capacity lines of the panel, in display order. */
type CapacityKind = "database" | "attachments" | "files";

/** How one server attention code shows in the notices and in the capacity lines. */
interface CapacityCodeView {
	/** Catalog key of the one sentence that names the problem in a notice. */
	sentence: TextKey;
	/** Lines that the code puts in a state. */
	lines: readonly CapacityKind[];
	/** `danger` when the server refuses changes, `warning` when it still accepts them. */
	level: "warning" | "danger";
}

/**
 * Presentation of each capacity attention code of the server summary. The owner reads the
 * sentence, never the code. Only these codes put a line in a warning state. The panel never
 * compares a use with a limit to decide a state, because the server owns the thresholds. The
 * server sends `capacity_exceeded` for a full database and for a full file count without
 * telling which, so both limited lines show it and its sentence names both. A code that this
 * version does not know changes no line. It shows as one general sentence.
 */
const CAPACITY_CODE_VIEWS: Readonly<Record<string, CapacityCodeView>> = {
	storage_high: {
		sentence: "capacityStorageHigh",
		lines: ["database"],
		level: "warning",
	},
	capacity_exceeded: {
		sentence: "capacityLimitReached",
		lines: ["database", "files"],
		level: "danger",
	},
	history_reduced: {
		sentence: "capacityHistoryReduced",
		lines: ["database"],
		level: "warning",
	},
	blob_storage_high: {
		sentence: "capacityAttachmentsHigh",
		lines: ["attachments"],
		level: "warning",
	},
};

/** Gives the presentation of one attention code, or null for a code that this version does not know. */
function capacityCodeView(code: string): CapacityCodeView | null {
	return Object.hasOwn(CAPACITY_CODE_VIEWS, code)
		? (CAPACITY_CODE_VIEWS[code] ?? null)
		: null;
}

/**
 * Catalog key of the note below the database line, or null without one. A notice already names
 * the problem, so the note says only what comes next: at the limit the server refuses each
 * change but a deletion. The note shows one time, also when both codes are present.
 */
function capacityNote(codes: readonly string[]): TextKey | null {
	if (codes.includes("capacity_exceeded")) return "capacityNoteOnlyDeletions";
	if (codes.includes("storage_high")) return "capacityNoteNearLimit";
	return null;
}

/** One capacity line before it becomes elements. */
interface CapacityLine {
	/** Identity of the line, for its state and for the `data-capacity` attribute. */
	kind: CapacityKind;
	/** Catalog key of the plain name of what the line measures. */
	label: TextKey;
	/** Text of the use, with the limit when the server gives one. */
	value: string;
	/** Use and limit in one unit for the bar, or null when the server gives no limit. */
	bar: { used: number; limit: number } | null;
}

/** One relative time of the last render that {@link SyncStatusPanel.refreshTimes} keeps current. */
interface ShownTime {
	/** Element that holds the relative text. */
	element: HTMLElement;
	/** The time that the element shows, in epoch milliseconds. */
	at: number;
}

/** Tells if the device must authorize again before it can sync. */
function needsReconnect(state: SyncState): boolean {
	return state === "revoked" || state === "disconnected";
}

/**
 * Renders the sync state as plain text and labelled actions. It owns no sync effect: each
 * control only calls one action of its lifecycle owner. One instance serves one settings tab,
 * so the open file lists survive each status refresh.
 */
export class SyncStatusPanel {
	/** Open file lists and the paths that each showed when the owner opened it. */
	private readonly openLists = new Map<FileListKind, readonly string[]>();
	/** List element of each file list of the last render, to read its scroll position. */
	private readonly listElements = new Map<FileListKind, HTMLElement>();
	/** Relative times of the last render. See {@link refreshTimes}. */
	private shownTimes: ShownTime[] = [];

	/**
	 * Creates no host resources until a render receives an Obsidian-owned element. `text`
	 * selects the language. Without it the panel uses English. `now` gives the device time in
	 * epoch milliseconds for the relative times. The panel starts no timer: its owner calls
	 * {@link refreshTimes} while the panel is open.
	 */
	constructor(
		private readonly actions: SyncStatusActions,
		private readonly text: PluginText = createPluginText(DEFAULT_LOCALE_ID),
		private readonly now: () => number = Date.now,
	) {}

	/** Language of the texts that this panel renders. */
	get locale(): PluginText["locale"] {
		return this.text.locale;
	}

	/** Name of the projected state in the panel language, for the hero and for announcements. */
	describeState(status: SyncStatusProjection): string {
		return this.text.t(STATE_VIEWS[status.state].label);
	}

	/**
	 * Writes the current relative text, such as "3 minutes ago", into each time of the last
	 * render. It changes text only, so the focus, the scroll position and the open lists stay.
	 */
	refreshTimes(): void {
		const now = this.now();
		for (const { element, at } of this.shownTimes) {
			const text = this.text.relativeTime(at, now);
			// A write of the same text would still replace the node that a screen reader reads.
			if (element.textContent !== text) element.textContent = text;
		}
	}

	/**
	 * Replaces the hero content: dial, state name, device name, then Pause or Resume, Sync now
	 * and, for a revoked or disconnected device, Reconnect. Sync now is always enabled. One
	 * action is the filled primary action: Reconnect when the device needs it, Resume while
	 * paused, because Sync now does nothing then, and Sync now in each other state. The focused
	 * action keeps the focus, also when Pause becomes Resume.
	 */
	renderHero(
		container: HTMLElement,
		status: SyncStatusProjection,
		deviceName: string,
	): void {
		const { t } = this.text;
		const focusId = captureFocusId(container);
		const view = STATE_VIEWS[status.state];
		container.replaceChildren();
		container.setAttribute("data-state", status.state);
		const dial = createElement("div", `vw-dial ${view.dial}`.trim());
		dial.append(createIcon(view.icon));
		const copy = createElement("div", "vw-hero-copy");
		copy.append(
			createElement("h3", "vw-h3", this.describeState(status)),
			createElement("small", "", deviceName),
		);
		const lead = createElement("div", "vw-row");
		lead.append(dial, copy);
		const paused = status.state === "paused";
		const reconnect = needsReconnect(status.state);
		const actions = createElement("div", "vw-actions");
		actions.append(
			createActionButton({
				label: t(paused ? "resume" : "pause"),
				focusId: "pause-resume",
				className:
					paused && !reconnect
						? "vw-btn vw-btn--primary"
						: "vw-btn vw-btn--outline",
				onClick: () => (paused ? this.actions.resume() : this.actions.pause()),
			}),
			createActionButton({
				label: t("syncNow"),
				focusId: "sync-now",
				className:
					reconnect || paused
						? "vw-btn vw-btn--outline"
						: "vw-btn vw-btn--primary",
				onClick: () => this.actions.syncNow(),
			}),
		);
		if (reconnect)
			actions.append(
				createActionButton({
					label: t("reconnect"),
					focusId: "reconnect",
					className: "vw-btn vw-btn--primary",
					onClick: () => this.actions.reconnect(),
				}),
			);
		const layout = createElement("div", "vw-between");
		layout.append(lead, actions);
		container.append(layout);
		restoreFocus(container, focusId);
	}

	/**
	 * Replaces the detail content: failures and warnings, coexistence confirmations, attention
	 * items, pending files, capacity, server facts and the two file lists. The focused action keeps the
	 * focus, and an open file list stays open with the paths and the scroll position that it had.
	 * The text "Nothing needs your attention." shows only for a state that is not blocked and
	 * without a failure or a warning.
	 */
	render(container: HTMLElement, status: SyncStatusProjection): void {
		const { t } = this.text;
		const focusId = captureFocusId(container);
		const scrolls = new Map(
			[...this.listElements].map(([kind, list]) => [kind, list.scrollTop]),
		);
		container.replaceChildren();
		this.appendNotices(container, status);
		const confirmations = this.createConfirmations(status);
		const attention = this.createAttention(status);
		const pending = this.createPending(status);
		for (const group of [confirmations, attention, pending])
			if (group) container.append(group);
		if (
			CALM_STATES.has(status.state) &&
			!confirmations &&
			!attention &&
			!pending &&
			!status.failure &&
			!status.storageFailure &&
			status.capacityWarnings.length === 0
		)
			container.append(createElement("p", "vw-info", t("nothingPending")));
		const capacity = this.createCapacity(status);
		if (capacity) container.append(capacity);
		container.append(this.createFacts(status), this.createFileLists());
		// A scroll position applies only to an element that is in the page.
		for (const [kind, list] of this.listElements)
			list.scrollTop = scrolls.get(kind) ?? 0;
		restoreFocus(container, focusId);
	}

	/**
	 * Appends the journal failure, the request failure, capacity warnings and the coexistence
	 * risk. Each capacity attention code of the server shows as one plain sentence, never as the
	 * code. A code that this version does not know shows as one general sentence.
	 */
	private appendNotices(
		container: HTMLElement,
		status: SyncStatusProjection,
	): void {
		const { t } = this.text;
		if (status.storageFailure)
			container.append(
				createElement("p", "vw-notice vw-notice--danger", t("storageFailure")),
			);
		if (status.failure) {
			const details: string[] = [
				this.text.transportClass(status.failure.transportClass),
			];
			if (status.failure.code) details.push(status.failure.code);
			if (status.failure.retryAfterSeconds)
				details.push(
					t("retryIn", { seconds: status.failure.retryAfterSeconds }),
				);
			container.append(
				createElement(
					"p",
					"vw-notice vw-notice--warning",
					t("requestFailed", { details: details.join(". ") }),
				),
			);
		}
		// A set keeps one notice for each sentence, so several unknown codes show one sentence.
		const sentences = new Set(
			status.capacityWarnings.map((code) =>
				t(capacityCodeView(code)?.sentence ?? "capacityWarningOther"),
			),
		);
		for (const sentence of sentences)
			container.append(
				createElement("p", "vw-notice vw-notice--warning", sentence),
			);
		if (status.coexistenceEnabled)
			container.append(createElement("p", "vw-info", t("coexistenceRisk")));
	}

	/**
	 * Builds the coexistence section, or null when no confirmation and no unavailable path
	 * exists. A confirm action is disabled for an unavailable or stale observation. Keep server
	 * state is always enabled.
	 */
	private createConfirmations(
		status: SyncStatusProjection,
	): HTMLElement | null {
		const { t } = this.text;
		const confirmationCount = status.coexistenceConfirmations.length;
		const unavailableCount = status.unavailablePaths.length;
		if (confirmationCount === 0 && unavailableCount === 0) return null;
		const group = this.createGroup("confirmationsTitle");
		group.append(
			createElement(
				"p",
				"vw-muted",
				t("coexistenceSummary", {
					confirmations: this.text.count(confirmationCount),
					unavailable: this.text.count(unavailableCount),
				}),
			),
		);
		for (const path of status.unavailablePaths)
			group.append(this.createItem(path, [t("unavailableReason")], []));
		for (const confirmation of status.coexistenceConfirmations) {
			const blocked = confirmation.unavailable || confirmation.stale;
			const lines = [
				confirmation.kind === "rename"
					? t("localRename", { to: confirmation.to })
					: t("localDelete"),
			];
			if (confirmation.unavailable) lines.push(t("unavailableReason"));
			else if (confirmation.stale)
				lines.push(
					confirmation.stale_reason
						? this.text.reason(confirmation.stale_reason)
						: t("staleDefault"),
				);
			const confirm =
				confirmation.kind === "rename"
					? createActionButton({
							label: t("confirmRenameLabel", {
								path: confirmation.path,
								to: confirmation.to,
							}),
							text: t("confirmRename"),
							focusId: `coexistence-${confirmation.id}`,
							className: "vw-btn vw-btn--primary",
							disabled: blocked,
							onClick: () => this.actions.confirmCoexistence(confirmation.id),
						})
					: createActionButton({
							label: t("confirmDeleteLabel", { path: confirmation.path }),
							text: t("confirmDelete"),
							focusId: `coexistence-${confirmation.id}`,
							className: "vw-btn vw-btn--danger",
							disabled: blocked,
							onClick: () => this.actions.confirmCoexistence(confirmation.id),
						});
			group.append(
				this.createItem(confirmation.path, lines, [
					createActionButton({
						label: t("keepServerStateLabel", { path: confirmation.path }),
						text: t("keepServerState"),
						focusId: `keep-${confirmation.id}`,
						className: "vw-btn vw-btn--outline",
						onClick: () => this.actions.keepServerState(confirmation.id),
					}),
					confirm,
				]),
			);
		}
		return group;
	}

	/** Builds the attention section, or null without an item. Bulk dismissal shows only for an informational item. */
	private createAttention(status: SyncStatusProjection): HTMLElement | null {
		const { t } = this.text;
		if (status.attention.length === 0) return null;
		const group = this.createGroup("attentionTitle");
		for (const item of status.attention) {
			const reason = this.text.reason(item.reason);
			group.append(
				this.createItem(
					item.path,
					[reason],
					[
						createActionButton({
							label: t("openLabel", { path: item.path }),
							text: t("open"),
							focusId: `open-${item.key}`,
							className: "vw-btn vw-btn--outline",
							onClick: () => this.actions.openPath(item.path),
						}),
						createActionButton({
							label: t("dismissLabel", { path: item.path, reason }),
							text: t("dismiss"),
							focusId: `dismiss-${item.key}`,
							className: "vw-btn vw-btn--outline",
							onClick: () => this.actions.dismissAttention(item.key),
						}),
					],
				),
			);
		}
		if (status.attention.some((item) => item.informational)) {
			const bulk = createElement("div", "vw-actions vw-actions--start");
			bulk.append(
				createActionButton({
					label: t("dismissInformational"),
					focusId: "dismiss-informational",
					className: "vw-btn vw-btn--link",
					onClick: () => this.actions.dismissInformationalAttention(),
				}),
			);
			group.append(bulk);
		}
		return group;
	}

	/** Builds the pending files section, or null without a pending path. */
	private createPending(status: SyncStatusProjection): HTMLElement | null {
		const { t } = this.text;
		if (status.pendingPaths.length === 0) return null;
		const group = this.createGroup("pendingTitle");
		for (const path of status.pendingPaths)
			group.append(
				this.createItem(
					path,
					[],
					[
						createActionButton({
							label: t("openPendingLabel", { path }),
							text: t("open"),
							focusId: `open-pending-${path}`,
							className: "vw-btn vw-btn--outline",
							onClick: () => this.actions.openPath(path),
						}),
					],
				),
			);
		return group;
	}

	/**
	 * Builds the capacity section, or null before the first server summary. It has one line for
	 * the database, one for the attachments and, when the summary has file counts, one for the
	 * live files. Each limit is the value of the summary. A line with a limit has a bar: a
	 * `progress` element whose `value` and `max` are the use and the limit, so the browser draws
	 * the width and the panel needs no inline style. A use above the limit fills the bar. The bar
	 * is hidden from assistive technology, because the text beside it gives the same use and
	 * limit. A server attention code sets the state of a line. A line in a state gets a warning
	 * icon and a text for assistive technology beside its name, and its value is bold, so color
	 * is never the only sign and a line without a bar shows the state too. The sentence of the
	 * code is in a notice. See {@link capacityNote} for the note of the database line.
	 */
	private createCapacity(status: SyncStatusProjection): HTMLElement | null {
		if (typeof status.capacity === "string") return null;
		const { t } = this.text;
		const group = this.createGroup("factCapacity");
		const list = createElement("ul", "vw-capacity");
		const views = status.capacityWarnings.flatMap((code) => {
			const view = capacityCodeView(code);
			return view ? [view] : [];
		});
		const note = capacityNote(status.capacityWarnings);
		for (const line of this.capacityLines(status.capacity, status.counts)) {
			const states = views.filter((view) => view.lines.includes(line.kind));
			const item = createElement("li", "vw-capacity-line");
			item.setAttribute("data-capacity", line.kind);
			if (states.some((view) => view.level === "danger"))
				item.classList.add("is-danger");
			else if (states.length > 0) item.classList.add("is-warning");
			const name = createElement("span", "vw-capacity-name");
			name.append(createElement("span", "vw-capacity-label", t(line.label)));
			if (states.length > 0) {
				// The mark shows on each warned line, also on a line without a bar.
				const mark = createElement("span", "vw-capacity-mark");
				mark.append(
					createIcon("alert"),
					createElement("span", "vw-sr", t("capacityMark")),
				);
				name.append(mark);
			}
			const head = createElement("div", "vw-capacity-head");
			head.append(name, createElement("span", "vw-capacity-value", line.value));
			item.append(head);
			if (line.bar) {
				const bar = createElement("progress", "vw-capacity-bar");
				bar.setAttribute("aria-hidden", "true");
				bar.setAttribute("max", String(line.bar.limit));
				bar.setAttribute(
					"value",
					String(Math.min(line.bar.used, line.bar.limit)),
				);
				item.append(bar);
			}
			if (note && line.kind === "database")
				item.append(createElement("span", "vw-capacity-note", t(note)));
			list.append(item);
		}
		group.append(list);
		return group;
	}

	/**
	 * Gives the capacity lines of one summary in display order. Sizes use megabytes or
	 * gigabytes. The files line needs the live count, so it is absent without `counts`.
	 */
	private capacityLines(
		capacity: SyncCapacity,
		counts: SyncStatusProjection["counts"],
	): CapacityLine[] {
		const { t, count, size } = this.text;
		const lines: CapacityLine[] = [
			{
				kind: "database",
				label: "capacityDatabase",
				value: t("capacityOf", {
					used: size(capacity.used),
					limit: size(capacity.limit),
				}),
				bar: { used: capacity.used, limit: capacity.limit },
			},
			{
				kind: "attachments",
				label: "capacityAttachments",
				value: size(capacity.attachmentBytes),
				bar: null,
			},
		];
		if (counts)
			lines.push({
				kind: "files",
				label: "capacityFiles",
				value: t("capacityOf", {
					used: count(counts.live),
					limit: count(capacity.fileLimit),
				}),
				bar: { used: counts.live, limit: capacity.fileLimit },
			});
		return lines;
	}

	/**
	 * Builds the fact list: the capacity placeholder before the first server summary, the count
	 * of deleted server files and the two cycle times of this plugin session. Each time shows as
	 * a relative text with the exact date and time of the device below it.
	 */
	private createFacts(status: SyncStatusProjection): HTMLElement {
		const { t, count } = this.text;
		const group = this.createGroup("detailsTitle");
		const facts = createElement("dl", "vw-facts");
		this.shownTimes = [];
		const rows: Array<[TextKey, string | HTMLElement[]]> = [];
		if (typeof status.capacity === "string")
			rows.push(["factCapacity", t("capacityUnknown")]);
		if (status.counts)
			rows.push(["factDeletedFiles", count(status.counts.deleted)]);
		if (status.lastSuccessAt)
			rows.push(["factLastSuccess", this.createTime(status.lastSuccessAt)]);
		if (status.lastFailureAt)
			rows.push(["factLastFailure", this.createTime(status.lastFailureAt)]);
		for (const [label, value] of rows) {
			const detail = createElement("dd");
			if (typeof value === "string") detail.textContent = value;
			else detail.append(...value);
			facts.append(createElement("dt", "", t(label)), detail);
		}
		group.append(facts);
		return group;
	}

	/**
	 * Builds the two lines of one cycle time: a `time` element with the relative text, which
	 * {@link refreshTimes} keeps current, and the exact date and time in the device time zone.
	 * `iso` is a UTC ISO string that the plugin made. A string that is not a time shows as it is.
	 */
	private createTime(iso: string): HTMLElement[] {
		const at = Date.parse(iso);
		if (Number.isNaN(at)) return [createElement("span", "", iso)];
		const relative = createElement(
			"time",
			"vw-time",
			this.text.relativeTime(at, this.now()),
		);
		relative.setAttribute("datetime", iso);
		this.shownTimes.push({ element: relative, at });
		return [
			relative,
			createElement("small", "vw-time-exact", this.text.dateTime(at)),
		];
	}

	/** Builds the section with the unsupported and the excluded file lists. */
	private createFileLists(): HTMLElement {
		const group = this.createGroup("filesTitle");
		group.append(
			this.createFileList("unsupported", "showUnsupported", () =>
				this.actions.unsupportedFiles(),
			),
			this.createFileList("excluded", "showExcluded", () =>
				this.actions.excludedFiles(),
			),
		);
		return group;
	}

	/**
	 * Builds one file list that opens on request. The paths are read when the owner opens the
	 * list, not at each refresh, and they are plain text without sync authority. A list that was
	 * open before this render shows the same paths again.
	 */
	private createFileList(
		kind: FileListKind,
		label: TextKey,
		getPaths: () => string[],
	): HTMLElement {
		const { t } = this.text;
		const list = createElement("ul", "vw-panel-list");
		list.id = `vaultwire-files-${kind}`;
		this.listElements.set(kind, list);
		/** Shows the stored paths of an open list, or hides and clears a closed list. */
		const show = () => {
			const paths = this.openLists.get(kind);
			list.replaceChildren();
			list.hidden = paths === undefined;
			if (paths === undefined) return;
			if (paths.length === 0)
				list.append(createElement("li", "", t("fileListEmpty")));
			for (const path of paths) list.append(createElement("li", "", path));
		};
		const button = createActionButton({
			label: t(label),
			focusId: `files-${kind}`,
			className: "vw-btn vw-btn--link",
			onClick: () => {
				if (this.openLists.has(kind)) this.openLists.delete(kind);
				else this.openLists.set(kind, getPaths());
				list.scrollTop = 0;
				show();
				button.setAttribute("aria-expanded", String(!list.hidden));
			},
		});
		button.prepend(createIcon("next"));
		button.setAttribute("aria-controls", list.id);
		show();
		button.setAttribute("aria-expanded", String(!list.hidden));
		const disclosure = createElement("div", "vw-disclosure");
		disclosure.append(button, list);
		return disclosure;
	}

	/** Creates one titled section of the detail panel. */
	private createGroup(title: TextKey): HTMLElement {
		const group = createElement("section", "vw-group");
		group.append(createElement("h3", "vw-group-title", this.text.t(title)));
		return group;
	}

	/**
	 * Creates one row for a path: the path, its plain-text detail lines and its actions. A path
	 * and a reason can be long, so the row wraps them.
	 */
	private createItem(
		path: string,
		lines: readonly string[],
		buttons: readonly HTMLButtonElement[],
	): HTMLElement {
		const item = createElement("div", "vw-item");
		const copy = createElement("div", "vw-item-copy");
		copy.append(createElement("b", "", path));
		for (const line of lines) copy.append(createElement("span", "", line));
		item.append(copy);
		if (buttons.length > 0) {
			const actions = createElement("div", "vw-actions");
			actions.append(...buttons);
			item.append(actions);
		}
		return item;
	}
}
