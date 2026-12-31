import { VaultScopeSchema } from "@vaultwire/protocol";
import { THEMES } from "@vaultwire/ui";
import {
	decodeEntities,
	defaultFields,
	onlyForm,
	parseForms,
	submitButtons,
	textOfElementWith,
} from "@worker/test-fixtures/html-forms";
import {
	type ConsentPageView,
	type MemoryConsentPageView,
	renderConsentPage,
	renderMemoryConsentPage,
	renderOwnerConsentPage,
} from "@worker/transport/pages/consent";
import { PAGE_CSS } from "@worker/transport/pages/style";
import { describe, expect, it } from "vitest";

/** A vault consent view with synthetic values. */
function vaultView(overrides: Partial<ConsentPageView> = {}): ConsentPageView {
	return {
		locale: "en",
		theme: null,
		clientName: "Synthetic client",
		clientId: "client-0001",
		host: "service.test",
		redirectUri: "https://client.test/callback",
		requestedOn: null,
		scopes: [...VaultScopeSchema.options],
		handle: "consent-handle",
		...overrides,
	};
}

/** A memory consent view with synthetic values. */
function memoryView(
	overrides: Partial<MemoryConsentPageView> = {},
): MemoryConsentPageView {
	return {
		locale: "en",
		theme: null,
		clientName: "Synthetic client",
		clientId: "client-0001",
		host: "service.test",
		redirectUri: "https://client.test/callback",
		role: "adapter",
		scopes: ["memory:recall", "memory:capture"],
		remoteDisplay: "github.com/org/repo",
		remote: "https://github.com/org/repo",
		aliasProject: null,
		projects: [],
		handle: "consent-handle",
		refusal: null,
		...overrides,
	};
}

/** Text of each `label` element of `html`, with tags removed, in document order. */
function labelTexts(html: string): string[] {
	return Array.from(html.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/g), (m) =>
		decodeEntities((m[1] ?? "").replace(/<[^>]*>/g, " "))
			.replace(/\s+/g, " ")
			.trim(),
	);
}

/** Text of each `button` element of `html`, in document order. */
function buttonTexts(html: string): string[] {
	return Array.from(html.matchAll(/<button\b[^>]*>([^<]*)<\/button>/g), (m) =>
		decodeEntities(m[1] ?? ""),
	);
}

