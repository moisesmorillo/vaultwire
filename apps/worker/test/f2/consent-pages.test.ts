/**
 * Contract of the consent pages through the production entry. It covers the form that the
 * browser submits, the provider headers, and the plain error bodies of other clients.
 * These tests have no tie to class names, so they hold across a redesign.
 * @packageDocumentation
 */
import { env } from "cloudflare:test";
import { DEVICE_CALLBACK_URI } from "@vaultwire/protocol";
import type { Env } from "@worker/env";
import {
	call,
	memoryEnv,
	ORIGIN,
	ownerAssertion,
	pkce,
} from "@worker/test-fixtures/f2-memory-oauth";
import {
	defaultFields,
	onlyForm,
	type ParsedForm,
	parseForms,
	submitButtons,
	textOfElementWith,
} from "@worker/test-fixtures/html-forms";
import { afterEach, describe, expect, it, vi } from "vitest";

/** Redirect URI of the synthetic web client. Its query proves that the page escapes text. */
const WEB_REDIRECT = "https://flow.test/callback?value=a&next=b";

/** Client name with markup, to prove that the page escapes it. */
const CLIENT_NAME = 'Synthetic <b>client</b> & "co"';

/** Synthetic repository remote of the memory requests. */
const REMOTE = "https://github.com/org/repo.git";

afterEach(() => {
	vi.unstubAllGlobals();
});

/** Register one public client with one redirect URI and return its client ID. */
async function registerClient(
	bindings: Env,
	redirect: string,
	name = CLIENT_NAME,
): Promise<string> {
	const response = await call(bindings, "/oauth/register", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			client_name: name,
			redirect_uris: [redirect],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		}),
	});
	expect(response.status).toBe(201);
	return ((await response.json()) as { client_id: string }).client_id;
}

/** One authorization request of a test. */
interface ConsentRequest {
	/** Registered client ID. */
	clientId: string;
	/** Redirect URI of the request. */
	redirect: string;
	/** Space-separated requested scopes. */
	scope: string;
	/** RFC 8707 resource of the request. */
	resource: string;
	/** Repository remote of a memory request. */
	remote?: string;
	/** Extra request headers, for example `accept` or `cookie`. */
	headers?: Record<string, string>;
}

/** Open `/authorize` as the owner. Return the response, its body and the PKCE verifier. */
async function openConsent(
	bindings: Env,
	request: ConsentRequest,
): Promise<{ response: Response; html: string; verifier: string }> {
	const { challenge, verifier } = await pkce();
	const query = new URLSearchParams({
		response_type: "code",
		client_id: request.clientId,
		redirect_uri: request.redirect,
		scope: request.scope,
		state: "synthetic-state",
		code_challenge: challenge,
		code_challenge_method: "S256",
		resource: request.resource,
		...(request.remote === undefined
			? {}
			: { vaultwire_remote: request.remote }),
	});
	const response = await call(bindings, `/authorize?${query}`, {
		headers: {
			"Cf-Access-Jwt-Assertion": await ownerAssertion(),
			...request.headers,
		},
	});
	return { response, html: await response.text(), verifier };
}

/** Post the consent form with the cookie of its page. `fields` are the complete form body. */
async function postConsent(
	bindings: Env,
	page: Response | null,
	fields: Array<[string, string]>,
	headers: Record<string, string> = {},
): Promise<Response> {
	return await call(bindings, "/authorize/consent", {
		method: "POST",
		redirect: "manual",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			cookie: page?.headers.get("set-cookie")?.split(";")[0] ?? "",
			"Cf-Access-Jwt-Assertion": await ownerAssertion(),
			...headers,
		},
		body: new URLSearchParams(fields),
	});
}

/** Assert the headers that each consent page with a form has. */
function expectConsentHeaders(response: Response): void {
	expect(response.status).toBe(200);
	expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
	expect(response.headers.get("cache-control")).toContain("no-store");
	expect(response.headers.get("set-cookie")).toMatch(/^__Host-oab-/);
	expect(response.headers.get("set-cookie")).toContain("HttpOnly");
	expect(response.headers.get("content-security-policy")).toContain(
		"frame-ancestors 'none'",
	);
	expect(response.headers.get("x-frame-options")).toBe("DENY");
}

