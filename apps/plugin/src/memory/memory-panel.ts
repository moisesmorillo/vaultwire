import type { OwnerFailure, OwnerMemoryApi } from "@plugin/memory/owner-client";
import type { OwnerSessionStatus } from "@plugin/memory/owner-session";
import {
	MEMORY_SEMANTIC_BUDGET_MAX,
	type MemoryDeletionPreview,
	type MemoryDeletionReceipt,
	type MemoryOwnerAction,
	type MemoryOwnerGrant,
	type MemoryOwnerIssue,
	type MemoryOwnerIssues,
	type MemoryOwnerState,
	type MemoryPromotionPreview,
	MemoryRecordKindSchema,
	type MemoryRecordRef,
	MemoryRecordRefSchema,
	type MemoryRecordSelection,
	MemoryRecordSelectionSchema,
	type MemorySemanticBudget,
} from "@vaultwire/protocol";

/** Text of the confirmation modal for one destructive owner action. */
export interface ConfirmRequest {
	/** Short modal title. */
	title: string;
	/** Sentence that names the target and the effect. */
	message: string;
	/** Label of the confirm button. */
	confirmLabel: string;
}

/** Host effects of the memory panel. */
export interface MemoryPanelHost {
	/** Owner session status and the start of a browser approval. */
	readonly session: {
		/** Returns the current safe owner session status. */
		status(): OwnerSessionStatus;
		/** Starts one owner approval in the browser. */
		approve(): Promise<string>;
	};
	/** Typed owner console calls. */
	readonly api: OwnerMemoryApi;
	/** Asks the owner to confirm one destructive action. Resolves `true` only on confirm. */
	confirm(request: ConfirmRequest): Promise<boolean>;
}

/** Owner action without its revision. The panel adds the observed revision. */
type PendingAction = MemoryOwnerAction extends infer Action
	? Action extends MemoryOwnerAction
		? Omit<Action, "expected_owner_revision">
		: never
	: never;

/** Values of the record deletion form, kept across renders. */
interface DeletionDraft {
	/** Selection mode: one project, one kind in a project, or listed items. */
	by: "project" | "kind" | "items";
	/** Selected project ID. */
	projectId: string;
	/** Selected record kind for the `kind` mode. */
	kind: string;
	/** Listed items, one `memory_id ledger_rev` pair per line. */
	items: string;
}

/** Values of the promotion form, kept across renders. */
interface PromotionDraft {
	/** Source project ID. */
	projectId: string;
	/** Listed items, one `memory_id ledger_rev` pair per line. */
	items: string;
}

/** Message after a stale revision. The panel reloads and the owner acts again. */
const STALE_MESSAGE = "The memory state changed. Review it and try again.";
/** Message after the owner token expired or the console refused it. */
const EXPIRED_MESSAGE = "Owner access expired. Approve again.";
/** Note in the issues section when the issue list could not be read. */
const ISSUES_UNREAD = "The memory issues could not be read.";
/** Message for an item list that does not parse. */
const ITEMS_MESSAGE =
	"Write one memory ID and ledger revision per line, for example: <memory_id> 3.";

/**
 * Owner Memory panel (OAB-76.6): projects with aliases, live grants with kill switches, the
 * semantic budget, record deletion and promotion. It renders with plain DOM elements and never
 * renders server text as HTML. Each action names the owner revision of the last state that the
 * panel showed. A stale revision reloads the state and shows a message. The panel never retries
 * an action by itself.
 */
export class MemoryPanel {
	private container: HTMLElement | null = null;
	private state: MemoryOwnerState | null = null;
	/** Last issue list read with the current state, `null` when the read failed or none ran. */
	private issues: MemoryOwnerIssues | null = null;
	private message: string | null = null;
	/** `true` while one owner call runs. The panel starts no second call until it ends. */
	private busy = false;
	private generation = 0;
	/** Number of the newest state read. An older read that answers late changes nothing. */
	private loadSequence = 0;
	private deletion: DeletionDraft = {
		by: "project",
		projectId: "",
		kind: MemoryRecordKindSchema.options[0],
		items: "",
	};
	private deletionPreview: MemoryDeletionPreview | null = null;
	/** Words that name the selection of `deletionPreview`, for its confirmation. */
	private deletionTarget = "";
	private receipt: MemoryDeletionReceipt | null = null;
	private promotion: PromotionDraft = { projectId: "", items: "" };
	private promotionPreview: MemoryPromotionPreview | null = null;

