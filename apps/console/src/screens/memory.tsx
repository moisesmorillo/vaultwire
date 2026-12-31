/**
 * Memory screen: the projects, the enrolled machines, the semantic recall budget and the health
 * of agent memory. Each change carries the owner revision that the screen read, so a change
 * from another place never gets overwritten.
 * @packageDocumentation
 */
import { useConsole } from "@console/context";
import { formatCompact, formatDateTime, formatInteger } from "@console/format";
import { type Changes, useChanges, useLive } from "@console/hooks";
import { type Translator, useTranslator } from "@console/i18n";
import { type MenuAction, RowMenu } from "@console/menu";
import type { MemoryTab, Route } from "@console/router";
import type { TextKey } from "@console/texts";
import {
	Button,
	Chip,
	ConfirmDialog,
	FailureNotice,
	Heading,
	Icon,
	Link,
	Loaded,
	Metrics,
	Row,
	Section,
	TableArea,
	Tip,
} from "@console/ui";
import {
	MEMORY_SEMANTIC_BUDGET_MAX,
	type MemoryOwnerGrant,
	type MemoryOwnerIssue,
	type MemoryOwnerState,
	type OwnerApiMemory,
	OwnerApiMemoryActionResultSchema,
	OwnerApiMemorySchema,
} from "@vaultwire/protocol";
import type { JSX } from "preact";
import { useEffect, useId, useState } from "preact/hooks";

/** Largest budget value. */
const BUDGET_MAX = MEMORY_SEMANTIC_BUDGET_MAX;

/** A memory action without the owner revision, which `act` adds. */
type ActionBody = Readonly<Record<string, unknown>> & { action: string };

/**
 * Refusal codes that say that the facts of an open confirmation are no longer true: the owner
 * revision moved, or the target left.
 */
const REVIEW_AGAIN: readonly string[] = [
	"stale_revision",
	"alias_gone",
	"project_gone",
	"grant_gone",
];

/**
 * Read a budget count from the text of a field. It gives `null` for an empty field, for text
 * that is not decimal digits and for a value past the limit. An empty field is never zero,
 * because zero stops semantic recall.
 */
export function parseBudgetCount(text: string): number | null {
	const digits = text.trim();
	if (!/^\d{1,7}$/.test(digits)) return null;
	const value = Number(digits);
	return value <= BUDGET_MAX ? value : null;
}

/** Sections of the screen, which the tabs select. The URL names each one but the first. */
const TABS = ["projects", "import", "machines", "recall", "health"] as const;

/** One section of the screen. */
type Tab = (typeof TABS)[number];

/** Give the route of one section of the screen. */
function tabRoute(tab: Tab): Route {
	return { screen: "memory", tab: tab === "projects" ? undefined : tab };
}

/** Give the route of the memories of one scope: a project id or `general`. */
function recordsRoute(scope: string): Route {
	return { screen: "records", scope };
}

/** What the row of tabs needs to show the open tab and the edges that hide a tab. */
interface ScrollEdges {
	/** Reference callback for the row of tabs. */
	list(row: HTMLDivElement | null): void;
	/** True while the row hides a tab before its first visible tab. */
	start: boolean;
	/** True while the row hides a tab after its last visible tab. */
	end: boolean;
}

/**
 * Keep the row of tabs on one line that scrolls. It scrolls the tab `open` into view, and it
 * tells which edges hide a tab, so the style can fade them. It reads the row again for a scroll
 * and for a new window size.
 */
function useScrollEdges(open: string): ScrollEdges {
	const [row, setRow] = useState<HTMLDivElement | null>(null);
	const [edges, setEdges] = useState({ start: false, end: false });
	useEffect(() => {
		if (!row) return;
		/** Read which edges hide a tab. One pixel of rounding is not a hidden tab. */
		const read = () => {
			const start = row.scrollLeft > 1;
			const end = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
			setEdges((before) =>
				before.start === start && before.end === end ? before : { start, end },
			);
		};
		row
			.querySelector<HTMLElement>(`[data-tab="${open}"]`)
			?.scrollIntoView({ block: "nearest", inline: "nearest" });
		read();
		row.addEventListener("scroll", read, { passive: true });
		window.addEventListener("resize", read);
		return () => {
			row.removeEventListener("scroll", read);
			window.removeEventListener("resize", read);
		};
	}, [open, row]);
	return { list: setRow, ...edges };
}

