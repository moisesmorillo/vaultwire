import { env } from "cloudflare:test";
import style from "@vaultwire/console/dist/console.css.txt";
import script from "@vaultwire/console/dist/console.js.txt";
import type { Env } from "@worker/env";
import {
	call,
	memoryEnv,
	ORIGIN,
	ownerAssertion,
} from "@worker/test-fixtures/f2-memory-oauth";
import { describe, expect, it } from "vitest";

/** Content Security Policy that the brief fixes for the console, with the stricter additions. */
const POLICY =
	"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** An isolated environment with memory. */
function bindings(): Env {
	return memoryEnv(env, true);
}

/** Read one console URL as the owner, with optional request headers. */
async function open(
	path: string,
	headers: Record<string, string> = {},
): Promise<Response> {
	return call(bindings(), path, {
		headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion(), ...headers },
	});
}

/** An origin that is not the canonical service origin. */
const FOREIGN_ORIGIN = "https://other.example";

/**
 * Read one console URL as the owner on {@link FOREIGN_ORIGIN}. The origin is the fourth argument
 * of `call`, which puts its origin before the path: an absolute URL as the path would give a
 * request to a host that only starts with the canonical host name.
 */
async function callForeign(
	path: string,
	init: RequestInit = {},
): Promise<Response> {
	return call(
		bindings(),
		path,
		{
			...init,
			headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() },
		},
		FOREIGN_ORIGIN,
	);
}

/** Give the `src` or `href` of the one hashed asset of a kind in the page. */
function assetPath(html: string, extension: "js" | "css"): string {
	const found = html.match(
		new RegExp(`"(/owner/assets/console\\.[0-9a-f]{16}\\.${extension})"`, "g"),
	);
	expect(found).toHaveLength(1);
	return (found?.[0] ?? "").slice(1, -1);
}

/** Each page URL of the console. All give the same document. */
const PAGES = [
	"/owner/",
	"/owner/appearance",
	"/owner/profile",
	"/owner/activity",
	"/owner/activity?seq=7&folder=Synthetic",
	"/owner/clients",
	"/owner/clients/synthetic-client/grants",
	"/owner/exports",
	"/owner/blob-gc",
	"/owner/measurements?format=html",
	"/owner/memory",
	"/owner/memory/records?scope=general",
	`/owner/memory/import?project=${"0".repeat(32)}`,
];