/** Assert the parts of the form that each consent variant shares, and return the form. */
function expectDecisionForm(html: string): ParsedForm {
	const form = onlyForm(html);
	expect(form.method).toBe("post");
	expect(form.action).toBe("/authorize/consent");
	// Deny is the first submit control, so it is the default button of the form.
	expect(submitButtons(form)).toEqual([
		["decision", "deny"],
		["decision", "approve"],
	]);
	const handles = form.controls.filter((control) => control.name === "handle");
	expect(handles).toHaveLength(1);
	expect(handles[0]?.type).toBe("hidden");
	expect(handles[0]?.value).toBeTruthy();
	expect(form.controls.some((control) => control.name === "client_name")).toBe(
		false,
	);
	expect(html).not.toMatch(/<script/i);
	expect(html).not.toMatch(/\son[a-z]+="/i);
	return form;
}

/** Environment of one isolated test with memory off. */
function vaultEnv(): Env {
	return memoryEnv(env, false);
}

describe("vault consent page", () => {
	it("keeps the form contract: handle, mandatory read, independent write and delete", async () => {
		const bindings = vaultEnv();
		const clientId = await registerClient(bindings, WEB_REDIRECT);
		const page = await openConsent(bindings, {
			clientId,
			redirect: WEB_REDIRECT,
			scope: "vault:read vault:write vault:delete",
			resource: `${ORIGIN}/mcp`,
		});
		expectConsentHeaders(page.response);
		const form = expectDecisionForm(page.html);

		// The untouched form sends read and write. Delete needs a selection by the owner.
		const fields = defaultFields(form);
		expect(fields.filter(([name]) => name === "scope").sort()).toEqual([
			["scope", "vault:read"],
			["scope", "vault:write"],
		]);
		expect(fields.map(([name]) => name).sort()).toEqual([
			"handle",
			"scope",
			"scope",
		]);

		// `vault:read` is a hidden field, so the owner cannot clear it.
		const read = form.controls.filter(
			(control) => control.name === "scope" && control.value === "vault:read",
		);
		expect(read).toHaveLength(1);
		expect(read[0]?.type).toBe("hidden");
		const shown = form.controls.filter(
			(control) => control.type === "checkbox" && control.name === null,
		);
		expect(shown).toHaveLength(1);
		expect(shown[0]?.checked).toBe(true);
		expect(shown[0]?.disabled).toBe(true);

		// Write and delete are two separate checkboxes that the owner can change. Write is
		// selected at the start. Delete is not.
		for (const [scope, checked] of [
			["vault:write", true],
			["vault:delete", false],
		] as const) {
			const controls = form.controls.filter(
				(control) => control.name === "scope" && control.value === scope,
			);
			expect(controls).toHaveLength(1);
			expect(controls[0]?.type).toBe("checkbox");
			expect(controls[0]?.checked).toBe(checked);
			expect(controls[0]?.disabled).toBe(false);
		}

		expect(page.html).toMatch(/<html lang="en"[ >]/);
		expect(page.html).toContain(
			"Synthetic &lt;b&gt;client&lt;/b&gt; &amp; &quot;co&quot;",
		);
		expect(page.html).not.toContain("<b>client</b>");
		expect(page.html).toContain(
			"https://flow.test/callback?value=a&amp;next=b",
		);
		expect(page.html).toContain("service.test");
		for (const scope of ["vault:read", "vault:write", "vault:delete"])
			expect(page.html).toContain(scope);
	});

	it("shows only the requested vault scopes", async () => {
		const bindings = vaultEnv();
		const clientId = await registerClient(bindings, WEB_REDIRECT);
		const page = await openConsent(bindings, {
			clientId,
			redirect: WEB_REDIRECT,
			scope: "vault:read",
			resource: `${ORIGIN}/mcp`,
		});
		const form = expectDecisionForm(page.html);
		expect(defaultFields(form).filter(([name]) => name === "scope")).toEqual([
			["scope", "vault:read"],
		]);
		expect(page.html).not.toContain("vault:write");
		expect(page.html).not.toContain("vault:delete");
	});

	it("redirects with the selected scopes on approval and with access_denied on denial", async () => {
		const bindings = vaultEnv();
		const clientId = await registerClient(bindings, WEB_REDIRECT);
		const request = {
			clientId,
			redirect: WEB_REDIRECT,
			scope: "vault:read vault:write vault:delete",
			resource: `${ORIGIN}/mcp`,
		};
		const first = await openConsent(bindings, request);
		const approved = await postConsent(bindings, first.response, [
			...defaultFields(onlyForm(first.html)),
			["decision", "approve"],
		]);
		expect(approved.status).toBe(302);
		const location = new URL(approved.headers.get("location") ?? "");
		expect(location.origin + location.pathname).toBe(
			"https://flow.test/callback",
		);
		expect(location.searchParams.get("code")).toBeTruthy();
		expect(approved.headers.get("cache-control")).toContain("no-store");

		const second = await openConsent(bindings, request);
		const denied = await postConsent(bindings, second.response, [
			...defaultFields(onlyForm(second.html)),
			["decision", "deny"],
		]);
		expect(denied.status).toBe(302);
		expect(
			new URL(denied.headers.get("location") ?? "").searchParams.get("error"),
		).toBe("access_denied");
	});
});

/** Exchange the code of an approval redirect and return the scopes of the token. */
async function grantedScopes(
	bindings: Env,
	clientId: string,
	approved: Response,
	verifier: string,
): Promise<string[]> {
	expect(approved.status).toBe(302);
	const code =
		new URL(approved.headers.get("location") ?? "").searchParams.get("code") ??
		"";
	const token = await call(bindings, "/oauth/token", {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			client_id: clientId,
			code,
			redirect_uri: WEB_REDIRECT,
			code_verifier: verifier,
			resource: `${ORIGIN}/mcp`,
		}),
	});
	expect(token.status).toBe(200);
	return ((await token.json()) as { scope: string }).scope.split(" ").sort();
}

