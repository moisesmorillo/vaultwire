/**
 * Memory screen: the projects, the enrolled machines, the semantic recall budget and the health
 * of agent memory. Each change carries the owner revision that the screen read, so a change
 * from another place never gets overwritten.
 * @packageDocumentation
 */
import { useConsole } from "@console/context";
import { formatUtcDateTime } from "@console/format";
import { type Changes, useChanges, useLive } from "@console/hooks";
import { type Translator, useTranslator } from "@console/i18n";
import type { TextKey } from "@console/texts";
import {
	Chip,
	ConfirmDialog,
	FailureNotice,
	Heading,
	Link,
	Loaded,
	Section,
} from "@console/ui";
import type {
	MemoryOwnerGrant,
	MemoryOwnerIssue,
	MemoryOwnerState,
	OwnerApiMemory,
} from "@vaultwire/protocol";
import type { JSX } from "preact";
import { useId, useState } from "preact/hooks";

/** Largest budget value. It equals `MEMORY_SEMANTIC_BUDGET_MAX` of the protocol package. */
const BUDGET_MAX = 1_000_000;

/** A memory action without the owner revision, which `act` adds. */
type ActionBody = Readonly<Record<string, unknown>> & { action: string };

/** Sections of the screen, which the tabs select. */
const TABS = ["projects", "machines", "recall", "health"] as const;

/** One section of the screen. */
type Tab = (typeof TABS)[number];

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
}