	/** Binds the panel to its host effects. It renders nothing until `mount`. */
	constructor(private readonly host: MemoryPanelHost) {}

	/** Renders the panel into one container. */
	mount(container: HTMLElement): void {
		this.generation += 1;
		this.container = container;
		this.render();
	}

	/** Clears the container and drops the owner state, the drafts and every preview. */
	unmount(): void {
		this.generation += 1;
		this.container?.replaceChildren();
		this.container = null;
		this.state = null;
		this.issues = null;
		this.message = null;
		this.deletionPreview = null;
		this.receipt = null;
		this.promotionPreview = null;
	}

	/**
	 * Reads the owner state when the owner session is approved, then the issue list, then
	 * renders. Call it after an approval completes. Without an approved session it renders the
	 * approval control only. A failed issue read keeps the state and shows a note in the issues
	 * section. Only a `401` on the issue read sets the panel message: it drops the state and asks
	 * for approval again.
	 */
	async load(): Promise<void> {
		const generation = this.generation;
		const sequence = ++this.loadSequence;
		if (this.host.session.status() !== "approved") {
			if (this.state !== null) this.message = EXPIRED_MESSAGE;
			this.state = null;
			this.render();
			return;
		}
		const result = await this.host.api.readState();
		if (generation !== this.generation || sequence !== this.loadSequence)
			return;
		if (result.ok) {
			this.state = result.value;
			this.keepDraftProjects();
			const issues = await this.host.api.readIssues();
			if (generation !== this.generation || sequence !== this.loadSequence)
				return;
			this.issues = issues.ok ? issues.value : null;
			// An expired owner token drops the state, as on a state read. Other failures leave
			// the note of the issues section only.
			if (!issues.ok && issues.error.kind === "unauthorized")
				this.fail(issues.error, ISSUES_UNREAD);
		} else this.fail(result.error, "The memory state could not be read.");
		this.render();
	}

	/**
	 * Drops the owner state after a server URL change and says so. The owner approves again for
	 * the new server.
	 */
	serverChanged(): void {
		this.loadSequence += 1;
		this.state = null;
		this.issues = null;
		this.deletionPreview = null;
		this.receipt = null;
		this.promotionPreview = null;
		this.message =
			"The server URL changed. Approve owner access for the new server.";
		this.render();
	}

	/** Starts the owner approval in the browser. */
	private async approve(): Promise<void> {
		try {
			await this.host.session.approve();
			this.message = "Finish the approval in the browser.";
		} catch {
			this.message =
				"Owner approval could not start. Connect this device first.";
		}
		this.render();
	}

	/**
	 * Runs one owner call while no other call runs. Returns `false` and runs nothing when the
	 * panel is busy.
	 */
	private async exclusive(task: () => Promise<void>): Promise<boolean> {
		if (this.busy) return false;
		this.busy = true;
		try {
			await task();
		} finally {
			this.busy = false;
		}
		return true;
	}

	/**
	 * Applies one owner action at the observed revision, after an optional confirmation.
	 * Success and a stale revision both reload the state. Returns `false` when the action did not
	 * start: no state, another call runs, or the owner did not confirm.
	 */
	private async act(
		action: PendingAction,
		confirm?: ConfirmRequest,
	): Promise<boolean> {
		const state = this.state;
		if (!state) return false;
		let sent = false;
		const generation = this.generation;
		const started = await this.exclusive(async () => {
			if (confirm && !(await this.host.confirm(confirm))) return;
			if (generation !== this.generation) return;
			if (this.state !== state) {
				this.message = STALE_MESSAGE;
				this.render();
				return;
			}
			sent = true;
			const result = await this.host.api.act({
				...action,
				expected_owner_revision: state.owner_revision,
			} as MemoryOwnerAction);
			if (generation !== this.generation) return;
			if (result.ok) this.message = null;
			else this.fail(result.error, "The action failed.", action.action);
		});
		if (!started || !sent || generation !== this.generation) return false;
		if (this.state !== null) await this.load();
		else this.render();
		return true;
	}

