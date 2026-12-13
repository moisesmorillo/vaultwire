import type { OwnerServiceMetadata } from "@worker/transport/owner-pages/shell";
import { renderOwnerShell } from "@worker/transport/owner-pages/shell";

/** Escaped memory binding facts and one CSRF value for the owner memory page. */
export interface MemoryPageViewModel {
	/** CSRF value that every form on the page sends back once. */
	csrf: string;
	/** Optional service facts for the shell footer. */
	service?: OwnerServiceMetadata;
	/** Bounded project list. Every string is already escaped. */
	projects: readonly {
		projectId: string;
		displayPath: string;
		/** `active` or `suspended`. */
		state: string;
		/** Number of live provider grants of the project: not revoked and not removed. */
		grants: number;
		aliases: readonly {
			/** Normalized remote key, escaped for text and attribute contexts. */
			remoteKey: string;
			display: string;
			/** `active` or `withdrawn`. */
			state: string;
		}[];
	}[];
}

/**
 * Render the owner memory page: projects, their remote aliases and grant counts, with forms to
 * suspend or resume a project and to withdraw an active alias. It shows binding metadata only,
 * never memory content.
 */
export function renderMemoryPage(view: MemoryPageViewModel): string {
	const csrf = `<input type="hidden" name="csrf" value="${view.csrf}">`;
	const rows = view.projects
		.map((project) => {
			const next = project.state === "active" ? "suspended" : "active";
			const label = project.state === "active" ? "Suspend" : "Resume";
			const aliases = project.aliases
				.map(
					(alias) =>
						`<li>${alias.display} <span class="muted">${alias.state}</span>${
							alias.state === "active"
								? `<form method="post" action="/owner/memory/aliases/withdraw">${csrf}<input type="hidden" name="remote_key" value="${alias.remoteKey}"><button class="button-danger button-small">Withdraw</button></form>`
								: ""
						}</li>`,
				)
				.join("");
			return `<tr><td><span class="client-name">${project.displayPath}</span><span class="client-id">${project.projectId}</span></td><td>${project.state}</td><td>${project.grants}</td><td><ul class="failed-list">${aliases}</ul></td><td><form method="post" action="/owner/memory/projects/${project.projectId}/state">${csrf}<input type="hidden" name="project_state" value="${next}"><button class="button-secondary button-small">${label}</button></form>${
				project.grants === 0
					? `<form method="post" action="/owner/memory/projects/${project.projectId}/delete">${csrf}<button class="button-danger button-small">Delete</button></form>`
					: ""
			}</td></tr>`;
		})
		.join("");
	return renderOwnerShell(
		"memory",
		`<header class="page-header"><div><p class="owner-eyebrow">Owner console</p><h1>Memory</h1><p>Repository bindings of agent memory. Withdrawing an alias stops every grant pinned to it.</p></div></header><section class="panel"><div class="table-scroll"><table><thead><tr><th>Project</th><th>State</th><th>Grants</th><th>Aliases</th><th>Action</th></tr></thead><tbody>${rows || '<tr><td colspan="5" class="muted">No memory projects.</td></tr>'}</tbody></table></div></section>`,
		view.service,
	);
}