/** What each section needs to send a memory action. */
interface Actions {
	/** State of the changes of the screen. */
	changes: Changes;
	/** Send one action now. */
	act(id: string, action: ActionBody, done: string): Promise<boolean>;
	/** Ask for a confirmation, then send the action. */
	ask(pending: Pending): void;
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

/** The projects section. */
function Projects(props: { data: OwnerApiMemory; actions: Actions }) {
	const translator = useTranslator();
	const { state } = props.data;
	const { changes, act, ask } = props.actions;
	const busy = changes.pending !== null;
	if (state.projects.length === 0)
		return <p class="vw-empty">{translator.t("memory.projects.empty")}</p>;
	return (
		<div class="vw-table-wrap">
			<table class="vw-table">
				<thead>
					<tr>
						<th scope="col">{translator.t("memory.column.project")}</th>
						<th scope="col">{translator.t("common.state")}</th>
						<th scope="col" class="vw-num">
							{translator.t("memory.column.grants")}
						</th>
						<th scope="col">{translator.t("memory.column.aliases")}</th>
						<th scope="col">{translator.t("common.actions")}</th>
					</tr>
				</thead>
				<tbody>
					{state.projects.map((project) => {
						const active = project.state === "active";
						const path = project.display_path;
						return (
							<tr key={project.project_id}>
								<th scope="row" class="vw-cell-head">
									<span class="vw-cell-main">
										<bdi>{path}</bdi>
										<small>{project.project_id}</small>
									</span>
								</th>
								<td>
									<Chip tone={active ? "success" : "warning"}>
										{translator.t(`memory.state.${project.state}`)}
									</Chip>
								</td>
								<td class="vw-num">{project.grants}</td>
								<td>
									<ul class="vw-list">
										{project.aliases.map((alias) => (
											<li key={alias.remote_key} class="vw-row vw-row--wrap">
												<bdi>{alias.display}</bdi>
												<span class="vw-muted">
													{translator.t(`memory.state.${alias.state}`)}
												</span>
												{alias.state === "active" ? (
													<button
														type="button"
														class="vw-btn vw-btn--link"
														disabled={busy}
														aria-label={translator.t("memory.withdraw.label", {
															alias: alias.display,
														})}
														onClick={() =>
															ask({
																id: `withdraw:${alias.remote_key}`,
																title: translator.t("memory.withdraw.title", {
																	alias: alias.display,
																}),
																body: translator.t("memory.withdraw.body", {
																	alias: alias.display,
																	path,
																}),
																confirm: translator.t(
																	"memory.withdraw.confirm",
																),
																done: translator.t("memory.withdraw.done"),
																action: {
																	action: "withdraw_alias",
																	remote_key: alias.remote_key,
																},
															})
														}
													>
														{translator.t("memory.withdraw")}
													</button>
												) : null}
											</li>
										))}
									</ul>
								</td>
								<td>
									<div class="vw-row vw-row--wrap">
										<button
											type="button"
											class="vw-btn vw-btn--outline"
											disabled={busy}
											aria-label={`${translator.t(active ? "memory.suspend" : "memory.resume")}: ${path}`}
											onClick={() =>
												void act(
													`state:${project.project_id}`,
													{
														action: "set_project_state",
														project_id: project.project_id,
														state: active ? "suspended" : "active",
													},
													translator.t(
														active
															? "memory.suspend.done"
															: "memory.resume.done",
													),
												)
											}
										>
											{translator.t(
												active ? "memory.suspend" : "memory.resume",
											)}
										</button>
										{project.grants === 0 ? (
											<button
												type="button"
												class="vw-btn vw-btn--danger"
												disabled={busy}
												aria-label={`${translator.t("memory.delete")}: ${path}`}
												onClick={() =>
													ask({
														id: `delete:${project.project_id}`,
														title: translator.t("memory.delete.title", {
															path,
														}),
														body: translator.t("memory.delete.body", { path }),
														confirm: translator.t("memory.delete.confirm"),
														done: translator.t("memory.delete.done"),
														action: {
															action: "delete_project",
															project_id: project.project_id,
														},
													})
												}
											>
												{translator.t("memory.delete")}
											</button>
										) : null}
									</div>
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

/** The enrolled machines section. */
function Machines(props: { data: OwnerApiMemory; actions: Actions }) {
	const translator = useTranslator();
	const { state } = props.data;
	const { changes, act, ask } = props.actions;
	const busy = changes.pending !== null;
	if (state.grants.length === 0)
		return <p class="vw-empty">{translator.t("memory.machines.empty")}</p>;
	/** One capture or recall switch of a grant. The other control keeps its value. */
	const control = (
		grant: MemoryOwnerGrant,
		which: "capture_enabled" | "recall_enabled",
		name: string,
	) => (
		<button
			type="button"
			role="switch"
			class="vw-switch"
			aria-checked={grant[which]}
			aria-label={translator.t(
				which === "capture_enabled"
					? "memory.switch.capture"
					: "memory.switch.recall",
				{ name },
			)}
			disabled={busy}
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
				)
			}
		/>
	);
	return (
		<div class="vw-table-wrap">
			<table class="vw-table">
				<thead>
					<tr>
						<th scope="col">{translator.t("memory.column.client")}</th>
						<th scope="col" class="vw-hide-narrow">
							{translator.t("memory.column.role")}
						</th>
						<th scope="col">{translator.t("memory.column.project")}</th>
						<th scope="col" class="vw-hide-narrow">
							{translator.t("memory.column.lastUsed")}
						</th>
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
								<td class="vw-hide-narrow">{grant.role}</td>
								<td>
									{grant.project_id === null ? (
										translator.t("memory.noProject")
									) : (
										<span class="vw-cell-main">
											<bdi>{projectPath(state, grant.project_id)}</bdi>
											<small>{grant.project_id}</small>
										</span>
									)}
								</td>
								<td class="vw-hide-narrow">
									<span class="vw-cell-main">
										{grant.last_used_at === null
											? translator.t("common.never")
											: formatUtcDateTime(translator, grant.last_used_at)}
										<small>
											{translator.t("memory.created", {
												time: formatUtcDateTime(translator, grant.created_at),
											})}
										</small>
									</span>
								</td>
								<td>{control(grant, "capture_enabled", name)}</td>
								<td>{control(grant, "recall_enabled", name)}</td>
								<td>
									<button
										type="button"
										class="vw-btn vw-btn--danger"
										disabled={busy}
										aria-label={translator.t("memory.revoke.label", { name })}
										onClick={() =>
											ask({
												id: `revoke:${grant.grant_id}`,
												title: translator.t("memory.revoke.title", { name }),
												body: translator.t("memory.revoke.body", { name }),
												confirm: translator.t("memory.revoke.confirm"),
												done: translator.t("memory.revoke.done"),
												action: {
													action: "revoke_client",
													grant_id: grant.grant_id,
												},
											})
										}
									>
										{translator.t("memory.revoke")}
									</button>
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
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
	const use = issues.budget_use;
	/** One number field of the budget form. */
	const field = (id: string, key: "daily" | "monthly", label: TextKey) => (
		<label class="vw-field" for={id}>
			<span>{translator.t(label)}</span>
			<input
				id={id}
				class="vw-input"
				type="number"
				inputMode="numeric"
				min={0}
				max={BUDGET_MAX}
				step={1}
				required
				value={draft[key]}
				onInput={(event) =>
					setDraft({ ...draft, [key]: event.currentTarget.value })
				}
			/>
		</label>
	);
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
					void act(
						"budget",
						{
							action: "set_semantic_budget",
							budget: {
								daily_recalls: Number(draft.daily),
								monthly_recalls: Number(draft.monthly),
							},
							confirm_zero: draft.zero,
						},
						translator.t("memory.budget.done"),
					);
				}}
			>
				<div class="vw-form-row">
					{field(dailyId, "daily", "memory.budget.daily")}
					{field(monthlyId, "monthly", "memory.budget.monthly")}
				</div>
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
					<button
						type="submit"
						class="vw-btn vw-btn--primary"
						disabled={changes.pending !== null}
					>
						{changes.pending === "budget"
							? translator.t("common.working")
							: translator.t("memory.budget.save")}
					</button>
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
										time: formatUtcDateTime(translator, issue.first_seen),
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
										time: formatUtcDateTime(translator, conflict.created_at),
									})}
								</small>
								<div class="vw-actions vw-actions--start">
									<button
										type="button"
										class="vw-btn vw-btn--outline"
										disabled={changes.pending !== null}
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
											)
										}
									>
										{translator.t("memory.conflicts.resolve")}
									</button>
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