describe("vault consent page", () => {
	it("escapes each provider value in text and in attributes", () => {
		const html = renderConsentPage(
			vaultView({
				clientName: 'Client <script>alert(1)</script> & "co"',
				host: "service.test&host",
				redirectUri: "https://client.test/callback?a=1&b=<2>",
				requestedOn: "Nov 7, 2026 at 9:30 PM <UTC>",
				handle: 'handle"&<value>',
			}),
		);
		expect(html).not.toContain("<script>alert(1)</script>");
		expect(html).toContain(
			"<title>Authorize Client &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;co&quot; · Vaultwire</title>",
		);
		expect(html).toContain(
			"<h1>Authorize Client &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;co&quot;?</h1>",
		);
		expect(html).toContain("service.test&amp;host");
		expect(html).toContain("https://client.test/callback?a=1&amp;b=&lt;2&gt;");
		expect(html).toContain("Nov 7, 2026 at 9:30 PM &lt;UTC&gt;");
		expect(html).toContain('value="handle&quot;&amp;&lt;value&gt;"');
		expect(
			onlyForm(html).controls.find((control) => control.name === "handle")
				?.value,
		).toBe('handle"&<value>');
		expect(html).not.toMatch(/<script|\son[a-z]+="|\sstyle="/i);
	});

	it("shows the request facts with their labels", () => {
		const html = renderConsentPage(
			vaultView({ requestedOn: "Nov 7, 2026 at 9:30 PM" }),
		);
		for (const [label, value] of [
			["Server", "service.test"],
			["Application", "Synthetic client"],
			["Redirect URI", "<code>https://client.test/callback</code>"],
			["Requested on", "Nov 7, 2026 at 9:30 PM"],
		])
			expect(html).toContain(`<dt>${label}</dt><dd>${value}</dd>`);
		expect(html).toContain(
			"Review the requested permissions before you continue.",
		);
		expect(html).toContain(
			"Protected by Cloudflare Access. Revoke later from Connected clients.",
		);
	});

	it("omits the request date when provider metadata has none", () => {
		const html = renderConsentPage(vaultView({ scopes: ["vault:read"] }));
		expect(html).toContain("vault:read");
		expect(html).not.toContain("Requested on");
	});

	it("names each scope row with its title, its effect and its exact identifier", () => {
		const html = renderConsentPage(vaultView());
		expect(labelTexts(html)).toEqual([
			"Read notes Required Search and read the notes of your vault. vault:read",
			"Write notes Create and edit notes. This permission alone does not let the application delete notes. vault:write",
			"Delete notes Delete notes from your vault. vault:delete",
		]);
		// Each row is a label around its checkbox, so the whole row is the touch target.
		for (const row of html.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/g))
			expect(row[1]).toMatch(/^<input class="vw-check" type="checkbox"/);
	});

	it("keeps vault:read as a hidden field beside a checked, disabled checkbox", () => {
		const form = onlyForm(renderConsentPage(vaultView()));
		expect(
			form.controls
				.filter((control) => control.tag === "input")
				.map((control) => [
					control.type,
					control.name,
					control.value,
					control.checked,
					control.disabled,
				]),
		).toEqual([
			["hidden", "handle", "consent-handle", false, false],
			["checkbox", null, null, true, true],
			["hidden", "scope", "vault:read", false, false],
			["checkbox", "scope", "vault:write", true, false],
			["checkbox", "scope", "vault:delete", false, false],
		]);
	});

	it("warns about delete inside the Delete row and links the warning to its checkbox", () => {
		const caution =
			"If you select this permission, the application can delete notes from your vault.";
		const html = renderConsentPage(vaultView());
		const row = Array.from(
			html.matchAll(/<li>([\s\S]*?)<\/li>/g),
			(m) => m[1] ?? "",
		).filter((item) => item.includes('value="vault:delete"'));
		expect(row).toHaveLength(1);
		const id = row[0]?.match(/<p class="vw-caution" id="([^"]+)">/)?.[1];
		expect(id).toBeTruthy();
		expect(row[0]).toContain(`<p class="vw-caution" id="${id}">${caution}</p>`);
		expect(row[0]).toContain(
			`<input class="vw-check" type="checkbox" name="scope" value="vault:delete" aria-describedby="${id}">`,
		);
		// One element has the identifier, and no other control refers to it.
		expect(html.split(`id="${id}"`)).toHaveLength(2);
		expect(html.split("aria-describedby=")).toHaveLength(2);
		const without = renderConsentPage(
			vaultView({ scopes: ["vault:read", "vault:write"] }),
		);
		expect(without).not.toContain('class="vw-caution"');
		expect(without).not.toContain("aria-describedby");
		expect(without).not.toContain("If you select this permission");
	});

	it("groups the scope checkboxes under the permissions heading", () => {
		const html = renderConsentPage(vaultView());
		const id = html.match(/<h2 id="([^"]+)">Permissions requested<\/h2>/)?.[1];
		expect(id).toBeTruthy();
		const group = html.match(
			new RegExp(
				`<fieldset class="vw-group" aria-labelledby="${id}">([\\s\\S]*?)</fieldset>`,
			),
		)?.[1];
		expect(group?.match(/type="checkbox"/g)).toHaveLength(3);
		expect(group).not.toContain("<button");
	});

	it("puts a space between a scope title and its Required mark", () => {
		const html = renderConsentPage(vaultView());
		const label = html.match(/<label\b[^>]*>([\s\S]*?)<\/label>/)?.[1] ?? "";
		// The accessible name is the text of the label with its tags removed.
		expect(decodeEntities(label.replace(/<[^>]*>/g, ""))).toContain(
			"Read notes Required",
		);
		const spanish = renderConsentPage(vaultView({ locale: "es" }));
		expect(spanish.replace(/<[^>]*>/g, "")).toContain("Leer notas Obligatorio");
	});

	it("removes bidi and invisible characters from the client name on each variant", () => {
		const clientName = "Claude\u202Etpurroc\u202C ok\u200B";
		const clean = "Claudetpurroc ok";
		const pages = [
			renderConsentPage(vaultView({ clientName })),
			renderMemoryConsentPage(memoryView({ clientName })),
			renderMemoryConsentPage(
				memoryView({ clientName, handle: null, refusal: "remote_count" }),
			),
			renderOwnerConsentPage({ ...vaultView({ clientName }), minutes: 15 }),
		];
		for (const html of pages) {
			expect(html).not.toMatch(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/);
			expect(html).toContain(`<title>Authorize ${clean} · Vaultwire</title>`);
			expect(html).toContain(`<h1>Authorize ${clean}?</h1>`);
			expect(html).toContain(`<dt>Application</dt><dd>${clean}</dd>`);
		}
	});

	it("shows the client ID when the name has no visible character", () => {
		for (const clientName of ["\u202E\u200B", "   ", ""]) {
			const html = renderConsentPage(
				vaultView({ clientName, clientId: "client-<0001>\u202E" }),
			);
			expect(html).toContain("<h1>Authorize client-&lt;0001&gt;?</h1>");
		}
	});

	it("selects write and leaves delete clear at the start, in each language", () => {
		for (const locale of ["en", "es"] as const) {
			const html = renderConsentPage(vaultView({ locale }));
			expect(defaultFields(onlyForm(html))).toEqual([
				["handle", "consent-handle"],
				["scope", "vault:read"],
				["scope", "vault:write"],
			]);
		}
		expect(renderConsentPage(vaultView({ locale: "es" }))).toContain(
			"Si seleccionas este permiso, la aplicación podrá eliminar notas de tu bóveda.",
		);
	});

	it("preserves the provider consent form contract", () => {
		const html = renderConsentPage(vaultView({ scopes: [] }));
		const form = onlyForm(html);
		expect(form.method).toBe("post");
		expect(form.action).toBe("/authorize/consent");
		expect(defaultFields(form)).toEqual([["handle", "consent-handle"]]);
		expect(html).not.toContain("client_name");
		expect(html).not.toContain("Client name");
		// Deny is the first submit button of the document. Enter on a checkbox uses the
		// first submit button, so the default submission grants nothing.
		expect(submitButtons(form)).toEqual([
			["decision", "deny"],
			["decision", "approve"],
		]);
		expect(buttonTexts(html)).toEqual(["Deny", "Approve access"]);
	});

	it("makes Deny as easy as Approve: first in the document, same size, touch height", () => {
		const html = renderConsentPage(vaultView());
		const buttons = Array.from(
			html.matchAll(
				/<button class="([^"]*)" name="decision" value="([^"]*)">/g,
			),
			(match) => [match[2], (match[1] ?? "").split(" ")],
		);
		expect(buttons).toEqual([
			["deny", ["vw-btn", "vw-btn--outline"]],
			["approve", ["vw-btn", "vw-btn--primary"]],
		]);
		// The screen order is the document order: no rule moves a button.
		expect(PAGE_CSS).not.toContain(".vw-first");
		expect(PAGE_CSS).not.toContain("row-reverse");
		expect(PAGE_CSS).toContain(
			".vw-auth .vw-actions .vw-btn{flex:1;min-height:var(--vw-tap)}",
		);
		expect(PAGE_CSS).toContain("--vw-tap:44px");
	});

	it("shows the identifier of a scope that has no catalog text", () => {
		const html = renderConsentPage(vaultView({ scopes: ["vault:future<x>"] }));
		expect(labelTexts(html)).toEqual(["vault:future<x> vault:future<x>"]);
		expect(html).not.toContain("<x>");
	});

	it("renders in Spanish with the same form", () => {
		const english = renderConsentPage(vaultView());
		const spanish = renderConsentPage(vaultView({ locale: "es" }));
		expect(spanish).toContain('<html lang="es">');
		expect(spanish).toContain("<h1>¿Autorizar a Synthetic client?</h1>");
		expect(buttonTexts(spanish)).toEqual(["Denegar", "Aprobar acceso"]);
		expect(labelTexts(spanish)[0]).toBe(
			"Leer notas Obligatorio Buscar y leer las notas de tu bóveda. vault:read",
		);
		expect(spanish).not.toContain("Approve access");
		expect(parseForms(spanish)).toEqual(parseForms(english));
	});

	it.each(THEMES.map((theme) => theme.id))(
		"renders the theme %s with the same form",
		(id) => {
			const html = renderConsentPage(vaultView({ theme: id }));
			expect(html).toContain(`<html lang="en" data-vw-theme="${id}">`);
			expect(parseForms(html)).toEqual(
				parseForms(renderConsentPage(vaultView())),
			);
		},
	);
});