/** A destructive action that waits for the confirmation of the owner. */
interface Pending {
	/** Id of the change, which also names the busy button. */
	id: string;
	/** Question of the dialog. */
	title: string;
	/** What the action does. */
	body: string;
	/** Label of the confirm button. */
	confirm: string;
	/** Message after the action. */
	done: string;
	/** The action to send. */
	action: ActionBody;
	/**
	 * Owner revision of the state that gave the texts of the dialog. The confirm button sends
	 * this revision and no newer one, so the server refuses the action when the state moved.
	 */
	revision: number;
	/**
	 * Facts of the target when the dialog opened, from {@link targetFacts}. A rename of a client
	 * does not move the owner revision, so the revision alone does not prove that the texts of
	 * the dialog are still true.
	 */
	reviewed: string | null;
	/**
	 * True after the facts of the dialog stopped being true one time. It never returns to false:
	 * facts that change back are not facts that the owner read again.
	 */
	stale: boolean;
}

/**
 * Give the facts of the target of `action` that a confirmation shows or depends on: its ids,
 * its names and its state. Two results are equal only when the target did not change. `null`
 * when the target is not in `state`.
 */
export function targetFacts(
	state: MemoryOwnerState,
	action: ActionBody,
): string | null {
	/** Find one project of the state. */
	const projectOf = (id: unknown) =>
		state.projects.find((project) => project.project_id === id);
	switch (action.action) {
		case "revoke_client": {
			const grant = state.grants.find(
				(candidate) => candidate.grant_id === action.grant_id,
			);
			if (!grant) return null;
			return JSON.stringify([
				grant.grant_id,
				grant.client_id,
				grant.client_name,
				grant.role,
				grant.project_id,
				projectOf(grant.project_id)?.display_path ?? null,
			]);
		}
		case "withdraw_alias": {
			for (const project of state.projects) {
				const alias = project.aliases.find(
					(candidate) => candidate.remote_key === action.remote_key,
				);
				if (alias)
					return JSON.stringify([
						alias.remote_key,
						alias.display,
						alias.state,
						project.project_id,
						project.display_path,
					]);
			}
			return null;
		}
		case "delete_project":
		case "set_project_state": {
			const project = projectOf(action.project_id);
			if (!project) return null;
			return JSON.stringify([
				project.project_id,
				project.display_path,
				project.state,
				project.grants,
			]);
		}
		default:
			return "";
	}
}

/** What each section needs to send a memory action. */
interface Actions {
	/** State of the changes of the screen. */
	changes: Changes;
	/** Send one action now, at the owner revision of the data that the control shows. */
	act(
		id: string,
		action: ActionBody,
		done: string,
		revision: number,
	): Promise<boolean>;
	/** Ask for a confirmation, then send the action. The screen adds the reviewed facts. */
	ask(pending: Omit<Pending, "reviewed" | "stale">): void;
}

/** Give the display path of a project, or its id when the list does not have it. */
function projectPath(state: MemoryOwnerState, projectId: string): string {
	return (
		state.projects.find((project) => project.project_id === projectId)
			?.display_path ?? projectId
	);
}

/**
 * Give the sentence of one memory issue. A capacity issue names the project and the limit: its
 * subject is `project:limit`, or the limit alone with the project in the scope.
 */
export function issueText(
	translator: Translator,
	issue: MemoryOwnerIssue,
	state: MemoryOwnerState,
): string {
	if (issue.kind !== "capacity")
		return translator.t(`issue.${issue.kind}`, { subject: issue.subject });
	const split = issue.subject.indexOf(":");
	const projectId =
		split < 0 ? (issue.scope ?? "") : issue.subject.slice(0, split);
	const limit = split < 0 ? issue.subject : issue.subject.slice(split + 1);
	const project = projectPath(state, projectId);
	const reason = `issue.capacity.${limit}`;
	if (!translator.has(reason) || reason === "issue.capacity.limit")
		return translator.t("issue.capacity.limit", { project, limit });
	const replaces = limit === "archive" || limit === "conflicts";
	return translator.t(
		replaces ? "issue.capacity.replace" : "issue.capacity.capture",
		{ project, reason: translator.t(reason as TextKey) },
	);
}

/** One project of the owner state. */
type Project = MemoryOwnerState["projects"][number];

/**
 * Tell if a project matches the search text: its name, its id or one of its aliases contains the
 * text, without a difference between capital and small letters. An empty text matches each one.
 */
export function projectMatches(project: Project, search: string): boolean {
	const needle = search.trim().toLocaleLowerCase();
	return [
		project.display_path,
		project.project_id,
		...project.aliases.map((alias) => alias.display),
	].some((text) => text.toLocaleLowerCase().includes(needle));
}

