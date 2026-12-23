import {
	MEMORY_SEMANTIC_BUDGET_MAX,
	type MemoryOwnerGrant,
} from "@vaultwire/protocol";
import { MEMORY_GENERAL_SCOPE } from "@worker/application/memory-notes";
import type { MemoryAdminView } from "@worker/application/memory-owner";
import {
	escapeHtml,
	formatUtcDateTime,
} from "@worker/transport/owner-pages/format";
import {
	budgetUseSentence,
	issueSentence,
} from "@worker/transport/owner-pages/memory-issues";
import { memoryRecordsUrl } from "@worker/transport/owner-pages/memory-records";
import type { OwnerServiceMetadata } from "@worker/transport/owner-pages/shell";
import { renderOwnerShell } from "@worker/transport/owner-pages/shell";

/** Rule of the budget form, also its message after invalid values. */
export const BUDGET_VALUES_MESSAGE = `Write whole numbers from 0 through ${MEMORY_SEMANTIC_BUDGET_MAX}. The daily budget cannot exceed the monthly budget.`;

/** Facts of one owner memory page. The renderer escapes every stored string. */
export interface MemoryPageViewModel {
	/** CSRF value that every form on the page sends back once. */
	csrf: string;
	/** Optional service facts for the shell footer. */
	service?: OwnerServiceMetadata;
	/** Reason of a refused form, as fixed plain text. Absent on a normal page. */
	message?: string;
	/** Memory facts of one Vault transaction, unescaped. */
	view: MemoryAdminView;
}

/** Content of one form: its route, its hidden fields and its button. */
interface FormContent {
	/** Form route. */
	action: string;
	/** Hidden fields, unescaped. */
	fields?: Readonly<Record<string, string>>;
	/** Button label. */
	label: string;
	/** Button style. */
	danger?: boolean;
}

