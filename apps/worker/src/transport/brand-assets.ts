import iconPng from "@worker/transport/assets/vaultwire-icon.png";

/** Public path of the 512x512 PNG icon that MCP clients and browsers can fetch. */
export const BRAND_ICON_PNG_PATH = "/favicon.png";

/** Public path of the scalable SVG icon that MCP clients and browsers can fetch. */
export const BRAND_ICON_SVG_PATH = "/favicon.svg";

/** Vaultwire mark on its dark tile. Same markup as `docs/assets/vaultwire-icon.svg`. */
const ICON_SVG =
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="128" height="128" role="img" aria-label="Vaultwire"><rect width="24" height="24" rx="4.8" fill="#26233a"/><path d="M4 12h6l2-6 4 12 2-6h2" fill="none" stroke="#ebbcba" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/**
 * Headers shared by both public icons.
 * The assets hold no vault data, so shared caches may keep them for one day.
 * The response sets no cookie and does not vary by credentials.
 */
const ASSET_HEADERS = {
	"cache-control": "public, max-age=86400",
	"x-content-type-options": "nosniff",
};

/** Body and media type of each public icon, keyed by its exact path. */
const BRAND_ASSETS = new Map<
	string,
	{ body: ArrayBuffer | string; type: string }
>([
	[BRAND_ICON_PNG_PATH, { body: iconPng, type: "image/png" }],
	[
		BRAND_ICON_SVG_PATH,
		{ body: ICON_SVG, type: "image/svg+xml; charset=utf-8" },
	],
]);

/**
 * Serve one public brand icon without authentication.
 * The pathname must match exactly and case-sensitively. The query string is ignored.
 * Only GET and HEAD are served. HEAD returns the headers without a body.
 * Returns null for every other path or method, so routing continues unchanged.
 */
export function brandAsset(method: string, pathname: string): Response | null {
	if (method !== "GET" && method !== "HEAD") return null;
	const asset = BRAND_ASSETS.get(pathname);
	if (!asset) return null;
	return new Response(method === "HEAD" ? null : asset.body, {
		status: 200,
		headers: { ...ASSET_HEADERS, "content-type": asset.type },
	});
}