/** The aliases of one project, folded under their count. */
function Aliases({ project }: { project: Project }): JSX.Element {
	const translator = useTranslator();
	const count = translator.plural("memory.row.aliases", project.aliases.length);
	if (project.aliases.length === 0) return <>{count}</>;
	return (
		<details class="vw-fold">
			<summary>{count}</summary>
			<ul>
				{project.aliases.map((alias) => (
					<li key={alias.remote_key}>
						<bdi>{alias.display}</bdi>
						{alias.state === "active" ? null : (
							<span class="vw-muted">
								{` ${translator.t(`memory.state.${alias.state}`)}`}
							</span>
						)}
					</li>
				))}
			</ul>
		</details>
	);
}

/**
 * The projects section: one list with general memory first, then each project. A row opens the
 * memories of its scope. The search runs in the browser, because the read gives each project.
 */
function Projects(props: { data: OwnerApiMemory; actions: Actions }) {
	const translator = useTranslator();
	const { navigate } = useConsole();
	const { state, imports } = props.data;
	const { changes, act, ask } = props.actions;
	const { busy } = changes;
	const revision = state.owner_revision;
	const [search, setSearch] = useState("");
	const searchId = useId();
	const general = translator.t("memory.general");
	const shown = state.projects.filter((project) =>
		projectMatches(project, search),
	);
	const showGeneral = general
		.toLocaleLowerCase()
		.includes(search.trim().toLocaleLowerCase());
	/** Give the actions of one project, for its row menu. */
	const actionsOf = (project: Project): MenuAction[] => {
		const active = project.state === "active";
		const path = project.display_path;
		return [
			{
				id: "state",
				label: translator.t(active ? "memory.suspend" : "memory.resume"),
				run: () =>
					void act(
						`state:${project.project_id}`,
						{
							action: "set_project_state",
							project_id: project.project_id,
							state: active ? "suspended" : "active",
						},
						translator.t(active ? "memory.suspend.done" : "memory.resume.done"),
						revision,
					),
			},
			...project.aliases
				.filter((alias) => alias.state === "active")
				.map((alias) => ({
					id: `withdraw:${alias.remote_key}`,
					label: translator.t("memory.withdraw.label", {
						alias: alias.display,
					}),
					danger: true,
					run: () =>
						ask({
							id: `withdraw:${alias.remote_key}`,
							title: translator.t("memory.withdraw.title", {
								alias: alias.display,
							}),
							body: translator.t("memory.withdraw.body", {
								alias: alias.display,
								path,
							}),
							confirm: translator.t("memory.withdraw.confirm"),
							done: translator.t("memory.withdraw.done"),
							action: {
								action: "withdraw_alias",
								remote_key: alias.remote_key,
							},
							revision,
						}),
				})),
			...(project.grants === 0
				? [
						{
							id: "delete",
							label: translator.t("memory.delete"),
							danger: true,
							run: () =>
								ask({
									id: `delete:${project.project_id}`,
									title: translator.t("memory.delete.title", { path }),
									body: translator.t("memory.delete.body", { path }),
									confirm: translator.t("memory.delete.confirm"),
									done: translator.t("memory.delete.done"),
									action: {
										action: "delete_project",
										project_id: project.project_id,
									},
									revision,
								}),
						},
					]
				: []),
		];
	};
	return (
		<>
			<Metrics
				label={translator.t("memory.totals")}
				metrics={[
					{
						label: translator.t("memory.tab.projects"),
						value: formatCompact(translator, state.projects.length),
					},
					{
						label: translator.t("memory.column.aliases"),
						value: formatCompact(
							translator,
							state.projects.reduce(
								(sum, project) => sum + project.aliases.length,
								0,
							),
						),
						help: translator.t("memory.help.alias"),
					},
					{
						label: translator.t("memory.staged"),
						short: translator.t("memory.staged.short"),
						value: formatCompact(
							translator,
							Object.values(imports).reduce((sum, count) => sum + count, 0),
						),
						help: translator.t("memory.help.staged"),
					},
				]}
			/>
			<label class="vw-field vw-find" for={searchId}>
				<span>{translator.t("memory.search")}</span>
				<input
					id={searchId}
					class="vw-input"
					type="search"
					autocomplete="off"
					value={search}
					onInput={(event) => setSearch(event.currentTarget.value)}
				/>
			</label>
			<p class="vw-sr" aria-live="polite">
				{search.trim()
					? translator.t("memory.search.count", {
							shown: shown.length,
							total: state.projects.length,
						})
					: ""}
			</p>
			{showGeneral || shown.length > 0 ? (
				<TableArea plain open label={translator.t("memory.tab.projects")}>
					<table class="vw-table vw-table--rows">
						<thead>
							<tr>
								<th scope="col">{translator.t("memory.column.project")}</th>
								<th scope="col">{translator.t("common.state")}</th>
								<th scope="col" class="vw-num">
									{translator.t("memory.column.grants")}
								</th>
								<th scope="col">{translator.t("memory.column.aliases")}</th>
								<th scope="col" class="vw-cell-end">
									<span class="vw-sr">{translator.t("common.actions")}</span>
								</th>
							</tr>
						</thead>
						<tbody>
							{showGeneral ? (
								<Row
									id="general"
									onOpen={() => navigate(recordsRoute("general"))}
								>
									<th scope="row" class="vw-cell-head">
										<span class="vw-cell-title">
											<Icon name="layers" />
											<span class="vw-term">
												<Link
													route={recordsRoute("general")}
													class="vw-row-link"
													skipTab
												>
													{general}
												</Link>
												<Tip
													label={general}
													text={translator.t("memory.help.general")}
												/>
											</span>
										</span>
									</th>
									<td colSpan={4} />
								</Row>
							) : null}
							{shown.map((project) => {
								const path = project.display_path;
								const route = recordsRoute(project.project_id);
								return (
									<Row
										key={project.project_id}
										id={project.project_id}
										onOpen={() => navigate(route)}
									>
										<th scope="row" class="vw-cell-head">
											<span class="vw-cell-title">
												<Icon name="folder" />
												<span class="vw-cell-main">
													<Link route={route} class="vw-row-link" skipTab>
														<bdi>{path}</bdi>
													</Link>
												</span>
											</span>
										</th>
										<td class="vw-fact">
											<span class="vw-cell-label">
												{`${translator.t("common.state")}: `}
											</span>
											<Chip
												tone={
													project.state === "active" ? "success" : "warning"
												}
											>
												{translator.t(`memory.state.${project.state}`)}
											</Chip>
										</td>
										<td class="vw-fact vw-num">
											<span class="vw-only-desk">
												{formatInteger(translator, project.grants)}
											</span>
											<span class="vw-only-phone">
												{translator.plural("memory.row.grants", project.grants)}
											</span>
										</td>
										<td class="vw-fact vw-fact--fold">
											<Aliases project={project} />
										</td>

										<td class="vw-cell-end vw-cell-end--action">
											<RowMenu
												label={translator.t("memory.row.actions", { path })}
												actions={actionsOf(project)}
												facts={JSON.stringify([revision, project])}
												blocked={busy}
											/>
										</td>
									</Row>
								);
							})}
						</tbody>
					</table>
				</TableArea>
			) : null}
			{state.projects.length === 0 ? (
				<p class="vw-empty">{translator.t("memory.projects.empty")}</p>
			) : shown.length === 0 && !showGeneral ? (
				<p class="vw-empty">{translator.t("memory.search.none")}</p>
			) : null}
		</>
	);
}

