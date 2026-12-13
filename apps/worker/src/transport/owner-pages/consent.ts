import { BRAND_MARK_SVG } from "@worker/transport/owner-pages/shell";
import { OWNER_CONSOLE_CSS } from "@worker/transport/owner-pages/tokens.css";

/** Escaped display values for one provider authorization request. */
export interface ConsentPageViewModel {
	/** Client display name escaped for HTML text and title contexts. */
	clientName: string;
	/** Service host escaped for display beside the brand. */
	host: string;
	/** Provider callback URI escaped for HTML text. */
	redirectUri: string;
	/** Escaped provider request time, or null when the provider gives none. */
	requestedOn: string | null;
	/** Protocol scope identifiers escaped for HTML text. */
	scopes: string[];
	/** Provider consent handle escaped for an HTML attribute. */
	handle: string;
}

/**
 * Wrap consent body markup in the shared page shell: styles, brand header, client facts and
 * footer. `view` values are already escaped. `body` is trusted markup built from escaped values.
 */
function renderConsentDocument(
	view: Pick<
		ConsentPageViewModel,
		"clientName" | "host" | "redirectUri" | "requestedOn"
	>,
	body: string,
): string {
	const requestedOn = view.requestedOn
		? `<div><dt>Requested on</dt><dd>${view.requestedOn}</dd></div>`
		: "";
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Authorize ${view.clientName} · Vaultwire</title><style>${OWNER_CONSOLE_CSS}\nbody.consent-page{display:grid;min-height:100vh;place-items:center;padding:24px}.consent-wrap{width:min(100%,560px)}.consent-brand{display:flex;align-items:center;gap:12px;margin:0 0 24px;color:var(--text)}.consent-brand-copy{display:grid}.consent-host{color:var(--subtle);font-size:12px}.consent-card{max-width:560px;background:var(--surface);border-color:var(--highlight-med);box-shadow:none}.consent-details{display:grid;gap:12px;margin:24px 0;padding:16px;background:var(--overlay);border:1px solid var(--highlight-med);border-radius:12px}.consent-details div{display:grid;grid-template-columns:140px minmax(0,1fr);gap:12px}.consent-details dt{color:var(--subtle);font-size:12px}.consent-details dd{margin:0;overflow-wrap:anywhere}.consent-scopes{display:grid;gap:10px;margin:8px 0 0;padding:0;list-style:none}.consent-scopes li{min-width:0}.consent-scope-copy{display:grid;gap:2px;min-width:0}.consent-scope-name{font-weight:600}.consent-scope-description{color:var(--subtle);font-size:12px}.consent-form{display:grid;gap:16px;margin-top:12px}.consent-form label{display:grid;gap:6px}.consent-form input{padding:10px;border:1px solid var(--highlight-med);border-radius:12px;background:var(--highlight-low);color:var(--text)}.consent-form .consent-scope{display:flex;align-items:flex-start;gap:12px}.consent-scopes input[type="checkbox"]{appearance:auto;flex:0 0 18px;width:18px;height:18px;margin:1px 0 0;padding:0;border:0;border-radius:2px;background:transparent;accent-color:var(--rose);cursor:pointer}.consent-scopes input[type="checkbox"]:disabled{cursor:not-allowed}.consent-scopes input[type="checkbox"]:focus{outline:2px solid var(--rose);outline-offset:3px}.consent-actions{display:flex;justify-content:flex-end;gap:10px}.consent-deny{order:0;border:1px solid var(--highlight-high);background:transparent;color:var(--text)}.consent-deny:hover,.consent-deny:active{background:transparent;border-color:var(--highlight-high);color:var(--text)}.consent-actions button[name="decision"][value="approve"]{order:1}.consent-footer{margin-top:20px;color:var(--subtle);font-size:12px}@media(max-width:560px){body.consent-page{padding:16px}.consent-details div{grid-template-columns:1fr;gap:2px}.consent-actions{flex-direction:column}.consent-actions button{width:100%}}</style></head><body class="consent-page"><div class="consent-wrap"><header class="consent-brand"><span class="brand-mark" aria-hidden="true">${BRAND_MARK_SVG}</span><span class="consent-brand-copy"><strong>Vaultwire</strong><span class="consent-host">${view.host}</span></span></header><main class="card card-highlight consent-card"><p class="owner-eyebrow">Authorization request</p><h1>Authorize ${view.clientName}</h1><p>Review the requested permissions before you continue.</p><dl class="consent-details"><div><dt>Application</dt><dd>${view.clientName}</dd></div><div><dt>Redirect URI</dt><dd>${view.redirectUri}</dd></div>${requestedOn}</dl>${body}</main><footer class="consent-footer">Protected by Cloudflare Access. Revoke later from Connected clients.</footer></div></body></html>`;
}

/** Render the Access-protected OAuth consent page from escaped display values. */
export function renderConsentPage(view: ConsentPageViewModel): string {
	const scopes = view.scopes
		.map((scope) => {
			const mandatory = scope === "vault:read";
			const description =
				scope === "vault:read"
					? "read notes (needed)"
					: scope === "vault:write"
						? "create and edit notes"
						: scope === "vault:delete"
							? "delete notes"
							: "";
			const control = mandatory
				? `<input type="checkbox" checked disabled aria-label="${scope} is required"><input type="hidden" name="scope" value="${scope}">`
				: `<input type="checkbox" name="scope" value="${scope}" checked>`;
			return `<li><label class="consent-scope">${control}<span class="consent-scope-copy"><span class="consent-scope-name">${scope}</span><span class="consent-scope-description">${description}</span></span></label></li>`;
		})
		.join("");
	return renderConsentDocument(
		view,
		`<h2>Permissions requested</h2><form class="consent-form" method="post" action="/authorize/consent"><input type="hidden" name="handle" value="${view.handle}"><ul class="consent-scopes">${scopes}</ul><div class="consent-actions"><button name="decision" value="approve">Approve access</button><button class="consent-deny" name="decision" value="deny">Deny</button></div></form>`,
	);
}

/** Escaped display values for one memory authorization request. */
export interface MemoryConsentPageViewModel {
	/** Client display name escaped for HTML text and title contexts. */
	clientName: string;
	/** Service host escaped for display beside the brand. */
	host: string;
	/** Provider callback URI escaped for HTML text. */
	redirectUri: string;
	/** Role of the issuance matrix: `recall`, `adapter` or `importer`. */
	role: "recall" | "adapter" | "importer";
	/** Requested memory scopes escaped for HTML text. */
	scopes: string[];
	/** Normalized display label of the remote, escaped. `null` for an importer. */
	remoteDisplay: string | null;
	/** Raw remote escaped for a hidden attribute. The server normalizes it again on approval. */
	remote: string | null;
	/** Project that already has an active alias for the remote, escaped. */
	aliasProject: { projectId: string; displayPath: string } | null;
	/** Active projects that the owner can choose for a new alias, escaped. */
	projects: Array<{ projectId: string; displayPath: string }>;
	/** Provider consent handle escaped for an HTML attribute. `null` shows a refusal. */
	handle: string | null;
	/** Escaped refusal text shown instead of the form, or `null`. */
	error: string | null;
}

/** Owner-facing description of each memory role. */
const MEMORY_ROLE_DESCRIPTIONS: Readonly<
	Record<MemoryConsentPageViewModel["role"], string>
> = {
	recall: "Memory MCP client: recall for one repository",
	adapter: "Local capture adapter: recall and capture for one repository",
	importer: "Importer: import staging only, no repository binding",
};

/**
 * Render the memory consent page. It shows the role, the normalized remote and the project
 * choice, and never offers a vault scope. With `error` set it shows the refusal and no form.
 */
export function renderMemoryConsentPage(
	view: MemoryConsentPageViewModel,
): string {
	const facts = `<dl class="consent-details"><div><dt>Role</dt><dd>${MEMORY_ROLE_DESCRIPTIONS[view.role]}</dd></div><div><dt>Scopes</dt><dd>${view.scopes.join(" ")}</dd></div>${view.remoteDisplay === null ? "" : `<div><dt>Repository</dt><dd>${view.remoteDisplay}</dd></div>`}</dl>`;
	if (view.error !== null || view.handle === null)
		return renderConsentDocument(
			{ ...view, requestedOn: null },
			`<h2>Memory access</h2>${facts}<p role="alert">${view.error ?? "This request cannot be approved."}</p>`,
		);
	let choice = "";
	if (view.remote !== null) {
		const remote = `<input type="hidden" name="memory_remote" value="${view.remote}">`;
		if (view.aliasProject !== null)
			choice = `${remote}<input type="hidden" name="memory_project" value="${view.aliasProject.projectId}"><p>Bound project: ${view.aliasProject.displayPath} (${view.aliasProject.projectId})</p>`;
		else
			choice = `${remote}<ul class="consent-scopes"><li><label class="consent-scope"><input type="radio" name="memory_project" value="new" checked><span class="consent-scope-copy"><span class="consent-scope-name">New project</span><span class="consent-scope-description">${view.remoteDisplay ?? ""}</span></span></label></li>${view.projects
				.map(
					(project) =>
						`<li><label class="consent-scope"><input type="radio" name="memory_project" value="${project.projectId}"><span class="consent-scope-copy"><span class="consent-scope-name">Alias of ${project.displayPath}</span><span class="consent-scope-description">${project.projectId}</span></span></label></li>`,
				)
				.join("")}</ul>`;
	}
	return renderConsentDocument(
		{ ...view, requestedOn: null },
		`<h2>Memory access</h2>${facts}<form class="consent-form" method="post" action="/authorize/consent"><input type="hidden" name="handle" value="${view.handle}">${choice}<div class="consent-actions"><button name="decision" value="approve">Approve access</button><button class="consent-deny" name="decision" value="deny">Deny</button></div></form>`,
	);
}

/** Escaped display values for one owner console authorization request. */
export interface OwnerConsentPageViewModel
	extends Pick<
		ConsentPageViewModel,
		"clientName" | "host" | "redirectUri" | "requestedOn" | "handle"
	> {
	/** Life of the owner token in whole minutes. The token has no refresh. */
	minutes: number;
}

/**
 * Render the Access-protected consent page for the owner console scope `owner:memory`. The
 * page has no scope choice: the owner approves or denies the one fixed scope.
 */
export function renderOwnerConsentPage(
	view: OwnerConsentPageViewModel,
): string {
	return renderConsentDocument(
		view,
		`<h2>Permissions requested</h2><form class="consent-form" method="post" action="/authorize/consent"><input type="hidden" name="handle" value="${view.handle}"><ul class="consent-scopes"><li><span class="consent-scope-copy"><span class="consent-scope-name">owner:memory</span><span class="consent-scope-description">administer agent memory: projects, aliases, grants, kill switches and the semantic budget. The access ends after ${view.minutes} minutes and does not renew. It gives no vault access.</span></span></li></ul><div class="consent-actions"><button name="decision" value="approve">Approve access</button><button class="consent-deny" name="decision" value="deny">Deny</button></div></form>`,
	);
}