	/**
	 * Records the message of one failure. An expired token also drops the owner state. `action`
	 * names the owner action of an action result, so `not_found` and `invalid_request` can name
	 * the target. Other calls omit it and get the general text.
	 */
	private fail(
		error: OwnerFailure,
		notImplemented: string,
		action?: PendingAction["action"],
	): void {
		switch (error.kind) {
			case "stale_revision":
				this.message = STALE_MESSAGE;
				return;
			case "unauthorized":
				this.state = null;
				this.message = EXPIRED_MESSAGE;
				return;
			case "not_found":
				this.message = action
					? GONE_MESSAGES[action]
					: "The target no longer exists.";
				return;
			case "in_use":
				this.message =
					"The project still holds a live grant or memory records.";
				return;
			case "invalid_request":
				this.message =
					action === "set_semantic_budget"
						? "The server refused these budget values."
						: "The server refused the request as invalid.";
				return;
			case "not_implemented":
				this.message = notImplemented;
				return;
			case "memory_disabled":
				this.message = "Memory is not enabled on this server.";
				return;
			case "unavailable":
				this.message = "The server is unavailable. Try again later.";
				return;
			case "failed":
				this.message = "The request failed. Try again.";
				return;
		}
	}

	/** Checks the budget form and sends it. A zero value needs a confirmation. */
	private async saveBudget(dailyText: string, monthlyText: string) {
		const state = this.state;
		if (!state) return;
		const daily = parseCount(dailyText);
		const monthly = parseCount(monthlyText);
		if (daily === null || monthly === null) {
			this.message = `Write whole numbers from 0 through ${MEMORY_SEMANTIC_BUDGET_MAX}.`;
			this.render();
			return;
		}
		if (daily > monthly) {
			this.message = "The daily budget cannot exceed the monthly budget.";
			this.render();
			return;
		}
		const budget: MemorySemanticBudget = {
			daily_recalls: daily,
			monthly_recalls: monthly,
		};
		const stopsWork =
			(daily === 0 && state.budget.daily_recalls !== 0) ||
			(monthly === 0 && state.budget.monthly_recalls !== 0);
		await this.act(
			{ action: "set_semantic_budget", budget },
			stopsWork
				? {
						title: "Set a zero budget",
						message:
							"Semantic work stops for a period with a zero budget. Recall stays literal-only and indexing pauses.",
						confirmLabel: "Set budget",
					}
				: undefined,
		);
	}

	/** Builds the selection from the deletion form and asks for a preview. */
	private async previewDeletion(): Promise<void> {
		const draft = this.deletion;
		let selection: unknown;
		if (draft.by === "items") {
			const items = parseItems(draft.items);
			if (!items) {
				this.message = ITEMS_MESSAGE;
				this.render();
				return;
			}
			selection = { by: "items", project_id: draft.projectId, items };
		} else if (draft.by === "kind")
			selection = { by: "kind", project_id: draft.projectId, kind: draft.kind };
		else selection = { by: "project", project_id: draft.projectId };
		const parsed = MemoryRecordSelectionSchema.safeParse(selection);
		if (!parsed.success) {
			this.message = draft.by === "items" ? ITEMS_MESSAGE : "Select a project.";
			this.render();
			return;
		}
		const generation = this.generation;
		this.deletionPreview = null;
		this.receipt = null;
		const result = await this.host.api.previewDeletion({
			selection: parsed.data,
		});
		if (generation !== this.generation) return;
		if (result.ok && result.value.items.length === 0)
			this.message = "No records match this selection.";
		else if (result.ok) {
			this.deletionPreview = result.value;
			this.deletionTarget = describeSelection(parsed.data, this.state);
			this.message = null;
		} else
			this.fail(
				result.error,
				"Record deletion is not available on this server yet.",
			);
		this.render();
	}