/**
 * The import section. It is always there, also with no staged item, and it says what import is
 * and how items arrive. A row opens the staged items of its project.
 */
function Imports({ data }: { data: OwnerApiMemory }): JSX.Element {
	const translator = useTranslator();
	const { navigate } = useConsole();
	const staged = Object.entries(data.imports);
	const title = translator.t("memory.staged");
	return (
		<>
			<div class="vw-term vw-subhead">
				<h2 class="vw-h3">{title}</h2>
				<Tip label={title} text={translator.t("memory.help.staged")} />
			</div>
			{staged.length === 0 ? (
				<div class="vw-empty vw-prose">
					<p>{translator.t("import.empty")}</p>
					<p>{translator.t("memory.import.arrive")}</p>
				</div>
			) : (
				<TableArea plain label={title}>
					<table class="vw-table vw-table--rows">
						<thead>
							<tr>
								<th scope="col">{translator.t("memory.column.project")}</th>
								<th scope="col" class="vw-num">
									{title}
								</th>
							</tr>
						</thead>
						<tbody>
							{staged.map(([projectId, count]) => {
								const route: Route = { screen: "import", project: projectId };
								return (
									<Row
										key={projectId}
										id={`import:${projectId}`}
										onOpen={() => navigate(route)}
									>
										<th scope="row" class="vw-cell-head">
											<span class="vw-cell-title">
												<Icon name="folder" />
												<span class="vw-cell-main">
													<Link route={route} class="vw-row-link" skipTab>
														<bdi>{projectPath(data.state, projectId)}</bdi>
													</Link>
												</span>
											</span>
										</th>
										<td class="vw-fact vw-num">
											<span class="vw-only-desk">
												{formatInteger(translator, count)}
											</span>
											<span class="vw-only-phone">
												{translator.plural("memory.import.row", count)}
											</span>
										</td>
									</Row>
								);
							})}
						</tbody>
					</table>
				</TableArea>
			)}
		</>
	);
}

