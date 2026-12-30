import { DEFAULT_LOCALE_ID } from "@vaultwire/ui";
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
import { pageHeaders } from "@worker/transport/pages/headers";
import { escapeHtml } from "@worker/transport/pages/html";
import { renderPage } from "@worker/transport/pages/shell";

/** Exact public path of the home page. */
export const HOME_PAGE_PATH = "/";

/**
 * Headers for every home page response, without `content-length`.
 *
 * The policy allows the shared inline stylesheet by its hash and same-origin icons. It allows
 * no script, frame, font, form or remote resource. The page shows only deployment branding, so
 * shared caches may keep it for one hour. A branding change then reaches every visitor within
 * one hour. The response sets no cookie and sends no `Vary`: see {@link homePageHtml}.
 */
function homePageHeaders(): Record<string, string> {
	return pageHeaders({ cache: "public, max-age=3600", images: true });
}

/**
 * Render the home page document for one effective title and description.
 *
 * The function escapes both values. The page links the brand icons so browsers and favicon
 * services find them. The page is the same for each visitor, because shared caches keep it.
 * It reads no cookie, so the system color scheme selects the theme. Its only texts are the
 * deployment title and description, which the deployment has in one language. So the page
 * does not negotiate a language, and `lang` is the default language.
 */
function homePageHtml(title: string, description: string): string {
	const png = `${BRAND_ICON_PNG_PATH}?v=${BRAND_ICON_VERSION}`;
	const svg = `${BRAND_ICON_SVG_PATH}?v=${BRAND_ICON_VERSION}`;
	return renderPage({
		locale: DEFAULT_LOCALE_ID,
		theme: null,
		title,
		head: [
			`<meta name="description" content="${escapeHtml(description)}">`,
			`<link rel="icon" href="${BRAND_ICON_ICO_PATH}" sizes="16x16 32x32 48x48">`,
			`<link rel="icon" href="${png}" type="image/png" sizes="512x512">`,
			`<link rel="icon" href="${svg}" type="image/svg+xml" sizes="any">`,
			`<link rel="apple-touch-icon" href="${png}">`,
		].join("\n"),
		brand: false,
		card: [
			'<div class="vw-result">',
			'<div class="vw-tile" aria-hidden="true"><span class="vw-mark"></span></div>',
			`<h1>${escapeHtml(title)}</h1>`,
			`<p>${escapeHtml(description)}</p>`,
			"</div>",
		].join("\n"),
	});
}

/**
 * Serve the public home page without authentication.
 * The pathname must be exactly `/`. The match ignores the query string. The function serves only
 * GET and HEAD. HEAD returns the same headers, including `content-length`, without a body. The page
 * holds only the effective deployment title, description, and icon links. It holds no vault data,
 * owner data, script, or cookie, and it reads no cookie and no language header. Returns null for every other path or method, so routing continues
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
			...homePageHeaders(),
			"content-length": String(body.byteLength),
		},
	});
}