	/**
	 * Confirms the previewed deletion with its hash, its epoch and every observed ledger revision.
	 * The server deletes nothing when any of them changed.
	 */
	private async confirmDeletion(): Promise<void> {
		const preview = this.deletionPreview;
		if (!preview) return;
		const confirmed = await this.host.confirm({
			title: "Delete memory records",
			message: `Delete ${preview.items.length} records: ${this.deletionTarget}. This also deletes their copies and cannot be undone. Device copies are not verified.`,
			confirmLabel: "Delete records",
		});
		if (!confirmed) return;
		const generation = this.generation;
		const result = await this.host.api.confirmDeletion({
			preview_hash: preview.preview_hash,
			epoch: preview.epoch,
			items: preview.items.map((item) => ({
				memory_id: item.memory_id,
				ledger_rev: item.ledger_rev,
			})),
		});
		if (generation !== this.generation) return;
		this.deletionPreview = null;
		if (result.ok) {
			this.receipt = result.value;
			this.message = null;
		} else
			this.fail(
				result.error,
				"Record deletion is not available on this server yet.",
			);
		this.render();
	}

	/** Asks for the proposed general text of the listed project records. */
	private async previewPromotion(): Promise<void> {
		const items = parseItems(this.promotion.items);
		if (!items) {
			this.message = ITEMS_MESSAGE;
			this.render();
			return;
		}
		const generation = this.generation;
		this.promotionPreview = null;
		const result = await this.host.api.previewPromotion({
			project_id: this.promotion.projectId,
			items,
		});
		if (generation !== this.generation) return;
		if (result.ok) {
			this.promotionPreview = result.value;
			this.message = null;
		} else
			this.fail(result.error, "Promotion is not available on this server yet.");
		this.render();
	}

	/** Confirms the promotion with the general text exactly as the preview showed it. */
	private async confirmPromotion(): Promise<void> {
		const preview = this.promotionPreview;
		if (!preview) return;
		const confirmed = await this.host.confirm({
			title: "Promote memory records",
			message: `Copy ${preview.items.length} records to general memory with the text shown. The project records stay.`,
			confirmLabel: "Promote",
		});
		if (!confirmed) return;
		const generation = this.generation;
		const result = await this.host.api.confirmPromotion({
			preview_hash: preview.preview_hash,
			epoch: preview.epoch,
			items: preview.items,
		});
		if (generation !== this.generation) return;
		this.promotionPreview = null;
		if (result.ok) {
			const count = result.value.promoted.length;
			this.message = `Promoted ${count} ${count === 1 ? "record" : "records"} to general memory.`;
		} else
			this.fail(result.error, "Promotion is not available on this server yet.");
		this.render();
	}

	/** Selects the first project in a form when its project is no longer listed. */
	private keepDraftProjects(): void {
		const ids = this.state?.projects.map((project) => project.project_id) ?? [];
		const first = ids[0] ?? "";
		if (!ids.includes(this.deletion.projectId)) this.deletion.projectId = first;
		if (!ids.includes(this.promotion.projectId))
			this.promotion.projectId = first;
	}

	/** Replaces the container content with the current state. */
	private render(): void {
		const container = this.container;
		if (!container) return;
		const children: HTMLElement[] = [element("h3", "Vaultwire memory")];
		if (this.message) children.push(element("p", this.message));
		const state = this.state;
		if (this.host.session.status() !== "approved" || !state) {
			children.push(...this.renderApproval());
			container.replaceChildren(...children);
			return;
		}
		children.push(
			...this.renderProjects(state),
			...this.renderIssues(state),
			...this.renderGrants(state),
			...this.renderBudget(state),
			...this.renderDeletion(state),
			...this.renderPromotion(state),
		);
		container.replaceChildren(...children);
	}

	/** Renders the owner approval explanation and its button. */
	private renderApproval(): HTMLElement[] {
		const approve = button("Approve owner access", "approve", () => {
			void this.approve();
		});
		return [
			element(
				"p",
				"The memory panel needs a short owner approval in the browser. The approval lasts 15 minutes and is not saved.",
			),
			approve,
		];
	}

