import { createHash } from "node:crypto";
import { PAGES_CSS, THEMES } from "@vaultwire/ui";
import { pageCsp, pageHeaders } from "@worker/transport/pages/headers";
import { escapeHtml } from "@worker/transport/pages/html";
import { renderPage } from "@worker/transport/pages/shell";
import { PAGE_CSS, pageStyleSource } from "@worker/transport/pages/style";
import { describe, expect, it } from "vitest";

/** CSP source of the page stylesheet, computed with the platform hash. */
const STYLE_SOURCE = `'sha256-${createHash("sha256").update(PAGE_CSS).digest("base64")}'`;

describe("page stylesheet", () => {
	it("is the design system sheet for pages, with each theme", () => {
		expect(PAGE_CSS).toBe(PAGES_CSS);
		for (const theme of THEMES)
			expect(PAGE_CSS).toContain(`[data-vw-theme="${theme.id}"]{`);
	});

	it("gives the hash source that a browser computes for the inline sheet", () => {
		expect(pageStyleSource()).toBe(STYLE_SOURCE);
		expect(pageStyleSource()).toBe(pageStyleSource());
	});

	it("loads no remote resource and no web font", () => {
		expect(PAGE_CSS).not.toMatch(/url\(/i);
		expect(PAGE_CSS).not.toMatch(/@import|@font-face/i);
		expect(PAGE_CSS).not.toContain("</style");
	});
});

describe("page security headers", () => {
	it("allows only the hashed sheet by default", () => {
		expect(pageCsp({})).toBe(
			`default-src 'none'; style-src ${STYLE_SOURCE}; img-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
		);
	});

	it("adds one script hash, same-origin images and a form target on request", () => {
		expect(
			pageCsp({ scriptSource: "'sha256-abc='", images: true, forms: "self" }),
		).toBe(
			`default-src 'none'; script-src 'sha256-abc='; style-src ${STYLE_SOURCE}; img-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
		);
	});

	it("sets no form-action for a form whose answer redirects to another origin", () => {
		const policy = pageCsp({ forms: "any" });
		expect(policy).not.toContain("form-action");
		expect(policy).toContain("default-src 'none'");
		expect(policy).toContain("frame-ancestors 'none'");
	});

	it.each([{}, { forms: "self" as const }, { forms: "any" as const }])(
		"never allows unsafe-inline, eval, a wildcard or a remote origin for %j",
		(options) => {
			const policy = pageCsp({ ...options, images: true });
			expect(policy).not.toMatch(/unsafe-|\*|https?:|data:|blob:/);
		},
	);

	it("sends nosniff, frame denial, the cache value and the referrer policy", () => {
		expect(pageHeaders({ cache: "no-store" })).toEqual({
			"content-type": "text/html; charset=utf-8",
			"content-security-policy": pageCsp({}),
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
			"x-frame-options": "DENY",
			"referrer-policy": "no-referrer",
		});
	});

	it("keeps the Origin header of a form POST with the same-origin referrer policy", () => {
		// With `no-referrer`, a browser sends `Origin: null` on a form POST.
		for (const forms of ["self", "any"] as const)
			expect(pageHeaders({ cache: "no-store", forms })["referrer-policy"]).toBe(
				"same-origin",
			);
	});

	it("sends Vary only when the page depends on the request", () => {
		expect(pageHeaders({ cache: "no-store" }).vary).toBeUndefined();
		expect(
			pageHeaders({ cache: "no-store", vary: "Accept-Language, Cookie" }).vary,
		).toBe("Accept-Language, Cookie");
	});
});

describe("page shell", () => {
	/** Render a small page with the given language and theme. */
	function page(theme: string | null, locale: "en" | "es" = "en"): string {
		return renderPage({
			locale,
			theme,
			title: 'A <b> & "title"',
			card: "<h1>Heading</h1>",
			footnote: "Footnote",
		});
	}

	it("writes the language and one inline sheet that equals the hashed sheet", () => {
		const html = page(null, "es");
		expect(html.startsWith('<!doctype html>\n<html lang="es">\n')).toBe(true);
		const styles = Array.from(html.matchAll(/<style>([\s\S]*?)<\/style>/g));
		expect(styles).toHaveLength(1);
		expect(styles[0]?.[1]).toBe(PAGE_CSS);
		expect(html).not.toMatch(/\sstyle="/);
		expect(html).not.toMatch(/<script|<link|<img|\son[a-z]+="/);
		expect(html).toContain(
			'<meta name="viewport" content="width=device-width, initial-scale=1">',
		);
	});

	it("escapes the title", () => {
		expect(page(null)).toContain(
			"<title>A &lt;b&gt; &amp; &quot;title&quot;</title>",
		);
	});

	it("follows the system color scheme without a theme", () => {
		const html = page(null);
		expect(html).toContain('<html lang="en">');
		expect(html).toContain(":root{--vw-bg:#05111e");
		expect(html).toContain(
			"@media (prefers-color-scheme: light){:root:not([data-vw-theme]){",
		);
	});

	it.each(THEMES.map((theme) => theme.id))(
		"sets the theme attribute for %s",
		(id) => {
			expect(page(id)).toContain(`<html lang="en" data-vw-theme="${id}">`);
		},
	);

	it("has one main landmark, the brand and the footnote", () => {
		const html = page(null);
		expect(Array.from(html.matchAll(/<main\b/g))).toHaveLength(1);
		expect(html).toContain("Vaultwire");
		expect(html).toContain("Footnote");
		expect(
			renderPage({
				locale: "en",
				theme: null,
				title: "T",
				brand: false,
				card: "",
			}),
		).not.toContain('class="vw-brand"');
	});
});

describe("HTML escape", () => {
	it("escapes the five characters that can change markup", () => {
		expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
			"&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;",
		);
	});
});
