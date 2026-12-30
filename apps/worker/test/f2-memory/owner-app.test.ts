import { env } from "cloudflare:test";
import style from "@vaultwire/console/dist/console.css.txt";
import script from "@vaultwire/console/dist/console.js.txt";
import type { Env } from "@worker/env";
import {
	call,
	memoryEnv,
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

/** Give the `src` or `href` of the one hashed asset of a kind in the page. */
function assetPath(html: string, extension: "js" | "css"): string {
	const found = html.match(
		new RegExp(`"(/owner/assets/console\\.[0-9a-f]{16}\\.${extension})"`, "g"),
	);
	expect(found).toHaveLength(1);
	return (found?.[0] ?? "").slice(1, -1);
}

describe("owner console application shell", () => {
	it("needs the owner Access session and the canonical origin", async () => {
		for (const path of ["/owner", "/owner/", "/owner/appearance"]) {
			const anonymous = await call(bindings(), path);
			expect(anonymous.status, path).toBe(401);
			expect(await anonymous.text()).toBe("Unauthorized");
			const foreign = await call(bindings(), `https://other.example${path}`, {
				headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() },
			});
			expect(foreign.status, path).toBe(404);
		}
	});

	it("serves one script-free document with the strict policy and no stored copy", async () => {
		const response = await open("/owner");
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe(
			"text/html; charset=utf-8",
		);
		expect(response.headers.get("content-security-policy")).toBe(POLICY);
		expect(response.headers.get("cache-control")).toBe("no-store");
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
			await open("/owner", {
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
			await open("/owner", { "Accept-Language": "fr;q=0.9, es-MX;q=0.8" })
		).text();
		expect(html).toContain('<html lang="es">');
	});

	it("ignores a cookie value that is not a registered theme or language", async () => {
		const html = await (
			await open("/owner", {
				Cookie: 'vw-theme="><script>alert(1)</script>; vw-locale=xx',
			})
		).text();
		expect(html).toContain('<html lang="en">');
		expect(html).not.toContain("alert");
	});

	it("serves the hashed script and stylesheet as immutable private files", async () => {
		const html = await (await open("/owner")).text();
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
			const foreign = await call(bindings(), `https://other.example${path}`, {
				headers: { "Cf-Access-Jwt-Assertion": await ownerAssertion() },
			});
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
});
