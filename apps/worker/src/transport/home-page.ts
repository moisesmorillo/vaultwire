import {
	BRAND_ICON_ICO_PATH,
	BRAND_ICON_PNG_PATH,
	BRAND_ICON_SVG_PATH,
	BRAND_ICON_VERSION,
} from "@worker/transport/brand-assets";
import {
	effectiveMcpBranding,
	type McpServerBranding,
} from "@worker/transport/mcp";

/** Exact public path of the home page. */
export const HOME_PAGE_PATH = "/";

/**
 * Content Security Policy for the home page.
 * The page loads no script, frame, font, or remote resource. Same-origin icons and inline styles stay
 * allowed. No form can post and no other site can frame the page.
 */
const HOME_PAGE_CSP =
	"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * Headers for every home page response, without `content-length`.
 * The page shows only deployment branding, so shared caches may keep it for one hour. A branding
 * change then reaches every visitor within one hour. The response sets no cookie.
 */
const HOME_PAGE_HEADERS = {
	"content-type": "text/html; charset=utf-8",
	"content-security-policy": HOME_PAGE_CSP,
	"cache-control": "public, max-age=3600",
	"x-content-type-options": "nosniff",
	"referrer-policy": "no-referrer",
};

/** Characters that HTML text and double-quoted attribute values must escape, with their entities. */
const HTML_ESCAPES: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};

/** Escape text for use in HTML element content and in double-quoted attribute values. */
function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? "");
}

/**
 * Render the home page document for one effective title and description.
 * The function escapes both values. The page links the brand icons so browsers and favicon services find them.
 */
function homePageHtml(title: string, description: string): string {
	const safeTitle = escapeHtml(title);
	const safeDescription = escapeHtml(description);
	const png = `${BRAND_ICON_PNG_PATH}?v=${BRAND_ICON_VERSION}`;
	const svg = `${BRAND_ICON_SVG_PATH}?v=${BRAND_ICON_VERSION}`;
	return [
		"<!doctype html>",
		'<html lang="en">',
		"<head>",
		'<meta charset="utf-8">',
		'<meta name="viewport" content="width=device-width, initial-scale=1">',
		`<title>${safeTitle}</title>`,
		`<meta name="description" content="${safeDescription}">`,
		`<link rel="icon" href="${BRAND_ICON_ICO_PATH}" sizes="16x16 32x32 48x48">`,
		`<link rel="icon" href="${png}" type="image/png" sizes="512x512">`,
		`<link rel="icon" href="${svg}" type="image/svg+xml" sizes="any">`,
		`<link rel="apple-touch-icon" href="${png}">`,
		"<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem;color:#26233a}img{width:64px;height:64px}</style>",
		"</head>",
		"<body>",
		`<img src="${svg}" alt="">`,
		`<h1>${safeTitle}</h1>`,
		`<p>${safeDescription}</p>`,
		"</body>",
		"</html>",
		"",
	].join("\n");
}

/**
 * Serve the public home page without authentication.
 * The pathname must be exactly `/`. The match ignores the query string. The function serves only
 * GET and HEAD. HEAD returns the same headers, including `content-length`, without a body. The page
 * holds only the effective deployment title, description, and icon links. It holds no vault data,
 * owner data, script, or cookie. Returns null for every other path or method, so routing continues
 * unchanged.
 */
export function homePage(
	method: string,
	pathname: string,
	branding: McpServerBranding = {},
): Response | null {
	if (pathname !== HOME_PAGE_PATH) return null;
	if (method !== "GET" && method !== "HEAD") return null;
	const { title, description } = effectiveMcpBranding(branding);
	const body = new TextEncoder().encode(homePageHtml(title, description));
	return new Response(method === "HEAD" ? null : body, {
		status: 200,
		headers: {
			...HOME_PAGE_HEADERS,
			"content-length": String(body.byteLength),
		},
	});
}