describe("default grant of the vault consent form", () => {
	/** A request for the three vault scopes from a new client. */
	async function requestAll(bindings: Env) {
		const clientId = await registerClient(bindings, WEB_REDIRECT);
		const page = await openConsent(bindings, {
			clientId,
			redirect: WEB_REDIRECT,
			scope: "vault:read vault:write vault:delete",
			resource: `${ORIGIN}/mcp`,
		});
		return { clientId, page, fields: defaultFields(onlyForm(page.html)) };
	}

	it("grants read and write, without delete, when the owner changes nothing", async () => {
		const bindings = vaultEnv();
		const { clientId, page, fields } = await requestAll(bindings);
		expect(fields.map(([, value]) => value)).not.toContain("vault:delete");
		const approved = await postConsent(bindings, page.response, [
			...fields,
			["decision", "approve"],
		]);
		expect(
			await grantedScopes(bindings, clientId, approved, page.verifier),
		).toEqual(["vault:read", "vault:write"]);
	});

	it("grants delete only when the form sends it", async () => {
		const bindings = vaultEnv();
		const { clientId, page, fields } = await requestAll(bindings);
		const approved = await postConsent(bindings, page.response, [
			...fields,
			["scope", "vault:delete"],
			["decision", "approve"],
		]);
		expect(
			await grantedScopes(bindings, clientId, approved, page.verifier),
		).toEqual(["vault:delete", "vault:read", "vault:write"]);
	});

	it("grants read alone when the owner clears write", async () => {
		const bindings = vaultEnv();
		const { clientId, page, fields } = await requestAll(bindings);
		const approved = await postConsent(bindings, page.response, [
			...fields.filter(([, value]) => value !== "vault:write"),
			["decision", "approve"],
		]);
		expect(
			await grantedScopes(bindings, clientId, approved, page.verifier),
		).toEqual(["vault:read"]);
	});
});

describe("memory consent page", () => {
	it("offers a new project first, then each active project as an alias", async () => {
		const bindings = memoryEnv(env);
		const clientId = await registerClient(bindings, WEB_REDIRECT);
		const request = {
			clientId,
			redirect: WEB_REDIRECT,
			scope: "memory:recall memory:capture",
			resource: `${ORIGIN}/memory`,
		};
		const first = await openConsent(bindings, { ...request, remote: REMOTE });
		expectConsentHeaders(first.response);
		const form = expectDecisionForm(first.html);
		expect(defaultFields(form).sort()).toEqual(
			[
				["handle", form.controls.find((c) => c.name === "handle")?.value],
				["memory_project", "new"],
				["memory_remote", "https://github.com/org/repo"],
			].sort(),
		);
		expect(
			form.controls.find((control) => control.name === "memory_remote")?.type,
		).toBe("hidden");
		const radios = form.controls.filter(
			(control) => control.name === "memory_project",
		);
		expect(
			radios.map((radio) => [radio.type, radio.value, radio.checked]),
		).toEqual([["radio", "new", true]]);
		expect(first.html).toContain("github.com/org/repo");
		expect(first.html).toContain("memory:recall memory:capture");
		expect(first.html).not.toContain("vault:read");

		const approved = await postConsent(bindings, first.response, [
			...defaultFields(form),
			["decision", "approve"],
		]);
		expect(approved.status).toBe(302);

		// A second remote lists the project of the first remote as an alias target.
		const other = await openConsent(bindings, {
			...request,
			remote: "https://github.com/org/other.git",
		});
		const choices = expectDecisionForm(other.html).controls.filter(
			(control) => control.name === "memory_project",
		);
		expect(choices).toHaveLength(2);
		expect(choices[0]?.value).toBe("new");
		expect(choices[0]?.checked).toBe(true);
		expect(choices[1]?.type).toBe("radio");
		expect(choices[1]?.checked).toBe(false);
		const projectId = choices[1]?.value ?? "";
		expect(projectId).not.toBe("new");
		expect(other.html).toContain(projectId);

		// The first remote now has an alias, so the page fixes the project.
		const bound = await openConsent(bindings, { ...request, remote: REMOTE });
		const fixed = expectDecisionForm(bound.html).controls.filter(
			(control) => control.name === "memory_project",
		);
		expect(fixed.map((control) => [control.type, control.value])).toEqual([
			["hidden", projectId],
		]);
		expect(bound.html).toContain(projectId);
	});

	it("gives an importer a form with the handle only", async () => {
		const bindings = memoryEnv(env);
		const clientId = await registerClient(bindings, WEB_REDIRECT);
		const page = await openConsent(bindings, {
			clientId,
			redirect: WEB_REDIRECT,
			scope: "memory:import",
			resource: `${ORIGIN}/memory`,
		});
		expectConsentHeaders(page.response);
		const form = expectDecisionForm(page.html);
		expect(defaultFields(form).map(([name]) => name)).toEqual(["handle"]);
		expect(page.html).toContain("memory:import");
	});

	it.each([
		[undefined, "The request must name exactly one repository remote."],
		[
			"https://gitlab..com/org/repo.git",
			"The repository remote is not supported. Memory stays off for this repository.",
		],
	])(
		"refuses remote %s with status 400, an alert and no form",
		async (remote, text) => {
			const bindings = memoryEnv(env);
			const clientId = await registerClient(bindings, WEB_REDIRECT);
			const page = await openConsent(bindings, {
				clientId,
				redirect: WEB_REDIRECT,
				scope: "memory:recall",
				resource: `${ORIGIN}/memory`,
				remote,
			});
			expect(page.response.status).toBe(400);
			expect(page.response.headers.get("content-type")).toBe(
				"text/html; charset=utf-8",
			);
			expect(page.response.headers.get("cache-control")).toContain("no-store");
			expect(page.response.headers.get("set-cookie")).toBeNull();
			expect(parseForms(page.html)).toEqual([]);
			expect(page.html).not.toContain('name="handle"');
			expect(page.html).not.toMatch(/<button\b/);
			expect(textOfElementWith(page.html, 'role="alert"')).toContain(text);
		},
	);
});