	/** Renders each project with its state, aliases and actions. */
	private renderProjects(state: MemoryOwnerState): HTMLElement[] {
		const rows = state.projects.map((project) => {
			const row = element("div");
			row.append(
				element(
					"h4",
					`${project.display_path} (${project.state}, ${project.grants} live grants)`,
				),
			);
			for (const alias of project.aliases) {
				const line = element("div");
				line.append(element("span", `${alias.display} (${alias.state})`));
				if (alias.state === "active")
					line.append(
						button("Withdraw", `withdraw:${alias.remote_key}`, () => {
							void this.act(
								{ action: "withdraw_alias", remote_key: alias.remote_key },
								{
									title: "Withdraw alias",
									message: `Withdraw the alias ${alias.display} from ${project.display_path}. Grants pinned to this alias stop.`,
									confirmLabel: "Withdraw",
								},
							);
						}),
					);
				row.append(line);
			}
			const suspend = project.state === "active";
			row.append(
				button(
					suspend ? "Suspend" : "Resume",
					`project-state:${project.project_id}`,
					() => {
						void this.act({
							action: "set_project_state",
							project_id: project.project_id,
							state: suspend ? "suspended" : "active",
						});
					},
				),
			);
			if (project.grants === 0)
				row.append(
					button(
						"Delete project",
						`delete-project:${project.project_id}`,
						() => {
							void this.act(
								{ action: "delete_project", project_id: project.project_id },
								{
									title: "Delete project",
									message: `Delete the project ${project.display_path} and its aliases. This cannot be undone.`,
									confirmLabel: "Delete project",
								},
							);
						},
					),
				);
			return row;
		});
		return [
			element("h4", "Projects"),
			...(rows.length > 0 ? rows : [element("p", "No projects.")]),
		];
	}

	/** Renders each live grant with its kill switches and the client revoke. */
	private renderGrants(state: MemoryOwnerState): HTMLElement[] {
		const paths = new Map(
			state.projects.map((project) => [
				project.project_id,
				project.display_path,
			]),
		);
		const rows = state.grants.map((grant) => {
			const row = element("div");
			const client = clientLabel(grant);
			row.append(element("strong", client));
			const project =
				grant.project_id === null
					? "no project"
					: (paths.get(grant.project_id) ?? grant.project_id);
			const lastUsed =
				grant.last_used_at === null
					? "never"
					: new Date(grant.last_used_at).toISOString();
			row.append(
				element(
					"span",
					`${grant.role}, ${project}, created ${new Date(grant.created_at).toISOString()}, last used ${lastUsed}`,
				),
				this.renderSwitch(grant, "capture"),
				this.renderSwitch(grant, "recall"),
				button("Revoke client", `revoke:${grant.grant_id}`, () => {
					void this.act(
						{ action: "revoke_client", grant_id: grant.grant_id },
						{
							title: "Revoke client",
							message: `Revoke the client ${client}. Every grant of this client stops, its vault grants included.`,
							confirmLabel: "Revoke client",
						},
					);
				}),
			);
			return row;
		});
		return [
			element("h4", "Live grants"),
			...(rows.length > 0 ? rows : [element("p", "No live grants.")]),
		];
	}

	/** Renders one kill switch of one grant. A change sends both switch values. */
	private renderSwitch(
		grant: MemoryOwnerGrant,
		which: "capture" | "recall",
	): HTMLElement {
		const label = element("label", which === "capture" ? "Capture" : "Recall");
		const input = document.createElement("input");
		input.type = "checkbox";
		input.checked =
			which === "capture" ? grant.capture_enabled : grant.recall_enabled;
		input.setAttribute("data-action", `${which}:${grant.grant_id}`);
		input.addEventListener("change", () => {
			const shown =
				which === "capture" ? grant.capture_enabled : grant.recall_enabled;
			void this.act({
				action: "set_grant_controls",
				grant_id: grant.grant_id,
				capture_enabled:
					which === "capture" ? input.checked : grant.capture_enabled,
				recall_enabled:
					which === "recall" ? input.checked : grant.recall_enabled,
			}).then((started) => {
				// A switch that sent nothing shows the server value again.
				if (!started) input.checked = shown;
			});
		});
		label.append(input);
		return label;
	}