describe("owner console application shell", () => {
	it("needs the owner Access session and the canonical origin", async () => {
		for (const path of PAGES) {
			const anonymous = await call(bindings(), path);
			expect(anonymous.status, path).toBe(401);
			expect(await anonymous.text()).toBe("Unauthorized");
			const foreign = await callForeign(path);
			expect(foreign.status, path).toBe(404);
			expect(await foreign.text(), path).toBe("Not found");
		}
	});

	it("gives 404 and no redirect for the bare root on another origin", async () => {
		// The entry refuses another origin before the route of the bare root, so the answer
		// names no path of the console. The assertion changes nothing.
		for (const method of ["GET", "HEAD"]) {
			for (const path of ["/owner", "/owner?seq=7"]) {
				const response = await callForeign(path, { method });
				expect(response.status, `${method} ${path}`).toBe(404);
				expect(response.headers.get("location"), path).toBeNull();
			}
		}
		const anonymous = await call(bindings(), "/owner", {}, FOREIGN_ORIGIN);
		expect(anonymous.status).toBe(404);
		expect(anonymous.headers.get("location")).toBeNull();
	});

	it("sends the bare root to the root with the final slash, before the Access check", async () => {
		// Cloudflare Access covers `/owner/*` only, so `/owner` never has an assertion.
		const cases = [
			["/owner", "/owner/"],
			[
				"/owner?seq=7&next=%2F%2Fother.example",
				"/owner/?seq=7&next=%2F%2Fother.example",
			],
			["/owner?", "/owner/"],
		] as const;
		for (const method of ["GET", "HEAD"]) {
			for (const [path, target] of cases) {
				const response = await call(bindings(), path, { method });
				expect(response.status, `${method} ${path}`).toBe(302);
				expect(response.headers.get("location"), path).toBe(target);
				expect(response.headers.get("cache-control"), path).toBe("no-store");
				expect(response.headers.get("set-cookie"), path).toBeNull();
				// The redirect shows nothing: no console document and no asset name.
				expect(await response.text(), path).toBe("");
			}
		}
		// An assertion changes nothing: the answer is the same redirect.
		const owner = await open("/owner");
		expect(owner.status).toBe(302);
		expect(owner.headers.get("location")).toBe("/owner/");
		expect(await owner.text()).toBe("");
	});

	it("keeps each redirect target on the service origin", async () => {
		// A browser resolves `Location` against the request URL. Only the query comes from input.
		for (const query of [
			"?//other.example",
			"?\\\\other.example",
			"?%2F%2Fother.example",
			"?%5C%5Cother.example",
			"?https://other.example/",
			"?a=1#//other.example",
		]) {
			const response = await call(bindings(), `/owner${query}`);
			expect(response.status, query).toBe(302);
			const location = response.headers.get("location") ?? "";
			expect(location.startsWith("/owner/"), query).toBe(true);
			const target = new URL(location, `${ORIGIN}/owner${query}`);
			expect(target.origin, query).toBe(ORIGIN);
			expect(target.pathname, query).toBe("/owner/");
		}
	});

	it("does not redirect a path that only looks like the bare root", async () => {
		for (const path of ["//owner", "/owner%2F", "/owner%5C", "/owner/..%2F"]) {
			const response = await call(bindings(), path);
			expect(response.status, path).not.toBe(302);
			expect(response.headers.get("location"), path).toBeNull();
		}
	});

	it("refuses each other method on the bare root", async () => {
		for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
			const response = await call(bindings(), "/owner", { method });
			expect(response.status, method).toBe(404);
			expect(response.headers.get("location"), method).toBeNull();
		}
	});

	it("serves one script-free document with the strict policy and no stored copy", async () => {
		const response = await open("/owner/");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe(
			"text/html; charset=utf-8",
		);
		expect(response.headers.get("content-security-policy")).toBe(POLICY);
		// `no-transform` stops an edge feature that adds a script to a document.
		expect(response.headers.get("cache-control")).toBe(
			"no-store, no-transform",
		);
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(response.headers.get("x-frame-options")).toBe("DENY");
		expect(response.headers.get("referrer-policy")).toBe("no-referrer");
		// The page starts no CSRF state. Only a change request does.
		expect(response.headers.get("set-cookie")).toBeNull();
		const html = await response.text();
		expect(html.startsWith("<!doctype html>")).toBe(true);
		expect(html).toContain('<div id="app"></div>');
		expect(html).toContain(
			`<link rel="stylesheet" href="${assetPath(html, "css")}">`,
		);
		expect(html).toContain(
			`<script type="module" src="${assetPath(html, "js")}"></script>`,
		);
		// Nothing inline: the policy would refuse it, and data never enters the document.
		expect(html).not.toMatch(/<script(?![^>]* src=)/);
		expect(html).not.toMatch(/<style|\sstyle=|\son[a-z]+=/);
		expect(html).not.toMatch(/https?:\/\//);
	});

	it("uses English and the system theme without a preference", async () => {
		const html = await (await open("/owner/")).text();
		expect(html).toContain('<html lang="en">');
		expect(html).toContain("<title>Vaultwire · Owner console</title>");
	});

	it("applies the theme and the language of the cookies before the first paint", async () => {
		const html = await (
			await open("/owner/", {
				Cookie: "vw-theme=rose-pine-dawn; other=1; vw-locale=es",
				"Accept-Language": "en",
			})
		).text();
		expect(html).toContain('<html lang="es" data-vw-theme="rose-pine-dawn">');
		expect(html).toContain(
			"<title>Vaultwire · Consola del propietario</title>",
		);
	});

	it("follows the browser language when no cookie selects one", async () => {
		const html = await (
			await open("/owner/", { "Accept-Language": "fr;q=0.9, es-MX;q=0.8" })
		).text();
		expect(html).toContain('<html lang="es">');
	});

	it("ignores a cookie value that is not a registered theme or language", async () => {
		const html = await (
			await open("/owner/", {
				Cookie: 'vw-theme="><script>alert(1)</script>; vw-locale=xx',
			})
		).text();
		expect(html).toContain('<html lang="en">');
		expect(html).not.toContain("alert");
	});

	it("serves the hashed script and stylesheet as immutable private files", async () => {
		const html = await (await open("/owner/")).text();
		const files = [
			[assetPath(html, "js"), "text/javascript; charset=utf-8", script],
			[assetPath(html, "css"), "text/css; charset=utf-8", style],
		] as const;
		for (const [path, type, text] of files) {
			const response = await open(path);
			expect(response.status, path).toBe(200);
			expect(response.headers.get("content-type")).toBe(type);
			expect(response.headers.get("cache-control")).toBe(
				"private, max-age=31536000, immutable",
			);
			expect(response.headers.get("x-content-type-options")).toBe("nosniff");
			expect(await response.text()).toBe(text);
			expect(text.length).toBeGreaterThan(1_000);
			const anonymous = await call(bindings(), path);
			expect(anonymous.status, path).toBe(401);
			const foreign = await callForeign(path);
			expect(foreign.status, path).toBe(404);
		}
	});

	it("gives 404 without a stored copy for another hash or another file", async () => {
		for (const path of [
			`/owner/assets/console.${"0".repeat(16)}.js`,
			`/owner/assets/console.${"0".repeat(16)}.css`,
			"/owner/assets/console.js",
			"/owner/assets/other.txt",
		]) {
			const response = await open(path);
			expect(response.status, path).toBe(404);
			expect(response.headers.get("cache-control")).toBe("no-store");
		}
	});

	it("serves the same document at each page URL, so a reload keeps the screen", async () => {
		const expected = await (await open("/owner/")).text();
		for (const path of PAGES) {
			const response = await open(path);
			expect(response.status, path).toBe(200);
			expect(response.headers.get("content-security-policy"), path).toBe(
				POLICY,
			);
			expect(await response.text(), path).toBe(expected);
		}
	});

	it("serves the document for a browser at the measurement URL and JSON for other clients", async () => {
		const html = await open("/owner/measurements", {
			Accept: "text/html,application/xhtml+xml",
		});
		expect(html.headers.get("content-type")).toBe("text/html; charset=utf-8");
		expect(html.headers.get("content-security-policy")).toBe(POLICY);
		expect((await html.text()).startsWith("<!doctype html>")).toBe(true);
		const json = await open("/owner/measurements");
		expect(json.status).toBe(200);
		expect(json.headers.get("content-type")).toContain("application/json");
		expect(json.headers.get("content-security-policy")).toBeNull();
		expect(await json.json()).toHaveProperty("requests");
	});

	it("gives 404 for a memory page URL while memory is off", async () => {
		const headers = { "Cf-Access-Jwt-Assertion": await ownerAssertion() };
		const off = memoryEnv(env, false);
		for (const path of [
			"/owner/memory",
			"/owner/memory/records?scope=general",
			`/owner/memory/import?project=${"0".repeat(32)}`,
		]) {
			const response = await call(off, path, { headers });
			expect(response.status, path).toBe(404);
			expect(response.headers.get("cache-control")).toBe("no-store");
			// The owner check comes first: an anonymous reader does not learn the setting.
			expect((await call(off, path)).status, path).toBe(401);
		}
		expect((await call(off, "/owner/clients", { headers })).status).toBe(200);
	});

	it("gives 404 for an unknown page URL and for each retired form route", async () => {
		const headers = {
			"Cf-Access-Jwt-Assertion": await ownerAssertion(),
			origin: "https://service.test",
			"content-type": "application/x-www-form-urlencoded",
		};
		expect((await open("/owner/unknown")).status).toBe(404);
		expect((await open("/owner/clients/a/b/grants")).status).toBe(404);
		for (const path of [
			"/owner/clients/synthetic-client/rename",
			"/owner/clients/synthetic-client/revoke",
			"/owner/clients/synthetic-client/remove",
			"/owner/exports",
			"/owner/blob-gc",
			"/owner/memory/budget",
			"/owner/memory/grants/controls",
			"/owner/memory/grants/revoke",
			"/owner/memory/aliases/withdraw",
			"/owner/memory/conflicts/resolve",
			`/owner/memory/projects/${"0".repeat(32)}/state`,
			`/owner/memory/projects/${"0".repeat(32)}/delete`,
			"/owner/memory/records/preview",
			"/owner/memory/records/delete",
			"/owner/memory/import/preview",
			"/owner/memory/import/publish",
		]) {
			const response = await call(bindings(), path, {
				method: "POST",
				headers,
				body: "csrf=unused",
			});
			expect(response.status, path).toBe(404);
		}
	});
});