describe("owner console consent page", () => {
	it("shows the one fixed scope with no choice", async () => {
		const bindings = memoryEnv(env);
		const clientId = await registerClient(bindings, DEVICE_CALLBACK_URI);
		const page = await openConsent(bindings, {
			clientId,
			redirect: DEVICE_CALLBACK_URI,
			scope: "owner:memory",
			resource: `${ORIGIN}/console`,
		});
		expectConsentHeaders(page.response);
		const form = expectDecisionForm(page.html);
		expect(defaultFields(form).map(([name]) => name)).toEqual(["handle"]);
		expect(
			form.controls.some(
				(control) => control.type === "checkbox" || control.type === "radio",
			),
		).toBe(false);
		expect(page.html).toContain("owner:memory");
		expect(page.html).toContain("15 minutes");
		expect(page.html).not.toContain("vault:read");
	});
});

/** Accept headers of clients that are not a browser navigation. */
const PLAIN_ACCEPTS: Array<[string, Record<string, string>]> = [
	["no Accept header", {}],
	["Accept */*", { accept: "*/*" }],
	["Accept JSON", { accept: "application/json" }],
	["Accept text/*", { accept: "text/*" }],
	["equal HTML and plain text", { accept: "text/html, text/plain" }],
];

/** Read the parts of an error response that a client can see. */
async function errorOf(response: Response): Promise<{
	status: number;
	type: string | null;
	cache: string | null;
	vary: string | null;
	body: string;
}> {
	return {
		status: response.status,
		type: response.headers.get("content-type"),
		cache: response.headers.get("cache-control"),
		vary: response.headers.get("vary"),
		body: await response.text(),
	};
}