	/**
	 * Renders the open memory issues, one plain sentence each, the semantic use line and the
	 * reload control. Server text (paths, IDs, limit names) stays plain text. The reload runs only
	 * while no other owner call or confirmation runs.
	 */
	private renderIssues(state: MemoryOwnerState): HTMLElement[] {
		// A reload waits for no other call: while one runs, a click does nothing.
		const reload = button("Reload", "issues-reload", () => {
			void this.exclusive(() => this.load());
		});
		const issues = this.issues;
		if (!issues)
			return [element("h4", "Issues"), element("p", ISSUES_UNREAD), reload];
		const lines = issues.issues.map((issue) =>
			element("p", issueSentence(issue, state)),
		);
		return [
			element("h4", "Issues"),
			...(lines.length > 0 ? lines : [element("p", "No open memory issues.")]),
			element("p", budgetUseSentence(issues.budget_use)),
			reload,
		];
	}

	/** Renders the semantic budget form. */
	private renderBudget(state: MemoryOwnerState): HTMLElement[] {
		const daily = input("budget-daily", String(state.budget.daily_recalls));
		const monthly = input(
			"budget-monthly",
			String(state.budget.monthly_recalls),
		);
		return [
			element("h4", "Semantic budget"),
			element(
				"p",
				"Recalls per UTC day and per UTC month. Zero stops semantic work.",
			),
			labelled("Daily", daily),
			labelled("Monthly", monthly),
			button("Save budget", "budget-save", () => {
				void this.saveBudget(daily.value, monthly.value);
			}),
		];
	}

	/** Renders the record deletion form, its preview and its receipt. */
	private renderDeletion(state: MemoryOwnerState): HTMLElement[] {
		const draft = this.deletion;
		const by = select(
			"deletion-by",
			[
				["project", "All records of the project"],
				["kind", "One kind"],
				["items", "Listed records"],
			],
			draft.by,
		);
		const project = projectSelect("deletion-project", state, draft.projectId);
		const kind = select(
			"deletion-kind",
			MemoryRecordKindSchema.options.map((option) => [option, option]),
			draft.kind,
		);
		const items = textarea("deletion-items", draft.items);
		/** Copies the form controls into the draft, which survives the next render. */
		const read = () => {
			const mode = by.value;
			draft.by = mode === "kind" || mode === "items" ? mode : "project";
			draft.projectId = project.value;
			draft.kind = kind.value;
			draft.items = items.value;
		};
		const children: HTMLElement[] = [
			element("h4", "Delete memory records"),
			labelled("Select", by),
			labelled("Project", project),
			labelled("Kind", kind),
			labelled("Records (memory ID and ledger revision per line)", items),
			button("Preview deletion", "deletion-preview", () => {
				read();
				void this.exclusive(() => this.previewDeletion());
			}),
		];
		const preview = this.deletionPreview;
		if (preview) {
			const counts = preview.counts;
			children.push(
				element(
					"p",
					`${preview.items.length} records: ${counts.notes} notes, ${counts.revisions} revisions, ${counts.vectors} vectors, ${counts.receipts} receipts, ${counts.conflicts} conflicts, ${counts.archive} archive rows.`,
				),
				button("Delete records", "deletion-confirm", () => {
					void this.exclusive(() => this.confirmDeletion());
				}),
			);
		}
		const receipt = this.receipt;
		if (receipt) {
			children.push(element("p", `Deletion receipt ${receipt.receipt_id}`));
			for (const entry of receipt.destinations) {
				const stateText =
					entry.state === "retained_until"
						? `retained until ${entry.retained_until}`
						: entry.state;
				children.push(
					element("div", `${entry.destination}: ${stateText} (${entry.count})`),
				);
			}
		}
		return children;
	}

	/** Renders the promotion form ("keep part" before an offboarding) and its preview. */
	private renderPromotion(state: MemoryOwnerState): HTMLElement[] {
		const draft = this.promotion;
		const project = projectSelect("promotion-project", state, draft.projectId);
		const items = textarea("promotion-items", draft.items);
		const children: HTMLElement[] = [
			element("h4", "Keep records as general memory"),
			element(
				"p",
				"Before you delete a project, copy chosen records to general memory. Review the proposed text first.",
			),
			labelled("Project", project),
			labelled("Records (memory ID and ledger revision per line)", items),
			button("Preview promotion", "promotion-preview", () => {
				draft.projectId = project.value;
				draft.items = items.value;
				void this.exclusive(() => this.previewPromotion());
			}),
		];
		const preview = this.promotionPreview;
		if (preview) {
			for (const item of preview.items) {
				const row = element("div");
				row.append(
					element("span", `${item.source.memory_id}:`),
					element("p", `Condition: ${item.condition}`),
					element("p", `Conclusion: ${item.conclusion}`),
				);
				children.push(row);
			}
			children.push(
				button("Promote records", "promotion-confirm", () => {
					void this.exclusive(() => this.confirmPromotion());
				}),
			);
		}
		return children;
	}
}