describe("memory consent page", () => {
	it("shows the role, the scopes and the repository, and offers a new project by default", () => {
		const html = renderMemoryConsentPage(
			memoryView({
				projects: [{ projectId: "project-<1>", displayPath: "org/other&co" }],
			}),
		);
		expect(html).toContain("<h2>Memory access</h2>");
		expect(html).toContain(
			"<dt>Role</dt><dd>Local capture adapter: recall and capture for one repository</dd>",
		);
		expect(html).toContain(
			"<dt>Scopes</dt><dd><code>memory:recall memory:capture</code></dd>",
		);
		expect(html).toContain("<dt>Repository</dt><dd>github.com/org/repo</dd>");
		const form = onlyForm(html);
		expect(defaultFields(form)).toEqual([
			["handle", "consent-handle"],
			["memory_remote", "https://github.com/org/repo"],
			["memory_project", "new"],
		]);
		expect(
			form.controls
				.filter((control) => control.name === "memory_project")
				.map((control) => [control.type, control.value, control.checked]),
		).toEqual([
			["radio", "new", true],
			["radio", "project-<1>", false],
		]);
		// The radio buttons are one named group.
		expect(html).toMatch(
			/<fieldset class="vw-group"><legend>Project of this repository<\/legend>/,
		);
		expect(labelTexts(html)).toEqual([
			"New project github.com/org/repo",
			"Alias of org/other&co project-<1>",
		]);
		expect(html).not.toContain("project-<1>");
		expect(html).not.toContain("vault:");
		expect(submitButtons(form)).toEqual([
			["decision", "deny"],
			["decision", "approve"],
		]);
	});

	it("escapes hostile values of the memory request in text and in attributes", () => {
		const hostile = '"><img src=x onerror=alert(1)>&';
		const escaped = "&quot;&gt;&lt;img src=x onerror=alert(1)&gt;&amp;";
		const html = renderMemoryConsentPage(
			memoryView({
				scopes: [`memory:${hostile}`],
				remote: `https://remote/${hostile}`,
				remoteDisplay: `display/${hostile}`,
				projects: [
					{ projectId: `id/${hostile}`, displayPath: `path/${hostile}` },
				],
			}),
		);
		expect(html).not.toContain("<img");
		expect(html).toContain(
			`<input type="hidden" name="memory_remote" value="https://remote/${escaped}">`,
		);
		expect(html).toContain(`<code>memory:${escaped}</code>`);
		expect(html).toContain(`<dd>display/${escaped}</dd>`);
		expect(html).toContain(`<small>display/${escaped}</small>`);
		expect(html).toContain(`value="id/${escaped}"`);
		expect(html).toContain(`<small>id/${escaped}</small>`);
		expect(html).toContain(`path/${escaped}`);
		expect(defaultFields(onlyForm(html))).toEqual([
			["handle", "consent-handle"],
			["memory_remote", `https://remote/${hostile}`],
			["memory_project", "new"],
		]);
		const alias = renderMemoryConsentPage(
			memoryView({
				remote: `https://remote/${hostile}`,
				aliasProject: {
					projectId: `id/${hostile}`,
					displayPath: `path/${hostile}`,
				},
			}),
		);
		expect(alias).not.toContain("<img");
		expect(alias).toContain(
			`<input type="hidden" name="memory_project" value="id/${escaped}">`,
		);
		expect(alias).toContain(`path/${escaped} (id/${escaped})`);
	});

	it("fixes the project of a remote that has an alias", () => {
		const html = renderMemoryConsentPage(
			memoryView({
				aliasProject: { projectId: "project-0001", displayPath: "org/repo" },
				projects: [{ projectId: "project-0002", displayPath: "org/other" }],
			}),
		);
		const form = onlyForm(html);
		expect(defaultFields(form)).toEqual([
			["handle", "consent-handle"],
			["memory_remote", "https://github.com/org/repo"],
			["memory_project", "project-0001"],
		]);
		expect(form.controls.some((control) => control.type === "radio")).toBe(
			false,
		);
		expect(html).toContain("Bound project: org/repo (project-0001)");
		expect(html).not.toContain("project-0002");
	});

	it("gives an importer no remote and no project field", () => {
		const html = renderMemoryConsentPage(
			memoryView({
				role: "importer",
				scopes: ["memory:import"],
				remote: null,
				remoteDisplay: null,
			}),
		);
		expect(defaultFields(onlyForm(html))).toEqual([
			["handle", "consent-handle"],
		]);
		expect(html).toContain(
			"Importer: import staging only, no repository binding",
		);
		expect(html).not.toContain("<dt>Repository</dt>");
	});

	it.each([
		["remote_count", "The request must name exactly one repository remote."],
		[
			"remote_unsupported",
			"The repository remote is not supported. Memory stays off for this repository.",
		],
		[null, "This request cannot be approved."],
	] as const)(
		"shows the refusal %s as an alert with a next step and no form",
		(refusal, text) => {
			const html = renderMemoryConsentPage(
				memoryView({
					handle: null,
					remote: null,
					remoteDisplay: null,
					refusal,
				}),
			);
			expect(parseForms(html)).toEqual([]);
			expect(html).not.toMatch(/<button\b|<input\b/);
			expect(textOfElementWith(html, 'role="alert"')).toBe(text);
			expect(html).toContain(
				"Nothing was granted. Correct the remote in the application, then start the request again.",
			);
		},
	);

	it("shows a refusal and no form when a handle comes with a refusal", () => {
		const html = renderMemoryConsentPage(
			memoryView({ refusal: "remote_count" }),
		);
		expect(parseForms(html)).toEqual([]);
		expect(html).not.toContain("consent-handle");
	});
});

describe("owner console consent page", () => {
	it("shows the one fixed scope, its limits and no choice", () => {
		const html = renderOwnerConsentPage({
			locale: "en",
			theme: null,
			clientName: "Synthetic client",
			clientId: "client-0001",
			host: "service.test",
			redirectUri: "obsidian://vaultwire/auth",
			requestedOn: null,
			handle: "consent-handle",
			minutes: 15,
		});
		const form = onlyForm(html);
		expect(defaultFields(form)).toEqual([["handle", "consent-handle"]]);
		expect(
			form.controls.filter((control) => control.tag === "input"),
		).toHaveLength(1);
		expect(submitButtons(form)).toEqual([
			["decision", "deny"],
			["decision", "approve"],
		]);
		expect(html).toContain("Administer agent memory");
		expect(html).toContain("owner:memory");
		expect(html).toContain(
			"<p>Projects, aliases, grants, kill switches and the semantic budget. The access ends after 15 minutes and does not renew. It gives no vault access.</p>",
		);
	});
});