describe.each(PLAIN_ACCEPTS)(
	"consent errors for a client with %s",
	(_label, accept) => {
		it("keeps the plain bodies of the /authorize errors", async () => {
			const bindings = memoryEnv(env);
			const anonymous = await call(bindings, "/authorize?response_type=code", {
				headers: accept,
			});
			expect(await errorOf(anonymous)).toEqual({
				status: 401,
				type: "text/plain; charset=UTF-8",
				cache: null,
				vary: "Accept",
				body: "Unauthorized",
			});

			const clientId = await registerClient(bindings, WEB_REDIRECT);
			const invalid = await openConsent(bindings, {
				clientId,
				redirect: "https://evil.test/callback",
				scope: "vault:read",
				resource: `${ORIGIN}/mcp`,
				headers: accept,
			});
			expect(
				await errorOf(new Response(invalid.html, invalid.response)),
			).toEqual({
				status: 400,
				type: "text/plain; charset=UTF-8",
				cache: null,
				vary: "Accept",
				body: "Invalid authorization request",
			});

			const noRole = await openConsent(bindings, {
				clientId,
				redirect: WEB_REDIRECT,
				scope: "memory:capture",
				resource: `${ORIGIN}/memory`,
				remote: REMOTE,
				headers: accept,
			});
			expect(await errorOf(new Response(noRole.html, noRole.response))).toEqual(
				{
					status: 400,
					type: "text/plain;charset=UTF-8",
					cache: null,
					vary: "Accept",
					body: "Invalid authorization request",
				},
			);

			const notPlugin = await openConsent(bindings, {
				clientId,
				redirect: WEB_REDIRECT,
				scope: "owner:memory",
				resource: `${ORIGIN}/console`,
				headers: accept,
			});
			expect(
				await errorOf(new Response(notPlugin.html, notPlugin.response)),
			).toEqual({
				status: 400,
				type: "text/plain;charset=UTF-8",
				cache: "no-store",
				vary: "Accept",
				body: "Invalid authorization request",
			});
		});

		it("keeps the plain bodies of the /authorize/consent errors", async () => {
			const bindings = memoryEnv(env);
			const clientId = await registerClient(bindings, WEB_REDIRECT);
			const request = {
				clientId,
				redirect: WEB_REDIRECT,
				scope: "vault:read vault:write",
				resource: `${ORIGIN}/mcp`,
			};

			const anonymous = await call(bindings, "/authorize/consent", {
				method: "POST",
				headers: {
					"content-type": "application/x-www-form-urlencoded",
					...accept,
				},
				body: "decision=approve",
			});
			expect(await errorOf(anonymous)).toEqual({
				status: 401,
				type: "text/plain; charset=UTF-8",
				cache: null,
				vary: "Accept",
				body: "Unauthorized",
			});

			const page = await openConsent(bindings, request);
			const fields = defaultFields(onlyForm(page.html));
			const badDecision = await postConsent(
				bindings,
				page.response,
				[...fields, ["decision", "maybe"]],
				accept,
			);
			expect(await errorOf(badDecision)).toEqual({
				status: 400,
				type: "text/plain; charset=UTF-8",
				cache: null,
				vary: "Accept",
				body: "Invalid consent decision",
			});

			// The bad decision did not use the handle, so the same page still works.
			const noRead = await postConsent(
				bindings,
				page.response,
				[
					...fields.filter(([, value]) => value !== "vault:read"),
					["decision", "approve"],
				],
				accept,
			);
			expect(await errorOf(noRead)).toEqual({
				status: 400,
				type: "text/plain; charset=UTF-8",
				cache: null,
				vary: "Accept",
				body: "Invalid consent scopes",
			});

			const usedHandle = await postConsent(
				bindings,
				page.response,
				[...fields, ["decision", "approve"]],
				accept,
			);
			expect(await errorOf(usedHandle)).toEqual({
				status: 400,
				type: "text/plain; charset=UTF-8",
				cache: null,
				vary: "Accept",
				body: "Invalid or expired consent",
			});
		});

		it("keeps the plain bodies of the memory consent errors", async () => {
			const bindings = memoryEnv(env);
			const clientId = await registerClient(bindings, WEB_REDIRECT);
			const request = {
				clientId,
				redirect: WEB_REDIRECT,
				scope: "memory:recall",
				resource: `${ORIGIN}/memory`,
				remote: REMOTE,
			};
			const first = await openConsent(bindings, request);
			const handle = defaultFields(onlyForm(first.html)).filter(
				([name]) => name === "handle",
			);
			const noProject = await postConsent(
				bindings,
				first.response,
				[...handle, ["decision", "approve"]],
				accept,
			);
			expect(await errorOf(noProject)).toEqual({
				status: 400,
				type: "text/plain;charset=UTF-8",
				cache: null,
				vary: "Accept",
				body: "Invalid consent",
			});

			const second = await openConsent(bindings, request);
			const refused = await postConsent(
				bindings,
				second.response,
				[
					...defaultFields(onlyForm(second.html)).filter(
						([name]) => name !== "memory_project",
					),
					["memory_project", "00000000-0000-4000-8000-000000000000"],
					["decision", "approve"],
				],
				accept,
			);
			const refusal = await errorOf(refused);
			expect(refusal.status).toBe(400);
			expect(refusal.type).toBe("text/plain;charset=UTF-8");
			expect(refusal.cache).toBe("no-store");
			expect(refusal.body).toMatch(
				/^(Memory binding refused: [a-z_]+|Invalid consent)$/,
			);
		});
	},
);

/** `Accept` header of a browser navigation and of a browser form submission. */
const BROWSER_ACCEPT =
	"text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8";

/** The policy of a page for its inline stylesheet, with the directives of `forms`. */
async function expectedCsp(
	html: string,
	forms: "none" | "any",
): Promise<string> {
	const style = html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(style),
	);
	const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
	return [
		"default-src 'none'",
		`style-src 'sha256-${hash}'`,
		"img-src 'self'",
		"connect-src 'none'",
		"base-uri 'none'",
		...(forms === "none" ? ["form-action 'none'"] : []),
		"frame-ancestors 'none'",
	].join("; ");
}