/** Returns the stored client name, or the client ID when the name is empty. */
function clientLabel(grant: MemoryOwnerGrant): string {
	return grant.client_name.trim() || grant.client_id;
}

/**
 * Returns words that name one deletion selection with its project display path, for example
 * "the decision records of projects/alpha".
 */
function describeSelection(
	selection: MemoryRecordSelection,
	state: MemoryOwnerState | null,
): string {
	const project =
		state?.projects.find((entry) => entry.project_id === selection.project_id)
			?.display_path ?? selection.project_id;
	switch (selection.by) {
		case "project":
			return `all records of ${project}`;
		case "kind":
			return `the ${selection.kind} records of ${project}`;
		case "items":
			return `${selection.items.length} selected records of ${project}`;
	}
}

/** Message of a `not_found` action result, per owner action: the target that is gone. */
const GONE_MESSAGES: Readonly<Record<PendingAction["action"], string>> = {
	withdraw_alias: "The alias is no longer active.",
	set_project_state: "The project no longer exists.",
	delete_project: "The project no longer exists.",
	revoke_client: "The grant is no longer live.",
	set_grant_controls: "The grant is no longer live.",
	set_semantic_budget: "The target no longer exists.",
	resolve_conflict: "The conflict is no longer open.",
};

/**
 * Sentence of one capacity limit, after the project name. `replace` limits stop replacements,
 * the other limits stop every capture. An unknown limit gets {@link capacitySentence}'s general
 * sentence.
 */
const CAPACITY_SENTENCES: Readonly<
	Record<string, { stops: "Capture" | "Replacements"; reason: string }>
> = {
	database: { stops: "Capture", reason: "the vault database is full." },
	vault_files: { stops: "Capture", reason: "the vault is at its file limit." },
	pilot_files: {
		stops: "Capture",
		reason: "the memory folder is at its file limit.",
	},
	active_entries: {
		stops: "Capture",
		reason: "the project is at its active entry limit.",
	},
	archive: { stops: "Replacements", reason: "the project archive is full." },
	conflicts: {
		stops: "Replacements",
		reason:
			"the project has too many open conflicts. Resolve a conflict first. It clears after the next replacement passes.",
	},
	reconcile: {
		stops: "Capture",
		reason: "the database has no room for a repair pass.",
	},
};

/**
 * Plain sentence of one capacity issue. The subject is `<project_id>:<limit>`. The project
 * shows as its display path when the owner state lists it, else as its ID.
 */
function capacitySentence(
	issue: MemoryOwnerIssue,
	state: MemoryOwnerState,
): string {
	const split = issue.subject.indexOf(":");
	const projectId =
		split < 0 ? (issue.scope ?? "") : issue.subject.slice(0, split);
	const limit = split < 0 ? issue.subject : issue.subject.slice(split + 1);
	const project =
		state.projects.find((entry) => entry.project_id === projectId)
			?.display_path ?? projectId;
	const known = Object.hasOwn(CAPACITY_SENTENCES, limit)
		? CAPACITY_SENTENCES[limit]
		: undefined;
	return known
		? `${known.stops} stopped for ${project}: ${known.reason}`
		: `Capture stopped for ${project} at the limit ${limit}.`;
}