/** Render one hidden form field. */
function hidden(name: string, value: string): string {
	return `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
}

/** Render one section with a heading and an explanation. Both are fixed text. */
function section(heading: string, note: string, content: string): string {
	return `<section class="panel"><h2>${heading}</h2><p class="footnote">${note}</p>${content}</section>`;
}

/** Render a list of already escaped items, or `empty` when the list has none. */
function list(items: readonly string[], empty: string): string {
	return items.length === 0
		? `<p class="muted">${empty}</p>`
		: `<ul class="record-list">${items.map((item) => `<li>${item}</li>`).join("")}</ul>`;
}

/** Render a table of already escaped rows, or `empty` when it has none. */
function table(
	headings: readonly string[],
	rows: readonly string[],
	empty: string,
): string {
	return `<div class="table-scroll"><table><thead><tr>${headings.map((heading) => `<th>${heading}</th>`).join("")}</tr></thead><tbody>${
		rows.join("") ||
		`<tr><td colspan="${headings.length}" class="muted">${empty}</td></tr>`
	}</tbody></table></div>`;
}

/**
 * Render the owner memory page: projects with aliases, enrolled machines with their kill switches,
 * the semantic budget and its use, open issues, open conflicts and quarantine files. Each form
 * carries the CSRF value and the owner revision of the shown state. The page runs no script and
 * shows no note text. It links the record page of each scope, which does. Promotion has no
 * control, because the server does not support it yet.
 */
export function renderMemoryPage(page: MemoryPageViewModel): string {
	const { state, issues, budgetSource, conflicts, quarantine } = page.view;
	const guard =
		hidden("csrf", page.csrf) +
		hidden("expected_owner_revision", String(state.owner_revision));
	/** Render one form with the CSRF value and the owner revision. */
	const form = (content: FormContent): string =>
		`<form method="post" action="${escapeHtml(content.action)}">${guard}${Object.entries(
			content.fields ?? {},
		)
			.map(([name, value]) => hidden(name, value))
			.join(
				"",
			)}<button class="${content.danger ? "button-danger" : "button-secondary"} button-small">${content.label}</button></form>`;
	/** Render one destructive form behind a disclosure that states its effect. */
	const confirmed = (effect: string, content: FormContent): string =>
		`<details class="confirm"><summary>${content.label}</summary><p>${effect}</p>${form({ ...content, label: `Confirm: ${content.label.toLowerCase()}`, danger: true })}</details>`;
	const projectPath = new Map(
		state.projects.map((project) => [project.project_id, project.display_path]),
	);

	const importLinks = state.projects
		.filter((project) => page.view.imports[project.project_id])
		.map((project) => {
			const n = page.view.imports[project.project_id];
			return `<a href="/owner/memory/import?project=${encodeURIComponent(project.project_id)}">${escapeHtml(project.display_path)} (${n} ${n === 1 ? "item" : "items"})</a>`;
		});
	const recordLinks = [
		...state.projects.map((project) => [
			project.project_id,
			project.display_path,
		]),
		[MEMORY_GENERAL_SCOPE, "General memory"],
	].map(
		([scope = "", label = ""]) =>
			`<a href="${memoryRecordsUrl(scope)}">${escapeHtml(label)}</a>`,
	);

	const projects = state.projects.map((project) => {
		const path = escapeHtml(project.display_path);
		const suspend = project.state === "active";
		const route = `/owner/memory/projects/${project.project_id}`;
		const aliases = project.aliases
			.map((alias) => {
				const display = escapeHtml(alias.display);
				return `<li>${display} <span class="muted">${alias.state}</span>${
					alias.state === "active"
						? confirmed(
								`Withdraw ${display} from ${path}. Grants pinned to this alias stop.`,
								{
									action: "/owner/memory/aliases/withdraw",
									fields: { remote_key: alias.remote_key },
									label: "Withdraw",
								},
							)
						: ""
				}</li>`;
			})
			.join("");
		return `<tr><td><span class="client-name">${path}</span><span class="client-id">${project.project_id}</span></td><td>${project.state}</td><td>${project.grants}</td><td><ul class="failed-list">${aliases}</ul></td><td>${form(
			{
				action: `${route}/state`,
				fields: { project_state: suspend ? "suspended" : "active" },
				label: suspend ? "Suspend" : "Resume",
			},
		)}${
			project.grants === 0
				? confirmed(
						`Delete ${path} and its aliases. You cannot undo this action.`,
						{ action: `${route}/delete`, label: "Delete" },
					)
				: ""
		}</td></tr>`;
	});

	/** Render one kill switch of a grant. Its form sends both switch values. */
	const killSwitch = (
		grant: MemoryOwnerGrant,
		which: "capture_enabled" | "recall_enabled",
	): string => {
		const controls = {
			capture_enabled: grant.capture_enabled,
			recall_enabled: grant.recall_enabled,
		};
		const on = controls[which];
		const next = { ...controls, [which]: !on };
		return `<span>${on ? "On" : "Off"}</span>${form({
			action: "/owner/memory/grants/controls",
			fields: {
				grant_id: grant.grant_id,
				capture_enabled: String(next.capture_enabled),
				recall_enabled: String(next.recall_enabled),
			},
			label: on ? "Turn off" : "Turn on",
		})}`;
	};
	const machines = state.grants.map((grant) => {
		const name = escapeHtml(grant.client_name.trim() || grant.client_id);
		const project =
			grant.project_id === null
				? "No project"
				: (projectPath.get(grant.project_id) ?? grant.project_id);
		return `<tr><td><span class="client-name">${name}</span><span class="client-id">${escapeHtml(grant.client_id)}</span></td><td>${grant.role}</td><td>${escapeHtml(project)}</td><td>${grant.last_used_at === null ? "Never" : formatUtcDateTime(grant.last_used_at)}<span class="client-id">Created ${formatUtcDateTime(grant.created_at)}</span></td><td>${killSwitch(grant, "capture_enabled")}</td><td>${killSwitch(grant, "recall_enabled")}</td><td>${confirmed(
			`Revoke ${name}. Every grant of this client stops, its vault grants included.`,
			{
				action: "/owner/memory/grants/revoke",
				fields: { grant_id: grant.grant_id },
				label: "Revoke client",
			},
		)}</td></tr>`;
	});

	const { daily_recalls: daily, monthly_recalls: monthly } = state.budget;
	const off = daily === 0 || monthly === 0;
	const budget = `<p>${
		budgetSource === "default" ? "Default budget" : "Budget set by the owner"
	}: ${daily} recalls per day, ${monthly} per month.${off ? " Semantic recall is off." : ""}</p><p>${budgetUseSentence(issues.budget_use)}</p><form class="budget-form" method="post" action="/owner/memory/budget">${guard}<label>Recalls per UTC day <input type="number" min="0" max="${MEMORY_SEMANTIC_BUDGET_MAX}" step="1" required name="daily_recalls" value="${daily}"></label><label>Recalls per UTC month <input type="number" min="0" max="${MEMORY_SEMANTIC_BUDGET_MAX}" step="1" required name="monthly_recalls" value="${monthly}"></label><label>Confirm a zero budget <input type="checkbox" name="confirm_zero" value="on"></label><button>Save budget</button></form>`;

	const issueItems = issues.issues.map(
		(issue) =>
			`<p>${escapeHtml(issueSentence(issue, state))}</p><span class="muted">First seen ${formatUtcDateTime(issue.first_seen)}</span>`,
	);
	const conflictItems = conflicts.map(
		(conflict) =>
			`<p>${escapeHtml(conflict.path)}</p><span class="muted">${escapeHtml(projectPath.get(conflict.projectId) ?? conflict.projectId)}, opened ${formatUtcDateTime(conflict.createdAt)}</span>${form(
				{
					action: "/owner/memory/conflicts/resolve",
					fields: { conflict_id: conflict.conflictId },
					label: "Mark as resolved",
				},
			)}`,
	);

	return renderOwnerShell(
		"memory",
		`<header class="page-header"><div><p class="owner-eyebrow">Owner console</p><h1>Memory</h1><p>Projects, machines and limits of agent memory.</p></div></header>${
			page.message
				? `<p class="notice" role="alert">${escapeHtml(page.message)}</p>`
				: ""
		}${section(
			"Memories",
			"Read what agents learned.",
			list(recordLinks, ""),
		)}${importLinks.length ? section("Import", "Review staged items before publication.", list(importLinks, "")) : ""}${section(
			"Projects",
			"A suspended project stops all its grants.",
			table(
				["Project", "State", "Grants", "Aliases", "Action"],
				projects,
				"No memory projects.",
			),
		)}${section(
			"Enrolled machines",
			"Each row is one live memory grant. Revoke a machine that you no longer use.",
			table(
				[
					"Client",
					"Role",
					"Project",
					"Last used",
					"Capture",
					"Recall",
					"Action",
				],
				machines,
				"No enrolled machines.",
			),
		)}${section(
			"Semantic recall",
			"The budget is a safety cap. Past the cap, recall uses text only.",
			budget,
		)}${section(
			"Issues",
			"The server closes an issue when a later check or capture passes.",
			list(issueItems, "No open memory issues."),
		)}${section(
			"Conflicts",
			"A conflict note holds a replacement that arrived after its target changed. Both versions stay in the vault. Compare them in Obsidian, then mark the conflict as resolved.",
			list(conflictItems, "No open conflicts."),
		)}${section(
			"Quarantine",
			"Recall never reads these files.",
			list(quarantine.paths.map(escapeHtml), "No files in quarantine.") +
				(quarantine.more ? '<p class="muted">More files exist.</p>' : ""),
		)}`,
		page.service,
	);
}
