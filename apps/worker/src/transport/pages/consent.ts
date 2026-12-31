/**
 * OAuth consent pages: vault access, agent memory, the owner console, and the memory refusal.
 * The pages run no script. Each view value is plain text, and this module escapes it.
 * @packageDocumentation
 */
import { type IconName, iconSvg, type LocaleId } from "@vaultwire/ui";
import { sanitizeClientName } from "@worker/application/client-names";
import { escapeHtml } from "@worker/transport/pages/html";
import { renderPage } from "@worker/transport/pages/shell";
import {
	type PageTextKey,
	pageText,
	pageTextPlain,
} from "@worker/transport/pages/texts";

/** Values that each consent variant shows. Each string is plain text, not HTML. */
export interface ConsentFrameView {
	/** Language of the page texts. */
	locale: LocaleId;
	/** Identifier of a registered theme, or null for the system color scheme. */
	theme: string | null;
	/**
	 * Name that the client gives. It is not trusted. The page removes its control, bidi and
	 * invisible characters before display.
	 */
	clientName: string;
	/** Client ID. The page shows it when the name has no visible character. */
	clientId: string;
	/** Host of the service origin. */
	host: string;
	/** Redirect URI of the request, as the provider gives it. */
	redirectUri: string;
	/** Request time as display text, or null when the provider gives none. */
	requestedOn: string | null;
}

/** Display values of one vault authorization request. */
export interface ConsentPageView extends ConsentFrameView {
	/** Requested vault scope identifiers. */
	scopes: readonly string[];
	/** Provider consent handle, which the form sends back. */
	handle: string;
}

/** Path that each consent form posts to. */
const CONSENT_ACTION = "/authorize/consent";

/** Title and description texts of each vault scope. */
const VAULT_SCOPE_TEXTS: Readonly<
	Record<string, { title: PageTextKey; text: PageTextKey }>
> = {
	"vault:read": { title: "scopeReadTitle", text: "scopeReadText" },
	"vault:write": { title: "scopeWriteTitle", text: "scopeWriteText" },
	"vault:delete": { title: "scopeDeleteTitle", text: "scopeDeleteText" },
};

/** Scope that each vault grant needs. The form sends it as a hidden field. */
const MANDATORY_SCOPE = "vault:read";

/** Scope that lets a client remove notes. Its row has a caution. */
const DESTRUCTIVE_SCOPE = "vault:delete";

/** Element ID of the heading that names the group of scope checkboxes. */
const PERMISSIONS_ID = "vw-permissions";

/** Element ID of the delete caution, which the Delete checkbox refers to. */
const DELETE_CAUTION_ID = "vw-delete-caution";

/** The one scope of the owner console. Its page offers no choice. */
const OWNER_SCOPE = "owner:memory";

/** One `dt` and `dd` pair. The caller escapes `label` and `value`. */
function fact(label: string, value: string): string {
	return `<dt>${label}</dt><dd>${value}</dd>`;
}

/**
 * The two decision buttons. Deny is first in the document and on screen, with the same size
 * as Approve. A browser uses the first submit button when a person presses Enter in a field,
 * so that default submission grants nothing. The focus order is the screen order.
 */
function decisionButtons(locale: LocaleId): string {
	return `<div class="vw-actions"><button class="vw-btn vw-btn--outline" name="decision" value="deny">${pageText(locale, "deny")}</button><button class="vw-btn vw-btn--primary" name="decision" value="approve">${pageText(locale, "approve")}</button></div>`;
}

/**
 * Name of the client for display, as plain text. The name comes from the client, so the
 * function removes control, bidi and invisible characters: a bidi override could show a name
 * that the client did not send. A name without a visible character gives the client ID, with
 * the same cleaning.
 */
function displayClientName(view: ConsentFrameView): string {
	return (
		sanitizeClientName(view.clientName) || sanitizeClientName(view.clientId)
	);
}

/** The consent form around `fields`, with the hidden handle and the decision buttons. */
function consentForm(locale: LocaleId, handle: string, fields: string): string {
	return `<form method="post" action="${CONSENT_ACTION}"><input type="hidden" name="handle" value="${escapeHtml(handle)}">${fields}${decisionButtons(locale)}</form>`;
}

/**
 * Wrap the body of one consent variant in the page. The frame shows the client and the service
 * as two tiles, the question, the request facts and the Access footnote. The caller builds
 * `body` from escaped values only.
 */