describe("client name on the consent pages", () => {
	it("shows a name without bidi or invisible characters on each variant", async () => {
		const bindings = memoryEnv(env);
		const name = "Claude\u202Etpurroc\u202C ok\u200B";
		const web = await registerClient(bindings, WEB_REDIRECT, name);
		const device = await registerClient(bindings, DEVICE_CALLBACK_URI, name);
		const pages = [
			await openConsent(bindings, {
				clientId: web,
				redirect: WEB_REDIRECT,
				scope: "vault:read",
				resource: `${ORIGIN}/mcp`,
			}),
			await openConsent(bindings, {
				clientId: web,
				redirect: WEB_REDIRECT,
				scope: "memory:recall",
				resource: `${ORIGIN}/memory`,
				remote: REMOTE,
			}),
			await openConsent(bindings, {
				clientId: web,
				redirect: WEB_REDIRECT,
				scope: "memory:recall",
				resource: `${ORIGIN}/memory`,
			}),
			await openConsent(bindings, {
				clientId: device,
				redirect: DEVICE_CALLBACK_URI,
				scope: "owner:memory",
				resource: `${ORIGIN}/console`,
			}),
		];
		expect(pages.map((page) => page.response.status)).toEqual([
			200, 200, 400, 200,
		]);
		for (const page of pages) {
			expect(page.html).toContain("<h1>Authorize Claudetpurroc ok?</h1>");
			expect(page.html).not.toMatch(
				/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/,
			);
		}
	});

	it("shows the client ID of a client whose name has no visible character", async () => {
		const bindings = vaultEnv();
		const clientId = await registerClient(
			bindings,
			WEB_REDIRECT,
			"\u202E\u200B",
		);
		const page = await openConsent(bindings, {
			clientId,
			redirect: WEB_REDIRECT,
			scope: "vault:read",
			resource: `${ORIGIN}/mcp`,
		});
		expect(page.html).toContain(`<h1>Authorize ${clientId}?</h1>`);
	});
});