/** Plain sentence of one open memory issue, with its subject as plain text. */
function issueSentence(
	issue: MemoryOwnerIssue,
	state: MemoryOwnerState,
): string {
	const subject = issue.subject;
	switch (issue.kind) {
		case "capacity":
			return capacitySentence(issue, state);
		case "oversized":
			return `A memory note is too large to read: ${subject}.`;
		case "invalid":
			return `A memory note does not parse: ${subject}.`;
		case "mismatch":
			return `A memory note has authority fields that differ from the ledger, so recall skips it: ${subject}.`;
		case "misnamed":
			return `A memory note has a file name that does not match its memory ID: ${subject}.`;
		case "duplicate":
			return `A memory note repeats another current fact, so recall skips it: ${subject}.`;
		case "unbound":
			return `A file in a memory folder is not bound to a memory record: ${subject}.`;
		case "inactive":
			return `A file is at the path of a retired, superseded or withdrawn memory record: ${subject}.`;
		case "index_debt":
			return `A memory record waits for semantic indexing, so recall finds it by text only: ${subject}.`;
		case "projection_error":
			return `Memory could not process a change to ${subject}.`;
		case "configuration":
			return `The server is not configured for semantic memory (${subject}).`;
		case "issue_overflow":
			return "More issues are open than the server records. Fix the listed issues first.";
	}
}

/** Semantic use line: the counts, or a note that the server does not count use yet. */
function budgetUseSentence(use: MemoryOwnerIssues["budget_use"]): string {
	return use === null
		? "Semantic use: not counted yet."
		: `Semantic use: ${use.today_recalls} recalls today, ${use.month_recalls} this month, ${use.recovery_reserve} held in reserve.`;
}

/** Parses one whole number in the budget range, or returns `null`. */
function parseCount(text: string): number | null {
	const trimmed = text.trim();
	if (!/^\d{1,7}$/.test(trimmed)) return null;
	const value = Number(trimmed);
	return value <= MEMORY_SEMANTIC_BUDGET_MAX ? value : null;
}

/**
 * Parses an item list: one `memory_id ledger_rev` pair per non-empty line. Returns `null` when
 * a line does not parse or when the list is empty. The selection schema checks the maximum.
 */
function parseItems(text: string): MemoryRecordRef[] | null {
	const lines = text
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	if (lines.length === 0) return null;
	const items: MemoryRecordRef[] = [];
	for (const line of lines) {
		const match = /^(\S+)\s+(\d+)$/.exec(line);
		const parsed = MemoryRecordRefSchema.safeParse(
			match ? { memory_id: match[1], ledger_rev: Number(match[2]) } : null,
		);
		if (!parsed.success) return null;
		items.push(parsed.data);
	}
	return items;
}

/** Creates one element with plain text content. Server text never becomes HTML. */
function element(tag: string, text?: string): HTMLElement {
	const created = document.createElement(tag);
	if (text !== undefined) created.textContent = text;
	return created;
}

/** Creates one button with its panel action name and its click handler. */
function button(
	text: string,
	action: string,
	onClick: () => void,
): HTMLButtonElement {
	const created = document.createElement("button");
	created.type = "button";
	created.textContent = text;
	created.setAttribute("data-action", action);
	created.addEventListener("click", onClick);
	return created;
}

/** Creates one numeric text input with its panel action name. */
function input(action: string, value: string): HTMLInputElement {
	const created = document.createElement("input");
	created.type = "number";
	created.value = value;
	created.setAttribute("data-action", action);
	return created;
}

/** Creates one text area with its panel action name. */
function textarea(action: string, value: string): HTMLTextAreaElement {
	const created = document.createElement("textarea");
	created.value = value;
	created.setAttribute("data-action", action);
	return created;
}

/** Creates one select element with `[value, label]` options and the selected value. */
function select(
	action: string,
	options: Array<readonly [string, string]>,
	value: string,
): HTMLSelectElement {
	const created = document.createElement("select");
	for (const [optionValue, label] of options) {
		const option = document.createElement("option");
		option.value = optionValue;
		option.textContent = label;
		created.append(option);
	}
	created.value = value;
	created.setAttribute("data-action", action);
	return created;
}

/** Creates one project select with the display path of each project. */
function projectSelect(
	action: string,
	state: MemoryOwnerState,
	value: string,
): HTMLSelectElement {
	return select(
		action,
		state.projects.map((project) => [project.project_id, project.display_path]),
		value,
	);
}

/** Wraps one control in a label with plain text. */
function labelled(text: string, control: HTMLElement): HTMLElement {
	const label = element("label", text);
	label.append(control);
	return label;
}