function renderConsentDocument(
	view: ConsentFrameView,
	icon: IconName,
	body: string,
): string {
	const { locale } = view;
	const name = displayClientName(view);
	const client = { client: name };
	const requestedOn =
		view.requestedOn === null
			? ""
			: fact(pageText(locale, "factRequestedOn"), escapeHtml(view.requestedOn));
	return renderPage({
		locale,
		theme: view.theme,
		title: pageTextPlain(locale, "consentTitle", client),
		card: `<div class="vw-connectors" aria-hidden="true"><div class="vw-tile">${iconSvg(icon)}</div><div class="vw-bridge">${iconSvg("next")}</div><div class="vw-tile"><span class="vw-mark"></span></div></div><h1>${pageText(locale, "consentHeading", client)}</h1><p>${pageText(locale, "consentLead")}</p><dl class="vw-facts">${fact(pageText(locale, "factServer"), escapeHtml(view.host))}${fact(pageText(locale, "factApplication"), escapeHtml(name))}${fact(pageText(locale, "factRedirect"), `<code>${escapeHtml(view.redirectUri)}</code>`)}${requestedOn}</dl>${body}`,
		footnote: pageText(locale, "consentFooter"),
	});
}

/**
 * One row of the vault scope list. Each optional scope is selected at the start, except
 * `vault:delete`: the owner must select it, so an untouched form never grants delete. The
 * Delete row has a caution inside it, and its checkbox refers to the caution, so a screen
 * reader says the effect with the control.
 */
function vaultScopeRow(locale: LocaleId, scope: string): string {
	const texts = Object.hasOwn(VAULT_SCOPE_TEXTS, scope)
		? VAULT_SCOPE_TEXTS[scope]
		: undefined;
	const id = escapeHtml(scope);
	const mandatory = scope === MANDATORY_SCOPE;
	const destructive = scope === DESTRUCTIVE_SCOPE;
	const control = mandatory
		? `<input class="vw-check" type="checkbox" checked disabled><input type="hidden" name="scope" value="${id}">`
		: `<input class="vw-check" type="checkbox" name="scope" value="${id}"${destructive ? ` aria-describedby="${DELETE_CAUTION_ID}"` : " checked"}>`;
	const required = mandatory
		? ` <em>${pageText(locale, "scopeRequired")}</em>`
		: "";
	const copy = texts
		? `<b>${pageText(locale, texts.title)}${required}</b><small>${pageText(locale, texts.text)}</small>`
		: `<b>${id}${required}</b>`;
	const caution = destructive
		? `<p class="vw-caution" id="${DELETE_CAUTION_ID}">${pageText(locale, "deleteCaution")}</p>`
		: "";
	return `<li><label class="vw-scope">${control}<span class="vw-scope-copy">${copy}</span><span class="vw-scope-id">${id}</span></label>${caution}</li>`;
}

/**
 * Render the consent page of a vault request. `vault:read` is a hidden field with a checked,
 * disabled checkbox beside it, so the owner cannot clear it. Each other scope is its own
 * checkbox. Write is selected at the start and Delete is not. The checkboxes are one group
 * that the heading names. A request for `vault:delete` shows a caution in the Delete row.
 */
export function renderConsentPage(view: ConsentPageView): string {
	const { locale } = view;
	return renderConsentDocument(
		view,
		"key",
		`<h2 id="${PERMISSIONS_ID}">${pageText(locale, "permissionsHeading")}</h2>${consentForm(
			locale,
			view.handle,
			`<fieldset class="vw-group" aria-labelledby="${PERMISSIONS_ID}"><ul class="vw-scopes">${view.scopes.map((scope) => vaultScopeRow(locale, scope)).join("")}</ul></fieldset>`,
		)}`,
	);
}

/** One memory project that the owner can select. Both values are plain text. */
export interface MemoryProjectChoice {
	/** Project ID, which the form sends. */
	projectId: string;
	/** Display path of the project. */
	displayPath: string;
}

/** Why a memory request gets no form. */
export type MemoryConsentRefusal = "remote_count" | "remote_unsupported";

/** Display values of one memory authorization request. */
export interface MemoryConsentPageView
	extends Omit<ConsentFrameView, "requestedOn"> {
	/** Role of the issuance matrix. */
	role: "recall" | "adapter" | "importer";
	/** Requested memory scope identifiers. */
	scopes: readonly string[];
	/** Normalized display label of the remote. `null` for an importer and for a refusal. */
	remoteDisplay: string | null;
	/** Credential-free remote for the hidden field. The server normalizes it again on approval. */
	remote: string | null;
	/** Project that already has an active alias for the remote. */
	aliasProject: MemoryProjectChoice | null;
	/** Active projects that the owner can select for a new alias. */
	projects: readonly MemoryProjectChoice[];
	/** Provider consent handle. `null` shows a refusal and no form. */
	handle: string | null;
	/** Reason of a refusal, or `null`. A refusal shows no form. */
	refusal: MemoryConsentRefusal | null;
}

/** Owner-facing description of each memory role. */
const MEMORY_ROLE_TEXTS: Readonly<
	Record<MemoryConsentPageView["role"], PageTextKey>