/** The enrolled machines section. */
function Machines(props: { data: OwnerApiMemory; actions: Actions }) {
	const translator = useTranslator();
	const { state } = props.data;
	const { changes, act, ask } = props.actions;
	const { busy } = changes;
	const revision = state.owner_revision;
	if (state.grants.length === 0)
		return <p class="vw-empty">{translator.t("memory.machines.empty")}</p>;
	/** One capture or recall switch of a grant. The other control keeps its value. */
	const control = (
		grant: MemoryOwnerGrant,
		which: "capture_enabled" | "recall_enabled",
		name: string,
	) => (
		<Button
			role="switch"
			class="vw-switch"
			aria-checked={grant[which]}
			aria-label={translator.t(
				which === "capture_enabled"
					? "memory.switch.capture"
					: "memory.switch.recall",
				{ name },
			)}
			blocked={busy}
			onClick={() =>
				void act(
					`${which}:${grant.grant_id}`,
					{
						action: "set_grant_controls",
						grant_id: grant.grant_id,
						capture_enabled: grant.capture_enabled,
						recall_enabled: grant.recall_enabled,
						[which]: !grant[which],
					},
					translator.t("memory.switch.done"),
					revision,
				)
			}
		/>
	);
	return (
		<TableArea label={translator.t("memory.tab.machines")}>
			<table class="vw-table vw-table--stack">
				<thead>
					<tr>
						<th scope="col">{translator.t("clients.column.client")}</th>
						<th scope="col">{translator.t("memory.column.role")}</th>
						<th scope="col">{translator.t("memory.column.project")}</th>
						<th scope="col">{translator.t("memory.column.lastUsed")}</th>
						<th scope="col">{translator.t("memory.column.capture")}</th>
						<th scope="col">{translator.t("memory.column.recall")}</th>
						<th scope="col">{translator.t("common.actions")}</th>
					</tr>
				</thead>
				<tbody>
					{state.grants.map((grant) => {
						const name = grant.client_name.trim() || grant.client_id;
						return (
							<tr key={grant.grant_id}>
								<th scope="row" class="vw-cell-head">
									<span class="vw-cell-main">
										<bdi>{name}</bdi>
										<small>{grant.client_id}</small>
									</span>
								</th>
								<td data-label={translator.t("memory.column.role")}>
									{translator.t(`memory.role.${grant.role}`)}
								</td>
								<td data-label={translator.t("memory.column.project")}>
									{grant.project_id === null ? (
										translator.t("memory.noProject")
									) : (
										<span class="vw-cell-main">
											<bdi>{projectPath(state, grant.project_id)}</bdi>
											<small>{grant.project_id}</small>
										</span>
									)}
								</td>
								<td data-label={translator.t("memory.column.lastUsed")}>
									<span class="vw-cell-main">
										{grant.last_used_at === null
											? translator.t("common.never")
											: formatDateTime(translator, grant.last_used_at)}
										<small>
											{translator.t("memory.created", {
												time: formatDateTime(translator, grant.created_at),
											})}
										</small>
									</span>
								</td>
								<td data-label={translator.t("memory.column.capture")}>
									{control(grant, "capture_enabled", name)}
								</td>
								<td data-label={translator.t("memory.column.recall")}>
									{control(grant, "recall_enabled", name)}
								</td>
								<td data-label={translator.t("common.actions")}>
									<RowMenu
										label={translator.t("memory.row.actions", { path: name })}
										facts={JSON.stringify([revision, grant])}
										blocked={busy}
										actions={[
											{
												id: "revoke",
												label: translator.t("memory.revoke.label", { name }),
												danger: true,
												run: () =>
													ask({
														id: `revoke:${grant.grant_id}`,
														title: translator.t("clients.revoke.title", {
															name,
														}),
														body: translator.t("memory.revoke.body", { name }),
														confirm: translator.t("clients.revoke.confirm"),
														done: translator.t("clients.revoke.done"),
														action: {
															action: "revoke_client",
															grant_id: grant.grant_id,
														},
														revision,
													}),
											},
										]}
									/>
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</TableArea>
	);
}

/** The semantic recall section: the budget, its use and the form that changes it. */
function Recall(props: { data: OwnerApiMemory; actions: Actions }) {
	const translator = useTranslator();
	const { state, issues, budget_source: source } = props.data;
	const { changes, act } = props.actions;
	const { daily_recalls: daily, monthly_recalls: monthly } = state.budget;
	const [draft, setDraft] = useState({
		daily: String(daily),
		monthly: String(monthly),
		zero: false,
	});
	const dailyId = useId();
	const monthlyId = useId();
	const errorId = useId();
	const [invalid, setInvalid] = useState<TextKey | null>(null);
	const use = issues.budget_use;
	/** One count field of the budget form. */
	const field = (id: string, key: "daily" | "monthly", label: TextKey) => (
		<label class="vw-field" for={id}>
			<span>{translator.t(label)}</span>
			<input
				id={id}
				class="vw-input"
				type="text"
				inputMode="numeric"
				pattern="[0-9]*"
				maxLength={7}
				autocomplete="off"
				required
				aria-invalid={
					invalid !== null && parseBudgetCount(draft[key]) === null
						? "true"
						: undefined
				}
				aria-describedby={invalid ? errorId : undefined}
				value={draft[key]}
				onInput={(event) =>
					setDraft({ ...draft, [key]: event.currentTarget.value })
				}
			/>
		</label>
	);
	/** Check both fields, then send the budget. A field that is not a count sends nothing. */
	const save = () => {
		const dailyCount = parseBudgetCount(draft.daily);
		const monthlyCount = parseBudgetCount(draft.monthly);
		if (dailyCount === null || monthlyCount === null) {
			setInvalid("memory.budget.invalid");
			return;
		}
		if (dailyCount > monthlyCount) {
			setInvalid("memory.budget.order");
			return;
		}
		setInvalid(null);
		void act(
			"budget",
			{
				action: "set_semantic_budget",
				budget: { daily_recalls: dailyCount, monthly_recalls: monthlyCount },
				confirm_zero: draft.zero,
			},
			translator.t("memory.budget.done"),
			state.owner_revision,
		);
	};
	return (
		<>
			<div class="vw-prose">
				<p>
					{translator.t(
						source === "default"
							? "memory.budget.default"
							: "memory.budget.owner",
						{ daily, monthly },
					)}
					{daily === 0 || monthly === 0
						? ` ${translator.t("memory.budget.off")}`
						: ""}
				</p>
				<p>
					{use === null
						? translator.t("memory.use.none")
						: translator.t("memory.use.counts", {
								today: use.today_recalls,
								month: use.month_recalls,
								reserve: use.recovery_reserve,
							})}
				</p>
			</div>
			<form
				class="vw-form"
				noValidate
				onSubmit={(event) => {
					event.preventDefault();
					save();
				}}
			>
				<div class="vw-form-row">
					{field(dailyId, "daily", "memory.budget.daily")}
					{field(monthlyId, "monthly", "memory.budget.monthly")}
				</div>
				{invalid ? (
					<p id={errorId} class="vw-notice vw-notice--danger" role="alert">
						{translator.t(invalid)}
					</p>
				) : null}
				<label class="vw-row">
					<input
						type="checkbox"
						class="vw-check"
						checked={draft.zero}
						onChange={(event) =>
							setDraft({ ...draft, zero: event.currentTarget.checked })
						}
					/>
					{translator.t("memory.budget.confirmZero")}
				</label>
				<div class="vw-actions vw-actions--start">
					<Button
						type="submit"
						class="vw-btn vw-btn--primary"
						blocked={changes.busy}
					>
						{changes.pending === "budget"
							? translator.t("common.working")
							: translator.t("memory.budget.save")}
					</Button>
				</div>
			</form>
		</>
	);
}

/** The health section: open issues, open conflicts and quarantined files. */
function Health(props: { data: OwnerApiMemory; actions: Actions }) {
	const translator = useTranslator();
	const { state, issues, conflicts, quarantine } = props.data;
	const { changes, act } = props.actions;
	return (
		<>
			<Section
				title={translator.t("memory.issues")}
				note={translator.t("memory.issues.note")}
			>
				{issues.issues.length === 0 ? (
					<p class="vw-empty">{translator.t("memory.issues.empty")}</p>
				) : (
					<ul class="vw-list">
						{issues.issues.map((issue) => (
							<li key={`${issue.kind}:${issue.scope}:${issue.subject}`}>
								<p>
									<bdi>{issueText(translator, issue, state)}</bdi>
								</p>
								<small>
									{translator.t("memory.issues.firstSeen", {
										time: formatDateTime(translator, issue.first_seen),
									})}
								</small>
							</li>
						))}
					</ul>
				)}
			</Section>
			<Section
				title={translator.t("memory.conflicts")}
				note={translator.t("memory.conflicts.note")}
			>
				{conflicts.length === 0 ? (
					<p class="vw-empty">{translator.t("memory.conflicts.empty")}</p>
				) : (
					<ul class="vw-list">
						{conflicts.map((conflict) => (
							<li key={conflict.conflict_id}>
								<p class="vw-mono">
									<bdi>{conflict.path}</bdi>
								</p>
								<small>
									{translator.t("memory.conflicts.opened", {
										project: projectPath(state, conflict.project_id),
										time: formatDateTime(translator, conflict.created_at),
									})}
								</small>
								<div class="vw-actions vw-actions--start">
									<Button
										class="vw-btn vw-btn--outline"
										blocked={changes.busy}
										aria-label={translator.t("memory.conflicts.resolve.label", {
											path: conflict.path,
										})}
										onClick={() =>
											void act(
												`resolve:${conflict.conflict_id}`,
												{
													action: "resolve_conflict",
													conflict_id: conflict.conflict_id,
												},
												translator.t("memory.conflicts.done"),
												state.owner_revision,
											)
										}
									>
										{translator.t("memory.conflicts.resolve")}
									</Button>
								</div>
							</li>
						))}
					</ul>
				)}
			</Section>
			<Section
				title={translator.t("memory.quarantine")}
				note={translator.t("memory.quarantine.note")}
			>
				{quarantine.paths.length === 0 ? (
					<p class="vw-empty">{translator.t("memory.quarantine.empty")}</p>
				) : (
					<ul class="vw-list vw-mono">
						{quarantine.paths.map((path) => (
							<li key={path}>
								<bdi>{path}</bdi>
							</li>
						))}
					</ul>
				)}
				{quarantine.more ? (
					<p class="vw-note">{translator.t("memory.quarantine.more")}</p>
				) : null}
			</Section>
		</>
	);
}

/** Title and note texts of each tab. */
const TAB_TEXTS: Readonly<Record<Tab, readonly [TextKey, TextKey | null]>> = {
	projects: ["memory.tab.projects", "memory.projects.note"],
	import: ["memory.import", "memory.import.note"],
	machines: ["memory.tab.machines", "memory.machines.note"],
	recall: ["memory.tab.recall", "memory.recall.note"],
	health: ["memory.tab.health", null],
};

/**
 * The memory screen. `tab` is the section that the URL names, so a link can open one section
 * and the Back button of the browser leaves the screen. Without it, the project list shows.
 */
export function MemoryScreen(props: { tab?: MemoryTab }): JSX.Element {
	const { api, navigate, notify } = useConsole();
	const translator = useTranslator();
	const live = useLive("memory", (signal) =>
		api.read("/memory", OwnerApiMemorySchema, signal),
	);
	const changes = useChanges(live, "memory");
	const tab: Tab = props.tab ?? "projects";
	/** Show another section. It replaces the history entry, so Back leaves the screen. */
	const setTab = (next: Tab) => navigate(tabRoute(next), { replace: true });
	const [pending, setPending] = useState<Pending | null>(null);
	const tabsId = useId();
	const shown = live.state.data?.state.owner_revision;

	/**
	 * Send one action with `revision`, the owner revision of the facts that the owner read, then
	 * load fresh data. It never uses a revision that arrived after the owner decided.
	 */
	const act = async (
		id: string,
		action: ActionBody,
		done: string,
		revision: number,
	) => {
		const { confirm_zero: confirmZero, ...rest } = action;
		const result = await changes.run(id, () =>
			api.change(
				"/memory/actions",
				{
					action: { ...rest, expected_owner_revision: revision },
					confirm_zero: confirmZero === true,
				},
				OwnerApiMemoryActionResultSchema,
			),
		);
		if (result?.ok) {
			setPending(null);
			notify(done);
		}
		// A refusal often means that the state changed, so the screen always reads it again.
		await live.refresh();
		return result?.ok === true;
	};
	const actions: Actions = {
		changes,
		act,
		ask: (next) => {
			const now = live.peek().data;
			changes.clear();
			setPending({
				...next,
				reviewed: now ? targetFacts(now.state, next.action) : null,
				stale: false,
			});
		},
	};
	/** Tell if the target of the open confirmation differs from the facts that the owner read. */
	const targetMoved = (state: MemoryOwnerState | undefined) =>
		pending !== null &&
		state !== undefined &&
		targetFacts(state, pending.action) !== pending.reviewed;
	const failedCode =
		changes.failed?.failure.kind === "refused"
			? changes.failed.failure.code
			: null;
	// The dialog shows facts of one owner revision. When the state moved, when the server said
	// so, or when the target left, the owner must read the current facts before a new decision.
	const moved =
		pending !== null &&
		changes.pending !== pending.id &&
		((shown !== undefined && shown !== pending.revision) ||
			targetMoved(live.state.data?.state) ||
			(failedCode !== null && REVIEW_AGAIN.includes(failedCode)));
	// A confirmation that a change ended stays ended until the owner closes it.
	useEffect(() => {
		if (moved && pending && !pending.stale)
			setPending({ ...pending, stale: true });
	}, [moved, pending]);
	const ended = moved || pending?.stale === true;
	const edges = useScrollEdges(tab);
	/** Move between tabs with the arrow keys, as the tab pattern needs. */
	const onTabKey = (event: KeyboardEvent) => {
		const step =
			event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
		if (step === 0) return;
		event.preventDefault();
		const next =
			TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length] ?? tab;
		setTab(next);
		document.getElementById(`${tabsId}-${next}`)?.focus();
	};
	return (
		<>
			<Heading
				title={translator.t("nav.memory")}
				lead={translator.t("memory.lead")}
				live={live}
			/>
			<Loaded live={live}>
				{(data) => {
					const [, note] = TAB_TEXTS[tab];
					const panel = { data, actions };
					const staged = Object.values(data.imports).reduce(
						(sum, count) => sum + count,
						0,
					);
					return (
						<>
							<div
								ref={edges.list}
								class={`vw-tabs vw-tabs--section${edges.start ? " is-more-start" : ""}${edges.end ? " is-more-end" : ""}`}
								role="tablist"
								aria-label={translator.t("memory.tabs")}
							>
								{TABS.map((name) => (
									<button
										key={name}
										type="button"
										role="tab"
										id={`${tabsId}-${name}`}
										class="vw-tab"
										data-tab={name}
										aria-selected={name === tab}
										aria-controls={`${tabsId}-panel`}
										tabIndex={name === tab ? 0 : -1}
										onClick={() => setTab(name)}
										onKeyDown={onTabKey}
									>
										{name === "import" && staged > 0
											? translator.t("memory.import.count", {
													count: formatInteger(translator, staged),
												})
											: translator.t(TAB_TEXTS[name][0])}
									</button>
								))}
							</div>
							<div
								role="tabpanel"
								id={`${tabsId}-panel`}
								aria-labelledby={`${tabsId}-${tab}`}
							>
								{note ? <p class="vw-note">{translator.t(note)}</p> : null}
								{pending === null ? (
									<FailureNotice
										failure={changes.failed?.failure ?? null}
										unverified={changes.unverified}
									/>
								) : null}
								{tab === "projects" ? <Projects {...panel} /> : null}
								{tab === "import" ? <Imports data={data} /> : null}
								{tab === "machines" ? <Machines {...panel} /> : null}
								{tab === "recall" ? (
									<Recall
										key={`${data.state.budget.daily_recalls}:${data.state.budget.monthly_recalls}`}
										{...panel}
									/>
								) : null}
								{tab === "health" ? <Health {...panel} /> : null}
							</div>
						</>
					);
				}}
			</Loaded>
			{pending ? (
				<ConfirmDialog
					title={pending.title}
					body={pending.body}
					confirm={pending.confirm}
					pending={changes.pending === pending.id}
					failure={changes.failed?.failure ?? null}
					unverified={changes.unverified}
					invalid={ended ? translator.t("memory.review.changed") : undefined}
					onClose={() => {
						setPending(null);
						changes.clear();
					}}
					onConfirm={() => {
						// The newest data can be ahead of the render that the owner saw.
						if (ended) return;
						if (targetMoved(live.peek().data?.state)) {
							setPending({ ...pending, stale: true });
							return;
						}
						void act(
							pending.id,
							pending.action,
							pending.done,
							pending.revision,
						);
					}}
				/>
			) : null}
		</>
	);
}