describe("consent page security headers", () => {
	it("sends a strict policy beside the provider policy on a page with a form", async () => {
		const bindings = vaultEnv();
		const clientId = await registerClient(bindings, WEB_REDIRECT);
		const page = await openConsent(bindings, {
			clientId,
			redirect: WEB_REDIRECT,
			scope: "vault:read vault:write",
			resource: `${ORIGIN}/mcp`,
		});
		expectConsentHeaders(page.response);
		// Two policies: the page policy, then the provider policy. A browser applies both.
		// The page policy has no form-action: the approval redirects to the client origin,
		// and a browser applies form-action to that redirect.
		expect(page.response.headers.get("content-security-policy")).toBe(
			`${await expectedCsp(page.html, "any")}, frame-ancestors 'none'`,
		);
		expect(page.response.headers.get("cache-control")).toBe("no-store");
		expect(page.response.headers.get("x-content-type-options")).toBe("nosniff");
		// `same-origin` keeps the Origin header of the form POST.
		expect(page.response.headers.get("referrer-policy")).toBe("same-origin");
		expect(page.response.headers.get("vary")).toBe("Accept-Language, Cookie");
		expect(Array.from(page.html.matchAll(/<style\b/g))).toHaveLength(1);
		expect(page.html).not.toMatch(/\sstyle="/);
	});

	it("sends a policy without a form target on the refusal page", async () => {
		const bindings = memoryEnv(env);
		const clientId = await registerClient(bindings, WEB_REDIRECT);
		const page = await openConsent(bindings, {
			clientId,
			redirect: WEB_REDIRECT,
			scope: "memory:recall",
			resource: `${ORIGIN}/memory`,
		});
		expect(page.response.status).toBe(400);
		expect(page.response.headers.get("content-security-policy")).toBe(
			await expectedCsp(page.html, "none"),
		);
		expect(page.response.headers.get("x-frame-options")).toBe("DENY");
		expect(page.response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(page.response.headers.get("referrer-policy")).toBe("no-referrer");
		expect(page.response.headers.get("cache-control")).toBe("no-store");
	});
});

describe("consent page theme and language", () => {
	it("uses the registered theme of the vw-theme cookie and the language of the request", async () => {
		const bindings = memoryEnv(env);
		const clientId = await registerClient(bindings, WEB_REDIRECT);
		const request = {
			clientId,
			redirect: WEB_REDIRECT,
			scope: "vault:read vault:delete",
			resource: `${ORIGIN}/mcp`,
		};
		const plain = await openConsent(bindings, request);
		expect(plain.html).toContain('<html lang="en">');

		const themed = await openConsent(bindings, {
			...request,
			headers: {
				cookie: "vw-theme=rose-pine; other=1",
				"accept-language": "es-419,es;q=0.9,en;q=0.5",
			},
		});
		expect(themed.html).toContain('<html lang="es" data-vw-theme="rose-pine">');
		expect(themed.html).toContain("Permisos solicitados");
		expect(themed.html).not.toContain("Permissions requested");
		// The language changes the texts only. The form is the same.
		/** The name and value of each control, without the handle value of one request. */
		const strip = (form: ParsedForm) =>
			form.controls.map((control) =>
				control.name === "handle" ? "handle" : [control.name, control.value],
			);
		expect(strip(expectDecisionForm(themed.html))).toEqual(
			strip(expectDecisionForm(plain.html)),
		);

		const forged = await openConsent(bindings, {
			...request,
			headers: {
				cookie: 'vw-theme=nox"onload="x; vw-locale=es',
				"accept-language": "en",
			},
		});
		expect(forged.html).toContain('<html lang="es">');
		expect(forged.html).not.toContain("onload");
	});

	it("renders the memory and owner pages in Spanish", async () => {
		const bindings = memoryEnv(env);
		const web = await registerClient(bindings, WEB_REDIRECT);
		const memory = await openConsent(bindings, {
			clientId: web,
			redirect: WEB_REDIRECT,
			scope: "memory:recall",
			resource: `${ORIGIN}/memory`,
			remote: REMOTE,
			headers: { cookie: "vw-locale=es" },
		});
		expect(memory.html).toContain("Acceso a la memoria");
		expect(memory.html).toContain("Proyecto nuevo");
		const refused = await openConsent(bindings, {
			clientId: web,
			redirect: WEB_REDIRECT,
			scope: "memory:recall",
			resource: `${ORIGIN}/memory`,
			headers: { cookie: "vw-locale=es" },
		});
		expect(textOfElementWith(refused.html, 'role="alert"')).toBe(
			"La solicitud debe indicar exactamente un remoto de repositorio.",
		);
		const device = await registerClient(bindings, DEVICE_CALLBACK_URI);
		const owner = await openConsent(bindings, {
			clientId: device,
			redirect: DEVICE_CALLBACK_URI,
			scope: "owner:memory",
			resource: `${ORIGIN}/console`,
			headers: { cookie: "vw-locale=es" },
		});
		expect(owner.html).toContain("Administrar la memoria de agentes");
		expect(owner.html).toContain("15 minutos");
	});
});

/** Assert that `response` is the styled page of one error, and return its HTML. */
async function expectMessagePage(
	response: Response,
	status: number,
	message: string,
): Promise<string> {
	expect(response.status).toBe(status);
	expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
	expect(response.headers.get("cache-control")).toBe("no-store");
	expect(response.headers.get("x-content-type-options")).toBe("nosniff");
	expect(response.headers.get("x-frame-options")).toBe("DENY");
	expect(response.headers.get("referrer-policy")).toBe("no-referrer");
	expect(response.headers.get("vary")).toBe("Accept, Accept-Language, Cookie");
	const html = await response.text();
	expect(response.headers.get("content-security-policy")).toBe(
		await expectedCsp(html, "none"),
	);
	expect(html).toContain(`<h1>${message}</h1>`);
	expect(html).toMatch(new RegExp(`<p class="vw-mono">[^<]* ${status}</p>`));
	expect(html).not.toMatch(/<script|<form/);
	return html;
}

describe("consent errors for a browser navigation", () => {
	const browser = { accept: BROWSER_ACCEPT };

	it("shows each /authorize error as a styled page with the same status and message", async () => {
		const bindings = memoryEnv(env);
		const anonymous = await call(bindings, "/authorize?response_type=code", {
			headers: browser,
		});
		const html = await expectMessagePage(anonymous, 401, "Unauthorized");
		expect(html).toContain(
			"Sign in with the owner account through Cloudflare Access. Then open the link again.",
		);
		expect(anonymous.headers.get("set-cookie")).toBeNull();

		const clientId = await registerClient(bindings, WEB_REDIRECT);
		const invalid = await openConsent(bindings, {
			clientId,
			redirect: "https://evil.test/callback",
			scope: "vault:read",
			resource: `${ORIGIN}/mcp`,
			headers: browser,
		});
		await expectMessagePage(
			new Response(invalid.html, invalid.response),
			400,
			"Invalid authorization request",
		);

		for (const request of [
			{ scope: "memory:capture", resource: `${ORIGIN}/memory`, remote: REMOTE },
			{ scope: "owner:memory", resource: `${ORIGIN}/console` },
		]) {
			const refused = await openConsent(bindings, {
				clientId,
				redirect: WEB_REDIRECT,
				headers: browser,
				...request,
			});
			await expectMessagePage(
				new Response(refused.html, refused.response),
				400,
				"Invalid authorization request",
			);
		}
	});

	it("shows each /authorize/consent error as a styled page", async () => {
		const bindings = memoryEnv(env);
		const clientId = await registerClient(bindings, WEB_REDIRECT);
		const page = await openConsent(bindings, {
			clientId,
			redirect: WEB_REDIRECT,
			scope: "vault:read vault:write",
			resource: `${ORIGIN}/mcp`,
		});
		const fields = defaultFields(onlyForm(page.html));
		await expectMessagePage(
			await postConsent(
				bindings,
				page.response,
				[...fields, ["decision", "maybe"]],
				browser,
			),
			400,
			"Invalid consent decision",
		);
		await expectMessagePage(
			await postConsent(
				bindings,
				page.response,
				[
					...fields.filter(([, value]) => value !== "vault:read"),
					["decision", "approve"],
				],
				browser,
			),
			400,
			"Invalid consent scopes",
		);
		const expired = await postConsent(
			bindings,
			page.response,
			[...fields, ["decision", "approve"]],
			{ ...browser, "accept-language": "es" },
		);
		await expectMessagePage(expired, 400, "Consentimiento no válido o vencido");
	});

	it("still redirects a browser on approval and on denial", async () => {
		const bindings = vaultEnv();
		const clientId = await registerClient(bindings, WEB_REDIRECT);
		const page = await openConsent(bindings, {
			clientId,
			redirect: WEB_REDIRECT,
			scope: "vault:read",
			resource: `${ORIGIN}/mcp`,
			headers: browser,
		});
		expectConsentHeaders(page.response);
		const approved = await postConsent(
			bindings,
			page.response,
			[...defaultFields(onlyForm(page.html)), ["decision", "approve"]],
			browser,
		);
		expect(approved.status).toBe(302);
		expect(approved.headers.get("content-type")).toBeNull();
		expect(
			new URL(approved.headers.get("location") ?? "").searchParams.get("code"),
		).toBeTruthy();
	});

	it("shows a styled 404 for an unknown path of the consent handler", async () => {
		const bindings = vaultEnv();
		const styled = await call(bindings, "/no-such-page", { headers: browser });
		await expectMessagePage(styled, 404, "404 Not Found");
		const plain = await call(bindings, "/no-such-page");
		expect(await errorOf(plain)).toEqual({
			status: 404,
			type: "text/plain; charset=UTF-8",
			cache: null,
			vary: "Accept",
			body: "404 Not Found",
		});
	});
});

describe("entry errors before the consent routes", () => {
	/** The test environment without the Vault object name. */
	function unnamed(): Env {
		return { ...env, VAULT_OBJECT_NAME: undefined } as unknown as Env;
	}

	it("shows the missing Vault object name as a styled page to a browser", async () => {
		const response = await call(unnamed(), "/authorize?response_type=code", {
			headers: { accept: BROWSER_ACCEPT },
		});
		const html = await expectMessagePage(
			response,
			503,
			"Vault object name is not configured",
		);
		expect(html).toContain(
			"Set VAULT_OBJECT_NAME in the Worker configuration.",
		);
	});

	it.each(PLAIN_ACCEPTS)(
		"keeps the plain 503 body for a client with %s",
		async (_label, accept) => {
			for (const path of ["/authorize?response_type=code", "/v1/vault", "/mcp"])
				expect(
					await errorOf(await call(unnamed(), path, { headers: accept })),
				).toEqual({
					status: 503,
					type: "text/plain;charset=UTF-8",
					cache: "no-store",
					vary: "Accept",
					body: "Vault object name is not configured",
				});
		},
	);

	it("shows a missing OAuth configuration as a styled page to a browser only", async () => {
		const bindings = { ...env, OWNER_SUBJECT: undefined } as unknown as Env;
		const styled = await call(bindings, "/authorize?response_type=code", {
			headers: { accept: BROWSER_ACCEPT, "accept-language": "es" },
		});
		const html = await expectMessagePage(
			styled,
			503,
			"OAuth no está configurado",
		);
		expect(html).toContain('<html lang="es">');
		for (const [, accept] of PLAIN_ACCEPTS)
			expect(
				await errorOf(
					await call(bindings, "/authorize?response_type=code", {
						headers: accept,
					}),
				),
			).toEqual({
				status: 503,
				type: "text/plain;charset=UTF-8",
				cache: "no-store",
				vary: "Accept",
				body: "OAuth is not configured",
			});
	});

	it("leaves the errors of the owner pages as plain text for a browser", async () => {
		const response = await call(unnamed(), "/owner/clients", {
			headers: { accept: BROWSER_ACCEPT },
		});
		expect(await errorOf(response)).toEqual({
			status: 503,
			type: "text/plain;charset=UTF-8",
			cache: "no-store",
			vary: null,
			body: "Vault object name is not configured",
		});
		const unauthorized = await call(memoryEnv(env), "/owner/clients", {
			headers: { accept: BROWSER_ACCEPT },
		});
		expect(unauthorized.status).toBe(401);
		expect(unauthorized.headers.get("content-type")).toContain("text/plain");
		expect(unauthorized.headers.get("vary")).toBeNull();
		expect(await unauthorized.text()).toBe("Unauthorized");
	});
});