/** Links to the memories of each scope and to the staged imports of each project. */
function Shortcuts({ data }: { data: OwnerApiMemory }): JSX.Element {
	const translator = useTranslator();
	const { state, imports } = data;
	const staged = state.projects.filter(
		(project) => imports[project.project_id],
	);
	return (
		<>
			<Section
				title={translator.t("memory.memories")}
				note={translator.t("memory.memories.note")}
			>
				<ul class="vw-links">
					{state.projects.map((project) => (
						<li key={project.project_id}>
							<Link
								route={{ screen: "records", scope: project.project_id }}
								class="vw-btn vw-btn--outline"
							>
								<bdi>{project.display_path}</bdi>
							</Link>
						</li>
					))}
					<li>
						<Link
							route={{ screen: "records", scope: "general" }}
							class="vw-btn vw-btn--outline"
						>
							{translator.t("memory.general")}
						</Link>
					</li>
				</ul>
			</Section>
			{staged.length > 0 ? (
				<Section
					title={translator.t("memory.import")}
					note={translator.t("memory.import.note")}
				>
					<ul class="vw-links">
						{staged.map((project) => (
							<li key={project.project_id}>
								<Link
									route={{ screen: "import", project: project.project_id }}
									class="vw-btn vw-btn--outline"
								>
									<bdi>
										{translator.plural(
											"memory.import.link",
											imports[project.project_id] ?? 0,
											{ path: project.display_path },
										)}
									</bdi>
								</Link>
							</li>
						))}
					</ul>
				</Section>
			) : null}
		</>
	);
}

/** Title and note texts of each tab. */
const TAB_TEXTS: Readonly<Record<Tab, readonly [TextKey, TextKey | null]>> = {
	projects: ["memory.tab.projects", "memory.projects.note"],
	machines: ["memory.tab.machines", "memory.machines.note"],
	recall: ["memory.tab.recall", "memory.recall.note"],
	health: ["memory.tab.health", null],
};

/** The memory screen. */
export function MemoryScreen(): JSX.Element {
	const { api, notify } = useConsole();
	const translator = useTranslator();
	const changes = useChanges();
	const live = useLive("memory", () => api.read<OwnerApiMemory>("/memory"));
	const [tab, setTab] = useState<Tab>("projects");
	const [pending, setPending] = useState<Pending | null>(null);
	const tabsId = useId();
	const revision = live.state.data?.state.owner_revision;

	/** Send one action with the owner revision that the screen shows, then load fresh data. */
	const act = async (id: string, action: ActionBody, done: string) => {
		if (revision === undefined) return false;
		const { confirm_zero: confirmZero, ...rest } = action;
		const result = await changes.run(id, () =>
			api.change<{ owner_revision: number }>("/memory/actions", {
				action: { ...rest, expected_owner_revision: revision },
				confirm_zero: confirmZero === true,
			}),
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
			changes.clear();
			setPending(next);
		},
	};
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
				title={translator.t("memory.title")}
				lead={translator.t("memory.lead")}
				live={live}
			/>
			<Loaded live={live}>
				{(data) => {
					const [, note] = TAB_TEXTS[tab];
					const panel = { data, actions };
					return (
						<>
							<Shortcuts data={data} />
							<div
								class="vw-tabs vw-tabs--section"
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
										aria-selected={name === tab}
										aria-controls={`${tabsId}-panel`}
										tabIndex={name === tab ? 0 : -1}
										onClick={() => setTab(name)}
										onKeyDown={onTabKey}
									>
										{translator.t(TAB_TEXTS[name][0])}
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
									<FailureNotice failure={changes.failed?.failure ?? null} />
								) : null}
								{tab === "projects" ? <Projects {...panel} /> : null}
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
					onClose={() => {
						setPending(null);
						changes.clear();
					}}
					onConfirm={() => void act(pending.id, pending.action, pending.done)}
				/>
			) : null}
		</>
	);
}