> = {
	recall: "roleRecall",
	adapter: "roleAdapter",
	importer: "roleImporter",
};

/** Text of each memory refusal. */
const MEMORY_REFUSAL_TEXTS: Readonly<
	Record<MemoryConsentRefusal, PageTextKey>
> = {
	remote_count: "refusalRemoteCount",
	remote_unsupported: "refusalRemoteUnsupported",
};

/** One radio button row of the memory project choice. The caller escapes `title` and `detail`. */
function projectRow(
	value: string,
	checked: boolean,
	title: string,
	detail: string,
): string {
	return `<label class="vw-scope"><input class="vw-check" type="radio" name="memory_project" value="${escapeHtml(value)}"${checked ? " checked" : ""}><span class="vw-scope-copy"><b>${title}</b><small>${detail}</small></span></label>`;
}

/**
 * The remote and project fields of a memory form. An importer has neither. A remote with an
 * active alias has a fixed project. Otherwise the owner selects a new project, which is the
 * default, or an active project for a new alias.
 */
function memoryProjectFields(view: MemoryConsentPageView): string {
	if (view.remote === null) return "";
	const { locale } = view;
	const remote = `<input type="hidden" name="memory_remote" value="${escapeHtml(view.remote)}">`;
	if (view.aliasProject !== null)
		return `${remote}<input type="hidden" name="memory_project" value="${escapeHtml(view.aliasProject.projectId)}"><p class="vw-notice">${pageText(
			locale,
			"boundProject",
			{
				path: view.aliasProject.displayPath,
				id: view.aliasProject.projectId,
			},
		)}</p>`;
	const rows = [
		projectRow(
			"new",
			true,
			pageText(locale, "projectNew"),
			escapeHtml(view.remoteDisplay ?? ""),
		),
		...view.projects.map((project) =>
			projectRow(
				project.projectId,
				false,
				pageText(locale, "projectAlias", { path: project.displayPath }),
				escapeHtml(project.projectId),
			),
		),
	];
	return `${remote}<fieldset class="vw-group"><legend>${pageText(locale, "projectLegend")}</legend>${rows.join("")}</fieldset>`;
}

/**
 * Render the memory consent page. It shows the role, the scopes, the normalized remote and the
 * project choice, and never offers a vault scope. With `refusal` set, or without a handle, it
 * shows the reason as an alert and no form.
 */
export function renderMemoryConsentPage(view: MemoryConsentPageView): string {
	const { locale } = view;
	const repository =
		view.remoteDisplay === null
			? ""
			: fact(
					pageText(locale, "factRepository"),
					escapeHtml(view.remoteDisplay),
				);
	const facts = `<h2>${pageText(locale, "memoryHeading")}</h2><dl class="vw-facts">${fact(pageText(locale, "factRole"), pageText(locale, MEMORY_ROLE_TEXTS[view.role]))}${fact(pageText(locale, "factScopes"), `<code>${escapeHtml(view.scopes.join(" "))}</code>`)}${repository}</dl>`;
	const frame = { ...view, requestedOn: null };
	if (view.refusal !== null || view.handle === null)
		return renderConsentDocument(
			frame,
			"brain",
			`${facts}<div class="vw-result"><p class="vw-alert" role="alert">${pageText(
				locale,
				view.refusal === null
					? "refusalGeneric"
					: MEMORY_REFUSAL_TEXTS[view.refusal],
			)}</p><p>${pageText(locale, "refusalNext")}</p></div>`,
		);
	return renderConsentDocument(
		frame,
		"brain",
		`${facts}${consentForm(locale, view.handle, memoryProjectFields(view))}`,
	);
}

/** Display values of one owner console authorization request. */
export interface OwnerConsentPageView extends ConsentFrameView {
	/** Provider consent handle, which the form sends back. */
	handle: string;
	/** Life of the owner token in whole minutes. The token has no refresh. */
	minutes: number;
}

/**
 * Render the consent page for the owner console scope `owner:memory`. The page has no scope
 * choice: the owner approves or denies the one fixed scope. The scope is wide, so a warning
 * notice names it and says what it controls and when it ends.
 */
export function renderOwnerConsentPage(view: OwnerConsentPageView): string {
	const { locale } = view;
	return renderConsentDocument(
		view,
		"sliders",
		`<h2>${pageText(locale, "permissionsHeading")}</h2>${consentForm(
			locale,
			view.handle,
			`<div class="vw-notice vw-notice--warning"><div class="vw-between"><b class="vw-wrap">${pageText(locale, "ownerScopeTitle")}</b><span class="vw-scope-id">${OWNER_SCOPE}</span></div><p>${pageText(locale, "ownerScopeText", { minutes: view.minutes })}</p></div>`,
		)}`,
	);
}
